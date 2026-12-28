import type pg from "pg";
import type { z } from "zod";
import {
  type MissingReason,
  type ReservationOutcomesQuery,
  ReservationOutcomesReport,
} from "@gestaloka/contracts";
import { derivedId } from "../world/model.js";
import type { WorldEdge } from "../world/model.js";
import { type Receipt, relationKey, type WorldStore } from "../world/store.js";
import type { DeliveryRecord } from "./bot-play.js";
import { readSnapshot, type ReadWithin } from "./observation.js";
import { commissionRow } from "./reservation-patrol.js";

const rowLimit = 200;
const requestLimit = 500;
// 多段の予約は4段まで（ReservationStages）。
const stageLimit = 4;
// 最後の段が終えた関係を、一度に確かめる上限。
const endedLimit = 2000;
// 巡回が読む成立の印の上限（readyReservations）。
const markLimit = 200;

type Store = Pick<
  WorldStore,
  "receipts" | "holds" | "edges" | "readyReservations"
>;
type Query = z.infer<typeof ReservationOutcomesQuery>;
type Report = z.infer<typeof ReservationOutcomesReport>;
type Effect = keyof Report["effects"];
type Reason = z.infer<typeof MissingReason>;
type Phase = "notDue" | "waiting" | "due" | "unknown";
// target は、取り置きと比べた予約の残額と取り置きのID。読み直したときに、別の組を比べていないかを確かめる。
type Judgment = {
  key: string;
  effect: Effect;
  at?: number;
  target?: string | undefined;
} & (
  | { state: "before" | "unrecorded" | "releaseOnly"; phase: Phase }
  | { state: "settled"; history: "retried" | "direct" | "notRecorded" }
  | {
      state: "holdMissing" | "cancelled" | "contradicted" | "changing";
    }
  // phase は、世界の記録を読めなかった残る予約の付与だけに付ける。
  | { state: "unknown"; reason: Reason; phase?: Phase | undefined }
);
// 1つの申請か段取りの手順から順に作られる予約のID。certain は、予約を作ったと応答か開始の記録に残っているもの。
// reward は、報酬を取り置いて作ったと確かめられる予約だけに付ける。申請時の指定では決めない。
type Unit = {
  ids: string[];
  certain: boolean;
  reward?: { itemId: string | null } | undefined;
  // 承認で予約を作れる操作か。行・通知・控えの照合には使わない。
  approvable?: boolean;
};
type Row = {
  id: string;
  open: boolean;
  kind: DeliveryRecord["kind"] | null;
  more: boolean;
  escrow: string | null;
  remaining: number | null;
  itemId: string | null;
  phase: Phase;
  noticed: boolean;
  // 通知の文が、払わなかった報酬の取り置きを解いたと言っている。再送時の予約の行から作るので、裏付けにはしない。
  claimed: boolean;
  outcome: DeliveryRecord["outcome"] | null;
  delivery: DeliveryRecord | null;
};
type Evidence = Row & {
  arrival?: { at: number; kind: DeliveryRecord["kind"] };
  release?: { at: number };
  // 取り置きを読めなければ undefined。
  held: boolean | undefined;
  freed: Freed;
};
type Freed = boolean | Reason;
type Ended = Pick<WorldEdge, "kind" | "target"> | Reason;

const arrivalId = (id: string) => derivedId(id + ":arrival");
const releaseId = (id: string) => derivedId(id + ":release");
export const stageIds = (id: string, count: number) => {
  const ids = [id];
  while (ids.length < count) ids.push(derivedId(ids.at(-1)! + ":next"));
  return ids;
};
const history = (confirmed: boolean | undefined) =>
  confirmed === undefined ? "notRecorded" : confirmed ? "retried" : "direct";

/**
 * 最後の段の付与と同じ確定で、報酬の品の取り置きを解いたか。確定の版には、その品の所持に触れたことだけが残る。
 * 同じ品の所持を足した・終えた可能性を除けないときは、理由を返す。
 */
