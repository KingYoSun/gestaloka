import type pg from "pg";
import { expect, test, vi } from "vitest";
import { NpcOrchestrator } from "../../packages/server/src/runtime/npc-orchestrator.js";

const id = (n: string) => `00000000-0000-4000-8000-00000000000${n}`;
const seller = id("1"),
  buyer = id("2"),
  world = id("3"),
  receipt = id("4");
const goods = {
  itemId: id("5"),
  label: "青布",
  count: 2,
  holding: { fromId: seller, toId: buyer },
};
const price = {
  itemId: id("6"),
  label: "銀貨",
  count: 4,
  holding: { fromId: buyer, toId: seller },
};
const order = {
  id: id("7"),
  actor_id: seller,
  world_id: world,
  counterpart_id: buyer,
  purpose: "青布を用意する",
  proof: { kind: "item", label: goods.label, count: 2, toId: buyer },
  order_record: { receipt: { requestId: receipt, outcome: "pending" } },
};

test.each([true, false])(
  "復旧した品が裏付けられたときだけ注文を完了する（%s）",
  async (verified) => {
    const db = {
      query: vi.fn<
        (sql: string, args: unknown[]) => Promise<{ rows: object[] }>
      >(async (sql) => ({
        rows: sql.includes("RETURNING *") ? [order] : [],
      })),
    };
    await NpcOrchestrator.event(
      db as unknown as Pick<pg.Pool, "query">,
      world,
      "receipt",
      receipt,
      { outcome: "accepted" },
      [seller, buyer],
      verified ? [goods, price] : [],
    );
    expect(
      db.query.mock.calls.find(([sql]) =>
        sql.includes("SET order_record="),
      )?.[1],
    ).toEqual([
      order.id,
      {
        receipt: {
          requestId: receipt,
          outcome: "accepted",
          ...(verified ? { itemId: goods.itemId } : {}),
        },
      },
      verified,
    ]);
    const memory = db.query.mock.calls.find(([sql]) =>
      sql.startsWith("INSERT INTO npc_memory"),
    );
    if (verified)
      expect(memory?.[1]).toContain(
        "「注文」は完了しました。品と代価の受け取りが確定しました。",
      );
    else expect(memory).toBeUndefined();
    const stored = JSON.stringify(db.query.mock.calls);
    for (const value of [goods.label, price.label, price.itemId])
      expect(stored).not.toContain(value);
  },
);

test("申請に結び付かない注文は同じ組と品の分割を合計し、最も古い注文を閉じる", async () => {
  const db = {
    query: vi.fn<(sql: string, args: unknown[]) => Promise<{ rows: object[] }>>(
      async (sql) => ({
        rows: sql.includes("LIMIT 1 FOR UPDATE") ? [order] : [],
      }),
    ),
  };
  await NpcOrchestrator.event(
    db as unknown as Pick<pg.Pool, "query">,
    world,
    "receipt",
    receipt,
    { outcome: "accepted" },
    [seller, buyer],
    [
      { ...goods, count: 1 },
      { ...goods, count: 1, itemId: id("8") },
    ],
  );
  const matched = db.query.mock.calls.filter(([sql]) =>
    sql.includes("LIMIT 1 FOR UPDATE"),
  );
  expect(matched).toHaveLength(1);
  expect(matched[0]?.[1]).toEqual([
    world,
    seller,
    buyer,
    goods.label,
    2,
    {
      kind: "receipt",
      id: receipt,
      outcome: "accepted",
    },
  ]);
  expect(
    db.query.mock.calls.find(([sql]) => sql.includes("SET order_record="))?.[1],
  ).toEqual([
    order.id,
    {
      receipt: {
        requestId: receipt,
        outcome: "accepted",
        itemId: goods.itemId,
      },
    },
    true,
  ]);
  const memory = db.query.mock.calls.find(([sql]) =>
    sql.startsWith("INSERT INTO npc_memory"),
  );
  expect(memory?.[1]).toContain(
    "「注文」は完了しました。品の受け取りが確定しました。",
  );
});
