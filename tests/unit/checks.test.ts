import {
  defaultDice,
  WorldLaws,
  type SelectionPreview,
} from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import {
  askFixed,
  serverReviews,
  q,
  judgeChecks,
  prepareLighting,
  recheckLighting,
  riskQuestions,
  reservationQuestions,
  withExtension,
  withWorldLaws,
} from "../../packages/server/src/llm/checks.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { skillReplacement } from "../../packages/server/src/runtime/choice-actions.js";
import {
  evidenceBytes,
  materialLimit,
  packetLimit,
  sizeOf,
  Measured,
  selection,
  type Evidence,
} from "../../packages/server/src/llm/selection.js";
import {
  decisionRequest,
  decisionState,
  withinDecisionLimit,
} from "../../packages/server/src/llm/decision-request.js";

test("本人の状態と相手の抵抗は分割しても全件を照合し、加点・不利を重ねない", async () => {
  const rows = Array.from({ length: 219 }, (_, i) => ({
    relationId: "condition-" + i,
    node: { id: String(i), text: "雨で足元が滑る。".repeat(17) },
  }));
  const held = Array.from({ length: 35 }, (_, i) => ({
    node: { id: "tool-" + i, text: "地面を支える道具。".repeat(40) },
  }));
  const state = {
    text: "山道を進む",
    checks: [{ actorId: "a", opponents: ["b"] }],
    materials: [
      { node: { id: "a" }, states: rows },
      { node: { id: "b" }, belongings: held },
    ],
  };
  const q = { instructions: "照合", criteria: { true: "あり", false: "なし" } };
  const questions = { s0Scale: q, s0Adverse: q, s0OpposingSupport: q };
  const request = { actor: "a", picks: { state: "condition-0" }, evidence: [] };
  const decide = vi.fn().mockResolvedValue({
    s0Adverse: 1,
    s0OpposingSupport: 1,
    s0Skill: 1,
    blocked: 0,
  });
  const ask = () =>
    selection.run(request, () =>
      askFixed({ decision, decide }, "request", state, questions),
    );
  const result = await ask();
  expect(result).toMatchObject({ s0Adverse: 1, s0OpposingSupport: 1 });
  expect(result).not.toHaveProperty("s0Skill");
  const records = decide.mock.calls.flatMap(([, , s, qs]) => {
    const packet = decisionRequest("fixture", s, qs);
    expect(Buffer.byteLength(JSON.stringify(packet))).toBeLessThanOrEqual(
      30720,
    );
    expect(evidenceBytes(packet.state)).toBeLessThanOrEqual(24576);
    return qs.s0Adverse ? s.records : [];
  });
  expect(records.flatMap((r) => r.state ?? [])).toEqual(rows);
  expect(records.flatMap((r) => r.belonging ?? [])).toEqual(held);
  decide.mockResolvedValue({ blocked: 1 });
  await expect(ask()).rejects.toMatchObject({ code: "ACTION_RESTRICTED" });
  decide.mockResolvedValue({ blocked: 0.5 });
  expect(await ask()).toMatchObject({ blocked: 0.5 });
});

const decision = decisionSettings({ LLM_DECISION_MODEL: "fixture" });
const confirm = q("条件を満たすか。", "成立", "不成立");

test.each([
  ["夜の広場", "屋外。昼は日が差す。", false, 0, 0, 10, "基本の難易度"],
  ["夜の広場", "屋外。昼は日が差す。", true, 0, 0, 10, "基本の難易度"],
  ["夜の工房", "天井の灯りで作業台が明るい。", false, 0, 0, 10, "基本の難易度"],
  ["夜の工房", "天井の灯りで作業台が明るい。", true, 0, 0, 10, "基本の難易度"],
  [
    "地下室",
    "出入口を閉じると昼でも外光が届かない。",
    false,
    1,
    0,
    9,
    "常に暗い場所での視界不足-1",
  ],
  [
    "地下室",
    "出入口を閉じると昼でも外光が届かない。",
    true,
    0,
    0,
    10,
    "基本の難易度",
  ],
  ["夜の堤防", "屋外。遮る物がない。", true, 0, 1, 9, "不利な状態-1"],
  [
    "地下室",
    "昼でも暗く、風が吹き込む。",
    false,
    1,
    1,
    9,
    "不利な状態・常に暗い場所での視界不足-1",
  ],
  ["夜の物置", "明るさの記録はない。", false, 0.7, 0, 10, "基本の難易度"],
])(
  "%s の細かな目印を探す（%s、灯り=%s）",
  async (name, description, lantern, darkness, adverse, through, basis) => {
    const environment =
      name === "地下室"
        ? { placeId: "room" }
        : {
            summary: "川沿いの町。",
            text: "川沿いの町。\n夜。灯りのない所では足元も見えない。\n夜だけ強い風が吹く。",
            place: { name, description: [description] },
          };
    const text = (lantern ? "灯りをともして、" : "") + "細かな目印を探す";
    const decide = vi
      .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
      .mockResolvedValue({ s0Adverse: adverse, darkness });
    const result = await judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {
        actor: "a",
        text,
        environment,
        nodes: [
          {
            node: { id: "room", text: name },
            states: [{ node: { text: description } }],
          },
          ...(lantern
            ? [
                {
                  node: { id: "a" },
                  belongings: { items: [{ id: "lamp", label: "手提げ灯" }] },
                },
              ]
            : []),
        ],
      },
      [{ key: "action", actorId: "a" }],
    );
    expect(result?.settings.action).toMatchObject({
      successThrough: through,
      thresholdBasis: basis,
    });
    expect(decide).toHaveBeenCalledTimes(2);
    const [, , main, questions] = decide.mock.calls.find(
      (call) => call[3].s0Adverse,
    )!;
    const [, , state, lighting] = decide.mock.calls.find(
      (call) => call[3].darkness,
    )!;
    expect(state).toMatchObject({
      attempt: text,
      environment: { place: { name, description: [description] } },
    });
    expect(state).not.toHaveProperty("environment.text");
    expect(main).not.toHaveProperty("environment.summary");
    if (environment.text)
      expect(questions.s0Adverse?.instructions).toContain(
        "霧などが視界を物理的に遮る作用",
      );
    else expect(main).not.toHaveProperty("environment", expect.anything());
    expect(lighting.darkness?.instructions).toContain(
      "summary に明記された常時の暗さは現在地にも当てはまる",
    );
  },
);

test("場所の明るさを照合しても、加点と相手側の設問は同じ文を使う", async () => {
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockResolvedValue({ darkness: 0 });
  const actor = "a";
  const check = {
    key: "action",
    actorId: actor,
    strikes: 2,
    opponents: ["b"],
    opposingStates: ["足をくじいている"],
  };
  for (const environment of [
    undefined,
    { place: { name: "地下室", description: ["昼でも外光が届かない。"] } },
  ]) {
    await judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {
        actor,
        text: "手提げ灯を使い、足元を確かめて二度切りかかる",
        environment,
      },
      [check],
    );
  }
  const main = decide.mock.calls[0]![3];
  const current = decide.mock.calls[1]![3];
  const packet = (call: (typeof decide.mock.calls)[number]) =>
    JSON.stringify(decisionRequest("fixture", call[2], call[3]));
  expect(packet(decide.mock.calls[0]!)).toBe(packet(decide.mock.calls[1]!));
  for (const key of [
    "preparation",
    "s0Support",
    "s0Series",
    "s0OpposingSupport",
    "s0OpposingAdverse0",
  ]) {
    expect(main[key]).toBeDefined();
    expect(current[key]).toEqual(main[key]);
  }
});

