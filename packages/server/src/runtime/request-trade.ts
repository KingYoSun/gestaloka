import type { Change, PlayRequestReport } from "@gestaloka/contracts";
import type pg from "pg";
import { z } from "zod";
import type { Receipt, WorldStore } from "../world/store.js";
import type { ReadWithin } from "./observation.js";

type Report = z.infer<typeof PlayRequestReport>;
type Trade = NonNullable<Report["trade"]>;
type Reason = Report["missing"][number]["reason"];
type Edge = Change["edges"][number];
type Item = Extract<Change["nodes"][number], { kind: "existence" }>;
type Store = Pick<WorldStore, "edges" | "itemVersions">;
const id = z.uuid();
const count = z.number().int().positive();
const outcomes = z.array(
  z.object({
    itemId: id,
    label: z.string(),
    count: count.optional(),
    holding: z.object({ fromId: id.nullable(), toId: id }).optional(),
    consumed: z.literal(true).optional(),
    created: z.literal(true).optional(),
  }),
);
const terms = z.object({
  buyerId: id,
  itemLabel: z.string().min(1),
  count,
  paymentLabel: z.string().min(1).optional(),
  paymentCount: count.optional(),
});
const offer = z.object({
  sellerId: id,
  storageId: id,
  paymentSeriesId: id.optional(),
  paymentCount: count,
});
const series = z.object({
  from: id,
  to: id,
  label: z.string(),
  count,
  seriesId: id,
});

export type TradeRow = {
  command: string | null;
  actor: string;
  requestState: string | null;
  requestCommit: string | null;
  requestItems: unknown;
  offer: unknown;
  sender: string | null;
  deferredNonTrade: boolean;
  approved: boolean;
  applicationState: string | null;
  applicationCommit: string | null;
  applicationItems: unknown;
  tradeTerms: unknown;
  buying: boolean | null;
  seriesTerms: unknown;
  receiving: boolean;
  outcome: string | null;
  code: string | null;
  message: string | null;
  decisionActor: string | null;
  decision: string | null;
  received: unknown;
};

export async function readTradeRow(
  db: Pick<pg.PoolClient, "query">,
  world: string,
  request: string,
) {
  // 同席の決着は申請IDの索引、受領の記録はその直後の1行だけを読む。
  const { rows } = await db.query<TradeRow>(
    `SELECT r.command,r.actor_id AS actor,r.result->>'state' AS "requestState",
       r.result->>'commitId' AS "requestCommit",r.result->'items' AS "requestItems",
       o.offer,a.sender,coalesce(cardinality(a.approved)>0,false) AS approved,
       coalesce(jsonb_typeof(a.share)='object' AND NOT (a.share ?| ARRAY['trade','seriesExchange']),false) AS "deferredNonTrade",
       CASE WHEN a.result->>'applicationId'=r.id::text THEN a.result->>'state' END AS "applicationState",
       a.result->>'commitId' AS "applicationCommit",
       CASE WHEN a.result->>'applicationId'=r.id::text THEN a.result->'items' END AS "applicationItems",
       coalesce(a.share#>'{trade,terms}',live.receipt#>'{trade,terms}') AS "tradeTerms",
       CASE coalesce(a.share#>'{trade,buying}',live.receipt#>'{trade,buying}')
         WHEN 'true'::jsonb THEN true WHEN 'false'::jsonb THEN false END AS buying,
       coalesce(a.share#>'{seriesExchange,payment}',live.receipt#>'{seriesExchange,payment}') AS "seriesTerms",
       live.receipt IS NOT NULL AS receiving,
       c.result->>'outcome' AS outcome,c.result->>'code' AS code,c.result->>'message' AS message,
       CASE WHEN c.entry#>>'{result,applicationId}'=r.id::text THEN c.entry->>'actorId' END AS "decisionActor",
       CASE WHEN c.entry#>>'{result,applicationId}'=r.id::text THEN c.entry->>'input' END AS decision,
       CASE WHEN c.entry#>>'{result,applicationId}'=r.id::text AND c.entry#>>'{result,state}'='accepted'
         THEN c.entry#>'{result,items}' END AS received
     FROM bot_request r
     LEFT JOIN play_application a ON a.id=r.id AND a.world_id=r.world_id AND a.share IS NOT NULL
     LEFT JOIN play_application o ON r.command='exchange' AND o.world_id=r.world_id
       AND o.id=CASE WHEN pg_input_is_valid(r.result->>'offerId','uuid') THEN (r.result->>'offerId')::uuid END
     LEFT JOIN LATERAL (
       SELECT s.data->'receiving' AS receipt
       FROM bot_scene scene JOIN bot_session s ON s.id=scene.session_id AND s.world_id=r.world_id
       WHERE a.id IS NULL AND r.result->>'state'='receiving' AND NOT scene.closed
         AND scene.world_id=r.world_id AND scene.actor_id=r.actor_id
         AND s.data#>>'{receiving,id}'=r.id::text
     ) live ON true
     LEFT JOIN LATERAL (
       SELECT c.payload->'receiptResult' AS result,
         (SELECT next.payload#>'{entries,0}' FROM bot_chat next
          WHERE next.session_id=c.session_id AND next.id>c.id ORDER BY next.id LIMIT 1) AS entry
       FROM bot_chat c JOIN bot_session s ON s.id=c.session_id AND s.world_id=r.world_id
       WHERE r.command IS DISTINCT FROM 'exchange' AND a.id IS NULL
         AND c.payload ? 'receiptResult' AND c.payload->'receiptResult'->>'applicationId'=r.id::text
       ORDER BY c.id DESC LIMIT 1
     ) c ON true
     WHERE r.world_id=$1 AND r.id=$2`,
    [world, request],
  );
  return rows[0]!;
}

