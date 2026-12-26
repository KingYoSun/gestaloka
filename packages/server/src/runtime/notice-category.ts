import type { NoticeCategory } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";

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
        AND response->>'recipientId'=$2::uuid::text AND (response->>'state'='sent')=$3)`,
      values: [category === "message"],
    };
  // 管理者が退会すると結果は消えるが、要求IDから通知のIDを求められる。
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM operation_request WHERE operation='notices.send' AND (result IS NULL OR result->'actorIds' ? $1)",
    [actor],
  );
  return {
    sql: "AND id=ANY($3::uuid[])",
    values: [rows.map(({ id }) => derivedId(`${id}:notice:${actor}`))],
  };
}