export function rewardFreed(
  receipt: Pick<Receipt, "changes" | "versions">,
  itemId: string | null | undefined,
  ended: ReadonlyMap<string, Ended>,
): Freed {
  if (!itemId || !receipt.versions) return "not-recorded";
  if (!(relationKey(itemId, "has", "in") in receipt.versions)) return false;
  const edges = [
    ...receipt.changes.edges,
    ...receipt.changes.endEdges.map((id) => ended.get(id) ?? "not-recorded"),
  ];
  for (const edge of edges) {
    if (typeof edge === "string") return edge;
    if (edge.kind === "has" && edge.target === itemId) return "not-recorded";
  }
  return true;
}

/** 予約1件の付与。world は世界の記録を読めたか。 */
function judgeGrant(e: Evidence, world: boolean): Judgment {
  const base = {
    key: e.id,
    effect: e.kind ?? e.arrival?.kind ?? ("unidentified" as const),
  };
  const unknown = (reason: Reason): Judgment => ({
    ...base,
    state: "unknown",
    reason,
  });
  if (!world)
    return {
      ...base,
      state: "unknown",
      reason: "read-failed",
      phase: e.open ? e.phase : undefined,
    };
  if (e.open) {
    if (e.arrival)
      return {
        ...base,
        state: "unrecorded",
        phase: e.phase,
        at: e.arrival.at,
      };
    return e.release
      ? { ...base, state: "releaseOnly", phase: e.phase }
      : { ...base, state: "before", phase: e.phase };
  }
  // 行の削除と通知の保存は同じ取引なので、行も通知もなければ後から消えている。
  if (!e.noticed) return unknown("removed");
  if (!e.outcome) return unknown("not-recorded");
  if (!e.arrival)
    return e.outcome === "cancelled"
      ? { ...base, state: "cancelled" }
      : unknown("removed");
  // 成立したのに解除の控えもあれば、前の処理が取りやめを世界で確定していた。
  return e.outcome === "cancelled" || e.release
    ? { ...base, state: "contradicted" }
    : {
        ...base,
        state: "settled",
        history: history(e.delivery?.before.arrival),
      };
}

/**
 * 払わなかった報酬の取り置きを解いたか。払い終えた予約と、次の段へ引き継いだ段は対象外。
 * 報酬つきの予約に納めた品は取り置かれないので、解除の控えは報酬の取り置きだけを示す（ADR-190）。
 */
function judgeRelease(e: Evidence, world: boolean): Judgment | undefined {
  const base = {
    key: e.id + ":reward",
    effect: "rewardRelease" as const,
    target: e.escrow ? `${e.escrow}:${e.remaining}` : undefined,
  };
  const unknown = (reason: Reason): Judgment => ({
    ...base,
    state: "unknown",
    reason,
  });
  // 最後の段の成立は、付与と同じ確定で解く。
  const last = e.more ? undefined : e.arrival;
  if (e.open) {
    if (!e.escrow) return;
    if (!world) return unknown("read-failed");
    // 解いた控えがあれば、取り置きを読まなくても決まる。
    const at = e.release?.at ?? (e.freed === true ? last?.at : undefined);
    if (at !== undefined)
      return { ...base, state: "unrecorded", phase: e.phase, at };
    if (e.held === undefined) return unknown("read-failed");
    if (e.held) return { ...base, state: "before", phase: e.phase };
    return last && typeof e.freed === "string"
      ? unknown(e.freed)
      : { ...base, state: "holdMissing" };
  }
  if (!e.noticed) return unknown("removed");
  const { before, reward } = e.delivery ?? {};
  if (reward === "none" || reward === "carried") return;
  if (!world) return unknown("read-failed");
  if (e.release)
    return { ...base, state: "settled", history: history(before?.release) };
  if (last && (reward === "released" || e.freed === true))
    return { ...base, state: "settled", history: history(before?.arrival) };
  if (last && typeof e.freed === "string") return unknown(e.freed);
  if (reward === "released" || (!last && e.outcome === "accepted"))
    return unknown("removed");
  // 解いた記録がなく、通知もそう言っていなければ、払い終えていた。
  return reward === "unknown" || e.claimed || !e.outcome
    ? unknown("not-recorded")
    : undefined;
}