type Payment = {
  buyer: string;
  destination: string;
  kind: "seller" | "storage";
  amount: number;
  label?: string;
  seriesId?: string | undefined;
  singleSource?: true;
  privateSplit?: true;
  targets?: Map<string, number>;
  consumed?: Map<string, number>;
};

function savedItems(row: TradeRow) {
  return outcomes.safeParse(
    row.applicationItems ??
      row.received ??
      (row.command === "demand" && row.requestState === "accepted"
        ? row.requestItems
        : null),
  ).data;
}

// 品が双方向に渡っても、申し出た人物が売り手か買い手かは決まらない。
function reciprocal(row: TradeRow, items: ReturnType<typeof savedItems>) {
  const peer = id.safeParse(row.decisionActor).data;
  if (!peer || peer === row.actor || !items) return false;
  return (
    items.some(
      ({ holding, created }) =>
        holding?.toId === peer &&
        (holding.fromId === row.actor || (holding.fromId === null && created)),
    ) &&
    items.some(
      ({ holding }) => holding?.fromId === peer && holding.toId === row.actor,
    )
  );
}

function paymentOf(
  row: TradeRow,
  saved: z.infer<typeof terms> | undefined,
  items: ReturnType<typeof savedItems>,
): Payment | undefined {
  const posted = offer.safeParse(row.offer).data;
  if (row.command === "exchange")
    return posted && posted.storageId !== row.actor
      ? {
          buyer: row.actor,
          destination: posted.storageId,
          kind: posted.storageId === posted.sellerId ? "seller" : "storage",
          amount: posted.paymentCount,
          seriesId: posted.paymentSeriesId,
          singleSource: true,
        }
      : undefined;

  const typed = series.safeParse(row.seriesTerms).data;
  if (typed && typed.from !== typed.to)
    return {
      buyer: typed.from,
      destination: typed.to,
      kind: "seller",
      amount: typed.count,
      label: typed.label,
      seriesId: typed.seriesId,
      privateSplit: true,
      singleSource: true,
    };

  const goods = items?.[0]?.holding;
  const receiver = saved?.buyerId ?? goods?.toId;
  // 対面の系列交換は、成立時のサーバー出力にだけ代価の呼称と個数が残る。
  const decisionActor = id.safeParse(row.decisionActor).data;
  if (
    row.command === "update" &&
    !row.sender &&
    receiver &&
    decisionActor &&
    goods
  ) {
    const seller = row.actor === receiver ? decisionActor : row.actor;
    const prefix = `交換が成立しました。「${items![0]!.label}×${items![0]!.count}」と「`;
    const paid =
      row.message?.startsWith(prefix) &&
      /^(.+)×([1-9]\d*)」が同時に移りました。$/su.exec(
        row.message.slice(prefix.length),
      );
    if (
      paid &&
      seller !== receiver &&
      goods.fromId &&
      [row.actor, decisionActor].includes(receiver) &&
      Number.isSafeInteger(Number(paid[2]))
    )
      return {
        buyer: receiver,
        destination: seller,
        kind: "seller",
        amount: Number(paid[2]),
        label: paid[1]!,
        privateSplit: true,
        singleSource: true,
      };
  }
  // 双方向に品が動いても、売買の記録がなければどちらが代価か決まらない。
  if (!items || !receiver || !goods || goods.toId !== receiver) return;
  let buyer: string;
  let seller: string | undefined;
  let label: string | undefined;
  let expected: number | undefined;
  if (
    row.sender &&
    saved?.paymentLabel !== undefined &&
    saved.paymentCount !== undefined &&
    typeof row.buying === "boolean"
  ) {
    // 買い取りでは保存時の「買い手」は申し出を受けた売り手。
    // itemLabel/count が実際に払う代価、paymentLabel/paymentCount が買う品。
    buyer = row.buying ? row.sender : receiver;
    seller = row.buying ? receiver : row.sender;
    label = row.buying ? saved.itemLabel : saved.paymentLabel;
    expected = row.buying ? saved.count : saved.paymentCount;
    if (goods.fromId !== null && goods.fromId !== row.sender) return;
  } else if (row.command === "offer-exchange" && !row.sender) {
    buyer = receiver;
    seller = row.actor;
    if (goods.fromId !== null && goods.fromId !== seller) return;
  } else if (
    row.command === "demand" &&
    (row.requestState === "accepted" || row.outcome === "accepted") &&
    receiver === row.actor
  ) {
    buyer = receiver;
    seller =
      goods.fromId ??
      items.find(({ holding }) => holding?.fromId === buyer)?.holding?.toId;
  } else {
    return;
  }
  if (!seller || buyer === seller) return;
  const targets = new Map<string, number>();
  const consumed = new Map<string, number>();
  const labels = new Set<string>();
  for (const { itemId, holding, consumed: used, label: name, count } of items) {
    if (label !== undefined && name !== label) continue;
    const group = used
      ? row.buying
        ? undefined
        : consumed
      : holding?.fromId === buyer && holding.toId === seller
        ? targets
        : undefined;
    if (!group) continue;
    group.set(itemId, (group.get(itemId) ?? 0) + (count ?? 1));
    labels.add(name);
  }
  const amount = [...targets.values(), ...consumed.values()].reduce(
    (a, b) => a + b,
    0,
  );
  if (
    labels.size !== 1 ||
    !amount ||
    (targets.size && consumed.size) ||
    (expected !== undefined && amount !== expected)
  )
    return;
  return {
    buyer,
    destination: seller,
    kind: "seller",
    amount,
    label: [...labels][0]!,
    ...(targets.size ? { targets } : { consumed }),
  };
}