test("現在地の暗さは本人の判定だけに適用し、到着地の目撃者を含めない", async () => {
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockImplementation(async (_id, _role, _state, questions) =>
      questions.darkness ? { darkness: 1 } : {},
    );
  const result = await judgeChecks(
    { decision, decide },
    "request",
    defaultDice,
    {
      action: { actor: "actor", text: "目印に沿って広場へ向かう" },
      environment: {
        text: "山地。",
        place: { name: "光の届かない地下洞窟", description: [] },
      },
    },
    [
      { key: "search1", actorId: "actor" },
      { key: "arrival:observer", actorId: "observer" },
      { key: "search2", actorId: "actor" },
    ],
  );
  const [, , state, questions] = decide.mock.calls.find(
    (call) => call[3].darkness,
  )!;
  expect(Object.keys(questions)).toEqual(["darkness"]);
  expect(state).toMatchObject({
    checks: [
      { key: "search1", actorId: "actor" },
      { key: "search2", actorId: "actor" },
    ],
  });
  const main = decide.mock.calls.find((call) => call[3].s1Adverse)![3];
  expect(main.s1Adverse?.instructions).toContain(
    "夜などの一時的な暗さは数えない。",
  );
  expect(main.s1Adverse?.instructions).not.toContain("専用の設問");
  expect(result?.settings.search1).toMatchObject({ successThrough: 9 });
  expect(result?.settings.search2).toMatchObject({ successThrough: 9 });
  expect(result?.settings["arrival:observer"]).toMatchObject({
    successThrough: 10,
  });
});

test("暗さの照会は選んだ灯り、暗視、現在地に置いた篝火をまとめて読む", async () => {
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockImplementation(async (_id, _role, _state, questions) =>
      Object.fromEntries(Object.keys(questions).map((key) => [key, 0])),
    );
  const actor = "actor";
  const evidence = { id: "lamp", kind: "item" as const, label: "手提げ灯" };
  const result = await selection.run(
    {
      actor,
      picks: { tool: "lamp" },
      evidence: [evidence],
      sources: new Map([
        [
          "lamp",
          {
            kind: "item",
            subjectId: "lamp",
            text: "着火済みの手提げ灯。",
            at: 0,
          },
        ],
      ]),
    },
    () =>
      judgeChecks(
        { decision, decide },
        "request",
        defaultDice,
        {
          actor,
          text: "小石の模様を調べる",
          criteria: "基準".repeat(5500),
          environment: {
            placeId: "cave",
          },
          nodes: [
            {
              node: { id: actor },
              states: [{ node: { text: "暗視が使える。" } }],
            },
            {
              node: { id: "cave", text: "洞窟" },
              states: [{ node: { text: "昼も暗い。" } }],
              belongings: { items: [{ label: "燃えている篝火" }] },
            },
          ],
        },
        [{ key: "action", actorId: actor }],
      ),
  );
  const packets = decide.mock.calls.filter((call) => call[3].darkness);
  expect(packets).toHaveLength(1);
  expect(packets[0]![2]).toMatchObject({
    environment: { place: { name: "洞窟" } },
    self: { states: [{ node: { text: "暗視が使える。" } }] },
    selected: [{ label: "手提げ灯", text: "着火済みの手提げ灯。" }],
    room: { items: [{ label: "燃えている篝火" }] },
  });
  expect(result?.settings.action).toMatchObject({ successThrough: 10 });
});

test.each([
  ["文章・地域の環境なし", false, false],
  ["文章・地域の環境あり", false, true],
  ["選択式・地域の環境なし", true, false],
  ["選択式・地域の環境あり", true, true],
] as const)(
  "%sの暗さには元の照会の文章だけを添える",
  async (_name, chosen, regional) => {
    const location = "地下の観測室";
    const description = "昼も外光のない地下にある。";
    const omitted = "場所の別読みでしか知れない文字列";
    const selectedLight = "真鍮の手提げ灯が燃えている。";
    const groundLight = "床に降ろした別の灯火。";
    const decide = vi
      .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
      .mockImplementation(async (_id, _role, _state, questions) =>
        Object.fromEntries(Object.keys(questions).map((key) => [key, 0])),
      );
    const run = () =>
      judgeChecks(
        { decision, decide },
        "request",
        defaultDice,
        {
          actor: "a",
          text: "目印を読む。",
          environment: {
            placeId: "room",
            ...(regional
              ? {
                  text: "地下の区画。\n今は弱い風。",
                  summary: "地下の区画。",
                  place: { name: location, description: [description] },
                }
              : { place: { name: location, description: [omitted] } }),
          },
          nodes: [
            {
              node: { id: "a", text: "観測者" },
              states: [{ node: { text: "色彩の暗視を持つ。" } }],
            },
            {
              node: { id: "room", text: location },
              states: [{ node: { text: description } }],
            },
            ...(!chosen
              ? [
                  {
                    node: { id: "fire", text: groundLight },
                    held: { by: "room" },
                  },
                ]
              : []),
          ],
        },
        [{ key: "action", actorId: "a" }],
      );
    if (chosen)
      await selection.run(
        {
          actor: "a",
          picks: {},
          evidence: [{ id: "lamp", kind: "item", label: "真鍮の灯り" }],
          sources: new Map([
            [
              "lamp",
              { kind: "item", subjectId: "lamp", text: selectedLight, at: 0 },
            ],
          ]),
        },
        run,
      );
    else await run();
    const main = decide.mock.calls
      .filter(([, , , questions]) => !questions.darkness)
      .map(([, , state, questions]) => decisionState(state, questions));
    const lights = decide.mock.calls.filter(
      ([, , , questions]) => questions.darkness,
    );
    expect(lights).toHaveLength(1);
    const [, , state, questions] = lights[0]!;
    // 参照の短縮番号と種類名は照会ごとに付く。既存の記録本文を照合する。
    const texts = (value: unknown): string[] => {
      if (typeof value === "string") return /^@\d+$/.test(value) ? [] : [value];
      if (!value || typeof value !== "object") return [];
      return Object.entries(value).flatMap(([key, item]) =>
        ["id", "kind", "by", "actor", "actorId"].includes(key)
          ? []
          : texts(item),
      );
    };
    const corpus = main.flatMap(texts);
    const lighting = texts(decisionState(state, questions));
    expect(
      lighting.filter(
        (text) => !corpus.some((source) => source.includes(text)),
      ),
    ).toEqual([]);
    expect(lighting).not.toContain(omitted);
    expect(lighting).toContain(chosen ? selectedLight : groundLight);
  },
);

test("文章の照会を絞り直した後も、名指しした灯りは残り、省いた文章は暗さへ渡さない", async () => {
  const omitted = "見物人の持ち物には古い銅貨がある。".repeat(600);
  const text = "手提げ灯で印を照らして読む。";
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockImplementation(async (_id, _role, _state, questions) =>
      Object.fromEntries(Object.keys(questions).map((key) => [key, 0])),
    );
  const reduced = vi.fn();
  const result = await judgeChecks(
    { decision, decide },
    "request",
    defaultDice,
    {
      actor: "a",
      text,
      criteria: "基準の文。".repeat(850),
      environment: { placeId: "room" },
      nodes: [
        {
          node: { id: "a", text: "観測者" },
          belongings: {
            items: [
              { id: "lamp", label: "手提げ灯", basis: "燃料を満たした記録。" },
            ],
          },
        },
        {
          node: { id: "room", text: "窓のない地下室" },
          states: [{ node: { text: "外光は届かない。" } }],
        },
        {
          node: { id: "lamp", text: "手提げ灯" },
          held: { by: "a" },
          states: [{ node: { text: "火がともっている。" } }],
        },
        {
          node: { id: "b", text: "同席者" },
          states: [
            {
              node: { text: "現在地にいる。" },
              location: true,
              about: ["room"],
            },
          ],
          belongings: { items: [{ label: "古い銅貨", basis: omitted }] },
        },
      ],
    },
    [{ key: "action", actorId: "a" }],
    {},
    {
      fixed: 0,
      requiredIds: new Set(["a", "room"]),
      request: { text, subjects: ["a"], targets: ["lamp"] },
    },
    1,
    reduced,
  );
  expect(reduced).toHaveBeenCalledTimes(1);
  const [, , main] = decide.mock.calls.find((call) => call[3].s0Adverse)!;
  const [, , darkness] = decide.mock.calls.find((call) => call[3].darkness)!;
  expect(JSON.stringify(main)).toContain("火がともっている。");
  expect(JSON.stringify(main)).not.toContain(omitted);
  expect(JSON.stringify(darkness)).not.toContain(omitted);
  expect(JSON.stringify(darkness)).toContain("燃料を満たした記録。");
  expect(
    decide.mock.calls.find((call) => call[3].s0Adverse)![3].s0Adverse
      ?.instructions,
  ).toContain("夜などの一時的な暗さは数えない。");
  expect(result?.settings.action?.successThrough).toBe(10);
});

