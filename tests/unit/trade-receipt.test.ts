import type pg from "pg";
import { expect, test, vi } from "vitest";
import {
  readSettledTrades,
  readTradeReceipt,
  recoveredTradeItems,
  settledTrade,
} from "../../packages/server/src/runtime/trade-receipt.js";
import {
  lockInstantPurchaseSellerAccess,
  tradeAlreadySettled,
  tradeAssignmentSubject,
  verifiedConversationApplicantQuery,
} from "../../packages/server/src/runtime/trade-party.js";
import { exchangeMessage } from "../../packages/server/src/runtime/exchange-notice.js";
import { derivedId } from "../../packages/server/src/world/model.js";
import type {
  Receipt,
  WorldStore,
} from "../../packages/server/src/world/store.js";

const scope = {
  world: "world",
  graph: "graph",
  actor: "buyer",
  user: "account",
  id: "purchase",
};
const at = "2030-01-01T00:00:00.000Z";
const offer = {
  id: "offer",
  itemId: "item",
  sellerId: "seller",
  storageId: "storage",
  itemLabel: "青布",
  count: 2,
  paymentLabel: "銀貨",
  paymentCount: 6,
  paymentSeriesId: "silver",
  text: "青布を売る",
};
const settled = {
  command: "exchange",
  actor_id: "buyer",
  offer,
  offer_id: offer.id,
  result: { state: "accepted", message: exchangeMessage(offer) },
};
const standing = {
  userId: "account",
  current: true,
  exclusiveGrant: true,
  proven: true,
  assigned: false,
};

function fixture(...results: { rows: object[]; rowCount?: number }[]) {
  const query = vi.fn<
    (
      sql: string,
      values: unknown[],
    ) => Promise<{ rows: object[]; rowCount?: number }>
  >(async () => {
    const result = results.shift();
    if (!result) throw new Error("unexpected query");
    return result;
  });
  const pool = { query } as unknown as pg.Pool;
  const receipt = vi.fn(async () => ({
    commitId: scope.id,
    committedAt: at,
    at: Date.parse(at),
  }));
  const node = vi.fn(async () => ({ text: "相手の名前" }));
  const store = { receipt, context: () => ({ node }) } as unknown as WorldStore;
  return { query, pool, receipt, store };
}

test("即時購入は成立時と現在で異なる登録を使う売り手本人も読める", async () => {
  const purchase = {
    command: "demand",
    actor_id: "buyer",
    hasInstantPurchaseSeller: true,
    result: {
      state: "accepted",
      commitId: scope.id,
      items: [
        {
          label: "青布",
          count: 2,
          holding: { fromId: "seller", toId: "buyer" },
        },
        {
          label: "銀貨",
          count: 6,
          holding: { fromId: "buyer", toId: "seller" },
        },
      ],
    },
  };
  const seller = { ...scope, actor: "seller" };
  const allowed = fixture(
    { rows: [purchase] },
    { rows: [{}], rowCount: 1 },
    { rows: [{ active: true }] },
  );
  expect(
    await readTradeReceipt(allowed.pool, allowed.store, seller),
  ).toMatchObject({
    role: "seller",
    items: [{ label: "青布", count: 2 }],
    payment: [{ label: "銀貨", count: 6 }],
  });
  const [sql, params] = allowed.query.mock.calls[1]!;
  expect(sql).toContain("a.id=r.instant_purchase_seller_access_id");
  expect(sql).toContain("s.id=a.subject_id AND s.user_id=$4");
  expect(sql).toContain(
    "current_subject.user_id=$4 AND current_subject.active",
  );
  expect(sql).toContain(
    "n.controller='bot' AND n.user_id=$4 AND current_subject.id=$5",
  );
  expect(sql).not.toContain("AND s.id=$5");
  expect(params).toEqual([
    scope.id,
    scope.world,
    "seller",
    scope.user,
    tradeAssignmentSubject(scope.world, "seller", scope.user),
  ]);

  for (const invalid of [
    { commitId: "other", committedAt: at },
    { commitId: scope.id, committedAt: "0000-01-01T00:00:00.000Z" },
  ]) {
    const unconfirmed = fixture({ rows: [purchase] });
    unconfirmed.receipt.mockResolvedValue({ ...invalid, at: Date.parse(at) });
    const lookup = readTradeReceipt(
      unconfirmed.pool,
      unconfirmed.store,
      seller,
    );
    if (invalid.commitId === scope.id) await expect(lookup).rejects.toThrow();
    else await expect(lookup).resolves.toBeUndefined();
    expect(unconfirmed.query).toHaveBeenCalledTimes(1);
  }

  const changed = fixture(
    { rows: [purchase] },
    { rows: [], rowCount: 0 },
    { rows: [] },
    { rows: [], rowCount: 0 },
  );
  expect(
    await readTradeReceipt(changed.pool, changed.store, {
      ...seller,
      user: "successor",
    }),
  ).toBeUndefined();

  const old = fixture(
    { rows: [{ ...purchase, hasInstantPurchaseSeller: false }] },
    { rows: [] },
    { rows: [], rowCount: 0 },
  );
  expect(await readTradeReceipt(old.pool, old.store, seller)).toBeUndefined();
  expect(
    old.query.mock.calls.some(([statement]) =>
      statement.includes("a.id=r.instant_purchase_seller_access_id"),
    ),
  ).toBe(false);
});