/** 申請から作られた段を順にたどる。次の段は、前の段の完了と同じ取引で予約される。 */
function judge(
  unit: Unit,
  { world, evidence }: { world: boolean; evidence: Map<string, Evidence> },
) {
  const found: Judgment[] = [];
  let last: Evidence | undefined;
  for (const id of unit.ids) {
    const e = evidence.get(id);
    if (!e || !(e.open || e.noticed || e.arrival || e.release)) {
      if (!unit.certain || (last && last.outcome !== "accepted")) break;
      const lost = {
        state: "unknown",
        reason: world ? "removed" : "read-failed",
      } as const;
      found.push({ key: id, effect: "unidentified", ...lost });
      if (unit.reward)
        found.push({ key: id + ":reward", effect: "rewardRelease", ...lost });
      return found;
    }
    found.push(judgeGrant(e, world));
    last = e;
    if (e.open || e.outcome === "cancelled") break;
  }
  if (last && (unit.reward || last.escrow)) {
    const release = judgeRelease(last, world);
    if (release) found.push(release);
  }
  return found;
}

/** 必要な記録を読んでいないか、読めなかったもの。 */
const unread = (j: Judgment | undefined) =>
  j?.state === "unknown" && j.reason === "read-failed";
const doubted = ({ state }: Judgment) =>
  !["before", "settled", "cancelled", "changing"].includes(state);

function tally(judgments: Judgment[]): Report["effects"] {
  const empty = (): Report["effects"][Effect] => ({
    before: { notDue: 0, waiting: 0, due: 0, unknown: 0 },
    unrecorded: { count: 0, notDue: 0, oldestAt: null },
    releaseOnly: { count: 0, notDue: 0 },
    holdMissing: 0,
    settled: { retried: 0, direct: 0, notRecorded: 0 },
    cancelled: 0,
    contradicted: 0,
    changing: 0,
    unknown: {},
  });
  const effects = {
    item: empty(),
    state: empty(),
    rewardRelease: empty(),
    unidentified: empty(),
  };
  for (const j of judgments) {
    const to = effects[j.effect];
    if (j.state === "before") to.before[j.phase]++;
    else if (j.state === "unrecorded") {
      const { unrecorded } = to;
      const at = new Date(j.at!).toISOString();
      unrecorded.count++;
      if (j.phase === "notDue") unrecorded.notDue++;
      if (!unrecorded.oldestAt || at < unrecorded.oldestAt)
        unrecorded.oldestAt = at;
    } else if (j.state === "releaseOnly") {
      to.releaseOnly.count++;
      if (j.phase === "notDue") to.releaseOnly.notDue++;
    } else if (j.state === "settled") to.settled[j.history]++;
    else if (j.state === "unknown")
      to.unknown[j.reason] = (to.unknown[j.reason] ?? 0) + 1;
    else to[j.state]++;
  }
  return effects;
}

/** 世界の記録を読めなかった残る予約を、予約の行だけで分かる範囲で分ける。反映済みかもしれないので、正当な待ちとはしない。 */
function unconfirmed(judgments: Judgment[]): Report["unconfirmed"] {
  const found = { notDue: 0, due: 0, unknown: 0 };
  for (const j of judgments)
    if (j.state === "unknown" && j.phase)
      found[j.phase === "waiting" ? "unknown" : j.phase]++;
  return found;
}

/**
 * 世界の確定記録（付与・取り置きの解除）と、予約の行・本人への通知を突き合わせて数える。読むだけで、再実行・補正はしない。
 * 確定記録のIDは予約のIDから、予約のIDは申請のIDから決まるので、世界を走査せずに一件ずつ確かめる。
 */
