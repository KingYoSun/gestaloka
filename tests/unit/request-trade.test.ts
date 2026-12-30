import { Operation, type Change } from "@gestaloka/contracts";
import type pg from "pg";
import { expect, test, vi } from "vitest";
import { readPlayRequest } from "../../packages/server/src/runtime/play-request.js";
import {
  judgeTrade,
  type TradeRow,
} from "../../packages/server/src/runtime/request-trade.js";
import type { ReadWithin } from "../../packages/server/src/runtime/observation.js";
import type {
  Receipt,
  WorldStore,
} from "../../packages/server/src/world/store.js";

const uid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [request, buyer, seller, storage, source, receiver, ended, cloth, world] =
  [
    uid(1),
    uid(2),
    uid(3),
    uid(4),
    uid(5),
    uid(6),
    uid(7),
    uid(8),
    uid(9),
  ] as const;
const at = "2026-12-31T00:00:00.000Z";
const coin = (id: string, count: number) => ({
  kind: "existence" as const,
  id,
  count,
  text: "架空の青石",
});
const stock = (
  owner: string,
  target: string,
  id = uid(21),
): Change["edges"][number] => ({
  id,
  kind: "has",
  source: owner,
  target,
  period: { from: 0 },
});
const row: TradeRow = {
  command: "exchange",
  actor: buyer,
  requestState: "accepted",
  requestCommit: request,
  requestItems: null,
  offer: { sellerId: seller, storageId: storage, paymentCount: 3 },
  sender: null,
  approved: false,
  applicationState: null,
  applicationCommit: null,
  applicationItems: null,
  tradeTerms: null,
  seriesTerms: null,
  outcome: null,
  code: null,
  message: null,
  decisionActor: null,
  decision: null,
  received: null,
};
const receipt = (changes: Partial<Change> = {}): Receipt => ({
  commitId: request,
  runId: request,
  at: 0,
  committedAt: at,
  changes: { edges: [], endEdges: [], nodes: [], revisions: [], ...changes },
  versions: {
    [`source:${source}`]: { before: 6, after: 7 },
    [`source:${receiver}`]: { before: 10, after: 11 },
    [`node:${source}`]: { before: 2, after: 3 },
    [`node:${receiver}`]: { before: 3, after: 4 },
  },
});
const within: ReadWithin = (read) => read({});
const store = () => {
  const before: Awaited<ReturnType<WorldStore["itemVersions"]>>["before"] =
    new Map([
      [source, coin(source, 3)],
      [receiver, coin(receiver, 7)],
    ]);
  const holders = new Map<string, string>([[receiver, storage]]);
  return {
    before,
    holders,
    edges: vi.fn(async () => new Map([[ended, stock(buyer, source, ended)]])),
    itemsBefore: vi.fn(async () => before),
    itemVersions: vi.fn<WorldStore["itemVersions"]>(async (_world, items) => ({
      before: new Map(
        items.flatMap(({ id, version, source }) => {
          const item = before.get(id);
          return item && (version !== null || source !== null)
            ? [[id, item]]
            : [];
        }),
      ),
      holders: new Map(
        items.flatMap(({ id, holderSource }) => {
          const holder = holders.get(id);
          return holder && holderSource !== undefined ? [[id, holder]] : [];
        }),
      ),
    })),
  };
};
const moved = (to: string) =>
  receipt({
    nodes: [coin(receiver, 3)],
    edges: [
      {
        ...stock(to, receiver),
        splitDescription: { source, originEdge: ended },
      },
    ],
    endEdges: [ended],
  });
const merged = receipt({ revisions: [coin(receiver, 10)], endEdges: [ended] });
const conversation = {
  ...row,
  command: "offer-exchange",
  actor: seller,
  offer: null,
  requestState: "receiving",
  requestCommit: null,
  outcome: "accepted",
  decisionActor: buyer,
  decision: "受領を承認する",
  received: [
    {
      itemId: cloth,
      label: "架空の布",
      holding: { fromId: seller, toId: buyer },
    },
    {
      itemId: receiver,
      label: "架空の青石",
      count: 3,
      holding: { fromId: buyer, toId: seller },
    },
  ],
} satisfies TradeRow;

test.each([
  { outcome: "rejected", decision: "受領を承認する", expected: "approved" },
  { outcome: "rejected", decision: "受領を拒否する", expected: "declined" },
  { applicationState: "changed", sender: seller, expected: "approved" },
])(
  "承認と不成立は受領の記録に従う $expected",
  async ({ expected, ...change }) => {
    const read = store();
    const result = await judgeTrade(
      read,
      world,
      request,
      {
        ...conversation,
        received: null,
        outcome: null,
        decision: null,
        ...change,
      },
      undefined,
      within,
      false,
    );
    expect(result.trade).toMatchObject({
      approval: expected,
      settlement: "not-committed",
      payment: "not-applied",
    });
    expect(result.missing).toEqual([]);
    expect(read.edges).not.toHaveBeenCalled();
  },
);

