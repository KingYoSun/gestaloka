import type pg from "pg";
import type { z } from "zod";
import {
  type ExchangeOffer,
  type ItemOutcome,
  type SeriesPayment,
  TradeReceipt,
} from "@gestaloka/contracts";
import { derivedId } from "../world/model.js";
import type { Receipt, WorldStore } from "../world/store.js";
import {
  exchangeMessage,
  notifiedTradeParty,
  notifiedTradePartyQuery,
  type RestoredTrade,
  type TradeDetail,
  tradeNoticeId,
} from "./exchange-notice.js";
import type { ReceiptTrade } from "./play-applications.js";
import {
  readInstantPurchaseSeller,
  tradeAlreadySettled,
  tradeApprovals,
  tradeApprovalRequests,
  tradeAssignmentSubject,
  tradePartyStanding,
  tradeStanding,
  tradeStandingFor,
  tradeStepExists,
  verifiedConversationApplicant,
  verifiedConversationApplicantQuery,
} from "./trade-party.js";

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
  misdirected: boolean | null;
  offer_id: string | null;
  command: string | null;
  actor_id: string;
  hasInstantPurchaseSeller?: boolean;
  result: {
    state?: string;
    message?: string;
    items?: ItemOutcome[];
    code?: string;
    offerId?: string;
    commitId?: string;
  } | null;
  share: {
    trade?: ReceiptTrade;
    seriesExchange?: SeriesTrade;
    items?: ItemOutcome[];
  } | null;
  settled: ItemOutcome[] | null;
  offer: z.infer<typeof ExchangeOffer> | null;
  message: string | null;
  receivedActor: string | null;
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

type TradePlan = {
  sender: string;
  recipients: readonly string[];
  trade?: ReceiptTrade | undefined;
  seriesExchange?: unknown;
};
type SeriesTrade = {
  given: { item: string; from: string | null; to: string; count?: number };
  payment: SeriesPayment;
};

