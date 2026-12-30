import { describe, expect, it, vi } from "vitest";
import { BotPlay } from "../../packages/server/src/runtime/bot-play.js";
import type { WorldConstruction } from "../../packages/server/src/runtime/construction.js";
import {
  historyPurchasesWithoutRequest,
  historyTradeIds,
  recordedInstantTradeRecipient,
  tradeHistoryView,
} from "../../packages/server/src/runtime/trade-history.js";

const trade = "00000000-0000-4000-8000-000000000001";
const gift = "00000000-0000-4000-8000-000000000002";
const purchase = "00000000-0000-4000-8000-000000000003";

describe("trade history as seen by a viewer", () => {
  it("keeps page order, speech, and snapshots while hiding only the linked trade", () => {
    const receipt = {
      id: "5",
      payload: {
        receiptResult: {
          applicationId: trade,
          outcome: "accepted",
          turn: 5,
          at: "time",
          message: "青石4個と銅貨10枚が移りました",
          items: ["明細"],
        },
      },
    };
    const actions = {
      id: "6",
      payload: {
        entries: [
          {
            input: "青石を銅貨で譲ります",
            applicationId: trade,
            result: {
              state: "accepted",
              items: [{ itemId: "stone", count: 4 }],
              message: "青石を移しました",
            },
          },
          {
            input: "受領を承認",
            result: {
              state: "confirmed",
              application: { applicationId: trade, state: "confirmed" },
              items: ["銅貨"],
            },
          },
          {
            input: "贈り物",
            result: { state: "accepted", applicationId: gift, items: ["手紙"] },
          },
        ],
      },
    };
    const original = {
      entries: [actions],
      before: "5",
      nextCursor: "6",
      result: { entries: [receipt] },
    };
    const hidden = new Map([[trade, "receipt"]] as const);
    expect([...historyTradeIds(original)]).toEqual([trade, gift]);
    const safe = tradeHistoryView(original, hidden);
    expect(safe).toMatchObject({
      before: "5",
      nextCursor: "6",
      result: {
        entries: [
          {
            id: "5",
            payload: {
              receiptResult: {
                applicationId: trade,
                outcome: "accepted",
                turn: 5,
                at: "time",
                message: "売買が成立しました",
              },
            },
          },
        ],
      },
    });
    expect(safe.result.entries[0]?.payload.receiptResult).not.toHaveProperty(
      "items",
    );
    expect(safe.entries[0]?.payload.entries).toEqual([
      {
        input: "青石を銅貨で譲ります",
        applicationId: trade,
        result: { state: "accepted" },
      },
      { input: "受領を承認", result: { state: "confirmed" } },
      actions.payload.entries[2],
    ]);
    expect(tradeHistoryView({ entries: [actions] }, hidden).entries).toEqual(
      safe.entries,
    );
    expect(tradeHistoryView(original, new Map())).toBe(original);
    expect(original.entries[0]?.payload.entries[0]?.result).toHaveProperty(
      "items",
    );
    expect(receipt.payload.receiptResult.message).toContain("銅貨");
  });

  it("removes one exact immediate-purchase suffix and the generated adjudication", () => {
    const suffix = "青石を銅貨でお譲りします。";
    const action = { message: suffix, reason: "代価は銅貨10枚" };
    const ownWords = `1行目\n${suffix}`;
    const result = {
      state: "accepted",
      commitId: purchase,
      action,
      outcome: { reason: "青石4個" },
      items: ["青石"],
    };
    const entries = [
      {
        id: "7",
        payload: {
          entries: [
            { input: `${ownWords}\n${suffix}`, result },
            { input: "一致しない発言", result },
            { input: "対象外の判定", result: { ...result, commitId: gift } },
          ],
        },
      },
    ];
    const archive = { entries };
    expect([...historyTradeIds(archive)]).toEqual([purchase, gift]);
    expect(
      tradeHistoryView(archive, new Map([[purchase, "purchase"]])).entries[0]
        ?.payload.entries,
    ).toEqual([
      { input: ownWords, result: { state: "accepted" } },
      { input: "一致しない発言", result: { state: "accepted" } },
      entries[0]?.payload.entries[2],
    ]);
  });
  it("identifies an erased immediate purchase from committed rows, not quoted speech", () => {
    const message = "青石×1を銅貨×4でお譲りします。";
    const bought = {
      actorId: "buyer",
      input: "買いたい\n" + message,
      result: {
        state: "accepted",
        outcome: { success: true },
        commitId: purchase,
        action: { message },
        items: [
          {
            itemId: "stone",
            label: "青石",
            holding: { fromId: null, toId: "buyer" },
          },
          { itemId: "coins", label: "銅貨", count: 4, consumed: true },
        ],
      },
    };
    const archive = (entry: typeof bought) => ({
      entries: [{ payload: { entries: [entry] } }],
    });
    expect([...historyPurchasesWithoutRequest(archive(bought))]).toEqual([
      purchase,
    ]);
    expect(
      historyPurchasesWithoutRequest(
        archive({
          ...bought,
          result: { ...bought.result, items: bought.result.items.slice(0, 1) },
        }),
      ).size,
    ).toBe(0);
    expect(
      historyPurchasesWithoutRequest(
        archive({
          ...bought,
          result: { ...bought.result, outcome: { success: false } },
        }),
      ).size,
    ).toBe(0);
    expect(
      historyPurchasesWithoutRequest(
        archive({
          ...bought,
          input: "この文を引用： " + message,
        }),
      ).size,
    ).toBe(0);
  });
});

