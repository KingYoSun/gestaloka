import type { ExchangeOffer } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";
import { lockBoardPlayer } from "./place-board.js";

type Db = Pick<pg.Pool, "query">;

/**
 * 公開交換の成立を、成立時の売り手本人だけに知らせる通知（ADR-067）。人物あての通知は後任の担当も読むので、表を分ける。
 * 本文と本人は写さず、出品の記録から読む。出品の要求が消えれば一緒に消える。買い手の申請は参照しない。
 */
export const exchangeNoticeTable = `CREATE TABLE IF NOT EXISTS exchange_notice(
    id uuid PRIMARY KEY,world_id uuid NOT NULL,actor_id uuid NOT NULL,
    offer_id uuid NOT NULL REFERENCES bot_request(id) ON DELETE CASCADE,request_id uuid NOT NULL,
    created_at timestamptz NOT NULL,read boolean NOT NULL DEFAULT false);
  CREATE INDEX IF NOT EXISTS exchange_notice_actor ON exchange_notice(world_id,actor_id,read,created_at DESC,id);
  CREATE INDEX IF NOT EXISTS exchange_notice_offer ON exchange_notice(offer_id);`;

/** 本人が読める通知。条件の$1は世界、$2は人物。user は利用者の番号。 */
export const ownExchangeNotices = (user: string) =>
  `FROM exchange_notice e JOIN bot_request r ON r.id=e.offer_id
   WHERE e.world_id=$1 AND e.actor_id=$2 AND r.user_id=${user}`;

/** 本人の未読の通知を、人物あての通知と合わせて選ぶ。$1は世界、$2は人物、$3は利用者。 */
export const unreadNotices = `SELECT id,created_at FROM player_notice WHERE world_id=$1 AND actor_id=$2 AND NOT read
  UNION ALL SELECT e.id,e.created_at ${ownExchangeNotices("$3")} AND NOT e.read`;

// 公開交換の成立の文。買い手の応答に残り、成立時の条件を確かめるのにも使う。
export const exchangeMessage = (offer: z.infer<typeof ExchangeOffer>) =>
  `${offer.itemLabel}×${offer.count}と${offer.paymentLabel}×${offer.paymentCount}の交換が成立しました`;

/**
 * 出品した利用者が、今その人物を操作する本人か。取引が終わるまで担当の交代（npcs.put）を待たせるので、
 * 世界の確定より前に呼べば成立時の本人になる。確定した後（settled）は、担当の行がある人物では確かめられない。
 */
export async function offeredBySeller(
  db: Db,
  world: string,
  { id, sellerId }: z.infer<typeof ExchangeOffer>,
  settled: boolean,
) {
  await lockBoardPlayer(db, world, sellerId, "use");
  const user = settled
    ? undefined
    : (
        await db.query<{ user_id: string }>(
          "SELECT user_id FROM bot_npc WHERE world_id=$1 AND actor_id=$2 AND controller='bot' FOR SHARE",
          [world, sellerId],
        )
      ).rows[0]?.user_id;
  const { rowCount } = await db.query(
    `SELECT 1 FROM bot_request WHERE id=$1 AND world_id=$2 AND actor_id=$3 AND user_id IS NOT NULL
     AND (user_id=$4 OR NOT EXISTS (SELECT 1 FROM bot_npc WHERE world_id=$2 AND actor_id=$3))`,
    [id, world, sellerId, user],
  );
  return !!rowCount;
}

export async function noticeSeller(
  db: Db,
  world: string,
  { id, sellerId }: z.infer<typeof ExchangeOffer>,
  request: string,
  at: Date,
) {
  await db.query(
    `WITH inserted AS (
       INSERT INTO exchange_notice(id,world_id,actor_id,offer_id,request_id,created_at)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING actor_id
     ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
    [derivedId(`exchange-notice:${request}`), world, sellerId, id, request, at],
  );
}
