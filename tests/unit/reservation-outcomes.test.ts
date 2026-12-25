import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { rewardFreed } from "../../packages/server/src/runtime/reservation-outcomes.js";

// 実際の処理では作れなかった控えを、架空の記録で確かめる（#1756）。
const coin = randomUUID(),
  actor = randomUUID(),
  ended = randomUUID();
const touched = { [`relations:${coin}:has:in`]: { before: 1, after: 2 } };
const has = (target: string) => ({
  id: randomUUID(),
  kind: "has" as const,
  source: actor,
  target,
  period: { from: 0 },
});
const receipt = (
  versions: Record<string, { before: number; after: number }> | undefined,
  edges = [has(randomUUID())],
  endEdges: string[] = [],
) => ({
  changes: { nodes: [], revisions: [], edges, endEdges },
  ...(versions && { versions }),
});

test("報酬の品の所持に触れた確定だけを、取り置きを解いた裏付けにする", () => {
  const status = new Map([
    [ended, { kind: "status" as const, target: randomUUID() }],
  ]);
  expect(rewardFreed(receipt(touched), coin, new Map())).toBe(true);
  expect(rewardFreed(receipt(touched, [], [ended]), coin, status)).toBe(true);
  expect(rewardFreed(receipt({}, [], [ended]), coin, new Map())).toBe(false);
});

test.each([
  ["報酬の品の所持を足した", receipt(touched, [has(coin)]), coin],
  ["報酬の品の所持を終えた", receipt(touched, [], [ended]), coin],
  ["版の記録がない", receipt(undefined), coin],
  ["報酬の品が分からない", receipt(touched), null],
])("%s控えからは、返却を決めない", (_, value, item) => {
  const edges = new Map([[ended, { kind: "has" as const, target: coin }]]);
  expect(rewardFreed(value, item, edges)).toBe("not-recorded");
});

test("終えた関係を確かめられなければ、理由を分けて不明にする", () => {
  const value = receipt(touched, [], [ended]);
  expect(rewardFreed(value, coin, new Map())).toBe("not-recorded");
  for (const reason of ["read-failed", "truncated"] as const)
    expect(rewardFreed(value, coin, new Map([[ended, reason]]))).toBe(reason);
});