export async function readReservationOutcomes(
  pool: Pick<pg.Pool, "connect">,
  store: Store,
  {
    observedAt,
    graph,
    within,
  }: { observedAt: string; graph: string | null; within: ReadWithin },
  q: Query,
): Promise<Report> {
  const now = new Date(observedAt);
  const missing: Report["missing"] = [];
  const ready = await within((config) =>
    store.readyReservations(undefined, config),
  );
  // 印は全世界の新しい200件までしか読まない。上限に届いたら、印のない予約を待ちと断定しない。
  const marked = !!ready && ready.length < markLimit;
  if (!marked)
    missing.push({
      item: "before.unknown",
      reason: ready ? "truncated" : "read-failed",
    });
  // 控えの後に、控えだけで決まらない報酬のための記録（終えた関係と取り置き）を読む。extra でなければ読まず、不明のまま返す。
  const load = async (units: Unit[], extra: boolean) => {
    const ids = units.flatMap((unit) => unit.ids);
    const { rows } = await readSnapshot(pool, (db) =>
      db.query<Row>(
        `SELECT t.id,r.id IS NOT NULL AS open,
          CASE WHEN r.id IS NULL THEN n.delivery->>'kind' WHEN r.operations IS NULL THEN 'state' ELSE 'item' END AS kind,
          coalesce(jsonb_array_length(r.stages),0)>0 AS more,
          CASE WHEN (r.reward->>'remaining')::int>0 THEN r.reward->>'escrowId' END AS escrow,
          (r.reward->>'remaining')::float8 AS remaining,r.reward->>'itemId' AS "itemId",
          CASE WHEN r.due>$4 THEN 'notDue'
            WHEN r.due<=$4::timestamptz-interval '7 days' OR r.missing=0 AND (r.condition IS NULL OR r.id=ANY($5::uuid[])) THEN 'due'
            WHEN r.missing>0 OR $6 THEN 'waiting' ELSE 'unknown' END AS phase,
          n.id IS NOT NULL AS noticed,
          coalesce(n.text ~ '取り置きを解きました。(search で確かめられます)?$',false) AS claimed,
          -- 控えのない旧通知は、利用者の文が入らないシステムの固定の末尾だけで決める。
          coalesce(n.delivery->>'outcome',CASE WHEN n.text ~ 'search( --kind self の belongings)? で確かめられます$' THEN 'accepted'
            WHEN n.text ~ '(は成立しませんでした|取り置いた品は解かれました|取り置きを解きました|受け渡しを取りやめました)。$' THEN 'cancelled' END) AS outcome,
          n.delivery
         FROM unnest($2::uuid[],$3::uuid[]) AS t(id,notice)
         LEFT JOIN bot_reservation r ON r.id=t.id AND r.world_id=$1
         LEFT JOIN player_notice n ON n.id=t.notice AND n.world_id=$1`,
        [
          q.worldId,
          ids,
          ids.map((id) => derivedId(id + ":notice")),
          now,
          ready ?? [],
          marked,
        ],
      ),
    );
    // 構築前の世界に予約はない。
    const committed = graph
      ? await within((config) =>
          store.receipts(
            graph,
            ids.flatMap((id) => [arrivalId(id), releaseId(id)]),
            config,
          ),
        )
      : [];
    const receipts = new Map(committed?.map((r) => [r.commitId, r]));
    // 報酬の品が分かる予約だけ、付与と同時に取り置きを解いたかを確かめる。
    const items = new Map(
      units.flatMap(({ ids, reward }) =>
        ids.map((id) => [id, reward?.itemId] as const),
      ),
    );
    for (const row of rows) if (row.itemId) items.set(row.id, row.itemId);
    const edges = await endedEdges(
      async (ids) =>
        extra && graph
          ? within((config) => store.edges(graph, ids, config))
          : undefined,
      rows.flatMap(({ id }) => {
        const arrival = receipts.get(arrivalId(id)),
          itemId = items.get(id);
        return arrival && itemId && rewardFreed(arrival, itemId, new Map())
          ? arrival.changes.endEdges
          : [];
      }),
    );
    // 並べて読むと、片方が失敗した時点で、残りが動いたまま照会の枠が空く。
    const escrows = rows.flatMap((row) => row.escrow ?? []);
    const holds =
      !graph || !escrows.length
        ? new Map<string, number>()
        : extra
          ? await within((config) => store.holds(graph, escrows, config))
          : undefined;
    const evidence = new Map<string, Evidence>();
    for (const row of rows) {
      const arrival = receipts.get(arrivalId(row.id)),
        release = receipts.get(releaseId(row.id));
      evidence.set(row.id, {
        ...row,
        freed:
          !!arrival && rewardFreed(arrival, items.get(row.id), edges.ended),
        held: row.escrow ? holds?.has(row.escrow) : false,
        ...(arrival && {
          arrival: {
            at: Date.parse(arrival.committedAt),
            // 届く品は必ず新しい存在になり、状態・技能は記述だけを足す。
            kind: arrival.changes.nodes.some(
              (node) => node.kind === "existence",
            )
              ? "item"
              : "state",
          },
        }),
        ...(release && { release: { at: Date.parse(release.committedAt) } }),
      });
    }
    return {
      world: !!committed,
      evidence,
      failure:
        extra && committed
          ? holds
            ? edges.failure
            : ("read-failed" as const)
          : undefined,
    };
  };
  const report = (
    completeness: Report["completeness"],
    judgments: Judgment[],
    found: Pick<Report, "scanned" | "excluded" | "untraced" | "next">,
  ) =>
    ReservationOutcomesReport.parse({
      observedAt: now.toISOString(),
      completeness,
      missing,
      worldId: q.worldId,
      scope: q.scope,
      ...found,
      unconfirmed: unconfirmed(judgments),
      effects: tally(judgments),
    });
  try {
    const { units, undated, ...found } = await readSnapshot(pool, (db) =>
      q.scope === "open"
        ? openReservations(db, q)
        : q.scope === "received"
          ? receivedRequests(db, q, now)
          : startedPlans(db, q, now),
    );
    if (undated) missing.push({ item: "receivedAt", reason: "not-recorded" });
    // 記録を始める前、旧版が動いていた間、NPCと共に消えた分を見分ける記録はない。0件でも、なかったとはしない。
    const uncounted = q.scope === "started";
    if (uncounted)
      missing.push({ item: "planStartedAt", reason: "not-recorded" });
    const first = await load(units, false);
    const judged = units.map((unit): Judgment[] => {
      const e = first.evidence.get(unit.ids[0]!);
      // 残る予約として選んだ後に終わったものは、完了の件数に入れない。
      return q.scope === "open" && !e?.open
        ? [
            {
              key: unit.ids[0]!,
              effect: e?.kind ?? "unidentified",
              state: "changing",
            },
          ]
        : judge(unit, first);
    });
    const reads = [first];
    // 読み直した記録と比べる。open は、控えだけでは決まらず、今回の記録で決めるもの。
    const compare = async (
      targets: number[],
      open: (j: Judgment) => boolean,
      doubtful: (j: Judgment) => boolean,
    ) => {
      if (!targets.length) return;
      const read = await load(
        targets.map((i) => units[i]!),
        true,
      );
      reads.push(read);
      for (const i of targets) {
        const next = new Map(judge(units[i]!, read).map((j) => [j.key, j]));
        const same = (j: Judgment) =>
          JSON.stringify(next.get(j.key)) === JSON.stringify(j);
        const changed =
          read.world &&
          judged[i]!.some(
            (j) => !unread(j) && !same(j) && !unread(next.get(j.key)),
          );
        judged[i] = judged[i]!.map((j): Judgment => {
          const { key, effect } = j,
            found = next.get(key);
          if (!read.world)
            return doubtful(j)
              ? {
                  key,
                  effect,
                  state: "unknown",
                  reason: "read-failed",
                  // 報酬の取り置きは同じ予約なので、付与の側だけで数える。
                  phase:
                    effect !== "rewardRelease" && "phase" in j
                      ? j.phase
                      : undefined,
                }
              : j;
          if (same(j)) return j;
          const pending = open(j);
          if (pending && found && !changed && !unread(found)) return found;
          // 今回読めなかっただけのものを、変わったとは数えない。比べる残額か取り置きが変わっていれば、変化とする。
          if (found && unread(found) && found.target === j.target)
            return pending || doubtful(j) ? found : j;
          return { key, effect, state: "changing" };
        });
      }
    };
    if (first.world) {
      // 二つの保存先は同じ時点で読めない。食い違いと不明だけをもう一度読み、変わったものを分ける。
      // 控えの再読を先に済ませるので、取り置きを読めなくても、付与の判定は変わらない。
      // 取り置きなどを見て決めた報酬は、もう一度同じ順に読んで確かめる。
      const rewards = new Set(
        judged.flat().flatMap((j) => (unread(j) ? j.key : [])),
      );
      const pick = (some: (j: Judgment) => boolean) =>
        units.flatMap((_, i) => (judged[i]!.some(some) ? i : []));
      await compare(pick(doubted), unread, (j) => doubted(j) && !unread(j));
      const again = (j: Judgment) =>
        rewards.has(j.key) && doubted(j) && !unread(j);
      if (reads.at(-1)!.world) await compare(pick(again), () => false, again);
    }
    const judgments = judged.flat();
    const failed = reads.some((read) => !read.world);
    if (failed) missing.push({ item: "world", reason: "read-failed" });
    const incomplete = reads.findLast((read) => read.failure)?.failure;
    if (incomplete) missing.push({ item: "rewardRelease", reason: incomplete });
    if (found.next) missing.push({ item: "next", reason: "truncated" });
    const traceless = units.filter((_, i) => !judged[i]!.length);
    return report(
      failed || incomplete || found.next || !marked || uncounted
        ? "partial"
        : "complete",
      judgments,
      {
        ...found,
        // 控えを読めなければ、作られていないとも決めない。
        untraced: first.world
          ? await readSnapshot(pool, (db) => untraced(db, traceless))
          : { notCreated: 0, undetermined: 0, unread: traceless.length },
      },
    );
  } catch (error) {
    // 時間の上限で打ち切られた読み取り。
    if ((error as { code?: unknown }).code !== "57014") throw error;
    missing.push({ item: "reservations", reason: "read-failed" });
    return report("unavailable", [], {
      scanned: 0,
      excluded: { commission: 0, blueprint: 0 },
      untraced: { notCreated: 0, undetermined: 0, unread: 0 },
      next: q.after ?? null,
    });
  }
}

