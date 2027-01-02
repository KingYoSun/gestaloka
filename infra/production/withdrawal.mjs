import { ledgerStatements, remoteLedger } from "./withdrawal-ledger.mjs";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ImageStore, deleteUnusedImages } from "@gestaloka/server/images";
import { redact, reviewRule } from "./withdrawal-review.mjs";

const require = createRequire(
  new URL("../../packages/server/package.json", import.meta.url),
);
const { Pool } = require("pg");
const neo4j = require("neo4j-driver");
const originKey = (secret) =>
  createHash("sha256")
    .update("withdrawal-ledger:")
    .update(secret)
    .digest("hex");

// 本人の人物が残した伝言を撤去し、撤去の記録を残す。消去のときは本文も消す（ADR-244）。
// 担当NPCとして操作していただけの人物は、元のプレイヤーの伝言があるので除く。
export const withdrawPosts = (db, user, erase = false) =>
  db.query(
    `UPDATE place_post SET ${erase ? "body=''," : ""}
      removed_at=coalesce(removed_at,now()),removed_by=coalesce(removed_by,'author')
     WHERE author_id IN (SELECT a.actor_id FROM world_access a JOIN world_subject s ON s.id=a.subject_id
       WHERE s.user_id=$1 AND a.role='player' AND (s.id=s.user_id OR s.token_hash IS NOT NULL))`,
    [user],
  );

// 退会した人物は世界から去ったものとして、相手の要る用件と取引を閉じる（ADR-247）。
// 用件の通常の取り消しは、記憶帳への写しと相手への通知を作るので使わない。
async function leaveWorld(db, actors, receipts) {
  // 店主を務める未完了の計画を止める。開店の確定と順番を決めるため、出品を閉じる前に計画の行を押さえる。
  await db.query(
    `UPDATE blueprint_quest SET data=data||'{"keeperLeft":true}' WHERE data#>>'{plan,keeperId}'=ANY($1::text[])
       AND data#>>'{template,mode}'<>'craft' AND data->>'phase' IN ('draft','build','open')`,
    [actors],
  );
  const closed = (
    await db.query(
      `UPDATE npc_task SET state='cancelled',wait=NULL,next_at=NULL,version=version+1
       WHERE counterpart_id=ANY($1::uuid[]) AND state IN ('ready','waiting') RETURNING id::text`,
      [actors],
    )
  ).rows.map(({ id }) => id);
  // 終えた用件を待つほかの用件は、通常の取り消しと同じく、段取りを外して次の判断に回す。
  await db.query(
    `WITH resumed AS (
       UPDATE npc_task SET state='ready',wait=NULL,next_at=NULL,plan=NULL,version=version+1,
         evidence=jsonb_build_object('kind','task','id',wait->>'id','taskState','cancelled')
       WHERE state='waiting' AND wait->>'kind'='task' AND wait->>'id'=ANY($1::text[]) RETURNING world_id,actor_id)
     UPDATE bot_npc n SET work_due=least(n.work_due,now()) FROM resumed r
     WHERE n.world_id=r.world_id AND n.actor_id=r.actor_id AND n.controller='server'`,
    [closed],
  );
  // NPCが渡そうとした受領待ちは、残すと期限の知らせが届くので閉じる。
  // 世界で成立した直後に止まったものだけは、期限を今にして、期限の巡回に成立を記録させる。
  const { rows: waiting } = await db.query(
    `SELECT a.id,c.world_id AS graph FROM play_application a JOIN world_construction c ON c.id=a.world_id
     WHERE a.result IS NULL AND a.share IS NOT NULL AND a.recipients<@$1::uuid[]
       AND EXISTS (SELECT 1 FROM npc_task_step s WHERE s.id=a.id) FOR UPDATE OF a`,
    [actors],
  );
  const settled = waiting.length
    ? (await receipts(waiting)).map(({ id }) => id)
    : [];
  await db.query(
    "UPDATE play_application SET deadline=least(deadline,now()) WHERE id=ANY($1::uuid[])",
    [settled],
  );
  // 出品は、利用者の記録がない開店時のものもあるので、売り手の人物で閉じる。購入の途中なら、その確定を待つ。
  await db.query(
    `UPDATE play_application SET result=jsonb_build_object('applicationId',id,'state','withdrawn','message','相手が退会しました')
     WHERE result IS NULL AND ((offer IS NOT NULL AND sender=ANY($1::uuid[])) OR id=ANY($2::uuid[]))`,
    [actors, waiting.map(({ id }) => id).filter((id) => !settled.includes(id))],
  );
}

