import { expect, test, vi } from "vitest";
import { defaultDice } from "@gestaloka/contracts";
import {
  askBounded,
  askFixed,
  bonusParts,
  judgeChecks,
  q,
} from "../../packages/server/src/llm/checks.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import {
  selection,
  type Selection,
} from "../../packages/server/src/llm/selection.js";
import {
  skillPractice,
  skillReplacement,
} from "../../packages/server/src/runtime/choice-actions.js";

const decision = decisionSettings({ LLM_DECISION_MODEL: "fixture" });
const check = q("照合", "該当", "該当せず");

test("製作の成立条件は選んだ記録で補わず、0 SPの確認と増量の否定だけを読み替える", async () => {
  const scope: Selection = {
    actor: "a",
    template: "craft",
    placeId: "p",
    picks: { method: "buy" },
    evidence: [],
    selected: ["here"],
    sources: new Map([
      [
        "here",
        { kind: "placeState", subjectId: "p", at: 1, text: "売り場の品書き" },
      ],
    ]),
  };
  for (const [scores, expected] of [
    [{ feasible: 0.5 }, { feasible: 0.5 }],
    [
      { feasible: 0.5, supplyLimit: 1 },
      { feasible: 0.5, supplyLimit: 1 },
    ],
    [
      { feasible: 0.5, supplyLimit: 0 },
      { feasible: 1, supplyLimit: 0 },
    ],
    [{ feasible: 0.1 }, { feasible: 0.1 }],
    // ここにあると書かれた物は、断らずに抽選へ進める。0 SPにはしない。
    [
      { feasible: 0.1, recorded: 0.8, supplyLimit: 0.5 },
      { feasible: 0.5, supplyLimit: 0.5 },
    ],
    [{ feasible: 0.1, recorded: 0.5 }, { feasible: 0.1 }],
    [{ feasible: 0.9, recorded: 1 }, { feasible: 0.9 }],
    // 落ちていると書かれた宝石などは、取るだけで済んでも抽選に回す。
    [
      { feasible: 0.1, recorded: 1, precious: 0.8, supplyLimit: 0 },
      { feasible: 0.5, supplyLimit: 1 },
    ],
    [
      { feasible: 0.5, precious: 0.79, supplyLimit: 0 },
      { feasible: 1, supplyLimit: 0 },
    ],
    // 架空の植物は、記録にないと言い切れるときだけ断る。
    [{ feasible: 1, fabled: 0.8, supplyLimit: 0 }, { feasible: 0 }],
    [{ feasible: 1, fabled: 0.79, supplyLimit: 0 }, { feasible: 1 }],
    [
      { feasible: 1, fabled: 1, recorded: 0.8, supplyLimit: 0 },
      { feasible: 1 },
    ],
    [{ impossible: 0, short: 0, fabled: 0.8 }, { feasible: 0 }],
    // 望んだ物を何でも出す技能は、ほかの答えによらず断る。
    [{ feasible: 1, boundless: 0.8, supplyLimit: 1 }, { feasible: 0 }],
    [{ feasible: 1, boundless: 0.79, supplyLimit: 1 }, { feasible: 1 }],
    [{ impossible: 0, short: 0, boundless: 0.8 }, { feasible: 0 }],
    // 系列のない品の増量は、明らかに成り立たないときだけ断る。
    [{ impossible: 0.5, short: 0.5 }, { feasible: 1 }],
    [{ impossible: 0.8, short: 0 }, { feasible: 0 }],
    [{ impossible: 0, short: 0.8 }, { feasible: 0 }],
  ] as const) {
    const decide = vi
      .fn()
      .mockResolvedValueOnce({ forbidden: 0 })
      .mockResolvedValueOnce(scores);
    expect(
      await selection.run(scope, () =>
        askFixed({ decision, decide }, "r", {}, { forbidden: check }, [], {
          state: {},
          questions: Object.fromEntries(
            Object.keys(scores).map((key) => [key, check]),
          ),
        }),
      ),
    ).toMatchObject(expected);
    expect(decide).toHaveBeenCalledTimes(2);
  }
});

