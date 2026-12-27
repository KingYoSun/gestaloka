import type pg from "pg";
import { selection } from "../llm/selection.js";
import { derivedId } from "../world/model.js";
import type { WorldStore } from "../world/store.js";

type Target = { id: string; index: number };
type Advance = { reservationId: string; requirement: number };

/**
 * 申請と予約の対応。bot_request の行に置き、申請と同時に消える（ADR-243）。
 * IDと番号と区分だけを持つ。予約名・要件名・本文は入れない。
 * 列がない版で受け付けた申請は null のままにし、後から一部だけを書き足さない。
 */
export type ReservationTrace = {
  // 判定に使った候補。並び順が候補番号（1始まり）。空は、探したが候補がない。
  candidates?: Target[];
  // 報酬の残りを決められず、候補から外した予約。再送でも同じ予約を外し、番号の並びを変えない（#1747）。
  unsettled?: string[];
  // 候補を探さない申請。
  unsearched?: true;
  // 申請者が予約と要件を指定した。対象は候補1。
  explicit?: true;
  // 照合で選んだ番号。null は該当なし、省略は照合していない。
  chosen?: number | null;
  // 候補ごとの要件との一致。null は判断できない。
  fits?: (boolean | null)[];
  // 予約を作る申請。reward は1回分の個数で、省略は報酬なし。申請の報酬は必ず取り置く（ADR-190）。
  create?: { reward?: number };
  end?:
    | "counted"
    // 予約を作った。別の予約も数えたかは、結果（advanced）で見る。
    | "reserved"
    // 相手の承認待ち。承認されたかは、要求IDの確定記録で確かめる。
    | "receiving"
    | "no_match"
    | "not_rolled"
    | "failed"
    | "refused"
    // 判定に成功したが、数えられる予約が残っていなかった。
    | "closed"
    // 手番終了の精算。turn_ended は世界に確定済みで、予約には反映していない。
    | "turn_ended"
    | "cancelled"
    // 却下で判定を破棄した。結果はない。
    | "discarded";
  // 報酬の支払い。now は、この結果を保存した処理が新たに払った。earlier は中断した前の実行で支払い済みで、
  // どの予約が払ったかはこの記録から分からない。empty は残額がなく払っていない。
  paid?: "now" | "earlier" | "failed" | "empty";
  // 手番終了の精算で、取り置く予定だった総数。
  escrow?: number;
};

export type Verdicts = Record<string, boolean | null>;

// chosen がないのは、根拠が足りず選べなかった照合。
export const matchTrace = (
  chosen: number | null | undefined,
  verdicts: Verdicts,
): ReservationTrace => ({
  ...(chosen !== undefined && { chosen }),
  fits: Object.keys(verdicts)
    .filter((key) => key.startsWith("advance"))
    .map((_, i) => verdicts["advance" + i] ?? null),
});

type Received = {
  command: string;
  waitMinutes?: unknown;
  when?: unknown;
  requirements?: unknown;
  growth?: unknown;
  reward?: { count: number };
  advances?: (Advance & { auto?: true })[] | null;
  unsettled?: Advance[];
};
// 受付時の対応。選択式では、見積もりで照合した一致も添える。
export function receivedTrace(input: object): ReservationTrace | null {
  const { command, advances, unsettled, reward, ...plan } = input as Received;
  if (command !== "update") return null;
  const create =
    plan.waitMinutes || plan.when || plan.requirements || plan.growth
      ? { create: { ...(reward && { reward: reward.count }) } }
      : undefined;
  if (advances === undefined) return create ?? { unsearched: true };
  const { progress, verdicts } = selection.getStore()?.advance ?? {};
  return {
    ...create,
    candidates: (advances ?? []).map(({ reservationId, requirement }) => ({
      id: reservationId,
      index: requirement,
    })),
    ...(unsettled && {
      unsettled: [...new Set(unsettled.map((a) => a.reservationId))],
    }),
    ...(advances?.length && !advances[0]!.auto && { explicit: true as const }),
    ...(progress && verdicts && matchTrace(progress.advances, verdicts)),
  };
}

// 受付時に、照合か申請者が決めた対象。
export const selected = ({ candidates, explicit, chosen }: ReservationTrace) =>
  chosen === undefined
    ? explicit && candidates?.[0]
    : candidates?.[(chosen ?? 0) - 1];