test("必須資料に短文が収まらない時は、夜だけの暗さを除く短縮版で選別し直す", async () => {
  const near = "近くにいる人の長い持ち物の説明。".repeat(510);
  const text = "地下室で手元の作業をする。";
  const room = {
    node: { id: "room", text: "地下室" },
    states: [{ node: { text: "外光は届かない。" } }],
  };
  const optional = {
    node: { id: "b", text: "見物人" },
    states: [
      { node: { text: "同じ場所にいる。" }, location: true, about: ["room"] },
    ],
    belongings: { items: [{ label: "古い工具", basis: near }] },
  };
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockImplementation(async (_id, _role, _state, questions) =>
      Object.fromEntries(Object.keys(questions).map((key) => [key, 0])),
    );
  const reduced = vi.fn();
  const checks = [{ key: "action", actorId: "a" }];
  const run = (criteria: string, place: boolean) =>
    judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {
        actor: "a",
        text,
        criteria,
        nodes: place ? [room, optional] : [room],
        ...(place && { environment: { placeId: "room" } }),
      },
      checks,
      riskQuestions({ text: "腕を打つ。" }),
      {
        fixed: 1,
        requiredIds: new Set(["room"]),
        request: { text, subjects: ["a"] },
      },
      undefined,
      reduced,
    );
  await run("", false);
  const [, , small, baseQuestions] = decide.mock.calls[0]!;
  const size = sizeOf(decisionRequest("fixture", small, baseQuestions));
  const criteria = "x".repeat(packetLimit - size);
  decide.mockClear();
  await run(criteria, false);
  const [, , baseline, baselineQuestions] = decide.mock.calls[0]!;
  decide.mockClear();
  await run(criteria, true);
  expect(reduced).toHaveBeenCalledTimes(1);
  const [, , state, questions] = decide.mock.calls.find(
    (call) => call[3].s0Adverse,
  )!;
  const [, , lighting] = decide.mock.calls.find((call) => call[3].darkness)!;
  expect(state).toMatchObject(baseline as object);
  expect(sizeOf(decisionRequest("fixture", state, questions))).toBe(
    sizeOf(decisionRequest("fixture", baseline, baselineQuestions)),
  );
  for (const [key, before] of Object.entries(baselineQuestions)) {
    const question = questions[key]!;
    if (/^(s0Adverse|risk|riskMinor|riskSevere|fumbleFits)$/.test(key)) {
      expect(question.instructions).toContain("夜などの一時的な暗さは");
      expect(question.criteria).toEqual(before.criteria);
    } else expect(question).toEqual(before);
  }
  expect(JSON.stringify(lighting)).not.toContain(near);
});

test("暗さの照会が無回答なら判定を止め、現在地が不明なら主照会だけを使う", async () => {
  const decide = vi
    .fn<Parameters<typeof judgeChecks>[0]["decide"]>()
    .mockImplementation(async (_id, _role, _state, questions) =>
      questions.darkness ? undefined : {},
    );
  const run = (placeId?: string, withRoom = true) =>
    judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {
        actor: "a",
        text: "糸の色を調べる",
        environment: placeId ? { placeId } : undefined,
        nodes:
          withRoom && placeId
            ? [{ node: { id: placeId, text: "地下室" } }]
            : [],
      },
      [{ key: "action", actorId: "a" }],
    );
  await expect(run()).resolves.toMatchObject({
    settings: { action: { successThrough: 10 } },
  });
  expect(decide).toHaveBeenCalledTimes(1);
  await expect(run("room", false)).resolves.toMatchObject({
    settings: { action: { successThrough: 10 } },
  });
  await expect(run("room")).resolves.toBeUndefined();
  expect(decide.mock.calls.filter((call) => call[3].darkness)).toHaveLength(1);
});

test("収まらない暗さの資料の再確認は送らず、照合には省略前の資料を使う", async () => {
  const decide = vi.fn<Parameters<typeof judgeChecks>[0]["decide"]>();
  const text = "長い状態の記録".repeat(3000);
  const input = {
    environment: { placeId: "room" },
    actor: "a",
    facts: [
      { node: { id: "a" }, states: [{ node: { text } }] },
      { node: { id: "room", text: "地下室" } },
    ],
  };
  const large = prepareLighting({ ...input, attempt: "糸の色を調べる" })!;
  const other = prepareLighting({
    ...input,
    attempt: "布の色を調べる",
    checks: [{ key: "action", actorId: "a" }],
  })!;
  expect(large.material).toEqual(other.material);
  expect(large.material.self?.states).toEqual([{ node: { text } }]);
  await expect(
    recheckLighting({ decision, decide }, "request", large),
  ).resolves.toBeNull();
  expect(decide).not.toHaveBeenCalled();
});

test("複数の手当ての主照会は全員分を一度に送り、根拠の補正は別に照会する", async () => {
  const questions = {
    treatmentReach: confirm,
    ...Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        [`treatmentFits${i}`, confirm],
        [`treatmentBlocked${i}`, confirm],
      ]).flat(),
    ),
  };
  const decide = vi.fn().mockResolvedValue({});
  const evidence = { kind: "skill" as const, id: "skill", label: "手当て" };
  const state = {
    action: "範囲内の傷を一度に洗う",
    treatmentBasis: [evidence],
    treatmentWounds: Array.from({ length: 5 }, (_, i) => ({
      targetId: `target-${i}`,
      id: `wound-${i}`,
    })),
  };
  const ask = (input: typeof state) =>
    selection.run(
      { actor: "a", picks: {}, evidence: [evidence], template: "treat" },
      () =>
        askFixed({ decision, decide }, "request", input, questions, [
          {
            state: { attempt: state.action, evidence },
            questions: { s0Skill: confirm },
          },
        ]),
    );
  await ask(state);
  expect(decide).toHaveBeenCalledTimes(2);
  expect(decide.mock.calls[0]!.slice(2, 4)).toEqual([state, questions]);
  expect(decide.mock.calls[1]![3]).toEqual({ s0Skill: confirm });
  decide.mockClear();
  await expect(
    ask({ ...state, action: "傷".repeat(packetLimit) }),
  ).rejects.toMatchObject({
    code: "JUDGMENT_MATERIAL_LIMIT",
  });
  expect(decide).not.toHaveBeenCalled();
});

test("名前だけを借りる品の由来を別枠に回し、同じ品を材料にも使う場合は詳細を残す", () => {
  const attempt = "籠を編む。".repeat(210);
  const items = ["vine", "basket", "bark"].map((id) => ({
    id,
    label: id,
    basis: "経緯".repeat(1360),
    origin: "港",
    count: 2,
    use: { leaves: "端材" },
  }));
  const result = { label: "籠", count: 1 };
  const state = {
    attempt,
    items,
    consume: [{ id: "vine", count: 1, leaves: "bark" }],
    results: [
      { ...result, description: attempt },
      { ...result, description: "別の説明" },
    ],
  };
  const picks = {
    product: "basket",
    material: "vine",
    leaves: "vine",
    leaves2: "bark",
  };
  selection.run({ actor: "a", picks, evidence: [] }, () => {
    const parts = serverReviews("fixture", state, {
      materialConflict: confirm,
      adverse: confirm,
    });
    expect(parts).toHaveLength(2);
    for (const part of parts)
      expect(
        withinDecisionLimit(
          decisionRequest("fixture", part.state, part.questions),
        ),
      ).toBe(true);
    const main = parts[0]!.state as typeof state;
    expect(main.attempt).toBe(attempt);
    expect(main.results).toEqual([result, state.results[1]]);
    expect(main.consume).toEqual(state.consume);
    expect(main.items[0]).toEqual(items[0]);
    const records = (
      parts[1]!.state as {
        records: { owner: { id: string }; reference: { id: string } }[];
      }
    ).records;
    expect(records).toHaveLength(1);
    expect(records[0]!.owner.id).toBe("a");
    expect(
      main.items.map((item) => ({
        ...item,
        ...records.find((r) => r.reference.id === item.id)?.reference,
      })),
    ).toEqual(items);
    expect(state.results[0]!.description).toBe(attempt);
  });
});