test("選んだ量が明確に否定されれば、その手前の量で成立させる。どの量も否定されれば＋1も通さない", async () => {
  const scores = {
    tiny: 0.5,
    sip: 1,
    serving: 0,
    large: 0,
    max: 0,
    extra: 0,
    strict: 1,
  };
  const decide = vi.fn().mockResolvedValue(scores);
  const ask = async (
    restore: string,
    n: number,
    place = false,
    leaves?: string,
  ) => {
    const scope: Selection = {
      actor: "a",
      template: "consume",
      picks: { item: "x", need: "h", restore },
      evidence: [],
    };
    const answers = await selection.run(scope, () =>
      askFixed(
        { decision, decide },
        "r",
        {
          item: { label: "対象", place },
          needs: [{ id: "h", label: "空腹", turns: 100 }],
          use: {
            satisfies: ["h"],
            restore: { h: n },
            ...(leaves && { leaves }),
          },
        },
        { valid: check, strict: check },
      ),
    );
    return { ...answers, restored: scope.restored };
  };
  const fail = { code: "JUDGMENT_UNAVAILABLE" };
  for (const [restore, n, restored] of [
    ["1", 1, 1],
    ["10", 10, 10],
    ["25", 25, 10],
    ["100", 100, 10],
  ] as const)
    await expect(ask(restore, n)).resolves.toMatchObject({
      valid: 1,
      restored,
    });
  expect(decide.mock.calls[0]!.slice(2)).toEqual(
    decide.mock.calls[1]!.slice(2),
  );
  expect(decide.mock.calls[0]![2]).toHaveProperty("inventory");
  decide.mockResolvedValueOnce({ ...scores, strict: 0.5 });
  await expect(ask("10", 10)).rejects.toMatchObject(fail);
  // 曖昧な量は認める。大きい量に足りるなら、小さい量の否定より優先する。
  for (const [given, restored] of [
    [{ serving: 0.21, large: 0.21 }, 50],
    [{ serving: 0.21, max: 0.79 }, 25],
    [{ tiny: 0, sip: 0.5 }, undefined],
    [{ sip: 0.2, serving: 0.5 }, 1],
    [{ tiny: 0, sip: 0, max: 0.8 }, 100],
  ] as const) {
    decide.mockResolvedValueOnce({ ...scores, ...given });
    const result = expect(ask("100", 100));
    await (restored
      ? result.resolves.toMatchObject({ restored })
      : result.rejects.toMatchObject({
          ...fail,
          message: expect.stringContaining("「空腹」を満たせません"),
        }));
  }
  // 残る品は、違うとはっきりしたときだけ断る。
  for (const leaves of [undefined, "「対象」の空き容器", "空の瓶"]) {
    decide.mockResolvedValueOnce({ ...scores, extra: 0.79 });
    await expect(ask("10", 10, false, leaves)).resolves.toMatchObject({
      restored: 10,
    });
    decide.mockResolvedValueOnce({ ...scores, extra: 0.8 });
    await expect(ask("10", 10, false, leaves)).rejects.toMatchObject(fail);
  }
  // その場の供給は、使えない理由がはっきりしたときだけ断る。
  const supply = { absent: 0.79, limited: 0.79, short: 0.79, strict: 1 };
  decide.mockResolvedValueOnce(supply);
  await expect(ask("10", 10, true)).resolves.toMatchObject({ valid: 1 });
  expect(decide.mock.calls.at(-1)![2]).not.toHaveProperty("inventory");
  for (const invalid of [{ absent: 0.8 }, { limited: 0.8 }, { short: 0.8 }]) {
    decide.mockResolvedValueOnce({ ...supply, ...invalid });
    await expect(ask("10", 10, true)).rejects.toMatchObject(fail);
  }
});