test("通知一覧の申し出人は単件と同じ担当用登録をページでまとめて照合する", async () => {
  const seller = { ...scope, actor: "seller" };
  const ids = [scope.id, "other-purchase"];
  const rows = ids.map((id) => ({
    id,
    command: "say",
    actor_id: seller.actor,
    share: { trade: {} },
    settled: [
      { label: "青布", count: 2, holding: { fromId: "seller", toId: "buyer" } },
      { label: "銀貨", count: 6, holding: { fromId: "buyer", toId: "seller" } },
    ],
  }));
  const { pool, query } = fixture(
    { rows },
    {
      rows: [
        { id: ids[0], mine: true },
        { id: ids[1], mine: false },
      ],
    },
  );
  const receipts = vi.fn(async () =>
    ids.map((commitId) => ({ commitId, committedAt: at }) as Receipt),
  );
  const failed = vi.fn();
  const notices = await readSettledTrades(
    pool,
    { receipts },
    seller,
    ids,
    failed,
  );
  expect([...notices.keys()]).toEqual([scope.id]);
  expect(notices.get(scope.id)).toMatchObject({ role: "seller" });
  expect(failed).not.toHaveBeenCalled();
  expect(receipts).toHaveBeenCalledOnce();
  expect(query).toHaveBeenCalledTimes(2);
  const [sql, params] = query.mock.calls[1]!;
  expect(sql).toContain("FROM unnest(");
  expect(sql).toContain(
    verifiedConversationApplicantQuery("q.id::uuid", "$1", "$2", "$3", "$8"),
  );
  expect(params[5]).toEqual([true, true]);
  expect(params[7]).toBe(
    tradeAssignmentSubject(scope.world, "seller", scope.user),
  );
});

test("即時購入の参照には一意の操作権限と現在の担当が必要", async () => {
  const registration = { id: "access", user_id: scope.user };
  const eligible = { rows: [{}], rowCount: 1 };
  const regular = fixture(
    { rows: [] },
    { rows: [] },
    { rows: [registration] },
    eligible,
    { rows: [registration] },
  );
  expect(
    await lockInstantPurchaseSellerAccess(regular.pool, scope.world, "seller"),
  ).toBe("access");
  expect(regular.query.mock.calls[4]?.[0]).toContain("FOR KEY SHARE OF a");

  const external = {
    controller: "bot",
    user_id: scope.user,
    assignment_id: "assignment",
  };
  for (const rowCount of [0, 1]) {
    const assigned = fixture(
      { rows: [] },
      { rows: [external] },
      { rows: [registration] },
      eligible,
      { rows: [registration] },
      { rows: [], rowCount },
    );
    expect(
      await lockInstantPurchaseSellerAccess(
        assigned.pool,
        scope.world,
        "seller",
      ),
    ).toBe(rowCount ? "access" : undefined);
    expect(assigned.query.mock.calls[2]?.[1]).toEqual([
      scope.world,
      "seller",
      scope.user,
      tradeAssignmentSubject(scope.world, "seller", scope.user),
    ]);
    expect(assigned.query.mock.calls[5]?.[1]).toEqual([
      scope.world,
      "seller",
      scope.user,
      external.assignment_id,
    ]);
  }
  const server = fixture(
    { rows: [] },
    { rows: [{ ...external, controller: "server" }] },
  );
  expect(
    await lockInstantPurchaseSellerAccess(server.pool, scope.world, "seller"),
  ).toBeUndefined();

  for (const registrations of [
    [{ ...registration, user_id: null }],
    [registration, { id: "other", user_id: null }],
  ]) {
    const unproven = fixture(
      { rows: [] },
      { rows: [] },
      { rows: registrations },
    );
    expect(
      await lockInstantPurchaseSellerAccess(
        unproven.pool,
        scope.world,
        "seller",
      ),
    ).toBeUndefined();
  }
});

