import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { z } from "zod";
import {
  ReservationPatrolQuery,
  ReservationPatrolReport,
} from "@gestaloka/contracts";
import { derivedId } from "../world/model.js";
import type { WorldStore } from "../world/store.js";
import { RuntimeControl, RuntimeStopped } from "./control.js";
import { readSnapshot, type ReadWithin } from "./observation.js";
import { recordWorkerFailure } from "./worker-failure.js";

// 成立の条件を待つ予約は、期日から7日で取りやめる（ADR-144）。
export const conditionWaitMs = 7 * 86400000;
// 掲示板の依頼（ADR-193）。成果を持たず、報酬を払うときに生む予約の行。期日に取りやめる。
export const commissionRow =
  "reward IS NOT NULL AND changes IS NULL AND operations IS NULL AND stages IS NULL AND quest_id IS NULL";
// 成立の印がなくても、巡回の対象になる時刻。索引に使うので、時間帯の設定によらない式にする。
const patrolStart = `CASE WHEN missing=0 AND condition IS NULL OR ${commissionRow} THEN due ELSE timezone('UTC',timezone('UTC',due)+interval '7 days') END`;
/** 期限巡回が処理する予約の条件。now と ready は引数の番号。 */
export const dueReservation = (now: string, ready: string) =>
  `quest_id IS NULL AND (${patrolStart}<=${now} OR missing=0 AND due<=${now} AND id=ANY(${ready}::uuid[]))`;
/** 1回の巡回が読む予約と、成立の印の上限。どちらかが上限に届くと、載らない予約があり得る。 */
export const patrolLimit = 200;
// 巡回が読む順。対象にならない予約と、確定を断られたばかりの予約は、いまより後に並ぶ。
const patrolOrder = `greatest(refused_at,${patrolStart})`;
export const reservationPatrolIndex = `CREATE INDEX IF NOT EXISTS bot_reservation_patrol ON bot_reservation((${patrolOrder}),id) WHERE quest_id IS NULL`;
/** 巡回の一覧。$1 は世界、$2 はいまの時刻、$3 は印のある予約。印で早く対象になる予約だけを、主キーで足す。 */
export const duePatrolReservations = `SELECT id,world_id FROM (
  (SELECT id,world_id,${patrolOrder} AS at FROM bot_reservation
    WHERE quest_id IS NULL AND ${patrolOrder}<=$2 AND ($1::uuid IS NULL OR world_id=$1) ORDER BY ${patrolOrder},id LIMIT ${patrolLimit})
  UNION ALL
  SELECT id,world_id,greatest(refused_at,due) FROM bot_reservation
    WHERE id=ANY($3::uuid[]) AND ${dueReservation("$2", "$3")} AND ${patrolStart}>$2 AND greatest(refused_at,due)<=$2 AND ($1::uuid IS NULL OR world_id=$1)
  ) r ORDER BY at,id LIMIT ${patrolLimit}`;
const queueLimit = 1000;
const recordTimeoutMs = 1000;

export type ReservationPatrol = {
  startedAt: Date;
  // 一覧を読めなければ undefined。reached は、巡回を止めずに試し終えた件数。
  due?: { id: string; world_id: string }[];
  // 予約と成立の印のどちらも上限に届かず、対象をすべて一覧に載せたか。
  complete: boolean;
  reached: number;
  held: string[];
  // 世界に確定を断られ、後で試し直す予約。
  refused: string[];
  // 巡回を止めた失敗。
  error?: unknown;
};

