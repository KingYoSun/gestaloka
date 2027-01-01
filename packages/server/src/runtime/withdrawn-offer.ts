import { createHash } from "node:crypto";
import type pg from "pg";
import { AccessError } from "../http/access-error.js";
import type { WorldStore } from "../world/store.js";

type Db = Pick<pg.Pool, "query">;
type Scope = { db: Db; store: WorldStore; graph: string; requestId: string };
type OfferState = "open" | "trading" | "sold" | "unsaved" | "closed";

/** 変更せずに断った時の、出品の状態を監査へ渡す。 */
export class OfferRefused extends AccessError {
  constructor(
    code: string,
    message: string,
    readonly state: OfferState,
  ) {
    super(409, code, message);
  }
}
// 権限がない相手にも同じ応答を返し、出品があるかを示さない。
export const offerNotFound = () =>
  new AccessError(404, "OFFER_NOT_FOUND", "この世界の出品を確認できません");

/**
 * 世界で成立した直後に止まった購入には結果がなく、買った出品も書かれていない。
 * 要求のハッシュは出品と代価の品のIDから決まるので、世界の確定記録にある品を当てはめて、買われた出品を確かめる。
 */
export const boughtOffers = (
  requestId: string,
  hash: string,
  receipt: string,
  offers: string[],
) => {
  const items = [
    ...new Set(receipt.match(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g)),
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
};

// 購入は結果を保存するまで出品の行を押さえる。待たずに押さえ、押さえられなければ処理中として断る。
async function lockOffer(db: Db, world: string, id: string) {
  const { rows } = await db
    .query<{
      id: string;
      sender: string;
      result: { closedBy?: string } | null;
      snapshot: string;
    }>(
      `SELECT id::text,sender,result,md5(jsonb_build_array(sender,place,offer)::text) AS snapshot
       FROM play_application WHERE world_id=$1 AND id=$2 AND offer IS NOT NULL FOR UPDATE NOWAIT`,
      [world, id],
    )
    .catch((error: { code?: string }) => {
      if (error.code !== "55P03") throw error;
      throw new OfferRefused(
        "OFFER_TRADING",
        "この出品は購入の処理中です。終わってから新しい要求IDで確かめ直してください",
        "trading",
      );
    });
  return rows[0];
}

// 出品の行には購入が残らないので、買い手の要求と世界の確定記録から調べる。
async function refuseTraded(
  { db, store, graph }: Scope,
  world: string,
  offer: string,
) {
  const { rows } = await db.query<{ id: string; hash: string; sold: boolean }>(
    `SELECT id::text,hash,result IS NOT NULL AS sold FROM bot_request
     WHERE world_id=$1 AND command='exchange' AND (result IS NULL OR (result->>'state'='accepted' AND lower(result->>'offerId')=$2))`,
    [world, offer],
  );
  if (rows.some(({ sold }) => sold))
    throw new OfferRefused(
      "OFFER_SOLD",
      "この出品には成立した購入があります",
      "sold",
    );
  const receipts = await store
    .receipts(
      graph,
      rows.map(({ id }) => id),
    )
    .catch(() => {
      throw new AccessError(
        503,
        "OFFER_TRADES_UNREADABLE",
        "購入の記録を読み取れないため、出品を変えていません。時間をおいて確かめ直してください",
      );
    });
  for (const receipt of receipts) {
    const { id, hash } = rows.find((row) => row.id === receipt.commitId)!;
    if (boughtOffers(id, hash, JSON.stringify(receipt), [offer]).length)
      throw new OfferRefused(
        "OFFER_TRADE_UNSAVED",
        "世界で成立し、結果が未保存の購入があります",
        "unsaved",
      );
  }
}

/**
 * 退会の受付は本人の参加だけを無効にし、消去は参加の行を消して人物の記録の全部の版に印を残す。
 * 利用停止と端末の許可解除では参加は有効なままである。担当NPCの登録は、担当を外した後も残る。
 */
async function withdrawn(
  { db, store, graph }: Scope,
  world: string,
  actor: string,
) {
  const { npc, active, own } = (
    await db.query<{ npc: boolean; active: boolean | null; own: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2) AS npc,
         bool_or(s.active) AS active,bool_or(s.id=s.user_id OR s.token_hash IS NOT NULL) AS own
       FROM world_access a JOIN world_subject s ON s.id=a.subject_id WHERE a.construction_id=$1 AND a.actor_id=$2`,
      [world, actor],
    )
  ).rows[0]!;
  if (npc || active) return false;
  if (active === false) return own;
  const { records } = await store.driver.executeQuery(
    `MATCH (n:WorldNode {worldId:$graph,id:$actor}) RETURN n.data AS data
     UNION ALL MATCH (n:WorldRevision {worldId:$graph,nodeId:$actor}) RETURN n.data AS data`,
    { graph, actor },
  );
  return records.some(
    (record) => JSON.parse(record.get("data")).text === "退会済み",
  );
}

/** 退会した人物の未成立の出品を1件だけ閉じる。戻すための状態は、応答として要求の記録に残る。 */
export async function closeOffer(
  scope: Scope,
  input: { worldId: string; offerId: string; sellerId: string },
) {
  const { worldId, sellerId } = input;
  const { db, requestId } = scope;
  const offer = await lockOffer(db, worldId, input.offerId);
  if (!offer) throw offerNotFound();
  const offerId = offer.id;
  if (offer.result)
    throw new OfferRefused(
      "OFFER_CLOSED",
      "この出品はすでに閉じています",
      "closed",
    );
  await refuseTraded(scope, worldId, offerId);
  if (offer.sender !== sellerId)
    throw new OfferRefused(
      "OFFER_SELLER_MISMATCH",
      "出品の売り手が指定した人物と違います",
      "open",
    );
  if (!(await withdrawn(scope, worldId, sellerId)))
    throw new OfferRefused(
      "OFFER_SELLER_NOT_WITHDRAWN",
      "売り手が退会済みだと確かめられません",
      "open",
    );
  await db.query(
    `UPDATE play_application SET result=jsonb_build_object('applicationId',id,'state','withdrawn','message','相手が退会しました','closedBy',$2::uuid) WHERE id=$1`,
    [offerId, requestId],
  );
  return {
    worldId,
    offerId,
    sellerId,
    before: "open",
    after: "closed",
    snapshot: offer.snapshot,
  };
}

/** closeOffer で閉じたままの出品だけを、閉じる前の状態に戻す。 */
export async function reopenOffer(
  scope: Scope,
  input: { worldId: string; closeRequestId: string },
) {
  const { worldId, closeRequestId } = input;
  const { db } = scope;
  const closed = (
    await db.query<{
      id: string;
      result: Awaited<ReturnType<typeof closeOffer>>;
    }>(
      "SELECT id::text,result FROM operation_request WHERE id=$1 AND operation='offers.close' AND result IS NOT NULL",
      [closeRequestId],
    )
  ).rows[0];
  const offer = closed && (await lockOffer(db, worldId, closed.result.offerId));
  if (!offer) throw offerNotFound();
  const { offerId, sellerId, snapshot } = closed.result;
  await refuseTraded(scope, worldId, offerId);
  if (offer.result?.closedBy !== closed.id || offer.snapshot !== snapshot)
    throw new OfferRefused(
      "OFFER_CHANGED",
      "出品は、指定した操作で閉じたままの状態ではありません",
      offer.result ? "closed" : "open",
    );
  await db.query("UPDATE play_application SET result=NULL WHERE id=$1", [
    offerId,
  ]);
  return { worldId, offerId, sellerId, before: "closed", after: "open" };
}
