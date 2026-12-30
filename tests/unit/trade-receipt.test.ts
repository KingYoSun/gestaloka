import type pg from "pg";
import { expect, test, vi } from "vitest";
import { readTradeReceipt } from "../../packages/server/src/runtime/trade-receipt.js";
import {
  exchangeMessage,
  offeredBySeller,
} from "../../packages/server/src/runtime/exchange-notice.js";
import type { WorldStore } from "../../packages/server/src/world/store.js";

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
  const receipt = vi.fn(async () => ({ committedAt: at, at: Date.parse(at) }));
  const node = vi.fn(async () => ({ text: "相手の名前" }));
  const store = { receipt, context: () => ({ node }) } as unknown as WorldStore;
  return { query, pool, receipt, store };
}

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

test("成立時の売り手の記録は、出品と交換の両方を照合する", async () => {
  const { query, pool, store } = fixture(
    { rows: [settled] },
    { rows: [{ ...standing, assigned: true, current: false, proven: false }] },
    { rows: [{}], rowCount: 1 },
    { rows: [{ active: true }] },
  );
  expect(
    await readTradeReceipt(pool, store, { ...scope, actor: "seller" }),
  ).toMatchObject({
    role: "seller",
  });
  expect(query.mock.calls[2]?.[1]).toEqual([
    scope.world,
    "seller",
    scope.user,
    scope.id,
    offer.id,
  ]);
});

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

test("担当のない売り手でも権限の帰属が一意でない場合は新規の専用通知を作らない", async () => {
  const { pool } = fixture(
    { rows: [] },
    { rows: [] },
    { rows: [{ ...standing, exclusiveGrant: false }] },
  );
  expect(await offeredBySeller(pool, scope.world, offer, false)).toBe(false);
});

test.each([
  { restored: false, expected: true },
  { restored: true, expected: false },
])(
  "担当がある売り手の通知は確定前に本人を確認する（復旧: $restored）",
  async ({ restored, expected }) => {
    const { pool } = fixture(
      { rows: [] },
      { rows: [] },
      { rows: [{ ...standing, assigned: true }] },
    );
    expect(await offeredBySeller(pool, scope.world, offer, restored)).toBe(
      expected,
    );
  },
);
