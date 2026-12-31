import {
  firstTradeAssignmentQuery,
  tradeApprovalIndex,
  tradeApprovals,
  tradeStandingFor,
  tradeStepExists,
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

// 一覧の範囲（世界・人物・閲覧者）につき、権限と割当を一度ずつ調べる。
export const oldTradeAssignment = (user: string, subject: string) =>
  `WITH first_trade_assignment AS MATERIALIZED (${firstTradeAssignmentQuery(user, subject)}),
    proven_trade_viewer AS MATERIALIZED (
      SELECT 1 FROM (${tradeStandingFor("$1", "$2", user)}) viewer WHERE viewer.proven
    )`;

// p が通知。売買と結び付くときだけ、単件照会と同じ要求・担当の裏付けを求める。
// 購入通知の照合で受付者まで取得する。申請や承認の裏付けがなくても、該当した売買の行は残す。
export const oldTradeNoticeVisible = (
  user: string,
) => `(COALESCE(p.kind,'system')<>'system' OR NOT EXISTS (
  SELECT 1 FROM (
    SELECT user_id,true AS purchase,id AS source FROM bot_request
     WHERE world_id=p.world_id AND actor_id=p.actor_id
       AND command='exchange' AND result->>'state'='accepted' AND result ? 'offerId'
       AND application_notice_id(id,'exchange',actor_id)=p.id
    UNION ALL
    SELECT (SELECT r.user_id FROM bot_request r
      WHERE r.id=a.id AND r.world_id=a.world_id AND r.actor_id=a.sender),false,a.id
     FROM play_application a
     WHERE a.world_id=p.world_id AND a.sender=p.actor_id AND ${paidApplication}
       AND application_notice_id(a.id,'result',a.sender)=p.id
    UNION ALL
    SELECT (SELECT approval.user_id
      FROM (${tradeApprovals("a.id", "p.world_id", "p.actor_id", "p.created_at")}) approval),false,NULL::uuid
     FROM play_application a
     WHERE a.world_id=p.world_id AND a.recipients[1]=p.actor_id AND cardinality(a.recipients)=1
       AND ${paidApplication} AND application_notice_id(a.id,'result',a.recipients[1])=p.id
  ) trade
  WHERE (trade.user_id=${user}
    AND NOT ${tradeStepExists("trade.source", "p.world_id", "p.actor_id")}
    AND (EXISTS (SELECT 1 FROM proven_trade_viewer)
    OR (trade.purchase AND EXISTS (SELECT 1 FROM first_trade_assignment)))) IS NOT TRUE
))`;
