import {
  tradeApprovalIndex,
  tradeApprovals,
  tradeStanding,
} from "./trade-party.js";

const paidApplication = `result->>'state'='accepted' AND
  (share ? 'seriesExchange' OR share#>>'{trade,terms,paymentLabel}' IS NOT NULL)`;

// play-applications.notice の導出ID。元の行の索引で照合し、通知に申請情報を書き足さない。
export const oldTradeNoticeIndexes = `
  CREATE OR REPLACE FUNCTION application_notice_id(source uuid, route text, actor uuid)
  RETURNS uuid LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT overlay(overlay(left(encode(sha256(('application:'||source::text||':'||route||':'||actor::text)::bytea),'hex'),32)
      placing '4' from 13 for 1) placing 'a' from 17 for 1)::uuid
  $$;
  CREATE INDEX IF NOT EXISTS bot_request_exchange_notice
    ON bot_request(world_id,actor_id,application_notice_id(id,'exchange',actor_id))
    WHERE command='exchange' AND result->>'state'='accepted' AND result ? 'offerId';
  CREATE INDEX IF NOT EXISTS play_application_sender_trade_notice
    ON play_application(world_id,sender,application_notice_id(id,'result',sender))
    WHERE ${paidApplication};
  CREATE INDEX IF NOT EXISTS play_application_recipient_trade_notice
    ON play_application(world_id,(recipients[1]),application_notice_id(id,'result',recipients[1]))
    WHERE cardinality(recipients)=1 AND ${paidApplication};
  ${tradeApprovalIndex}`;

// p が通知。売買と結び付くときだけ、単件照会と同じ要求・担当の裏付けを求める。
export const oldTradeNoticeVisible = (
  user: string,
) => `(COALESCE(p.kind,'system')<>'system' OR NOT EXISTS (
  SELECT 1 FROM (
    SELECT id AS source,NULL::uuid AS application FROM bot_request
     WHERE world_id=p.world_id AND actor_id=p.actor_id
       AND command='exchange' AND result->>'state'='accepted' AND result ? 'offerId'
       AND application_notice_id(id,'exchange',actor_id)=p.id
    UNION ALL
    SELECT id,NULL::uuid FROM play_application
     WHERE world_id=p.world_id AND sender=p.actor_id AND ${paidApplication}
       AND application_notice_id(id,'result',sender)=p.id
    UNION ALL
    SELECT NULL::uuid,id FROM play_application
     WHERE world_id=p.world_id AND recipients[1]=p.actor_id AND cardinality(recipients)=1
       AND ${paidApplication} AND application_notice_id(id,'result',recipients[1])=p.id
  ) trade
  LEFT JOIN LATERAL (
    SELECT CASE WHEN count(*)=1 THEN (array_agg(id))[1] END AS source
    FROM (${tradeApprovals("trade.application", "p.world_id", "p.actor_id", "p.created_at")}) approvals
    WHERE trade.application IS NOT NULL
  ) approval ON true
  LEFT JOIN LATERAL (${tradeStanding("COALESCE(trade.source,approval.source)", "p.world_id", "p.actor_id")}) party ON true
  WHERE (party."userId"=${user} AND party.proven) IS NOT TRUE
))`;
