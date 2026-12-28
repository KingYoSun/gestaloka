import type pg from "pg";
import type { z } from "zod";
import type {
  ExchangeOffer,
  ItemOutcome,
  SeriesPayment,
  TradeReceipt,
} from "@gestaloka/contracts";
import type { WorldStore } from "../world/store.js";
import { exchangeMessage } from "./exchange-notice.js";
import type { ReceiptTrade } from "./play-applications.js";

const unrecorded = "記録なし" as const;
type Line = {
  // 移った先の品。同じIDの束だけを合計する。
  itemId?: string;
  label: string;
  count?: number | undefined;
  from: string | null;
  to: string;
};
type Row = {
  command: string | null;
  actor_id: string;
  result: { state?: string; message?: string; items?: ItemOutcome[] } | null;
  share: {
    trade?: ReceiptTrade;
    seriesExchange?: { payment: SeriesPayment };
    items?: ItemOutcome[];
  } | null;
  settled: ItemOutcome[] | null;
  offer: z.infer<typeof ExchangeOffer> | null;
  message: string | null;
  received: {
    applicationId?: string;
    state?: string;
    items?: ItemOutcome[];
  } | null;
};

const moved = (items: ItemOutcome[] | null | undefined): Line[] =>
  (items ?? []).flatMap(({ itemId, label, count, holding }) =>
    holding
      ? [{ itemId, label, count, from: holding.fromId, to: holding.toId }]
      : [],
  );

// 渡した品（先頭）と代価を、成立時の記録から取り出す。どちらが代価か決まらない受け渡しは空にする。
function settledLines(row: Row, id: string): Line[] {
  const { command, actor_id, result, share, settled, offer, message } = row;
  if (offer)
    return result?.message === exchangeMessage(offer)
      ? [
          {
            label: offer.itemLabel,
            count: offer.count,
            from: offer.sellerId,
            to: actor_id,
          },
          {
            // 系列のない条件は、呼称の違う品でも払える（ADR-191）。
            label: offer.paymentSeriesId
              ? offer.paymentLabel
              : `「${offer.paymentLabel}」に合う品`,
            count: offer.paymentCount,
            from: actor_id,
            to: offer.sellerId,
          },
        ]
      : [];
  if (share?.trade) return moved(settled);
  if (share?.seriesExchange)
    return [...moved(share.items), share.seriesExchange.payment];
  if (command === "demand" && result?.state === "accepted")
    return moved(result.items);
  // 受領の結果の次に残る、受領者の行。この申請の成立を示すときだけ使う。
  if (row.received?.applicationId !== id || row.received.state !== "accepted")
    return [];
  const received = moved(row.received.items);
  if (command && command !== "update") return received;
  // 対面の系列品交換の代価は、成立の文にだけ残る。
  const [goods] = received;
  const paid =
    goods &&
    /^(.+)×(\d+)」が同時に移りました。$/su.exec(
      message?.split(
        `交換が成立しました。「${goods.label}×${goods.count}」と「`,
      )[1] ?? "",
    );
  return paid
    ? [
        goods,
        { label: paid[1]!, count: +paid[2]!, from: goods.to, to: goods.from! },
      ]
    : [];
}

// 同じ品に合わさった束だけを合計する。呼称が同じだけの別の品は、分けて示す。
function total(lines: Line[]) {
  const totals = new Map<
    string | undefined,
    { label: string; count: number | typeof unrecorded }
  >();
  for (const { itemId, label, count } of lines) {
    const sum = totals.get(itemId)?.count ?? 0;
    totals.set(itemId, {
      label,
      count: count && sum !== unrecorded ? sum + count : unrecorded,
    });
  }
  return [...totals.values()];
}

function unitPrice(
  [item, otherItem]: ReturnType<typeof total>,
  [paid, otherPaid]: ReturnType<typeof total>,
) {
  if (
    otherItem ||
    otherPaid ||
    typeof item?.count !== "number" ||
    typeof paid?.count !== "number"
  )
    return unrecorded;
  return paid.count % item.count
    ? `${item.count}個で${paid.label}×${paid.count}`
    : `${paid.label}×${paid.count / item.count}`;
}