test.each([
  { input: row, holder: storage, destination: "storage" },
  { input: conversation, holder: seller, destination: "seller" },
])(
  "新しい束を同じ確定に結び付ける $destination",
  async ({ input, holder, destination }) => {
    const { trade, missing } = await judgeTrade(
      store(),
      world,
      request,
      input,
      moved(holder),
      within,
      false,
    );
    expect(trade).toMatchObject({
      settlement: "committed",
      payment: "transferred",
      destination,
    });
    expect(trade.basis).toContain("holding-change");
    expect(missing).toEqual([]);
    expect(JSON.stringify(trade)).not.toMatch(/青石|架空|00000000|"3"/);
  },
);

test.each([
  { input: row, holder: storage, destination: "storage" },
  { input: conversation, holder: seller, destination: "seller" },
])(
  "束への合流は数量差と当時の所持先を照合する $destination",
  async ({ input, holder, destination }) => {
    const read = store();
    read.holders.set(receiver, holder);
    const result = await judgeTrade(
      read,
      world,
      request,
      input,
      merged,
      within,
      false,
    );
    expect(result.trade).toMatchObject({
      settlement: "committed",
      payment: "transferred",
      destination,
    });
    expect(result.trade.basis).toContain("stack-increase");
    expect(read.itemVersions).toHaveBeenCalledWith(
      world,
      [
        { id: receiver, version: 3, source: null, holderSource: 11 },
        { id: source, version: null, source: 7 },
      ],
      {},
    );
  },
);

test.each(["holder", "amount", "version", "ended", "extra-source"])(
  "不完全な合流は成立だけを確定する %s",
  async (missing) => {
    const read = store();
    const control = structuredClone(merged);
    if (missing === "holder") read.holders.delete(receiver);
    if (missing === "amount") read.before.set(receiver, coin(receiver, 8));
    if (missing === "version") delete control.versions![`node:${receiver}`];
    if (missing === "ended") read.edges.mockResolvedValue(new Map());
    if (missing === "extra-source") {
      const extra = uid(99);
      control.changes.revisions.push(coin(extra, 1));
    }
    const result = await judgeTrade(
      read,
      world,
      request,
      row,
      control,
      within,
      false,
    );
    if (missing === "version") {
      expect(read.itemVersions.mock.calls[0]?.[1]).toContainEqual({
        id: receiver,
        version: null,
        source: null,
        holderSource: 11,
      });
    }
    expect(result.trade).toMatchObject({ settlement: "committed" });
    expect(result.missing).toContainEqual({
      item: "trade.payment",
      reason: "not-recorded",
    });
  },
);

test("代価の消費は、記録された消費と確定差分が一致した場合に示す", async () => {
  const input = {
    ...conversation,
    received: [
      conversation.received[0],
      { itemId: source, label: "架空の青石", count: 3, consumed: true },
    ],
  };
  const read = store();
  const spent = receipt({ endEdges: [ended] });
  expect(
    (await judgeTrade(read, world, request, input, spent, within, false)).trade,
  ).toMatchObject({ payment: "consumed", destination: "consumed" });
  expect(
    (
      await judgeTrade(
        read,
        world,
        request,
        input,
        moved(storage),
        within,
        false,
      )
    ).trade,
  ).toMatchObject({ payment: "unknown", destination: "unknown" });
});

test("贈与や、代価を指定しない双方向の受け渡しを売買として扱わない", async () => {
  const input = {
    ...conversation,
    command: "update",
    received: conversation.received,
  };
  expect(
    (
      await judgeTrade(
        store(),
        world,
        request,
        input,
        moved(seller),
        within,
        false,
      )
    ).trade,
  ).toMatchObject({ settlement: "not-applicable", payment: "not-applicable" });
});

test("系列交換の新しい代価の束には分割元のIDがなくても両側の数量差を照合する", async () => {
  const seriesId = uid(22);
  const input = {
    ...conversation,
    command: "update",
    sender: seller,
    seriesTerms: {
      from: buyer,
      to: seller,
      label: "架空の青石",
      count: 3,
      seriesId,
    },
    applicationState: "accepted",
    applicationCommit: request,
  };
  const read = store();
  read.before.set(source, { ...coin(source, 3), seriesId });
  const control = receipt({
    nodes: [{ ...coin(receiver, 3), seriesId }],
    edges: [stock(seller, receiver)],
    endEdges: [ended],
  });
  expect(
    (await judgeTrade(read, world, request, input, control, within, false))
      .trade,
  ).toMatchObject({
    approval: "approved",
    payment: "transferred",
    destination: "seller",
  });
  expect(
    (await judgeTrade(read, world, request, row, control, within, false)).trade,
  ).toMatchObject({ payment: "unknown", destination: "unknown" });
});

