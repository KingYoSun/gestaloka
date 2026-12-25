import pg from "pg";
import { z } from "zod";
import {
  PlayOutcomeDimensions,
  PlayOutcomesQuery,
  PlayOutcomesReport,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { digest } from "./choices.js";
import { readSnapshot, type ReadWithin } from "./observation.js";
import {
  traceColumn,
  usableTrace,
  type ReservationTrace,
} from "./reservation-trace.js";
import type { WorldStore } from "../world/store.js";

type Dimensions = typeof PlayOutcomeDimensions;
type Cell = { [K in keyof Dimensions]: z.infer<Dimensions[K]> };
type Report = z.infer<typeof PlayOutcomesReport>;
type Query = z.infer<typeof PlayOutcomesQuery>;
const iso = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
type Row = {
  id: string;
  command: string | null;
  saved: boolean;
  processing: boolean;
  // 判定の計画がある。再送か、手番終了の精算を待っている。
  planned: boolean;
  state: string | null;
  charged: boolean;
  sp: number;
  reserved: number;
  verdicts: boolean[] | null;
  rolled: boolean;
  emptied: boolean;
  success: boolean | null;
  drawn: boolean;
  advanced: {
    counted?: boolean;
    reservationId?: string;
    requirement?: number;
  } | null;
  trace: ReservationTrace | null;
};

const names = Object.keys(PlayOutcomeDimensions) as (keyof Dimensions)[];
// 加算は応答の記録だけで確かめ、ここには含めない。
const ends: Partial<
  Record<NonNullable<ReservationTrace["end"]>, Cell["count"]>
> = {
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
  // 出目とSPは同時に記帳するので、保存した結果に新しい出目があってSPがなければ、記帳した分を戻している。
  if (r.saved && r.rolled) return "returned";
  // SPを戻すのは、取消・却下と、判定後に予約が空になった申請。出目がなければ、確保したことがあるか分からない。
  return r.saved && r.state !== "cancelled" && !r.emptied ? "none" : "unknown";
}

function reservation(
  r: Row,
): Pick<Cell, "candidates" | "fit" | "chosen" | "count" | "target"> {
  const t = usableTrace(r.trace, r.saved),
    found = t?.candidates,
    counted = r.advanced?.counted,
    // 予約を作りながら別の予約を進める申請もあるので、作る記録だけの申請に限る。
    unsought =
      (r.command && r.command !== "update") ||
      t?.unsearched ||
      (t?.create && !found && t.chosen === undefined);
  if (unsought || (found && !found.length))
    return {
      candidates: unsought ? "notApplicable" : "none",
      fit: "notApplicable",
      chosen: "notApplicable",
      count: counted ? "counted" : "notApplicable",
      target: counted ? "noSelection" : "notApplicable",
    };
  const count: Cell["count"] = counted
    ? "counted"
    : (r.state === "cancelled" ? "cancelled" : t?.end && ends[t.end]) ||
      (counted === false
        ? "notCounted"
        : found && (r.planned || r.processing)
          ? "pending"
          : "unknown");
  // 照合の番号がなくても、申請者が指定した予約は候補1を対象にする。
  const number = t?.chosen === undefined && t?.explicit ? 1 : t?.chosen,
    aimed = number ? found?.[number - 1] : undefined;
  const target: Cell["target"] =
    count === "unknown" || count === "pending"
      ? "countUnknown"
      : count !== "counted"
        ? "notCounted"
        : number === null
          ? "noSelection"
          : !aimed || !r.advanced?.reservationId
            ? "targetUnknown"
            : aimed.id === r.advanced.reservationId &&
                aimed.index === r.advanced.requirement
              ? "same"
              : "different";
  if (!found)
    return {
      candidates: "noRecord",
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
 * 共有用に、5人以上のプレイヤーが申請した操作の件数だけを5件きざみで返す。ほかは0件かどうかも区別せず、名前ごと省く。
 * 操作ごとに独立して決め、ほかの分類は出さないので、突き合わせて省いた件数を絞ることができない。
 * 上限を超えた週と、プレイヤー本人の申請か決められない週は null。呼ぶ側は理由を返さない。
 */
async function readShared(
  db: Pick<pg.PoolClient, "query">,
  q: Query,
  limit: number,
) {
  // 本人がその人物で参加した記録がある申請だけを player とする。その人物にNPCの担当が付いたことがあれば、
  // 代理の申請も同じ利用者と人物で記録され、本人の申請と区別できない（proxied）。
  const { rows } = await db.query<{
    command: string | null;
    player: boolean;
    proxied: boolean;
    n: number;
    people: number;
  }>(
    `SELECT command,player,bool_or(player AND npc) AS proxied,count(*)::int AS n,count(DISTINCT user_id)::int AS people
     FROM (SELECT r.command,r.user_id,EXISTS(SELECT 1 FROM world_access a WHERE a.construction_id=r.world_id
         AND a.role='player' AND a.actor_id=r.actor_id AND a.subject_id=r.user_id) AS player,
         EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=r.world_id AND n.actor_id=r.actor_id) AS npc
       FROM bot_request r WHERE r.world_id=$1 AND r.received_at>=$2 AND r.received_at<$3 LIMIT $4) r
     GROUP BY command,player ORDER BY command`,
    [q.worldId, q.from, q.to, limit + 1],
  );
  if (
    rows.some(({ proxied }) => proxied) ||
    rows.reduce((sum, { n }) => sum + n, 0) > limit
  )
    return null;
  return Object.fromEntries(
    rows
      .filter(({ command, player, people }) => command && player && people >= 5)
      .map(({ command, n }) => [command, Math.round(n / 5) * 5]),
  );
}

// 並び順は受付時刻と申請IDで決める。日だけ分かる旧記録は、並べるためだけに日の始まりを使う。
type Key = { at: string; id: string };
const later = (a: Key, b: Key) => a.at > b.at || (a.at === b.at && a.id > b.id);
const scope = (q: Query) =>
  digest([
    "playOutcomes.read",
    q.worldId,
    Date.parse(q.from),
    Date.parse(q.to),
  ]);
function position(q: Query): Key | undefined {
  if (q.after === undefined) return undefined;
  const [at, id, of] = q.after.split("/");
  if (
    of !== scope(q) ||
    !z.iso.datetime().safeParse(at).success ||
    !z.uuid().safeParse(id).success
  )
    throw new AccessError(
      409,
      "POSITION_MISMATCH",
      "続きの位置は、同じ世界と期間の集計だけに使えます",
    );
  return { at: at!, id: id! };
}

async function readRows(
  db: Pick<pg.PoolClient, "query">,
  q: Query,
  after: Key | undefined,
  limit: number,
  oldLimit: number,
) {
  // 受付時刻のない旧記録は、#424 と同じ規則で日だけを決める。期間に丸ごと入る日だけを数える。
  const dated = (
    await db.query<Key & { place: string }>(
      `SELECT id,${iso("at")} AS at,CASE WHEN at IS NULL THEN 'undated' WHEN at>=$3 OR at+interval '1 day'<=$2 THEN 'out'
         WHEN at>=$2 AND at+interval '1 day'<=$3 THEN 'in' ELSE 'timeOfDay' END AS place
       FROM (SELECT id,COALESCE(sp_reset,(result->'dailySp'->>'resetsAt')::timestamptz)-interval '1 day' AS at
         FROM bot_request WHERE world_id=$1 AND received_at IS NULL LIMIT $4) r`,
      [q.worldId, q.from, q.to, oldLimit + 1],
    )
  ).rows;
  // 旧記録を読み切れなければ、どの続きでも旧記録を母数に入れず、読めていないと示す。
  const old =
    dated.length > oldLimit
      ? null
      : {
          timeOfDay: dated.filter((r) => r.place === "timeOfDay").length,
          undated: dated.filter((r) => r.place === "undated").length,
        };
  const days = old
    ? dated.filter((r) => r.place === "in" && (!after || later(r, after)))
    : [];
  const timed = (
    await db.query<Key>(
      `SELECT id,${iso("received_at")} AS at FROM bot_request
       WHERE world_id=$1 AND received_at>=greatest($2,$4::timestamptz) AND received_at<$3
         AND ($4::timestamptz IS NULL OR (received_at,id)>($4,$5::uuid))
       ORDER BY received_at,id LIMIT $6`,
      [q.worldId, q.from, q.to, after?.at, after?.id, limit + 1],
    )
  ).rows;
  const keys = [...timed, ...days].sort((a, b) => (later(a, b) ? 1 : -1));
  const page = keys.slice(0, limit),
    last = page.at(-1),
    rest = keys[limit];
  const { rows } = await db.query<Row>(
    `SELECT r.id,COALESCE(r.command,r.result->'action'->>'command') AS command,
      r.result IS NOT NULL AS saved,a.request_id IS NOT NULL AS processing,p.id IS NOT NULL AS planned,r.result->>'state' AS state,
      r.sp_user IS NOT NULL AS charged,r.sp_amount AS sp,
      CASE WHEN a.sp_user IS NULL THEN 0 ELSE a.sp_amount END AS reserved,
      CASE WHEN jsonb_typeof(r.creation_rolls)='array' THEN jsonb_path_query_array(r.creation_rolls,'$[*].success') END AS verdicts,
      COALESCE(jsonb_path_exists(r.creation_rolls,'$[*] ? (exists(@.roll) && !(@.repeated==true))'),false) AS rolled,
      COALESCE('RESERVATION_EMPTY' IN (o.v->>'reason',r.outcome->>'reason'),false) AS emptied,
      (SELECT v::boolean FROM unnest(ARRAY[o.v->'success',o.v->'accepted']) v WHERE jsonb_typeof(v)='boolean' LIMIT 1) AS success,
      COALESCE(o.v ? 'table',false) AS drawn,r.result->'advanced' AS advanced,${traceColumn} AS trace
     FROM bot_request r
     LEFT JOIN bot_adjudication a ON r.result IS NULL AND a.world_id=r.world_id AND a.actor_id=r.actor_id
       AND a.request_id=r.id AND a.expires_at>clock_timestamp()
     LEFT JOIN bot_plan p ON p.id=r.id
     CROSS JOIN LATERAL (SELECT COALESCE(r.result->'outcome',r.outcome#>'{creationPlan,outcome}',r.outcome->'outcome',r.outcome) AS v) o
     WHERE r.id=ANY($1::uuid[])`,
    [page.map((r) => r.id)],
  );
  return {
    rows,
    old,
    dateOnly: page.filter((r) => days.includes(r as (typeof days)[number]))
      .length,
    uncounted: rest
      ? {
          from: rest.at,
          to: q.to,
          after: `${last!.at}/${last!.id}/${scope(q)}`,
        }
      : null,
  };
}

/**
 * 期間内に受け付けた申請を、要求IDごとに1件として分類する（#1755）。
 * 権限と世界の有無は呼ぶ側が読む前に確かめる。読むだけで、判定・再送・補正はしない。
 */
export async function readPlayOutcomes(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<WorldStore, "receipts">,
  input: z.input<typeof PlayOutcomesQuery>,
  {
    observedAt,
    graph,
    within,
  }: { observedAt: string; graph: string | null; within: ReadWithin },
  // 1回に数える申請と、受付時刻のない旧記録の上限。SQLの1文・世界の読み取りごとの時間の上限。
  { limit = 5000, oldLimit = 20000, timeoutMs = 5000 } = {},
): Promise<Report> {
  const q = PlayOutcomesQuery.parse(input),
    shared = q.view === "shared",
    after = position(q);
  const report: Report = {
    observedAt,
    completeness: "unavailable",
    missing: [],
    from: q.from,
    to: q.to,
    // 読めなかったときは、同じ位置から読み直す。共有用には位置を出さない。
    uncounted: shared
      ? null
      : { from: after?.at ?? q.from, to: q.to, after: q.after ?? null },
    dateOnly: 0,
    unplaced: null,
    totals: null,
  };
  // 受け付けた時刻より保存が遅れた申請で差が出ないように、終了から1時間待つ。
  if (shared && Date.parse(q.to) + 3600000 > Date.parse(observedAt))
    throw new AccessError(
      409,
      "SHARED_PERIOD_OPEN",
      "共有用の集計は、期間が終わって1時間たってから読んでください",
    );
  let page: Awaited<ReturnType<typeof readRows>>;
  try {
    if (shared) {
      const commands = await readSnapshot(
        pool,
        (db) => readShared(db, q, limit),
        timeoutMs,
      );
      return PlayOutcomesReport.parse(
        commands
          ? {
              ...report,
              completeness: "complete",
              shared: commands,
            }
          : report,
      );
    }
    page = await readSnapshot(
      pool,
      (db) => readRows(db, q, after, limit, oldLimit),
      timeoutMs,
    );
  } catch (error) {
    // 文か取引の時間切れでは、途中までの件数を返さない。
    if (!(
      error instanceof pg.DatabaseError &&
      ["57014", "25P04"].includes(error.code!)
    ))
      throw error;
    // 共有用では、表を出さない理由を区別しない。
    if (!shared)
      report.missing.push({ item: "requests", reason: "read-failed" });
    return PlayOutcomesReport.parse(report);
  }
  const { rows, old, dateOnly, uncounted } = page;
  if (uncounted) report.missing.push({ item: "requests", reason: "truncated" });
  if (!old) report.missing.push({ item: "unplaced", reason: "truncated" });
  // 世界の確定記録は別のデータベースにあり、上の読み取りと同じ時点にはならない。
  const open = rows.filter((r) => !r.saved).map((r) => r.id);
  const committed = new Set<string>();
  if (graph && open.length) {
    const receipts = await within(
      (config) => store.receipts(graph, open, config),
      timeoutMs,
    );
    for (const { commitId } of receipts ?? []) committed.add(commitId);
    if (!receipts)
      report.missing.push({ item: "result.committed", reason: "read-failed" });
  }
  report.completeness = report.missing.length ? "partial" : "complete";
  const groups = new Map<string, NonNullable<Report["rows"]>[number]>();
  const totals = Object.fromEntries([
    ["command", {}],
    ...names.map((name) => [
      name,
      Object.fromEntries(
        PlayOutcomeDimensions[name].options.map((o) => [o, 0]),
      ),
    ]),
  ]) as Record<keyof Cell | "command", Record<string, number>>;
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
      ["command", r.command ?? "unknown"],
      ...names.map((name) => [name, cell[name]] as const),
    ] as const)
      totals[name][value] = (totals[name][value] ?? 0) + 1;
  }
  for (const [item, name, value] of [
    ["judgment", "judgment", "unknown"],
    ["sp", "sp", "unknown"],
    ["reservation", "candidates", "noRecord"],
    ["target", "target", "targetUnknown"],
  ] as const)
    if (totals[name][value] && !report.missing.some((m) => m.item === item))
      report.missing.push({ item, reason: "not-recorded" });
  if (dateOnly || (old && old.timeOfDay + old.undated))
    report.missing.push({ item: "receivedAt", reason: "not-recorded" });
  return PlayOutcomesReport.parse({
    ...report,
    uncounted,
    dateOnly,
    unplaced: old,
    totals: { requests: rows.length, ...totals },
    rows: [...groups.values()].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  });
}