type Judged = {
  success?: boolean;
  roll?: number;
  setting?: { advances?: number | [number] | null };
};
// 保存する結果から、予約に反映したかと理由を決める。
export function reservationEnd(
  result: Record<string, unknown>,
  searched = false,
): NonNullable<ReservationTrace["end"]> {
  const judged = result.outcome as Judged | undefined;
  const advanced = result.advanced as
    { counted: boolean; reservationId?: string } | undefined;
  if (result.state === "receiving") return "receiving";
  if (result.arrival) return "reserved";
  if (advanced?.counted) return "counted";
  if (judged?.roll === undefined)
    return judged?.success ? "not_rolled" : "refused";
  const [number] = [judged.setting?.advances].flat();
  if (number === null || (searched && !number && !advanced?.reservationId))
    return "no_match";
  return judged.success ? "closed" : "failed";
}

// 世界の確定記録。pending は処理の途中で、まだないとは言えない。
type Receipted = "present" | "absent" | "pending" | "unavailable";
export type ReservationRecord = {
  requestId: string;
  command: string | null;
  // none は候補0件、unsearched は候補を探さない申請。create は候補を探さずに予約を作る申請で、
  // 別の予約も進める申請は candidates になる。作る申請かは create の有無で見る。
  // missing は、旧記録と、この列を知らない版が判定か結果の保存をした申請。推定で補わない。
  kind: "candidates" | "none" | "create" | "unsearched" | "missing";
  // 保存した結果の状態。結果がなければ、running は処理中か再送待ち、ending は手番終了の精算待ち、
  // absent は判定に至らないか断られた申請。
  state: string;
  candidates: {
    number: number;
    reservationId: string;
    requirement: number;
    fit: "match" | "mismatch" | "undecided" | "not_asked";
  }[];
  // 申請者が指定したか、照合で選んだか。照合の該当なしは number が null。
  // none は、照合していないか、照合しても選ぶ前に断られた。
  selection: {
    by: "applicant" | "judgment" | "none";
    number: number | null;
  };
  // 作る予定の予約。reward は1回分の個数で、0は報酬なし。
  create?: { reservationId: string; reward: number; escrow?: number };
  judgment: "success" | "failure" | "unknown";
  world: Record<"request" | "escrow", Receipted>;
  count: {
    status: "counted" | "not_counted" | "unknown";
    // 数えた先が受付時の対象と同じか。数えていないか、比べる記録がなければ null。
    asSelected: boolean | null;
    reservationId?: string;
    requirement?: number;
    provided?: number;
  };
  end: ReservationTrace["end"] | null;
  // 1回分の報酬。savedRun と receipt は別の事実で、failed でも、同じ要求の別の実行が払った控えがあり得る。
  payment: {
    // 申請の結果を保存した回の支払い処理。照会をやり直しても変わらない。
    // none は支払い処理をしていない。unrecorded は、結果がまだないか、記録がない。
    savedRun: "created" | "reused" | "failed" | "empty" | "none" | "unrecorded";
    // 同じ要求の、世界側の支払いの控え。
    receipt: Receipted;
    // 支払い元の予約。結果を保存した回が新たに払ったときだけ示し、候補が1件でも推定しない。
    from: string | null;
    // 払っていないとは言えず、支払い元も決められない理由。控えがあれば savedRun、なければ控えを読めない理由。
    unknown?: string;
  };
};

const paidNames = {
  now: "created",
  earlier: "reused",
  failed: "failed",
  empty: "empty",
} as const;
const fitNames = new Map<
  boolean | null | undefined,
  "match" | "mismatch" | "undecided"
>([
  [true, "match"],
  [false, "mismatch"],
  [null, "undecided"],
]);

/**
 * 判定に使った記録を読む式。r は bot_request、p は bot_plan。
 * 結果の保存前は、判定の計画と共にある記録だけを使う。計画の行がなければ、受け付けたときの記録を返す。
 */
export const traceColumn = `CASE WHEN r.result IS NULL AND p.id IS NOT NULL AND NOT r.reservation ? 'unsearched'
  THEN CASE WHEN p.plan IS NULL THEN p.checkpoint->'trace' ELSE p.plan->'trace' END ELSE r.reservation END`;

/**
 * 根拠に使える記録を返す。null は欠測で、候補なしや加算なしとは扱わない。
 * 結果と同じSQL文で end を残すので、結果があって end がない記録は、その結果の判定に使ったと言えない。
 */
export const usableTrace = (trace: ReservationTrace | null, saved: boolean) =>
  saved && !trace?.unsearched && (!trace?.end || trace.end === "discarded")
    ? null
    : trace;

/**
 * 対象世界の申請について、予約との対応を読む。権限は、呼ぶ側が読む前に確かめる。
 * 別の世界の要求と、ない要求は、どちらも結果に含めない。
 */