test("同時刻の別確定、結果の別確定、読取失敗は区別する", async () => {
  const read = store();
  for (const [input, control] of [
    [row, { ...moved(storage), commitId: uid(99) }],
    [{ ...row, requestCommit: uid(99) }, moved(storage)],
  ] as const) {
    expect(
      (await judgeTrade(read, world, request, input, control, within, false))
        .trade,
    ).toMatchObject({ settlement: "unknown", payment: "unknown" });
  }
  expect(read.edges).not.toHaveBeenCalled();
  expect(
    (await judgeTrade(read, world, request, row, undefined, within, true))
      .missing,
  ).toContainEqual({ item: "trade.settlement", reason: "read-failed" });
  expect(
    (
      await judgeTrade(
        read,
        world,
        request,
        row,
        moved(storage),
        async () => undefined,
        false,
      )
    ).missing,
  ).toContainEqual({ item: "trade.payment", reason: "read-failed" });
});

test("任意指定でだけ記録を照合し、前後で変わった取引は確定しない", async () => {
  const input = {
    operation: "playRequests.read" as const,
    worldId: world,
    id: request,
  };
  expect(Operation.parse(input)).toEqual(input);
  expect(Operation.parse({ ...input, trade: true })).toEqual({
    ...input,
    trade: true,
  });
  expect(Operation.safeParse({ ...input, trade: false }).success).toBe(false);
  const req = {
    ...row,
    id: request,
    actor_id: buyer,
    received_at: new Date(at),
    state: "accepted",
    recovered: false,
    commit_id: request,
    spent: null,
    charged: 0,
    success: null,
    reviewed: null,
    rolled: false,
    selected: -1,
    arrival: false,
    deposit: null,
    advanced: null,
    withdrawn: null,
    say: false,
    appearance: null,
    provision: null,
  };
  let reads = 0;
  let change = false;
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes("AS locked")
      ? [{ locked: false }]
      : sql.includes('AS "requestState"')
        ? [{ ...row, offer: change && ++reads === 2 ? null : row.offer }]
        : sql.includes("AS recovered")
          ? [req]
          : [],
  }));
  const pool = {
    connect: async () =>
      ({ query, release: () => {} }) as unknown as pg.PoolClient,
  };
  const graph = {
    ...store(),
    receipts: async () => [moved(storage)],
    heldItems: async () => [],
  };
  const source = { graph: world, observedAt: at, within };
  const original = await readPlayRequest(pool, graph, world, request, source);
  expect(original).not.toHaveProperty("trade");
  expect(
    query.mock.calls.some(([sql]) => sql.includes('AS "requestState"')),
  ).toBe(false);
  const enabled = await readPlayRequest(pool, graph, world, request, source, {
    trade: true,
  });
  const { trade, ...rest } = enabled;
  expect(trade?.destination).toBe("storage");
  expect(rest).toEqual(original);
  change = true;
  const changed = await readPlayRequest(pool, graph, world, request, source, {
    trade: true,
  });
  expect(changed.trade).toMatchObject({
    settlement: "unknown",
    destination: "unknown",
  });
  expect(changed.completeness).toBe("partial");
  expect(changed.missing).toContainEqual({ item: "trade", reason: "changing" });
});

test("世界が違って要求が見つからない場合は売買もグラフも読まない", async () => {
  const query = vi.fn<(sql: string) => Promise<{ rows: never[] }>>(
    async () => ({ rows: [] }),
  );
  const pool = {
    connect: async () =>
      ({ query, release: () => {} }) as unknown as pg.PoolClient,
  };
  const graph = {
    ...store(),
    receipts: vi.fn(async () => []),
    heldItems: async () => [],
  };
  await expect(
    readPlayRequest(
      pool,
      graph,
      uid(99),
      request,
      { graph: world, observedAt: at, within },
      { trade: true },
    ),
  ).rejects.toMatchObject({ code: "PLAY_REQUEST_NOT_FOUND", status: 404 });
  expect(graph.receipts).not.toHaveBeenCalled();
  expect(
    query.mock.calls.some(([sql]) => sql.includes('AS "requestState"')),
  ).toBe(false);
});