const holds = (edge: Edge) => edge.kind === "has" && !edge.role;

/** 確定に含まれる差分だけを読む。合流先の所持は版が一致した場合に限って採用する。 */
async function readMovement(
  store: Store,
  graph: string,
  receipt: Receipt,
  payment: Payment,
  within: ReadWithin,
) {
  const { changes, versions } = receipt;
  const revised = new Map(
    changes.revisions.flatMap((n) =>
      n.kind === "existence" ? [[n.id, n] as const] : [],
    ),
  );
  const created = new Map(
    changes.nodes.flatMap((n) =>
      n.kind === "existence" ? [[n.id, n] as const] : [],
    ),
  );
  const linked = changes.edges.filter(holds);
  const ended = changes.endEdges.length
    ? await within((config) => store.edges(graph, changes.endEdges, config))
    : new Map<string, Edge>();
  if (!ended) return "read-failed";
  if (changes.endEdges.some((id) => !ended.has(id))) return "not-recorded";
  const former = new Map(
    [...ended.values()].filter(holds).map((e) => [e.target, e.source]),
  );
  const entries = [...new Set([...revised.keys(), ...former.keys()])].flatMap<
    Parameters<Store["itemVersions"]>[1][number]
  >((id) => {
    const source = versions?.[`source:${id}`]?.after;
    if (!revised.has(id))
      return source === undefined ? [] : [{ id, version: null, source }];
    const version = versions?.[`node:${id}`]?.before;
    return version === undefined && source === undefined
      ? []
      : [
          {
            id,
            version: version ?? null,
            source: null,
            ...(source !== undefined && { holderSource: source }),
          },
        ];
  });
  if (!entries.length) return "not-recorded";
  const known = await within((config) =>
    store.itemVersions(graph, entries, config),
  );
  if (!known) return "read-failed";
  return proveMovement(payment, { linked, former, created, revised, ...known });
}