// 巡回全体（world_id が NULL）と、一覧に載った世界ごとの、開始した分の合計と最後の巡回。
// failed_ の列は、その世界の予約で失敗した巡回だけの合計。失敗した予約そのものは含まない。
export const reservationPatrolTable = `CREATE TABLE IF NOT EXISTS reservation_patrol(
  minute timestamptz NOT NULL,world_id uuid,patrols integer NOT NULL DEFAULT 1,
  unlisted integer NOT NULL,partial integer NOT NULL,
  cleared integer NOT NULL,failures integer NOT NULL,interrupted integer NOT NULL,
  failed_cleared integer NOT NULL,failed_remaining integer NOT NULL,ended_at timestamptz NOT NULL,
  last_id uuid NOT NULL,last_started timestamptz NOT NULL,last_ended timestamptz NOT NULL,last_list text NOT NULL,
  last_failed boolean NOT NULL,last_cleared integer NOT NULL,last_unreached integer NOT NULL,last_remaining integer NOT NULL,last_held uuid[] NOT NULL,
  failed_at timestamptz,failure text,UNIQUE NULLS NOT DISTINCT(world_id,minute));
  CREATE INDEX IF NOT EXISTS reservation_patrol_minute ON reservation_patrol(minute);`;

const failureCode = (error: unknown) => {
  const { code, name } = error as { code?: unknown; name?: unknown };
  const value = String(code ?? name ?? "Error");
  return /^[\w.]{1,80}$/.test(value) ? value : "Error";
};
const newest = [
  "last_id",
  "last_started",
  "last_ended",
  "last_list",
  "last_failed",
  "last_cleared",
  "last_unreached",
  "last_remaining",
  "last_held",
]
  .map(
    (name) =>
      `${name}=CASE WHEN (excluded.last_started,excluded.last_id)>=(p.last_started,p.last_id) THEN excluded.${name} ELSE p.${name} END`,
  )
  .join(",");

async function writePatrol(
  client: pg.PoolClient,
  patrol: ReservationPatrol,
  endedAt: Date,
) {
  await client.query("BEGIN");
  await client.query(`SET LOCAL statement_timeout=${recordTimeoutMs}`);
  await RuntimeControl.check(client, {}, true);
  const due = patrol.due ?? [];
  const reached = due.slice(0, patrol.reached).map(({ id }) => id);
  // 失敗せずに終えても残る予約がある（空き待ち、他の処理がロック中など）。
  const remaining = new Set(
    reached.length
      ? (
          await client.query<{ id: string }>(
            "SELECT id FROM bot_reservation WHERE id=ANY($1::uuid[])",
            [reached],
          )
        ).rows.map(({ id }) => id)
      : [],
  );
  const failed = patrol.error === undefined ? undefined : due[patrol.reached];
  const list = !patrol.due
    ? "failed"
    : patrol.complete
      ? "complete"
      : "partial";
  const row = (world: string | null) => {
    const own = due.flatMap((item, i) =>
      world === null || item.world_id === world ? [{ id: item.id, i }] : [],
    );
    const called = own.filter(({ i }) => i < patrol.reached);
    const done = called.filter(({ id }) => !patrol.refused.includes(id));
    const left = done.filter(({ id }) => remaining.has(id));
    const stopped = own.some(({ id }) => id === failed?.id);
    const failure = stopped || done.length < called.length;
    return {
      world_id: world,
      unlisted: list === "failed" ? 1 : 0,
      partial: list === "partial" ? 1 : 0,
      cleared: done.length - left.length,
      failed: failure,
      unreached: own.length - called.length - (stopped ? 1 : 0),
      remaining: left.length,
      // 予約のIDは、いま残っている予約と突き合わせるためだけに世界の行へ残す。
      held: world
        ? left.map(({ id }) => id).filter((id) => patrol.held.includes(id))
        : [],
      failure: stopped
        ? failureCode(patrol.error)
        : failure
          ? "WORLD_CONFLICT"
          : null,
    };
  };
  const worlds = [...new Set(due.map((item) => item.world_id))].sort();
  // 書き込みの前後が入れ替わっても、最後の巡回は開始時刻（同時刻なら巡回のID）で決める。
  await client.query(
    `INSERT INTO reservation_patrol AS p(minute,world_id,unlisted,partial,cleared,failures,interrupted,failed_cleared,failed_remaining,ended_at,
       last_id,last_started,last_ended,last_list,last_failed,last_cleared,last_unreached,last_remaining,last_held,failed_at,failure)
     SELECT date_trunc('minute',$2::timestamptz),world_id,unlisted,partial,cleared,failed::int,(unreached>0)::int,CASE WHEN failed THEN cleared ELSE 0 END,CASE WHEN failed THEN remaining ELSE 0 END,$3,
       $1::uuid,$2,$3,$4,failed,cleared,unreached,remaining,held,CASE WHEN failed THEN $2::timestamptz END,failure
     FROM jsonb_to_recordset($5::jsonb) AS r(world_id uuid,unlisted int,partial int,cleared int,failed boolean,unreached int,remaining int,held uuid[],failure text)
     ON CONFLICT(world_id,minute) DO UPDATE SET patrols=p.patrols+1,unlisted=p.unlisted+excluded.unlisted,partial=p.partial+excluded.partial,
       cleared=p.cleared+excluded.cleared,failures=p.failures+excluded.failures,interrupted=p.interrupted+excluded.interrupted,
       failed_cleared=p.failed_cleared+excluded.failed_cleared,failed_remaining=p.failed_remaining+excluded.failed_remaining,
       ended_at=greatest(p.ended_at,excluded.ended_at),${newest},
       failure=CASE WHEN p.failed_at IS NULL OR excluded.failed_at>=p.failed_at THEN excluded.failure ELSE p.failure END,
       failed_at=greatest(p.failed_at,excluded.failed_at)`,
    [
      randomUUID(),
      patrol.startedAt,
      endedAt,
      list,
      JSON.stringify([null, ...worlds].map(row)),
    ],
  );
  await client.query("COMMIT");
}

