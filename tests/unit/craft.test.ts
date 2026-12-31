import { randomUUID } from "node:crypto";
import { defaultDice, type SelectionPreview } from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { craftFits, judgeCraft } from "../../packages/server/src/llm/craft.js";
import { withExtension } from "../../packages/server/src/llm/checks.js";
import {
  Measured,
  selection,
  type Evidence,
} from "../../packages/server/src/llm/selection.js";
import { decisionRequest } from "../../packages/server/src/llm/decision-request.js";
import {
  skillPractice,
  skillReplacement,
} from "../../packages/server/src/runtime/choice-actions.js";
import { shortId } from "../../packages/server/src/runtime/judgment-materials.js";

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
        skills: [{ id: "stone", text: "硬い石を細かく割る技法" }],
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
        personEffect: 0,
        overclaim: 0,
        materialConflict: 0,
        feasible: 1,
        recorded: 0,
        fabled: 0,
        boundless: 0,
        precious: 0,
        supplyLimit: 1,
        risk: 0,
        ...scores,
      }),
  };
}

test.each([
  [
    "窓のない地下室で、昼でも真っ暗。",
    false,
    1,
    9,
    "常に暗い場所での視界不足-1",
  ],
  ["窓のない地下室で、昼でも真っ暗。", true, 0, 10, "基本の難易度"],
])(
  "製作でも、場所の説明と使う灯りで視界不足を照合する（%s、灯り=%s）",
  async (description, lantern, darkness, through, basis) => {
    const m = model({ darkness });
    const place = { name: "地下の作業台", description: [description] };
    const environment = { placeId: "room" };
    const room = {
      node: { id: "room", text: place.name },
      states: [{ node: { text: description } }],
    };
    const result = await judgeCraft(m, "request", defaultDice, {
      ...input,
      text: (lantern ? "手提げ灯に火をともして、" : "") + input.text,
      facts: [
        room,
        ...(lantern
          ? [
              {
                ...input.facts[0]!,
                belongings: {
                  items: [item, { id: "lamp", label: "手提げ灯" }],
                  skills: [],
                },
              },
            ]
          : input.facts),
      ],
      rules: { ...input.rules, environment },
    });
    expect(result).toMatchObject({
      successThrough: through,
      thresholdBasis: `青い鉱石を使う青い顔料の製作。${basis}。`,
    });
    const [, , state, questions] = m.decide.mock.calls.find(
      (call) => call[3].adverse,
    )!;
    const [, , lightingState] = m.decide.mock.calls.find(
      (call) => call[3].darkness,
    )!;
    expect(state).not.toHaveProperty("rules.environment", expect.anything());
    expect(lightingState).toMatchObject({ environment: { place } });
    const comparison = model({});
    await judgeCraft(comparison, "comparison", defaultDice, input);
    const baseline = comparison.decide.mock.calls[0]![3];
    for (const key of ["preparation", "property"]) {
      expect(baseline[key]).toBeDefined();
      expect(questions[key]).toEqual(baseline[key]);
    }
  },
);

test.each([false, true])(
  "製作の必須資料と暗さの追記が収まらない時は夜だけの暗さを除く短縮版を送る（地域の環境=%s）",
  async (regional) => {
    const room = {
      node: { id: "room", text: "地下にある作業台" },
      states: [{ node: { text: "昼も外光が届かない。" } }],
    };
    const place = {
      name: room.node.text,
      description: ["昼も外光が届かない。"],
    };
    const regionalText = "谷沿いの町。\n冷たい風が吹く。";
    const environment = {
      placeId: "room",
      ...(regional && { text: regionalText, place }),
    };
    const plan = (size: number, current = true) => ({
      ...input,
      fumble: { text: "手を打つ。" },
      facts: [...input.facts, room],
      rules: {
        ...input.rules,
        premise: "町".repeat(size),
        environment: current ? environment : undefined,
      },
    });
    let low = 0;
    let high = 10_000;
    while (high - low > 1) {
      const size = Math.floor((low + high) / 2);
      if (craftFits("fixture", plan(size), defaultDice, "compact")) low = size;
      else high = size;
    }
    expect(craftFits("fixture", plan(low))).toBe(true);
    expect(craftFits("fixture", plan(low), defaultDice, "preferred")).toBe(
      false,
    );
    expect(craftFits("fixture", plan(high))).toBe(false);
    const baseline = model({});
    const fallback = model({ darkness: 1, adverse: 1 });
    await judgeCraft(baseline, "baseline", defaultDice, plan(low, false));
    const result = await judgeCraft(
      fallback,
      "fallback",
      defaultDice,
      plan(low),
    );
    const primary = (client: ReturnType<typeof model>) =>
      client.decide.mock.calls
        .filter((call) => !call[3].darkness)
        .map(([, , state, questions]) =>
          decisionRequest("fixture", state, questions),
        );
    const expected = primary(baseline)[0]!.questions;
    const compact = primary(fallback)[0]!;
    for (const [key, before] of Object.entries(expected)) {
      const question = compact.questions[key]!;
      if (/^(adverse|risk|riskMinor|riskSevere|fumbleFits)$/.test(key)) {
        expect(question.instructions).toContain("夜などの一時的な暗さは");
        expect(Buffer.byteLength(question.instructions)).toBe(
          Buffer.byteLength(before.instructions),
        );
        expect(question.criteria).toEqual(before.criteria);
      } else expect(question).toEqual(before);
    }
    if (regional)
      expect(compact.state).toMatchObject({
        rules: { environment: { text: regionalText, place } },
      });
    else expect(compact.state).toEqual(primary(baseline)[0]!.state);
    expect(fallback.decide.mock.calls.some((call) => call[3].darkness)).toBe(
      true,
    );
    expect(result).toMatchObject({ successThrough: 9 });
  },
);

test("長い製作でも主照会の資料を保ち、別照会の暗さを不利に反映する", async () => {
  const place = {
    name: "窓のない地下室",
    description: ["昼でも外光が届かない。"],
  };
  const plan = {
    ...input,
    facts: [
      ...input.facts,
      {
        node: { id: "room", text: place.name },
        states: place.description.map((text) => ({ node: { text } })),
      },
    ],
    rules: {
      ...input.rules,
      premise: "山の麓に町がある。".repeat(700),
    },
  };
  const dark = {
    ...plan,
    rules: {
      ...plan.rules,
      environment: { placeId: "room" },
    },
  };
  expect(craftFits("fixture", plan)).toBe(true);
  expect(craftFits("fixture", dark)).toBe(true);
  const base = model({});
  const after = model({ darkness: 1 });
  await judgeCraft(base, "base", defaultDice, plan);
  const result = await judgeCraft(after, "after", defaultDice, dark);
  const primary = (client: ReturnType<typeof model>) => {
    const [, , state, questions] = client.decide.mock.calls.find(
      (call) => call[3].adverse,
    )!;
    return decisionRequest("fixture", state, questions);
  };
  expect(
    JSON.stringify(primary(after)).replaceAll(
      "夜などの一時的な暗さは数えない。",
      "",
    ),
  ).toBe(JSON.stringify(primary(base)));
  const [, , lighting] = after.decide.mock.calls.find(
    (call) => call[3].darkness,
  )!;
  expect(lighting).toMatchObject({
    environment: { place },
    items: [expect.objectContaining({ label: item.label })],
  });
  expect(lighting).not.toHaveProperty("premise");
  expect(result).toMatchObject({
    successThrough: 9,
    thresholdBasis: expect.stringContaining("常に暗い場所での視界不足-1"),
  });
});

