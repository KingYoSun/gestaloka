import { receiptRecallSchema } from "./receipt-recall.js";
import { setupBilling } from "../http/billing.js";
import { reservationPatrolIndex } from "./reservation-patrol.js";
import { environmentTables, seedEnvironments } from "./environment.js";
import { PlayerTools } from "./player-tools.js";
import { needTables } from "./needs.js";
import { defineSchema } from "../schema.js";
import type { BotPlay } from "./bot-play.js";
import type { PlayCompanions } from "./play-companions.js";
import type { PlayTeams } from "./play-teams.js";

// 判定に成功し、まだ多段の予約を作り得る計画。予約の内容を保存していない前の版は、手番が終わると作らない（#1748）。
export const growingPlan = `plan#>>'{plan,growthTarget}' IS NOT NULL AND plan#>'{plan,outcome,success}'='true'::jsonb
  AND (NOT ended OR plan#>'{plan,reservation}' IS NOT NULL)`;

export async function setupBotPlay(
  bot: Pick<
    BotPlay,
    "pool" | "now" | "applications" | "blueprints" | "npcWork"
  >,
  teams: PlayTeams,
  companions: PlayCompanions,
) {
  await PlayerTools.setup(bot.pool);
  await setupBilling(bot.pool);
  await teams.setup(bot.pool);
  await companions.setup(bot.pool);
  await defineSchema(
    bot.pool,
    `CREATE TABLE IF NOT EXISTS player_evidence(
       world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
       actor_id uuid NOT NULL,record_id uuid NOT NULL,notes jsonb NOT NULL,
       PRIMARY KEY(world_id,actor_id,record_id));
      CREATE TABLE IF NOT EXISTS bot_session (
      id uuid PRIMARY KEY,world_id uuid NOT NULL REFERENCES world_construction(id),data jsonb NOT NULL);
      CREATE INDEX IF NOT EXISTS bot_session_instant_turn ON bot_session(world_id) WHERE data ? 'nextRegular';
      CREATE INDEX IF NOT EXISTS bot_session_receiving ON bot_session(world_id) WHERE data ? 'receiving';
      CREATE TABLE IF NOT EXISTS bot_scene (
      id uuid NOT NULL,actor_id uuid NOT NULL,world_id uuid NOT NULL REFERENCES world_construction(id),
      session_id uuid NOT NULL REFERENCES bot_session(id),closed boolean NOT NULL DEFAULT false,result jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(id,actor_id));
      ALTER TABLE bot_scene ADD COLUMN IF NOT EXISTS instant_place_id uuid;
      ALTER TABLE bot_scene ADD COLUMN IF NOT EXISTS instant_departure_at timestamptz;
      CREATE INDEX IF NOT EXISTS bot_scene_instant_departure ON bot_scene(instant_departure_at,session_id) WHERE instant_departure_at IS NOT NULL AND NOT closed;
      CREATE INDEX IF NOT EXISTS bot_scene_instant_contact ON bot_scene(world_id,instant_place_id,instant_departure_at,actor_id) WHERE instant_departure_at IS NOT NULL AND NOT closed;
      CREATE UNIQUE INDEX IF NOT EXISTS bot_scene_active ON bot_scene(world_id,actor_id) WHERE NOT closed;
      CREATE TABLE IF NOT EXISTS bot_chat (
      id bigserial PRIMARY KEY,session_id uuid NOT NULL REFERENCES bot_session(id),payload jsonb NOT NULL);
      ALTER TABLE bot_chat ADD COLUMN IF NOT EXISTS recorded_at timestamptz;
      CREATE INDEX IF NOT EXISTS bot_scene_history ON bot_scene(world_id,actor_id,created_at DESC,id DESC) WHERE closed;
      CREATE TABLE IF NOT EXISTS bot_record (
      scene_id uuid NOT NULL,actor_id uuid NOT NULL,chat_id bigint NOT NULL REFERENCES bot_chat(id),
      PRIMARY KEY(scene_id,actor_id,chat_id));
      CREATE INDEX IF NOT EXISTS bot_record_actor_chat ON bot_record(actor_id,chat_id);
      CREATE TABLE IF NOT EXISTS bot_request (
      id uuid PRIMARY KEY,actor_id uuid NOT NULL,world_id uuid NOT NULL,hash text NOT NULL,result jsonb,outcome jsonb);
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS prepared_turn text;
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS conversation_applicant_verified boolean;
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS instant_purchase_seller_access_id uuid
        REFERENCES world_access(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS bot_request_instant_purchase_seller_access
        ON bot_request(instant_purchase_seller_access_id) WHERE instant_purchase_seller_access_id IS NOT NULL;
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS status_dependencies jsonb, ADD COLUMN IF NOT EXISTS creation_pending jsonb;
      CREATE INDEX IF NOT EXISTS bot_request_pending_creation_turn ON bot_request(world_id,actor_id,prepared_turn) WHERE creation_pending IS NOT NULL;
      CREATE TABLE IF NOT EXISTS player_npc_base_list (
        world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        user_id uuid NOT NULL,actor_id uuid NOT NULL,npc_id uuid NOT NULL,
        PRIMARY KEY(user_id,world_id,actor_id,npc_id));
      CREATE TABLE IF NOT EXISTS player_friend (
        id uuid PRIMARY KEY,world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        proposer uuid NOT NULL,recipient uuid NOT NULL,accepted boolean NOT NULL DEFAULT false,
        CHECK(proposer<>recipient));
      CREATE UNIQUE INDEX IF NOT EXISTS player_friend_pair ON player_friend(world_id,least(proposer,recipient),greatest(proposer,recipient));
      CREATE INDEX IF NOT EXISTS player_friend_out ON player_friend(world_id,proposer,recipient) WHERE accepted;
      CREATE INDEX IF NOT EXISTS player_friend_in ON player_friend(world_id,recipient,proposer) WHERE accepted;
      CREATE TABLE IF NOT EXISTS bot_stealth (
      world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL,id uuid NOT NULL UNIQUE,place_id uuid NOT NULL,discovered uuid[] NOT NULL,
      PRIMARY KEY(world_id,actor_id,id));
      CREATE INDEX IF NOT EXISTS bot_stealth_place ON bot_stealth(world_id,place_id);
      CREATE TABLE IF NOT EXISTS bot_stealth_search (
      session_id uuid NOT NULL REFERENCES bot_session(id) ON DELETE CASCADE,
      turn integer NOT NULL,stay_id uuid NOT NULL REFERENCES bot_stealth(id) ON DELETE CASCADE,
      found boolean NOT NULL,PRIMARY KEY(session_id,turn,stay_id));
      CREATE INDEX IF NOT EXISTS bot_stealth_search_stay ON bot_stealth_search(stay_id);
      CREATE TABLE IF NOT EXISTS bot_adjudication (
      world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL,request_id uuid NOT NULL,owner uuid NOT NULL,
      expires_at timestamptz NOT NULL,PRIMARY KEY(world_id,actor_id));
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS creation_rolls jsonb, ADD COLUMN IF NOT EXISTS sp_user uuid, ADD COLUMN IF NOT EXISTS sp_reset timestamptz,
        ADD COLUMN IF NOT EXISTS sp_amount integer NOT NULL DEFAULT 1, ADD COLUMN IF NOT EXISTS sp_opposed boolean NOT NULL DEFAULT false;
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS draw_reviewed_at timestamptz;
      CREATE TABLE IF NOT EXISTS draw_table_draft (
        world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        target_id uuid NOT NULL, actor_id uuid NOT NULL, data jsonb NOT NULL,
        PRIMARY KEY(world_id,target_id,actor_id));
      CREATE INDEX IF NOT EXISTS bot_request_draw_review ON bot_request(world_id,actor_id,(outcome->>'targetId'),(outcome->>'basis'),draw_reviewed_at DESC) WHERE draw_reviewed_at IS NOT NULL;
      ALTER TABLE bot_adjudication ADD COLUMN IF NOT EXISTS sp_user uuid, ADD COLUMN IF NOT EXISTS sp_reset timestamptz,
        ADD COLUMN IF NOT EXISTS sp_amount integer NOT NULL DEFAULT 1;
      DROP INDEX IF EXISTS bot_adjudication_sp, bot_request_sp;
      CREATE INDEX IF NOT EXISTS bot_request_actor_sp ON bot_request(world_id,actor_id,sp_reset) WHERE sp_reset IS NOT NULL;
      CREATE TABLE IF NOT EXISTS daily_sp_grant (
        request_id uuid PRIMARY KEY,
        world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        actor_id uuid NOT NULL,sp_reset timestamptz NOT NULL,amount integer NOT NULL CHECK (amount>0));
      CREATE INDEX IF NOT EXISTS daily_sp_grant_actor ON daily_sp_grant(world_id,actor_id,sp_reset);
      CREATE TABLE IF NOT EXISTS skill_layout (
        world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        actor_id uuid NOT NULL, skills jsonb NOT NULL,
        PRIMARY KEY(world_id,actor_id));
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS received_at timestamptz, ADD COLUMN IF NOT EXISTS user_id uuid, ADD COLUMN IF NOT EXISTS command text;
      ALTER TABLE bot_request ALTER COLUMN received_at SET DEFAULT now();
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS judgment jsonb;
      -- 予約との対応（ADR-243）。IDと番号と区分だけを持ち、申請の行と同時に消える。
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS reservation jsonb;
      -- 結果がまだない購入が指す公開中の出品。結果を保存するか断れば消す（ADR-247）。消去と待ち合わないよう、外部キーにしない。
      ALTER TABLE bot_request ADD COLUMN IF NOT EXISTS exchange_offer_id uuid;
      CREATE INDEX IF NOT EXISTS bot_request_exchange_offer ON bot_request(exchange_offer_id) WHERE exchange_offer_id IS NOT NULL;
      DROP INDEX IF EXISTS bot_request_ended_creation;
      CREATE INDEX IF NOT EXISTS bot_request_received ON bot_request(world_id,received_at);
      CREATE INDEX IF NOT EXISTS bot_request_recent_creation ON bot_request(world_id,actor_id,received_at DESC,id DESC)
        WHERE creation_rolls IS NOT NULL AND result IS NOT NULL AND received_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS bot_request_receiving_by_actor ON bot_request(world_id,actor_id,received_at DESC,id DESC) WHERE result->>'state'='receiving';
      CREATE INDEX IF NOT EXISTS bot_request_actor_number ON bot_request(world_id,actor_id,(left(encode(sha256(decode(id::text,'escape')),'hex'),8)));
      DROP INDEX IF EXISTS bot_request_practice_number;
      CREATE TABLE IF NOT EXISTS npc_last_exchange (
        world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
        seller_id uuid NOT NULL,buyer_id uuid NOT NULL,terms text NOT NULL,
        PRIMARY KEY(world_id,seller_id,buyer_id));
      CREATE TABLE IF NOT EXISTS bot_dice (
      id uuid PRIMARY KEY,setting jsonb NOT NULL,roll integer);
      CREATE TABLE IF NOT EXISTS bot_plan (id uuid PRIMARY KEY,plan jsonb,ended boolean NOT NULL DEFAULT false);
      ALTER TABLE bot_plan ADD COLUMN IF NOT EXISTS checkpoint jsonb;
      CREATE INDEX IF NOT EXISTS bot_plan_ended ON bot_plan(id) WHERE ended;
      CREATE INDEX IF NOT EXISTS bot_plan_growth ON bot_plan((plan#>>'{plan,growthWorld}'),(plan#>>'{plan,growthTarget}')) WHERE ${growingPlan};
      ALTER TABLE bot_dice ADD COLUMN IF NOT EXISTS request uuid;
      CREATE INDEX IF NOT EXISTS bot_dice_request ON bot_dice(request) WHERE request IS NOT NULL;
      CREATE TABLE IF NOT EXISTS bot_creation_failure (
      world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL,scope text NOT NULL,
      text_key text NOT NULL,text text NOT NULL,facts jsonb NOT NULL,
      setting jsonb NOT NULL,roll integer NOT NULL,factors jsonb,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(world_id,actor_id,scope,text_key));
      CREATE INDEX IF NOT EXISTS bot_creation_failure_recent ON bot_creation_failure(world_id,actor_id,scope,recorded_at DESC);
      CREATE TABLE IF NOT EXISTS bot_npc (
      world_id uuid NOT NULL REFERENCES world_construction(id),actor_id uuid NOT NULL,
      controller text CHECK(controller IN ('bot','server')),user_id uuid,assignment_id uuid NOT NULL,PRIMARY KEY(world_id,actor_id));
      ALTER TABLE bot_npc ALTER COLUMN controller DROP NOT NULL;
      ALTER TABLE bot_npc ADD COLUMN IF NOT EXISTS memory jsonb;
      CREATE TABLE IF NOT EXISTS npc_pending_report (
        world_id uuid NOT NULL, actor_id uuid NOT NULL, recipient_id uuid NOT NULL, data jsonb NOT NULL,
        PRIMARY KEY(world_id,actor_id,recipient_id),
        FOREIGN KEY(world_id,actor_id) REFERENCES bot_npc(world_id,actor_id) ON DELETE CASCADE);
      INSERT INTO npc_pending_report(world_id,actor_id,recipient_id,data)
        SELECT world_id,actor_id,(memory#>>'{pending,recipient}')::uuid,memory->'pending'
        FROM bot_npc WHERE memory#>>'{pending,recipient}' IS NOT NULL ON CONFLICT DO NOTHING;
      UPDATE bot_npc SET memory=memory-'pending' WHERE memory ? 'pending';
      ALTER TABLE bot_dice ADD COLUMN IF NOT EXISTS repeated boolean NOT NULL DEFAULT false;
      ALTER TABLE bot_dice ADD COLUMN IF NOT EXISTS factors jsonb;
      ${needTables}
      ${environmentTables}`,
  );
  // 他のテーブルのDDLロックを持ったまま製作履歴の索引を構築しない。
  await defineSchema(
    bot.pool,
    `CREATE INDEX IF NOT EXISTS bot_request_products ON bot_request USING gin((result->'items') jsonb_path_ops)
       WHERE command='update' AND result->>'state'='accepted' AND result->>'commitId' IS NOT NULL
         AND outcome->>'success'='true' AND jsonb_typeof(outcome->'roll')='number'`,
  );
  await seedEnvironments(bot.pool);
  await defineSchema(
    bot.pool,
    `CREATE TABLE IF NOT EXISTS player_waiting (
      world_id uuid NOT NULL,actor_id uuid NOT NULL,connection_id text NOT NULL,user_id uuid NOT NULL,
      active boolean NOT NULL,last_seen timestamptz NOT NULL,generation integer NOT NULL DEFAULT 1,
      PRIMARY KEY(world_id,actor_id,connection_id));
      CREATE INDEX IF NOT EXISTS player_waiting_live ON player_waiting(world_id,actor_id,last_seen);
      CREATE INDEX IF NOT EXISTS bot_chat_session ON bot_chat(session_id,id);
      CREATE INDEX IF NOT EXISTS bot_chat_entry_actors ON bot_chat USING gin(jsonb_path_query_array(payload,'$.entries[*].actorId'));
      CREATE INDEX IF NOT EXISTS bot_chat_receipt_application ON bot_chat ((payload->'receiptResult'->>'applicationId')) WHERE payload ? 'receiptResult';
      CREATE INDEX IF NOT EXISTS bot_chat_entry_application ON bot_chat USING gin(jsonb_path_query_array(payload,'$.entries[*].result.applicationId'));
      -- 予約した確定（ADR-144）。operations は届く物品、changes は後から成立する状態、quest_id は設計図の段階。
      CREATE TABLE IF NOT EXISTS bot_reservation (
      id uuid PRIMARY KEY,world_id uuid NOT NULL,actor_id uuid NOT NULL,due timestamptz NOT NULL,
      text text NOT NULL,operations jsonb,changes jsonb,direct_scope text,
      premises uuid[] NOT NULL DEFAULT '{}',place_id uuid,target_ids uuid[] NOT NULL DEFAULT '{}');
      CREATE INDEX IF NOT EXISTS bot_reservation_actor ON bot_reservation(world_id,actor_id,due);
      CREATE INDEX IF NOT EXISTS bot_reservation_world ON bot_reservation(world_id,due,id);
      CREATE INDEX IF NOT EXISTS bot_reservation_place ON bot_reservation(world_id,place_id,due) WHERE place_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS bot_reservation_targets ON bot_reservation USING gin(target_ids);
      -- 成立の条件（申請者が書いた式）。条件のある予約は期日から7日で取りやめる。
      ALTER TABLE bot_reservation ADD COLUMN IF NOT EXISTS condition jsonb,
        -- 材料の要件と提供済みの数、未提供の数の合計。
        ADD COLUMN IF NOT EXISTS requirements jsonb,ADD COLUMN IF NOT EXISTS missing integer NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS quest_id uuid,DROP CONSTRAINT IF EXISTS bot_reservation_check,
        -- 多段の予約の、まだ予約にしていない先の段（ADR-190）。多段の予約でない行は NULL。
        -- completed は成立した段の成果と時刻（#1741）。記録を始める前に立てた予約は NULL。
        ADD COLUMN IF NOT EXISTS stages jsonb,ADD COLUMN IF NOT EXISTS completed jsonb,
        -- 選択式の二段階で習得する技能の名前（任意）と本文（#1751）。ほかの予約と、列を足す前に立てた予約は NULL。
        ADD COLUMN IF NOT EXISTS learning jsonb,
        -- 依頼の報酬の取り置きと、払っていない個数（ADR-190）。依頼でない行は NULL。
        ADD COLUMN IF NOT EXISTS reward jsonb, ADD COLUMN IF NOT EXISTS claimant uuid,
        -- 期日の処理で、世界に確定を断られた最後の時刻（#1746）。
        ADD COLUMN IF NOT EXISTS refused_at timestamptz;
      -- 期限の巡回が読む順。
      ${reservationPatrolIndex};
      DROP INDEX IF EXISTS bot_reservation_due;
      -- 支払い元の予約を、取り置きのIDから引く（#1747）。
      CREATE INDEX IF NOT EXISTS bot_reservation_escrow ON bot_reservation((reward->>'escrowId')) WHERE reward IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS commission_holder ON bot_reservation(world_id,claimant) WHERE claimant IS NOT NULL;
      CREATE TABLE IF NOT EXISTS commission_cooldown(
        world_id uuid,place_id uuid,pattern uuid,destination uuid,until_at timestamptz NOT NULL,
        PRIMARY KEY(world_id,place_id,pattern,destination));
      -- 成長予約（ADR-185）の段を、多段の予約の形へ直す。
      UPDATE bot_reservation SET stages=(
        SELECT jsonb_agg(jsonb_build_object(
          'outcome',jsonb_build_object('kind','state','text',s->'text'),
          'needs',jsonb_build_array(jsonb_build_object('label',s->'label','count',s->'count','by','action')),
          'waitMinutes',s->'waitMinutes') ORDER BY n)
        FROM jsonb_array_elements(stages) WITH ORDINALITY AS t(s,n))
        WHERE stages->0 ? 'label';
      DO $$ BEGIN
        IF to_regclass('bot_arrival') IS NOT NULL THEN
          INSERT INTO bot_reservation(id,world_id,actor_id,due,text,operations,direct_scope)
            SELECT id,world_id,actor_id,due,text,operations,direct_scope FROM bot_arrival ON CONFLICT (id) DO NOTHING;
          DROP TABLE bot_arrival;
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS player_notice (
      id uuid PRIMARY KEY,world_id uuid NOT NULL,actor_id uuid NOT NULL,created_at timestamptz NOT NULL,
      text text NOT NULL,read boolean NOT NULL DEFAULT false);
      -- kindは通知の種類。列を足す前と、旧版のサーバーが書いた通知はNULLになる。
      ALTER TABLE player_notice ADD COLUMN IF NOT EXISTS delivery jsonb, ADD COLUMN IF NOT EXISTS kind text;
      CREATE INDEX IF NOT EXISTS player_notice_actor ON player_notice(world_id,actor_id,created_at);
      CREATE TABLE IF NOT EXISTS player_appointment (
      id uuid PRIMARY KEY,world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
      actor_id uuid NOT NULL,at timestamptz NOT NULL,text text NOT NULL,notified boolean NOT NULL DEFAULT false);
      CREATE INDEX IF NOT EXISTS player_appointment_actor ON player_appointment(world_id,actor_id,at,id);
      CREATE INDEX IF NOT EXISTS player_appointment_at ON player_appointment(at,id);
      ${receiptRecallSchema}`,
  );
  // 他のテーブルのDDLロックを持ったまま通知の一覧用の索引を構築しない。
  // 同時に起動した版が索引を重ねて作ると、名前の重複で起動が落ちる。先に表を押さえて順に作る。
  await defineSchema(
    bot.pool,
    `LOCK TABLE player_notice IN SHARE ROW EXCLUSIVE MODE;
      CREATE INDEX IF NOT EXISTS player_notice_kind ON player_notice(world_id,actor_id,kind,read,created_at DESC,id)`,
  );
  await bot.applications.setup();
  await bot.blueprints.setup();
  await bot.npcWork.setup();
  // Give turns already in progress a full grace period when this is first deployed.
  await bot.pool.query(
    `UPDATE bot_session s SET data=jsonb_set(data,'{turnActivityAt}',to_jsonb($1::text))
       WHERE NOT (data ? 'turnActivityAt')
         AND EXISTS (SELECT 1 FROM bot_scene a WHERE a.session_id=s.id AND NOT a.closed)`,
    [bot.now().toISOString()],
  );
}
