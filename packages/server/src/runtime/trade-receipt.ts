import type pg from "pg";
import type { z } from "zod";
import {
  TradeReceipt,
  type ExchangeOffer,
  type ItemOutcome,
  type SeriesPayment,
} from "@gestaloka/contracts";
import type { WorldStore } from "../world/store.js";
import {
  exchangeMessage,
  type RestoredTrade,
  type TradeDetail,
} from "./exchange-notice.js";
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
  id: string;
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
  // 購入の結果に残る出品のIDが、IDの形をしていない。
  misdirected: boolean | null;
  // 出品の記録そのもののID。
  offer_id: string | null;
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

type Scope = { world: string; graph: string; actor: string; user: string };
type Found = {
  goods: Line[];
  payment: Line[];
  // 相手の人物。
  other: string;
  role: z.infer<typeof TradeReceipt>["role"];
};
// 成立させた当事者が読める明細。相手の名前は、名前を出す画面だけで求める。
type Settled = TradeDetail & { other: string; worldAt: number };
const Detail = TradeReceipt.pick({
  at: true,
  role: true,
  items: true,
  payment: true,
});
// 本人確認の時刻の範囲にも使う。書式が合っていても、PostgreSQLは西暦0年を読めない。
const CommittedAt = TradeReceipt.shape.at.refine((at) => Date.parse(at) > 0);

// 出品のIDは、本人確認の文にまとめて渡す。1件の不正で全体を失敗させないように、先に確かめる。
function checkOffer({ misdirected, offer, offer_id }: Row) {
  if (misdirected || (offer && offer.id.toLowerCase() !== offer_id))
    throw new Error("購入の記録と出品の記録が一致しません");
}

function party(row: Row, actor: string): Found | undefined {
  const lines = settledLines(row, row.id);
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
  return {
    goods,
    payment,
    other: actor === buyer ? seller : buyer,
    role: actor === buyer ? "buyer" : "seller",
  };
}

// 会話の売買は、売り手だけが申し出る。系列の交換は、申請に残る代価の渡し先で決まる。
// 後から決着したときに保存した受領の結果は、立場の裏付けに使わない。
const sold = ({ actor_id, command, share }: Row, actor: string) =>
  actor_id === actor &&
  (command === "offer-exchange" || share?.seriesExchange?.payment.to === actor);

/**
 * 売買の明細を、それを成立させた当事者にだけ返す。単件照会と通知の一覧が同じ条件を使う。
 * restored は、後から決着した売買の申請ID。同じ条件で成立と本人を確かめ、明細の代わりに立場だけを返す。
 * 問い合わせの回数は、売買の件数によらない。読めない売買は結果に含めない。
 * 1件の記録が壊れていれば、failed に渡してその売買だけを除く。まとめて渡す値は、文の中で変換に失敗しないものだけにする。
 * 問い合わせの失敗は、全体の失敗として投げる。
 */
export async function readSettledTrades(
  pool: Pick<pg.Pool, "query">,
  store: Pick<WorldStore, "receipts">,
  scope: Scope,
  ids: string[],
  failed: (id: string, error: unknown) => void,
  restored: string[] = [],
): Promise<Map<string, Settled | RestoredTrade>> {
  const trades = new Map<string, Settled | RestoredTrade>();
  const sought = [...ids, ...restored];
  if (!sought.length) return trades;
  const { rows } = await pool.query<Row>(
    `SELECT q.id,r.command,r.actor_id,r.result,a.share,a.result->'items' AS settled,o.offer,o.id AS offer_id,
       r.command='exchange' AND NOT pg_input_is_valid(r.result->>'offerId','uuid') AS misdirected,c.message,c.received
     FROM unnest($1::text[]) q(id) JOIN bot_request r ON r.id=q.id::uuid
     LEFT JOIN play_application a ON a.id=r.id AND a.result->>'state'='accepted'
     LEFT JOIN play_application o ON o.id=CASE
       WHEN r.command='exchange' AND pg_input_is_valid(r.result->>'offerId','uuid') THEN (r.result->>'offerId')::uuid END
     LEFT JOIN LATERAL (
       SELECT c.payload->'receiptResult'->>'message' AS message,
         (SELECT n.payload#>'{entries,0,result}' FROM bot_chat n
          WHERE n.session_id=c.session_id AND n.id>c.id ORDER BY n.id LIMIT 1) AS received
       FROM bot_chat c JOIN bot_session s ON s.id=c.session_id AND s.world_id=r.world_id
       WHERE c.payload ? 'receiptResult' AND c.payload->'receiptResult'->>'applicationId'=r.id::text
         AND c.payload->'receiptResult'->>'outcome'='accepted'
       ORDER BY c.id DESC LIMIT 1
     ) c ON true
     WHERE r.world_id=$2`,
    [sought, scope.world],
  );
  const parties: { row: Row; found: Found | RestoredTrade }[] = [];
  for (const row of rows)
    try {
      checkOffer(row);
      const found = restored.includes(row.id)
        ? sold(row, scope.actor)
          ? "sold"
          : "settled"
        : party(row, scope.actor);
      if (found) parties.push({ row, found });
    } catch (error) {
      failed(row.id, error);
    }
  if (!parties.length) return trades;
  const receipts = new Map(
    (
      await store.receipts(
        scope.graph,
        parties.map(({ row }) => row.id),
        undefined,
        failed,
      )
    ).map((receipt) => [receipt.commitId, receipt]),
  );
  const settled: { row: Row; at: string; trade: Settled | RestoredTrade }[] =
    [];
  for (const { row, found } of parties) {
    const receipt = receipts.get(row.id);
    if (!receipt) continue;
    try {
      const at = CommittedAt.parse(receipt.committedAt);
      settled.push({
        row,
        at,
        trade:
          typeof found === "string"
            ? found
            : {
                ...Detail.parse({
                  at,
                  role: found.role,
                  items: total(found.goods),
                  payment: total(found.payment),
                }),
                other: found.other,
                worldAt: receipt.at,
              },
      });
    } catch (error) {
      failed(row.id, error);
    }
  }
  const mine = await settledBy(pool, scope, settled);
  for (const { row, trade } of settled)
    if (mine.has(row.id)) trades.set(row.id, trade);
  return trades;
}

