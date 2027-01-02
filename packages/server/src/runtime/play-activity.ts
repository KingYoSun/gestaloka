import type pg from "pg";
import { z } from "zod";
import { PlayActivityQuery, PlayActivityReport } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import type { WorldStore } from "../world/store.js";
import { waitLeaseMs } from "./bot-play.js";
import { digest } from "./choices.js";
import { readSnapshot, type ReadWithin } from "./observation.js";
import { committed, readRequestRows, requestState } from "./play-request.js";

// 続きの位置。申請と通知の、最後に返した行の時刻と並び順の値。まだ返していない側は、どちらも空にする。
type Key = { at: string; id: string };
const side = (id: z.ZodType<string>) =>
  z.union([
    z.tuple([z.literal(""), z.literal("")]),
    z.tuple([z.iso.datetime({ precision: 6 }), id]),
  ]);
const Position = z.tuple([
  side(z.uuid()),
  side(z.string().regex(/^[0-9a-f]{64}$/)),
]);

/**
 * 人物1人の、期間内の申請・通知と、いまの在席を読む（#1757）。在席の更新・既読化・期限処理はしない。
 * 申請は受付時刻で選ぶ。期間より前に受け付け、期間内に確定した申請は含まない。
 */
export async function readPlayActivity(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<WorldStore, "receipts">,
  {
    observedAt,
    graph,
    within,
  }: { observedAt: string; graph: string | null; within: ReadWithin },
  input: z.input<typeof PlayActivityQuery>,
  // 1回に読む申請・通知・接続の、それぞれの上限。
  limit = 50,
): Promise<z.infer<typeof PlayActivityReport>> {
  const { worldId, actorId, from, to, after } = PlayActivityQuery.parse(input);
  const period = [new Date(from), new Date(to)] as const;
  // 続きの位置に、照会の条件と位置の値から作った照合値を付け、取り違えを見つける。鍵はなく作り直せるので、書式と期間も別に確かめる。
  const position = (values: string[]) =>
    [
      ...values,
      digest([
        "playActivity.read",
        worldId,
        actorId,
        ...period.map(Number),
        ...values,
      ]),
    ].join("/");
  const values = after?.split("/").slice(0, 4) ?? ["", "", "", ""];
  const sides = Position.safeParse([values.slice(0, 2), values.slice(2)]);
  if (
    after !== undefined &&
    (after !== position(values) ||
      !sides.success ||
      sides.data.every(([at]) => !at) ||
      sides.data.some(
        ([at]) =>
          at &&
          (Date.parse(at) < Number(period[0]) ||
            Date.parse(at) >= Number(period[1])),
      ))
  )
    throw new AccessError(
      409,
      "POSITION_MISMATCH",
      "続きの位置は、同じ世界・人物・期間の照会に、前の応答のまま渡してください",
    );
  const [requestAt = "", requestId = "", noticeAt = "", noticeId = ""] = values;
  const missing: z.infer<typeof PlayActivityReport>["missing"] = [];
  const read = await readSnapshot(pool, async (db) => {
    // 同じ時刻の行も落とさないように、マイクロ秒までの時刻と並び順の値で続きを決める。上限を1件超えて読み、続きの有無を見る。
    const page = async <T extends pg.QueryResultRow>(
      item: "requests" | "notices",
      table: string,
      time: string,
      key: string,
      columns: string,
      last: Key,
    ) => {
      const { rows } = await db.query<T & Key>(
        `SELECT ${columns},${key} AS id,to_char(${time} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM ${table}
         WHERE world_id=$1 AND actor_id=$2 AND ${time}>=greatest($3,nullif($5,'')::timestamptz) AND ${time}<$4
           AND ($5='' OR (${time},${key})>(nullif($5,'')::timestamptz,$6))
         ORDER BY ${time},${key} LIMIT $7`,
        [worldId, actorId, ...period, last.at, last.id, limit + 1],
      );
      const more = rows.length > limit;
      if (more) missing.push({ item, reason: "truncated" });
      const items = rows.slice(0, limit);
      const { at, id } = items.at(-1) ?? last;
      return { items, more, last: { at, id } };
    };
    const requests = await page<{
      attributed: boolean;
      template: string | null;
    }>(
      "requests",
      "bot_request",
      "received_at",
      "id::text",
      "user_id IS NOT NULL AS attributed,judgment->>'template' AS template",
      { at: requestAt, id: requestId },
    );
    // 通知のIDは返さない。並び順には、元のIDに戻せない値を使う。
    const notices = await page<{ read: boolean }>(
      "notices",
      `(SELECT id,world_id,actor_id,created_at,read FROM player_notice
        UNION ALL SELECT id,world_id,actor_id,created_at,read FROM exchange_notice) n`,
      "created_at",
      "encode(sha256(convert_to(id::text,'UTF8')),'hex')",
      "read",
      { at: noticeAt, id: noticeId },
    );
    const presence = (
      await db.query<{ active: boolean; last_seen: Date }>(
        "SELECT active,last_seen FROM player_waiting WHERE world_id=$1 AND actor_id=$2 ORDER BY last_seen DESC,connection_id LIMIT $3",
        [worldId, actorId, limit + 1],
      )
    ).rows;
    if (presence.length > limit)
      missing.push({ item: "presence", reason: "truncated" });
    const { known, undated } = (
      await db.query<{ known: boolean; undated: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM world_access WHERE construction_id=$1 AND actor_id=$2)
           OR EXISTS(SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2) AS known,
         EXISTS(SELECT 1 FROM bot_request WHERE world_id=$1 AND actor_id=$2 AND received_at IS NULL) AS undated`,
        [worldId, actorId],
      )
    ).rows[0]!;
    // 人物IDの誤りを、記録が0件の人物と見分ける。
    if (
      !known &&
      !undated &&
      !after &&
      !requests.items.length &&
      !presence.length &&
      !notices.items.length &&
      // 期間の外にだけ申請か通知がある人物は、0件として返す。
      !(
        await db.query<{ recorded: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM bot_request WHERE world_id=$1 AND actor_id=$2)
             OR EXISTS(SELECT 1 FROM player_notice WHERE world_id=$1 AND actor_id=$2) AS recorded`,
          [worldId, actorId],
        )
      ).rows[0]!.recorded
    )
      throw new AccessError(
        404,
        "ACTOR_NOT_FOUND",
        "この世界に、この人物の参加・担当・申請・在席・通知の記録が、期間の外も含めて見つかりません。退会で消えた場合もあります",
      );
    if (undated)
      missing.push({ item: "requests.receivedAt", reason: "not-recorded" });
    const rows = new Map(
      (
        await readRequestRows(
          db,
          worldId,
          requests.items.map(({ id }) => id),
        )
      ).map((row) => [row.id, row]),
    );
    return {
      requests: requests.items.map((item) => ({
        ...rows.get(item.id)!,
        at: item.at,
        attributed: item.attributed,
        template: item.template,
      })),
      presence: presence.slice(0, limit),
      notices: notices.items,
      next:
        requests.more || notices.more
          ? position(
              [requests.last, notices.last].flatMap(({ at, id }) => [at, id]),
            )
          : null,
    };
  });
  // 世界の確定記録は別のデータベースにあり、上の読み取りと同じ時点にはならない。
  const receipts = !read.requests.length
    ? []
    : graph === null
      ? undefined
      : await within((config) =>
          store.receipts(graph, read.requests.map(committed), config),
        );
  if (!receipts)
    missing.push({ item: "requests.world", reason: "read-failed" });
  const times = new Map(
    receipts?.map(({ commitId, committedAt }) => [commitId, committedAt]),
  );
  return PlayActivityReport.parse({
    observedAt,
    completeness: missing.some(({ reason }) => reason !== "not-recorded")
      ? "partial"
      : "complete",
    missing,
    worldId,
    actorId,
    from,
    to,
    requests: read.requests.map((row) => {
      const commit = committed(row);
      return {
        requestId: row.id,
        attributed: row.attributed,
        command: row.command,
        template:
          row.template === null ||
          ["consume", "travel", "direct"].includes(row.template)
            ? row.template
            : "other",
        receivedAt: row.at,
        state: requestState(row),
        world: !receipts
          ? "unavailable"
          : times.has(commit)
            ? "present"
            : "absent",
        committedAt: times.get(commit) ?? null,
      };
    }),
    commitsInPeriod: "not-exhaustive",
    presence: read.presence.map(({ active, last_seen }) => ({
      active,
      lastSeen: last_seen.toISOString(),
      present:
        active && last_seen.getTime() >= Date.parse(observedAt) - waitLeaseMs,
    })),
    notices: read.notices.map(({ at, read }) => ({ createdAt: at, read })),
    next: read.next,
  });
}
