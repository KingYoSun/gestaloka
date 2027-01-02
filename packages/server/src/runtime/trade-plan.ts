import type pg from "pg";
import type { z } from "zod";
import type {
  ConversationOffer,
  ItemOutcome,
  ReceivingSlots,
  WorldEdge,
} from "@gestaloka/contracts";
import { reject } from "../http/access-error.js";
import {
  BelongingRejected,
  checkBelongingCapacity,
  planBelongings,
  visibleTo,
  type BelongingOp,
} from "../world/belongings.js";
import { InventoryBundleError } from "../world/inventory-bundles.js";
import type { Change } from "../world/model.js";
import { WorldConflict, type WorldContext } from "../world/store.js";
import type { BotPlay, Receipt, SeriesExchange, Session } from "./bot-play.js";
import type { ReceiptTrade } from "./play-applications.js";
import { directChangeScope } from "./play-change-scope.js";
import { latest } from "./state-lifetime.js";

type Db = Pick<pg.Pool, "query">;
export type TradeReads = {
  bot: Pick<BotPlay, "pool" | "store" | "applications" | "world">;
  receiptOwner: (receipt: Receipt, viewer?: string) => string | undefined;
  session: (
    world: string,
    actor: string,
    db: Db,
  ) => Promise<Session | undefined>;
  itemOutcomes: (
    context: WorldContext,
    input: { requestId: string; operations?: BelongingOp[] | undefined },
    changes: Change,
    destinations?: ReadonlyMap<string, string>,
  ) => Promise<ItemOutcome[]>;
  sameExchangePlace: (
    db: Db,
    context: WorldContext,
    payment: SeriesExchange["payment"],
  ) => Promise<boolean>;
  validate: (
    context: WorldContext,
    changes: Change,
    at: number,
    configuringDraw: boolean,
  ) => Promise<unknown>;
};
// 代価のない申し出は、手持ちの品を相手へ渡すだけの受け渡しになる。
export type TradeTerms = Omit<
  z.infer<typeof ConversationOffer>,
  "paymentLabel" | "paymentCount"
> &
  Partial<z.infer<typeof ConversationOffer>> & {
    personal?: boolean | undefined;
    text?: string | undefined;
  };

