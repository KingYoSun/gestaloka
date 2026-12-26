import type { NoticeCategory } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";

// フレンド操作の応答の状態。知らない状態は、どの分類にも入れない。
const states = {
  message: ["sent"],
  friend: ["pending", "accepted", "declined", "withdrawn", "removed"],
};

// 通知のIDが、作った操作の記録と一致するものだけを分類に入れる。
// 本文・今の交友関係・消去法では決めない。根拠が残っていない通知は、指定なしの一覧だけに出る。
export async function noticeEvidence(
  db: Pick<pg.Pool, "query">,
  actor: string,
  category: z.infer<typeof NoticeCategory>,
): Promise<{ sql: string; values: unknown[] }> {
  if (category !== "operator")
    return {
      sql: `AND id IN (SELECT (response->>'offerId')::uuid FROM api_request WHERE response ? 'offerId'
        AND response->>'recipientId'=$2::uuid::text AND response->>'state'=ANY($3))`,
      values: [states[category]],
    };
  // 宛先は要求の結果にもあるが、管理者の退会で消える。要求IDと人物から通知のIDを求める。
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM operation_request WHERE operation='notices.send'",
  );
  return {
    sql: "AND id=ANY($3::uuid[])",
    values: [rows.map(({ id }) => derivedId(`${id}:notice:${actor}`))],
  };
}