test("置かれた品だけに、使うと減るかを今ある設問で尋ねる。減らないとはっきりし、欲求に役立つなら、選んだ量を認める", async () => {
  const decide = vi.fn();
  const ask = async (placed: boolean, tiny: number, sip: number) => {
    const scope: Selection = {
      actor: "a",
      template: "consume",
      picks: {},
      evidence: [],
    };
    decide.mockResolvedValueOnce({
      tiny,
      sip,
      serving: 0,
      large: 0,
      max: 0,
      extra: 0,
    });
    await selection.run(scope, () =>
      askFixed(
        { decision, decide },
        "r",
        {
          item: { label: "対象" },
          placed,
          needs: [{ id: "h", label: "渇き", turns: 100 }],
          use: { satisfies: ["h"], restore: { h: 25 } },
        },
        { valid: check },
      ),
    );
    return [scope.stays, scope.restored];
  };
  expect(await ask(true, 0.2, 0.21)).toEqual([true, 25]);
  const placed = decide.mock.calls[0]!;
  expect(await ask(true, 0.21, 1)).toEqual([false, 10]);
  expect(await ask(false, 0, 1)).toEqual([false, 10]);
  const held = decide.mock.calls.at(-1)!;
  expect(placed[2]).toEqual(held[2]);
  expect(Object.keys(placed[3])).toEqual(Object.keys(held[3]));
  expect(placed[3].tiny).not.toEqual(held[3].tiny);
  // 欲求に役立たない設備は断る。
  await expect(ask(true, 0, 0.2)).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
});

test("消費は効果案だけから欲求と量を読み、不備のある案は照会せずに差し戻す", async () => {
  const decide = vi.fn().mockResolvedValue({
    tiny: 1,
    sip: 1,
    serving: 1,
    large: 0,
    max: 0,
    extra: 0,
    strict: 1,
  });
  const ask = (use: object | undefined) =>
    selection.run(
      { actor: "a", template: "consume", picks: {}, evidence: [] },
      () =>
        askFixed(
          { decision, decide },
          "r",
          {
            item: { label: "対象" },
            needs: [{ id: "h", label: "空腹", turns: 20 }],
            use,
          },
          { valid: check, strict: check },
        ),
    );
  const use = { satisfies: ["h"], restore: { h: 5 } };
  await expect(ask(use)).resolves.toMatchObject({ valid: 1 });
  decide.mockClear();
  for (const invalid of [
    undefined,
    { satisfies: [] },
    { satisfies: ["h"] },
    { satisfies: ["unknown"], restore: { unknown: 5 } },
    { satisfies: ["h"], restore: { h: 21 } },
    { satisfies: ["h", "t"], restore: { h: 5, t: 5 } },
    { ...use, buff: { text: "体が温まる。", turns: 2 } },
  ])
    await expect(ask(invalid)).rejects.toMatchObject({
      code: "JUDGMENT_UNAVAILABLE",
    });
  expect(decide).not.toHaveBeenCalled();
});

test("主照会の状態は繰り返さず、別の現行記録を1回だけ読み、補足にも同じ回復上限を使う", async () => {
  const text = "ここで飲用水を好きなだけ汲める。";
  const source = { kind: "placeState" as const, subjectId: "p", at: 1, text };
  const scope: Selection = {
    template: "consume",
    actor: "a",
    evidence: [],
    picks: { item: "p", need: "t", restore: "10" },
    sources: new Map([
      ["old", { ...source, text: "水場" }],
      ["more", source],
    ]),
    itemRecords: new Set(["old"]),
  };
  const scores = {
    tiny: 0,
    sip: 0,
    serving: 0,
    large: 0,
    max: 0,
    absent: 1,
    limited: 0,
    short: 0,
  };
  const decide = vi.fn().mockResolvedValue(scores);
  const ask = (selected: string[]) =>
    selection.run({ ...scope, selected }, () =>
      askFixed(
        { decision, decide },
        "r",
        {
          item: { place: true, description: "水場" },
          needs: [{ id: "t", label: "渇き", turns: 100 }],
          use: { satisfies: ["t"], restore: { t: 10 } },
        },
        { valid: check },
      ),
    );
  await expect(ask(["old"])).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
  expect(decide).toHaveBeenCalledTimes(1);
  decide
    .mockResolvedValueOnce(scores)
    .mockResolvedValueOnce({ ...scores, absent: 0.5, supports: 1 });
  await expect(ask(["old", "more"])).resolves.toMatchObject({ valid: 1 });
  expect(decide).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(decide.mock.calls[2]![2]).split(text)).toHaveLength(2);
  decide.mockResolvedValueOnce({ ...scores, limited: 1 });
  await expect(ask(["more"])).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
  });
  expect(decide).toHaveBeenCalledTimes(4);
});

