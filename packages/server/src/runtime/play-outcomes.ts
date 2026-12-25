import pg from "pg";
import type { z } from "zod";
import {
  PlayOutcomeDimensions,
  PlayOutcomesQuery,
  PlayOutcomesReport,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { readSnapshot, readWithin } from "./observation.js";
import type { WorldStore } from "../world/store.js";

type Dimensions = typeof PlayOutcomeDimensions;
type Cell = { [K in keyof Dimensions]: z.infer<Dimensions[K]> };
type Report = z.infer<typeof PlayOutcomesReport>;
type Trace = {
  candidates?: { id: string; index: number }[];
  explicit?: true;
  chosen?: number | null;
  fits?: (boolean | null)[];
  create?: unknown;
  // 候補を探さない申請の印。
  unsearched?: true;
  end?: string;
};
type Row = {
  id: string;
  command: string | null;
  person: string | null;
  saved: boolean;
  processing: boolean;
  state: string | null;
  charged: boolean;
  sp: number;
  reserved: number;
  verdicts: boolean[] | null;
  rolled: boolean;
  success: boolean | null;
  drawn: boolean;
  advanced: {
    counted?: boolean;
    reservationId?: string;
    requirement?: number;
  } | null;
  trace: Trace | null;
};

const names = Object.keys(PlayOutcomeDimensions) as (keyof Dimensions)[];
// 加算は応答の記録だけで確かめ、ここには含めない。
const ends: Record<string, Cell["count"]> = {
  no_match: "noMatch",
  not_rolled: "notRolled",
  refused: "refused",
  failed: "failed",
  closed: "closed",
  cancelled: "cancelled",
  discarded: "discarded",
  turn_ended: "turnEnded",
  receiving: "pending",
};
// 必ず判定か審査をする操作と、内容によって判定する操作。ほかの操作は判定の対象外。
const judged = new Set(
  "update create create-batch explore oppose demand rename blueprint-start draw".split(
    " ",
  ),
);
const sometimesJudged = new Set(
  "say npc-action vehicle-request-control".split(" "),
);

function judgment(r: Row): Cell["judgment"] {
  // 取り消した申請の出目は成立しなかった判定なので、成否に数えない（#424）。
  if (r.state === "cancelled") return "unknown";
  if (r.verdicts?.length) {
    const won = r.verdicts.filter(Boolean).length;
    return won === r.verdicts.length ? "succeeded" : won ? "partial" : "failed";
  }
  if (r.success !== null) return r.success ? "succeeded" : "failed";
  return !r.command ||
    (judged.has(r.command) && !r.drawn) ||
    (sometimesJudged.has(r.command) && !r.saved)
    ? "unknown"
    : "notApplicable";
}

function sp(r: Row): Cell["sp"] {
  if (r.charged) return r.saved ? "spent" : "unsettled";
  if (!r.saved && r.reserved) return "reserved";
  if (r.saved && r.state !== "cancelled") return "none";
  // 出目とSPは同時に記帳するので、取消後も新しい出目が残っていれば、記帳した分を戻している。
  // ほかの取消と却下は、確保したことがあるかの記録が残らない。
  return r.saved && r.rolled ? "returned" : "unknown";
}

function reservation(
  r: Row,
): Pick<Cell, "candidates" | "fit" | "chosen" | "count" | "target"> {
  const t = r.trace,
    skipped = {
      candidates: "notApplicable",
      fit: "notApplicable",
      chosen: "notApplicable",
      count: "notApplicable",
      target: "notApplicable",
    } as const;
  if ((r.command && r.command !== "update") || t?.unsearched || t?.create)
    return skipped;
  const found = t?.candidates,
    counted = r.advanced?.counted;
  if (found && !found.length) return { ...skipped, candidates: "none" };
  const count: Cell["count"] = counted
    ? "counted"
    : (r.state === "cancelled" ? "cancelled" : t?.end && ends[t.end]) ||
      (counted === false
        ? "notCounted"
        : r.saved || !found
          ? "unknown"
          : "pending");
  // 照合の番号がなくても、申請者が指定した予約は候補1を対象にする。
  const number = t?.chosen === undefined && t?.explicit ? 1 : t?.chosen,
    aimed = number ? found?.[number - 1] : undefined;
  const target: Cell["target"] =
    count === "unknown" || count === "pending"
      ? "countUnknown"
      : count !== "counted"
        ? "notCounted"
        : !found ||
            number === undefined ||
            (number && !aimed) ||
            !r.advanced?.reservationId
          ? "targetUnknown"
          : aimed?.id === r.advanced.reservationId &&
              aimed.index === r.advanced.requirement
            ? "same"
            : "different";
  if (!found)
    return {
      candidates: t ? "partialRecord" : "noRecord",
      fit: "unknown",
      chosen: "unknown",
      count,
      target,
    };
  const fits = found.map((_, i) => t.fits?.[i]);
  return {
    candidates: "present",
    fit: fits.includes(true)
      ? "match"
      : fits.includes(null)
        ? "undecided"
        : fits.includes(false)
          ? "mismatch"
          : "notAsked",
    chosen:
      t.chosen === undefined
        ? "notAsked"
        : t.chosen === null
          ? "none"
          : "chosen",
    count,
    target,
  };
}

/**
 * 共有用に件数を5件きざみで丸め、伏せる区分を null にする。
 * 受付者が5人未満の区分を伏せ、伏せた区分が1つか合わせて5人未満なら、人数の少ない順に続けて伏せる。
 * 伏せるかを人数だけで決め、どの表にも伏せた区分を残すので、ほかの区分や表から件数の上限は決まらない。
 */
export function maskCounts(
  counts: Record<string, { n: number; people: ReadonlySet<string> }>,
): Record<string, number | null> {
  const cells = Object.entries(counts).sort(
    ([, a], [, b]) => a.people.size - b.people.size,
  );
  const hidden = cells.filter(([, c]) => c.people.size < 5);
  const enough = () => {
    const some = hidden.filter(([, c]) => c.people.size);
    return some.length
      ? some.length > 1 &&
          new Set(some.flatMap(([, c]) => [...c.people])).size >= 5
      : hidden.length > 0;
  };
  for (const cell of cells.slice(hidden.length)) {
    if (enough()) break;
    hidden.push(cell);
  }
  const names = new Set(hidden.map(([key]) => key));
  // 並び順から大小が分からないように、元の順で返す。
  return Object.fromEntries(
    Object.entries(counts).map(([key, { n }]) => [
      key,
      names.has(key) ? null : Math.round(n / 5) * 5,
    ]),
  );
}

async function readRows(
  db: Pick<pg.PoolClient, "query">,
  q: z.infer<typeof PlayOutcomesQuery>,
  limit: number,
) {
  // 上限を超える分は、その受付時刻の手前で区切る。同じ時刻の申請は分けない。
  const cut = (
    await db.query<{ at: Date }>(
      `SELECT date_trunc('milliseconds',received_at) AS at FROM bot_request
         WHERE world_id=$1 AND received_at>=$2 AND received_at<$3 ORDER BY received_at OFFSET $4 LIMIT 1`,
      [q.worldId, q.from, q.to, limit],
    )
  ).rows[0]?.at.toISOString();
  const end = cut ?? q.to;
  // 受付時刻のない旧記録は、#424 と同じ規則で日だけを決める。
  const dated = (
    await db.query<{ id: string; place: string }>(
      `SELECT id,CASE WHEN at IS NULL THEN 'undated' WHEN at>=$3 OR at+interval '1 day'<=$2 THEN 'out'
           WHEN at>=$2 AND at+interval '1 day'<=$3 THEN 'in' ELSE 'timeOfDay' END AS place
         FROM (SELECT id,COALESCE(sp_reset,(result->'dailySp'->>'resetsAt')::timestamptz)-interval '1 day' AS at
           FROM bot_request WHERE world_id=$1 AND received_at IS NULL LIMIT $4) r`,
      [q.worldId, q.from, end, limit + 1],
    )
  ).rows;
  const old =
    dated.length > limit
      ? null
      : {
          timeOfDay: dated.filter((r) => r.place === "timeOfDay").length,
          undated: dated.filter((r) => r.place === "undated").length,
        };
  const rows = (
    await db.query<Row>(
      `SELECT r.id,COALESCE(r.command,r.result->'action'->>'command') AS command,COALESCE(r.user_id,r.sp_user) AS person,
          r.result IS NOT NULL AS saved,a.request_id IS NOT NULL AS processing,r.result->>'state' AS state,
          r.sp_user IS NOT NULL AS charged,r.sp_amount AS sp,
          CASE WHEN a.sp_user IS NULL THEN 0 ELSE a.sp_amount END AS reserved,
          CASE WHEN jsonb_typeof(r.creation_rolls)='array' THEN jsonb_path_query_array(r.creation_rolls,'$[*].success') END AS verdicts,
          COALESCE(jsonb_path_exists(r.creation_rolls,'$[*] ? (exists(@.roll) && !(@.repeated==true))'),false) AS rolled,
          (SELECT v::boolean FROM unnest(ARRAY[o.v->'success',o.v->'accepted']) v WHERE jsonb_typeof(v)='boolean' LIMIT 1) AS success,
          COALESCE(o.v ? 'table',false) AS drawn,r.result->'advanced' AS advanced,r.reservation AS trace
         FROM bot_request r
         LEFT JOIN bot_adjudication a ON r.result IS NULL AND a.world_id=r.world_id AND a.actor_id=r.actor_id
           AND a.request_id=r.id AND a.expires_at>clock_timestamp()
         CROSS JOIN LATERAL (SELECT COALESCE(r.result->'outcome',r.outcome#>'{creationPlan,outcome}',r.outcome->'outcome',r.outcome) AS v) o
         WHERE r.world_id=$1 AND ((r.received_at>=$2 AND r.received_at<$3) OR r.id=ANY($4::uuid[]))`,
      [
        q.worldId,
        q.from,
        end,
        old ? dated.filter((r) => r.place === "in").map((r) => r.id) : [],
      ],
    )
  ).rows;
  return { rows, old, cut };
}

/**
 * 期間内に受け付けた申請を、要求IDごとに1件として分類する（#1755）。
 * 権限と世界の有無は呼ぶ側が読む前に確かめる。読むだけで、判定・再送・補正はしない。
 */
export async function readPlayOutcomes(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<WorldStore, "receipts">,
  input: z.input<typeof PlayOutcomesQuery>,
  { observedAt, graph }: { observedAt: string; graph: string | null },
  // 1回に数える申請の上限と、SQLの1文・世界の読み取りごとの時間の上限。
  { limit = 5000, timeoutMs = 5000 } = {},
): Promise<Report> {
  const q = PlayOutcomesQuery.parse(input),
    shared = q.view === "shared";
  const report: Report = {
    observedAt,
    completeness: "unavailable",
    missing: [],
    from: q.from,
    to: q.to,
    coveredTo: null,
    unplaced: null,
    totals: null,
  };
  if (shared && Date.parse(q.to) > Date.parse(observedAt))
    throw new AccessError(
      409,
      "SHARED_PERIOD_OPEN",
      "共有用の集計は、期間が終わってから読んでください",
    );
  let rows: Row[],
    old: { timeOfDay: number; undated: number } | null,
    cut: string | undefined;
  try {
    ({ rows, old, cut } = await readSnapshot(
      pool,
      (db) => readRows(db, q, limit),
      timeoutMs,
    ));
    report.coveredTo = cut ?? q.to;
    if (cut) report.missing.push({ item: "requests", reason: "truncated" });
    if (!old) report.missing.push({ item: "unplaced", reason: "truncated" });
  } catch (error) {
    if (!(error instanceof pg.DatabaseError && error.code === "57014"))
      throw error;
    // 時間切れでは、途中までの件数を返さない。
    report.missing.push({ item: "requests", reason: "read-failed" });
    return PlayOutcomesReport.parse(report);
  }
  // 世界の確定記録は別のデータベースにあり、上の読み取りと同じ時点にはならない。
  const open = rows.filter((r) => !r.saved).map((r) => r.id);
  const committed = new Set<string>();
  if (graph && open.length) {
    const receipts = await readWithin(store.receipts(graph, open), timeoutMs);
    for (const { commitId } of receipts ?? []) committed.add(commitId);
    if (!receipts)
      report.missing.push({ item: "result.committed", reason: "read-failed" });
  }
  report.completeness = report.missing.length ? "partial" : "complete";
  const groups = new Map<string, NonNullable<Report["rows"]>[number]>();
  const tally = () => ({ n: 0, people: new Set<string>() });
  type Tally = Record<string, ReturnType<typeof tally>>;
  const totals = Object.fromEntries([
    ["requests", { all: tally() }],
    ["command", { unknown: tally() }],
    ...names.map((name) => [
      name,
      Object.fromEntries(
        PlayOutcomeDimensions[name].options.map((o) => [o, tally()]),
      ),
    ]),
  ]) as Record<keyof Cell | "requests" | "command", Tally>;
  for (const r of rows) {
    const cell: Cell = {
      result: r.saved
        ? "saved"
        : committed.has(r.id)
          ? "committed"
          : r.processing
            ? "processing"
            : "unsaved",
      cancelled: !r.saved
        ? "undecided"
        : r.state === "cancelled"
          ? "yes"
          : "no",
      judgment: judgment(r),
      sp: sp(r),
      ...reservation(r),
    };
    const key = JSON.stringify([r.command, cell]);
    let group = groups.get(key);
    if (!group)
      groups.set(
        key,
        (group = { command: r.command, ...cell, requests: 0, spAmount: 0 }),
      );
    group.requests++;
    group.spAmount +=
      cell.sp === "reserved" ? r.reserved : r.charged ? r.sp : 0;
    for (const [name, value] of [
      ["requests", "all"],
      ["command", r.command ?? "unknown"],
      ...names.map((name) => [name, cell[name]] as const),
    ] as const) {
      const one = (totals[name][value] ??= tally());
      one.n++;
      if (r.person) one.people.add(r.person);
    }
  }
  // 途中までの範囲を共有すると、続きとの差から少数の申請が分かる。
  if (shared && report.completeness !== "complete")
    return PlayOutcomesReport.parse({ ...report, coveredTo: null });
  totals.command = Object.fromEntries(
    Object.entries(totals.command).sort(([a], [b]) => a.localeCompare(b)),
  );
  const { requests, ...rest } = Object.fromEntries(
    Object.entries(totals).map(([name, counts]) => [
      name,
      shared
        ? maskCounts(counts)
        : Object.fromEntries(
            Object.entries(counts).map(([key, { n }]) => [key, n]),
          ),
    ]),
  );
  // 伏せた操作は名前も出さない。少数の操作があったこと自体が分かるため。
  if (shared)
    rest.command = Object.fromEntries(
      Object.entries(rest.command!).filter(([, n]) => n !== null),
    );
  // 共有用では、件数を伏せた区分に欠測があることも示さない。
  for (const [item, name, value] of [
    ["judgment", "judgment", "unknown"],
    ["sp", "sp", "unknown"],
    ["reservation", "candidates", "partialRecord"],
    ["reservation", "candidates", "noRecord"],
    ["target", "target", "targetUnknown"],
  ] as const)
    if (rest[name]![value] && !report.missing.some((m) => m.item === item))
      report.missing.push({ item, reason: "not-recorded" });
  if (!shared && old && old.timeOfDay + old.undated)
    report.missing.push({ item: "receivedAt", reason: "not-recorded" });
  return PlayOutcomesReport.parse({
    ...report,
    totals: { requests: shared ? null : requests!.all, ...rest },
    ...(shared
      ? {}
      : {
          unplaced: old,
          rows: [...groups.values()].sort((a, b) =>
            JSON.stringify(a).localeCompare(JSON.stringify(b)),
          ),
        }),
  });
}
