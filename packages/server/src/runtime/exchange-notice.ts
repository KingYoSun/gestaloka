import type { ExchangeOffer, TradeReceipt } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";
import { lockBoardPlayer } from "./place-board.js";
import { japanTime } from "./state-lifetime.js";

type Db = Pick<pg.Pool, "query">;

/**
 * 売買の成立を、成立時の当事者本人だけに知らせる通知（ADR-067）。人物あての通知は後任の担当も読むので、表を分ける。
 * 本文と本人は写さず、本人が売買に加わった要求（source_id）と、読む時点の単件照会から求める。その要求が消えれば一緒に消える。
 * offer_id は公開交換の売り手の行だけに入れる。単件照会が本人の根拠にするのも、旧版のサーバーが読むのも、この行だけになる。
 * source_id のない行は、明細を付ける前の通知として、今までの文のまま出す。
 */
export const exchangeNoticeTable = `CREATE TABLE IF NOT EXISTS exchange_notice(
    id uuid PRIMARY KEY,world_id uuid NOT NULL,actor_id uuid NOT NULL,
    offer_id uuid NOT NULL REFERENCES bot_request(id) ON DELETE CASCADE,request_id uuid NOT NULL,
    created_at timestamptz NOT NULL,read boolean NOT NULL DEFAULT false);
  CREATE INDEX IF NOT EXISTS exchange_notice_actor ON exchange_notice(world_id,actor_id,read,created_at DESC,id);
  CREATE INDEX IF NOT EXISTS exchange_notice_offer ON exchange_notice(offer_id);
  ALTER TABLE exchange_notice ADD COLUMN IF NOT EXISTS source_id uuid REFERENCES bot_request(id) ON DELETE CASCADE,
    ALTER COLUMN offer_id DROP NOT NULL;
  CREATE INDEX IF NOT EXISTS exchange_notice_source ON exchange_notice(source_id);
  -- 明細の通知を始めた時刻。
  CREATE TABLE IF NOT EXISTS trade_notice_start(singleton boolean PRIMARY KEY CHECK(singleton),at timestamptz NOT NULL);`;

/** 世界の確定時刻と同じ、アプリの時計で残す。起動し直しても最初の時刻のままにする。 */
export const startTradeNotices = (db: Db) =>
  db.query(
    "INSERT INTO trade_notice_start VALUES(true,$1) ON CONFLICT DO NOTHING",
    [new Date()],
  );

// 世界の確定の控え。
type Settled = { committedAt: string } | undefined;

/** 明細の通知を始める前に、世界で確定していた売買か。後から決着させても、今までの通知だけを届ける。 */
export async function settledBeforeNotices(db: Db, settled: Settled) {
  if (!settled) return false;
  const { rowCount } = await db.query(
    "SELECT 1 FROM trade_notice_start WHERE at>$1",
    [settled.committedAt],
  );
  return !!rowCount;
}

/** 本人が読める通知。条件の$1は世界、$2は人物。user は利用者の番号。 */
export const ownExchangeNotices = (user: string) =>
  `FROM exchange_notice e JOIN bot_request r ON r.id=COALESCE(e.source_id,e.offer_id)
   WHERE e.world_id=$1 AND e.actor_id=$2 AND r.user_id=${user}`;

/** 本人の未読の通知を、人物あての通知と合わせて選ぶ。$1は世界、$2は人物、$3は利用者。 */
export const unreadNotices = `SELECT id,created_at FROM player_notice WHERE world_id=$1 AND actor_id=$2 AND NOT read
  UNION ALL SELECT e.id,e.created_at ${ownExchangeNotices("$3")} AND NOT e.read`;

// 公開交換の成立の文。買い手の応答に残り、成立時の条件を確かめるのにも使う。
export const exchangeMessage = (offer: z.infer<typeof ExchangeOffer>) =>
  `${offer.itemLabel}×${offer.count}と${offer.paymentLabel}×${offer.paymentCount}の交換が成立しました`;

