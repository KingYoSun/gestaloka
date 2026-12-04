import { expect, test } from "vitest";
import { compactMemoReceipts } from "../../packages/server/src/runtime/receipt-recall.js";

test("同じ決着を共有し、別の決着と各メモの参照順を保つ", () => {
  const accepted = {
    applicationId: "sale",
    outcome: "accepted",
    text: "染め布と木札六枚を交換する",
    items: [{ label: "木札", count: 6 }],
  };
  const rejected = {
    applicationId: "other-sale",
    outcome: "rejected",
    text: "次の染め布と木札六枚を交換する",
  };
  // IDが同じでも、異なる内容を上書きしない。
  const expanded = { ...accepted, text: "追記: 初回の代価として受領" };
  const memos = [
    { id: "first", relatedReceipts: [accepted, rejected] },
    { id: "second", relatedReceipts: [rejected, accepted, expanded] },
    { id: "empty" },
  ];
  const input = compactMemoReceipts(memos);
  expect(input.memos).toEqual([
    { id: "first", relatedReceipts: [1, 2] },
    { id: "second", relatedReceipts: [2, 1, 3] },
    { id: "empty" },
  ]);
  expect(input.memoReceiptEvidence).toEqual([accepted, rejected, expanded]);
  expect(input.memoReceiptReadme).toContain("1始まり");
  expect(compactMemoReceipts([memos[0]!])).toEqual({ memos: [memos[0]] });
});