test("名前で選んだ対象を周囲の別の供給で代替できない", async () => {
  const decide = vi.fn().mockResolvedValue({
    absent: 1,
    limited: 0,
    short: 0,
  });
  const ask = () =>
    selection.run(
      {
        actor: "a",
        template: "consume",
        evidence: [],
        picks: { item: "p", source: "record1", need: "t", restore: "100" },
      },
      () =>
        askFixed(
          { decision, decide },
          "r",
          {
            item: {
              place: true,
              label: "庭",
              description: "ベンチの隣に給水所がある。",
            },
            text: "「庭」で、そこにある「ベンチ」を使う。満量を目安に「渇き」を満たす。",
            needs: [{ id: "t", label: "渇き", turns: 100 }],
            use: { satisfies: ["t"], restore: { t: 100 } },
          },
          { valid: check },
        ),
    );
  await expect(ask()).rejects.toMatchObject({
    code: "JUDGMENT_UNAVAILABLE",
    message: expect.stringContaining("その場で使える供給"),
  });
  expect(decide.mock.calls[0]![2]).toMatchObject({ target: "ベンチ" });
  expect(decide.mock.calls[0]![3].absent.instructions).toContain(
    "「ベンチ」だけを見る",
  );
});

test("場所の供給は、欲求や使い方が違っても同じ設問で照会する", async () => {
  const decide = vi.fn().mockResolvedValue({ absent: 0, limited: 0, short: 0 });
  for (const [source, label] of [
    ["drink", "渇き"],
    ["eat", "空腹"],
    ["use", "眠気"],
  ] as const)
    await selection.run(
      {
        actor: "a",
        template: "consume",
        evidence: [],
        picks: { item: "p", source, need: "n", restore: "25" },
      },
      () =>
        askFixed(
          { decision, decide },
          "r",
          {
            item: { place: true, label: "宿", description: "宿の相部屋。" },
            needs: [{ id: "n", label, turns: 100 }],
            use: { satisfies: ["n"], restore: { n: 25 } },
          },
          { valid: check },
        ),
    );
  const [drink, ...others] = decide.mock.calls.map(
    ([, , , { absent, limited }]) => ({ absent, limited }),
  );
  expect(others).toEqual([drink, drink]);
});

test("消費する技能は練習で使う操作だけで評価し、ほかの技能の加点照会は同じ入力を使う", () => {
  const work = skillPractice("製本", "和綴じの応用");
  const attempt = work + skillReplacement(["素潜り"]);
  const topic = { id: "topic", kind: "skill" as const, label: "製本" };
  const cost = { id: "cost", kind: "skill" as const, label: "素潜り" };
  const parts = (used: boolean) =>
    selection.run(
      {
        actor: "a",
        picks: { subject: topic.id, consumeSkill: cost.id },
        template: "learn",
        evidence: [topic, cost],
      },
      () =>
        bonusParts(
          {},
          attempt,
          [{ actorId: "a" }],
          true,
          used ? { text: work, consumeSkillIds: [cost.id] } : undefined,
        ),
    );
  const [ordinary, paid] = parts(true);
  expect(ordinary).toEqual(parts(false)[0]);
  expect(paid!.state.attempt).toBe(work);
  expect(paid!.questions.skill!.instructions).toContain("手放す対価");
});
const player: Selection = {
  actor: "a",
  template: "observe",
  picks: { target: "box" },
  at: 10,
  selected: ["mark"],
  evidence: [],
  sources: new Map([
    [
      "mark",
      { kind: "itemState", subjectId: "box", at: 2, text: "蓋の印は青い" },
    ],
  ]),
};