// 明細は、読む時点の単件照会で得たものだけを載せる。照会できなければ、成立したことと申請IDだけを知らせる。
export function tradeMessage(
  request: string,
  trade: z.infer<typeof TradeReceipt> | undefined,
) {
  const lines = (part: z.infer<typeof TradeReceipt>["items"]) =>
    part
      .map(({ label, count }) =>
        typeof count === "number"
          ? `${label}×${count}`
          : `${label}（個数は${count}）`,
      )
      .join("、");
  return trade
    ? `${trade.role === "buyer" ? "買った" : "売った"}品の売買が成立しました。品目と数量：${lines(trade.items)}。金額：${lines(trade.payment)}。成立時刻：${japanTime(trade.at)}（申請ID: ${request}）`
    : `売買が成立しました。明細は、今は照会できません（申請ID: ${request}）`;
}

// 売買の当事者と、本人がその売買に加わった要求（申請・出品・承認）。
export type TradeParty = { actorId: string; source: string };

/**
 * 要求を送った利用者が、今その人物を操作する本人か。取引が終わるまで担当の交代（npcs.put）を待たせるので、
 * 世界の確定より前に呼べば成立時の本人になる。確定した後（known が偽）は、担当の行がある人物では確かめられない。
 */
async function ownParty(
  db: Db,
  world: string,
  { actorId, source }: TradeParty,
  known: boolean,
) {
  await lockBoardPlayer(db, world, actorId, "use");
  const user = known
    ? (
        await db.query<{ user_id: string }>(
          "SELECT user_id FROM bot_npc WHERE world_id=$1 AND actor_id=$2 AND controller='bot' FOR SHARE",
          [world, actorId],
        )
      ).rows[0]?.user_id
    : undefined;
  const { rowCount } = await db.query(
    `SELECT 1 FROM bot_request WHERE id=$1 AND world_id=$2 AND actor_id=$3 AND user_id IS NOT NULL
     AND (user_id=$4 OR NOT EXISTS (SELECT 1 FROM bot_npc WHERE world_id=$2 AND actor_id=$3))`,
    [source, world, actorId, user],
  );
  return !!rowCount;
}

/**
 * 成立を知らせてよい当事者。request は売買の申請IDで、世界の確定のIDと同じ。公開交換と要求（demand）は、その要求を送った人の
 * 操作で成立するので、確定した後の再送（settled）でも、送った本人が当事者だと分かる。
 */
export async function ownParties(
  db: Db,
  world: string,
  request: string,
  parties: TradeParty[],
  settled?: Settled,
) {
  const own: TradeParty[] = [];
  for (const party of parties)
    if (await ownParty(db, world, party, !settled || party.source === request))
      own.push(party);
  return own;
}

/**
 * 相手の承認で成立する、代価のある売買の当事者。承認の要求が分からなければ、承認した側は含めない。
 * 明細の通知の対象でない申請（代価がない、始める前に確定していた）では undefined を返し、今までの通知に任せる。
 */
export async function receiptParties(
  db: Db,
  world: string,
  r: {
    id: string;
    sender: string;
    trade?: { terms: { paymentLabel?: string } } | undefined;
    seriesExchange?: unknown;
  },
  reply: { actor: string; request?: string | undefined } | undefined,
  settled: Settled,
) {
  if (
    !(r.trade?.terms.paymentLabel ?? r.seriesExchange) ||
    (await settledBeforeNotices(db, settled))
  )
    return;
  // 申請は承認より前の要求なので、確定した後は、公開交換と違って成立時の本人を示さない。
  const own: TradeParty[] = [];
  for (const party of [
    { actorId: r.sender, source: r.id },
    ...(reply?.request
      ? [{ actorId: reply.actor, source: reply.request }]
      : []),
  ])
    if (await ownParty(db, world, party, !settled)) own.push(party);
  return own;
}

/** offer は公開交換の出品で、その売り手の行にだけ残す。detailed が偽なら、明細を付ける前の通知と同じ行にする。 */
export async function noticeTrade(
  db: Db,
  world: string,
  request: string,
  parties: TradeParty[],
  at: Date,
  offer?: string,
  detailed = true,
) {
  for (const { actorId, source } of parties)
    await db.query(
      `WITH inserted AS (
         INSERT INTO exchange_notice(id,world_id,actor_id,offer_id,source_id,request_id,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING actor_id
       ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
      [
        derivedId(`exchange-notice:${request}:${actorId}`),
        world,
        actorId,
        source === offer ? offer : null,
        detailed ? source : null,
        request,
        at,
      ],
    );
}