export async function readReservationTraces(
  db: Pick<pg.Pool, "query">,
  store: Pick<WorldStore, "receipts">,
  worldId: string,
  requestIds: readonly string[],
): Promise<Map<string, ReservationRecord>> {
  const { rows } = await db.query<{
    id: string;
    command: string | null;
    trace: ReservationTrace | null;
    state: string | null;
    ended: boolean | null;
    success: boolean | null;
    advanced:
      | ({ counted: boolean; provided: number } & (
          Advance | { reservationId?: never }
        ))
      | null;
    graph: string | null;
  }>(
    `SELECT r.id,r.command,${traceColumn} AS trace,p.ended,
      CASE WHEN r.result IS NOT NULL THEN coalesce(r.result->>'state','saved') END AS state,
      CASE WHEN jsonb_typeof(r.result#>'{outcome,success}')='boolean' THEN (r.result#>>'{outcome,success}')::boolean END AS success,
      r.result->'advanced' AS advanced,c.world_id AS graph
     FROM bot_request r JOIN world_construction c ON c.id=r.world_id LEFT JOIN bot_plan p ON p.id=r.id
     WHERE r.world_id=$1 AND r.id=ANY($2::uuid[])`,
    [worldId, requestIds],
  );
  const commits = (id: string) => ({
    request: id,
    escrow: derivedId(id + ":escrow-commit"),
    reward: derivedId(id + ":reward"),
  });
  const graph = rows[0]?.graph;
  // 世界の記録を読めなくても、申請の行から分かることは返す。
  const found = graph
    ? await store
        .receipts(
          graph,
          rows.flatMap(({ id }) => Object.values(commits(id))),
        )
        .then(
          (receipts) => new Set(receipts.map(({ commitId }) => commitId)),
          () => undefined,
        )
    : undefined;
  const describe = (row: (typeof rows)[number]): ReservationRecord => {
    const { id, command, advanced } = row;
    const saved = row.state !== null;
    const trace = usableTrace(row.trace, saved) ?? {};
    const { candidates, create, chosen, end } = trace;
    const waiting = !saved && row.ended !== null;
    const ids = commits(id);
    const world = (commit: string): Receipted =>
      !found
        ? "unavailable"
        : found.has(commit)
          ? "present"
          : waiting
            ? "pending"
            : "absent";
    const kind = candidates
      ? candidates.length
        ? "candidates"
        : "none"
      : create
        ? "create"
        : trace.unsearched || (command && command !== "update")
          ? "unsearched"
          : "missing";
    const known = saved && kind !== "missing";
    const target = selected(trace) || undefined;
    const reward = world(ids.reward);
    const savedRun = trace.paid
      ? paidNames[trace.paid]
      : end && end !== "discarded"
        ? "none"
        : "unrecorded";
    const from =
      (reward === "present" &&
        savedRun === "created" &&
        advanced?.reservationId) ||
      null;
    return {
      requestId: id,
      command,
      kind,
      state:
        row.state ?? (waiting ? (row.ended ? "ending" : "running") : "absent"),
      candidates: (candidates ?? []).map(({ id, index }, i) => ({
        number: i + 1,
        reservationId: id,
        requirement: index,
        fit: fitNames.get(trace.fits?.[i]) ?? "not_asked",
      })),
      selection: trace.explicit
        ? { by: "applicant", number: 1 }
        : {
            by: chosen === undefined ? "none" : "judgment",
            number: chosen ?? null,
          },
      ...(create && {
        create: {
          reservationId: id,
          reward: create.reward ?? 0,
          ...(trace.escrow !== undefined && { escrow: trace.escrow }),
        },
      }),
      judgment:
        row.success === null ? "unknown" : row.success ? "success" : "failure",
      world: {
        request: world(ids.request),
        escrow: world(ids.escrow),
      },
      count: {
        status: advanced?.counted
          ? "counted"
          : advanced || known
            ? "not_counted"
            : "unknown",
        asSelected:
          advanced?.counted && target
            ? target.id === advanced.reservationId &&
              target.index === advanced.requirement
            : null,
        ...(advanced?.reservationId && {
          reservationId: advanced.reservationId,
          requirement: advanced.requirement,
          provided: advanced.provided,
        }),
      },
      end: end ?? null,
      payment: {
        savedRun,
        receipt: reward,
        from,
        ...(reward !== "absent" &&
          !from && { unknown: reward === "present" ? savedRun : reward }),
      },
    };
  };
  return new Map(rows.map((row) => [row.id, describe(row)]));
}
