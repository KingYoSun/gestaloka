import { defaultDice } from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { judgeCraft } from "../../packages/server/src/llm/craft.js";

const item = { id: "ore", label: "青い鉱石", count: 1 };
const input = {
  actor: "actor",
  text: "青い鉱石を一つ砕いて顔料を作る",
  product: { label: "青い顔料", basis: "青い鉱石の粉" },
  consume: [item],
  facts: [
    {
      node: { id: "actor" },
      states: [{ node: { text: "手首の古傷が痛む" } }],
      belongings: {
        items: [{ ...item, basis: "砕いても青さが残る" }],
        skills: [{ text: "硬い石を細かく割る技法" }],
      },
    },
    { node: { id: "event", text: "花崗岩を砕いた" }, experiencedBy: "actor" },
  ],
  rules: { criteria: "非公開の難易度基準" },
};
function model(scores: Record<string, number>) {
  return {
    decision: decisionSettings({ LLM_DECISION_MODEL: "fixture" }),
    decide: vi
      .fn<Parameters<typeof judgeCraft>[0]["decide"]>()
      .mockResolvedValue({
        forbidden: 0,
        overclaim: 0,
        materialConflict: 0,
        risk: 0,
        ...scores,
      }),
  };
}

test.each<[Record<string, number>, number]>([
  [{}, 10],
  [{ skill: 0.5, practice: 0.5, property: 0.5 }, 10],
  [{ skill: 0.8 }, 12],
  [{ practice: 1 }, 12],
  [{ skill: 1, practice: 1 }, 12],
  [{ property: 1 }, 11],
  [{ adverse: 1 }, 9],
  [{ scale: 1 }, 8],
  [{ skill: 1, practice: 1, property: 1, adverse: 1, scale: 1 }, 10],
])("3d6で根拠 %j の成功上限は %i", async (scores, successThrough) => {
  const result = await judgeCraft(model(scores), "request", defaultDice, input);
  expect(result).toMatchObject({ successThrough });
});

test.each([
  ["石を砕く", 0.8, true],
  ["粉が百年変色しない", 0.1, false],
  ["昔も石を砕いた", 0.5, false],
  ["石を削る", undefined, false],
  [input.text, 1, false],
  [undefined, 1, false],
] as const)(
  "実演に残すのは今回の工程だけ（%s）",
  async (method, score, saved) => {
    const client = model(score === undefined ? {} : { methodSupported: score });
    const result = await judgeCraft(client, "request", defaultDice, {
      ...input,
      method,
    });
    expect(client.decide).toHaveBeenCalledTimes(1);
    const [, , state, questions] = client.decide.mock.calls[0]!;
    if (method && method !== input.text) {
      expect(state).toMatchObject({ method });
      expect(questions).toHaveProperty("methodSupported");
    }
    expect(result).toMatchObject({
      successThrough: 10,
      performed:
        "青い鉱石を加工して青い顔料を作った。" +
        (saved ? "工程は「石を砕く」。" : ""),
    });
  },
);

test("材料を元のまま残品にも指定した申請は意味照合の前に差し戻す", async () => {
  const client = model({});
  const result = await judgeCraft(client, "request", defaultDice, {
    ...input,
    consume: [{ ...item, leaves: item.label }],
  });
  expect(result).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
  expect(client.decide).not.toHaveBeenCalled();
});

test("技能も本人の実演もない場合は肯定の回答だけで加点しない", async () => {
  const result = await judgeCraft(
    model({ skill: 1, practice: 1 }),
    "request",
    defaultDice,
    {
      ...input,
      facts: [
        { node: { id: "actor" }, belongings: { items: [item], skills: [] } },
        { node: { id: "event", text: "石を砕いた" }, experiencedBy: "other" },
      ],
    },
  );
  expect(result).toMatchObject({ successThrough: 10 });
});

test("照合と補正を一度に問い、本人向けの説明に内部資料の原文を出さない", async () => {
  const m = model({ skill: 1, adverse: 1 });
  const result = await judgeCraft(m, "request", defaultDice, input);
  expect(m.decide).toHaveBeenCalledTimes(1);
  const [id, , , questions] = m.decide.mock.calls[0]!;
  expect(Object.keys(questions).sort()).toEqual([
    "adverse",
    "forbidden",
    "materialConflict",
    "overclaim",
    "practice",
    "property",
    "risk",
    "scale",
    "skill",
  ]);
  if ("reason" in result) throw new Error(result.message);
  expect(result.thresholdBasis).toContain(item.label);
  expect(result.thresholdBasis).not.toMatch(/古傷|技法|非公開/);
  await judgeCraft(m, "request", defaultDice, { ...input });
  await judgeCraft(m, "request", defaultDice, {
    ...input,
    text: "青い鉱石を削って顔料を作る",
  });
  expect(m.decide.mock.calls[1]![0]).toBe(id);
  expect(m.decide.mock.calls[2]![0]).not.toBe(id);
});

test.each(["forbidden", "overclaim", "materialConflict", "risk"])(
  "失敗時の状態を提案していない案で、%s の肯定と判定不能を区別する",
  async (key) => {
    const judge = (score: number) =>
      judgeCraft(model({ [key]: score }), "request", defaultDice, input);
    expect(await judge(0.5)).toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
    expect(await judge(1)).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
  },
);

test("2d8の基本は9、危険がある場合のファンブル上限は最小の2", async () => {
  const pool = { count: 2, sides: 8 };
  const proposal = { ...input, fumble: { text: "指に擦り傷が残る" } };
  const result = await judgeCraft(
    model({ risk: 1 }),
    "request",
    pool,
    proposal,
  );
  expect(result).toMatchObject({ successThrough: 9, fumble: { through: 2 } });
  expect(
    await judgeCraft(model({}), "request", pool, proposal),
  ).not.toHaveProperty("fumble");
});

test("1d2は加点でも減点でも成功上限を1に収める", async () => {
  for (const m of [model({ skill: 1 }), model({ scale: 1 })]) {
    const result = await judgeCraft(
      m,
      "request",
      { count: 1, sides: 2 },
      input,
    );
    expect(result).toMatchObject({ successThrough: 1 });
  }
});