/** 最後の段が終えた関係の種類と相手。読めなかったものは理由を入れる。記録にないものは入れない。 */
async function endedEdges(
  load: (ids: string[]) => Promise<ReadonlyMap<string, WorldEdge> | undefined>,
  wanted: string[],
) {
  const ids = [...new Set(wanted)];
  const ended = new Map<string, Ended>();
  if (!ids.length) return { ended, failure: undefined };
  const read = await load(ids.slice(0, endedLimit));
  for (const [index, id] of ids.entries()) {
    const edge = !read
      ? "read-failed"
      : index >= endedLimit
        ? "truncated"
        : read.get(id);
    if (edge) ended.set(id, edge);
  }
  const failure = !read
    ? ("read-failed" as const)
    : ids.length > endedLimit
      ? ("truncated" as const)
      : undefined;
  return { ended, failure };
}

type Db = Pick<pg.Pool, "query">;
const cursor = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const nextPage = (rows: { id: string; at: string }[], limit: number) => {
  const last = rows[limit - 1];
  return last && rows.length > limit ? { at: last.at, id: last.id } : null;
};

/** 観測時点で残る予約。設計図の段階と掲示板の依頼は、この控えと通知を使わずに終わるので数だけ示す。 */
async function openReservations(db: Db, q: Extract<Query, { scope: "open" }>) {
  const { rows } = await db.query<{
    id: string;
    at: string;
    blueprint: boolean;
    commission: boolean;
  }>(
    `SELECT id,${cursor("due")} AS at,quest_id IS NOT NULL AS blueprint,${commissionRow} AS commission FROM bot_reservation
     WHERE world_id=$1 AND ($2::timestamptz IS NULL OR (due,id)>($2,$3::uuid)) ORDER BY due,id LIMIT ${rowLimit + 1}`,
    [q.worldId, q.after?.at ?? null, q.after?.id ?? null],
  );
  const read = rows.slice(0, rowLimit);
  return {
    units: read.flatMap(({ id, blueprint, commission }): Unit[] =>
      blueprint || commission
        ? []
        : // 払っていない報酬があるかは、予約の行で決める。
          [{ ids: [id], certain: true, reward: { itemId: null } }],
    ),
    undated: false,
    scanned: read.length,
    excluded: {
      commission: read.filter((row) => row.commission).length,
      blueprint: read.filter((row) => row.blueprint).length,
    },
    next: nextPage(rows, rowLimit),
  };
}