type Movement = {
  linked: Edge[];
  former: Map<string, string>;
  created: Map<string, Item>;
  revised: Map<string, Item>;
  before: Map<string, Item>;
  holders: Map<string, string>;
};

const units = (item: Item) => item.count ?? 1;
const sameKind = (a: Item, b: Item) =>
  a.text === b.text && a.seriesId === b.seriesId;

function proveMovement(
  p: Payment,
  { linked, former, created, revised, before, holders }: Movement,
) {
  const matches = (item: Item) =>
    (p.label === undefined || item.text === p.label) &&
    (p.seriesId === undefined || item.seriesId === p.seriesId);
  const sourceIds = new Set([...former.keys(), ...revised.keys()]);
  const lost = new Map(
    [...sourceIds].flatMap((id) => {
      const prior = before.get(id);
      const after = revised.get(id);
      if (
        (former.get(id) ?? holders.get(id)) !== p.buyer ||
        !prior ||
        !matches(prior) ||
        (after && !sameKind(prior, after))
      )
        return [];
      const difference = units(prior) - (after ? units(after) : 0);
      return difference > 0
        ? [[id, { item: prior, amount: difference }] as const]
        : [];
    }),
  );
  if (p.singleSource && lost.size !== 1) return "not-recorded";
  if (p.consumed) {
    const gains = [
      ...linked.flatMap((e) => {
        const item = created.get(e.target) ?? before.get(e.target);
        return item ? [item] : [];
      }),
      ...[...revised].flatMap(([id, after]) => {
        const prior = before.get(id);
        return !prior || units(after) > units(prior) ? [after] : [];
      }),
    ];
    return [...p.consumed].every(([id, amount]) => {
      const loss = lost.get(id);
      return (
        loss?.amount === amount &&
        !linked.some(
          (e) => e.target === id || e.splitDescription?.source === id,
        ) &&
        !gains.some((item) => sameKind(loss.item, item))
      );
    })
      ? "consumption-change"
      : "not-recorded";
  }
  const added = linked
    .filter((e) => e.source === p.destination)
    .flatMap((e) => {
      const item = created.get(e.target) ?? before.get(e.target);
      return item &&
        matches(item) &&
        ((created.has(e.target) && (e.splitDescription || p.privateSplit)) ||
          former.get(e.target) === p.buyer)
        ? [
            {
              id: e.target,
              item,
              amount: units(item),
              source:
                e.splitDescription?.source ??
                (former.get(e.target) === p.buyer ? e.target : undefined),
            },
          ]
        : [];
    });
  const merged = [...revised].flatMap(([id, item]) => {
    const prior = before.get(id);
    return holders.get(id) === p.destination &&
      !former.has(id) &&
      prior &&
      sameKind(prior, item) &&
      matches(item) &&
      units(item) > units(prior)
      ? [{ id, item, amount: units(item) - units(prior), source: undefined }]
      : [];
  });
  const arrived = [...added, ...merged].filter(
    (item) => !p.targets || p.targets.has(item.id),
  );
  const amounts = new Map(arrived.map(({ id, amount }) => [id, amount]));
  if (
    arrived.reduce((sum, item) => sum + item.amount, 0) !== p.amount ||
    amounts.size !== arrived.length ||
    (p.targets &&
      [...p.targets].some(([id, amount]) => amounts.get(id) !== amount))
  )
    return "not-recorded";
  // 新しい束の分割元は関係に残る。合流や非公開の系列品は、代価と同種の増減が釣り合う範囲だけ照合する。
  const remaining = new Map([...lost].map(([id, item]) => [id, item.amount]));
  const kind = (item: Item) => JSON.stringify([item.text, item.seriesId]);
  const unlinked = new Map<string, number>();
  for (const item of arrived) {
    if (!item.source) {
      const key = kind(item.item);
      unlinked.set(key, (unlinked.get(key) ?? 0) + item.amount);
      continue;
    }
    const l = lost.get(item.source);
    const amount = (remaining.get(item.source) ?? 0) - item.amount;
    if (!l || !sameKind(l.item, item.item) || amount < 0) return "not-recorded";
    remaining.set(item.source, amount);
  }
  if (unlinked.size) {
    for (const id of sourceIds) {
      const holder = former.get(id) ?? holders.get(id);
      const prior = before.get(id),
        after = revised.get(id);
      // 合流の元になり得る品は、数量差と元の所持先が定まる場合だけ数える。
      if (
        (holder === p.buyer || !holder) &&
        (!prior || (!holder && (!after || units(prior) > units(after)))) &&
        ((!prior && !after) || unlinked.has(kind((prior ?? after)!)))
      )
        return "not-recorded";
    }
    const totals = new Map<string, number>();
    for (const [id, loss] of lost) {
      const key = kind(loss.item);
      totals.set(key, (totals.get(key) ?? 0) + remaining.get(id)!);
    }
    if ([...unlinked].some(([key, amount]) => totals.get(key) !== amount))
      return "not-recorded";
  }
  return merged.some((item) => amounts.has(item.id))
    ? "stack-increase"
    : "holding-change";
}