// 売買1件を、それを成立させた当事者にだけ返す。物品ID・残高・原文は返さない。
export async function readTradeReceipt(
  pool: pg.Pool,
  store: WorldStore,
  scope: {
    world: string;
    graph: string;
    actor: string;
    user: string;
    id: string;
  },
): Promise<z.infer<typeof TradeReceipt> | undefined> {
  const { world, graph, actor, id } = scope;
  const row = (
    await pool.query<Row>(
      `SELECT r.command,r.actor_id,r.result,a.share,a.result->'items' AS settled,o.offer,c.message,c.received
       FROM bot_request r
       LEFT JOIN play_application a ON a.id=r.id AND a.result->>'state'='accepted'
       LEFT JOIN play_application o ON r.command='exchange' AND o.id=(r.result->>'offerId')::uuid
       LEFT JOIN LATERAL (
         SELECT c.payload->'receiptResult'->>'message' AS message,
           (SELECT n.payload#>'{entries,0,result}' FROM bot_chat n
            WHERE n.session_id=c.session_id AND n.id>c.id ORDER BY n.id LIMIT 1) AS received
         FROM bot_chat c JOIN bot_session s ON s.id=c.session_id AND s.world_id=r.world_id
         WHERE c.payload ? 'receiptResult' AND c.payload->'receiptResult'->>'applicationId'=r.id::text
           AND c.payload->'receiptResult'->>'outcome'='accepted'
         ORDER BY c.id DESC LIMIT 1
       ) c ON true
       WHERE r.id=$1 AND r.world_id=$2`,
      [id, world],
    )
  ).rows[0];
  if (!row) return;
  const lines = settledLines(row, id);
  const buyer = lines[0]?.to;
  const goods = lines.filter((line) => line.to === buyer);
  const payment = lines.filter((line) => line.to !== buyer);
  const seller = payment[0]?.to;
  if (
    !buyer ||
    !seller ||
    ![buyer, seller].includes(actor) ||
    goods.some(({ from }) => from !== null && from !== seller) ||
    payment.some(({ from, to }) => from !== buyer || to !== seller)
  )
    return;
  const receipt = await store.receipt(graph, id);
  if (!receipt || !(await settledBy(pool, scope, row, receipt.committedAt)))
    return;
  const other = actor === buyer ? seller : buyer;
  const name = (await store.context(graph).node(other, receipt.at))?.text;
  // 退会を受け付けてから名前が置き換わるまで、旧名が残る。担当用の登録を除いた本人の登録が
  // 有効だと確かめられた相手だけ、名前を出す。
  const registered = await pool.query<{ active: boolean | null }>(
    `SELECT bool_and(s.active AND u.banned IS FALSE) AS active
     FROM world_access a JOIN world_subject s ON s.id=a.subject_id LEFT JOIN app_user u ON u.id=s.user_id
     WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player'
       AND (s.id=s.user_id OR s.token_hash IS NOT NULL)`,
    [world, other],
  );
  const items = total(goods),
    paid = total(payment);
  return {
    at: receipt.committedAt,
    role: actor === buyer ? "buyer" : "seller",
    counterpart: (registered.rows[0]?.active && name) || unrecorded,
    items,
    payment: paid,
    unitPrice: unitPrice(items, paid),
  };
}

// この取引を成立させた要求が、本人のものか。要求の記録がない側は確かめられない。
async function settledBy(
  pool: pg.Pool,
  {
    world,
    actor,
    user,
    id,
  }: { world: string; actor: string; user: string; id: string },
  { actor_id, offer, result, command }: Row,
  committedAt: string,
) {
  // 申請と出品は成立より前の要求なので、その後に担当が替わっていないことも確かめる。
  // 担当の要求の時刻は、実際に替わった時刻を示さない。担当を設定した記録が今の担当の1件だけなら、
  // 申請できたことが、その時点から今まで同じ担当だった証拠になる。
  // 公開交換の売り手への通知は、成立時の操作者が出品した利用者だと確かめた取引にだけある（ADR-067）。
  // 通知があれば、その後に担当が替わっていても本人の取引だと分かる。
  const settling =
    !!offer || (command === "demand" && result?.state === "accepted");
  const own =
    actor === actor_id ? id : offer?.sellerId === actor ? offer.id : undefined;
  const { rows } = own
    ? await pool.query<{ mine: boolean | null }>(
        `SELECT r.user_id=$4 AND ($5 OR NOT EXISTS (
           SELECT 1 FROM bot_npc n WHERE n.world_id=$2 AND n.actor_id=$3
             AND (n.user_id=$4 AND (
               SELECT count(*)=1 AND bool_and(a.request_id=n.assignment_id) FROM operation_audit a
               WHERE a.operation='npcs.put' AND a.outcome='accepted' AND a.details->>'actorId'=n.actor_id::text
             )) IS NOT TRUE)
           OR EXISTS (SELECT 1 FROM exchange_notice e
             WHERE e.request_id=$6 AND e.offer_id=r.id AND e.world_id=r.world_id AND e.actor_id=r.actor_id)) AS mine
         FROM bot_request r WHERE r.id=$1 AND r.world_id=$2 AND r.actor_id=$3`,
        [own, world, actor, user, settling && own === id, id],
      )
    : // 承認は成立の直前に受け付ける。時刻は探す範囲を限るためで、申請IDと成立の結果で結び付ける。
      await pool.query<{ mine: boolean | null }>(
        `SELECT bool_and(user_id=$4) AS mine FROM bot_request
         WHERE world_id=$2 AND actor_id=$3 AND command='receive'
           AND received_at BETWEEN $5::timestamptz-interval '1 hour' AND $5
           AND ((result->>'applicationId'=$1 AND result->>'state'='accepted')
             OR (result->'application'->>'applicationId'=$1 AND result->'application'->>'state'='confirmed'))`,
        [id, world, actor, user, committedAt],
      );
  return rows[0]?.mine === true;
}