/** 期間内に受け付けた申請。応答に予約の有無が残らない申請（受領待ちだった・応答が未保存）も控えを確かめる。 */
async function receivedRequests(
  db: Db,
  q: Extract<Query, { scope: "received" }>,
  now: Date,
) {
  const { rows } = await db.query<{
    id: string;
    at: string;
    certain: boolean;
    possible: boolean;
    stages: number;
    reward: boolean;
    itemId: string | null;
    approvable: boolean;
  }>(
    `SELECT id,${cursor("received_at")} AS at,coalesce(result ? 'arrival',false) AS certain,
      result IS NULL OR coalesce(result->>'state'='receiving',false) AS possible,
      coalesce((result#>>'{arrival,remainingStages}')::int,0)+1 AS stages,
      coalesce(result->'arrival' ? 'reward',false) AS reward,result#>>'{arrival,reward,itemId}' AS "itemId",
      coalesce(command='update',true) AS approvable
     FROM (SELECT id,received_at,result,command FROM bot_request
       WHERE world_id=$1 AND received_at>=$2 AND received_at<least($3::timestamptz,$4::timestamptz)
         AND ($5::timestamptz IS NULL OR received_at>=$5 AND (received_at,id)>($5,$6::uuid))
       ORDER BY received_at,id LIMIT ${requestLimit + 1}) r ORDER BY received_at,id`,
    [q.worldId, q.from, q.to, now, q.after?.at ?? null, q.after?.id ?? null],
  );
  // 受付時刻の列より前の申請は、どの期間にも入らない。
  const old = await db.query(
    "SELECT 1 FROM bot_request WHERE world_id=$1 AND received_at IS NULL LIMIT 1",
    [q.worldId],
  );
  const read = rows.slice(0, requestLimit);
  return {
    units: read
      .filter((row) => row.certain || row.possible)
      .map(({ id, certain, stages, reward, itemId, approvable }): Unit => ({
        ids: stageIds(id, certain ? stages : stageLimit),
        certain,
        approvable,
        ...(reward && { reward: { itemId } }),
      })),
    undated: !!old.rowCount,
    scanned: read.length,
    excluded: { commission: 0, blueprint: 0 },
    next: nextPage(rows, requestLimit),
  };
}

