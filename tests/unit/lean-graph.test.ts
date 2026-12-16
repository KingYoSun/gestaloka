import { expect, test } from "vitest";
import {
  bindingError,
  bindingPeriods,
  checkGraph,
  validateBindings,
  validateConnection,
  type WorldEdge,
  type WorldNode,
} from "../../packages/server/src/world/model.js";

test("下書きと確定で、同じ組み合わせの端点と関係を受け付ける", async () => {
  const kinds = ["existence", "script", "event", "condition"] as const;
  const nodes = new Map(
    kinds.map((kind) => [kind, { kind, text: kind, id: kind } as WorldNode]),
  );
  const links: [WorldEdge["kind"], WorldEdge["role"]?][] = [
    ["has"],
    ["has", "skill"],
    ["has", "summary"],
    ["has", "use"],
    ["effect"],
    ["happen"],
    ["see"],
    ["required"],
    ["status", "content"],
    ["status", "about"],
    ["interpret", "content"],
    ["interpret", "about"],
  ];
  for (const source of kinds)
    for (const target of kinds)
      for (const [kind, role] of links) {
        const edge = {
          id: "link",
          source,
          target,
          period: { from: 0 },
          kind,
          role,
        };
        const result = await checkGraph([0], [], [edge], nodes, []);
        const draft = () =>
          validateConnection(edge, nodes.get(source)!, nodes.get(target)!);
        if (result.invalidEdge === null) expect(draft).not.toThrow();
        else expect(draft).toThrow("接続形式が不正");
      }
});

test("解釈の対象は期間をつないでよく、途中に空きがあれば拒む", async () => {
  const link = (from: number, until?: number): WorldEdge => ({
    id: "link",
    kind: "interpret",
    source: "entry",
    target: "place",
    role: "about",
    period: { from, until },
  });
  const content: WorldEdge = {
    ...link(2),
    role: "content",
    source: "actor",
    target: "entry",
  };
  for (const edges of [
    [content, link(5), link(1, 5)],
    [content, link(1, 4), link(5)],
    [content],
    [link(1)],
    [content, link(1, Number.MAX_SAFE_INTEGER)],
  ]) {
    const terms = bindingPeriods("interpret", "entry", edges);
    const result = await checkGraph([], [], [], new Map(), [terms]);
    const draft = () => validateBindings("interpret", "entry", edges);
    if (result.invalidBinding)
      expect(draft).toThrow(
        bindingError("interpret", "entry", result.invalidBinding[1]),
      );
    else expect(draft).not.toThrow();
  }
});

test("既存のIDは使い直さず、取り置き済みの品は移動・改名も防ぐ", async () => {
  const row = {
    held: 2,
    added: [1, 1],
    count: 4,
    before: "糸",
    after: "糸",
    moving: false,
  };
  const compare = (item: typeof row) =>
    checkGraph([0, 0], [item], [], new Map(), []);
  expect((await checkGraph([0, 1], [], [], new Map(), [])).fresh).toBe(false);
  expect(await compare(row)).toMatchObject({
    fresh: true,
    protectedStock: true,
  });
  for (const change of [{ moving: true }, { after: "絹糸" }, { count: 3 }])
    expect((await compare({ ...row, ...change })).protectedStock).toBe(false);
  expect(
    (await compare({ ...row, held: 0, moving: true })).protectedStock,
  ).toBe(true);
});