// 売買1件の照会。物品ID・残高・原文は返さない。
export async function readTradeReceipt(
  pool: pg.Pool,
  store: WorldStore,
  { id, ...scope }: Scope & { id: string },
): Promise<z.infer<typeof TradeReceipt> | undefined> {
  const trade = (
    await readSettledTrades(pool, store, scope, [id], (_, error) => {
      throw error;
    })
  ).get(id);
  if (!trade || typeof trade === "string") return;
  const { other, worldAt, ...found } = trade;
  const name = (await store.context(scope.graph).node(other, worldAt))?.text;
  // 退会を受け付けてから名前が置き換わるまで、旧名が残る。担当用の登録を除いた本人の登録が
  // 有効だと確かめられた相手だけ、名前を出す。
  const registered = await pool.query<{ active: boolean | null }>(
    `SELECT bool_and(s.active AND u.banned IS FALSE) AS active
     FROM world_access a JOIN world_subject s ON s.id=a.subject_id LEFT JOIN app_user u ON u.id=s.user_id
     WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player'
       AND (s.id=s.user_id OR s.token_hash IS NOT NULL)`,
    [scope.world, other],
  );
  return {
    ...found,
    counterpart: (registered.rows[0]?.active && name) || unrecorded,
    unitPrice: unitPrice(found.items, found.payment),
  };
}

// 取引を成立させた要求が、本人のものだと確かめられた申請のID。要求の記録がない側は確かめられない。
async function settledBy(
  pool: Pick<pg.Pool, "query">,
  { world, actor, user }: Scope,
  trades: { row: Row; at: string }[],
) {
  // 申請と出品は成立より前の要求なので、その後に担当が替わっていないことも確かめる。
  // 担当の要求の時刻は、実際に替わった時刻を示さない。担当を設定した記録が今の担当の1件だけなら、
  // 申請できたことが、その時点から今まで同じ担当だった証拠になる。
  // 公開交換の売り手への通知は、成立時の操作者が出品した利用者だと確かめた取引にだけある（ADR-067）。
  // 通知があれば、その後に担当が替わっていても本人の取引だと分かる。
  const requested: { id: string; own: string; settling: boolean }[] = [];
  const approved: { id: string; at: string }[] = [];
  for (const { row, at } of trades) {
    const { id, actor_id, offer, command, result } = row;
    const own =
      actor === actor_id
        ? id
        : offer?.sellerId === actor
          ? offer.id
          : undefined;
    if (own)
      requested.push({
        id,
        own,
        settling:
          own === id &&
          (!!offer || (command === "demand" && result?.state === "accepted")),
      });
    else approved.push({ id, at });
  }
  const mine = new Set<string>();
  const add = ({ rows }: { rows: { id: string; mine: boolean | null }[] }) => {
    for (const row of rows) if (row.mine === true) mine.add(row.id);
  };
  if (requested.length)
    add(
      await pool.query<{ id: string; mine: boolean | null }>(
        `SELECT q.id,r.user_id=$3 AND (q.settling OR NOT EXISTS (
           SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=$2
             AND (n.user_id=$3 AND (
               SELECT count(*)=1 AND bool_and(a.request_id=n.assignment_id) FROM operation_audit a
               WHERE a.operation='npcs.put' AND a.outcome='accepted' AND a.details->>'actorId'=n.actor_id::text
             )) IS NOT TRUE)
           OR EXISTS (SELECT 1 FROM exchange_notice e
             WHERE e.request_id=q.id::uuid AND e.offer_id=r.id AND e.world_id=r.world_id AND e.actor_id=r.actor_id)) AS mine
         FROM unnest($4::text[],$5::uuid[],$6::boolean[]) q(id,own,settling)
         JOIN bot_request r ON r.id=q.own AND r.world_id=$1 AND r.actor_id=$2`,
        [
          world,
          actor,
          user,
          requested.map(({ id }) => id),
          requested.map(({ own }) => own),
          requested.map(({ settling }) => settling),
        ],
      ),
    );
  // 承認は成立の直前に受け付ける。時刻は探す範囲を限るためで、申請IDと成立の結果で結び付ける。
  if (approved.length)
    add(
      await pool.query<{ id: string; mine: boolean | null }>(
        `SELECT q.id,r.mine FROM unnest($4::text[],$5::timestamptz[]) q(id,at)
         CROSS JOIN LATERAL (
           SELECT bool_and(user_id=$3) AS mine FROM bot_request
           WHERE world_id=$1 AND actor_id=$2 AND command='receive'
             AND received_at BETWEEN q.at-interval '1 hour' AND q.at
             AND ((result->>'applicationId'=q.id AND result->>'state'='accepted')
               OR (result->'application'->>'applicationId'=q.id AND result->'application'->>'state'='confirmed'))
         ) r`,
        [
          world,
          actor,
          user,
          approved.map(({ id }) => id),
          approved.map(({ at }) => at),
        ],
      ),
    );
  return mine;
}
