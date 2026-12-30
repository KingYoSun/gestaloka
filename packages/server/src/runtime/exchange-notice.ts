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

/**
 * 当事者の本人の裏付け。要求の行の利用者は、最初に送った人である。同じ人物を使える別の利用者が、同じ要求IDで続きを
 * 実行できるので、行の利用者だけでは本人とみなさない。取引が終わるまで担当の交代（npcs.put）を待たせる。
 * - current: 要求の利用者が、今その人物を操作できる。担当の行がなければ真。
 * - proven: 要求の利用者が実行もした。今実行している利用者と同じか、その人物を操作できた利用者がほかにいないと、
 *   既存の記録で分かる場合だけ真。人物への権限がすべて要求の利用者のもので、さらに次のどちらかを満たす。
 *   担当の行がなければ、どの権限も本人の参加（world_join）で付いた。担当の行は、割り当てを外しても退会でも消えないので、
 *   行がなければ担当が付いたことはない。担当の行があれば、今の割り当ての記録があり、ほかの割り当ての記録がない（単件照会と同じ条件）。
 *   割り当ての記録の時刻は要求の時刻で、実際に替わった時刻を示さないので使わない。
 */
async function standing(
  db: Db,
  world: string,
  { actorId, source, user }: TradeParty,
) {
  await lockBoardPlayer(db, world, actorId, "use");
  await db.query(
    "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2 FOR SHARE",
    [world, actorId],
  );
  const { rows } = await db.query<{
    assigned: boolean;
    current: boolean | null;
    proven: boolean | null;
  }>(
    `SELECT n.actor_id IS NOT NULL AS assigned,
       n.actor_id IS NULL OR (n.controller='bot' AND n.user_id=r.user_id) AS current,
       CASE WHEN $4::uuid IS NOT NULL THEN r.user_id=$4 ELSE (
         SELECT bool_and(COALESCE(s.user_id=r.user_id AND (n.actor_id IS NOT NULL OR j.id IS NOT NULL),false))
         FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         LEFT JOIN world_join j ON j.id=a.id AND j.subject_id=a.subject_id
           AND j.construction_id=a.construction_id AND j.actor_id=a.actor_id
         WHERE a.construction_id=$2 AND a.actor_id=$3 AND a.role='player'
       ) AND (n.actor_id IS NULL OR (
         EXISTS (SELECT 1 FROM operation_audit a WHERE a.request_id=n.assignment_id
           AND a.operation='npcs.put' AND a.outcome='accepted' AND a.details->>'actorId'=n.actor_id::text)
         AND NOT EXISTS (SELECT 1 FROM operation_audit a WHERE a.request_id<>n.assignment_id
           AND a.operation='npcs.put' AND a.outcome='accepted' AND a.details->>'actorId'=n.actor_id::text)
       )) END AS proven
     FROM bot_request r LEFT JOIN bot_npc n ON n.world_id=r.world_id AND n.actor_id=r.actor_id
     WHERE r.id=$1 AND r.world_id=$2 AND r.actor_id=$3 AND r.user_id IS NOT NULL`,
    [source, world, actorId, user ?? null],
  );
  return rows[0];
}

/** 成立を知らせてよい当事者。本人の裏付けがない側は含めない。 */
export async function ownParties(db: Db, world: string, parties: TradeParty[]) {
  const own: TradeParty[] = [];
  for (const party of parties) {
    const found = await standing(db, world, party);
    if (found?.current && found.proven) own.push(party);
  }
  return own;
}

/**
 * 公開交換の当事者。出品した人が実行もしたという裏付けがなければ、売り手には今までの条件で、今までの文の通知だけを残す。
 * 明細の通知を始める前に確定していた交換（earlier）も同じ。
 */
export async function exchangeParties(
  db: Db,
  world: string,
  seller: TradeParty,
  buyer: TradeParty,
  settled: Settled,
  earlier: boolean,
) {
  const found = await standing(db, world, seller);
  const plain = earlier || !found?.proven;
  const own =
    found?.current && !(plain && settled && found.assigned)
      ? [{ ...seller, plain }]
      : [];
  return earlier ? own : [...own, ...(await ownParties(db, world, [buyer]))];
}

type TradeReceiving = {
  trade?: { terms: { paymentLabel?: string } } | undefined;
  seriesExchange?: unknown;
};
/** 相手の承認で成立する、代価のある売買か。 */
export const isTrade = (r: TradeReceiving) =>
  !!(r.trade?.terms.paymentLabel ?? r.seriesExchange);

/**
 * 相手の承認で成立する、代価のある売買の当事者。確定した後は、どの承認で成立したかを示す記録がないので、承認した側は含めない。
 * 残っている承認の要求や、後から届いた回答からは推定しない。
 * 明細の通知の対象でない申請（代価がない、始める前に確定していた）では undefined を返し、今までの通知に任せる。
 */
export async function receiptParties(
  db: Db,
  world: string,
  r: TradeReceiving & { id: string; sender: string },
  approval: TradeParty | undefined,
  settled: Settled,
) {
  if (!isTrade(r) || (await settledBeforeNotices(db, settled))) return;
  return ownParties(db, world, [
    { actorId: r.sender, source: r.id, ...(settled && { restored: true }) },
    ...(approval && !settled ? [approval] : []),
  ]);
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