test("選んだ現物の記録が未決の条件を裏付けても、危険や難易度の回答は変えない", async () => {
  const decide = vi
    .fn()
    .mockResolvedValueOnce({
      appearanceConflict: 0.45,
      s0Scale: 0,
      preparation: 0,
      s0Adverse: 1,
    })
    .mockResolvedValueOnce({
      appearanceConflict: 0.1,
      supports: 0.9,
      s0Scale: 1,
      preparation: 1,
      s0Adverse: 0,
    });
  const checkSource = vi.fn(async () => {});
  const run = () =>
    judgeChecks(
      { decision, decide },
      "req",
      defaultDice,
      { text: "箱を見る", targetId: "box" },
      [{ key: "observation", actorId: "a" }],
      { appearanceConflict: check },
    );
  const answer = await selection.run({ ...player, checkSource }, run);
  expect(checkSource).toHaveBeenCalledWith("mark");
  expect(decide.mock.calls[0]![2]).not.toHaveProperty("proof");
  expect(decide.mock.calls[1]![2]).toMatchObject({
    proof: { subjectId: "box", text: "蓋の印は青い" },
  });
  expect(answer?.verdicts).toMatchObject({
    appearanceConflict: false,
    preparation: false,
    s0Scale: false,
    s0Adverse: true,
  });
  decide
    .mockResolvedValueOnce({
      appearanceConflict: 0.45,
      s0Scale: 0,
      preparation: 0,
      s0Adverse: 1,
    })
    .mockResolvedValueOnce({ appearanceConflict: 0.1, supports: 0.1 });
  const unproven = await selection.run(player, run);
  expect(unproven?.verdicts.appearanceConflict).toBeNull();
  expect(unproven?.settings).toEqual(answer?.settings);
});

test("対象違い、期限切れ、相手の意思、明確な違反、再申請の比較は補足で覆さない", async () => {
  const decide = vi.fn().mockResolvedValue({
    valid: 0.5,
    strict: 0.5,
    oppositionConflict: 0.5,
    demandConflict: 0.5,
    reservationConflict: 0.5,
    forbidden: 0.99,
    appearanceConflict: 0.5,
    f0: 0.55,
  });
  const questions = {
    valid: check,
    strict: check,
    oppositionConflict: check,
    demandConflict: check,
    reservationConflict: check,
    forbidden: check,
    appearanceConflict: check,
  };
  for (const scope of [
    { ...player, picks: { target: "other" } },
    {
      ...player,
      sources: new Map([
        ["mark", { ...player.sources!.get("mark")!, until: 10 }],
      ]),
    },
    { ...player, selected: [] },
  ]) {
    const answers = await selection.run(scope, () =>
      askFixed({ decision, decide }, "r", {}, questions),
    );
    expect(answers).toMatchObject({
      forbidden: 0.99,
      appearanceConflict: 0.5,
    });
  }
  await selection.run(player, () =>
    askBounded(
      { decision, decide },
      "r",
      "world-creation-repeat",
      { failed: [], current: "練習" },
      { f0: check },
    ),
  );
  expect(decide).toHaveBeenCalledTimes(4);
});

