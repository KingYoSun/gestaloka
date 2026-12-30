import type pg from "pg";
import { lockBoardPlayer } from "./place-board.js";

type Db = Pick<pg.Pool, "query">;

export const isTrade = (receipt: {
  trade?: { terms: { paymentLabel?: string } } | undefined;
  seriesExchange?: unknown;
}) => !!(receipt.trade?.terms.paymentLabel ?? receipt.seriesExchange);

// 成立前に調べるときは、初回の担当設定と、既存の担当の変更を確定まで待たせる。
export async function lockTradeParty(db: Db, world: string, actor: string) {
  await lockBoardPlayer(db, world, actor, "use");
  await db.query(
    "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2 FOR SHARE",
    [world, actor],
  );
}

// 要求の利用者は受付者。実行者の記録がない場合は、本人だけが操作できたことを別に確かめる。
export const tradeStanding = (source: string, world: string, actor: string) =>
  `SELECT standing."userId",standing."current",standing.assigned,
     standing."current" AND standing."exclusiveGrant" AND standing."assignmentUnchanged" AS proven
   FROM (SELECT r.user_id AS "userId",n.actor_id IS NOT NULL AS assigned,
       COALESCE(n.actor_id IS NULL OR (n.controller='bot' AND n.user_id=r.user_id),false) AS "current",
       COALESCE((
         SELECT bool_and(COALESCE(s.user_id=r.user_id AND
           (n.actor_id IS NOT NULL OR s.id=s.user_id OR j.id IS NOT NULL),false))
         FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         LEFT JOIN world_join j ON j.id=a.id AND j.subject_id=a.subject_id
           AND j.construction_id=a.construction_id AND j.actor_id=a.actor_id
         WHERE a.construction_id=r.world_id AND a.actor_id=r.actor_id AND a.role='player'
       ),false) AS "exclusiveGrant",
       (n.actor_id IS NULL OR (
         EXISTS (SELECT 1 FROM operation_audit a WHERE a.operation='npcs.put' AND a.outcome='accepted'
           AND a.request_id=n.assignment_id AND a.details->>'actorId'=n.actor_id::text)
         AND NOT EXISTS (SELECT 1 FROM operation_audit a WHERE a.operation='npcs.put' AND a.outcome='accepted'
           AND a.request_id<>n.assignment_id AND a.details->>'actorId'=n.actor_id::text)
       )) AS "assignmentUnchanged"
     FROM bot_request r LEFT JOIN bot_npc n ON n.world_id=r.world_id AND n.actor_id=r.actor_id
     WHERE r.id=${source} AND r.world_id=${world} AND r.actor_id=${actor} AND r.user_id IS NOT NULL) standing`;

export async function tradePartyStanding(
  db: Db,
  world: string,
  actor: string,
  source: string,
) {
  const { rows } = await db.query<{
    userId: string;
    current: boolean;
    assigned: boolean;
    proven: boolean;
  }>(tradeStanding("$1", "$2", "$3"), [source, world, actor]);
  return rows[0];
}

// 承認の受付時刻だけで成立を推定しない。申請IDと成立の結果を照合する。
const approvalApplication = `COALESCE(
  CASE WHEN result->>'state'='accepted' THEN result->>'applicationId' END,
  CASE WHEN result#>>'{application,state}'='confirmed' THEN result#>>'{application,applicationId}' END
)`;
export const tradeApprovalIndex = `CREATE INDEX IF NOT EXISTS bot_request_trade_approval
  ON bot_request(world_id,actor_id,(${approvalApplication}),received_at) WHERE command='receive';`;

export const tradeApprovals = (
  id: string,
  world: string,
  actor: string,
  at: string,
) =>
  `SELECT id FROM bot_request
   WHERE world_id=${world} AND actor_id=${actor} AND command='receive'
     AND received_at BETWEEN ${at}::timestamptz-interval '1 hour' AND ${at}
     AND ${approvalApplication}=${id}::text
   LIMIT 2`;