// 受領を承認すると本人に入る品の、空き枠と追加で必要な枠（#1863）。
// 相手の在庫は読まず、入る品は申請の画面に出ている品名と個数だけで数える。
export async function receivingSlots(
  reads: TradeReads,
  world: string,
  actor: string,
  id: string,
): Promise<z.infer<typeof ReceivingSlots>> {
  const { bot } = reads;
  const live = (await reads.session(world, actor, bot.pool))?.data.receiving;
  const r =
    live?.id === id && reads.receiptOwner(live, actor) === actor
      ? live
      : await bot.applications.awaiting(world, actor, id);
  if (!r) return { slots: [] };
  const exchange = r.seriesExchange as SeriesExchange | undefined;
  const lines = exchange
    ? [
        { ...r.items![0]!, toId: exchange.given.to },
        { ...exchange.payment, toId: exchange.payment.to },
      ]
    : (r.items ?? []).map((item) => ({ ...item, toId: item.holding?.toId }));
  const others = [r.sender, ...r.recipients].filter((id) => id !== actor);
  const arriving = lines.filter(({ toId }) => toId && !others.includes(toId));
  if (!arriving.length) return { slots: [] };
  try {
    const w = await bot.world(world);
    const context = bot.store.context(w.id);
    if (!(await context.inventorySettings()).enabled) return { slots: [] };
    // 枠を数える先。入れ物の中の品は、本人が登録した保管先と、それを持つ本人の両方に数える。
    const keeping = async (id: string | null | undefined) => {
      const found: string[] = [];
      for (const seen = new Set<string>(); id && !seen.has(id);) {
        if (id === actor) return [...found, id];
        seen.add(id);
        const held: WorldEdge[] = await context.relations(
          id,
          "has",
          "in",
          latest,
        );
        if (held.some((e) => e.role === "use" && e.source === actor))
          found.push(id);
        id = held.find((e) => !e.role)?.source;
      }
      return found;
    };
    const keepers = new Set<string>();
    const arrivals: BelongingOp[] = [];
    let known = true;
    for (const line of arriving) {
      const holders = await keeping(line.toId);
      if (!holders.length) continue;
      for (const holder of holders) keepers.add(holder);
      arrivals.push({
        type: "create",
        label: line.label,
        holder: line.toId!,
        basis: r.text,
      });
      // 個数つきの品は、束に重なるかと1枠に入る個数が画面から分からない。
      // 同席の譲渡は残り1個の束の個数を出さないので、個数つきかどうかも分からない。
      const unmarked =
        r === live && !r.trade && !("created" in line && line.created);
      if (
        (line.count || unmarked) &&
        ((line.count ?? 1) > 1 ||
          lines.some(
            (other) =>
              other !== line &&
              (other.count || !line.count) &&
              other.label === line.label,
          ) ||
          (await context.materialIds(line.toId!, line.label, 1, [], true))
            .length)
      )
        known = false;
    }
    if (!keepers.size) return { slots: [] };
    const departures: BelongingOp[] = [];
    const give = async (item: string, from: string | null, count?: number) => {
      if (!(await keeping(from)).length) return;
      if ((await context.holding(item))?.source !== from)
        throw new BelongingRejected("手放す品の所在が変わりました");
      departures.push({ type: "consume", id: item, ...(count && { count }) });
    };
    const slots = async (operations: BelongingOp[]) =>
      (await context.checkInventory(
        (await planBelongings(context, id, w.at, operations)).changes,
        { readOnly: true, deferSkills: true, report: [...keepers] },
      ))!;
    const capacities = await (async () => {
      if (exchange) {
        const { given, payment } = exchange;
        await give(given.item, given.from, given.count);
        const { from, seriesId, label, count } = payment;
        if ((await keeping(from)).length) {
          const stack = await context.paymentStack(
            from,
            seriesId,
            label,
            count,
          );
          if (!stack) throw new BelongingRejected("代価がありません");
          await give(stack, from, count);
        }
      } else if (r.trade) {
        const { buyerId, paymentLabel, paymentCount } = r.trade.terms;
        if (paymentLabel !== undefined) {
          const payment = await heldStacks(
            context,
            buyerId,
            paymentLabel,
            paymentCount!,
            r.trade.sources,
          );
          if (!payment) throw new BelongingRejected("代価がありません");
          for (const { node, part } of payment)
            await give(node.id, buyerId, part.count);
        }
      } else if (r.handoff)
        for (const op of r.handoff.operations)
          await give(op.item, op.from, op.count);
      else {
        for (const id of r.changes.endEdges) {
          const edge = await context.edge(id);
          if (edge?.kind === "has" && !edge.role)
            await give(edge.target, edge.source);
        }
        for (const node of r.changes.revisions) {
          const before = await context.node(node.id);
          if (node.kind !== "existence" || before?.kind !== "existence")
            continue;
          const less = (before.count ?? 1) - (node.count ?? 1);
          if (less > 0)
            await give(
              node.id,
              (await context.holding(node.id))?.source ?? null,
              less,
            );
        }
      }
      return slots([...arrivals, ...departures]);
    })().catch((error: unknown) => {
      // 代価を払えない時は、追加で必要な枠が決まらない。
      if (
        !(error instanceof BelongingRejected) &&
        !(error instanceof InventoryBundleError)
      )
        throw error;
      known = false;
      return slots([]);
    });
    const names = await context.nodes([...keepers]);
    await context.validate();
    return {
      slots: capacities.map(
        ({ holderId, usedSlots, limitSlots, projectedSlots }) => ({
          ...(holderId !== actor && { storage: names.get(holderId)!.text }),
          free: Math.max(0, limitSlots - usedSlots),
          needed: known ? Math.max(0, projectedSlots - usedSlots) : null,
        }),
      ),
    };
  } catch (error) {
    if (error instanceof WorldConflict) throw error;
    console.error("受領前の枠の読み取りに失敗", id, error);
    return { slots: [{ free: null, needed: null }] };
  }
}

// 同じ呼称の品を別々に持っていれば、個数の多いものから足りるまで集める（ADR-201）。
async function heldStacks(
  context: WorldContext,
  holder: string,
  label: string,
  units: number,
  sources: string[] = [],
) {
  const nodes = await context.nodes(
    await context.materialIds(holder, label, units, sources),
  );
  const picked = [];
  for (const node of [...nodes.values()]
    .filter((node) => node.kind === "existence")
    .sort(
      (a, b) =>
        Number(sources.includes(b.id)) - Number(sources.includes(a.id)) ||
        (b.count ?? 1) - (a.count ?? 1),
    )) {
    if (!units) break;
    const count = Math.min(node.count ?? 1, units);
    units -= count;
    const part: { count?: number } = node.count ? { count } : {};
    picked.push({ node, part });
  }
  return units ? undefined : picked;
}

