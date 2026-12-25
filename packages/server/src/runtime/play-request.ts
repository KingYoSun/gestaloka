import type pg from "pg";
import type { z } from "zod";
import { PlayRequestReport, type MissingReason } from "@gestaloka/contracts";
import { AccessError } from "../http/access.js";
import { derivedId } from "../world/model.js";
import type { WorldStore } from "../world/store.js";
import type { Reward } from "./blueprints.js";
import { recoveredMessage } from "./bot-play.js";
import { readSnapshot, type ReadWithin } from "./observation.js";

type Report = z.infer<typeof PlayRequestReport>;
type Check = Report["checks"][number];
type Reason = z.infer<typeof MissingReason>;

/** 判定に使った対象と、結果を保存した回の支払い。記録する前の申請では省く。 */
export type JudgedTrace = {
  target?: { reservationId: string; requirement: number } | undefined;
  creates?: boolean;
  unsearched?: boolean;
  savedRun: Report["payment"]["savedRun"];
  payer: string | null;
};
type RequestRow = {
  command: string | null;
  actor_id: string;
  received_at: Date | null;
  state: string | null;
  recovered: boolean | null;
  commit_id: string | null;
  spent: number | null;
  charged: number;
  success: boolean | null;
  // 照合で選んだ番号。null は該当なし、-1 は記録なし。
  selected: number | null;
  arrival: boolean | null;
  advanced: {
    counted: boolean;
    reservationId?: string;
    requirement?: number;
    provided?: number;
  } | null;
};
type ReservationRow = {
  id: string;
  actor_id: string;
  requirements: { count: number; provided: number }[] | null;
  reward: Reward | null;
};
export type PlayRequestFacts = {
  worldId: string;
  id: string;
  request: RequestRow;
  reservations: ReservationRow[];
  /** 予約の終了を本人へ知らせた記録のID。 */
  notices: string[];
  /** 世界の確定記録と取り置き。読めなければ undefined。 */
  receipts: Set<string> | undefined;
  holds: Map<string, number> | undefined;
  /** 処理中か、読んでいる間に記録が変わった。 */
  changing: boolean;
  trace?: JudgedTrace | undefined;
};

// 多段の予約は最大4段。次の段のIDは、前の段のIDから決まる。
const stages = (id: string) => {
  const ids = [id];
  while (ids.length < 4) ids.push(derivedId(ids.at(-1)! + ":next"));
  return ids;
};
const commits = (id: string) => ({
  arrival: derivedId(id + ":arrival"),
  release: derivedId(id + ":release"),
});