// 店主の退会で止まる計画の発案者に、理由と手続きを計画ごとに一度だけ知らせる（ADR-247）。
// 受付の時だけ呼ぶ。消去と復元後の再適用には、この知らせを始める前に受け付けた退会も含まれる。
async function noticePlans(db, actors, receipts) {
  const { rows } = await db.query(
    `SELECT q.id,m.mutation->>'commit' AS commit,m.mutation#>>'{quest,phase}' AS next,c.world_id AS graph
     FROM blueprint_quest q JOIN world_construction c ON c.id=q.world
     LEFT JOIN reservation_mutation m ON m.world=q.world AND m.reservation=q.id AND m.mutation IS NOT NULL
     WHERE q.data#>>'{plan,keeperId}'=ANY($1::text[]) AND q.data ? 'keeperLeft'
       AND q.data->>'phase' IN ('draft','build','open')`,
    [actors],
  );
  // 途中で止まった提供が世界で確定していれば、計画はその後の段階にある。中止は退会の後も進む。
  const pending = rows.filter((row) => row.commit);
  const settled = pending.length
    ? (
        await receipts(
          pending.map(({ commit, graph }) => ({ id: commit, graph })),
        )
      ).map(({ id }) => id)
    : [];
  const stopped = rows.filter(
    ({ commit, next }) =>
      next !== "cancelled" && !(next === "done" && settled.includes(commit)),
  );
  await db.query(
    `WITH inserted AS (
       INSERT INTO player_notice(id,world_id,actor_id,created_at,text,kind)
       SELECT application_notice_id(q.id,'keeper-left',p.author),q.world,p.author,now(),
         '店主が退会したため、設計図 '||q.id||CASE q.data->>'phase' WHEN 'draft' THEN ' は着工できません。手続きは不要です'
           ELSE ' は進められません。blueprint-cancel で中止すると、まだ使っていない材料が提供者に戻ります' END,'system'
       FROM blueprint_quest q, LATERAL (SELECT (q.data->>'author')::uuid AS author) p
       WHERE q.id=ANY($1::uuid[]) AND p.author<>ALL($2::uuid[]) AND (
         EXISTS (SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id AND s.active
           WHERE a.construction_id=q.world AND a.actor_id=p.author)
         OR EXISTS (SELECT 1 FROM bot_npc WHERE world_id=q.world AND actor_id=p.author))
       ON CONFLICT DO NOTHING RETURNING world_id,actor_id)
     SELECT pg_notify('gestaloka_turn',world_id::text||':'||actor_id::text) FROM inserted`,
    [stopped.map(({ id }) => id), actors],
  );
}

// 世界で成立した直後に止まった購入には結果がなく、買った出品も書かれていない。
// 買おうとした出品のIDが申請にあれば、世界の確定記録があることだけを確かめる。列のない復元データでも読めるようにする。
// IDのない旧版の申請は、要求のハッシュが出品と代価の品のIDから決まるので、世界の確定記録にある品を当てはめて確かめる。
async function soldOffers(db, user, receipts) {
  const { rows } = await db.query(
    `SELECT r.id,r.hash,to_jsonb(r)->>'exchange_offer_id' AS bought,c.world_id AS graph,array_agg(a.id::text) AS offers FROM play_application a
     JOIN bot_request own ON own.id=a.id AND own.user_id=$1
     JOIN world_construction c ON c.id=a.world_id
     JOIN bot_request r ON r.world_id=a.world_id AND r.command='exchange' AND r.result IS NULL AND r.user_id<>$1
       AND coalesce(to_jsonb(r)->>'exchange_offer_id',a.id::text)=a.id::text
     WHERE a.offer IS NOT NULL GROUP BY r.id,c.world_id`,
    [user],
  );
  if (!rows.length) return [];
  const pending = new Map(rows.map((row) => [row.id, row]));
  return (await receipts(rows)).flatMap(({ id: requestId, data }) => {
    const { hash, bought, offers } = pending.get(requestId);
    if (bought) return [bought];
    const items = [
      ...new Set(data.match(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g)),
    ];
    return offers.filter((offerId) =>
      items.some(
        (paymentItemId) =>
          createHash("sha256")
            .update(
              JSON.stringify({
                command: "exchange",
                offerId,
                paymentItemId,
                requestId,
              }),
            )
            .digest("hex") === hash,
      ),
    );
  });
}