test.each(["buyer", "seller"] as const)(
  "公開交換の%sは同じ品と代価を確認できる",
  async (actor) => {
    const { query, pool, store } = fixture(
      { rows: [settled] },
      { rows: [standing] },
      { rows: [{ active: true }] },
    );
    expect(await readTradeReceipt(pool, store, { ...scope, actor })).toEqual({
      at,
      role: actor,
      counterpart: "相手の名前",
      items: [{ label: "青布", count: 2 }],
      payment: [{ label: "銀貨", count: 6 }],
      unitPrice: "銀貨×3",
    });
    expect(
      query.mock.calls.find(([, values]) => values.length === 3)?.[1],
    ).toEqual([actor === "buyer" ? scope.id : offer.id, scope.world, actor]);
  },
);

test("自動購入の復旧は確定と売り出しを照合した売り手に明細を返す", async () => {
  const recovered = {
    ...settled,
    result: {
      state: "accepted",
      ...tradeAlreadySettled,
      commitId: scope.id,
      offerId: offer.id,
    },
  };
  const { pool, query, store } = fixture(
    { rows: [recovered] },
    { rows: [standing] },
    { rows: [{ active: true }] },
  );
  expect(
    await readTradeReceipt(pool, store, { ...scope, actor: "seller" }),
  ).toMatchObject({
    role: "seller",
    items: [{ label: "青布", count: 2 }],
    payment: [{ label: "銀貨", count: 6 }],
  });
  expect(query.mock.calls[1]?.[1]).toEqual([offer.id, scope.world, "seller"]);

  const noStanding = fixture({ rows: [recovered] }, { rows: [] }, { rows: [] });
  expect(
    await readTradeReceipt(noStanding.pool, noStanding.store, scope),
  ).toBeUndefined();
  const noConfirmation = fixture({ rows: [recovered] });
  expect(
    await settledTrade(noConfirmation.pool, scope.world, scope.id),
  ).toBeUndefined();
  const wrongCommit = fixture({ rows: [recovered] });
  wrongCommit.receipt.mockResolvedValueOnce({
    commitId: "other",
    committedAt: at,
    at: Date.parse(at),
  });
  expect(
    await readTradeReceipt(wrongCommit.pool, wrongCommit.store, {
      ...scope,
      actor: "seller",
    }),
  ).toBeUndefined();
  const wrongOffer = fixture({
    rows: [{ ...recovered, result: { ...recovered.result, offerId: "other" } }],
  });
  expect(
    await readTradeReceipt(wrongOffer.pool, wrongOffer.store, {
      ...scope,
      actor: "seller",
    }),
  ).toBeUndefined();
  expect(wrongOffer.receipt).not.toHaveBeenCalled();
});

test.each([true, false])(
  "担当履歴がある売り手は、成立時の記録で出品を確認できた場合だけ読める（記録: %s）",
  async (recorded) => {
    const { query, pool, store } = fixture(
      { rows: [settled] },
      { rows: [{ ...standing, current: true, proven: false }] },
      { rows: [], rowCount: recorded ? 1 : 0 },
      ...(recorded ? [{ rows: [{ active: true }] }] : []),
    );
    const receipt = await readTradeReceipt(pool, store, {
      ...scope,
      actor: "seller",
    });
    if (recorded) expect(receipt).toMatchObject({ role: "seller" });
    else expect(receipt).toBeUndefined();
    const [sql, params] = query.mock.calls[2]!;
    expect(sql).toContain("r.id=e.source_id");
    expect(params.slice(1)).toEqual([
      scope.world,
      "seller",
      scope.id,
      scope.user,
      offer.id,
    ]);
  },
);