test("判定の枠が多いときは質問を枠ごとに分け、照会の回数を記録の件数に比例させない", () => {
  const fields = [
    "Skill",
    "Practice",
    "Support",
    "Adverse",
    "OpposingSkill",
    "OpposingSupport",
    "OpposingAdverse0",
    "OpposingAdverse1",
    "OpposingAdverse2",
  ];
  const checks = Array.from({ length: 8 }, (_, i) => ({
    key: "departure:witness-" + i,
    actorId: "witness-" + i,
    opponents: ["a"],
  }));
  const questions = Object.fromEntries(
    checks.flatMap((_, i) =>
      fields.map((name) => [
        "s" + i + name,
        q(
          `checks[${i}]の側で、${"確定した資料が手順を具体的に助けるか。".repeat(8)}`,
          "確定した資料が裏付ける",
          "不明か該当しない",
        ),
      ]),
    ),
  );
  const states = Array.from({ length: 160 }, (_, i) => ({
    relationId: "state-" + i,
    node: { id: "note-" + i, text: "広場で用事を一つ済ませた。" },
  }));
  const state = {
    action: "こっそり広場を離れる",
    checks,
    materials: [{ node: { id: "a", text: "旅人" }, states }],
  };
  selection.run({ actor: "a", picks: {}, evidence: [] }, () => {
    const parts = serverReviews("fixture", state, questions).slice(1);
    for (const part of parts)
      expect(
        withinDecisionLimit(
          decisionRequest("fixture", part.state, part.questions),
        ),
      ).toBe(true);
    // 記録1件ごとに照会すると320回を超える。
    expect(parts.length).toBeLessThan(40);
    for (const key of Object.keys(questions))
      expect(
        parts
          .filter((part) => part.questions[key])
          .flatMap(
            (part) => (part.state as { records: { state: object }[] }).records,
          )
          .map((record) => record.state),
      ).toEqual(states);
  });
});

test("資料が収まるときは質問だけを分割し、元の添字と全回答を保つ", async () => {
  const state = {
    states: Array.from({ length: 170 }, (_, i) => ({
      id: String(i),
      text: "休憩中",
    })),
  };
  const questions = Object.fromEntries(
    state.states.map((_, i) => [
      "blocked" + i,
      q(
        "states[" + i + "]" + "から移動の可否を確かめる。".repeat(5),
        "妨げる",
        "妨げない",
      ),
    ]),
  );
  const decide = vi.fn(async (_id, _role, packet, qs) => {
    expect(packet).toEqual(state);
    expect(sizeOf(decisionRequest("fixture", packet, qs))).toBeLessThanOrEqual(
      packetLimit,
    );
    return Object.fromEntries(
      Object.keys(qs).map((k) => [k, k === "blocked169" ? 1 : 0]),
    );
  });
  const scores = await selection.run(
    { actor: "a", picks: {}, evidence: [] },
    () => askFixed({ decision, decide }, "move", state, questions),
  );
  expect(decide.mock.calls.length).toBeGreaterThan(1);
  expect(decide.mock.calls.flatMap(([, , , qs]) => Object.keys(qs))).toEqual(
    Object.keys(questions),
  );
  expect(scores?.blocked169).toBe(1);
});

test("単独の長い制約も所有者と行為を残して照合し、明確な禁止だけを止め、断片の答えは最大値で合わせる", async () => {
  const text = "冒頭" + '🪵"\\\n'.repeat(3600) + "末尾";
  const state = {
    attempt: "綱を結ぶ",
    self: {
      node: { id: "a" },
      states: [{ relationId: "r", node: { id: "n", text } }],
    },
  };
  let last = { blocked: 0, adverse: 0 };
  const decide = vi.fn(async (_id, _role, part, questions) => {
    const wire = decisionRequest("fixture", part, questions);
    expect(sizeOf(wire)).toBeLessThanOrEqual(packetLimit);
    expect(evidenceBytes(wire.state)).toBeLessThanOrEqual(materialLimit);
    if (!questions.blocked) return { valid: 1 };
    expect(part.attempt).toBe(state.attempt);
    const row = part.records[0];
    expect(row.owner.id).toBe("a");
    expect(row.state.relationId).toBe("r");
    const section = row.state.node.text;
    expect(section.isWellFormed()).toBe(true);
    return section.includes("末尾") ? last : { blocked: 0, adverse: 0 };
  });
  const ask = () =>
    selection.run({ actor: "a", picks: {}, evidence: [] }, () =>
      askFixed({ decision, decide }, "request", state, {
        valid: confirm,
        adverse: confirm,
      }),
    );
  await expect(ask()).resolves.toEqual({ valid: 1, blocked: 0, adverse: 0 });
  const sections = decide.mock.calls
    .slice(1)
    .map(([, , part]) => part.records[0].state.node.text as string);
  expect(sections.length).toBeGreaterThan(1);
  expect(sections[0]).toContain("冒頭");
  expect(sections.at(-1)).toContain("末尾");
  last = { blocked: 1, adverse: 0 };
  await expect(ask()).rejects.toMatchObject({ code: "ACTION_RESTRICTED" });
  last = { blocked: 0.5, adverse: 1 };
  await expect(ask()).resolves.toEqual({ valid: 1, blocked: 0.5, adverse: 1 });
});