// 復旧では申請時の品を使わない。新しい所持、分割元、終わった所持を確定の控えと照合する。
export async function recoveredTradeItems(
  store: Pick<WorldStore, "context" | "edges" | "itemsBefore">,
  graph: string,
  receipt: Receipt,
  { sender, recipients, trade, seriesExchange }: TradePlan,
): Promise<ItemOutcome[]> {
  if (recipients.length !== 1) return [];
  const [recipient] = recipients;
  const series = seriesExchange as SeriesTrade | undefined;
  const parties = new Set([sender, recipient!]);
  const { changes, versions } = receipt;
  const holdings = changes.edges.filter(
    ({ kind, role, source }) => kind === "has" && !role && parties.has(source),
  );
  const revised = changes.revisions.filter((node) => node.kind === "existence");
  if (!holdings.length && !revised.length) return [];

  const created = new Map(changes.nodes.map((node) => [node.id, node]));
  const ended = changes.endEdges.length
    ? await store.edges(graph, changes.endEdges)
    : new Map<string, Receipt["changes"]["edges"][number]>();
  const endedHolds = [...ended.values()].filter(
    ({ kind, role }) => kind === "has" && !role,
  );
  const ids = [
    ...new Set([
      ...holdings
        .map(
          ({ target, splitDescription }) => splitDescription?.source ?? target,
        )
        .filter((id) => !created.has(id)),
      ...revised.map(({ id }) => id),
      ...endedHolds
        .filter(
          ({ source, target }) =>
            parties.has(source) ||
            (target === series?.given?.item && source === series.given.from),
        )
        .map(({ target }) => target),
    ]),
  ];
  const entries = ids.flatMap((id) => {
    const version = versions?.[`node:${id}`]?.before;
    const source = versions?.[`source:${id}`]?.after;
    return source === undefined
      ? []
      : [{ id, version: version ?? null, source }];
  });
  const live = await store.context(graph).holdings(ids);
  // 現在の所持を使う場合は、確定から品の版が進んでいないことも確かめる。
  const stable = await store.itemsBefore(
    graph,
    entries.map(({ id, source }) => ({
      id,
      source,
      version: null,
    })),
  );
  const before = await store.itemsBefore(
    graph,
    entries
      .filter(({ version }) => version !== null)
      .map(({ id, version }) => ({ id, version, source: null })),
  );
  const items: ItemOutcome[] = [];
  const origins = new Map<string, string>();
  for (const { id, target, source: toId, splitDescription } of holdings) {
    const privateSource =
      series?.payment?.to === toId && created.has(target)
        ? ids.find(
            (source) =>
              target === derivedId(`${receipt.commitId}:1:${source}:part`) &&
              id === derivedId(`${receipt.commitId}:1:${source}:hold`),
          )
        : undefined;
    const source = splitDescription?.source ?? privateSource ?? target;
    const endedForItem = endedHolds.filter(({ target }) => target === source);
    const current = stable.has(source) ? live.get(source) : undefined;
    const giver =
      endedForItem.length === 1
        ? endedForItem[0]?.source
        : (splitDescription || privateSource) && endedForItem.length === 0
          ? current?.source
          : undefined;
    const made =
      target === derivedId(`${receipt.commitId}:0:node`) &&
      id === derivedId(`${receipt.commitId}:0:hold`) &&
      created.has(target);
    const given = series?.given;
    const authorizedStorage =
      given?.item === source && given.from === giver && given.to === toId;
    if (
      !made &&
      (!giver || giver === toId || (!parties.has(giver) && !authorizedStorage))
    )
      continue;
    const node =
      created.get(target) ?? before.get(target) ?? stable.get(target);
    if (node?.kind !== "existence") continue;
    if (privateSource && node.seriesId !== series?.payment?.seriesId) continue;
    items.push({
      itemId: target,
      label: node.text,
      ...(node.count === undefined ? {} : { count: node.count }),
      holding: { fromId: made ? null : giver!, toId },
      ...(made && { created: true }),
    });
    origins.set(target, source);
  }
  // 合流先に新しい所持はできない。両側の増減が一意に対応した束だけ、増えた個数を返す。
  const movedByEdge = new Set(
    holdings.flatMap(({ target, splitDescription }) =>
      splitDescription ? [target, splitDescription.source] : [target],
    ),
  );
  for (const id of origins.values()) movedByEdge.add(id);
  const changesByItem = new Map(revised.map((node) => [node.id, node]));
  const deltas = ids.flatMap((id) => {
    if (movedByEdge.has(id) || !stable.has(id)) return [];
    const released = endedHolds.filter(({ target }) => target === id);
    const owner = released.length
      ? released.length === 1
        ? released[0]?.source
        : undefined
      : live.get(id)?.source;
    const after = changesByItem.get(id);
    const prior =
      before.get(id) ??
      (released.length && !after ? stable.get(id) : undefined);
    if (
      !owner ||
      (!parties.has(owner) &&
        !(id === series?.given?.item && owner === series.given.from)) ||
      !prior ||
      (after &&
        (after.text !== prior.text || after.seriesId !== prior.seriesId))
    )
      return [];
    const count =
      (released.length ? 0 : (after?.count ?? 1)) - (prior.count ?? 1);
    return count
      ? [{ id, owner, count, label: prior.text, seriesId: prior.seriesId }]
      : [];
  });
  for (const gain of deltas.filter(({ count }) => count > 0)) {
    const same = deltas.filter(
      ({ label, seriesId }) =>
        label === gain.label && seriesId === gain.seriesId,
    );
    const [loss, ...ambiguous] = same.filter(({ count }) => count < 0);
    if (
      !loss ||
      ambiguous.length ||
      same.length !== 2 ||
      loss.owner === gain.owner ||
      -loss.count !== gain.count
    )
      continue;
    items.push({
      itemId: gain.id,
      label: gain.label,
      count: gain.count,
      holding: { fromId: loss.owner, toId: gain.owner },
    });
    origins.set(gain.id, loss.id);
  }
  if (new Set(items.map(({ itemId }) => itemId)).size !== items.length)
    return [];
  const count = (items: ItemOutcome[]) =>
    items.reduce((n, item) => n + (item.count ?? 1), 0);
  if (series?.given && series.payment) {
    const { given, payment } = series;
    const goods = items.filter(
      ({ itemId, holding }) =>
        origins.get(itemId) === given.item &&
        holding?.toId === given.to &&
        holding?.fromId === given.from,
    );
    const price = items.filter(({ itemId, label, holding }) => {
      const node =
        created.get(itemId) ?? changesByItem.get(itemId) ?? stable.get(itemId);
      return (
        label === payment.label &&
        node?.kind === "existence" &&
        node.seriesId === payment.seriesId &&
        holding?.fromId === payment.from &&
        holding.toId === payment.to
      );
    });
    return count(goods) === (given.count ?? 1) && count(price) === payment.count
      ? [
          ...goods.map((item) => ({
            ...item,
            holding: { fromId: payment.to, toId: given.to },
          })),
          ...price,
        ]
      : [];
  }
  if (!trade) return [];
  const goods = items.filter(
    ({ holding, label }) =>
      holding?.toId === recipient && label === trade.terms.itemLabel,
  );
  const price = items.filter(
    ({ holding, label }) =>
      holding?.toId === sender && label === trade.terms.paymentLabel,
  );
  return count(goods) === trade.terms.count &&
    count(price) === trade.terms.paymentCount
    ? [...goods, ...price]
    : [];
}