test("要求した利用者が違う照会に明細は出ない", async () => {
  const { pool, store } = fixture(
    { rows: [settled] },
    { rows: [{ ...standing, userId: "another-account" }] },
    { rows: [], rowCount: 0 },
  );
  expect(await readTradeReceipt(pool, store, scope)).toBeUndefined();
});

test.each([true, false])(
  "担当が替わった買い手の照会は成立時に本人を確認した記録で決める（記録: %s）",
  async (recorded) => {
    const { pool, store } = fixture(
      { rows: [settled] },
      {
        rows: [{ ...standing, assigned: true, current: false, proven: false }],
      },
      { rows: [], rowCount: recorded ? 1 : 0 },
      ...(recorded ? [{ rows: [{ active: true }] }] : []),
    );
    const receipt = await readTradeReceipt(pool, store, scope);
    if (recorded) expect(receipt).toMatchObject({ role: "buyer" });
    else expect(receipt).toBeUndefined();
  },
);

test("取引に加わっていない人物には明細が出ない", async () => {
  const { pool, receipt, store } = fixture({ rows: [settled] });
  expect(
    await readTradeReceipt(pool, store, { ...scope, actor: "visitor" }),
  ).toBeUndefined();
  expect(receipt).not.toHaveBeenCalled();
});

test("時間差の売買では成立した申請の承認から買い手を確認する", async () => {
  const goods = {
    label: "青布",
    count: 2,
    holding: { fromId: "seller", toId: "buyer" },
  };
  const payment = {
    label: "銀貨",
    count: 6,
    holding: { fromId: "buyer", toId: "seller" },
  };
  const { pool, store, query } = fixture(
    {
      rows: [
        { actor_id: "seller", share: { trade: {} }, settled: [goods, payment] },
      ],
    },
    { rows: [{ id: "approval" }] },
    { rows: [standing] },
    { rows: [{ active: true }] },
  );
  expect(await readTradeReceipt(pool, store, scope)).toMatchObject({
    role: "buyer",
    payment: [{ label: "銀貨", count: 6 }],
  });
  expect(query.mock.calls[1]?.[1]).toEqual([
    scope.id,
    scope.world,
    scope.actor,
    at,
  ]);
});

test("成立した受領を売買と判定するには、品と代価が両方向に移っている必要がある", async () => {
  const goods = {
    label: "青布",
    count: 2,
    holding: { fromId: "seller", toId: "buyer" },
  };
  const payment = {
    label: "銀貨",
    count: 6,
    holding: { fromId: "buyer", toId: "seller" },
  };
  const check = (...items: (typeof goods)[]) => {
    const { pool } = fixture({
      rows: [
        {
          command: "send",
          received: { applicationId: scope.id, state: "accepted", items },
        },
      ],
    });
    return settledTrade(pool, scope.world, scope.id);
  };
  expect(await check(goods)).toBeUndefined();
  expect(await check(goods, payment)).toMatchObject({
    buyer: "buyer",
    seller: "seller",
    goods: [{ label: "青布" }],
    payment: [{ label: "銀貨" }],
  });
});

test.each(["approval", "notice", "none"] as const)(
  "提示を受領した買い手には元の要求ではなく受領の根拠を使う（%s）",
  async (evidence) => {
    const items = [
      { label: "青布", count: 2, holding: { fromId: "seller", toId: "buyer" } },
      { label: "銀貨", count: 6, holding: { fromId: "buyer", toId: "seller" } },
    ];
    const { pool, store, query } = fixture(
      {
        rows: [
          {
            command: "demand",
            actor_id: scope.actor,
            result: { state: "receiving" },
            received: { applicationId: scope.id, state: "accepted", items },
          },
        ],
      },
      { rows: evidence === "approval" ? [{ id: "actual-approval" }] : [] },
      evidence === "approval"
        ? { rows: [standing] }
        : { rows: [], rowCount: evidence === "notice" ? 1 : 0 },
      ...(evidence === "none" ? [] : [{ rows: [{ active: true }] }]),
    );
    const response = await readTradeReceipt(pool, store, scope);
    if (evidence === "none") expect(response).toBeUndefined();
    else expect(response).toMatchObject({ role: "buyer" });
    expect(query.mock.calls[1]?.[1]).toEqual([
      scope.id,
      scope.world,
      scope.actor,
      at,
    ]);
    if (evidence === "approval")
      expect(query.mock.calls[2]?.[1]).toEqual([
        "actual-approval",
        scope.world,
        scope.actor,
      ]);
    else {
      expect(query.mock.calls[2]?.[0]).toContain(
        "$6::uuid IS NULL AND r.command='receive'",
      );
      expect(query.mock.calls[2]?.[1].at(-1)).toBeNull();
    }
  },
);