test("製作では選んだ技能・経験・材料だけを加点に使い、不利と消費の照合は常に残す", async () => {
  const m = model({ skill: 1, practice: 1, property: 1, adverse: 1 });
  const ask = (evidence: Evidence) =>
    selection.run({ actor: input.actor, picks: {}, evidence }, () =>
      judgeCraft(m, "request", defaultDice, {
        ...input,
        consume: [{ ...item, leaves: "割れた欠片" }],
        facts: [
          { ...input.facts[0]!, belongings: { items: [item], skills: [] } },
        ],
      }),
    );
  expect(await ask([])).toMatchObject({ successThrough: 9 });
  const questions = m.decide.mock.calls[0]![3];
  expect(questions).toHaveProperty("materialConflict");
  for (const key of ["skill", "property", "practice"])
    expect(questions).not.toHaveProperty(key);
  // 補正の行に、効いた記録の呼び名が付く（ADR-230）。
  expect(await ask([{ kind: "item", ...item }])).toMatchObject({
    successThrough: 10,
    thresholdBasis: expect.stringContaining(`材料の性質（${item.label}）+1`),
  });
  for (const kind of ["skill", "experience"] as const) {
    const skill = kind === "skill";
    const id = skill ? "stone" : "event";
    expect(await ask([{ id, kind, label: "石を砕く" }])).toMatchObject({
      successThrough: 11,
      thresholdBasis: expect.stringContaining(
        `${skill ? "使える技能" : "同じ工程の実演"}（石を砕く）+2`,
      ),
    });
    const key = skill ? "skill" : "practice";
    const [, , state, extra] = m.decide.mock.calls.at(-1)!;
    expect(Object.keys(extra)).toEqual([key]);
    expect(state).toMatchObject({ evidence: { id, kind } });
    expect(m.decide.mock.calls.at(-2)).toEqual(m.decide.mock.calls[0]);
  }
  expect(await judgeCraft(m, "internal", defaultDice, input)).toMatchObject({
    successThrough: 12,
  });
});
test("技能の題材と世界の規則は別枠で照合し、各照会が収まれば合計で止めない", async () => {
  const evidence: Evidence = [
    { kind: "item", id: item.id, label: item.label, detail: "青".repeat(1400) },
  ];
  const plan = {
    ...input,
    text: "青い鉱石の扱いを学ぶ",
    product: undefined,
    consume: [],
    operations: [
      {
        type: "learn" as const,
        person: input.actor,
        text: "鉱石の扱い",
        basis: "青い鉱石の扱いを学ぶ",
      },
    ],
    rules: { premise: "x".repeat(22000) },
  };
  const m = model({ skillConflict: 0 });
  await selection.run(
    { actor: input.actor, picks: { subject: item.id }, evidence },
    async () => {
      expect(craftFits("fixture", plan)).toBe(true);
      await judgeCraft(m, "separate", defaultDice, plan);
    },
  );
  const packets = m.decide.mock.calls.map(([, , state, qs]) =>
    JSON.stringify(decisionRequest("fixture", state, qs)),
  );
  expect(packets).toHaveLength(2);
  expect(packets[0]).toContain(plan.rules.premise);
  expect(packets[1]).toContain("青".repeat(1400));
  expect(packets.every((p) => Buffer.byteLength(p) <= 30720)).toBe(true);
  expect(Buffer.byteLength(packets.join(""))).toBeGreaterThan(30720);
});

test("製作の照会だけ参照を短くし、本文の参照と再送の識別を保つ", async () => {
  const id = randomUUID(),
    place = randomUUID();
  const client = model({});
  const craft = async (material: string, text = input.text) => {
    await judgeCraft(client, "same", defaultDice, {
      ...input,
      text,
      consume: [{ ...item, id: material }],
      facts: [
        {
          node: { id: input.actor },
          states: [{ about: [place] }],
          belongings: { items: [{ ...item, id: material }], skills: [] },
        },
        { node: { id: place } },
      ],
    });
    const [requestId, , state, q] = client.decide.mock.calls.at(-2)!;
    expect(state).toMatchObject({ consume: [{ id: material }] });
    return { requestId, sent: decisionRequest("fixture", state, q).state };
  };
  const first = await craft(id);
  expect(first.sent).toMatchObject({
    consume: [{ id: "@1" }],
    items: [{ id: "@1" }],
    self: { states: [{ about: ["@2"] }] },
    context: [{ node: { id: "@2" } }],
  });
  expect(await craft(id)).toEqual(first);
  const second = await craft(randomUUID());
  expect(second.sent).toEqual(first.sent);
  expect(second.requestId).not.toBe(first.requestId);
  const history = {
    rules: {
      recentAttempts: { [id]: [{ action: "石を砕いた", success: true }] },
    },
    context: [{ node: { id } }],
  };
  expect(
    decisionRequest("fixture", history, client.decide.mock.calls[0]![3]).state,
  ).toEqual(history);
  for (const ref of [id, shortId(id), "@1"]) {
    const { sent } = await craft(id, "材料は" + ref);
    expect(sent).toMatchObject({ attempt: "材料は" + ref, consume: [{ id }] });
  }
});

