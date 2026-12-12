import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  assembleDiceResult,
  prepareDiceAdjudication,
} from "../../packages/server/src/llm/dice-adjudication.js";
import {
  explorePrompt,
  workMaterialPrompt,
  decidePrompt,
} from "../../packages/server/src/llm/dice-instructions.js";

const messages = (system: string, input: unknown) => [
  { role: "system" as const, content: system },
  { role: "user" as const, content: JSON.stringify(input) },
];
test("一括作成の確定値を該当する案だけに結合し、材料指定と差し戻しを保つ", async () => {
  const peg = randomUUID(),
    model = "meta/muse-ember";
  const split = vi.fn(),
    decide = vi.fn(async () => ({
      material0: 0.98,
      material1: 0.1,
      material2: 0.96,
      detail0: 0.92,
      detail1: 0.93,
      detail2: 0.96,
      individual0: 1,
    }));
  const { messages: prepared, assembly } = await prepareDiceAdjudication(
    "world-creation-dice",
    messages(workMaterialPrompt + decidePrompt, {
      proposals: [
        { text: "落ち葉を拾う" },
        { text: "杭を削る", declaredMaterials: [{ id: peg, count: 2 }] },
        { text: "案を審査する" },
      ],
    }),
    model,
    "hash",
    split,
    decide,
  );
  expect(split).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledTimes(1);
  expect(prepared[0]?.content).not.toContain(decidePrompt);
  expect(JSON.parse(prepared[1]!.content).fieldJudgments.fixed).toEqual([
    { requiredMaterials: [] },
    {},
    { requiredMaterials: [] },
  ]);
  const raw = {
    settings: [
      { successThrough: 12 },
      { successThrough: 8, requiredMaterials: [{ id: peg, count: 2 }] },
      { reject: "案の具体的な内容が必要です。" },
    ],
  };
  expect(assembleDiceResult(raw, "world-creation-dice", assembly)).toEqual({
    settings: [
      { successThrough: 12, requiredMaterials: [] },
      { successThrough: 8, requiredMaterials: [{ id: peg, count: 2 }] },
      raw.settings[2],
    ],
  });
  expect(() =>
    assembleDiceResult(
      { settings: [{ requiredMaterials: [] }, ...raw.settings.slice(1)] },
      "world-creation-dice",
      assembly,
    ),
  ).toThrow("確定済み");
});

test("材料なしは、申請に挙がる手持ちの品がすべて残ると決まった案だけで確定する", async () => {
  const jar = randomUUID(),
    ladle = randomUUID(),
    stored = randomUUID();
  const { messages: prepared } = await prepareDiceAdjudication(
    "world-creation-dice",
    messages(workMaterialPrompt, {
      nodes: [
        {
          belongings: {
            items: [
              { id: jar, label: "空き瓶", count: 1 },
              { id: ladle, label: "ひしゃく", count: 1 },
            ],
          },
        },
      ],
      proposals: [
        {
          text: "空き瓶に染料を満たす",
          declaredMaterials: [{ id: jar, count: 1 }],
        },
        { text: "ひしゃくで染料をすくい、空き瓶に満たす" },
        {
          text: "離れた棚の鉢に染料を満たす",
          declaredMaterials: [{ id: stored, count: 1 }],
        },
        {
          text: "ひしゃくで砂をすくう",
          declaredMaterials: [{ id: ladle, count: 1 }],
        },
      ],
    }),
    "meta/muse-ember",
    "hash",
    vi.fn(),
    async () => ({
      material0: 0.87,
      retain0x0: 0.72,
      material1: 0.87,
      retain1x0: 0.3,
      retain1x1: 0.9,
      material2: 0.87,
      material3: 0.87,
      retain3x0: 0.9,
    }),
  );
  expect(prepared[0]?.content).toContain(workMaterialPrompt);
  expect(JSON.parse(prepared[1]!.content).fieldJudgments).toEqual({
    fixed: [{}, {}, {}, { requiredMaterials: [] }],
    hints: [{}, { retainedItems: [ladle] }, {}, { retainedItems: [ladle] }],
  });
});

test("探索は候補IDと系統を結合し、新地点から先へ通じる道はGMが記述する", async () => {
  const gate = randomUUID(),
    hill = randomUUID(),
    placeId = randomUUID(),
    routeId = randomUUID();
  const { messages: prepared, assembly } = await prepareDiceAdjudication(
    "world-explore-dice",
    messages(explorePrompt, {
      text: "丘への通路を調べる",
      placeId,
      routeId,
      neighbors: [
        { id: gate, label: "門" },
        { id: hill, label: "丘" },
      ],
      placeSeriesByPlace: { [gate]: "丘陵" },
    }),
    "meta/muse-ember",
    "hash",
    vi.fn(),
    async () => ({
      same0: 0.91,
      same1: 0.04,
      series0: 0.92,
      link0: 0.05,
      link1: 0.92,
    }),
  );
  expect(prepared[0]?.content).toContain("既知の道筋の途中");
  const path = {
    op: "describe",
    target: placeId,
    mark: "route",
    about: [hill],
    text: "通路から丘へ登る",
  };
  const ops = [
    { op: "revise", id: routeId, text: "門からの道" },
    { op: "describe", target: placeId, text: "石の通路" },
    path,
  ];
  expect(assembleDiceResult({ ops }, "world-explore-dice", assembly)).toEqual({
    sameAs: gate,
    ops: [
      ...ops,
      {
        op: "describe",
        target: placeId,
        mark: "place-series",
        text: "丘陵",
      },
    ],
  });
});

test("状態欄以外から抜粋した候補は元の申請状態でJevに問い直し、未確定分を最終GMに渡す", async () => {
  const targetId = randomUUID(),
    proposedState = "対象は仕切りの中にいる",
    action = "門を閉める";
  const split = vi.fn(async () =>
    JSON.stringify({
      stateCandidates: [{ sourceSpan: action, stateText: "門が閉じている" }],
    }),
  );
  const decide = vi.fn(async () => ({ s1_move: 0.49, s1_bound: 0.35 }));
  const { assembly, messages: prepared } = await prepareDiceAdjudication(
    "world-opposition-dice",
    messages('条件は{id:"$effect"}、$actor.directPlaceIdで同所を照合する。', {
      action,
      affected: [targetId],
      changes: { targetId, state: proposedState },
      materials: [{ node: { id: targetId, text: "対象" } }],
    }),
    "meta/muse-ember",
    "hash",
    split,
    decide,
  );
  expect(split).toHaveBeenCalledWith({ target: "対象", action, proposedState });
  expect(decide).toHaveBeenCalledTimes(1);
  expect(
    JSON.parse(prepared[1]!.content).fieldJudgments.stateCandidates,
  ).toEqual([
    {
      id: "s1",
      sourceSpan: proposedState,
      stateText: proposedState,
      restrictions: [],
      whileEffect: false,
    },
  ]);
  expect(prepared[0]?.content).toContain("振りほどく");
  const own = {
    ops: [
      {
        op: "describe",
        target: targetId,
        text: "仕切りの中にいる",
        commandRestrictions: ["move"],
        while: { id: "$effect" },
      },
    ],
  };
  expect(assembleDiceResult(own, "world-opposition-dice", assembly)).toEqual(
    own,
  );
});
