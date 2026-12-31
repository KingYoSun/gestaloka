import type { ExchangeOffer, TradeReceipt } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { derivedId } from "../world/model.js";
import { japanTime } from "./state-lifetime.js";
import {
  oldTradeAssignment,
  oldTradeNoticeVisible,
} from "./old-trade-notice.js";
import {
  firstTradeAssignment,
  isTrade,
  lockTradeParty,
  tradePartyStanding,
  tradeStanding,
  tradeStepExists,
  verifiedConversationApplicant,
} from "./trade-party.js";

type Db = Pick<pg.Pool, "query">;

/**
 * 売買の成立を、成立時の当事者本人だけに知らせる通知（ADR-067）。人物あての通知は後任の担当も読むので、表を分ける。
 * 本文と本人は写さず、本人が売買に加わった要求（source_id）と、読む時点の単件照会から求める。その要求が消えれば一緒に消える。
 * offer_id は公開交換の売り手の行だけに入れる。旧版のサーバーが読むのは、この行だけになる。
 * source_id のない行は、出品の記録から本人を確認できた場合だけ、今までの文のまま出す。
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
   WHERE e.world_id=$1 AND e.actor_id=$2 AND r.world_id=e.world_id
     AND r.actor_id=e.actor_id AND r.user_id=${user}
     AND NOT ${tradeStepExists("r.id", "r.world_id", "r.actor_id")}
     AND (e.source_id IS NOT NULL OR EXISTS (SELECT 1 FROM (${tradeStanding("e.offer_id", "e.world_id", "e.actor_id")}) party
       WHERE party.proven))`;

export const notifiedTradePartyQuery = (
  notice: string,
  world: string,
  actor: string,
  id: string,
  user: string,
  source: string,
) =>
  `SELECT 1 FROM exchange_notice e JOIN bot_request r ON r.id=e.source_id
     WHERE e.id=${notice} AND e.world_id=${world} AND e.actor_id=${actor} AND e.request_id=${id}
       AND r.world_id=e.world_id AND r.actor_id=e.actor_id AND r.user_id=${user}
       AND NOT ${tradeStepExists("r.id", "r.world_id", "r.actor_id")}
       AND ((${source}::uuid IS NULL AND r.command='receive') OR r.id=${source})`;

// 新しい本人宛て通知には、成立時に照合した要求への参照がある。
export async function notifiedTradeParty(
  db: Db,
  {
    world,
    actor,
    user,
    id,
  }: { world: string; actor: string; user: string; id: string },
  source?: string,
) {
  const { rowCount } = await db.query(
    notifiedTradePartyQuery("$1", "$2", "$3", "$4", "$5", "$6"),
    [tradeNoticeId(id, actor), world, actor, id, user, source ?? null],
  );
  return !!rowCount;
}

/** 本人の未読の通知を、人物あての通知と合わせて選ぶ。引数は世界、人物、利用者、担当の登録ID。 */
export const unreadNotices = `${oldTradeAssignment("$3", "$4")}
  SELECT id,created_at FROM player_notice p
  WHERE world_id=$1 AND actor_id=$2 AND NOT read AND ${oldTradeNoticeVisible("$3")}
  UNION ALL SELECT e.id,e.created_at ${ownExchangeNotices("$3")} AND NOT e.read`;

// 公開交換の成立の文。買い手の応答に残り、成立時の条件を確かめるのにも使う。
export const exchangeMessage = (offer: z.infer<typeof ExchangeOffer>) =>
  `${offer.itemLabel}×${offer.count}と${offer.paymentLabel}×${offer.paymentCount}の交換が成立しました`;

/**
 * 通知の行のID。同じ売買の同じ人物は1件になる。
 * restored は、確定の後に止まった売買を後から決着させた通知。保存した品は申請時の計画のもので、確定した束と違うことがある。
 * 項目を増やさずに一覧で見分けられるよう、IDを分ける。決着と通知は同じ取引で保存するので、両方の行はできない。
 */