// 本人が送った申請を消す。相手が読む成立済みの売買だけは、当事者と品・代価・日時に絞って残す（ADR-247）。
// 担当として出した店の出品は、その人物のものなので公開を続ける。本人の出品は、先に leaveWorld で閉じておく。
export async function eraseRequests(db, user, receipts) {
  const pick = (column, ...keys) =>
    `(SELECT jsonb_object_agg(key,value) FROM jsonb_each(${column}) WHERE key IN ('${keys.join("','")}'))`;
  // 本人が申し出た売買が世界で成立した直後に止まっていれば、相手の再送か期限の巡回が成立を記録できるように残す。
  const { rows: waiting } = await db.query(
    `SELECT a.id,c.world_id AS graph FROM play_application a JOIN bot_request r ON r.id=a.id
     JOIN world_construction c ON c.id=a.world_id
     WHERE r.user_id=$1 AND a.result IS NULL
       AND (a.share ? 'seriesExchange' OR a.share#>>'{trade,terms,paymentLabel}' IS NOT NULL) FOR UPDATE OF a`,
    [user],
  );
  const settled = waiting.length
    ? (await receipts(waiting)).map(({ id }) => id)
    : [];
  // 未保存の購入は、保存済みの購入より先に調べる。逆にすると、間に再送で保存された購入がどちらにも載らない。
  const sold = await soldOffers(db, user, receipts);
  const kept = (
    await db.query(
      `SELECT r.id FROM bot_request r LEFT JOIN play_application a ON a.id=r.id
       WHERE r.user_id=$1 AND (
         (r.result->>'state'='accepted' AND (r.command='exchange' OR (r.command='demand' AND
           jsonb_path_exists(r.result,'$.items[*].holding ? (@.fromId==$payer)',jsonb_build_object('payer',r.actor_id)))))
         OR (a.result->>'state'='accepted' AND (a.share ? 'seriesExchange' OR a.share#>>'{trade,terms,paymentLabel}' IS NOT NULL))
         OR (a.offer IS NOT NULL AND (a.result IS NULL OR EXISTS (
           SELECT 1 FROM bot_request bought WHERE bought.world_id=r.world_id AND bought.command='exchange'
             AND bought.result->>'state'='accepted' AND bought.result ? 'offerId' AND bought.result->>'offerId'=r.id::text)))
         OR EXISTS (
           SELECT 1 FROM bot_chat c WHERE c.payload ? 'receiptResult'
             AND c.payload->'receiptResult'->>'applicationId'=r.id::text
             AND c.payload->'receiptResult'->>'outcome'='accepted'
             AND (c.payload->'receiptResult'->>'message' LIKE '交換が成立しました。「%' OR (r.command<>'update' AND 1<(
               SELECT count(DISTINCT receiver) FROM jsonb_path_query((SELECT n.payload FROM bot_chat n
                 WHERE n.session_id=c.session_id AND n.id>c.id ORDER BY n.id LIMIT 1),'$.entries[0].result.items[*].holding.toId') receiver)))))`,
      [user],
    )
  ).rows.map(({ id }) => id);
  kept.push(...settled, ...sold);
  await db.query(
    `DELETE FROM play_application a USING bot_request r WHERE r.id=a.id AND r.user_id=$1 AND NOT r.id=ANY($2::uuid[])`,
    [user, kept],
  );
  await db.query(
    "DELETE FROM bot_request WHERE user_id=$1 AND NOT id=ANY($2::uuid[])",
    [user, kept],
  );
  await db.query(
    `UPDATE play_application SET offer=offer-'text',deadline=least(deadline,now()),
       share=${pick("share", "trade", "seriesExchange", "items")}
         #-'{trade,terms,text}' #-'{seriesExchange,given,basis}' #-'{seriesExchange,payment,basis}' || '{"text":"","changes":{"nodes":[],"revisions":[]}}',
       result=${pick("result", "applicationId", "state", "commitId", "items")} || '{"message":"退会に伴い、申請の文を消しました"}'
     WHERE id=ANY($1::uuid[]) AND (result IS NOT NULL OR id=ANY($2::uuid[]))`,
    [kept, settled],
  );
  // 残す列だけを挙げる。復元した旧版のDBにない列も、後から加わる列も、ここでは扱わずに済む。
  const cleared = (
    await db.query(
      `SELECT quote_ident(column_name) AS name FROM information_schema.columns
       WHERE table_schema=current_schema() AND table_name='bot_request' AND NOT column_name=ANY($1)`,
      [
        [
          ...["id", "world_id", "actor_id", "command", "received_at"],
          ...["instant_purchase_seller_access_id", "user_id", "hash", "result"],
        ],
      ],
    )
  ).rows.map(({ name }) => `,${name}=DEFAULT`);
  // 成立していない購入は、出品が消えればIDも残さない。処理中の購入は、出品がないと断る時に自分で消すので、待ち合わない。
  if (cleared.includes(",exchange_offer_id=DEFAULT"))
    await db.query(
      `UPDATE bot_request SET exchange_offer_id=NULL WHERE id IN (SELECT r.id FROM bot_request r WHERE r.exchange_offer_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM play_application a WHERE a.id=r.exchange_offer_id) FOR UPDATE SKIP LOCKED)`,
    );
  // 利用者なしは来歴不明の旧い記録を表すので、誰とも一致しないIDに替える。
  await db.query(
    `UPDATE bot_request SET user_id=gen_random_uuid(),hash='',
       result=CASE command WHEN 'exchange' THEN ${pick("result", "state", "commitId", "offerId", "code", "message")}
         ELSE ${pick("result", "applicationId", "state", "commitId", "items")} END${cleared.join("")}
     WHERE user_id=$1`,
    [user],
  );
}

