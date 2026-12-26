import type { NoticeCategory } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";

type Db = Pick<pg.Pool, "query">;
export type NoticeKind = z.infer<typeof NoticeCategory>;

// フレンド操作の応答の状態。知らない状態は、どの種類にも入れない。
const states = {
  message: ["sent"],
  friend: ["pending", "accepted", "declined", "withdrawn", "removed"],
};

// メモの種類は、送った時点の送り手の立場で決める。NPCは、担当の行がある間だけ操作できる。
export async function memoKind(
  db: Db,
  world: string,
  sender: string,
): Promise<NoticeKind> {
  const { rowCount } = await db.query(
    "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
    [world, sender],
  );
  return rowCount ? "system" : "message";
}

// 種類を保存していない通知を選ぶ条件。通知のIDが、作った操作の記録と一致するものだけを入れる。
// 本文・今の交友関係・消去法では決めない。根拠が残っていない通知は、指定なしの一覧だけに出る。
// 一致するものがあり得なければ、何も返さない。条件の$1は世界、$2は人物、$3は種類。
export async function noticeEvidence(
  db: Db,
  world: string,
  actor: string,
  kind: NoticeKind,
): Promise<{ sql: string; values: unknown[] } | undefined> {
  const { rowCount } = await db.query(
    "SELECT 1 FROM player_notice WHERE world_id=$1 AND actor_id=$2 AND kind IS NULL LIMIT 1",
    [world, actor],
  );
  if (!rowCount) return;
  // 予約の完了の通知だけが、結果の控えを持つ。
  if (kind === "system") return { sql: "delivery IS NOT NULL", values: [] };
  if (kind === "operator") {
    // 宛先は要求の結果にもあるが、管理者の退会で消える。要求IDと人物から通知のIDを求める。
    const { rows } = await db.query<{ id: string }>(
      "SELECT id FROM operation_request WHERE operation='notices.send'",
    );
    return {
      sql: "id=ANY($4::uuid[])",
      values: [rows.map(({ id }) => derivedId(`${id}:notice:${actor}`))],
    };
  }
  return {
    sql: `(id=ANY($5::uuid[]) OR id IN (SELECT (response->>'offerId')::uuid FROM api_request WHERE response ? 'offerId'
      AND response->>'recipientId'=$2::uuid::text AND response->>'state'=ANY($4)))`,
    values: [
      states[kind],
      kind === "message" ? await playerMemos(db, world, actor) : [],
    ],
  };
}

// ほかのプレイヤーから届いた新しいメモの通知のID。既存のメモの更新は、申請の結果なので含めない。
// NPCの担当の行は、担当を外しても残る。その行がない参加者は、送った時もプレイヤーだった。
// 行がある人物は、送った時の立場を確かめられないので含めない。
async function playerMemos(db: Db, world: string, actor: string) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM play_application a WHERE world_id=$1 AND recipients @> ARRAY[$2]::uuid[] AND share ? 'memo'
     AND EXISTS (SELECT 1 FROM world_access p WHERE p.construction_id=$1 AND p.actor_id=a.sender AND p.role='player')
     AND NOT EXISTS (SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=a.sender)`,
    [world, actor],
  );
  return rows.map(({ id }) => derivedId(`application:${id}:memo:${actor}`));
}