/** 読み取った記録を項目ごとに比べる。記録のない項目は推定せず、理由を付けて unknown にする。 */
export function comparePlayRequest(
  facts: PlayRequestFacts,
): Omit<Report, "observedAt"> {
  const { id, request, receipts, holds, trace } = facts;
  const { advanced } = request;
  const checks: Check[] = [];
  const add = (
    item: Check["item"],
    verdict: Exclude<Check["verdict"], "unknown"> | Reason,
    basis: string,
    reservationId?: string,
  ) => {
    const known =
      verdict === "match" ||
      verdict === "mismatch" ||
      verdict === "not-applicable";
    // 処理の途中では、書き終えていない記録を食い違いと見なさない。
    const reason = !known
      ? verdict
      : verdict === "mismatch" && facts.changing
        ? "changing"
        : undefined;
    checks.push({
      item,
      ...(reservationId && { reservationId }),
      verdict: reason ? "unknown" : (verdict as Check["verdict"]),
      ...(reason && { reason }),
      basis,
    });
  };
  const saved = request.state !== null;
  const recovered = !!request.recovered;
  const receipted = (commit: string) =>
    !receipts
      ? "unavailable"
      : receipts.has(commit)
        ? "present"
        : saved && !facts.changing
          ? "absent"
          : "pending";
  const unread = "世界の記録を読めませんでした";
  const world = receipted(id);
  const escrowed = receipts?.has(derivedId(id + ":escrow-commit"));
  const paid = receipted(derivedId(id + ":reward"));
  const savedRun = trace?.savedRun ?? "unrecorded";
  const payer = trace?.payer ?? null;

  const row = new Map(facts.reservations.map((r) => [r.id, r]));
  const follow = (root: string) => {
    const ids = stages(root);
    const current = ids.find((stage) => row.has(stage));
    const last = ids.findLast(
      (stage) =>
        facts.notices.includes(derivedId(stage + ":notice")) ||
        Object.values(commits(stage)).some((commit) => receipts?.has(commit)),
    );
    const state: Report["reservations"][number]["state"] = current
      ? current === root
        ? "active"
        : "advanced"
      : !last
        ? "unknown"
        : receipts?.has(commits(last).release)
          ? "released"
          : receipts?.has(commits(last).arrival)
            ? "fulfilled"
            : "ended";
    return { current: current ? row.get(current)! : undefined, state };
  };

  // 申請の結果と、世界の確定。
  if (!saved)
    add(
      "result",
      "changing",
      world === "present"
        ? "世界には確定済みで、申請の結果はまだ保存されていません。再送か手番の終了後の精算で保存されます"
        : "申請の結果はまだ保存されていません",
    );
  else if (!receipts) add("result", "read-failed", unread);
  else if (request.state === "receiving")
    add(
      "result",
      "not-applicable",
      world === "present"
        ? "相手が承認し、世界に確定しています。申請の結果は承認待ちのまま残ります"
        : "相手の承認待ちで終わった申請です。承認の確定記録はありません",
    );
  else if (request.state === "cancelled")
    add(
      "result",
      world === "present" ? "mismatch" : "match",
      `申請は取り消し、世界の確定記録は${world === "present" ? "あり" : "なし"}`,
    );
  else if (!request.commit_id)
    add("result", "not-applicable", "世界に確定しない申請です");
  else
    add(
      "result",
      receipts.has(request.commit_id) ? "match" : "mismatch",
      `申請は確定済み、世界の確定記録は${receipts.has(request.commit_id) ? "あり" : "なし"}`,
    );

  // 応答のSPと、日次枠に計上したSP。
  if (!saved)
    add("sp", "changing", `計上済みのSPは${request.charged}。応答は未保存です`);
  else if (request.spent === null)
    add("sp", "not-recorded", `応答にSPの記録がなく、計上は${request.charged}`);
  else
    add(
      "sp",
      request.spent === request.charged ? "match" : "mismatch",
      `応答は${request.spent}、計上は${request.charged}`,
    );

  // 判定の対象と、実際に数えた予約。
  const target = trace?.target;
  const counted =
    advanced?.counted && advanced.reservationId
      ? {
          reservationId: advanced.reservationId,
          requirement: advanced.requirement!,
        }
      : undefined;
  const place = (at: { reservationId: string; requirement: number }) =>
    `予約${at.reservationId}の要件${at.requirement}`;
  if (!saved) add("counted", "changing", "申請の結果はまだ保存されていません");
  else if (counted)
    add(
      "counted",
      !target
        ? "not-recorded"
        : target.reservationId === counted.reservationId &&
            target.requirement === counted.requirement
          ? "match"
          : "mismatch",
      `数えたのは${place(counted)}。判定の対象は${target ? place(target) : "記録がありません"}`,
      counted.reservationId,
    );
  else if (
    !recovered ||
    !request.success ||
    request.selected === null ||
    trace?.unsearched ||
    trace?.creates
  )
    add("counted", "not-applicable", "この申請で進んだ予約の回数はありません");
  else if (target || request.selected > 0)
    add(
      "counted",
      "mismatch",
      `${target ? place(target) : `候補${request.selected}番`}を対象に判定が成功し、世界にも確定しましたが、手番の終了後の回収では回数を数えていません`,
    );
  else
    add(
      "counted",
      "not-recorded",
      "手番の終了後に回収した申請で、予約の候補があったかの記録がありません",
    );

  // 応答の回数と、予約に残る回数。
  if (!counted)
    add(
      "progress",
      saved ? "not-applicable" : "changing",
      saved ? "数えた予約がありません" : "申請の結果はまだ保存されていません",
    );
  else {
    const now = row.get(counted.reservationId)?.requirements?.[
      counted.requirement
    ];
    const provided = advanced!.provided ?? 0;
    add(
      "progress",
      now
        ? now.provided >= provided
          ? "match"
          : "mismatch"
        : receipts
          ? "removed"
          : "read-failed",
      now
        ? `応答は${provided}回、予約の記録は${now.provided}/${now.count}回`
        : `応答は${provided}回。この段の予約は終わり、回数の記録は残っていません`,
      counted.reservationId,
    );
  }

  // 支払い。結果を保存した回の処理と、世界側の控えは別の事実として示す。
  const runs = {
    created: "払った",
    reused: "支払い済みの控えを使った",
    failed: "払えなかった",
    empty: "残額がなく払わなかった",
    none: "支払い処理なし",
    unrecorded: "記録なし",
  };
  const sources = {
    present: "あり",
    absent: "なし",
    pending: "未確認（処理の途中）",
    unavailable: "読み取れず",
  };
  const ledger = `申請結果を保存した回の支払いは「${runs[savedRun]}」、世界の控えは${sources[paid]}`;
  const reservation = counted && row.get(counted.reservationId);
  if (!saved) add("payment", "changing", ledger);
  else if (paid === "unavailable") add("payment", "read-failed", ledger);
  else if (paid === "pending") add("payment", "changing", ledger);
  else if (paid === "present")
    add(
      "payment",
      savedRun === "failed" || savedRun === "empty"
        ? "not-recorded"
        : counted
          ? "match"
          : "mismatch",
      savedRun === "failed" || savedRun === "empty"
        ? `${ledger}。同じ要求の別の実行が払っていますが、どの予約から払ったかの記録はありません`
        : `${ledger}。${counted ? "回数も数えています" : "回数は数えていません"}`,
    );
  else if (!counted)
    add("payment", "not-applicable", `${ledger}。数えた予約がありません`);
  else if (savedRun === "none" || savedRun === "empty")
    add("payment", "not-applicable", ledger);
  else if (savedRun !== "unrecorded") add("payment", "mismatch", ledger);
  else if (!reservation)
    add(
      "payment",
      "removed",
      `${ledger}。予約の行が残っておらず、報酬があったか分かりません`,
    );
  else if (!reservation.reward || reservation.actor_id === request.actor_id)
    add(
      "payment",
      "not-applicable",
      `${ledger}。報酬のない予約か、依頼した本人の行動です`,
    );
  else if (!reservation.reward.remaining)
    add(
      "payment",
      "not-recorded",
      `${ledger}。残額は0で、数えたときに残っていたかの記録はありません`,
    );
  else
    add(
      "payment",
      "mismatch",
      `${ledger}。数えた予約には、払っていない報酬が${reservation.reward.remaining}個残っています`,
    );

  // 判定の対象と、支払い元の予約。支払い元は、直接の記録がなければ推定しない。
  if (paid === "present")
    add(
      "payer",
      !payer || !target
        ? "not-recorded"
        : payer === target.reservationId
          ? "match"
          : "mismatch",
      `支払い元は${payer ? `予約${payer}` : "直接の記録がなく、分かりません"}。判定の対象は${target ? `予約${target.reservationId}` : "記録がありません"}`,
    );
  else
    add(
      "payer",
      paid === "absent"
        ? "not-applicable"
        : paid === "pending"
          ? "changing"
          : "read-failed",
      `世界の支払いの控えは${sources[paid]}`,
    );

  // この申請が作った予約。
  const made = follow(id);
  const approved = request.state === "receiving" && world === "present";
  const creates =
    request.arrival ||
    approved ||
    (recovered && request.success && trace?.creates) ||
    (recovered && escrowed);
  if (!saved)
    add("reservation", "changing", "申請の結果はまだ保存されていません");
  else if (!creates)
    if (recovered && !receipts) add("reservation", "read-failed", unread);
    else if (recovered && request.success && !trace)
      add(
        "reservation",
        "not-recorded",
        "手番の終了後に回収した申請で、予約を作る申請だったかの記録がありません",
      );
    else add("reservation", "not-applicable", "予約を作らない申請です");
  else if (made.state !== "unknown")
    add(
      "reservation",
      "match",
      made.current
        ? "作った予約が残っています"
        : "作った予約は、成立か取りやめで終わっています",
      id,
    );
  else if (!receipts) add("reservation", "read-failed", unread, id);
  else if (recovered)
    add(
      "reservation",
      "mismatch",
      `${escrowed ? "報酬の取り置き" : "予約を作る判定"}は世界に確定しましたが、予約が作られた記録がありません`,
      id,
    );
  else
    add(
      "reservation",
      "removed",
      "申請は予約を作っていますが、予約の行と終了の記録がどちらも残っていません",
      id,
    );

  // 予約に残る報酬と、世界の取り置き。
  const rewarded = facts.reservations.filter(
    (r) => r.reward && "escrowId" in r.reward,
  );
  for (const { id: at, reward } of rewarded) {
    const held = holds?.get((reward as { escrowId: string }).escrowId) ?? 0;
    const settling = Object.values(commits(at)).some((commit) =>
      receipts?.has(commit),
    );
    add(
      "escrow",
      !holds
        ? "read-failed"
        : held === reward!.remaining
          ? "match"
          : settling
            ? "changing"
            : "mismatch",
      holds
        ? `予約の残額は${reward!.remaining}個、世界の取り置きは${held}個`
        : unread,
      at,
    );
  }
  if (saved && escrowed && !made.current)
    if (!holds) add("escrow", "read-failed", unread, id);
    else if (holds.has(derivedId(id + ":escrow")))
      add(
        "escrow",
        "mismatch",
        `予約がないのに、最初の取り置きが${holds.get(derivedId(id + ":escrow"))}個残っています`,
        id,
      );
    else
      add(
        "escrow",
        made.state === "unknown" ? "removed" : "match",
        made.state === "unknown"
          ? "最初の取り置きは世界になく、解いたか払ったかを示す予約の記録も残っていません"
          : "予約は終わり、最初の取り置きも残っていません",
        id,
      );
  if (!checks.some(({ item }) => item === "escrow"))
    add(
      "escrow",
      receipts ? "not-applicable" : "read-failed",
      receipts ? "取り置きのある予約がありません" : unread,
    );

  const roles = new Map<
    string,
    Report["reservations"][number]["roles"][number][]
  >();
  for (const [role, root] of [
    ["created", creates ? id : undefined],
    ["target", target?.reservationId],
    ["counted", counted?.reservationId],
  ] as const)
    if (root) roles.set(root, [...(roles.get(root) ?? []), role]);

  return {
    completeness: receipts && holds ? "complete" : "partial",
    missing: checks.flatMap(({ item, reservationId, reason }) =>
      reason
        ? [{ item: reservationId ? `${item}:${reservationId}` : item, reason }]
        : [],
    ),
    worldId: facts.worldId,
    requestId: id,
    request: {
      command: request.command,
      receivedAt: request.received_at?.toISOString() ?? null,
      state: !saved
        ? "unfinished"
        : request.state === "receiving" || request.state === "cancelled"
          ? request.state
          : recovered
            ? "recovered"
            : "completed",
      judgment:
        request.success === null
          ? "unknown"
          : request.success
            ? "success"
            : "failure",
      ...(request.selected !== -1 && { selected: request.selected }),
      world,
    },
    payment: { savedRun, receipt: paid, from: payer },
    reservations: [...roles].map(([reservationId, roles]) => {
      const { current, state } = follow(reservationId);
      const reward = current?.reward;
      return {
        reservationId,
        roles,
        state,
        currentId: current?.id ?? null,
        requirements: (current?.requirements ?? []).map(
          ({ count, provided }) => ({ count, provided }),
        ),
        reward: reward
          ? {
              each: reward.count,
              remaining: reward.remaining,
              held:
                holds && "escrowId" in reward
                  ? (holds.get(reward.escrowId) ?? 0)
                  : null,
            }
          : null,
      };
    }),
    checks,
  };
}