it("does not query failed purchases and batches unresolved application IDs", async () => {
  const query = vi.fn<
    (sql: string, parameters: unknown[]) => Promise<{ rows: object[] }>
  >(async () => ({ rows: [] }));
  const play = new BotPlay({
    pool: { query },
    agent: { store: {} },
  } as unknown as WorldConstruction);
  const message = "青石×1を銅貨×4でお譲りします。";
  const ids = Array.from(
    { length: 50 },
    (_, i) => `00000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}`,
  );
  const archive = (entries: object[]) => ({
    entries: [{ payload: { entries } }],
  });
  const failures = archive(
    ids.map((commitId) => ({
      input: "購入\n" + message,
      result: {
        state: "accepted",
        commitId,
        action: { message },
        outcome: { success: false },
      },
    })),
  );
  expect(await play.historyForViewer(trade, gift, undefined, failures)).toBe(
    failures,
  );
  expect(query).not.toHaveBeenCalled();

  const decisions = archive(
    ids.map((applicationId) => ({
      input: "受領",
      result: { state: "accepted", applicationId },
    })),
  );
  expect(await play.historyForViewer(trade, gift, undefined, decisions)).toBe(
    decisions,
  );
  expect(query).toHaveBeenCalledTimes(3);
  expect(
    query.mock.calls.map(([, params]) => params.find(Array.isArray)),
  ).toEqual([ids, ids, ids]);
  expect(query.mock.calls[2]?.[0]).toContain(
    "payload->'receiptResult'->>'applicationId'=ANY",
  );
});

it("loads history confirmations once and assigns them by commit ID", async () => {
  const ids = [trade, gift, purchase];
  const query = vi.fn(async (sql: string) => {
    if (sql.includes("SELECT c.id,c.actor_id,c.excluded"))
      return {
        rows: ids.map((id) => ({ id, actor_id: "buyer", purchase: true })),
      };
    if (sql.includes("SELECT r.command")) return { rows: [] };
    if (sql.includes('AS "userId"'))
      return {
        rows: [{ userId: "account", proven: true }],
      };
    if (sql.includes("JOIN app_user")) return { rows: [{}], rowCount: 1 };
    throw Error("Unexpected query: " + sql);
  });
  const committedAt = "2030-01-01T00:00:00Z";
  const receipts = vi.fn(async () => [
    { commitId: purchase, committedAt },
    { commitId: trade, committedAt },
  ]);
  const play = new BotPlay({
    pool: { query },
    agent: { store: { receipts } },
  } as unknown as WorldConstruction);
  vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });
  const message = "青石×1を銅貨×4でお譲りします。";
  const history = {
    entries: ids.map((commitId) => ({
      payload: {
        entries: [
          {
            input: "買いたい\n" + message,
            result: {
              state: "accepted",
              action: { message },
              commitId,
              items: ["青石"],
            },
          },
        ],
      },
    })),
  };
  const withConfirmed = await play.historyForViewer(
    trade,
    "buyer",
    "account",
    history,
  );
  expect(receipts).toHaveBeenCalledExactlyOnceWith("graph", ids);
  expect(
    withConfirmed.entries.map((row) => row.payload.entries[0]?.result.items),
  ).toEqual([["青石"], undefined, ["青石"]]);

  receipts.mockClear();
  const watched = await play.historyForViewer(
    trade,
    "buyer",
    undefined,
    history,
  );
  expect(receipts).not.toHaveBeenCalled();
  expect(
    watched.entries.every(
      (row) => row.payload.entries[0]?.input === "買いたい",
    ),
  ).toBe(true);

  receipts.mockRejectedValueOnce(Error("graph unavailable"));
  const unavailable = await play.historyForViewer(
    trade,
    "buyer",
    "account",
    history,
  );
  expect(unavailable).toEqual(watched);
});