const recording = new WeakSet<pg.Pool>();
/**
 * 終えた巡回を1つの取引で記録する。接続の取得からCOMMITまでを1秒で打ち切り、失敗しても巡回の結果を変えない。
 * 前の記録が接続を待っている間は、新しい記録を始めない。運用停止中は書かない。
 * COMMITの応答を待つ間に打ち切ると書けたか分からないので、回数を重ねないよう書き直さない。
 */
export async function recordReservationPatrol(
  pool: pg.Pool,
  patrol: ReservationPatrol,
  endedAt: Date,
) {
  if (recording.has(pool)) return;
  recording.add(pool);
  let client: pg.PoolClient | undefined;
  let expired = false;
  // 正常に終えた接続だけを使い回し、途中の接続は閉じて取引を取り消す。
  const release = (destroy: boolean) => {
    client?.release(destroy);
    client = undefined;
  };
  const work = (async () => {
    client = await pool.connect();
    if (expired) return release(false);
    await writePatrol(client, patrol, endedAt);
    release(false);
  })().finally(() => recording.delete(pool));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(new Error("TIMEOUT"));
        }, recordTimeoutMs);
      }),
    ]);
  } catch (error) {
    recordWorkerFailure("reservation_patrol", error);
    if (!(error instanceof RuntimeStopped))
      console.error("期限巡回を記録できませんでした", failureCode(error));
  } finally {
    clearTimeout(timer);
    release(true);
  }
}

type Row = {
  id: string;
  due: Date;
  quest: boolean;
  commission: boolean;
  eligible: boolean;
  missing: number;
  condition: boolean;
  required: boolean;
};
type Last = {
  last_id: string;
  last_started: Date;
  last_ended: Date;
  last_list: "complete" | "partial" | "failed";
  last_failed: boolean;
  last_cleared: number;
  last_unreached: number;
  last_remaining: number;
  last_held: string[];
};
type Totals = {
  overall: boolean;
  patrols: number;
  unlisted: number;
  partial: number;
  cleared: number;
  failures: number;
  interrupted: number;
  failed_cleared: number;
  failed_remaining: number;
  last_unreached: number;
  last_list: Last["last_list"];
  failed_at: Date | null;
  failure: string | null;
};

/**
 * 1つの世界の期限巡回の状況を読む。いまの処理待ちは予約の行から、過去の巡回は記録から求め、互いに補わない。
 * 期限の判定と経過時間には、共通の経路が固定した observedAt だけを使う。
 */