/** 記録を書き換えずに読む。グラフを挟んで前後に読み、変わっていれば処理の途中として扱う。 */
export async function readPlayRequest(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<WorldStore, "receipts" | "holds">,
  worldId: string,
  id: string,
  source: { observedAt: string; graph: string | null; within: ReadWithin },
): Promise<Report> {
  const read = () =>
    readSnapshot(pool, async (db) => {
      const request = (
        await db.query<RequestRow>(
          `SELECT r.command,r.actor_id,r.received_at,
            CASE WHEN r.result IS NOT NULL THEN coalesce(r.result->>'state','saved') END AS state,
            starts_with(r.result#>>'{action,message}',$3) AS recovered,r.result->>'commitId' AS commit_id,
            (r.result->>'spentSp')::int AS spent,CASE WHEN r.sp_user IS NULL THEN 0 ELSE r.sp_amount END AS charged,
            CASE WHEN jsonb_typeof(o.v->'success')='boolean' THEN (o.v->>'success')::boolean END AS success,
            CASE jsonb_typeof(o.a) WHEN 'number' THEN (o.a#>>'{}')::int WHEN 'null' THEN NULL ELSE -1 END AS selected,
            r.result->'arrival' IS NOT NULL AS arrival,r.result->'advanced' AS advanced
          FROM bot_request r CROSS JOIN LATERAL (SELECT v,CASE WHEN jsonb_typeof(v#>'{setting,advances}')='array' THEN v#>'{setting,advances,0}' ELSE v#>'{setting,advances}' END AS a
            FROM (SELECT coalesce(r.result->'outcome',r.outcome) AS v) x) o
          WHERE r.world_id=$1 AND r.id=$2`,
          [worldId, id, recoveredMessage],
        )
      ).rows[0];
      if (!request)
        throw new AccessError(
          404,
          "PLAY_REQUEST_NOT_FOUND",
          "この世界に申請の記録がありません。品の提供（provide）の申請は、この照会の対象外です",
        );
      const roots = [id, request.advanced?.reservationId];
      const ids = [
        ...new Set(roots.flatMap((root) => (root ? stages(root) : []))),
      ];
      return {
        ids,
        request,
        reservations: (
          await db.query<ReservationRow>(
            "SELECT id,actor_id,requirements,reward FROM bot_reservation WHERE world_id=$1 AND id=ANY($2::uuid[]) ORDER BY id",
            [worldId, ids],
          )
        ).rows,
        notices: (
          await db.query<{ id: string }>(
            "SELECT id FROM player_notice WHERE world_id=$1 AND id=ANY($2::uuid[]) ORDER BY id",
            [worldId, ids.map((at) => derivedId(at + ":notice"))],
          )
        ).rows.map((notice) => notice.id),
        // 世界の書き込みは、この鍵のロックの中で確定する。待たずに、持ち主がいるかだけを見る。
        locked: (
          await db.query<{ locked: boolean }>(
            `SELECT EXISTS(SELECT 1 FROM pg_locks,hashtextextended($1,225) AS key WHERE locktype='advisory' AND granted AND mode='ExclusiveLock'
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
              AND classid=((key>>32)&4294967295)::oid AND objid=(key&4294967295)::oid AND objsubid=1) AS locked`,
            [worldId],
          )
        ).rows[0]!.locked,
      };
    });
  const before = await read();
  // 取り置きを先に読む。解いた後に読めば、続けて読む確定記録で処理の途中と分かる。
  const holds =
    source.graph === null
      ? undefined
      : await source.within((config) =>
          store.holds(
            source.graph!,
            [
              derivedId(id + ":escrow"),
              ...before.reservations.flatMap(({ reward }) =>
                reward && "escrowId" in reward ? [reward.escrowId] : [],
              ),
            ],
            config,
          ),
        );
  const receipts =
    source.graph === null
      ? undefined
      : await source.within((config) =>
          store.receipts(
            source.graph!,
            [
              id,
              ...(before.request.commit_id ? [before.request.commit_id] : []),
              derivedId(id + ":escrow-commit"),
              derivedId(id + ":reward"),
              ...before.ids.flatMap((at) => Object.values(commits(at))),
            ],
            config,
          ),
        );
  const after = await read();
  return PlayRequestReport.parse({
    observedAt: source.observedAt,
    ...comparePlayRequest({
      worldId,
      id,
      request: before.request,
      reservations: before.reservations,
      notices: before.notices,
      receipts: receipts && new Set(receipts.map((r) => r.commitId)),
      holds,
      changing:
        before.locked ||
        after.locked ||
        JSON.stringify(before) !== JSON.stringify(after),
    }),
  });
}