it("redacts an erased room trade from its approval on another page and leaves gifts intact", async () => {
  const holding = (fromId: string, toId: string) => ({
    holding: { fromId, toId },
  });
  const goods = holding("seller", "buyer");
  const payment = holding("buyer", "seller");
  const approvals = [
    {
      id: trade,
      approval: {
        applicationId: trade,
        state: "accepted",
        items: [goods, payment],
      },
    },
    {
      id: gift,
      approval: { applicationId: gift, state: "accepted", items: [goods] },
    },
    {
      id: purchase,
      approval: {
        applicationId: gift,
        state: "accepted",
        items: [goods, payment],
      },
    },
  ];
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY")
      ? approvals.map(({ id, approval }) => ({
          id,
          entries: [{ result: approval }],
        }))
      : [],
  }));
  const play = new BotPlay({
    pool: { query },
    agent: { store: {} },
  } as unknown as WorldConstruction);
  const entries = [trade, gift, purchase].map((applicationId) => ({
    payload: {
      entries: [
        {
          input: "受領",
          result: { state: "accepted", applicationId, items: [goods] },
        },
      ],
    },
  }));
  const view = await play.historyForViewer(trade, gift, undefined, { entries });
  expect(
    view.entries.map((row) => row.payload.entries[0]?.result.items),
  ).toEqual([undefined, [goods], [goods]]);
  expect(query).toHaveBeenCalledTimes(3);
});

it("protects an instant offer from an approval-only page, with the buyer proof", async () => {
  const items = [
    {
      label: "青布",
      count: 2,
      holding: { fromId: null, toId: "buyer" },
      created: true,
    },
    { label: "銀貨", count: 1, consumed: true },
    { label: "銀貨", count: 3, consumed: true },
  ];
  const offer = {
    actorId: "instant",
    applicationId: trade,
    input: "この布を選んでください。\n青布×2を銀貨×4でお譲りします。",
    result: { applicationId: trade, state: "accepted", items },
  };
  expect(recordedInstantTradeRecipient(purchase, [offer])).toBeUndefined();
  expect(
    recordedInstantTradeRecipient(trade, [
      { ...offer, input: "青布×2をお渡しします。" },
    ]),
  ).toBeUndefined();
  expect(
    recordedInstantTradeRecipient(trade, [
      { ...offer, input: "青布×2を銀貨×40でお譲りします。" },
    ]),
  ).toBeUndefined();
  expect(
    recordedInstantTradeRecipient(trade, [
      {
        ...offer,
        input: "銀貨×4を青布×2で買い取ります。",
        result: {
          ...offer.result,
          items: [
            {
              ...items[0],
              holding: { fromId: "instant", toId: "buyer" },
              created: undefined,
            },
            ...items.slice(1),
          ],
        },
      },
    ]),
  ).toBe("buyer");
  const query = vi.fn<
    (
      sql: string,
      args: unknown[],
    ) => Promise<{ rows: object[]; rowCount?: number }>
  >(async (sql, args) => {
    if (sql.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY"))
      return { rows: [{ id: trade, entries: [offer] }] };
    if (sql.includes("SELECT first_approval.id"))
      return { rows: args[2] === "buyer" ? [{ id: "accepted-by" }] : [] };
    if (sql.includes('AS "userId"'))
      return { rows: [{ userId: "account", proven: true }] };
    if (sql.includes("JOIN app_user")) return { rows: [{}], rowCount: 1 };
    return { rows: [] };
  });
  const receipts = vi.fn(async () => [
    { commitId: trade, committedAt: "2030-01-01T00:00:00Z" },
  ]);
  const play = new BotPlay({
    pool: { query },
    agent: { store: { receipts } },
  } as unknown as WorldConstruction);
  vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });
  const approval = { state: "accepted", applicationId: trade, items };
  const history = {
    entries: [
      { payload: { entries: [{ input: "受領を承認する", result: approval }] } },
    ],
  };
  expect(await play.historyForViewer(gift, "buyer", "account", history)).toBe(
    history,
  );
  for (const [actor, user] of [
    ["buyer", "successor"],
    ["witness", "account"],
    ["buyer", undefined],
  ] as const) {
    const view = await play.historyForViewer(gift, actor, user, history);
    expect(view.entries[0]?.payload.entries[0]?.result).toEqual({
      state: "accepted",
      applicationId: trade,
    });
  }
});