test("確定記録を持つ売買の要求でも、品も代価も移らなければ成立明細はない", async () => {
  const { pool, store, receipt } = fixture({
    rows: [
      {
        command: "demand",
        actor_id: scope.actor,
        result: { state: "accepted", commitId: scope.id },
      },
    ],
  });
  expect(await readTradeReceipt(pool, store, scope)).toBeUndefined();
  expect(receipt).not.toHaveBeenCalled();
});

test("確定後の復旧で返す代価は、申請時の束でなく確定した分割先の束", async () => {
  const goods = { id: "cloth", kind: "existence" as const, text: "青布" };
  const coins = {
    id: "payment",
    kind: "existence" as const,
    text: "銀貨",
    count: 4,
  };
  const receipt: Receipt = {
    commitId: "sale",
    runId: "run",
    at: 1,
    committedAt: at,
    changes: {
      nodes: [coins],
      revisions: [],
      endEdges: ["goods-origin"],
      edges: [
        {
          id: "goods-hold",
          kind: "has",
          source: "buyer",
          target: "cloth",
          period: { from: 1 },
        },
        {
          id: "payment-hold",
          kind: "has",
          source: "seller",
          target: "payment",
          splitDescription: { source: "new-wallet", originEdge: null },
          period: { from: 1 },
        },
      ],
    },
    versions: {
      "source:cloth": { before: 1, after: 2 },
      "source:new-wallet": { before: 7, after: 8 },
    },
  };
  const stable = new Map<string, object>([
    ["cloth", goods],
    [
      "new-wallet",
      { id: "new-wallet", kind: "existence", text: "銀貨", count: 5 },
    ],
  ]);
  const db = {
    edges: async () =>
      new Map([
        ["goods-origin", { kind: "has", source: "seller", target: "cloth" }],
      ]),
    context: () => ({
      holdings: async () => new Map([["new-wallet", { source: "buyer" }]]),
    }),
    itemsBefore: vi.fn<
      (
        graph: string,
        entries: { version: number | null }[],
      ) => Promise<Map<string, object>>
    >(async () => stable),
  };
  const plan = {
    sender: "seller",
    recipients: ["buyer"],
    trade: {
      terms: {
        buyerId: "buyer",
        itemLabel: "青布",
        count: 1,
        paymentLabel: "銀貨",
        paymentCount: 4,
      },
      sources: ["cloth", "old-wallet"],
    },
  };
  const recovered = () =>
    recoveredTradeItems(db as unknown as WorldStore, "graph", receipt, plan);
  expect(await recovered()).toEqual([
    {
      itemId: "cloth",
      label: "青布",
      holding: { fromId: "seller", toId: "buyer" },
    },
    {
      itemId: "payment",
      label: "銀貨",
      count: 4,
      holding: { fromId: "buyer", toId: "seller" },
    },
  ]);
  stable.delete("new-wallet");
  expect(await recovered()).toEqual([]);

  const wallet = {
    id: "new-wallet",
    kind: "existence" as const,
    text: "銀貨",
    count: 5,
  };
  const till = {
    id: "seller-wallet",
    kind: "existence" as const,
    text: "銀貨",
    count: 104,
  };
  const merged: Receipt = {
    ...receipt,
    changes: {
      ...receipt.changes,
      nodes: [],
      revisions: [wallet, till],
      edges: [receipt.changes.edges[0]!],
    },
    versions: {
      ...receipt.versions,
      "node:new-wallet": { before: 2, after: 3 },
      "node:seller-wallet": { before: 8, after: 9 },
      "source:seller-wallet": { before: 9, after: 10 },
    },
  };
  stable.set(wallet.id, wallet);
  stable.set(till.id, till);
  const earlier = new Map([
    [wallet.id, { ...wallet, count: 9 }],
    [till.id, { ...till, count: 100 }],
  ]);
  db.itemsBefore.mockImplementation(async (...[, entries]) =>
    entries.some(({ version }) => version !== null) ? earlier : stable,
  );
  db.context = () => ({
    holdings: async () =>
      new Map([
        [wallet.id, { source: "buyer" }],
        [till.id, { source: "seller" }],
      ]),
  });
  const recoverMerged = () =>
    recoveredTradeItems(db as unknown as WorldStore, "graph", merged, plan);
  expect(await recoverMerged()).toContainEqual({
    itemId: till.id,
    label: "銀貨",
    count: 4,
    holding: { fromId: "buyer", toId: "seller" },
  });
  earlier.set(wallet.id, { ...wallet, count: 7 });
  expect(await recoverMerged()).toEqual([]);
});