/** 期間内にNPCの段取りが始めた予約。申請を伴わず、段も1つだけ。 */
async function startedPlans(
  db: Db,
  q: Extract<Query, { scope: "started" }>,
  now: Date,
) {
  const { rows } = await db.query<{ id: string; at: string }>(
    `SELECT s.id,${cursor("s.at")} AS at FROM npc_task_step s
     WHERE s.world_id=$1 AND s.outcome->>'command'='plan' AND s.at>=$2 AND s.at<least($3::timestamptz,$4::timestamptz)
       AND ($5::timestamptz IS NULL OR s.at>=$5 AND (s.at,s.id)>($5,$6::uuid))
     ORDER BY s.at,s.id LIMIT ${requestLimit + 1}`,
    [q.worldId, q.from, q.to, now, q.after?.at ?? null, q.after?.id ?? null],
  );
  const read = rows.slice(0, requestLimit);
  return {
    units: read.map(({ id }): Unit => ({ ids: [id], certain: true })),
    undated: false,
    scanned: read.length,
    excluded: { commission: 0, blueprint: 0 },
    next: nextPage(rows, requestLimit),
  };
}

/** 痕跡のない申請は、承認の記録があるものだけ、予約を伴ったかを決められない。承認の記録と予約の作成は同じ取引。 */
async function untraced(db: Db, units: Unit[]) {
  const ids = units.flatMap((unit) => (unit.approvable ? unit.ids[0]! : []));
  const undetermined = ids.length
    ? (
        await db.query(
          `SELECT DISTINCT payload->'receiptResult'->>'applicationId' FROM bot_chat
           WHERE payload ? 'receiptResult' AND payload->'receiptResult'->>'applicationId'=ANY($1::text[])
             AND payload->'receiptResult'->>'state'='accepted'`,
          [ids],
        )
      ).rows.length
    : 0;
  return { notCreated: units.length - undetermined, undetermined, unread: 0 };
}
