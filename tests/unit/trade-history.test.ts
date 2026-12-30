import { describe, expect, it } from "vitest";
import {
  historyPurchasesWithoutRequest,
  historyTradeIds,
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