it("preserves visible negotiation reasons but not the immediate purchase reasons", () => {
  const reasons = {
    dice: ["出目12"],
    diceReasons: ["交渉"],
    thresholdReasons: ["公開条件"],
    learningReasons: ["技能"],
  };
  const history = {
    entries: [
      {
        payload: {
          entries: [
            {
              input: "相談",
              result: {
                applicationId: trade,
                state: "accepted",
                ...reasons,
                items: ["明細"],
              },
            },
            {
              input: "購入\n品×1を代価×1でお譲りします。",
              result: {
                commitId: purchase,
                action: { message: "品×1を代価×1でお譲りします。" },
                state: "accepted",
                ...reasons,
              },
            },
          ],
        },
      },
    ],
  };
  expect(
    tradeHistoryView(
      history,
      new Map([
        [trade, "receipt"],
        [purchase, "purchase"],
      ]),
    ).entries[0]?.payload.entries,
  ).toEqual([
    {
      input: "相談",
      result: { applicationId: trade, state: "accepted", ...reasons },
    },
    { input: "購入", result: { state: "accepted" } },
  ]);
});

it("shows reciprocal direct moves only to the recorded applicant and approving recipient", async () => {
  const moves = [
    { label: "菓子", holding: { fromId: "giver", toId: "receiver" } },
    { label: "銅貨", holding: { fromId: "receiver", toId: "giver" } },
  ];
  const accepted = { applicationId: trade, state: "accepted", items: moves };
  const history = {
    entries: [
      { payload: { entries: [{ input: "受領を承認する", result: accepted }] } },
    ],
  };
  let originalRequest = true;
  let acceptedRecord = { actorId: "receiver", result: accepted };
  let visibleGrant = true;
  const query = vi.fn<
    (
      sql: string,
      args: unknown[],
    ) => Promise<{ rows: object[]; rowCount?: number }>
  >(async (sql, args) => {
    if (sql.includes("SELECT c.id,c.actor_id,c.excluded"))
      return {
        rows: originalRequest
          ? [
              {
                id: trade,
                actor_id: "giver",
                transferRecipient: "receiver",
              },
            ]
          : [],
      };
    if (sql.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY"))
      return { rows: [{ id: trade, entries: [acceptedRecord] }] };
    if (sql.includes("SELECT first_approval.id"))
      return { rows: args[2] === "receiver" ? [{ id: "approval" }] : [] };
    if (sql.includes('AS "userId"'))
      return {
        rows:
          args[0] === trade && args[2] === "giver"
            ? [{ userId: "account", proven: true }]
            : args[0] === "approval" && args[2] === "receiver"
              ? [{ userId: "receiver-account", proven: true }]
              : [],
      };
    if (sql.includes("JOIN app_user"))
      return { rows: [{}], rowCount: visibleGrant ? 1 : 0 };
    return { rows: [] };
  });
  const receipts = vi.fn(async () => [
    { commitId: trade, committedAt: "2030-01-01T00:00:00Z" },
  ]);
  const play = new BotPlay({
    pool: { query },
    agent: { store: { receipts } },
  } as unknown as WorldConstruction);
  vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });
  expect(await play.historyForViewer(gift, "giver", "account", history)).toBe(
    history,
  );
  expect(
    await play.historyForViewer(gift, "receiver", "receiver-account", history),
  ).toBe(history);
  const hidden = tradeHistoryView(history, new Map([[trade, "receipt"]]));
  for (const [actor, user] of [
    ["giver", "successor"],
    ["receiver", "successor"],
    ["witness", "account"],
  ] as const)
    expect(await play.historyForViewer(gift, actor, user, history)).toEqual(
      hidden,
    );

  visibleGrant = false;
  expect(
    await play.historyForViewer(gift, "receiver", "receiver-account", history),
  ).toEqual(hidden);
  visibleGrant = true;
  originalRequest = false;
  expect(
    await play.historyForViewer(gift, "receiver", "receiver-account", history),
  ).toEqual(hidden);

  originalRequest = true;
  acceptedRecord = { actorId: "witness", result: accepted };
  expect(
    await play.historyForViewer(gift, "giver", "account", history),
  ).toEqual(hidden);
  const oneWay = { ...accepted, items: moves.slice(0, 1) };
  acceptedRecord = { actorId: "receiver", result: oneWay };
  const giftHistory = {
    entries: [
      { payload: { entries: [{ input: "受領を承認する", result: oneWay }] } },
    ],
  };
  expect(
    await play.historyForViewer(gift, "witness", "successor", giftHistory),
  ).toBe(giftHistory);
});