test("状態のない主照会と補足も分割し、見積りと送信で申請の計量を変えない", async () => {
  const attempt = "規則に沿って進む";
  const state = { attempt, rules: { premise: "火気を避ける。".repeat(2400) } };
  const evidence = {
    id: "lamp",
    kind: "item" as const,
    label: "灯り",
    detail: "明るい。".repeat(1800),
  };
  const request = {
    actor: "a",
    picks: { target: "gate" },
    evidence: [evidence],
  };
  const decide = vi.fn(async (_id, _role, part, qs) => {
    expect(withinDecisionLimit(decisionRequest("fixture", part, qs))).toBe(
      true,
    );
    return { valid: 1, s0Support: 1 };
  });
  const check = () =>
    askFixed({ decision, decide }, "check", state, { valid: confirm }, [
      {
        state: { attempt: "峠を歩く。".repeat(730), evidence },
        questions: { s0Support: confirm },
      },
    ]);
  const preview = { evidence: [{ ...evidence }] } as SelectionPreview;
  await expect(
    selection.run({ ...request, preview }, check),
  ).rejects.toBeInstanceOf(Measured);
  expect(decide).not.toHaveBeenCalled();
  expect(preview.usedBytes).toEqual(
    sizeOf([]) + sizeOf(request.picks) + sizeOf(evidence),
  );
  await expect(selection.run(request, check)).resolves.toEqual({
    valid: 1,
    s0Support: 1,
  });
  for (const field of ["valid", "s0Support"])
    expect(
      decide.mock.calls.filter(([, , , qs]) => qs[field]).length,
    ).toBeGreaterThan(1);
});
test("技能の置換元を複数選んでも、照合文だけの重複を除き、ID・名前・由来を保つ", async () => {
  const skills = Array.from({ length: 32 }, (_, i) => ({
    id: "skill-" + i,
    text: "繕い方" + i + "糸の張りを保つ。".repeat(21),
    basis: "修繕を実演した",
  }));
  const lost = skills.toReversed();
  const ids = lost.map((s) => s.id);
  const picks = Object.fromEntries(
    ids.map((id, i) => ["consumeSkill" + (i ? i + 1 : ""), id]),
  );
  const prefix = "縫い合わせる手順を練習する。";
  const attempt = prefix + skillReplacement(lost.map((s) => s.text));
  const input = {
    attempt,
    learning: [{ text: "縫い合わせ", consumeSkillIds: ids }],
    skills,
    rules: { premise: "港町" },
  };
  const q = {
    instructions: "置換元を照合",
    criteria: { true: "不一致", false: "一致" },
  };
  const decide = vi
    .fn()
    .mockResolvedValue({ blocked: 0, skillConflict: 0, forbidden: 0 });
  await selection.run({ actor: "a", picks, evidence: [] }, () =>
    askFixed({ decision, decide }, "learn", input, {
      skillConflict: q,
      forbidden: q,
    }),
  );
  const main = decide.mock.calls[0]![2];
  expect(main.attempt).toContain(prefix);
  expect(main.attempt).toContain("consumeSkillIds");
  expect(main.learning[0].consumeSkillIds).toEqual(ids);
  expect(main.skills).toEqual(
    skills.map(({ id, text }) => ({ id, name: text })),
  );
  expect(
    decide.mock.calls.flatMap(
      ([, , s]) => s.records?.map((r: { skill: unknown }) => r.skill) ?? [],
    ),
  ).toEqual(skills);
  expect(input.attempt).toBe(attempt);
  expect(input.skills).toEqual(skills);
});
test("元技能を失う習得の照合には、周辺の記録と本人の状態を載せない", async () => {
  const skills = [{ id: "skill-0", text: "繕い方" }];
  const learned = "縫い合わせ";
  const input = {
    attempt:
      "繕い方を練習する。新たに身につけるのは「" +
      learned +
      "」。" +
      skillReplacement(["繕い方"]),
    learning: [{ text: learned, consumeSkillIds: ["skill-0"] }],
    skills,
    consume: [],
    rules: { premise: "港町" },
    items: [{ id: "needle", label: "針" }],
    self: { node: { id: "a", text: "本人" }, states: [] },
    context: [{ node: { id: "pier", text: "桟橋" }, states: [] }],
  };
  const q = {
    instructions: "照合",
    criteria: { true: "不一致", false: "一致" },
  };
  const decide = vi.fn().mockResolvedValue({ skillConflict: 0, forbidden: 0 });
  await selection.run(
    {
      actor: "a",
      template: "learn",
      picks: { consumeSkill: "skill-0" },
      evidence: [],
    },
    () =>
      askFixed({ decision, decide }, "learn", input, {
        skillConflict: q,
        forbidden: q,
      }),
  );
  const [, , state] = decide.mock.calls.find(
    ([, , , qs]) => !qs.skillConflict,
  )!;
  expect(Object.keys(state).sort()).toEqual([
    "attempt",
    "instruction",
    "learning",
    "rules",
    "skills",
  ]);
});
test("長い状態の一括終了では照会ごとに終了IDと本文を対応させる", async () => {
  const states = Array.from({ length: 42 }, (_, i) => ({
    relationId: "effect-" + i,
    node: { text: "石畳に雨が残る。".repeat(18) + i },
    release: "乾いたら解除する。".repeat(15),
  }));
  const declaration = states.map((s) => s.node.text);
  const text = states
    .map((s) => `「${s.node.text}」を終える。${s.release}`)
    .join("");
  const tool = { id: "cloth", kind: "item" as const, label: "吸水布" };
  const question = {
    instructions: "確認",
    criteria: { true: "はい", false: "いいえ" },
  };
  const ids = states.map((s) => s.relationId);
  const picks = Object.fromEntries(
    ids.map((id, i) => ["state" + (i ? i + 1 : ""), id]),
  );
  const decide = vi.fn().mockResolvedValue({ stateConflict: 0, blocked: 0 });
  await selection.run(
    { actor: "a", template: "end", picks, declaration, evidence: [tool] },
    () =>
      askFixed(
        { decision, decide },
        "end",
        {
          text,
          nodes: [{ node: { id: "a" }, states }],
          changes: { endEdges: ids },
        },
        { stateConflict: question },
        [
          {
            state: { attempt: text, evidence: tool },
            questions: { s0Support: question },
          },
        ],
      ),
  );
  const ended = decide.mock.calls.flatMap(([, , state, qs]) => {
    if (!qs.stateConflict) return [];
    expect(
      state.nodes[0].states.map((s: (typeof states)[number]) => s.relationId),
    ).toEqual(state.changes.endEdges);
    return state.changes.endEdges;
  });
  expect(ended).toEqual(ids);
  expect(decide.mock.calls.at(-1)![2]).toMatchObject({
    attempt: { states: declaration },
    evidence: tool,
  });
  expect(
    decide.mock.calls.flatMap(
      ([, , s]) => s.records?.map((r: { state: unknown }) => r.state) ?? [],
    ),
  ).toEqual(states);
});
test("世界の制約と例外、申請が指した背景、拡張の条件はJevへの送信時にも残る", () => {
  const rule =
    "世界外からの移動は禁じられている。ただし本人と保護者が同意した帰還だけは認める。";
  const background = "港の灯台には青い屋根がある。";
  const premise = [rule, background, "境界では時の流れが異なる。"].join("\n\n");
  const criteria =
    "手当てでは相手の同意が必要。ほかの申請にもこの制約を適用する。";
  const law = { condition: "満潮の間に限る", outcome: "灯りが点く" };
  const text = "港の灯台を調べる";
  const question = {
    instructions: "照合",
    criteria: { true: "矛盾", false: "整合" },
  };
  for (const [state, questions] of [
    [
      { text, stateTarget: "actor", premise, criteria, law },
      { stateConflict: question },
    ],
    [
      { attempt: text, rules: { premise, criteria }, law },
      { materialConflict: question },
    ],
  ] as const) {
    expect(decisionRequest("fixture", state, questions).state).toEqual(state);
  }
  const repeated = {
    text,
    premise: [rule, rule, background].join("\n\n"),
    criteria,
    stateTarget: "actor",
  };
  expect(
    decisionRequest("fixture", repeated, { stateConflict: question }).state,
  ).toEqual({ ...repeated, premise: [rule, background].join("\n\n") });
  expect(repeated.premise).toBe([rule, rule, background].join("\n\n"));
});
test("状態変更の送信時に対象・既存状態・終了先を同じ短縮表記で結び、本文で指したIDは保持する", () => {
  const actor = "12345678-1234-4123-8123-123456789012";
  const target = "23456789-1234-4123-8123-123456789012";
  const state = {
    actor,
    targetId: target,
    checks: [{ actorId: actor }],
    nodes: [{ node: { id: target }, states: [{ about: [actor, target] }] }],
  };
  const question = {
    instructions: "成り立つか",
    criteria: { true: "可能", false: "不可能" },
  };
  expect(
    decisionRequest("fixture", state, { stateConflict: question }).state,
  ).toBe(state);
  const relationId = "34567890-1234-4123-8123-123456789012";
  const change = {
    actor,
    stateTarget: target,
    effects: [{ targetId: target, endStateIds: [relationId] }],
    changes: { endEdges: [relationId] },
    nodes: [{ node: { id: target }, states: [{ relationId }] }],
  };
  const send = (input: object) =>
    decisionRequest("fixture", input, { stateConflict: question }).state;
  expect(send(change)).toEqual({
    actor: "@1",
    stateTarget: "@2",
    effects: [{ targetId: "@2", endStateIds: ["@3"] }],
    changes: { endEdges: ["@3"] },
    nodes: [{ node: { id: "@2" }, states: [{ relationId: "@3" }] }],
  });
  const cited = { ...change, text: relationId };
  expect(send(cited)).toBe(cited);
});
test.each(["state", "explore", "opposition"])(
  "%sでは世界設定と質問を含む送信量で再選別し、指定した状態を残す",
  async (key) => {
    const decide = vi.fn().mockResolvedValue({});
    const field = key === "opposition" ? "materials" : "nodes";
    const required = {
      relationId: "seal",
      node: { id: "seal-script", text: "印が付いている" },
    };
    const rows = [
      { node: { id: "target" }, states: [required] },
      {
        node: { id: "a" },
        belongings: {
          skills: Array.from({ length: 20 }, (_, i) => ({
            id: "skill-" + i,
            text: "風".repeat(300),
          })),
        },
      },
    ];
    const premise = "設定".repeat(2000);
    const ask = (premise: string) =>
      judgeChecks(
        { decision, decide },
        "request",
        defaultDice,
        { premise, [field]: rows },
        [{ key, actorId: "a" }],
        {},
        {
          request: {
            text: "印を確かめる",
            subjects: ["a", "target"],
            requiredIds: new Set(["seal"]),
          },
          requiredIds: new Set(["a", "target"]),
        },
      );
    await ask(premise);
    const [, , state, questions] = decide.mock.calls[0]!;
    const fits = (s: object) =>
      withinDecisionLimit(decisionRequest("fixture", s, questions));
    expect(fits({ ...state, [field]: rows })).toBe(false);
    expect(fits(state)).toBe(true);
    expect(state.premise).toBe(premise);
    expect(state[field][0].states).toEqual([required]);
    expect(state[field][1].belongings.skills.length).toBeGreaterThan(0);
    await expect(ask(premise.repeat(3))).rejects.toMatchObject({
      code: "JUDGMENT_MATERIAL_LIMIT",
    });
    expect(decide).toHaveBeenCalledTimes(1);
  },
);
test.each([
  [1, 11, "世界の基準+1"],
  [-1, 9, "世界の基準-1"],
  [0, 10, "基本の難易度"],
] as const)(
  "世界の補正%sを適用し、公開する判定とJevの資料に設定を含めない",
  async (baseAdjustment, successThrough, thresholdBasis) => {
    const pool = withWorldLaws(
      defaultDice,
      WorldLaws.parse({ baseAdjustment }),
    );
    const decide = vi.fn().mockResolvedValue({});
    const checks = [{ key: "move", actorId: "a" }];
    const result = await judgeChecks(
      { decision, decide },
      "check",
      pool,
      {},
      checks,
    );
    expect(result?.settings.move).toStrictEqual({
      ...defaultDice,
      successThrough,
      thresholdBasis,
    });
    expect(Reflect.ownKeys({ ...pool })).toEqual(["count", "sides"]);
    expect(decide.mock.calls[0]?.[2]).toStrictEqual({ checks });
  },
);