export const tradeNoticeId = (
  request: string,
  actor: string,
  restored = false,
) =>
  derivedId(
    `exchange-notice:${request}:${actor}${restored ? ":restored" : ""}`,
  );

const instantPurchaseRoute = "instant-exchange";
export const instantPurchaseNoticeId = (request: string, actor: string) =>
  derivedId(`application:${request}:${instantPurchaseRoute}:${actor}`);

// 出現個体からの購入は、今実行した本人の要求にだけ通知を結び付ける。
export async function noticeInstantPurchase(
  db: Db,
  world: string,
  actor: string,
  request: string,
  user: string,
  at: Date,
) {
  await db.query(
    `WITH inserted AS (
       INSERT INTO exchange_notice(id,world_id,actor_id,source_id,request_id,created_at)
       SELECT $5,r.world_id,r.actor_id,r.id,r.id,$6 FROM bot_request r
       WHERE r.id=$1 AND r.world_id=$2 AND r.actor_id=$3 AND r.user_id=$4
         AND r.command='exchange' AND r.result IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM bot_npc n WHERE n.world_id=r.world_id AND n.actor_id=r.actor_id
             AND (n.controller='bot' AND n.user_id=r.user_id) IS NOT TRUE
         )
         AND EXISTS (
           SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
           WHERE a.construction_id=r.world_id AND a.actor_id=r.actor_id AND a.role='player'
             AND s.active AND s.user_id=r.user_id
         )
       ON CONFLICT DO NOTHING RETURNING actor_id
     ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
    [request, world, actor, user, instantPurchaseNoticeId(request, actor), at],
  );
}

export type TradeDetail = Pick<
  z.infer<typeof TradeReceipt>,
  "at" | "role" | "items" | "payment"
>;
/** 後から決着した売買のうち、読む時点の記録で成立と本人を確かめられたもの。sold は、本人が売り手だと分かる場合。 */
export type RestoredTrade = "sold" | "settled";

/**
 * 明細は、読む時点の単件照会で得たものだけを載せる。後から決着した売買は、確定した品だと裏付けられないので明細を載せない。
 * 売り手の会話の記録には受領判断中の行が残るので、申し出直さないように案内する。
 * trade がなければ、照会に失敗したか、成立か本人を確かめられなかった。どれかを区別せず、成立も申請IDも書かない。
 */
export function tradeMessage(
  request: string,
  trade: TradeDetail | RestoredTrade | undefined,
) {
  if (!trade) return "売買についての知らせですが、今は内容を確かめられません";
  if (trade === "sold")
    return `この売買は成立済みです。記録に『受領判断中です』と残っていても、申し出直さず、所持品を確かめてください（申請ID: ${request}）`;
  if (trade === "settled")
    return `売買が成立しました。明細は、この通知では確かめられません（申請ID: ${request}）`;
  const lines = (part: z.infer<typeof TradeReceipt>["items"]) =>
    part
      .map(({ label, count }) =>
        typeof count === "number"
          ? `${label}×${count}`
          : `${label}（個数は${count}）`,
      )
      .join("、");
  return `${trade.role === "buyer" ? "買った" : "売った"}品の売買が成立しました。品目と数量：${lines(trade.items)}。金額：${lines(trade.payment)}。成立時刻：${japanTime(trade.at)}（申請ID: ${request}）`;
}

/**
 * 売買の当事者と、その人が売買に加わった要求（申請・出品・承認）。user は、今その要求を実行している利用者。
 * plain は、明細を付ける前の通知と同じ行にする。restored は、明細を載せない（tradeNoticeId）。
 */
export type TradeParty = {
  actorId: string;
  source: string;
  user?: string | undefined;
  plain?: boolean;
  restored?: boolean;
};

// 今実行中の利用者を照合できるときは、その本人確認を使う。それ以外は単件照会と同じ根拠を使う。
async function standing(
  db: Db,
  world: string,
  { actorId, source, user }: TradeParty,
  newSettlement: boolean,
  conversationApplicant = false,
) {
  await lockTradeParty(db, world, actorId);
  const party = await tradePartyStanding(db, world, actorId, source);
  if (!party) return;
  const proven =
    user !== undefined
      ? user === party.userId
      : party.proven ||
        (conversationApplicant &&
          party.current &&
          (await verifiedConversationApplicant(
            db,
            world,
            actorId,
            source,
            party.userId,
          ))) ||
        (newSettlement &&
          party.current &&
          party.assigned &&
          (await firstTradeAssignment(db, world, actorId, party.userId)));
  return { ...party, proven };
}

/** 成立を知らせてよい当事者。本人の裏付けがない側は含めない。 */
export async function ownParties(
  db: Db,
  world: string,
  parties: TradeParty[],
  newSettlement = false,
  applicant?: TradeParty,
) {
  const own: TradeParty[] = [];
  for (const party of parties) {
    const found = await standing(
      db,
      world,
      party,
      newSettlement,
      party === applicant,
    );
    if (found?.current && found.proven) own.push(party);
  }
  return own;
}

/**
 * 公開交換の当事者。明細通知の導入前に確定していた交換（earlier）は、担当の登録がなく本人が確認できる売り手に従来の文を知らせる。
 * stock は在庫の出品。新しく成立させる時だけ、出品に残した実行者の印と今の担当で売り手を確かめる。品書きの元になった会話の印は使わない。
 */
export async function exchangeParties(
  db: Db,
  world: string,
  seller: TradeParty,
  buyer: TradeParty,
  settled: Settled,
  earlier: boolean,
  stock = false,
) {
  const live = !earlier && !settled;
  const found = await standing(db, world, seller, live, live && stock);
  if (earlier)
    return found?.proven && !found.assigned ? [{ ...seller, plain: true }] : [];

  const parties: TradeParty[] = [];
  if (found?.current) {
    if (found.proven) parties.push(seller);
    else if (!settled && found.assigned) {
      // 同じ出品で成立時に確認済みの売り手。source_id のない旧通知は根拠にならない。
      const { rowCount } = await db.query(
        `SELECT 1 FROM exchange_notice
         WHERE source_id=$1 AND offer_id=$1 AND world_id=$2 AND actor_id=$3 AND request_id<>$4
         LIMIT 1`,
        [seller.source, world, seller.actorId, buyer.source],
      );
      if (rowCount) parties.push(seller);
    }
  }
  parties.push(...(await ownParties(db, world, [buyer], !settled)));
  return parties;
}

/**
 * 相手の承認で成立する、代価のある売買の当事者。確定した後は、どの承認で成立したかを示す記録がないので、承認した側は含めない。
 * 残っている承認の要求や、後から届いた回答からは推定しない。
 * 明細の通知の対象でない申請（代価がない、始める前に確定していた）では undefined を返し、今までの通知に任せる。
 */
export async function receiptParties(
  db: Db,
  world: string,
  r: Parameters<typeof isTrade>[0] & { id: string; sender: string },
  approval: TradeParty | undefined,
  settled: Settled,
) {
  if (!isTrade(r) || (await settledBeforeNotices(db, settled))) return;
  const applicant: TradeParty = {
    actorId: r.sender,
    source: r.id,
    ...(settled && { restored: true }),
  };
  return ownParties(
    db,
    world,
    [applicant, ...(approval && !settled ? [approval] : [])],
    !settled,
    applicant,
  );
}

/** offer は公開交換の出品で、その売り手の行にだけ残す。 */
export async function noticeTrade(
  db: Db,
  world: string,
  request: string,
  parties: TradeParty[],
  at: Date,
  offer?: string,
) {
  for (const { actorId, source, plain, restored } of parties)
    await db.query(
      `WITH inserted AS (
         INSERT INTO exchange_notice(id,world_id,actor_id,offer_id,source_id,request_id,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING actor_id
       ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
      [
        tradeNoticeId(request, actorId, restored),
        world,
        actorId,
        source === offer ? offer : null,
        plain ? null : source,
        request,
        at,
      ],
    );
}