// 会話の記録と、閉じた場面に残る写しの名前を「退会済み」に変える。発言と出来事は変えない。
async function hideNames(db, actors) {
  const names = (
    await db.query(
      `SELECT DISTINCT payload#>>'{transition,name}' AS name FROM bot_chat
       WHERE payload#>>'{transition,actorId}'=ANY($1::text[])`,
      [actors],
    )
  ).rows.map(({ name }) => name.replace(/[^\p{L}\p{N}]/gu, "\\$&"));
  const params = [actors, names.join("|") || null];
  // 入退場や手番の知らせは、本人のものと、本人へ手番を回したものに名前が入る。
  const hidden = (p) => `${p}
    || CASE WHEN jsonb_path_query_array(${p},'$.entries[*].actorId') ?| $1::text[] THEN jsonb_build_object('entries',
      (SELECT jsonb_agg(CASE WHEN e->>'actorId'=ANY($1::text[]) THEN e||'{"label":"退会済み"}' ELSE e END ORDER BY n)
       FROM jsonb_array_elements(${p}->'entries') WITH ORDINALITY AS items(e,n))) ELSE '{}' END
    || CASE WHEN $1::text[] && ARRAY[${p}#>>'{transition,actorId}',${p}#>>'{transition,passedTo}'] THEN jsonb_build_object('transition',
      ${p}->'transition'||jsonb_build_object('message',
        coalesce(regexp_replace(${p}#>>'{transition,message}',$2::text,'退会済み','g'),${p}#>>'{transition,message}'))
      || CASE WHEN ${p}#>>'{transition,actorId}'=ANY($1::text[]) THEN '{"name":"退会済み"}'::jsonb ELSE '{}' END) ELSE '{}' END`;
  const chats = (
    await db.query(
      `UPDATE bot_chat SET payload=${hidden("payload")}
       WHERE jsonb_path_query_array(payload,'$.entries[*].actorId') ?| $1::text[]
         OR $1::text[] && ARRAY[payload#>>'{transition,actorId}',payload#>>'{transition,passedTo}'] RETURNING id`,
      params,
    )
  ).rows.map(({ id }) => id);
  // 写しは場面の行と、プレイを終えた要求の応答にある。
  for (const [table, path, same] of [
    ["bot_scene", "{entries}", "s.id=seen.scene_id"],
    [
      "bot_request",
      "{result,entries}",
      "s.command='finish' AND s.result->>'sceneId'=seen.scene_id::text",
    ],
  ])
    await db.query(
      `UPDATE ${table} s SET result=jsonb_set(s.result,'${path}',
         (SELECT jsonb_agg(x||jsonb_build_object('payload',${hidden("(x->'payload')")}) ORDER BY i)
          FROM jsonb_array_elements(s.result#>'${path}') WITH ORDINALITY AS copies(x,i)))
       FROM (SELECT DISTINCT scene_id,actor_id FROM bot_record WHERE chat_id=ANY($3::bigint[])) seen
       WHERE s.actor_id=seen.actor_id AND ${same} AND s.result#>'${path}'<>'[]'`,
      [...params, chats],
    );
}