const tide = {
  name: "潮を読む",
  scope: "explore" as const,
  condition: "潮を読める",
  outcome: "浅瀬へ出る",
  maxOutput: 1,
  adjustment: 2,
};
test("承認した拡張は使う本人だけに加算し、他者には名前も補正も出さない", async () => {
  const base = withWorldLaws(
    defaultDice,
    WorldLaws.parse({ baseAdjustment: -1 }),
  );
  const pool = withExtension(base, tide, "a");
  const decide = vi.fn().mockResolvedValue({
    s0Skill: 1,
    s0Practice: 1,
    lawCondition: 0.8,
    lawOutcome: 0.8,
  });
  const result = await judgeChecks({ decision, decide }, "check", pool, {}, [
    { key: "action", actorId: "a" },
    { key: "witness", actorId: "b" },
  ]);
  expect(result?.settings).toStrictEqual({
    action: {
      ...defaultDice,
      successThrough: 13,
      thresholdBasis: "使える技能+2、世界の基準-1、潮を読む+2",
    },
    witness: {
      ...defaultDice,
      successThrough: 9,
      thresholdBasis: "世界の基準-1",
    },
  });
  expect(Reflect.ownKeys({ ...pool })).toEqual(["count", "sides"]);
  expect(JSON.stringify(pool)).toBe(JSON.stringify(defaultDice));
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0]![2].law).toEqual({
    actor: "a",
    name: tide.name,
    condition: tide.condition,
    outcome: tide.outcome,
  });
  expect(decide.mock.calls[0]![3]).not.toHaveProperty("lawSkill");
  expect(decide.mock.calls[0]![3]).not.toHaveProperty("lawMaterial");
  await judgeChecks({ decision, decide }, "other", pool, {}, [
    { key: "witness", actorId: "b" },
  ]);
  expect(decide.mock.calls[1]![2]).not.toHaveProperty("law");
  expect(decide.mock.calls[1]![3]).not.toHaveProperty("lawCondition");
});

test("技能や材料を要する拡張は、他人の所持や申請者の主張だけでは使えない", async () => {
  const pool = withExtension(
    defaultDice,
    { ...tide, requireSkill: true, requireMaterial: true },
    "a",
  );
  const decide = vi.fn().mockResolvedValue({
    lawSkill: 1,
    lawMaterial: 1,
    lawCondition: 1,
    lawOutcome: 1,
  });
  const ask = (id: string) =>
    judgeChecks(
      { decision, decide },
      "test",
      pool,
      {
        materials: [
          {
            node: { id },
            belongings: { skills: [{ id: "tide" }], items: [{ id: "watch" }] },
          },
        ],
      },
      [{ key: "explore", actorId: "a" }],
    );
  await expect(ask("b")).rejects.toMatchObject({ code: "LAW_CONDITION_UNMET" });
  expect(await ask("a")).toMatchObject({
    settings: { explore: { successThrough: 12 } },
  });
});

test("手段の届く範囲を添えた判定は、規模の代わりに確度に比例して上限を下げる", async () => {
  const reach = {
    instructions: "遠すぎるか",
    criteria: { true: "はい", false: "いいえ" },
  };
  const ask = async (s0Reach: number) => {
    const decide = vi.fn().mockResolvedValue({ s0Skill: 1, s0Reach });
    const result = await judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {},
      [{ key: "explore", actorId: "a" }],
      { s0Reach: reach },
    );
    expect(decide.mock.calls[0]![3]).toMatchObject({ s0Reach: reach });
    expect(decide.mock.calls[0]![3]).not.toHaveProperty("s0Scale");
    return result!.settings.explore!;
  };
  expect(await ask(0.2)).toMatchObject({ successThrough: 12 });
  expect(await ask(0.99)).toMatchObject({
    successThrough: 3,
    thresholdBasis: expect.stringContaining("手段の届く範囲-9"),
  });
});

test("同じ資料で行為・相手・目撃者の補正を区別し、相手の名前や人数を理由に出さない", async () => {
  const decide = vi.fn().mockResolvedValue({
    s0Skill: 1,
    s0Practice: 1,
    s0Support: 1,
    s0Scale: 1,
    s0Adverse: 1,
    s0OpposingSkill: 1,
    s0OpposingAdverse0: 1,
    s0OpposingAdverse1: 0.79,
    s0OpposingAdverse2: 1,
    s0OpposingSupport: 1,
    s1Practice: 0.8,
    s1Support: 0.79,
  });
  const result = await judgeChecks(
    { decision, decide },
    "request",
    defaultDice,
    {},
    [
      {
        key: "action",
        actorId: "a",
        opponents: ["b", "c"],
        adjustment: -4,
        opposingStates: [
          "足が止まっている",
          "目がくらんでいる",
          "硬い殻に覆われている",
        ],
      },
      { key: "witness", actorId: "c", opponents: ["a"] },
    ],
  );
  expect(decide).toHaveBeenCalledTimes(1);
  // 相手に付いた状態は、渡された3件までを1件ずつ尋ねる。
  const [, , state, questions] = decide.mock.calls[0]!;
  expect(state.checks[0].opposingStates).toEqual([
    "足が止まっている",
    "目がくらんでいる",
    "硬い殻に覆われている",
  ]);
  expect(state.checks[1]).not.toHaveProperty("opposingStates");
  expect(JSON.stringify(state.checks)).not.toContain("adjustment");
  expect(
    Object.keys(questions).filter((key) => key.includes("OpposingAdverse")),
  ).toEqual(["s0OpposingAdverse0", "s0OpposingAdverse1", "s0OpposingAdverse2"]);
  expect(result?.settings).toMatchObject({
    action: {
      successThrough: 7,
      thresholdBasis:
        "使える技能+2、道具や状況+1、不利な状態-1、効果の規模-2、相手側の技能や実演-2、相手側の道具や状況-1、相手側の不利+4、相手の強さ-4",
    },
    witness: { successThrough: 12 },
  });
  expect(result?.settings.action?.thresholdBasis).not.toMatch(
    /実演\+2|[abc]|人目|人数/,
  );
});

