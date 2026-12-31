import { describe, expect, it, vi } from "vitest";
import type { WorldEdge } from "@gestaloka/contracts";
import { BotPlay } from "../../packages/server/src/runtime/bot-play.js";
import type { WorldConstruction } from "../../packages/server/src/runtime/construction.js";
import {
  historyExchangeHolders,
  historyExchangePairs,
  historyPurchasesWithoutRequest,
  historyTradeIds,
  instantTurnRequestId,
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

it("checks both the seller at settlement and their current access before showing purchase history", async () => {
  const message = "青石×1を銅貨×4でお譲りします。";
  const items = [
    { label: "青石", holding: { fromId: "seller", toId: "buyer" } },
    { label: "銅貨", count: 4, holding: { fromId: "buyer", toId: "seller" } },
  ];
  const entry = {
    input: "買いたい\n" + message,
    result: {
      state: "accepted",
      action: { message },
      items,
      commitId: purchase,
    },
  };
  const entries = [{ payload: { entries: [entry] } }];
  const archive = { entries, result: { entries } };
  let reference = true;
  let active = true;
  const query = vi.fn(async (sql: string, params: unknown[]) => {
    if (sql.includes("SELECT r.command"))
      return {
        rows: [
          {
            id: purchase,
            command: "demand",
            actor_id: "buyer",
            result: entry.result,
            hasInstantPurchaseSeller: reference,
          },
        ],
      };
    if (sql.includes("a.id=r.instant_purchase_seller_access_id"))
      return {
        rows: [],
        rowCount: active && params[3] === "seller-user" ? 1 : 0,
      };
    if (sql.includes("JOIN app_user")) return { rows: [{}], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const receipts = vi.fn(async () => [
    { commitId: purchase, committedAt: "2030-01-01T00:00:00Z" },
  ]);
  const play = new BotPlay({
    pool: { query },
    agent: { store: { receipts } },
  } as unknown as WorldConstruction);
  vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });

  expect(
    await play.historyForViewer(trade, "seller", "seller-user", archive),
  ).toBe(archive);
  expect(
    query.mock.calls.find(([sql]) =>
      sql.includes("a.id=r.instant_purchase_seller_access_id"),
    )?.[0],
  ).toContain("current_subject.id=$5");
  for (const [user, grant, proof] of [
    ["successor", true, true],
    ["seller-user", false, true],
    ["seller-user", true, false],
  ] as const) {
    active = grant;
    reference = proof;
    const view = await play.historyForViewer(trade, "seller", user, archive);
    expect(view.entries[0]?.payload.entries[0]?.input).toBe("買いたい");
    expect(
      view.result.entries[0]?.payload.entries[0]?.result,
    ).not.toHaveProperty("items");
  }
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

it.each([
  ["selling", "consumed"],
  ["selling", "moved"],
  ["buying", "consumed"],
  ["buying", "moved"],
] as const)(
  "protects an instant offer (%s, payment %s) from an approval-only page",
  async (kind, payment) => {
    const buying = kind === "buying";
    const session = "scene-of-instant-offer";
    const trade = instantTurnRequestId(session, "instant", 4);
    const opening = {
      actorId: "instant",
      applicationId: trade,
      instantSceneAtReceipt: true,
      historySession: session,
      historyTurn: 4,
      result: { applicationId: trade, state: "receiving" },
    };
    let savedOpening = opening;
    const goods = {
      label: "青布",
      count: 2,
      holding: { fromId: buying ? "instant" : null, toId: "buyer" },
      ...(buying ? {} : { created: true }),
    };
    const paid = [1, 3].map((count) => ({
      label: "銀貨",
      count,
      ...(payment === "consumed"
        ? { consumed: true }
        : { holding: { fromId: "buyer", toId: "instant" } }),
    }));
    const items = [goods, ...paid];
    const terms = buying
      ? "銀貨×4を青布×2で買い取ります。"
      : "青布×2を銀貨×4でお譲りします。";
    const offer = {
      actorId: "instant",
      applicationId: trade,
      input: "この布を選んでください。\n" + terms,
      result: { applicationId: trade, state: "accepted", items },
    };
    expect(recordedInstantTradeRecipient(trade, [opening, offer])).toBe(
      "buyer",
    );
    expect(recordedInstantTradeRecipient(trade, [offer])).toBe(undefined);
    for (const wrong of [
      { ...opening, instantSceneAtReceipt: false },
      { ...opening, historyTurn: 5 },
      { ...opening, historySession: "another-scene" },
      offer,
    ]) {
      expect(recordedInstantTradeRecipient(trade, [wrong, offer])).toBe(
        undefined,
      );
    }
    expect(
      recordedInstantTradeRecipient(purchase, [opening, offer]),
    ).toBeUndefined();
    expect(
      recordedInstantTradeRecipient(trade, [
        opening,
        { ...offer, input: "青布×2をお渡しします。" },
      ]),
    ).toBeUndefined();
    expect(
      recordedInstantTradeRecipient(trade, [
        opening,
        { ...offer, input: terms.replace("銀貨×4", "銀貨×40") },
      ]),
    ).toBeUndefined();
    const unrelatedMove = {
      label: "銀貨",
      count: 4,
      holding: { fromId: "buyer", toId: "witness" },
    };
    expect(
      recordedInstantTradeRecipient(trade, [
        opening,
        {
          ...offer,
          result: { ...offer.result, items: [goods, unrelatedMove] },
        },
      ]),
    ).toBeUndefined();
    expect(
      recordedInstantTradeRecipient(trade, [
        opening,
        {
          ...offer,
          result: { ...offer.result, items: [...items, unrelatedMove] },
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
        return {
          rows: [
            {
              id: trade,
              entries: [
                savedOpening,
                offer,
                {
                  actorId: "buyer",
                  input: "受領を承認する",
                  result: { applicationId: trade, state: "accepted", items },
                },
              ],
            },
          ],
        };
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
        {
          payload: { entries: [{ input: "受領を承認する", result: approval }] },
        },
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
    {
      for (savedOpening of [
        { ...opening, instantSceneAtReceipt: false },
        { ...opening, historyTurn: 5 },
      ]) {
        const view = await play.historyForViewer(
          gift,
          "buyer",
          "account",
          history,
        );
        expect(view.entries[0]?.payload.entries[0]?.result).toEqual({
          state: "accepted",
          applicationId: trade,
        });
      }
    }
  },
);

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
                transferRecipients: ["receiver"],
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
    agent: { store: { receipts, context: () => ({}) } },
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

it.each(["moved", "created"] as const)(
  "checks the initial assignment once and withholds competing approvals for %s goods",
  async (goods) => {
    const ids = [trade, gift];
    let opened: Date | null = new Date("2030-01-01T00:00:00Z");
    const committedAt = "2030-01-01T03:00:00Z";
    const moves = [
      {
        label: "菓子",
        holding: {
          fromId: goods === "created" ? null : "giver",
          toId: "receiver",
        },
      },
      { label: "銅貨", holding: { fromId: "receiver", toId: "giver" } },
    ];
    const entries = ids.map((applicationId) => ({
      payload: {
        entries: [
          {
            actorId: "receiver",
            input: "受領を承認する",
            result: { applicationId, state: "accepted", items: moves },
          },
        ],
      },
    }));
    const archive = { entries, result: { entries } };
    let initial = true;
    let established = false;
    let pendingUser: string | null | undefined;
    let pendingAt = Date.parse("2030-01-01T02:30:00Z");
    const query = vi.fn(async (sql: string, args: unknown[]) => {
      if (sql.includes("SELECT c.id,c.actor_id,c.excluded"))
        return {
          rows: ids.map((id) => ({
            id,
            actor_id: "giver",
            transferRecipients: ["receiver"],
            receivedAt: opened,
          })),
        };
      if (sql.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY"))
        return {
          rows: ids.map((id, index) => ({
            id,
            entries: entries[index]!.payload.entries,
          })),
        };
      if (sql.includes("SELECT first_approval.id")) {
        expect(sql).toContain("pending.result IS NULL");
        expect(sql).toContain("pending.user_id IS DISTINCT FROM $6::uuid");
        expect(sql).toContain(
          "COALESCE($5::timestamptz,$4::timestamptz-interval '1 hour') AND $4::timestamptz",
        );
        expect(sql).toContain(
          "pending.world_id=$2 AND pending.actor_id=$3 AND pending.command='receive'",
        );
        expect(args.slice(1)).toEqual([
          "world",
          "receiver",
          committedAt,
          opened,
          "receiver-account",
        ]);
        return {
          rows: [
            {
              id: "approval",
              pendingOther:
                pendingUser !== undefined &&
                pendingUser !== args[5] &&
                pendingAt >=
                  (opened?.getTime() ??
                    Date.parse(committedAt) - 60 * 60 * 1000) &&
                pendingAt <= Date.parse(committedAt),
            },
          ],
        };
      }
      if (sql.includes('AS "userId"'))
        return {
          rows: [
            {
              userId:
                args[2] === "giver" ? "giver-account" : "receiver-account",
              proven: established,
              current: true,
              assigned: true,
            },
          ],
        };
      if (
        sql.includes("JOIN operation_audit a ON a.request_id=n.assignment_id")
      )
        return { rows: [], rowCount: initial ? 1 : 0 };
      if (sql.includes("JOIN app_user")) return { rows: [{}], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });
    const play = new BotPlay({
      pool: { query },
      agent: {
        store: {
          receipts: async () =>
            ids.map((commitId) => ({ commitId, committedAt })),
          context: () => ({}),
        },
      },
    } as unknown as WorldConstruction);
    vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });
    const initialChecks = () =>
      query.mock.calls.filter(([sql]) =>
        sql.includes("JOIN operation_audit a ON a.request_id=n.assignment_id"),
      );

    // 初めて担当になった人は、申請側と承認側の両方で確認できる。
    for (const actor of ["giver", "receiver"]) {
      query.mockClear();
      expect(
        await play.historyForViewer(
          "world",
          actor,
          actor + "-account",
          archive,
        ),
      ).toBe(archive);
      expect(initialChecks()).toHaveLength(1);
    }

    // 元のプレイヤーが先に受け付けられ、初回担当の承認だけが保存された場合。
    pendingUser = "former-player";
    query.mockClear();
    const racedFirst = await play.historyForViewer(
      "world",
      "receiver",
      "receiver-account",
      archive,
    );
    expect(
      racedFirst.result.entries[0]?.payload.entries[0]?.result,
    ).not.toHaveProperty("items");
    expect(initialChecks()).toHaveLength(0);
    expect(
      await play.historyForViewer("world", "giver", "giver-account", archive),
    ).toBe(archive);

    // サーバーの自動承認が未保存なら、従来の本人確認が通る場合も伏せる。
    pendingUser = null;
    established = true;
    initial = false;
    const racedServer = await play.historyForViewer(
      "world",
      "receiver",
      "receiver-account",
      archive,
    );
    expect(
      racedServer.entries[0]?.payload.entries[0]?.result,
    ).not.toHaveProperty("items");
    pendingUser = "receiver-account";
    expect(
      await play.historyForViewer(
        "world",
        "receiver",
        "receiver-account",
        archive,
      ),
    ).toBe(archive);

    // 古い申請で受付時刻がなければ、成立直前の1時間だけを調べる。
    opened = null;
    pendingUser = "former-player";
    const recent = await play.historyForViewer(
      "world",
      "receiver",
      "receiver-account",
      archive,
    );
    expect(recent.entries[0]?.payload.entries[0]?.result).not.toHaveProperty(
      "items",
    );
    pendingAt = Date.parse("2030-01-01T01:30:00Z");
    expect(
      await play.historyForViewer(
        "world",
        "receiver",
        "receiver-account",
        archive,
      ),
    ).toBe(archive);
    query.mockClear();
    established = false;
    initial = true;
    const unknownOpening = await play.historyForViewer(
      "world",
      "receiver",
      "receiver-account",
      archive,
    );
    expect(
      unknownOpening.entries[0]?.payload.entries[0]?.result,
    ).not.toHaveProperty("items");
    expect(initialChecks()).toHaveLength(0);
  },
);

it("uses both sides of historical bag holdings without treating storage as a return transfer", async () => {
  const held = (source: string, target: string, from: number, until?: number) =>
    ({
      source,
      target,
      kind: "has",
      period: { from, ...(until === undefined ? {} : { until }) },
    }) as WorldEdge;
  const moves = (fromId: string, toId: string, itemId: string) => ({
    itemId,
    holding: { fromId, toId },
  });
  const outgoingRelations = vi.fn(
    async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          id === "sack-a"
            ? [held("s", id, 3, 20)]
            : id === "sack-b"
              ? [held("r", id, 2)]
              : id === "changed"
                ? [held("s", id, 2, 10), held("third", id, 10)]
                : [],
        ]),
      ),
  );
  const people = ["s", "r", "third"];
  for (const [first, second, paired] of [
    [moves("sack-a", "r", trade), moves("r", "s", gift), true],
    [moves("s", "r", trade), moves("r", "sack-a", gift), true],
    [moves("sack-a", "sack-b", trade), moves("r", "s", gift), true],
    [moves("s", "r", trade), moves("r", "sack-b", gift), false],
    [moves("s", "r", trade), moves("sack-a", "s", gift), false],
    [moves("s", "r", trade), moves("r", "third", gift), false],
    [moves("r", "s", trade), moves("s", "sack-a", gift), false],
    [moves("changed", "r", trade), moves("r", "s", gift), false],
  ] as const) {
    const items = [first, second];
    const holders = await historyExchangeHolders(
      { outgoingRelations },
      10,
      items,
      people,
    );
    expect(historyExchangePairs(items, holders).length).toBe(paired ? 1 : 0);
  }
  expect(outgoingRelations.mock.calls.some(([ids]) => ids.length === 2)).toBe(
    true,
  );
  const items = [moves("sack-a", "r", trade), moves("r", "s", gift)];
  const known = await historyExchangeHolders(
    { outgoingRelations },
    0,
    items,
    people,
    [held("s", "sack-a", 0, 0)],
    [held("third", "sack-a", 0)],
  );
  expect(historyExchangePairs(items, known)).toHaveLength(1);
  const unknown = await historyExchangeHolders(
    { outgoingRelations },
    0,
    items,
    people,
  );
  expect(historyExchangePairs(items, unknown)).toEqual([]);
});

it("shows the separate handoff and checks an earlier approval against the original application window", async () => {
  const giver = "00000000-0000-4000-8000-000000000006";
  const buyer = "00000000-0000-4000-8000-000000000007";
  const visitor = "00000000-0000-4000-8000-000000000008";
  const move = (
    itemId: string,
    label: string,
    count: number,
    fromId: string,
    toId: string,
  ) => ({ itemId, label, count, holding: { fromId, toId } });
  const items = [
    move(trade, "青布", 2, giver, buyer),
    move(gift, "銀貨", 4, buyer, giver),
    move(purchase, "押し花", 1, giver, visitor),
  ];
  const makeEntry = (actorId: string, state: string, items?: unknown[]) => ({
    actorId,
    input: "受領を承認する",
    result: { applicationId: trade, state, items },
  });
  const opened = new Date("2030-01-01T00:00:00Z");
  const committedAt = "2030-01-01T03:00:00Z";
  let last = visitor;
  let outcome = "accepted";
  let recorded = true;
  let grant = true;
  const sql = vi.fn<
    (
      sql: string,
      args: unknown[],
    ) => Promise<{ rows: object[]; rowCount?: number }>
  >(async (text, args) => {
    if (text.includes("SELECT c.id,c.actor_id,c.excluded"))
      return {
        rows: recorded
          ? [
              {
                id: trade,
                actor_id: giver,
                transferRecipients: [buyer, visitor],
                receivedAt: opened,
              },
            ]
          : [],
      };
    if (text.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY"))
      return {
        rows:
          outcome === "accepted"
            ? [
                {
                  id: trade,
                  entries: [
                    {
                      ...makeEntry(giver, "accepted", items),
                      applicationId: trade,
                    },
                    makeEntry(last === visitor ? buyer : visitor, "receiving"),
                    makeEntry(last, "accepted", items),
                  ],
                },
              ]
            : [],
      };
    if (text.includes("SELECT first_approval.id"))
      return {
        rows:
          text.includes("result#>>'{decision,choice}'='approve'") &&
          args[0] === trade &&
          args[2] === buyer &&
          args[3] === committedAt &&
          args[4] === opened
            ? [{ id: "approved-before-last" }]
            : [],
      };
    if (text.includes('AS "userId"'))
      return {
        rows:
          args[0] === trade && args[2] === giver
            ? [{ userId: "maker", proven: true }]
            : args[0] === "approved-before-last" && args[2] === buyer
              ? [{ userId: "reader", proven: true }]
              : [],
      };
    if (text.includes("JOIN app_user"))
      return { rows: [{}], rowCount: grant ? 1 : 0 };
    return { rows: [] };
  });
  const receipts = vi.fn(async () => [
    {
      commitId: trade,
      committedAt,
      at: 10,
      changes: { edges: [], endEdges: [] },
    },
  ]);
  const play = new BotPlay({
    pool: { query: sql },
    agent: {
      store: {
        receipts,
        context: () => ({ node: async () => ({ text: "同席者" }) }),
      },
    },
  } as unknown as WorldConstruction);
  vi.spyOn(play, "world").mockResolvedValue({ id: "graph", at: 0 });
  const original = () => ({
    entries: [
      {
        payload: {
          receiptResult: {
            applicationId: trade,
            outcome,
            message: "青布、銀貨、押し花を渡しました",
          },
          entries: [makeEntry(last, outcome, items)],
        },
      },
    ],
  });
  for (last of [visitor, buyer]) {
    const history = original();
    expect(await play.historyForViewer("world", giver, "maker", history)).toBe(
      history,
    );
    expect(await play.historyForViewer("world", buyer, "reader", history)).toBe(
      history,
    );
    for (const [actor, user] of [
      [visitor, "third-account"],
      [buyer, "successor"],
      [giver, undefined],
    ] as const) {
      const view = await play.historyForViewer("world", actor, user, history);
      expect(view.entries[0]?.payload.entries[0]?.result.items).toEqual([
        items[2],
      ]);
      expect(view.entries[0]?.payload.receiptResult.message).toContain(
        "押し花",
      );
      expect(view.entries[0]?.payload.receiptResult.message).not.toMatch(
        /青布|銀貨/,
      );
    }
  }
  recorded = false;
  const erased = await play.historyForViewer(
    "world",
    giver,
    "maker",
    original(),
  );
  expect(erased.entries[0]?.payload.entries[0]?.result.items).toEqual([
    items[2],
  ]);
  recorded = true;
  grant = false;
  const inactive = await play.historyForViewer(
    "world",
    buyer,
    "reader",
    original(),
  );
  expect(inactive.entries[0]?.payload.entries[0]?.result.items).toEqual([
    items[2],
  ]);
  for (outcome of ["rejected", "expired"]) {
    receipts.mockClear();
    const unsettled = original();
    expect(
      await play.historyForViewer("world", buyer, "reader", unsettled),
    ).toBe(unsettled);
    expect(receipts).not.toHaveBeenCalled();
  }
});

it("withholds only potentially reciprocal items when historical bag ownership is unproven", async () => {
  const seller = "00000000-0000-4000-8000-000000000020";
  const buyer = "00000000-0000-4000-8000-000000000021";
  const third = "00000000-0000-4000-8000-000000000022";
  const bag = "00000000-0000-4000-8000-000000000023";
  const good = {
    itemId: trade,
    label: "青布",
    holding: { fromId: bag, toId: buyer },
  };
  const price = {
    itemId: gift,
    label: "銀貨",
    holding: { fromId: buyer, toId: seller },
  };
  const handoff = {
    itemId: purchase,
    label: "押し花",
    holding: { fromId: seller, toId: third },
  };
  const receipt = {
    commitId: trade,
    committedAt: "2030-01-01T03:00:00Z",
    at: 10,
    changes: { edges: [], endEdges: [] },
  };
  const receipts = vi.fn(async () => [receipt]);
  const wallet = {
    kind: "has",
    source: seller,
    target: bag,
    period: { from: 3 },
  };
  const holdings = vi.fn(async () => new Map([[bag, [wallet]]]));
  let items: {
    itemId: string;
    label: string;
    holding: { fromId: string | null; toId: string };
    created?: boolean;
  }[] = [good, price, handoff];
  let originalRequest = true;
  let applicant: string | undefined;
  let lastApprover = buyer;
  let additional = new Map<string, typeof items>();
  const approval = (id = trade, transfers = items) => ({
    actorId: id === trade ? lastApprover : buyer,
    input: "受領を承認する",
    result: { applicationId: id, state: "accepted", items: transfers },
  });
  const query = vi.fn(async (sql: string, args: unknown[]) => {
    const ids = Array.isArray(args[1]) ? args[1] : [];
    if (sql.includes('AS "userId"'))
      return {
        rows:
          args[0] === trade && args[2] === seller
            ? [{ userId: "seller-user", proven: true }]
            : [],
      };
    if (sql.includes("JOIN app_user")) return { rows: [{}], rowCount: 1 };
    if (sql.includes("SELECT c.id,c.actor_id,c.excluded"))
      return {
        rows: originalRequest
          ? [trade, ...additional.keys()]
              .filter((id) => ids.includes(id))
              .map((id) => ({
                id,
                actor_id: seller,
                transferRecipients: [buyer, third],
              }))
          : [],
      };
    if (sql.includes("AND c.payload->'receiptResult'->>'applicationId'=ANY"))
      return {
        rows: [
          {
            id: trade,
            entries: [
              approval(),
              ...(applicant
                ? [
                    { actorId: applicant, applicationId: trade },
                    {
                      actorId: lastApprover === buyer ? third : buyer,
                      input: "受領を承認する",
                      result: { state: "receiving", applicationId: trade },
                    },
                  ]
                : []),
            ],
          },
          ...[...additional].map(([id, transfers]) => ({
            id,
            entries: [approval(id, transfers)],
          })),
        ].filter(({ id }) => ids.includes(id)),
      };
    return { rows: [] };
  });
  const play = new BotPlay({
    pool: { query },
    agent: {
      store: {
        receipts,
        context: () => ({
          outgoingRelations: holdings,
          node: async () => ({ text: "同席者" }),
        }),
      },
    },
  } as unknown as WorldConstruction);
  const world = vi
    .spyOn(play, "world")
    .mockResolvedValue({ id: "graph", at: 10 });
  const history = (includeTrade = true) => {
    const pages = includeTrade
      ? [[trade, items] as const, ...additional]
      : [...additional];
    const entries = pages.map(([id, transfers]) => ({
      payload: {
        receiptResult: {
          applicationId: id,
          outcome: "accepted",
          message:
            transfers.map(({ label }) => label).join("、") + "を渡しました",
        },
        entries: [approval(id, transfers), { input: "挨拶する" }],
      },
    }));
    return { entries, result: { entries } };
  };
  for (const failure of [
    () => world.mockRejectedValueOnce(Error("world")),
    () => receipts.mockRejectedValueOnce(Error("receipts")),
    () => receipts.mockResolvedValueOnce([]),
    () => holdings.mockRejectedValueOnce(Error("holdings")),
    () =>
      holdings.mockResolvedValueOnce(
        new Map([
          [
            bag,
            [
              { ...wallet, period: { from: 3, until: 10 } },
              { ...wallet, source: buyer, period: { from: 10 } },
            ],
          ],
        ]),
      ),
    () =>
      holdings.mockResolvedValueOnce(
        new Map([[bag, [{ ...wallet, period: { from: 10 } }]]]),
      ),
  ]) {
    failure();
    const view = await play.historyForViewer(
      "world",
      third,
      undefined,
      history(),
    );
    for (const copy of [view, view.result]) {
      expect(copy.entries[0]?.payload.entries[0]).toMatchObject({
        result: { items: [handoff] },
      });
      expect(copy.entries[0]?.payload.entries[1]).toEqual({
        input: "挨拶する",
      });
      expect(copy.entries[0]?.payload.receiptResult.message).toContain(
        "押し花",
      );
      expect(copy.entries[0]?.payload.receiptResult.message).not.toMatch(
        /青布|銀貨|売買|交換/,
      );
    }
  }

  const created = {
    ...good,
    created: true,
    holding: { fromId: null, toId: buyer },
  };
  const otherBag = "00000000-0000-4000-8000-000000000024";
  const oneWay = [
    [good],
    [good, handoff],
    [good, { ...price, holding: good.holding }],
    [good, { ...price, holding: { fromId: bag, toId: third } }],
    [good, { ...price, holding: { fromId: otherBag, toId: buyer } }],
    [
      { ...good, holding: { fromId: seller, toId: bag } },
      { ...price, holding: { fromId: buyer, toId: bag } },
    ],
  ];
  const pageId = (index: number) =>
    "00000000-0000-4000-8000-" + String(index + 100).padStart(12, "0");
  holdings.mockClear();
  receipts.mockClear();
  world.mockClear();
  for (const gifts of oneWay) {
    additional = new Map(
      Array.from({ length: 50 }, (_, index) => [pageId(index), gifts]),
    );
    const page = history(false);
    expect(await play.historyForViewer("world", third, undefined, page)).toBe(
      page,
    );
  }
  expect(holdings).not.toHaveBeenCalled();
  expect(receipts).not.toHaveBeenCalled();
  expect(world).not.toHaveBeenCalled();

  const createdId = pageId(50);
  additional.set(createdId, [created, price, handoff]);
  const mixed = history();
  const mixedView = await play.historyForViewer(
    "world",
    third,
    undefined,
    mixed,
  );
  expect(receipts).toHaveBeenCalledExactlyOnceWith("graph", [trade]);
  expect(holdings).toHaveBeenCalledTimes(1);
  for (const copy of [mixedView, mixedView.result]) {
    expect(copy.entries[0]?.payload.entries[0]).toMatchObject({
      result: { items: [handoff] },
    });
    expect(copy.entries.slice(1, -1)).toEqual(mixed.entries.slice(1, -1));
    expect(copy.entries.at(-1)?.payload.entries[0]).toMatchObject({
      result: { items: [handoff] },
    });
  }
  additional.clear();

  const bagTrade = [
    good,
    { ...price, holding: { fromId: buyer, toId: third } },
  ];
  items = bagTrade;
  holdings.mockClear();
  holdings.mockResolvedValueOnce(
    new Map([[bag, [{ ...wallet, source: third }]]]),
  );
  const bagView = await play.historyForViewer(
    "world",
    seller,
    undefined,
    history(),
  );
  expect(holdings).toHaveBeenCalledTimes(1);
  expect(bagView.entries[0]?.payload.entries[0]).not.toHaveProperty(
    "result.items",
  );

  const bagGift = { ...handoff, holding: { fromId: bag, toId: third } };
  const directGood = { ...good, holding: { fromId: seller, toId: buyer } };
  items = [directGood, price, bagGift];
  holdings.mockClear();
  receipts.mockClear();
  const direct = history();
  expect(
    await play.historyForViewer("world", seller, "seller-user", direct),
  ).toBe(direct);
  expect(receipts).toHaveBeenCalledExactlyOnceWith("graph", [trade]);
  expect(holdings).not.toHaveBeenCalled();
  receipts.mockResolvedValueOnce([]);
  const missing = await play.historyForViewer(
    "world",
    seller,
    "seller-user",
    direct,
  );
  expect(missing.result.entries[0]?.payload.entries[0]).toMatchObject({
    result: { items: [bagGift] },
  });
  expect(holdings).not.toHaveBeenCalled();

  originalRequest = false;
  applicant = seller;
  items = [created, price, bagGift];
  const createdAndGift = await play.historyForViewer(
    "world",
    third,
    undefined,
    history(),
  );
  expect(createdAndGift.result.entries[0]?.payload.entries[0]).toMatchObject({
    result: { items: [bagGift] },
  });
  expect(holdings).not.toHaveBeenCalled();
  items = [created, { ...price, holding: { fromId: buyer, toId: bag } }];
  const paymentIntoBag = await play.historyForViewer(
    "world",
    third,
    undefined,
    history(),
  );
  expect(
    paymentIntoBag.result.entries[0]?.payload.entries[0],
  ).not.toHaveProperty("result.items");
  expect(holdings).toHaveBeenCalledTimes(1);
  applicant = undefined;
  for (items of [
    [created, price],
    [price, created, handoff],
  ]) {
    const view = await play.historyForViewer(
      "world",
      third,
      undefined,
      history(),
    );
    for (const copy of [view, view.result]) {
      const entry = copy.entries[0]?.payload.entries[0];
      if (items.includes(handoff))
        expect(entry).toMatchObject({ result: { items: [handoff] } });
      else expect(entry).not.toHaveProperty("result.items");
      const message = copy.entries[0]?.payload.receiptResult.message;
      expect(message).not.toMatch(/青布|銀貨/);
      if (items.includes(handoff)) expect(message).toContain("押し花");
    }
  }

  applicant = buyer;
  items = [created, price];
  const demanded = await play.historyForViewer(
    "world",
    third,
    undefined,
    history(),
  );
  expect(demanded.entries[0]?.payload.entries[0]).not.toHaveProperty(
    "result.items",
  );
  expect(demanded.result.entries[0]?.payload.receiptResult.message).not.toMatch(
    /青布|銀貨/,
  );

  applicant = seller;
  lastApprover = third;
  items = [price, handoff, created];
  const last = await play.historyForViewer(
    "world",
    third,
    undefined,
    history(),
  );
  expect(last.entries[0]?.payload.entries[0]).toMatchObject({
    result: { items: [handoff] },
  });
  expect(last.result.entries[0]?.payload.receiptResult.message).toContain(
    "押し花",
  );

  lastApprover = buyer;
  items = [created, { ...price, holding: { fromId: buyer, toId: third } }];
  const twoGifts = history();
  expect(await play.historyForViewer("world", third, undefined, twoGifts)).toBe(
    twoGifts,
  );

  items = [created];
  const createdGift = history();
  expect(
    await play.historyForViewer("world", third, undefined, createdGift),
  ).toBe(createdGift);
});