export async function readReservationPatrol(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<WorldStore, "readyReservationMarks" | "receiptIds">,
  {
    observedAt,
    graph,
    within,
  }: { observedAt: string; graph: string | null; within: ReadWithin },
  q: z.infer<typeof ReservationPatrolQuery>,
) {
  const now = new Date(observedAt);
  const missing: z.infer<typeof ReservationPatrolReport>["missing"] = [];
  const lack = (item: string, reason: (typeof missing)[number]["reason"]) =>
    missing.push({ item, reason });

  // 巡回と同じ順に、成立の印、予約の行を読む。
  const marks = await within((config) =>
    store.readyReservationMarks(undefined, config),
  );
  const conditionsAt = new Date();
  const ready = new Map(marks?.map(({ id, at }) => [id, at]));
  // 上限ちょうどでは、載らない印がないと確かめられない。
  const marksComplete = !!marks && marks.length < patrolLimit;
  const { rows } = await readSnapshot(pool, (db) =>
    db.query<Row>(
      `SELECT id,due,quest_id IS NOT NULL AS quest,(${commissionRow}) AS commission,(${dueReservation("$2", "$3")}) AS eligible,
        missing,condition IS NOT NULL AS condition,coalesce(jsonb_array_length(requirements),0)>0 AS required
       FROM bot_reservation WHERE world_id=$1 AND due<=$2 ORDER BY due,id LIMIT ${queueLimit + 1}`,
      [q.worldId, now, [...ready.keys()]],
    ),
  );
  const reservationsAt = new Date();
  const truncated = rows.length > queueLimit;
  if (truncated) rows.length = queueLimit;
  const own = rows.filter((row) => !row.quest);
  // 掲示板の依頼と設計図の段階は、世界の確定記録を作らずに終える。
  const grants = own
    .filter((row) => !row.commission)
    .map(({ id }) => ({
      id,
      arrival: derivedId(id + ":arrival"),
      release: derivedId(id + ":release"),
    }));
  // 照合する世界のグラフが分からなければ、控えなしではなく読めなかったものとする。
  const receipts = !grants.length
    ? []
    : graph
      ? await within((config) =>
          store.receiptIds(
            graph,
            grants.flatMap(({ arrival, release }) => [arrival, release]),
            config,
          ),
        )
      : undefined;
  const receiptsAt = new Date();
  const committed = new Set(receipts);
  // release は取り置きを解いた記録で、品が届いた記録ではない。どちらもないことは、異常を示さない。
  const outcomes = new Map<string, "arrival" | "releaseOnly">();
  for (const { id, arrival, release } of grants)
    if (committed.has(arrival)) outcomes.set(id, "arrival");
    else if (committed.has(release)) outcomes.set(id, "releaseOnly");
  const from = new Date(q.from),
    to = new Date(q.to);
  // 世界を読む間は取引を開いたままにせず、巡回の記録は後の1つの時点でまとめて読む。
  const { overall, listed, left, totals, minutesWithoutRecord, configuration } =
    await readSnapshot(pool, async (db) => {
      const last = async (id: string | null) =>
        (
          await db.query<Last>(
            `SELECT last_id,last_started,last_ended,last_list,last_failed,last_cleared,last_unreached,last_remaining,last_held FROM reservation_patrol
         WHERE ${id ? "world_id=$2" : "world_id IS NULL"} AND minute<=$1 ORDER BY minute DESC LIMIT 1`,
            id ? [now, id] : [now],
          )
        ).rows[0];
      const overall = await last(null),
        listed = await last(q.worldId);

      // 照会の途中で完了した予約を、反映だけが残った予約に数えない。
      const left = new Set(
        (
          await db.query<{ id: string }>(
            "SELECT id FROM bot_reservation WHERE id=ANY($1::uuid[])",
            [[...outcomes.keys()]],
          )
        ).rows.map(({ id }) => id),
      );
      const totals = (
        await db.query<Totals>(
          `SELECT world_id IS NULL AS overall,sum(patrols)::int AS patrols,sum(unlisted)::int AS unlisted,sum(partial)::int AS partial,
        sum(cleared)::int AS cleared,sum(failures)::int AS failures,sum(interrupted)::int AS interrupted,
        sum(failed_cleared)::int AS failed_cleared,sum(failed_remaining)::int AS failed_remaining,
        (array_agg(last_unreached ORDER BY minute DESC))[1] AS last_unreached,
        (array_agg(last_list ORDER BY minute DESC))[1] AS last_list,
        max(failed_at) AS failed_at,(array_agg(failure ORDER BY failed_at DESC NULLS LAST))[1] AS failure
       FROM reservation_patrol WHERE (world_id=$1 OR world_id IS NULL) AND minute>=$2 AND minute<$3 AND minute<=$4 GROUP BY 1`,
          [q.worldId, from, to, now],
        )
      ).rows;
      // 終わった分のうち、巡回の記録がなく、記録のある長い巡回の途中でもない分。1分の中の一部の欠測は分からない。
      const minutesWithoutRecord = (
        await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM (
        SELECT generate_series($1::timestamptz,least($2::timestamptz,date_trunc('minute',$3::timestamptz))-interval '1 minute',interval '1 minute')
        EXCEPT SELECT generate_series(greatest(minute,$1),date_trunc('minute',ended_at),interval '1 minute') FROM reservation_patrol
          WHERE world_id IS NULL AND minute>=$1::timestamptz-interval '1 day' AND minute<$2 AND ended_at>=$1) gap`,
          [from, to, now],
        )
      ).rows[0]!.count;
      const { configuration } = await RuntimeControl.read(db);
      return {
        overall,
        listed,
        left,
        totals,
        minutesWithoutRecord,
        configuration,
      };
    });
  const all = totals.find((row) => row.overall),
    mine = totals.find((row) => !row.overall);
  const changed = [...outcomes.keys()].filter((id) => !left.has(id));
  const waiting = {
    count: 0,
    ready: 0,
    graceExpired: 0,
    commission: 0,
    heldAtLastListing: 0,
  };
  const applied = {
    waiting: { arrival: 0, releaseOnly: 0 },
    notWaiting: { arrival: 0, releaseOnly: 0 },
  };
  const excluded = {
    condition: 0,
    requirements: 0,
    blueprint: rows.length - own.length,
  };
  let unknown = 0,
    notBefore = Infinity,
    notAfter = Infinity;
  for (const row of own) {
    const due = +row.due,
      grace = due + conditionWaitMs,
      mark = ready.get(row.id),
      done = left.has(row.id) ? outcomes.get(row.id) : undefined,
      unmarked = row.condition && mark === undefined;
    if (!row.eligible) {
      // 巡回の対象ではない。世界の確定記録か成立の印を確かめられなければ、正当な待ちに数えない。
      if (done) applied.notWaiting[done]++;
      else if (!receipts || outcomes.has(row.id)) unknown++;
      else if (row.missing) excluded.requirements++;
      else if (marksComplete) excluded.condition++;
      else unknown++;
      continue;
    }
    waiting.count++;
    if (done) applied.waiting[done]++;
    if (listed?.last_held.includes(row.id)) waiting.heldAtLastListing++;
    const since = Math.min(Math.max(due, mark ?? 0), grace);
    if (row.commission) {
      waiting.commission++;
      notBefore = Math.min(notBefore, due);
      notAfter = Math.min(notAfter, due);
    } else if (row.missing || unmarked) {
      // 印は確定の途中で消えるので、要件がそろい印だけがない予約は、もっと前に対象だったことがあり得る。
      waiting.graceExpired++;
      notBefore = Math.min(
        notBefore,
        row.missing || (marksComplete && receipts && !outcomes.has(row.id))
          ? grace
          : due,
      );
      notAfter = Math.min(notAfter, grace);
    } else {
      // 要件が期日の後でそろった時刻は残っていない。
      waiting.ready++;
      notBefore = Math.min(notBefore, since);
      notAfter = Math.min(
        notAfter,
        row.required ? Math.min(grace, +now) : since,
      );
    }
  }
  if (!marksComplete) lack("conditions", marks ? "truncated" : "read-failed");
  if (!receipts) lack("applied", "read-failed");
  if (changed.length) lack("applied", "changing");
  if (truncated) {
    lack("reservations", "truncated");
    notBefore = Math.min(notBefore, +rows[rows.length - 1]!.due);
  }
  if (Number.isFinite(notBefore) && notBefore !== notAfter)
    lack("waiting.oldest", "not-recorded");

  // 一覧を読めなかった巡回と、上限に届いた一覧に載っていなかった巡回。両方の行に同じ巡回を数えない。
  const uncertainPatrols = all
    ? all.unlisted + all.partial - (mine?.partial ?? 0)
    : 0;
  if (+from < +now - configuration.retentionDays * 86400000)
    lack("period", "removed");
  if (minutesWithoutRecord || uncertainPatrols || !all)
    lack("period", "not-recorded");
  if (!overall || overall.last_list !== "complete")
    lack("lastPatrol", "not-recorded");
  // failed_cleared は、失敗した巡回で呼び出し、記録の時点で行がなかった予約。届かなかった予約があれば、そちらを先に示す。
  // 届かなかった予約が後でなくなっても、取り下げのことがあるので、処理が届いたとはしない。
  const others = mine?.last_unreached
    ? "stopped"
    : mine?.interrupted
      ? mine.last_list === "complete"
        ? "stopped-earlier"
        : "unknown"
      : mine?.failed_cleared
        ? "cleared"
        : mine?.failed_remaining
          ? "remaining"
          : !all || minutesWithoutRecord || all.unlisted || all.partial
            ? "unknown"
            : "none";
  const patrolTimes = (row: Last) => ({
    startedAt: row.last_started.toISOString(),
    endedAt: row.last_ended.toISOString(),
    ageSeconds: Math.max(0, Math.floor((+now - +row.last_ended) / 1000)),
  });
  return ReservationPatrolReport.parse({
    worldId: q.worldId,
    observedAt,
    completeness:
      marksComplete && receipts && !truncated ? "complete" : "partial",
    missing,
    readAt: {
      conditions: marks ? conditionsAt.toISOString() : null,
      reservations: reservationsAt.toISOString(),
      applied: receipts ? receiptsAt.toISOString() : null,
    },
    from: q.from,
    to: q.to,
    paused: configuration.paused,
    waiting: {
      ...waiting,
      oldest: Number.isFinite(notBefore)
        ? {
            notBefore: new Date(notBefore).toISOString(),
            notAfter: Number.isFinite(notAfter)
              ? new Date(notAfter).toISOString()
              : null,
          }
        : null,
    },
    applied: receipts ? applied : null,
    excluded,
    unknown,
    lastPatrol: overall
      ? {
          ...patrolTimes(overall),
          list: overall.last_list === "failed" ? "failed" : "read",
          world:
            listed?.last_id === overall.last_id
              ? "listed"
              : overall.last_list === "complete"
                ? "absent"
                : "unknown",
        }
      : null,
    lastListed: listed
      ? {
          ...patrolTimes(listed),
          complete: listed.last_list === "complete",
          failed: listed.last_failed,
          cleared: listed.last_cleared,
          unreached: listed.last_unreached,
          remaining: listed.last_remaining,
          held: listed.last_held.length,
        }
      : null,
    period: {
      patrols: mine?.patrols ?? 0,
      cleared: mine?.cleared ?? 0,
      failures: mine?.failures ?? 0,
      failedCleared: mine?.failed_cleared ?? 0,
      failedRemaining: mine?.failed_remaining ?? 0,
      interrupted: mine?.interrupted ?? 0,
      lastFailure: mine?.failed_at
        ? { at: mine.failed_at.toISOString(), code: mine.failure! }
        : null,
      others,
      uncertainPatrols,
      minutesWithoutRecord,
    },
  });
}