test.each([false, true])(
  "相手の技能は別の照会で1件ずつ尋ね、何件当てはまっても1回だけ数えて名前を返す（選択式: %s）",
  async (selected) => {
    const skills = ["受け流し", "薬草の見分け", "身かわし"].map((name) => ({
      name,
      text: name + "ができる",
    }));
    const decide = vi.fn(async (_id: string, _role: string, state: object) =>
      "skills" in state
        ? { resist0: 0.8, resist1: 0.79, resist2: 1 }
        : { s0Skill: 0 },
    );
    const ask = (opposingSkills?: typeof skills) => {
      const run = () =>
        judgeChecks(
          { decision, decide },
          "request",
          defaultDice,
          { action: "爪を振るう", changes: { state: "傷" }, materials: ["他"] },
          [
            {
              key: "opposition",
              actorId: "a",
              opponents: ["b"],
              ...(opposingSkills && { opposingSkills }),
            },
          ],
        );
      return selected
        ? selection.run({ actor: "a", picks: {}, evidence: [] }, run)
        : run();
    };
    const result = await ask(skills);
    expect(result).toMatchObject({
      resisted: { opposition: ["受け流し", "身かわし"] },
      settings: {
        opposition: {
          successThrough: 8,
          thresholdBasis: "相手側の技能や実演-2",
        },
      },
    });
    expect(decide).toHaveBeenCalledTimes(2);
    const [main, resist] = decide.mock.calls as unknown as [
      string,
      string,
      object,
      object,
    ][];
    expect(JSON.stringify(main!.slice(2))).not.toMatch(
      /受け流し|OpposingSkill/,
    );
    // 行為者の側の記録は渡さず、技能ごとに1問ずつ尋ねる。
    expect(resist![2]).toEqual({
      attempt: "爪を振るう",
      changes: { state: "傷" },
      skills: { 0: skills[0], 1: skills[1], 2: skills[2] },
    });
    expect(Object.keys(resist![3])).toEqual(["resist0", "resist1", "resist2"]);
    // 技能のない相手には尋ねない。
    decide.mockClear();
    expect(await ask([])).toMatchObject({
      resisted: { opposition: [] },
      settings: { opposition: { successThrough: 10 } },
    });
    expect(decide).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(decide.mock.calls[0])).not.toContain("OpposingSkill");
  },
);

test("相手の技能が1回の照会に収まらないときは分け、全件を1回ずつ尋ねる", async () => {
  const opposingSkills = Array.from({ length: 50 }, (_, n) => ({
    name: "技" + n,
    text: "身を守る構えの説明。".repeat(30) + n,
  }));
  const asked: string[] = [];
  const decide = vi.fn(
    async (_id: string, _role: string, state: object, questions: object) => {
      if (!("skills" in state)) return {};
      expect(Object.keys(state.skills as object)).toEqual(
        Object.keys(questions).map((key) => key.slice("resist".length)),
      );
      asked.push(...Object.keys(questions));
      return { resist49: 1 };
    },
  );
  const result = await judgeChecks(
    { decision, decide },
    "request",
    defaultDice,
    { action: "爪を振るう" },
    [{ key: "opposition", actorId: "a", opponents: ["b"], opposingSkills }],
  );
  expect(decide.mock.calls.length).toBeGreaterThan(2);
  expect(asked).toEqual(opposingSkills.map((_, n) => "resist" + n));
  expect(result?.resisted.opposition).toEqual(["技49"]);
});

test.each([
  [0, 4],
  [1, 6],
])(
  "3回の対抗で追加回数の裏付けが%sなら成功上限は%i",
  async (s0Series, limit) => {
    const decide = vi.fn().mockResolvedValue({ s0Series });
    const result = await judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {},
      [{ key: "action", actorId: "a", strikes: 3 }],
    );
    expect(result?.settings.action?.successThrough).toBe(limit);
  },
);

