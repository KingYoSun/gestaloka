import { expect, test } from "vitest";
import { lean } from "../../packages/server/src/runtime/lean.js";
import {
  applicable,
  balance,
  passed,
} from "../../packages/server/src/runtime/rules.js";

test("世界の上限、1案の全成果、最初の成立までの所要時間を同時に満たす", async () => {
  const world = { scopes: ["generate"], maxOutput: 3, maxAdjustment: 1 };
  const law = {
    scope: "generate",
    adjustment: -1,
    maxOutput: 2,
    minMinutes: 60,
  };
  const use = (extra: object = {}) =>
    lean<string | null>({
      kind: "application",
      world,
      law,
      scope: "generate",
      minutes: 60,
      outputs: [[1, 1], [2]],
      picks: [],
      ...extra,
    });
  expect(await use()).toBeNull();
  expect(await use({ minutes: 59 })).toBe("minutes");
  expect(await use({ outputs: [[1], [1, 2]] })).toBe("count");
  expect(await use({ scope: "learn" })).toBe("scope");
  expect(await use({ law: { ...law, adjustment: -2 } })).toBe("authority");
  expect(await use({ world: { ...world, maxOutput: 1 } })).toBe("authority");
  const slots = [
    { name: "to", options: ["a", "b"] },
    { name: "who", options: null },
  ];
  const pick = (...picks: string[][]) => use({ law: { ...law, slots }, picks });
  expect(await pick(["to", "b"], ["who", "c"])).toBeNull();
  for (const picks of [
    [["to", "b"]],
    [
      ["to", "c"],
      ["who", "c"],
    ],
    [
      ["to", "a"],
      ["who", "c"],
      ["extra", "a"],
    ],
  ])
    expect(await pick(...picks)).toBe("picks");
});

test("出目と消費時点で変更を選び、取り置き分を守る", async () => {
  const ops = [
    { op: "end", id: "once", when: "used" },
    { op: "end", id: "made", when: "success" },
  ] as const;
  expect(await applicable(ops, await passed(14, 13))).toEqual([ops[0]]);
  expect(await applicable(ops, await passed(13, 13))).toEqual(ops);
  expect(await balance(3, 1, false, 2)).toBe(2);
  expect(await balance(3, 2, false, 2)).toBeNull();
  expect(await balance(3, 2, true, 2)).toBe(5);
  expect(await lean({ kind: "charge", free: false, parents: [1, 1, 2] })).toBe(
    2,
  );
  expect(await lean({ kind: "charge", free: true, parents: [1, 2] })).toBe(0);
});

test("抽選の重みは安全整数の合計を超えても境界で候補を取り違えない", async () => {
  const pick = (offset: string) =>
    lean({ kind: "pick", weights: [Number.MAX_SAFE_INTEGER, 1, 2], offset });
  expect(await pick("9007199254740990")).toBe(0);
  expect(await pick("9007199254740991")).toBe(1);
  expect(await pick("9007199254740992")).toBe(2);
});