test("系列品の復旧は指定の現物と代価を確認し、保管先を売り手と数えない", async () => {
  const society = "storage";
  const stack = {
    id: "wallet",
    kind: "existence" as const,
    text: "銀貨",
    count: 5,
    seriesId: "silver",
  };
  const goods = { id: "good", kind: "existence" as const, text: "青布" };
  const paymentId = derivedId("sale:1:wallet:part");
  const plan = {
    sender: "seller",
    recipients: ["buyer"],
    seriesExchange: {
      given: { item: goods.id, from: society, to: "buyer" },
      payment: {
        from: "buyer",
        to: "seller",
        label: "銀貨",
        count: 4,
        seriesId: "silver",
        basis: "代価",
      },
    },
  };
  const commit: Receipt = {
    runId: "run",
    commitId: "sale",
    at: 1,
    committedAt: at,
    changes: {
      nodes: [{ ...stack, id: paymentId, count: 4 }],
      revisions: [stack],
      endEdges: ["storage-hold"],
      edges: [
        {
          kind: "has",
          id: "goods-hold",
          source: "buyer",
          target: goods.id,
          period: { from: 1 },
        },
        {
          kind: "has",
          id: derivedId("sale:1:wallet:hold"),
          source: "seller",
          target: paymentId,
          period: { from: 1 },
        },
      ],
    },
    versions: {
      "source:good": { before: 1, after: 2 },
      "source:wallet": { before: 1, after: 2 },
    },
  };
  const stable = new Map<string, object>([
    [goods.id, goods],
    [stack.id, stack],
  ]);
  const graph = {
    context: () => ({
      holdings: async () => new Map([["wallet", { source: "buyer" }]]),
    }),
    edges: async () =>
      new Map([
        ["storage-hold", { kind: "has", source: society, target: goods.id }],
      ]),
    itemsBefore: async () => stable,
  } as unknown as WorldStore;
  const recovered = await recoveredTradeItems(graph, "graph", commit, plan);
  expect(recovered).toEqual([
    {
      itemId: goods.id,
      label: "青布",
      holding: { fromId: "seller", toId: "buyer" },
    },
    {
      itemId: paymentId,
      label: "銀貨",
      count: 4,
      holding: { fromId: "buyer", toId: "seller" },
    },
  ]);
  const { pool } = fixture({
    rows: [
      {
        actor_id: "seller",
        share: { seriesExchange: plan.seriesExchange },
        settled: recovered,
      },
    ],
  });
  expect(await settledTrade(pool, "world", "sale")).toMatchObject({
    buyer: "buyer",
    seller: "seller",
    payment: [{ itemId: paymentId, from: "buyer", to: "seller", count: 4 }],
  });
  expect(
    await recoveredTradeItems(graph, "graph", commit, {
      ...plan,
      seriesExchange: {
        ...plan.seriesExchange,
        given: { ...plan.seriesExchange.given, item: "other-good" },
      },
    }),
  ).toEqual([]);
  stable.delete(stack.id);
  expect(await recoveredTradeItems(graph, "graph", commit, plan)).toEqual([]);
});