// 交換の品と代価を、今の手持ちから決める。受領を待つ申し出は、承認の時点でもう一度ここで決める。
export async function planTrade(
  reads: TradeReads,
  w: { id: string; at: number },
  request: string,
  sellerId: string,
  terms: TradeTerms,
  {
    requireVisiblePayment = false,
    buying = false,
    requireStock = false,
    sources = [],
  }: Omit<ReceiptTrade, "terms">,
) {
  const {
    buyerId,
    itemLabel,
    count,
    paymentLabel,
    paymentCount,
    personal,
    text: words,
  } = terms;
  const context = reads.bot.store.context(w.id);
  const held = (holder: string, label: string, units: number) =>
    heldStacks(context, holder, label, units, sources);
  const gift = paymentLabel === undefined;
  const payment = gift
    ? undefined
    : await held(buyerId, paymentLabel, paymentCount!);
  const stock = await held(sellerId, itemLabel, count);
  let message =
    (buying || requireStock || gift) && !stock
      ? `${itemLabel}×${count}の持ち合わせがなく、${gift ? "渡せません" : buying ? "買い取りを申し出られません" : "売り渡せません"}でした。`
      : buying && !payment
        ? `相手の手持ちに${paymentLabel}×${paymentCount}がないため、買い取りを申し出られませんでした。相手がまだ持っていない品は、売ってほしいと頼み、相手からの申し出を待ちます。`
        : !gift &&
            (!payment ||
              (requireVisiblePayment &&
                !payment.every(({ node }) => visibleTo(node, sellerId, true))))
          ? `${paymentLabel}×${paymentCount}での交換条件を確定できませんでした。代価に使う品を確認してください。`
          : undefined;
  if (!message) {
    const basis = gift
      ? `${itemLabel}×${count}をお渡しします。`
      : buying
        ? `${paymentLabel}×${paymentCount}を${itemLabel}×${count}で買い取ります。`
        : `${itemLabel}×${count}を${paymentLabel}×${paymentCount}でお譲りします。`;
    const ops: BelongingOp[] = [
      ...(stock?.map(({ node, part }) => ({
        type: "move" as const,
        item: node.id,
        from: sellerId,
        to: buyerId,
        ...part,
        basis,
      })) ?? [
        {
          type: "create" as const,
          label: itemLabel,
          count,
          holder: buyerId,
          basis,
        },
      ]),
    ];
    // 記録を持たない出現個体は品を持てないので、受け取った代価はなくなる。
    const recorded = !!(await context.node(sellerId));
    for (const { node, part } of payment ?? [])
      ops.push(
        recorded
          ? {
              type: "move",
              item: node.id,
              from: buyerId,
              to: sellerId,
              ...part,
              basis,
            }
          : { type: "consume", id: node.id, ...part },
      );
    try {
      const destinations = new Map<string, string>();
      const plan = await planBelongings(
        context,
        request,
        w.at,
        ops,
        destinations,
      );
      await checkBelongingCapacity(
        context,
        request,
        plan.at,
        plan.changes,
        ops,
      );
      return {
        context,
        text: words ? `${words}\n${basis}` : basis,
        changes: plan.changes,
        directScope: directChangeScope(plan.changes),
        at: plan.at,
        items: await reads.itemOutcomes(
          context,
          { requestId: request, operations: ops },
          plan.changes,
          destinations,
        ),
        trade: {
          terms,
          requireVisiblePayment,
          buying,
          requireStock: !!stock,
          sources: [...(stock ?? []), ...(payment ?? [])].map(
            ({ node }) => node.id,
          ),
        },
        // 売り手が決めた、品を作って渡す売買の条件。成立したら品書きに載せる（ADR-154）。
        ...(!stock &&
          !personal &&
          payment?.[0]?.node.seriesId &&
          recorded && {
            menu: {
              sellerId,
              storageId: sellerId,
              createsItem: true as const,
              itemLabel,
              count,
              paymentSeriesId: payment[0].node.seriesId,
              paymentLabel: paymentLabel!,
              paymentCount: paymentCount!,
              text: basis,
            },
          }),
      };
    } catch (error) {
      if (!(error instanceof BelongingRejected)) throw error;
      message = error.message;
    }
  }
  return { message };
}

export async function seriesExchangePayment(
  reads: TradeReads,
  db: Db,
  context: WorldContext,
  r: Pick<Receipt, "id" | "seriesExchange" | "items">,
  at: number,
  // 後で受け取る交換は、相手と離れていても成立する（ADR-154）。
  remote = false,
) {
  const { given, payment } = r.seriesExchange!;
  if (!remote && !(await reads.sameExchangePlace(db, context, payment)))
    reject("REMOTE_RECEIVING", "同じ場所にいる相手を指定してください");
  if ((await context.node(given.item))?.text !== r.items![0]!.label)
    reject("EXCHANGE_UNAVAILABLE", "申請した品が変わりました");
  const { label, seriesId, ...move } = payment;
  const item = await context.paymentStack(
    move.from,
    seriesId,
    label,
    move.count,
  );
  const source = item ? await context.node(item) : undefined;
  if (
    source?.kind !== "existence" ||
    source.seriesId !== seriesId ||
    source.text !== label ||
    (source.count ?? 1) < move.count
  )
    // 払えない理由を、申請した側と受けた側の両方が読めるようにする（ADR-196）。
    reject(
      "EXCHANGE_UNAVAILABLE",
      `代価を払う${(await context.node(move.from))?.text ?? "相手"}の手元に「${label}」×${move.count}がありません`,
    );
  await context.assertMovable(source.id);
  const operations = [
    given,
    { type: "move" as const, ...move, item: source.id },
  ];
  const destinations = new Map<string, string>();
  const plan = await planBelongings(
    context,
    r.id,
    at,
    operations,
    destinations,
    source.id,
  );
  await reads.validate(context, plan.changes, plan.at, true);
  await checkBelongingCapacity(
    context,
    r.id,
    plan.at,
    plan.changes,
    operations,
  );
  return {
    ...plan,
    context,
    items: [
      ...r.items!,
      {
        itemId: destinations.get(source.id)!,
        label,
        count: move.count,
        holding: { fromId: move.from, toId: move.to },
      },
    ],
  };
}