// The control database is outside the three databases replaced by restore.
export class Withdrawals {
  constructor(engine) {
    this.engine = engine;
    const { WITHDRAWAL_LEDGER_D1_URL: url, WITHDRAWAL_LEDGER_D1_TOKEN: token } =
      engine.env;
    if (url !== undefined || token !== undefined) {
      this.query = remoteLedger(url, token);
      return;
    }
    this.db = new Pool({
      connectionString:
        engine.env.WITHDRAWAL_LEDGER_DATABASE_URL ||
        `postgres://ory:${engine.env.ORY_DATABASE_PASSWORD}@identity-postgres:5432/ory`,
      connectionTimeoutMillis: 5000,
      allowExitOnIdle: true,
    });
    this.db.on("error", () => {});
    const sql = ledgerStatements(false);
    this.query = async (name, params) =>
      (await this.db.query(sql[name], params)).rows;
  }
  async authority(secret, register = false) {
    const source = originKey(secret);
    if (register) {
      if (this.db)
        await this.db.query(`CREATE TABLE IF NOT EXISTS withdrawal_authority (
        source text PRIMARY KEY, id uuid UNIQUE NOT NULL, restore_after timestamptz);
        CREATE TABLE IF NOT EXISTS story_review(
          authority uuid REFERENCES withdrawal_authority(id), target text, reason text NOT NULL,
          suspended boolean NOT NULL, decided_at timestamptz NOT NULL, PRIMARY KEY(authority,target));
        CREATE TABLE IF NOT EXISTS withdrawal_legacy_backup(authority uuid NOT NULL REFERENCES withdrawal_authority(id),
          job uuid NOT NULL, PRIMARY KEY(authority,job));
        CREATE TABLE IF NOT EXISTS withdrawal_receipt (
        authority uuid NOT NULL REFERENCES withdrawal_authority(id), receipt uuid PRIMARY KEY,
        user_id uuid, identity_id uuid, keep uuid[] NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now(),
        retention_days bigint NOT NULL, origin_host text NOT NULL, structured_at timestamptz, reviewed_at timestamptz,
        rules jsonb NOT NULL DEFAULT '[]', erased_at timestamptz, finished_at timestamptz, UNIQUE(authority,user_id));
        CREATE INDEX IF NOT EXISTS withdrawal_pending ON withdrawal_receipt(authority,confirmed_at) WHERE erased_at IS NULL`);
      const marker = `withdrawal-authority-${source}.json`;
      const expected = await this.engine.load(marker, null);
      if (!expected) {
        await this.query("register", [source, randomUUID()]);
      }
      const id = await this.authority(secret);
      if (expected && expected !== id)
        throw new Error("WITHDRAWAL_LEDGER_MISMATCH");
      if (!expected) {
        // Legacy manifests have no authority ID. Bind only generations for
        // which this installation has an independent completed capture receipt.
        for (const name of await readdir(join(this.engine.root, "jobs"))) {
          if (!name.endsWith(".json")) continue;
          const job = await this.engine.load("jobs/" + name, null);
          if (job?.operation === "backups.create" && job.state === "complete")
            await this.query("legacy", [id, job.id]);
        }
        await this.engine.save(marker, id);
      }
      return id;
    }
    const id = (await this.query("lookup", [source]))[0]?.id;
    if (!id) throw new Error("WITHDRAWAL_LEDGER_UNAVAILABLE");
    return id;
  }
  async accept(input) {
    const { user, identity, keep } = z
      .object({ user: z.uuid(), identity: z.uuid(), keep: z.array(z.uuid()) })
      .parse(input);
    const authority = await this.authority(
      this.engine.env.OPERATIONS_TOKEN_SECRET,
      true,
    );
    const db = await this.engine.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        "SELECT singleton FROM operation_state WHERE singleton FOR UPDATE",
      );
      const account = (
        await db.query(
          `SELECT u.role,u.banned FROM app_identity i LEFT JOIN app_user u ON i.id=u.id
      WHERE i.id=$1 AND i.ory_id=$2`,
          [user, identity],
        )
      ).rows[0];
      if (!account) throw new Error("WITHDRAWAL_ACCOUNT_UNAVAILABLE");
      if (
        account.role === "admin" &&
        !account.banned &&
        !(
          await db.query(
            "SELECT 1 FROM app_user WHERE role='admin' AND NOT banned AND id<>$1 LIMIT 1",
            [user],
          )
        ).rowCount
      )
        throw new Error("LAST_ADMIN");
      const retention =
        (await this.engine.settings()).configuration?.retentionDays ?? 0;
      const [row] = await this.query("accept", [
        authority,
        randomUUID(),
        user,
        identity,
        keep,
        retention,
        this.engine.project,
      ]);
      const left = await this.hide(db, user, row.keep);
      await noticePlans(
        db,
        left.map((r) => r.actor),
        (requests) => this.receipts(requests),
      );
      await db.query("COMMIT");
      return row;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
  images() {
    return (this.store ??= new ImageStore(this.engine.env));
  }
  async hide(db, user, keep) {
    const icons = await db.query(
      `DELETE FROM world_player_icon WHERE player_id IN (
        SELECT a.id FROM world_access a JOIN world_subject s ON s.id=a.subject_id WHERE s.user_id=$1
        UNION SELECT id FROM world_join WHERE subject_id=$1) RETURNING image_key`,
      [user],
    );
    // ADR-173: 退会した人の画像は保存先からも消す。同じ画像を残る行が使っていれば残す。
    await deleteUnusedImages(
      db,
      icons.rows.map((r) => r.image_key),
      this.images(),
    );
    await db.query(
      "UPDATE app_user SET banned=true,public_spectating=false WHERE id=$1",
      [user],
    );
    await db.query("UPDATE world_subject SET active=false WHERE user_id=$1", [
      user,
    ]);
    await db.query("UPDATE player_device SET revoked=true WHERE user_id=$1", [
      user,
    ]);
    await db.query("UPDATE player_waiting SET active=false WHERE user_id=$1", [
      user,
    ]);
    await db.query(
      "UPDATE player_story SET deleted_at=coalesce(deleted_at,now()) WHERE author_id=$1 AND NOT(id=ANY($2::uuid[]))",
      [user, keep],
    );
    await withdrawPosts(db, user);
    // 担当用の登録は除く。担当NPCとして動かしただけの人物は、退会する本人の人物ではない。
    const { rows } = await db.query(
      `SELECT DISTINCT a.actor_id AS actor,c.world_id AS graph
        FROM world_access a JOIN world_subject s ON s.id=a.subject_id JOIN world_construction c ON c.id=a.construction_id
        WHERE s.user_id=$1 AND (s.id=s.user_id OR s.token_hash IS NOT NULL) AND a.role='player' AND a.actor_id IS NOT NULL
        UNION SELECT j.actor_id,c.world_id FROM world_join j JOIN world_construction c ON c.id=j.construction_id
        WHERE j.subject_id=$1 AND j.actor_id IS NOT NULL`,
      [user],
    );
    await leaveWorld(
      db,
      rows.map((r) => r.actor),
      (requests) => this.receipts(requests),
    );
    return rows;
  }
  // 申請と購入のIDで、世界の確定記録を読む。
  async receipts(requests) {
    const { records } = await this.graph((tx) =>
      tx.run(
        `UNWIND $requests AS q MATCH (r:WorldReceipt {worldId:q.graph,commitId:q.id}) RETURN q.id AS id,r.data AS data`,
        { requests: requests.map(({ id, graph }) => ({ id, graph })) },
      ),
    );
    return records.map((r) => r.toObject());
  }
  // 共有グラフの1つのトランザクションで実行する。
  async graph(run) {
    const driver = neo4j.driver(
      "bolt://neo4j:7687",
      neo4j.auth.basic("neo4j", this.engine.env.NEO4J_PASSWORD),
    );
    try {
      const session = driver.session();
      try {
        return await session.executeWrite(run);
      } finally {
        await session.close();
      }
    } finally {
      await driver.close();
    }
  }
  async status(receipt) {
    return (await this.query("status", [z.uuid().parse(receipt)]))[0] ?? {};
  }
  async checkRestore(secret, manifest, resume) {
    const id = await this.authority(secret);
    if (!this.db) {
      const params = [
        id,
        manifest.at,
        manifest.withdrawalAuthority ?? null,
        manifest.id ?? null,
      ];
      if (!resume) {
        if (!(await this.query("eligible", params)).length)
          throw Error("WITHDRAWAL_LEDGER_MISMATCH");
        return;
      }
      const owner = randomUUID();
      if (!(await this.query("acquire", [...params, owner])).length)
        throw Error("WITHDRAWAL_LEDGER_MISMATCH");
      let released;
      try {
        await resume(id);
      } finally {
        released = await this.query("release", [id, owner]);
      }
      if (!released.length) throw Error("WITHDRAWAL_LEDGER_UNAVAILABLE");
      return;
    }
    const db = await this.db.connect();
    try {
      await db.query("BEGIN");
      const { rows } = await db.query(
        "SELECT 1 FROM withdrawal_authority WHERE id=$1 AND (restore_after IS NULL OR restore_after < $2::timestamptz) FOR UPDATE",
        [id, manifest.at],
      );
      if (
        !rows.length ||
        (manifest.withdrawalAuthority && manifest.withdrawalAuthority !== id)
      )
        throw new Error("WITHDRAWAL_LEDGER_MISMATCH");
      if (
        !manifest.withdrawalAuthority &&
        !(
          await db.query(
            "SELECT 1 FROM withdrawal_legacy_backup WHERE authority=$1 AND job=$2",
            [id, manifest.id],
          )
        ).rowCount
      )
        throw new Error("WITHDRAWAL_LEDGER_UNAVAILABLE");
      if (resume) await resume(id);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
  async review(input) {
    const { receipt, rules } = z
      .object({
        receipt: z.uuid(),
        rules: z.array(reviewRule),
        confirmed: z.literal(true),
      })
      .parse(input);
    const authority = await this.authority(
      this.engine.env.OPERATIONS_TOKEN_SECRET,
    );
    const [row] = await this.query("review", [authority, receipt]);
    if (!row?.structured_at) throw new Error("WITHDRAWAL_REVIEW_NOT_READY");
    const db = await this.engine.pool.connect();
    try {
      await db.query("BEGIN");
      await redact(db, rules, true);
      const allRules = [
        ...new Set([...row.rules, ...rules].map((r) => JSON.stringify(r))),
      ].map((s) => JSON.parse(s));
      // Commit the replay instructions first. A retry recognizes the edited hash.
      await this.query("reviewed", [receipt, JSON.stringify(allRules)]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
    return { receipt };
  }
  async finish(authority, oldestSnapshot) {
    if (!this.db)
      return this.query("finish", [
        authority,
        oldestSnapshot ?? "infinity",
        this.engine.project,
      ]);
    // After dropping the personal identifiers, refuse snapshots that would need them.
    await this.db.query(
      `WITH locked AS MATERIALIZED (SELECT id FROM withdrawal_authority WHERE id=$1 FOR UPDATE), finished AS (
      UPDATE withdrawal_receipt SET user_id=NULL,identity_id=NULL,keep='{}',rules='[]',finished_at=now()
      WHERE authority=(SELECT id FROM locked) AND origin_host=$3 AND finished_at IS NULL AND erased_at < $2::timestamptz RETURNING erased_at)
      UPDATE withdrawal_authority SET restore_after=greatest(restore_after,(SELECT max(erased_at) FROM finished))
      WHERE id=$1 AND EXISTS(SELECT 1 FROM finished)`,
      [authority, oldestSnapshot ?? "infinity", this.engine.project],
    );
  }
  async deadlines(authority, times) {
    if (!times.length) return [];
    if (!this.db)
      return (
        await this.query("deadlines", [authority, times, this.engine.project])
      ).map((r) => r.deadline);
    const { rows } = await this.db.query(
      `SELECT (SELECT min(confirmed_at + (30+retention_days)*interval '1 day')
      FROM withdrawal_receipt WHERE authority=$1 AND origin_host=$3 AND finished_at IS NULL AND retention_days>0
        AND s.at<=confirmed_at+interval '30 days' AND (erased_at IS NULL OR erased_at>=s.at)) AS deadline
      FROM unnest($2::timestamptz[]) WITH ORDINALITY s(at,ord) ORDER BY ord`,
      [authority, times, this.engine.project],
    );
    return rows.map((r) => r.deadline);
  }
  async apply(authority, replay = false) {
    let after = null;
    for (;;) {
      const rows = await this.query("page", [authority, replay, after]);
      for (const row of rows) {
        try {
          await this.erase(row, replay);
          if (!replay) await this.query("processed", [row.receipt]);
          if (replay && !row.reviewed_at)
            throw new Error("WITHDRAWAL_REVIEW_PENDING");
        } catch (error) {
          if (replay) throw error;
          console.error(
            "退会受付の削除処理を再試行します",
            row.receipt,
            error.code ?? error.name,
          );
        }
        after = row.user_id;
      }
      if (rows.length < 16) return;
    }
  }
  async erase(row, replay) {
    const { user_id: user, identity_id: identity, keep } = row;
    const pool = this.engine.pool;
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await redact(db, row.rules);
      if (
        !replay &&
        (
          await db.query(
            `SELECT 1 FROM runtime_execution r
        WHERE r.state IN ('running','waiting') AND (r.user_id=$1 OR r.id IN (SELECT id FROM world_join WHERE subject_id=$1))
        AND (r.job_id IS NULL OR EXISTS(SELECT 1 FROM pgboss.job j WHERE j.id=r.job_id AND j.state='active')) LIMIT 1`,
            [user],
          )
        ).rowCount
      )
        throw new Error("WITHDRAWAL_WAITING_FOR_ACTIVE_JOB");
      await db.query("SELECT id FROM app_user WHERE id=$1 FOR UPDATE", [user]);
      // 受付の後にできた用件と出品も、ここでもう一度閉じる。
      const actors = await this.hide(db, user, keep);
      const ids = actors.map((a) => a.actor);
      await db.query(
        `UPDATE operation_request r SET result=NULL,
        error='{"status":410,"code":"WITHDRAWN","message":"退会に伴い、この記録の公開を終了しました"}'
        WHERE result IS NOT NULL AND (actor_id=$1 OR id IN (
          SELECT cached.id FROM player_story s JOIN operation_request cached ON
            (cached.operation='stories.read' AND cached.result->'story'->>'id'=s.id::text) OR
            (cached.operation='stories.list' AND cached.result->'items' @> jsonb_build_array(jsonb_build_object('id',s.id)))
          WHERE s.author_id=$1))`,
        [user],
      );
      const images = (
        await db.query(
          `SELECT unnest(ARRAY[e.image_key,e.thumbnail_key]) AS key FROM player_story_episode e
          JOIN player_story s ON s.id=e.story_id WHERE s.author_id=$1 AND NOT (s.id=ANY($2::uuid[]))
          UNION ALL SELECT icon_key FROM player_device WHERE user_id=$1`,
          [user, keep],
        )
      ).rows.map((r) => r.key);
      await db.query(
        "DELETE FROM player_story WHERE author_id=$1 AND NOT (id=ANY($2::uuid[]))",
        [user, keep],
      );
      // Kept works remain readable but no longer identify the former account.
      await db.query(
        "UPDATE player_story SET author='退会済み',author_id=gen_random_uuid() WHERE author_id=$1",
        [user],
      );
      for (const table of [
        "player_story_bookmark",
        "player_device",
        "player_waiting",
        "player_initial_presentation",
        "inspection_manifest",
        "invite_use",
        "world_participation",
        "player_report_usage",
        "player_report",
        "app_legal_consent",
        "mcp_grant",
        "billing_member",
      ]) {
        await db.query(`DELETE FROM ${table} WHERE user_id=$1`, [user]);
      }
      // 復元した旧版のDBにはNPC専用リストがない場合がある。
      if (
        (await db.query("SELECT to_regclass('player_npc_base_list') AS name"))
          .rows[0].name
      )
        await db.query("DELETE FROM player_npc_base_list WHERE user_id=$1", [
          user,
        ]);
      await db.query(
        "DELETE FROM player_friend WHERE proposer=ANY($1::uuid[]) OR recipient=ANY($1::uuid[])",
        [ids],
      );
      for (const table of [
        "player_appointment",
        "player_notice",
        "player_initial_presentation",
        "inspection_manifest",
        "world_intent",
        "bot_creation_failure",
      ])
        await db.query(`DELETE FROM ${table} WHERE actor_id=ANY($1::uuid[])`, [
          ids,
        ]);
      await withdrawPosts(db, user, true);
      // 売買の通知は、本人の要求で届いたものと、本人の人物の出現個体からの購入分を消す。
      if (
        (
          await db.query(
            `SELECT to_regclass('exchange_notice') IS NOT NULL AND
             to_regprocedure('application_notice_id(uuid,text,uuid)') IS NOT NULL AS present`,
          )
        ).rows[0].present
      )
        await db.query(
          `DELETE FROM exchange_notice e
           WHERE (actor_id=ANY($1::uuid[]) AND id=application_notice_id(request_id,'instant-exchange',actor_id))
             OR EXISTS (SELECT 1 FROM bot_request r
               WHERE r.id IN (e.source_id,e.offer_id) AND r.user_id=$2 AND r.actor_id=e.actor_id)`,
          [ids, user],
        );
      await db.query("UPDATE world_scene SET user_id=NULL WHERE user_id=$1", [
        user,
      ]);
      await db.query(
        "DELETE FROM api_request USING world_subject s WHERE subject_id=s.id AND s.user_id=$1",
        [user],
      );
      await db.query(
        "DELETE FROM world_event USING world_subject s WHERE subject_id=s.id AND s.user_id=$1",
        [user],
      );
      await db.query(
        `UPDATE llm_call SET request='{}',response=NULL,user_id=NULL WHERE user_id=$1 OR operation_id IN
        (SELECT operation_id FROM world_join WHERE subject_id=$1)`,
        [user],
      );
      await db.query(
        `UPDATE world_operation SET request=request-'actionText'-'participantName',messages=NULL,candidate=NULL,result=NULL
        WHERE id IN (SELECT operation_id FROM world_join WHERE subject_id=$1)`,
        [user],
      );
      for (const table of [
        "checkpoint_writes",
        "checkpoint_blobs",
        "checkpoints",
      ])
        await db.query(
          `DELETE FROM ${table} t USING world_join j WHERE j.subject_id=$1 AND t.thread_id LIKE j.operation_id::text||':%'`,
          [user],
        );
      await db.query("DELETE FROM world_join WHERE subject_id=$1", [user]);
      await db.query(
        `DELETE FROM world_access USING world_subject s WHERE subject_id=s.id AND s.user_id=$1`,
        [user],
      );
      await db.query(
        "UPDATE world_subject SET active=false,token_hash=NULL,user_id=NULL WHERE user_id=$1",
        [user],
      );
      await db.query(
        "UPDATE bot_npc SET controller=NULL,user_id=NULL WHERE user_id=$1",
        [user],
      );
      await eraseRequests(db, user, (requests) => this.receipts(requests));
      if (ids.length) {
        await hideNames(db, ids);
        await this.graph(async (tx) => {
          const targets = await tx.run(
            `UNWIND $actors AS actor MATCH (n:WorldNode {worldId:actor.graph,id:actor.actor})
            RETURN actor.graph AS graph,n.id AS actor,[(n)-[r:status {role:'content'}]->(m) | [m.id,r.data]] AS states`,
            { actors },
          );
          const found = await tx.run(
            `UNWIND $targets AS target
            CALL (target) {
              MATCH (n:WorldNode {worldId:target.graph,id:target.id}) RETURN n
              UNION ALL MATCH (n:WorldRevision {worldId:target.graph,nodeId:target.id}) RETURN n
            }
            RETURN elementId(n) AS key,n.data AS data`,
            {
              // 呼び名も由来もない状態は、本人が登録した人物設定（npc-input.tsのisProfile）。
              targets: targets.records.flatMap((r) =>
                [
                  r.get("actor"),
                  ...r.get("states").flatMap(([id, data]) => {
                    const { text, stateOrigin } = JSON.parse(data);
                    return text || stateOrigin ? [] : [id];
                  }),
                ].map((id) => ({ graph: r.get("graph"), id })),
              ),
            },
          );
          await tx.run(
            `UNWIND $rows AS row MATCH (n) WHERE elementId(n)=row.key
              SET n.data=row.data REMOVE n.judgmentLong,n.judgmentExcerpt,n.judgmentSourceHash,n.judgmentClaim,n.judgmentAvailableAt`,
            {
              rows: found.records.map((r) => ({
                key: r.get("key"),
                data: JSON.stringify({
                  ...JSON.parse(r.get("data")),
                  text: "退会済み",
                }),
              })),
            },
          );
        });
      }
      await deleteUnusedImages(db, images, this.images());
      // Kratos owns password hashes, OIDC links and browser sessions. A 404
      // also occurs when replaying against a snapshot from before registration.
      const result = await fetch(
        `http://kratos:4434/admin/identities/${identity}`,
        { method: "DELETE", signal: AbortSignal.timeout(10000) },
      );
      if (!result.ok && result.status !== 404)
        throw new Error("WITHDRAWAL_IDENTITY_UNAVAILABLE");
      await db.query(
        "UPDATE app_identity SET ory_id=gen_random_uuid() WHERE id=$1 AND ory_id=$2",
        [user, identity],
      );
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
}