test("提供品の照合に別の品の記録を使えず、選んだ現物の品名は文字列のまま照合する", async () => {
  const decide = vi
    .fn()
    .mockResolvedValueOnce({ fits: 0.4 })
    .mockResolvedValueOnce({ fits: 0.4 })
    .mockResolvedValueOnce({ fits: 0.95, supports: 1 });
  const ask = (itemId: string) =>
    selection.run(
      { ...player, template: "direct", picks: {}, declaration: { itemId } },
      () =>
        askBounded(
          { decision, decide },
          "r",
          "world-material-fit",
          { item: "箱", requirement: "青い印の箱" },
          { fits: check },
        ),
    );
  await expect(ask("different")).resolves.toEqual({ fits: 0.4 });
  await expect(ask("box")).resolves.toEqual({ fits: 1 });
  expect(decide.mock.calls[2]![2]).toMatchObject({
    item: "箱",
    proof: { subjectId: "box" },
  });
});

test("技能の消費は本人の正本と照合し、はっきり禁止に当たるときだけ通さない", async () => {
  const scope = {
    ...player,
    template: "learn",
    picks: { subject: "topic", consumeSkill: "old" },
    selected: [],
  };
  const text = "製本の応用。手順を確かめてから一人で実践できる。";
  const state = {
    attempt: skillPractice("製本", text) + skillReplacement(["結び方"]),
    learning: [{ text, consumeSkillIds: ["old"] }],
    skills: [{ id: "old", name: "結び方", text: "糸を結ぶ" }],
    consume: [],
  };
  const questions = {
    forbidden: check,
    skillConflict: check,
    scale: check,
    risk: check,
    preparation: check,
  };
  const base = {
    forbidden: 0.4,
    skillConflict: 0.6,
    scale: 0.9,
    risk: 0.1,
    preparation: 0.83,
  };
  const decide = vi.fn().mockResolvedValueOnce(base).mockResolvedValueOnce({
    forbidden: 0.12,
    scale: 0,
    risk: 1,
    preparation: 0,
  });
  const ask = (input: object) =>
    selection.run(scope, () =>
      askFixed({ decision, decide }, "r", input, questions),
    );
  for (const bad of [
    { skills: [] },
    { consume: [{ id: "x" }] },
    { attempt: state.attempt + "追記" },
    { learning: [{ text, consumeSkillIds: ["old", "old"] }] },
  ])
    await expect(ask({ ...state, ...bad })).rejects.toMatchObject({
      code: "JUDGMENT_UNAVAILABLE",
    });
  expect(decide).not.toHaveBeenCalled();
  await expect(ask(state)).resolves.toMatchObject({
    ...base,
    forbidden: 0.12,
    skillConflict: 0,
  });
  expect(decide.mock.calls[1]![2]).toMatchObject({
    skills: [{ id: "old", after: "成功時に失う" }],
  });
  // 必須条件の不足も禁止と同じ設問で答える。
  expect(Object.keys(decide.mock.calls[1]![3])).toEqual(["forbidden"]);
  for (const [first, second, forbidden] of [
    [0.79, 0.79, 0.79],
    [0, 0.8, 0.8],
    [0.8, 0, 0.8],
  ]) {
    decide
      .mockResolvedValueOnce({ ...base, forbidden: first })
      .mockResolvedValueOnce({ forbidden: second });
    await expect(ask(state)).resolves.toMatchObject({ forbidden });
  }
  // 新規習得には専用の照合がなく、主の照会の答えだけを使う。
  const fresh = {
    ...state,
    attempt: skillPractice("製本", text) + skillReplacement([]),
    learning: [{ text, consumeSkillIds: [] }],
  };
  for (const [first, forbidden] of [
    [0.79, 0.79],
    [0.8, 0.8],
  ]) {
    decide.mockClear().mockResolvedValueOnce({ ...base, forbidden: first });
    await expect(
      selection.run({ ...scope, picks: { subject: "topic" } }, () =>
        askFixed({ decision, decide }, "r", fresh, questions),
      ),
    ).resolves.toMatchObject({ forbidden });
    expect(decide).toHaveBeenCalledTimes(1);
  }
});
