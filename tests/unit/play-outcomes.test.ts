import { expect, test } from "vitest";
import { maskCounts } from "../../packages/server/src/runtime/play-outcomes.js";

type Cell = { n: number; people: Set<string> };
const cell = (n: number, people = n): Cell => ({
  n,
  people: new Set(Array.from({ length: people }, (_, i) => `人物${i}`)),
});

test("伏せた区分の件数は、同じ期間の全ての表を合わせても決まらない", () => {
  let seed = 1755;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let hidden = 0,
    shown = 0;
  for (let round = 0; round < 3000; round++) {
    // 同じ申請を、区分数の違う3つの表で数える。
    const tables = [2, 4, 9].map((size) =>
      Object.fromEntries(
        Array.from({ length: size }, (_, i) => [`区分${i}`, cell(0)]),
      ),
    );
    const requests = random(120),
      people = 1 + random(30),
      skew = 1 + random(4);
    for (let i = 0; i < requests; i++) {
      const person = `人物${random(people)}`;
      for (const table of tables) {
        const cells = Object.values(table);
        const c = cells[Math.floor(random(cells.length) / skew)]!;
        c.n++;
        c.people.add(person);
      }
    }
    const before = tables.map(maskCounts);
    const masked = before.map((counts) =>
      Object.keys(counts).filter((key) => counts[key] === null),
    );
    for (const [t, table] of tables.entries()) {
      // 見える区分は、どれも5人以上・5件以上。
      for (const [key, n] of Object.entries(before[t]!))
        if (n !== null) {
          shown++;
          expect(table[key]!.people.size).toBeGreaterThanOrEqual(5);
          expect(Math.abs(n - table[key]!.n)).toBeLessThanOrEqual(2);
        }
      for (const key of masked[t]!) {
        hidden++;
        // 伏せた区分に受付者の記録がない申請が何件増えても、どの表の出力も変わらない。
        // つまり、出力だけからは件数の上限が分からず、少数だったとも決まらない。
        const more = tables.map((other, o) => {
          const at = o === t ? key : masked[o]![0]!;
          return { ...other, [at]: { ...other[at]!, n: other[at]!.n + 1000 } };
        });
        expect(more.map(maskCounts)).toEqual(before);
      }
    }
  }
  expect(Math.min(hidden, shown)).toBeGreaterThan(1000);
});

test("少人数の区分は件数が多くても伏せ、1つだけ伏せた形にはしない", () => {
  expect(maskCounts({ a: cell(40, 4), b: cell(12), c: cell(31) })).toEqual({
    a: null,
    b: null,
    c: 30,
  });
  expect(maskCounts({ a: cell(0), b: cell(12), c: cell(31) })).toEqual({
    a: null,
    b: 10,
    c: 30,
  });
  // 伏せる区分がない表でも、区分の合計から母数が分からないように2つを伏せる。
  expect(maskCounts({ a: cell(50), b: cell(12), c: cell(31) })).toEqual({
    a: 50,
    b: null,
    c: null,
  });
});
