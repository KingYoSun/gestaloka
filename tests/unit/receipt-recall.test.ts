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

test("共有メモと同じ長い本文だけを参照にし、決着ごとの記録を残す", () => {
  const text = "帳面に用途・相手・受け渡しの内容を記録してください。".repeat(7);
  const original = { "当時のメモ本文（引用）": text };
  const accepted = {
    applicationId: "sale",
    outcome: "accepted",
    text,
    preview: [text, "木札 × 6"],
    items: [{ label: "木札", count: 6 }],
  };
  const rejected = {
    applicationId: "other-sale",
    outcome: "rejected",
    text: text + "訂正",
    preview: [text],
    rejectedBy: { name: "買い手" },
  };
  const memos = [
    { id: "unrelated", 共有当時の記録: { "当時のメモ本文（引用）": "別件" } },
    {
      id: "first",
      共有当時の記録: original,
      relatedReceipts: [accepted, rejected],
    },
    {
      id: "copy",
      共有当時の記録: original,
      relatedReceipts: [accepted, rejected],
    },
  ];
  const result = compactMemoReceipts(memos);
  const reference = { memoText: 2 };
  const evidence = [
    { ...accepted, text: reference, preview: [reference, "木札 × 6"] },
    { ...rejected, preview: [reference] },
  ];
  expect(result.memos).toEqual([
    memos[0],
    { ...memos[1], relatedReceipts: [1, 2] },
    { ...memos[2], relatedReceipts: [1, 2] },
  ]);
  expect(result.memoReceiptEvidence).toEqual(evidence);
  expect(result.memoTextReadme).toContain("1始まり");
  expect(accepted.preview).toEqual([text, "木札 × 6"]);
  expect(compactMemoReceipts(memos.slice(0, 2))).toMatchObject({
    memos: [memos[0], { ...memos[1], relatedReceipts: evidence }],
  });
});