// 渡した品（先頭）と代価を、成立時の記録から取り出す。どちらが代価か決まらない受け渡しは空にする。
function settledLines(
  row: Row,
  id: string,
  recoveredExchange: boolean,
): Line[] {
  const { command, actor_id, result, share, settled, offer, message } = row;
  if (offer)
    return recoveredExchange || result?.message === exchangeMessage(offer)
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
  if (share?.seriesExchange) {
    const { given, payment } = share.seriesExchange;
    const actual = moved(settled ?? share.items);
    const goods = actual
      .filter(({ to }) => to === payment.from)
      .map((line) =>
        line.from === given?.from ? { ...line, from: payment.to } : line,
      );
    const paid = actual.filter(
      ({ from, to }) => from === payment.from && to === payment.to,
    );
    return [...goods, ...(paid.length ? paid : [payment])];
  }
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
  const seller =
    goods && (actor_id === goods.to ? row.receivedActor : actor_id);
  return paid && seller && seller !== goods.to
    ? [
        { ...goods, from: seller },
        { label: paid[1]!, count: +paid[2]!, from: goods.to, to: seller },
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

const Detail = TradeReceipt.pick({
  at: true,
  role: true,
  items: true,
  payment: true,
});
// 本人確認の時刻の範囲にも使う。書式が合っていても、PostgreSQLは西暦0年を読めない。
export const CommittedAt = TradeReceipt.shape.at.refine(
  (at) => Date.parse(at) > 0,
);

export class TradeRecordMismatch extends Error {}

// 出品のIDは、本人確認の文にまとめて渡す。1件の不正で全体を失敗させないように、先に確かめる。
function checkOffer({ misdirected, offer, offer_id }: Row) {
  if (misdirected || (offer && offer.id.toLowerCase() !== offer_id))
    throw new TradeRecordMismatch("購入の記録と出品の記録が一致しません");
}

// 記録の形が壊れて当事者を決められないことを、DBや世界の記録の読取失敗と分ける。
function interpret<T>(read: () => T) {
  try {
    return read();
  } catch (error) {
    if (error instanceof TradeRecordMismatch) throw error;
    throw new TradeRecordMismatch("売買の記録を読み解けません", {
      cause: error,
    });
  }
}

const settledTradeQuery = `SELECT r.command,r.actor_id,r.result,r.id,a.share,a.result->'items' AS settled,o.offer,o.id AS offer_id,c.message,
         r.instant_purchase_seller_access_id IS NOT NULL AS "hasInstantPurchaseSeller",
         r.command='exchange' AND NOT pg_input_is_valid(r.result->>'offerId','uuid') AS misdirected,
         c.approval->'result' AS received,c.approval->>'actorId' AS "receivedActor"
       FROM bot_request r
       LEFT JOIN play_application a ON a.id=r.id AND a.world_id=r.world_id
         AND a.sender=r.actor_id AND a.result->>'state'='accepted'
       LEFT JOIN play_application o ON o.id=CASE
         WHEN r.command='exchange' AND pg_input_is_valid(r.result->>'offerId','uuid') THEN (r.result->>'offerId')::uuid END
         AND o.world_id=r.world_id
       LEFT JOIN LATERAL (
         SELECT c.payload->'receiptResult'->>'message' AS message,
           (SELECT n.payload#>'{entries,0}' FROM bot_chat n
            WHERE n.session_id=c.session_id AND n.id>c.id ORDER BY n.id LIMIT 1) AS approval
         FROM bot_chat c JOIN bot_session s ON s.id=c.session_id AND s.world_id=r.world_id
         WHERE c.payload ? 'receiptResult' AND c.payload->'receiptResult'->>'applicationId'=r.id::text
           AND c.payload->'receiptResult'->>'outcome'='accepted'
         ORDER BY c.id DESC LIMIT 1
       ) c ON true`;

// 成立時の品と代価は、照会と受領要求の再送で同じ記録から判別する。
export async function settledTrade(
  pool: Pick<pg.Pool, "query">,
  world: string,
  id: string,
  confirmRecovery?: () => Promise<Pick<Receipt, "commitId"> | undefined>,
) {
  const row = (
    await pool.query<Row>(
      `${settledTradeQuery} WHERE r.id=$1 AND r.world_id=$2`,
      [id, world],
    )
  ).rows[0];
  if (!row) return;
  const recoverable = interpret(() => {
    checkOffer(row);
    return recoveredPublicExchange(row, id);
  });
  const recoveredExchange =
    recoverable && (await confirmRecovery?.())?.commitId === id;
  return interpret(() => confirmedLines(row, id, recoveredExchange));
}

const recoveredPublicExchange = (row: Row, id: string) =>
  row.command === "exchange" &&
  row.offer !== null &&
  row.result?.offerId === row.offer.id &&
  row.result.state === "accepted" &&
  row.result.code === tradeAlreadySettled.code &&
  row.result.commitId === id;

// 履歴の候補は一括で読む。公開交換の復旧は確定記録を要求する単件照会だけで復元する。
export async function settledTrades(
  pool: Pick<pg.Pool, "query">,
  world: string,
  ids: string[],
) {
  if (!ids.length)
    return new Map<string, NonNullable<ReturnType<typeof confirmedLines>>>();
  const { rows } = await pool.query<Row & { id: string }>(
    `${settledTradeQuery} WHERE r.id=ANY($1::uuid[]) AND r.world_id=$2`,
    [ids, world],
  );
  return new Map(
    rows.flatMap((row) => {
      const trade = confirmedLines(row, row.id, false);
      return trade ? [[row.id, trade] as const] : [];
    }),
  );
}

function confirmedLines(row: Row, id: string, recoveredExchange: boolean) {
  const lines = settledLines(row, id, recoveredExchange);
  const buyer = lines[0]?.to;
  const goods = lines.filter((line) => line.to === buyer);
  const payment = lines.filter((line) => line.to !== buyer);
  const seller = payment[0]?.to;
  if (
    !buyer ||
    !seller ||
    goods.some(({ from }) => from !== null && from !== seller) ||
    payment.some(({ from, to }) => from !== buyer || to !== seller)
  )
    return;
  return { row, buyer, seller, goods, payment };
}

// 提示を開いた要求と、後から成立させた受領は別の操作。
export const demandTradeReceived = (row: Row, id: string) =>
  row.command === "demand" &&
  row.result?.state === "receiving" &&
  row.received?.applicationId === id &&
  row.received.state === "accepted";

type Scope = { world: string; graph: string; actor: string; user: string };
type TradeProof = ReturnType<typeof tradeProof>;

function tradeProof(row: Row, id: string, actor: string) {
  const direct =
    actor === row.actor_id && !demandTradeReceived(row, id)
      ? id
      : row.offer?.sellerId === actor
        ? row.offer.id
        : undefined;
  return {
    direct,
    conversationApplicant:
      direct === id &&
      (row.command === "offer-exchange" ||
        row.command === "say" ||
        row.command === "update"),
  };
}

function tradeDetail(
  { buyer, goods, payment }: NonNullable<ReturnType<typeof confirmedLines>>,
  actor: string,
  at: string,
): TradeDetail {
  return Detail.parse({
    at,
    role: actor === buyer ? "buyer" : "seller",
    items: total(goods),
    payment: total(payment),
  });
}

// 同じ当事者の条件を使い、通知の1ページ分をまとめて照合する。
export async function readSettledTrades(
  pool: Pick<pg.Pool, "query">,
  store: Pick<WorldStore, "receipts">,
  { world, graph, actor, user }: Scope,
  ids: string[],
  failed: (id: string, error: unknown) => void,
  restored: string[] = [],
): Promise<Map<string, TradeDetail | RestoredTrade>> {
  const trades = new Map<string, TradeDetail | RestoredTrade>();
  const sought = [...new Set([...ids, ...restored])];
  if (!sought.length) return trades;
  const { rows } = await pool.query<Row>(
    `${settledTradeQuery} WHERE r.id=ANY($1::uuid[]) AND r.world_id=$2`,
    [sought, world],
  );
  const candidates = rows.filter((row) => {
    try {
      checkOffer(row);
      return true;
    } catch (error) {
      failed(row.id, error);
      return false;
    }
  });
  if (!candidates.length) return trades;
  const receipts = new Map(
    (
      await store.receipts(
        graph,
        candidates.map(({ id }) => id),
        undefined,
        failed,
      )
    ).map((receipt) => [receipt.commitId, receipt]),
  );
  const proof: (TradeProof & {
    id: string;
    at: string;
    detail: TradeDetail | RestoredTrade;
  })[] = [];
  const restoration = new Set(restored);
  for (const row of candidates) {
    const { id } = row;
    const receipt = receipts.get(id);
    if (!receipt) continue;
    try {
      const at = CommittedAt.parse(receipt.committedAt);
      let detail: TradeDetail | RestoredTrade;
      if (restoration.has(id)) {
        if (row.actor_id !== actor) continue;
        detail =
          row.command === "offer-exchange" ||
          row.share?.seriesExchange?.payment.to === actor
            ? "sold"
            : "settled";
      } else {
        const found = confirmedLines(row, id, recoveredPublicExchange(row, id));
        if (!found || (actor !== found.buyer && actor !== found.seller))
          continue;
        detail = tradeDetail(found, actor, at);
      }
      proof.push({ id, at, detail, ...tradeProof(row, id, actor) });
    } catch (error) {
      failed(id, error);
    }
  }

  // 承認側は申請IDの式索引を使って候補を絞り、単件と同じ時刻・実行者の条件で照合する。
  for (const direct of [true, false]) {
    const group = proof.filter((entry) => !!entry.direct === direct);
    if (!group.length) continue;
    const { rows: checked } = await pool.query<{
      id: string;
      mine: boolean | null;
    }>(
      `SELECT q.id,
         ((party."userId"=$3 AND (party.proven OR
           (q.applicant AND party."current" AND EXISTS (
             ${verifiedConversationApplicantQuery("q.id::uuid", "$1", "$2", "$3", "$8")}
           )))) OR EXISTS (
             ${notifiedTradePartyQuery("q.notice", "$1", "$2", "q.id::uuid", "$3", direct ? "q.source" : "NULL::uuid")}
           )) AS mine
       FROM unnest($4::text[],$5::${direct ? "uuid" : "timestamptz"}[],$6::boolean[],$7::uuid[]) q(id,source,applicant,notice)
       ${direct ? "" : `LEFT JOIN LATERAL (${tradeApprovals("q.id", "$1", "$2", "q.source")}) approval ON true`}
       LEFT JOIN LATERAL (${tradeStanding(direct ? "q.source" : "approval.id", "$1", "$2")}) party ON true`,
      [
        world,
        actor,
        user,
        group.map(({ id }) => id),
        group.map((entry) => (direct ? entry.direct : entry.at)),
        group.map(({ conversationApplicant }) => conversationApplicant),
        group.map(({ id }) => tradeNoticeId(id, actor)),
        tradeAssignmentSubject(world, actor, user),
      ],
    );
    const approved = new Set(
      checked.filter(({ mine }) => mine === true).map(({ id }) => id),
    );
    for (const { id, detail } of group)
      if (approved.has(id)) trades.set(id, detail);
  }
  return trades;
}

/**
 * 成立した売買を、その当事者本人と確かめられた場合だけ返す。明細と、申告に紐づく管理の照会で同じ条件を使う。
 * 世界の確定記録を読めない unreadable では、本人の承認を時刻で絞らずに探す。
 */
export async function settledTradeParty<R extends Receipt | "unreadable">(
  pool: Pick<pg.Pool, "query">,
  scope: { world: string; actor: string; user: string; id: string },
  confirm: () => Promise<R | undefined>,
  committedAt = (receipt: Receipt) => CommittedAt.parse(receipt.committedAt),
) {
  const { world, actor, id } = scope;
  let confirmed: R | undefined;
  const found = await settledTrade(pool, world, id, async () => {
    confirmed = await confirm();
    return confirmed === "unreadable" ? { commitId: id } : confirmed;
  });
  if (!found) return;
  const { row, buyer, seller } = found;
  if (actor !== buyer && actor !== seller) return;
  const receipt = confirmed ?? (await confirm());
  const { direct, conversationApplicant } = tradeProof(row, id, actor);
  if (!receipt || (receipt !== "unreadable" && receipt.commitId !== id)) return;
  const at = receipt === "unreadable" ? undefined : committedAt(receipt);
  if (!(
    (row.command === "demand" &&
      row.hasInstantPurchaseSeller &&
      actor === seller &&
      (await readInstantPurchaseSeller(pool, scope))) ||
    (await tradeReceiptParty(
      pool,
      scope,
      at ?? "unreadable",
      direct,
      conversationApplicant,
    ))
  ))
    return;
  return { found, receipt, at };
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
  const settled = await settledTradeParty(pool, scope, () =>
    store.receipt(graph, id),
  );
  if (!settled) return;
  const { found, receipt, at } = settled;
  const detail = tradeDetail(found, actor, at!);
  const other = actor === found.buyer ? found.seller : found.buyer;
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
  return {
    ...detail,
    counterpart: (registered.rows[0]?.active && name) || unrecorded,
    unitPrice: unitPrice(detail.items, detail.payment),
  };
}

// この取引を成立させた要求が、本人のものか。要求の記録がない側は確かめられない。
// 承認を時刻で絞らないのは unreadable を渡した時だけで、時刻の欠けた控えでは該当なしにする。
export async function tradeReceiptParty(
  pool: Pick<pg.Pool, "query">,
  scope: { world: string; actor: string; user: string; id: string },
  committedAt: string,
  direct?: string,
  conversationApplicant = false,
  historyOpenedAt?: Date,
) {
  const { world, actor, user, id } = scope;
  let source = direct;
  if (!direct) {
    const readable = committedAt !== "unreadable";
    // 承認は時刻で探す範囲を限り、申請IDと成立の結果で結び付ける。
    const { rows } = await pool.query<{ id: string }>(
      tradeApprovals(
        "$1",
        "$2",
        "$3",
        readable ? "$4" : undefined,
        historyOpenedAt ? "$5" : undefined,
      ),
      [
        id,
        world,
        actor,
        ...(readable ? [committedAt] : []),
        ...(historyOpenedAt ? [historyOpenedAt] : []),
      ],
    );
    source = rows[0]?.id;
  }
  const party = source
    ? await tradePartyStanding(pool, world, actor, source)
    : undefined;
  if (party && party.userId === user && party.proven) return true;
  if (
    conversationApplicant &&
    direct === id &&
    party?.userId === user &&
    party.current &&
    (await verifiedConversationApplicant(pool, world, actor, id, user))
  )
    return true;
  return notifiedTradeParty(pool, scope, direct);
}

// 受領応答だけは、承認が未保存でも本人しか操作できなかった場合に結果を返せる。
export async function canReadTradeResponse(
  db: Pick<pg.Pool, "query">,
  scope: { world: string; actor: string; user: string; id: string },
  committedAt: string,
  applicant: boolean,
) {
  if (
    await tradeReceiptParty(
      db,
      scope,
      committedAt,
      applicant ? scope.id : undefined,
      applicant,
    )
  )
    return true;
  if (applicant) return false;
  const { rowCount } = await db.query(
    `SELECT 1 FROM (${tradeStandingFor("$1", "$2", "$3")}) buyer
     WHERE buyer.proven AND NOT buyer.assigned
       AND NOT EXISTS (
         SELECT 1 FROM world_access a
         WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player'
           AND a.subject_id<>$3::uuid
       )
       AND NOT EXISTS (SELECT 1 FROM (${tradeApprovalRequests("$4", "$1", "$2")}) candidate
         WHERE candidate.user_id IS DISTINCT FROM $3::uuid OR ${tradeStepExists("candidate.id", "$1", "$2")})
       AND NOT EXISTS (
         SELECT 1 FROM operation_audit
         WHERE operation='npcs.put' AND outcome='accepted' AND details->>'actorId'=$2::uuid::text
       )`,
    [scope.world, scope.actor, scope.user, scope.id],
  );
  return !!rowCount;
}