test.each<[Record<string, number>, number]>([
  [{}, 10],
  [{ skill: 0.5, practice: 0.5, property: 0.5 }, 10],
  [{ skill: 0.8 }, 12],
  [{ practice: 1 }, 12],
  [{ skill: 1, practice: 1 }, 12],
  [{ property: 1 }, 11],
  [{ adverse: 1 }, 9],
  [{ reach: 0.2 }, 10],
  [{ reach: 0.61 }, 6],
  [{ reach: 1 }, 3],
  [{ skill: 1, property: 1, reach: 0.48 }, 9],
  [{ skill: 1, practice: 1, property: 1, adverse: 1, reach: 1 }, 3],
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

test("支払った現物と数量は購入の経験になり、厳格審査で裏付けがなければ抽選しない", async () => {
  const purchase = {
    ...input,
    text: "青い鉱石2個で顔料を買う",
    consume: [{ ...item, count: 2, purpose: "payment" as const }],
    rules: { strict: "独立した裏付けを求める" },
  };
  const judge = (scores: Record<string, number>) =>
    judgeCraft(model(scores), "request", defaultDice, purchase);
  expect(await judge({})).toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
  expect(await judge({ strict: 0.2 })).toMatchObject({
    reason: "ITEM_POLICY_REJECTED",
  });
  expect(await judge({ strict: 0.8 })).toMatchObject({
    performed: "青い鉱石2個と引き換えに青い顔料を得た。",
  });
});

test("材料と同じ呼称の残品は、使っても減らない品として扱い、断らずに抽選へ進める", async () => {
  const client = model({});
  const result = await judgeCraft(client, "request", defaultDice, {
    ...input,
    consume: [{ ...item, leaves: item.label }],
  });
  expect(client.decide.mock.calls[0]![2]).toMatchObject({
    consume: [],
    sources: [{ id: item.id, purpose: "source" }],
  });
  expect(result).toMatchObject({ successThrough: 10, requiredMaterials: [] });
});

test("文章の申請は、材料からの加工か現地での採取だと分かるときだけ、手段が明らかに成り立たないかを確かめる", async () => {
  const place = { id: "place", label: "崖下" };
  const judge = async (consume: object[], feasible = 0.2) => {
    const m = model({ feasible });
    const result = await judgeCraft(m, "request", defaultDice, {
      ...input,
      locations: [place.id],
      consume: consume as (typeof item)[],
    });
    return {
      result,
      asked: m.decide.mock.calls.some(([, , , qs]) => "feasible" in qs),
    };
  };
  for (const consume of [[item], [place]]) {
    const { result } = await judge(consume);
    expect(result).toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
    // 断るときは、確かめた内容と合わない点を示す。
    expect((result as { message: string }).message).toMatch(
      /得る品「青い顔料」×1.*に合わない点があります/,
    );
    expect((await judge(consume, 0.21)).result).toMatchObject({
      successThrough: 10,
    });
  }
  // 取り寄せ・持ち出しと、現地の物に手持ちの材料を合わせる試みは、この設問の対象にしない。
  for (const consume of [
    [],
    [{ ...item, purpose: "payment" }],
    [{ ...item, purpose: "source", leaves: "残り" }],
    [item, place],
  ])
    expect(await judge(consume)).toMatchObject({
      result: { successThrough: 10 },
      asked: false,
    });
});

test("断った理由に、サーバーが読み取った品・個数・残品と合わなかった点を載せる", async () => {
  const leaving = { ...input, consume: [{ ...item, leaves: "割れた欠片" }] };
  for (const [key, plan, subject] of [
    ["materialConflict", leaving, "使う品と、加工後に残る品の対応"],
    ["materialConflict", { ...input, consume: [] }, "materials"],
    ["forbidden", input, "手段と世界の制約の整合性"],
    ["overclaim", input, "今回の成果の効力と世界の決まりの範囲"],
  ] as const) {
    const result = (await judgeCraft(
      model({ [key]: 0.8 }),
      "request",
      defaultDice,
      plan as typeof input,
    )) as { reason: string; message: string };
    expect(result.reason).toBe("ITEM_POLICY_REJECTED");
    expect(result.message).toContain("得る品「青い顔料」×1");
    expect(result.message).toContain(
      plan === leaving
        ? "「青い鉱石」×1（残る品「割れた欠片」）"
        : plan === input
          ? "消費する品「青い鉱石」×1"
          : "消費する品なし",
    );
    expect(result.message).toContain(subject);
  }
});

test("技能も本人の実演もなければ加点を尋ねず、肯定の回答だけで加点しない", async () => {
  const client = model({ skill: 1, practice: 1 });
  const result = await judgeCraft(client, "request", defaultDice, {
    ...input,
    facts: [
      { node: { id: "actor" }, belongings: { items: [item], skills: [] } },
      { node: { id: "event", text: "石を砕いた" }, experiencedBy: "other" },
    ],
  });
  const questions = client.decide.mock.calls[0]![3];
  expect(questions).not.toHaveProperty("skill");
  expect(questions).not.toHaveProperty("practice");
  expect(result).toMatchObject({ successThrough: 10 });
});

test("照合と補正をまとめて問い、材料の適合だけを分け、本人向けの説明に内部資料の原文を出さない", async () => {
  const m = model({ skill: 1, adverse: 1 });
  const result = await judgeCraft(m, "request", defaultDice, input);
  expect(m.decide).toHaveBeenCalledTimes(2);
  const [id, , , questions] = m.decide.mock.calls[0]!;
  expect(Object.keys(m.decide.mock.calls[1]![3])).toEqual(["feasible"]);
  expect(Object.keys(questions).sort()).toEqual([
    "adverse",
    "forbidden",
    "materialConflict",
    "overclaim",
    "personEffect",
    "practice",
    "preparation",
    "property",
    "reach",
    "risk",
    "riskMinor",
    "riskSevere",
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
  expect(m.decide.mock.calls[2]![0]).toBe(id);
  expect(m.decide.mock.calls[4]![0]).not.toBe(id);
});

test("失敗時の状態案がない製作は、同席者や過去の実演と今回の本人を区別する", async () => {
  const m = model({ risk: 0.21 });
  const rules = { fumble: "失敗すると本人に残る負傷を対象とする" };
  const result = await judgeCraft(m, "risk", defaultDice, {
    ...input,
    rules,
    facts: [
      {
        node: { id: "other" },
        states: [{ node: { text: "手に切り傷がある" } }],
      },
      ...input.facts,
    ],
  });
  expect(result).toMatchObject({ successThrough: 10 });
  expect(result).not.toHaveProperty("fumble");
  const [, , state, q] = m.decide.mock.calls[0]!;
  expect(state).toMatchObject({
    rules,
    self: { node: { id: input.actor }, states: input.facts[0]!.states },
    context: [{ node: { id: "other" } }],
    practice: [{ experiencedBy: input.actor }],
  });
  expect(q.risk!.instructions).toMatch(/self.*ダイス/);
  expect(q.preparation!.instructions).toContain("attempt");
  for (const question of [q.riskMinor!, q.riskSevere!]) {
    expect(question.instructions).toContain("害が特定できる場合に限り");
    expect(question.criteria.false).toContain("危険なし");
  }
});

test("材料の別名や数量差、同名の別物、個別の状態や由来を判定資料に残す", async () => {
  const client = model({});
  const node = { id: item.id, kind: "existence", text: item.label, count: 1 };
  const record = { node, states: [] };
  const distinct = [
    { ...record, node: { ...node, id: "another" } },
    { ...record, node: { ...node, count: 2 } },
    { ...record, node: { ...node, text: "別の呼称" } },
    { ...record, node: { ...node, origin: "入手した経緯" } },
    { node, states: [{ node: { text: "水に濡れている" } }] },
  ];
  await judgeCraft(client, "r", defaultDice, {
    ...input,
    facts: [...input.facts, record, ...distinct],
  });
  const state = client.decide.mock.calls[0]![2];
  expect(state).toMatchObject({
    consume: [item],
    items: [item],
    self: { node: { id: "actor" } },
    context: distinct,
  });
});

test("同名材料の使用数は現物ごとに分け、生産元や残りの在庫を加えない", async () => {
  const client = model({});
  const source = { ...item, id: "source", purpose: "source" as const };
  const second = {
    id: "second",
    label: item.label,
    available: 4,
    count: 2,
    leaves: "短い芯",
  };
  const supplied = { id: item.id, label: item.label, available: 1 };
  const result = await judgeCraft(client, "split", defaultDice, {
    ...input,
    consume: [second, source, supplied],
  });
  const [, , state] = client.decide.mock.calls[0]!;
  expect(state).toMatchObject({
    consume: [
      { ...second, remaining: 2, leavesCount: 2 },
      { ...supplied, count: 1, remaining: 0 },
    ],
    sources: [source],
  });
  expect(result).toMatchObject({
    requiredMaterials: [
      { id: second.id, count: 2, leaves: second.leaves },
      { id: item.id, count: 1 },
    ],
  });
});

test.each([true, false])(
  "残品を使い切りと申告しない限り照合し、失敗時の状態は提案した場合だけ説明する（単品 %s）",
  async (single) => {
    const m = model({});
    for (const leaves of [null, "空き袋", undefined]) {
      await judgeCraft(m, "request", defaultDice, {
        ...input,
        ...(!single && {
          product: undefined,
          operations: [
            { type: "create" as const, ...input.product, holder: input.actor },
          ],
        }),
        consume: [{ ...item, count: undefined, available: 3, leaves }],
        ...(leaves && { fumble: { text: "手が染まる" } }),
      });
      const [, , state, q] = m.decide.mock.calls.at(-2)!;
      expect(state).toMatchObject({
        consume: [
          {
            count: 1,
            available: 3,
            remaining: 2,
            leaves,
            ...(leaves && { leavesCount: 1 }),
          },
        ],
      });
      // 個数と在庫はIDで検証済み。残品は、申告があれば残り得るかを、指定がなければ書き漏らしを尋ねる。
      expect(q.materialConflict?.instructions.includes("抜けた品")).toBe(
        leaves === null ? undefined : !leaves,
      );
      expect(!!q.fumbleFits).toBe(!!leaves);
      expect(q.risk!.instructions).toContain("状態案の有無");
    }
  },
);

test.each(["forbidden", "materialConflict"])(
  "失敗時の状態を提案していない案で、%s は肯定だけを断り、曖昧な回答では断らない",
  async (key) => {
    const judge = (score: number) =>
      judgeCraft(model({ [key]: score }), "request", defaultDice, {
        ...input,
        consume: [{ ...item, leaves: "割れた欠片" }],
      });
    expect(await judge(0.2)).toMatchObject({ successThrough: 10 });
    for (const score of [0.21, 0.79])
      expect(await judge(score)).toMatchObject({ successThrough: 10 });
    expect(await judge(0.8)).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
  },
);

test.each([
  [0.8, 0.2, 5],
  [0.2, 0.8, 120],
  [0.2, 0.2, 30],
  [0.8, 0.8, 30],
  [0.79, 0.2, 30],
  [0.8, 0.21, 30],
])(
  "軽度 %s・重度 %s なら失敗時の提案にかかわらず %i 分",
  async (riskMinor, riskSevere, minutes) => {
    const scores = {
      risk: 0.8,
      riskMinor,
      riskSevere,
      fumbleFits: 0.8,
      releaseFits: 0.8,
    };
    const judge = (fumble?: {
      text: string;
      minutes: number;
      release: string;
    }) => judgeCraft(model(scores), "risk", defaultDice, { ...input, fumble });
    const proposal = {
      text: "指先がしびれる",
      release: "手を温める",
      minutes: 1,
    };
    const fallback = await judge();
    const described = await judge(proposal);
    expect(fallback).toMatchObject({
      successThrough: 10,
      fumble: { minutes, through: 3 },
    });
    expect(fallback).not.toHaveProperty("fumble.release");
    expect(described).toMatchObject({
      successThrough: 10,
      fumble: { ...proposal, minutes, through: 3 },
    });
  },
);

test("危険の曖昧さは追加状態なし。工夫は本文から一度だけ加点し、危険の欠答は保護する", async () => {
  const judge = (scores: Record<string, number>) =>
    judgeCraft(model(scores), "risk", defaultDice, input);
  for (const risk of [0.2, 0.21, 0.79]) {
    const result = await judge({
      risk,
      riskSevere: 1,
      riskMinor: 0,
      preparation: 0.8,
      skill: 1,
      practice: 1,
      property: 1,
    });
    expect(result).toMatchObject({
      successThrough: 14,
      thresholdBasis: expect.stringContaining("手順や備え+1"),
    });
    expect(result).not.toHaveProperty("fumble");
  }
  const missing = model({});
  missing.decide.mockResolvedValue({
    forbidden: 0,
    overclaim: 0,
    personEffect: 0,
    materialConflict: 0,
  });
  await expect(
    judgeCraft(missing, "missing", defaultDice, input),
  ).resolves.toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
});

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

test("手段の届く範囲は、材料や技能の力で作る試みと習得だけで尋ね、下げた幅を理由に示す", async () => {
  const m = model({ skill: 1, reach: 0.78 });
  expect(await judgeCraft(m, "request", defaultDice, input)).toMatchObject({
    successThrough: 5,
    thresholdBasis: expect.stringContaining("手段の届く範囲-7"),
  });
  const asked = async (change: object) => {
    m.decide.mockClear();
    await judgeCraft(m, "request", defaultDice, { ...input, ...change });
    expect(m.decide).toHaveBeenCalled();
    return m.decide.mock.calls.some(([, , , q]) => "reach" in q);
  };
  expect(await asked({ operations: [learn] })).toBe(true);
  for (const purpose of ["payment", "source"] as const)
    expect(
      await asked({
        consume: [{ ...item, purpose }],
        locations: [item.id],
      }),
    ).toBe(false);
});

test("1d2は加点でも減点でも成功上限を1に収める", async () => {
  for (const m of [model({ skill: 1 }), model({ reach: 1 })]) {
    const result = await judgeCraft(
      m,
      "request",
      { count: 1, sides: 2 },
      input,
    );
    expect(result).toMatchObject({ successThrough: 1 });
  }
});

const learn = {
  type: "learn" as const,
  person: input.actor,
  name: "青の匠",
  text: "青い顔料を作る",
  basis: "石を砕く技法を発展させた",
  consumeSkillIds: ["stone"],
};
const lesson = {
  ...input,
  product: undefined,
  text: "石を砕く技法を青い顔料作りに発展させる",
  operations: [learn],
  rules: { skillCriteria: "触っていない物の加工は認めない" },
};
test("新規習得でも置換の申告漏れを照合し、別の技能を加えるだけなら消費しない", async () => {
  const { type, person } = learn;
  const plan = {
    ...lesson,
    text: "石を砕く技法を応用して粉の粒度の見分け方を学ぶ",
    operations: [
      { type, person, text: "粉の粒度を見分ける", basis: "砕いた石を見比べた" },
    ],
    consume: [],
  };
  const m = model({ skillConflict: 0.2 });
  expect(await judgeCraft(m, "new", defaultDice, plan)).toMatchObject({
    successThrough: 10,
    requiredMaterials: [],
  });
  const [, , state, questions] = m.decide.mock.calls[0]!;
  expect(state).toMatchObject({ learning: [{ consumeSkillIds: [] }] });
  expect(questions.skillConflict!.instructions).toContain("新規習得");
  // 習得の説明は、世界の決まりの書き換えに当たるかだけを確かめる。
  expect(questions.overclaim!.instructions).toContain("世界の決まり");
  expect(questions).not.toHaveProperty("materialConflict");
  for (const [skillConflict, result] of [
    [0.79, { successThrough: 10 }],
    [0.8, { reason: "SKILL_POLICY_REJECTED" }],
  ] as const) {
    expect(
      await judgeCraft(model({ skillConflict }), "replace", defaultDice, {
        ...plan,
        text: "石を砕く技法を粒度の見分け方に置き換える",
      }),
    ).toMatchObject(result);
  }
});
test("申告した品・技能だけなら範囲の曖昧さだけで抽選を止めない", async () => {
  for (const plan of [input, lesson]) {
    const judge = (answers: Record<string, number>) =>
      judgeCraft(
        model({
          overclaim: 0.79,
          personEffect: 0.79,
          skillConflict: 0,
          ...answers,
        }),
        "limited",
        defaultDice,
        plan,
      );
    expect(await judge({ materialConflict: 0.2, risk: 0.2 })).toMatchObject({
      successThrough: 10,
    });
    for (const materialConflict of [0.2, 0.79])
      expect(await judge({ materialConflict, risk: 0.79 })).toMatchObject({
        successThrough: 10,
      });
    expect(await judge({ overclaim: 0.8 })).toMatchObject({
      reason: plan === input ? "ITEM_POLICY_REJECTED" : "SKILL_POLICY_REJECTED",
    });
    expect(await judge({ personEffect: 0.8 })).toMatchObject({
      reason: "PERSON_REFERENCE_REQUIRED",
    });
    // 予約の開始でも進行でも、範囲と段取りの食い違いは分かるときだけ断る（#1522）。
    const stages = [
      {
        outcome: { kind: "state" as const, text: "作業の準備が整っている。" },
        needs: [{ by: "action" as const, label: "手順の確認", count: 1 }],
        waitMinutes: 0,
      },
    ];
    for (const reservation of [
      { growth: {}, stages },
      { when: "工房に着いたら" },
      { advances: [{ label: "石を砕く稽古" }] },
    ]) {
      const start = (answers: Record<string, number | undefined>) =>
        judgeCraft(
          model({
            overclaim: 0.79,
            personEffect: 0.79,
            reservationConflict: 0.79,
            skillConflict: 0,
            advance0: 0.79,
            ...answers,
          } as Record<string, number>),
          "reserved",
          defaultDice,
          { ...plan, reservation },
        );
      const passed = await start({});
      expect(passed).toMatchObject({ successThrough: 10 });
      // 当たると分からない要件は数えない。
      if ("advances" in reservation)
        expect(passed).toMatchObject({ advances: null });
      else
        for (const [reservationConflict, reason] of [
          [undefined, "JUDGMENT_UNAVAILABLE"],
          [0.8, "CONDITION_UNRESOLVED"],
        ] as const)
          expect(await start({ reservationConflict })).toMatchObject({
            reason,
          });
      for (const [answers, reason] of [
        [
          { overclaim: 0.8 },
          plan === input ? "ITEM_POLICY_REJECTED" : "SKILL_POLICY_REJECTED",
        ],
        [{ personEffect: 0.8 }, "PERSON_REFERENCE_REQUIRED"],
      ] as const)
        expect(await start(answers)).toMatchObject({ reason });
    }
  }
});
test("禁止をはっきり認めたときと回答が欠けたときだけ止め、曖昧なら抽選なしの取り分けにしない", async () => {
  const judge = (forbidden: number | undefined, plan = {}) => {
    const m = model({});
    m.decide.mockResolvedValue({
      ...(forbidden !== undefined && { forbidden }),
      overclaim: 0,
      personEffect: 0,
      materialConflict: 0,
      skillConflict: 0,
      supplyLimit: 0,
      precious: 0,
      fabled: 0,
      feasible: 1,
      risk: 0,
    });
    return judgeCraft(m, "lesson", defaultDice, { ...lesson, ...plan });
  };
  for (const forbidden of [0.2, 0.21, 0.79])
    expect(await judge(forbidden)).toMatchObject({ successThrough: 10 });
  expect(await judge(0.8)).toMatchObject({ reason: "SKILL_POLICY_REJECTED" });
  expect(await judge(undefined)).toMatchObject({
    reason: "JUDGMENT_UNAVAILABLE",
  });
  // 曖昧なまま、抽選なしの取り分けとして成立させない。
  const supply = { fromPlace: "place", consume: [] };
  expect(await judge(0.2, supply)).toMatchObject({ apply: true });
  const unsure = await judge(0.21, supply);
  expect(unsure).toMatchObject({ successThrough: 10 });
  expect(unsure).not.toHaveProperty("apply");
  const made = {
    type: "create" as const,
    label: "石粉",
    holder: input.actor,
    basis: "砕いて分けた",
  };
  for (const operations of [[made], [learn, made]])
    expect(await judge(0.21, { operations })).toMatchObject({
      successThrough: 10,
    });
});
test("範囲が曖昧な案は抽選なしでは成立させず、回答が欠ける場合や増量では抽選にも進めない", async () => {
  const missing = model({});
  missing.decide.mockResolvedValue({
    forbidden: 0,
    personEffect: 0,
    materialConflict: 0,
    risk: 0,
  });
  await expect(
    judgeCraft(missing, "missing", defaultDice, input),
  ).resolves.toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
  const ambiguous = model({
    overclaim: 0.4,
    supplyLimit: 0,
    productConflict: 0,
  });
  const standard = await judgeCraft(ambiguous, "ordinary", defaultDice, {
    ...input,
    fromPlace: "place",
  });
  expect(standard).toMatchObject({ successThrough: 10 });
  expect(standard).not.toHaveProperty("apply");
  for (const plan of [
    { ...input, product: { ...input.product, holder: "other" } },
    { ...input, product: { ...input.product, carrySlots: 1 } },
  ])
    await expect(
      judgeCraft(ambiguous, "ordinary", defaultDice, plan),
    ).resolves.toMatchObject({ successThrough: 10 });
  const increase = {
    id: item.id,
    label: item.label,
    count: 2,
    before: 1,
    series: true,
  };
  await expect(
    judgeCraft(ambiguous, "increase", defaultDice, {
      ...input,
      product: undefined,
      increase,
    }),
  ).resolves.toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
});
test("技能の発展で呼び名を除いた習得内容と元技能を照合し、習得だけを実演にしない", async () => {
  const m = model({ skillConflict: 0, personEffect: 0, skill: 1, practice: 1 });
  const result = await judgeCraft(m, "request", defaultDice, lesson);
  expect(result).toMatchObject({ successThrough: 12 });
  expect(result).not.toHaveProperty("performed");
  const [, , state, questions] = m.decide.mock.calls[0]!;
  expect(state).toMatchObject({
    rules: lesson.rules,
    learning: [{ text: learn.text, consumeSkillIds: ["stone"] }],
  });
  expect(JSON.stringify(state)).not.toContain(learn.name);
  expect(questions.forbidden!.instructions).toContain("rules.skillCriteria");
  expect(questions.skillConflict!.instructions).toContain("skills");
});

test("複数の成果と技能、補助の消費時点を一度に問い、製作品だけを実演に残す", async () => {
  const m = model({ skillConflict: 0, personEffect: 0, aidConflict: 0 });
  const aids = [
    { id: "lamp", when: "success" as const, text: "明かりが消えた" },
  ];
  const operations = [
    ...lesson.operations,
    ...["顔料", "石粉"].map((label) => ({
      type: "create" as const,
      label,
      holder: input.actor,
      basis: "砕いて分けた",
    })),
  ];
  const result = await judgeCraft(m, "request", defaultDice, {
    ...lesson,
    text: "明かりを頼りに顔料と石粉を作り、石を砕く技法を発展させる",
    operations,
    aids,
  });
  expect(m.decide.mock.calls[0]![2]).toMatchObject({
    aids,
    results: [{ label: "顔料" }, { label: "石粉" }],
  });
  const questions = m.decide.mock.calls[0]![3];
  expect(questions.personEffect!.instructions).toMatch(/results.*learning/);
  expect(result).toMatchObject({
    performed: "青い鉱石を加工して顔料、石粉を作った。",
  });
});

test.each(["forbidden", "skillConflict", "aidConflict"])(
  "技能と補助がある案で %s が不一致なら拒否し、補助の食い違いだけは確度が中間でも抽選しない",
  async (key) => {
    const judge = (scores: Record<string, number>) =>
      judgeCraft(model(scores), "request", defaultDice, {
        ...lesson,
        aids: [{ id: "state", when: "used" }],
      });
    const clear = { skillConflict: 0, personEffect: 0, aidConflict: 0 };
    expect(await judge({ ...clear, [key]: 1 })).toMatchObject({
      reason: "SKILL_POLICY_REJECTED",
    });
    expect(await judge({ ...clear, [key]: 0.5 })).toMatchObject(
      key === "aidConflict"
        ? { reason: "JUDGMENT_UNAVAILABLE" }
        : { successThrough: 10 },
    );
  },
);

test("取り分けでも、場所の改訂が不一致か未照合なら成立させない", async () => {
  const judge = (revisionConflict: number) =>
    judgeCraft(
      model({ supplyLimit: 0, revisionConflict }),
      "request",
      defaultDice,
      {
        ...input,
        fromPlace: "place",
        revisions: [{ id: "place", text: "鉱石が取り除かれた。" }],
      },
    );
  expect(await judge(1)).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
  expect(await judge(0.5)).toMatchObject({ reason: "JUDGMENT_UNAVAILABLE" });
});

test("現在地から2個以上得るときだけ、一人で持ち帰れる個数かを確かめ、決めきれなければ抽選に回す", async () => {
  const judge = async (count: number, excess = 0) => {
    const m = model({ supplyLimit: 0, excess });
    const result = await judgeCraft(m, "request", defaultDice, {
      ...input,
      fromPlace: "place",
      product: { ...input.product, count },
    });
    return { result, asked: "excess" in m.decide.mock.calls[0]![3] };
  };
  expect(await judge(1, 1)).toMatchObject({
    result: { apply: true },
    asked: false,
  });
  expect(await judge(16)).toMatchObject({
    result: { apply: true },
    asked: true,
  });
  expect(await judge(5000, 1)).toMatchObject({
    result: {
      reason: "ITEM_POLICY_REJECTED",
      message: expect.stringContaining("持ち帰れる数"),
    },
  });
  // 多すぎるか決めきれないときは、0 SPで渡さず抽選に回す。
  const unclear = (await judge(5000, 0.5)).result;
  expect(unclear).toMatchObject({ thresholdBasis: expect.any(String) });
  expect(unclear).not.toHaveProperty("reason");
  expect(unclear).not.toMatchObject({ apply: true });
});

test("取り分けの現物を重ねて消費せず、曖昧な候補と個数の不一致を区別する", async () => {
  const other = { ...item, id: "other" };
  const judge = (candidates: (typeof item)[], consume: (typeof item)[] = []) =>
    judgeCraft(
      model({ supplyLimit: 0.2, pickup0: 0.8 }),
      "request",
      defaultDice,
      {
        ...input,
        fromPlace: "place",
        consume,
        groundSources: [{ label: item.label, count: 2, candidates }],
      },
    );
  expect(await judge([item])).toMatchObject({
    apply: true,
    requiredMaterials: [{ id: item.id, count: 2 }],
  });
  // 材料欄のある申請ではIDの指定を、欄のない選択式の申請では拾い方を案内する。
  const written = await judge([item, other]);
  expect(written).toMatchObject({ reason: "MATERIAL_ID_REQUIRED" });
  expect(written).not.toHaveProperty("message");
  expect(
    await selection.run({ actor: input.actor, picks: {}, evidence: [] }, () =>
      judge([item, other]),
    ),
  ).toMatchObject({
    reason: "MATERIAL_ID_REQUIRED",
    message: expect.stringMatching(/どれを得るか選べません.*type:move/),
  });
  expect(await judge([item, other], [item])).toMatchObject({
    reason: "ITEM_POLICY_REJECTED",
  });
  expect(await judge([item, other], [item, other])).toMatchObject({
    apply: true,
    requiredMaterials: [{ id: item.id }, { id: other.id }],
  });
});

test("明示した代価は取り分けを尋ねず、通常判定に進める", async () => {
  const paid = { ...item, purpose: "payment" as const };
  const plan = { ...input, fromPlace: "place", consume: [paid] };
  const m = model({});
  const result = await judgeCraft(m, "purchase", defaultDice, plan);
  const [, , state, questions] = m.decide.mock.calls[0]!;
  expect(questions).not.toHaveProperty("supplyLimit");
  expect(questions).not.toHaveProperty("materialConflict");
  expect(state).toMatchObject({ consume: [paid] });
  expect(result).toMatchObject({
    successThrough: 10,
    requiredMaterials: [{ id: item.id, count: 1, purpose: "payment" }],
  });
  expect(result).not.toHaveProperty("apply");
  expect(
    await judgeCraft(model({ forbidden: 0.5 }), "purchase", defaultDice, plan),
  ).toMatchObject({ successThrough: 10 });
  expect(
    await judgeCraft(model({ overclaim: 0.79 }), "purchase", defaultDice, plan),
  ).toMatchObject({ successThrough: 10 });
  expect(
    await judgeCraft(model({ overclaim: 0.8 }), "purchase", defaultDice, plan),
  ).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
});
test("取り分けでも、支払いか危険があれば出目を使う", async () => {
  const judge = (
    paying: boolean,
    risk: number,
    supplyLimit: number | null = 0,
    extra: Record<string, number> = {},
  ) =>
    judgeCraft(
      model({
        supplyLimit: supplyLimit ?? NaN,
        risk,
        ...extra,
      }),
      "request",
      defaultDice,
      {
        ...input,
        fromPlace: "place",
        consume: paying ? [{ ...item, purpose: "payment" }] : [],
        fumble: { text: "指を擦りむく" },
      },
    );
  expect(await judge(false, 0.2)).toMatchObject({
    apply: true,
    requiredMaterials: [],
  });
  for (const limit of [0.2, 0.21, 0.79, 0.8]) {
    const paid = await judge(true, 0.2, limit);
    expect(paid).toMatchObject({
      successThrough: 10,
      requiredMaterials: [{ id: item.id, purpose: "payment" }],
    });
    expect(paid).not.toHaveProperty("apply");
    const risky = await judge(false, 0.8, limit);
    expect(risky).toMatchObject({ successThrough: 10, fumble: { through: 3 } });
    expect(risky).not.toHaveProperty("apply");
  }
  expect(await judge(false, 0.8, null)).toMatchObject({
    reason: "JUDGMENT_UNAVAILABLE",
  });
  // 消費の食い違いや他の人物への作用を決めきれないときは、断らず、0 SPにもしない。
  for (const key of ["materialConflict", "personEffect"]) {
    const unsure = await judge(false, 0.2, 0, { [key]: 0.5 });
    expect(unsure).toMatchObject({ successThrough: 10 });
    expect(unsure).not.toHaveProperty("apply");
  }
  // 危険も制限も、当たると分かるときだけ抽選に回す。
  expect(await judge(false, 0.79, 0.79)).toMatchObject({ apply: true });
  const limited = await judge(false, 0.2, 0.8);
  expect(limited).toMatchObject({ successThrough: 10 });
  expect(limited).not.toHaveProperty("apply");
  expect(limited).not.toHaveProperty("fumble");
});

const blend = {
  name: "練り上げ",
  scope: "generate" as const,
  condition: "鉱石を砕く",
  outcome: "顔料を得る",
  maxOutput: 1,
  adjustment: 3,
};
test("製作には本人の有効な拡張補正だけを付け、却下条件を変えない", async () => {
  const judge = (actor: string, adjustment: number, forbidden = 0) =>
    judgeCraft(
      model({ forbidden, lawCondition: 1, lawOutcome: 1 }),
      "request",
      withExtension(defaultDice, { ...blend, adjustment }, actor),
      input,
    );
  expect(await judge("actor", 3)).toMatchObject({
    successThrough: 13,
    thresholdBasis: expect.stringContaining("練り上げ+3"),
  });
  expect(await judge("actor", 0)).toMatchObject({
    successThrough: 10,
    thresholdBasis: expect.not.stringContaining("練り上げ"),
  });
  expect(await judge("other", 3)).toMatchObject({
    successThrough: 10,
    thresholdBasis: expect.not.stringContaining("練り上げ"),
  });
  expect(await judge("actor", 3, 1)).toMatchObject({
    reason: "ITEM_POLICY_REJECTED",
  });
});

test("製作の拡張は同じ照会で条件・成果と必須の技能・材料を照合し、不明なら抽選前に止める", async () => {
  const pool = withExtension(
    defaultDice,
    { ...blend, requireSkill: true, requireMaterial: true },
    input.actor,
  );
  const matches = {
    lawCondition: 1,
    lawOutcome: 1,
    lawSkill: 1,
    lawMaterial: 1,
  };
  const client = model(matches);
  expect(await judgeCraft(client, "x", pool, input)).toMatchObject({
    successThrough: 13,
  });
  expect(client.decide.mock.calls[0]![2]).toHaveProperty(
    "law.condition",
    blend.condition,
  );
  expect(Object.keys(client.decide.mock.calls[0]![3])).toEqual(
    expect.arrayContaining(Object.keys(matches)),
  );
  for (const [key, hint] of Object.entries({
    lawCondition: "適用条件",
    lawOutcome: "法則が認める成果",
    lawSkill: "習得済みの技能",
    lawMaterial: "必要な材料",
  })) {
    const judge = (n: number) =>
      judgeCraft(model({ ...matches, [key]: n }), "x", pool, input);
    await expect(judge(0.2)).rejects.toMatchObject({
      code: "LAW_CONDITION_UNMET",
    });
    await expect(judge(0.5)).rejects.toMatchObject({
      message: expect.stringContaining(hint),
      code: "JUDGMENT_UNAVAILABLE",
    });
  }
  for (const belongings of [
    { skills: [], items: [item] },
    { skills: [{ id: "stone" }], items: [] },
  ]) {
    const facts = [{ node: { id: input.actor }, belongings }];
    await expect(
      judgeCraft(model(matches), "x", pool, { ...input, facts }),
    ).rejects.toMatchObject({ code: "LAW_CONDITION_UNMET" });
  }
});

test("見積もりは、送信後に尋ねる素材の条件だけを未照合として示し、採取と購入には添えない", async () => {
  const pool = withExtension(
    defaultDice,
    { ...blend, requireMaterial: true },
    input.actor,
  );
  const ask = async (
    change: Partial<Parameters<typeof judgeCraft>[3]>,
    picks: Record<string, string> = {},
    dice = defaultDice,
  ) => {
    const preview = {
      evidence: [],
      notes: ["先に入れた案内"],
    } as unknown as SelectionPreview;
    const m = model({ lawMaterial: 1, lawCondition: 1, lawOutcome: 1 });
    const scope = {
      actor: input.actor,
      template: "craft",
      picks: { product: "compose", ...picks },
      evidence: [],
    };
    const judge = () => judgeCraft(m, "notes", dice, { ...input, ...change });
    await expect(
      selection.run({ ...scope, preview }, judge),
    ).rejects.toBeInstanceOf(Measured);
    expect(m.decide).not.toHaveBeenCalled();
    await selection.run(scope, judge);
    const asked = Object.assign({}, ...m.decide.mock.calls.map((c) => c[3]));
    const [first, ...notes] = preview.notes!;
    expect(first).toBe("先に入れた案内");
    return { notes: notes.join(), asked };
  };
  const three = { product: { ...input.product, count: 3 } };
  const one = await ask({});
  expect(one.notes).toBe(
    "素材の条件のうち、まだ照合していないのは次の点です。「青い鉱石」が「青い顔料」の本体になるか。選んだ個数が手元で使えることは確認済みです。",
  );
  expect(one.asked).toHaveProperty("feasible");
  const all = await ask(
    {
      ...three,
      consume: [
        { ...item, leaves: "白い砂" },
        { id: "clay", label: "粘土", count: 2 },
      ],
    },
    { leaves: "sand", lawMaterial: item.id },
    pool,
  );
  expect(all.notes).toContain(
    "「青い鉱石」、「粘土」のどれかが「青い顔料」の本体になるか／選んだ材料の量で「青い顔料」を3個作れるか／使った「青い鉱石」から「白い砂」が残るか／選んだ法則が求める材料の種類と個数に合うか。",
  );
  expect(all.notes).toContain("必要な個数は見積もりでは分かりません");
  expect(all.asked).toMatchObject({
    feasible: { instructions: expect.stringContaining("作る個数") },
    materialConflict: {},
    lawMaterial: {},
  });
  // 端材は残品の照合を尋ねないので、未照合にも数えない。
  const scrap = await ask(
    { consume: [{ ...item, leaves: "青い鉱石の端材" }] },
    { leaves: "part" },
  );
  expect(scrap.notes).toBe(one.notes);
  expect(scrap.asked).not.toHaveProperty("materialConflict");
  expect((await ask({ ...three, consume: [] })).notes).toBe(
    "素材の条件のうち、まだ照合していないのは次の点です。材料を使わずに「青い顔料」を3個得られるか。",
  );
  for (const purpose of ["source", "payment"] as const)
    expect((await ask({ consume: [{ ...item, purpose }] })).notes).toBe("");
});

test("技能習得の法則では選んだ現物と技能だけを照合し、使い切る指定を補わない", async () => {
  const pool = withExtension(
    defaultDice,
    { ...blend, scope: "learn", requireSkill: true, requireMaterial: true },
    input.actor,
  );
  const m = model({
    lawSkill: 1,
    lawMaterial: 1,
    lawCondition: 1,
    lawOutcome: 1,
    skillConflict: 0,
  });
  const ask = (lawMaterial: string, lawSkill: string) =>
    selection.run(
      { actor: input.actor, picks: { lawMaterial, lawSkill }, evidence: [] },
      () =>
        judgeCraft(m, "learn", pool, {
          ...lesson,
          consume: [],
          facts: [
            {
              node: { id: input.actor },
              belongings: {
                skills: [{ id: "stone", text: "石を砕く" }],
                items: [item, { ...item, id: "reserved", available: 0 }],
              },
            },
          ],
        }),
    );
  expect(await ask(item.id, "stone")).toMatchObject({ requiredMaterials: [] });
  expect(m.decide.mock.calls[0]![2]).toMatchObject({
    law: { skill: { id: "stone" }, material: { id: item.id } },
  });
  for (const denied of [ask("reserved", "stone"), ask(item.id, "absent")])
    await expect(denied).rejects.toMatchObject({ code: "LAW_CONDITION_UNMET" });
});

test("自分で書いた性質の照合に選んだ根拠の原文を渡し、直接の効果は抽選へ、決まりの書き換えは抽選前に分ける", async () => {
  const ask = async (overclaim: number) => {
    const m = model({ overclaim, feasible: 1 });
    const result = await selection.run(
      {
        actor: input.actor,
        template: "craft",
        summary: "香石を作る",
        picks: { product: "compose", material: item.id, skill: "stone" },
        evidence: [{ id: "glow", kind: "state", label: "惑わしの残り香" }],
        sources: new Map([
          [
            "glow",
            {
              kind: "state",
              subjectId: input.actor,
              at: 0,
              text: "人を惑わす香りが手に残っている。",
            },
          ],
        ]),
        proposal: {
          title: "惑わしの香石",
          property: "香りを嗅いだ人の足を止めさせる。",
        },
      },
      () => judgeCraft(m, "proposal", defaultDice, input),
    );
    const [, , state, questions] = m.decide.mock.calls.find(
      (call) => call[3].overclaim,
    )!;
    expect(state).toMatchObject({
      basis: [{ kind: "state", text: "人を惑わす香りが手に残っている。" }],
    });
    // 人や生き物への直接の作用だけを理由に断らない。
    expect(questions.overclaim!.criteria.false).toContain("直接の効果");
    return result;
  };
  expect(await ask(0.79)).toHaveProperty("successThrough");
  expect(await ask(0.8)).toMatchObject({ reason: "ITEM_POLICY_REJECTED" });
});

// 選択式の初回登録。根拠は1件あたり約 size 文字の実演で、場所は登録先と別にする。
async function register(
  count: number,
  size: number,
  storageConflict: (labels: string[]) => number | undefined,
  picked = true,
) {
  const m = model({});
  m.decide.mockImplementation((_id, _role, state, questions) => {
    const { evidence = [] } = state as { evidence?: { text: string }[] };
    return Promise.resolve(
      Object.fromEntries(
        Object.keys(questions).flatMap((k) => {
          const score =
            k === "storageConflict"
              ? storageConflict(evidence.map((e) => e.text.slice(0, 2)))
              : 0;
          return score === undefined ? [] : [[k, score]];
        }),
      ),
    );
  });
  const ids = Array.from({ length: count }, (_, i) => "demo" + i);
  const checkSource = vi.fn(() => Promise.resolve());
  const grant = {
    ...input,
    product: undefined,
    text: "部屋を整理し、5枠を設ける",
    consume: [],
    operations: [
      {
        type: "grant" as const,
        person: input.actor,
        storage: "room",
        basis: "整理",
        limitSlots: 5,
      },
    ],
    storageReference: 150,
  };
  const result = await selection.run(
    {
      actor: input.actor,
      ...(picked && { template: "craft" }),
      picks: picked ? { product: "grant", slots: "5" } : {},
      evidence: [],
      selected: ids,
      checkSource,
      sources: new Map(
        ids.map((id, i) => [
          id,
          {
            kind: "experience",
            subjectId: id,
            holderId: input.actor,
            at: i,
            text: i + "番" + "棚".repeat(size),
            place: { id: "hall", text: "礼拝堂" },
          },
        ]),
      ),
    },
    () => judgeCraft(m, "register", defaultDice, grant),
  );
  const calls = m.decide.mock.calls.filter(([, , , qs]) => qs.storageConflict);
  return { m, result, calls, checkSource, ids };
}

test("選択式の登録の照会は、収まらなければ申請の資料を残して根拠だけを分け、どれかが否定か無回答なら通さない", async () => {
  const one = await register(3, 10, () => 0);
  expect(one.calls).toHaveLength(1);
  expect(one.checkSource).toHaveBeenCalledWith(...one.ids);
  expect(one.result).toHaveProperty("successThrough");
  // 1件約3 KBの根拠を8件選ぶと、資料の上限24 KiBを超える。
  const split = await register(8, 1050, () => 0);
  expect(split.calls.length).toBeGreaterThan(1);
  const texts = split.calls.flatMap(([, , state, questions]) => {
    const packet = decisionRequest("fixture", state, questions);
    expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(
      30720,
    );
    expect(state).toMatchObject({
      grants: [{ storage: "room", limitSlots: 5 }],
      storageReference: 150,
      evidenceNote: expect.any(String),
    });
    return (state as { evidence: { text: string }[] }).evidence.map((e) =>
      e.text.slice(0, 2),
    );
  });
  expect(texts).toEqual(Array.from({ length: 8 }, (_, i) => i + "番"));
  expect(split.result).toHaveProperty("successThrough");
  const last = (score?: number) => (labels: string[]) =>
    labels.includes("7番") ? score : 0;
  expect((await register(8, 1050, last(1))).result).toMatchObject({
    reason: "ITEM_POLICY_REJECTED",
  });
  expect((await register(8, 1050, last(0.5))).result).toMatchObject({
    reason: "JUDGMENT_UNAVAILABLE",
  });
  await expect(register(8, 1050, last())).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
});

test("根拠のない選択式の登録と本文で書く登録には、根拠の欄を加えない", async () => {
  const none = await register(0, 0, () => 0);
  expect(none.calls).toHaveLength(1);
  const [, , state, questions] = none.calls[0]!;
  expect(Object.keys(questions)).toEqual(["storageConflict"]);
  expect(state).not.toHaveProperty("evidence");
  expect(state).not.toHaveProperty("evidenceNote");
  expect(none.checkSource).not.toHaveBeenCalled();
  // 本文で書く登録は、ほかの設問と同じ照会のまま。
  const written = await register(2, 10, () => 0, false);
  expect(written.calls).toHaveLength(1);
  expect(written.calls[0]![3]).toHaveProperty("forbidden");
  expect(written.calls[0]![2]).not.toHaveProperty("evidence");
  expect(written.checkSource).not.toHaveBeenCalled();
});

test("選択式の習得では、既定の説明に成果の範囲を尋ねず、自分で書いた説明は決まりの書き換えだけを断る", async () => {
  const text = "空き瓶の扱い方。手順を確かめてから一人で実践できる。";
  const practice = skillPractice("空き瓶", text) + skillReplacement([]);
  const ask = async (overclaim: number, proposed: boolean) => {
    const m = model({ overclaim, skillConflict: 0 });
    const result = await selection.run(
      {
        actor: input.actor,
        template: "learn",
        summary: "習得する",
        picks: { subject: "jar" },
        evidence: [],
        ...(proposed && { proposal: { title: "瓶の匠", property: text } }),
      },
      () =>
        judgeCraft(m, "learn", defaultDice, {
          ...lesson,
          text: practice,
          operations: [
            {
              type: "learn",
              person: input.actor,
              text,
              basis: practice,
              consumeSkillIds: [],
            },
          ],
          consume: [],
        }),
    );
    return { result, question: m.decide.mock.calls[0]![3].overclaim };
  };
  const standard = await ask(1, false);
  expect(standard.question).toBeUndefined();
  expect(standard.result).toHaveProperty("successThrough");
  const proposed = await ask(0.79, true);
  expect(proposed.result).toHaveProperty("successThrough");
  // 題材からの飛躍や直接の作用を、断る理由にしない。
  expect(proposed.question!.instructions).toContain("練習で目指す目標");
  expect(proposed.question!.criteria.false).toContain("直接の効果");
  expect((await ask(0.8, true)).result).toMatchObject({
    reason: "SKILL_POLICY_REJECTED",
    message: expect.stringContaining("今回の成果の効力"),
  });
});

test("公開法則による許可で、申請外の行為や他者の同意を補わない", async () => {
  const pool = withExtension(defaultDice, blend, input.actor);
  const check = (overclaim: number, lawOutcome: number) =>
    judgeCraft(
      model({ lawCondition: 1, lawOutcome, overclaim }),
      "proposal",
      pool,
      input,
    );
  await expect(check(0.2, 0.8)).resolves.toMatchObject({ successThrough: 13 });
  await expect(check(0.8, 1)).resolves.toMatchObject({
    reason: "ITEM_POLICY_REJECTED",
  });
  await expect(check(0.21, 1)).resolves.toMatchObject({ successThrough: 13 });
  await expect(check(0.21, 0.79)).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
  await expect(check(0, 0.2)).rejects.toMatchObject({
    code: "LAW_CONDITION_UNMET",
  });
  await expect(check(0, 0.79)).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
});

test("系列品は増加後の総数を渡し、払い出し元を確認する", async () => {
  const increase = {
    id: "token",
    label: "引換札",
    count: 6,
    before: 2,
    series: true,
  };
  const m = model({});
  const result = await judgeCraft(m, "request", defaultDice, {
    ...input,
    product: undefined,
    consume: [],
    text: "工房で引換札を4枚受け取る",
    increase,
  });
  const [, , state, questions] = m.decide.mock.calls[0]!;
  expect(state).toMatchObject({ increase, results: [] });
  expect(questions.overclaim!.instructions).toContain("追加の4個");
  expect(questions.overclaim!.instructions).toContain("払い手");
  expect(result).toMatchObject({ performed: "引換札を6個に増やした。" });
});