test("選択の有無で本人の加点だけを絞り、相手の技能と目撃者の判定を保つ", async () => {
  const decide = vi.fn().mockResolvedValue({
    s0Skill: 1,
    s0Support: 1,
    s0Practice: 1,
    s0OpposingSkill: 1,
    s0Adverse: 1,
    s1Skill: 1,
    aid0: 1,
  });
  const ask = (evidence: Evidence) =>
    selection.run({ actor: "a", picks: {}, evidence }, () =>
      judgeChecks({ decision, decide }, "request", defaultDice, {}, [
        { key: "oppose", actorId: "a", opponents: ["b"] },
        { key: "witness", actorId: "b" },
      ]),
    );
  expect((await ask([]))?.settings).toMatchObject({
    oppose: { successThrough: 7 },
    witness: { successThrough: 12 },
  });
  const evidence: Evidence = [{ id: "r", label: "足場が安定", kind: "state" }];
  expect((await ask(evidence))?.settings.oppose?.successThrough).toBe(8);
  expect(decide.mock.calls[1]).toEqual(decide.mock.calls[0]);
  const [, , state, questions] = decide.mock.calls[2]!;
  expect(state.evidence).toEqual(evidence[0]);
  expect(Object.keys(questions)).toEqual(["aid0", "used0", "success0"]);
  expect(decide.mock.calls[1]![3]).toHaveProperty("s0OpposingSkill");
});
test("選んだ状態は有利に数えて終わり方が分かるときだけ、本人の判定に終了を残す", async () => {
  const decide = vi.fn();
  const ask = (scores: Record<string, number>) => {
    decide.mockResolvedValue(scores);
    return selection.run(
      {
        actor: "a",
        picks: {},
        evidence: [
          { id: "tool", label: "足場", kind: "item" },
          { id: "glow", label: "使うと消える光", kind: "state" },
        ],
      },
      () =>
        judgeChecks({ decision, decide }, "request", defaultDice, {}, [
          { key: "oppose", actorId: "a", opponents: ["b"] },
          { key: "witness", actorId: "b" },
        ]),
    );
  };
  for (const when of ["used", "success"]) {
    const result = await ask({ aid1: 0.8, [when + "1"]: 0.8 });
    expect(result?.settings.oppose).toMatchObject({
      thresholdBasis:
        "道具や状況（使うと消える光）+1。補正に数えなかった記録：足場",
      ops: [{ op: "end", id: "glow", when }],
    });
    expect(result?.settings.witness).not.toHaveProperty("ops");
  }
  // 別の根拠で有利になっても、当てはまらない状態は終えない。
  for (const [scores, thresholdBasis] of [
    [
      { aid1: 1, used1: 0.79, success1: 0.79 },
      "道具や状況（使うと消える光）+1。補正に数えなかった記録：足場",
    ],
    [
      { s0Support: 1, aid1: 0.79, used1: 1 },
      "道具や状況（足場）+1。補正に数えなかった記録：使うと消える光",
    ],
  ] as const) {
    const kept = await ask(scores);
    expect(kept?.settings.oppose).toMatchObject({ thresholdBasis });
    expect(kept?.settings.oppose).not.toHaveProperty("ops");
  }
});
test("補正の行には効いた記録の呼び名を添え、数えなかった記録を1行で示し、件数と長さを抑える（ADR-230）", async () => {
  const long = "あ".repeat(21);
  const evidence: Evidence = [
    { kind: "skill", id: "s", label: "解体の心得" },
    { kind: "experience", id: "e", label: "獣をさばいた" },
    { kind: "record", id: "m", label: "古い地図" },
    ...["鉤", "手袋", "砥石"].map((label, n) => ({
      kind: "item" as const,
      id: "i" + n,
      label,
    })),
    { kind: "item", id: "l", label: long },
    { kind: "state", id: "g", label: "追い風" },
  ];
  const decide = vi.fn(async (_id: string, _role: string, state: unknown) => {
    const id = (state as { evidence?: { id: string } }).evidence?.id;
    return id === undefined
      ? // 相手側と目撃者の補正は、記録を特定できないので名前を付けない。
        { s0OpposingSkill: 1, s1Skill: 1 }
      : {
          s0Skill: +(id === "s"),
          s0Practice: 1,
          s0Support: +(id !== "m"),
          aid7: 1,
          s1Skill: 1,
        };
  });
  const result = await selection.run({ actor: "a", picks: {}, evidence }, () =>
    judgeChecks({ decision, decide }, "request", defaultDice, {}, [
      { key: "oppose", actorId: "a", opponents: ["b"] },
      { key: "witness", actorId: "b", opponents: ["a"] },
    ]),
  );
  // 設問と呼び出しは、選んだ記録1件につき1回のまま。
  expect(decide).toHaveBeenCalledTimes(1 + evidence.length);
  expect(result?.settings.oppose?.thresholdBasis).toBe(
    `使える技能（解体の心得）+2、道具や状況（鉤・手袋・砥石ほか2件）+1、相手側の技能や実演-2。補正に数えなかった記録：獣をさばいた・古い地図`,
  );
  expect(result?.settings.witness?.thresholdBasis).toBe("使える技能+2");
  const clipped = await selection.run(
    { actor: "a", picks: {}, evidence: evidence.slice(6, 7) },
    () =>
      judgeChecks({ decision, decide }, "request", defaultDice, {}, [
        { key: "act", actorId: "a" },
      ]),
  );
  expect(clipped?.settings.act?.thresholdBasis).toBe(
    `道具や状況（${"あ".repeat(20)}…）+1`,
  );
});
test("根拠を追加しても必須照合と選択済みの照合は変わらず、各質問の回答だけを採用する", async () => {
  const skill = { kind: "skill" as const, id: "a", label: "技術" },
    other = { ...skill, id: "b", label: "別の技能" };
  const decide = vi.fn(async (_id: string, _role: string, state: unknown) => {
    const record = (state as { evidence?: { id: string } }).evidence;
    return record
      ? {
          s0Skill: record.id === "a" ? 0.9 : 0.03,
          s0Adverse: 0,
          s0Support: 1,
          s0OpposingSkill: 0,
        }
      : { s0Skill: 1, s0Adverse: 1, s0OpposingSkill: 1, s0Support: 1 };
  });
  const run = (evidence: Evidence) =>
    selection.run({ actor: "a", picks: {}, evidence }, () =>
      judgeChecks({ decision, decide }, "r", defaultDice, { text: "動かす" }, [
        { key: "choice", actorId: "a", opponents: ["b"] },
      ]),
    );
  expect((await run([other]))?.settings.choice?.successThrough).toBe(7);
  expect((await run([skill, other]))?.settings.choice?.successThrough).toBe(9);
  expect(decide.mock.calls[0]).toEqual(decide.mock.calls[2]);
  expect(decide.mock.calls[1]).toEqual(decide.mock.calls[4]);
  expect((await run([other, skill]))?.settings.choice?.successThrough).toBe(9);
});
test("手順や備えの加点は本人の試みに限り、目撃者や抽選器の景品には付けない", async () => {
  const decide = vi.fn().mockResolvedValue({ preparation: 0.8 });
  const ask = (key: string) =>
    judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      { text: "編み目を交互にして張力を均等にする" },
      [
        { key, actorId: "a" },
        { key: "witness", actorId: "b" },
      ],
    );
  for (const key of [
    "action",
    "state",
    "explore",
    "demand",
    "opposition",
    "appearance",
  ]) {
    const result = await ask(key);
    expect(result?.settings[key]).toMatchObject({
      successThrough: 11,
      thresholdBasis: "手順や備え+1",
    });
    expect(result?.settings.witness?.successThrough).toBe(10);
    expect(decide.mock.calls.at(-1)?.[3].preparation.instructions).toContain(
      "text",
    );
  }
  for (const action of ["足場を固める", { text: "足場を固める" }]) {
    await judgeChecks({ decision, decide }, "action", defaultDice, { action }, [
      { key: "action", actorId: "a" },
    ]);
    const field = typeof action === "string" ? "action" : "action.text";
    expect(decide.mock.calls.at(-1)?.[3].preparation.instructions).toContain(
      field,
    );
  }
  for (const key of [
    "draw",
    "seek:b",
    "departure:a",
    "attempt:a",
    "arrival:a",
  ]) {
    expect((await ask(key))?.settings[key]?.successThrough).toBe(10);
    expect(decide.mock.calls.at(-1)?.[3]).not.toHaveProperty("preparation");
  }
});

test("予約の進行には明確な肯定のうち最高点の候補を使い、同点なら先の候補を選ぶ", async () => {
  const progress = async (first: number, second: number) =>
    (
      await judgeChecks(
        {
          decision,
          decide: vi
            .fn()
            .mockResolvedValue({ advance0: first, advance1: second }),
        },
        "request",
        defaultDice,
        {},
        [],
        reservationQuestions({ advances: [{}, {}] }, "text"),
      )
    )?.reservation;
  expect(await progress(0.8, 0.8)).toMatchObject({ advances: 1 });
  expect(await progress(0.8, 0.8000000000000002)).toMatchObject({
    advances: 2,
  });
  expect(await progress(0.2, 0)).toMatchObject({ advances: null });
  expect(await progress(0.20000000000000004, 1)).toMatchObject({ advances: 2 });
  expect(await progress(0.5, 0.79)).toMatchObject({ advances: null });
  // 合わない場合と、曖昧で決められない場合の理由を分ける（#1736）。
  expect(await progress(0, 0.2)).toMatchObject({
    advances: null,
    advancesBasis: "今回の行動と一致する要件がありません。",
  });
  expect(await progress(0, 0.21)).toMatchObject({
    advances: null,
    advancesBasis: "今回の行動が予約の要件に当たるか、判断できませんでした。",
  });
});

test("選択式の到着条件は同じ選択から文と式を作るので、条件文と式の食い違いをJevに尋ねない", () => {
  const plan = {
    when: "本人が「離れた場所」に着いたら",
    whenCondition: { eq: ["$actor.directPlaceId", "p"] as [string, string] },
  };
  const ask = (plan_: string) =>
    JSON.stringify(
      selection.run(
        { actor: "a", evidence: [], picks: { plan: plan_ } },
        () => reservationQuestions(plan, "attempt").reservationConflict,
      ),
    );
  expect(ask("when")).not.toContain("条件文と式");
  // 申請者が文と式を書いた条件は、食い違いを尋ねる。
  expect(ask("now")).toContain("条件文と式の食い違い");
  expect(
    JSON.stringify(reservationQuestions(plan, "attempt").reservationConflict),
  ).toContain("条件文と式が別の条件を指す");
});

test("対抗の移動先と場所は同じ短縮IDで照合し、UUIDの違いは判定に持ち込まない", () => {
  const make = (id: string, text = "移動") =>
    selection.run(
      { actor: "a", evidence: [], picks: {} },
      () =>
        decisionRequest(
          "jev",
          { destinations: { [id]: "坂道" }, targetId: id, text },
          {
            oppositionConflict: {
              instructions: "照合",
              criteria: { true: "はい", false: "いいえ" },
            },
          },
        ).state,
    );
  const id = "73868490-57cf-4d60-94fa-d7fcfd340831";
  expect(make(id)).toEqual(make("37498c70-1791-44eb-a697-b85a51806537"));
  expect(make(id)).toMatchObject({
    targetId: "@1",
    destinations: { "@1": "坂道" },
  });
  expect(make(id, id)).toMatchObject({
    targetId: id,
    destinations: { [id]: "坂道" },
  });
});