export async function judgeTrade(
  store: Store,
  graph: string | null,
  request: string,
  row: TradeRow,
  receipt: Receipt | undefined,
  within: ReadWithin,
  unavailable: boolean,
) {
  const trade: Trade = {
    approval: "unknown",
    settlement: "unknown",
    payment: "unknown",
    destination: "unknown",
    basis: [],
  };
  const missing: Report["missing"] = [];
  const lacks = (stage: string, reason: Reason = "not-recorded") =>
    missing.push({ item: `trade.${stage}`, reason });
  const publicExchange = row.command === "exchange";
  const saved = terms.safeParse(row.tradeTerms).data;
  const gift =
    saved &&
    row.buying !== true &&
    saved.paymentLabel === undefined &&
    saved.paymentCount === undefined;
  const outcome = row.applicationState ?? row.outcome;
  const items = savedItems(row);
  const payment = gift ? undefined : paymentOf(row, saved, items);
  // 同席の期限の巡回や退出は、受領を閉じても世界の確定を取り消さない。
  const closedInSession =
    row.sender === null &&
    ((row.command === "offer-exchange" &&
      (row.outcome === "expired" || row.outcome === "cancelled")) ||
      (row.command === "demand" && row.outcome === "cancelled"));
  const known =
    publicExchange ||
    row.command === "offer-exchange" ||
    (saved?.paymentLabel !== undefined && saved.paymentCount !== undefined) ||
    series.safeParse(row.seriesTerms).success ||
    !!payment ||
    closedInSession ||
    // 受領を開く demand は売買だけ。巡回で決着すると、受領操作の品の記録はない。
    (row.command === "demand" && row.outcome === "accepted") ||
    ((row.command === "say" || row.command === null) &&
      row.outcome === "accepted" &&
      reciprocal(row, items));
  const possible =
    row.tradeTerms != null ||
    row.seriesTerms != null ||
    row.command === "demand" ||
    ((row.command === "say" ||
      row.command === "update" ||
      row.command === null) &&
      (outcome !== null ||
        row.requestState === "receiving" ||
        row.requestState === "pending"));
  if (gift || row.deferredNonTrade || (!known && !possible))
    return {
      trade: {
        approval: "not-applicable",
        settlement: "not-applicable",
        payment: "not-applicable",
        destination: "not-applicable",
        basis: [],
      } satisfies Trade,
      missing,
    };
  if (!known) lacks("kind");

  const sameResult = [row.requestCommit, row.applicationCommit].every(
    (id) => id == null || id === request,
  );
  const applied = receipt?.commitId === request && sameResult;
  // 確定後に決着の保存が止まっても、残った承認待ちの行から承認の有無は確かめられない。
  const waiting =
    !outcome && (row.sender ? row.requestState === "pending" : row.receiving);
  const pending = waiting && !unavailable && !receipt && sameResult;
  if (
    publicExchange ||
    (row.command === "demand" && row.requestState === "accepted" && !outcome)
  ) {
    trade.approval = "not-applicable";
    if (publicExchange) trade.basis.push("exchange-request");
  } else if (
    row.sender &&
    (row.approved || outcome || row.requestState === "pending")
  ) {
    trade.approval =
      outcome === "rejected"
        ? "declined"
        : outcome === "changed" ||
            (outcome === "accepted" && applied) ||
            row.approved
          ? "approved"
          : pending
            ? "pending"
            : "unknown";
    if (trade.approval !== "unknown") trade.basis.push("application-decision");
  } else if (
    row.decision === "受領を承認する" ||
    row.decision === "受領を拒否する" ||
    (outcome === "accepted" && applied) ||
    (known && row.code === "EXCHANGE_UNAVAILABLE")
  ) {
    trade.approval =
      row.decision === "受領を拒否する" ? "declined" : "approved";
    trade.basis.push("receipt-decision");
  } else if (pending) {
    trade.approval = "pending";
    trade.basis.push("receipt-decision");
  }
  if (trade.approval === "unknown")
    lacks("approval", waiting && unavailable ? "read-failed" : "not-recorded");
  const rejected = [
    "rejected",
    "changed",
    "withdrawn",
    "cancelled",
    "expired",
  ].includes(outcome ?? "");
  if (known && applied && (!rejected || closedInSession)) {
    trade.settlement = "committed";
    trade.basis.push("world-receipt");
    const proof =
      graph && payment
        ? await readMovement(store, graph, receipt, payment, within)
        : "not-recorded";
    if (
      payment &&
      (proof === "holding-change" ||
        proof === "stack-increase" ||
        proof === "consumption-change")
    ) {
      trade.payment =
        proof === "consumption-change" ? "consumed" : "transferred";
      trade.destination =
        proof === "consumption-change" ? "consumed" : payment.kind;
      trade.basis.push(proof);
    } else {
      lacks("payment", proof === "read-failed" ? proof : "not-recorded");
    }
  } else if (
    !unavailable &&
    !receipt &&
    sameResult &&
    (rejected ||
      (publicExchange &&
        ["failed", "rejected"].includes(row.requestState ?? "")))
  ) {
    trade.settlement = "not-committed";
    trade.payment = "not-applied";
    trade.destination = "not-applicable";
    if (
      !trade.basis.includes(
        row.sender ? "application-decision" : "receipt-decision",
      ) &&
      !publicExchange
    )
      trade.basis.push(
        row.sender ? "application-decision" : "receipt-decision",
      );
  } else if (
    !unavailable &&
    !receipt &&
    sameResult &&
    trade.approval === "pending"
  ) {
    trade.settlement = "pending";
    trade.payment = "not-applied";
    trade.destination = "not-applicable";
  } else {
    lacks("settlement", unavailable ? "read-failed" : "not-recorded");
  }
  return { trade, missing };
}

export function changingTrade() {
  const trade: Trade = {
    approval: "unknown",
    settlement: "unknown",
    payment: "unknown",
    destination: "unknown",
    basis: [],
  };
  return {
    trade,
    missing: [
      { item: "trade", reason: "changing" },
    ] satisfies Report["missing"],
  };
}
