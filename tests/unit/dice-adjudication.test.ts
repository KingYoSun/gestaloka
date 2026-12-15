import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  assembleDiceResult,
  prepareDiceAdjudication,
} from "../../packages/server/src/llm/dice-adjudication.js";
import {
  explorePrompt,
  groundingPrompt,
  strictReviewPrompt,
  workMaterialPrompt,
  decidePrompt,
} from "../../packages/server/src/llm/dice-instructions.js";

const messages = (system: string, input: unknown) => [
  { role: "system" as const, content: system },
  { role: "user" as const, content: JSON.stringify(input) },
];

test("試作の判断だけでは手元の証拠を代用せず、完成品の取得や厳格審査も迂回できない", async () => {
  const role = "world-creation-dice";
  for (const strict of [true, false]) {
    const plan = await prepareDiceAdjudication(
      role,
      messages(
        groundingPrompt +
          workMaterialPrompt +
          (strict ? strictReviewPrompt : ""),
        {
          actor: "本人",
          nodes: [
            {
              node: { id: "本人" },
              belongings: { items: [{ id: "a1", label: "試験板" }] },
            },
          ],
          proposals: [
            "試験板の色を記録",
            "別の道具を試す",
            "試験板で完成品を取り出す",
          ].map((text) => ({ itemGeneration: true, text })),
        },
      ),
      "fixture",
      "hash",
      vi.fn(),
      async () => ({
        trial0: 1,
        stock0: 0.4,
        trial1: 1,
        stock1: 0.4,
        trial2: 1,
        stock2: 0.99,
        support2: 0.04,
      }),
    );
    const roll = { successThrough: 12 },
      refused = { reject: expect.any(String) };
    expect(
      assembleDiceResult(
        { settings: [roll, roll, roll] },
        role,
        plan.assembly,
        plan.messages,
      ),
    ).toEqual({
      settings: [strict ? refused : roll, refused, refused],
    });
  }
});

test("普段の行為に引用を強制せず、手持ちと技能の本文は本人の手段だけを裏付ける", async () => {
  const role = "world-creation-dice";
  const skill = "布を光らせる",
    tool = "織り枠",
    basis = "昔は織物屋の主人だった";
  const { assembly, messages: prepared } = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt, {
      actor: "本人",
      nodes: [
        {
          node: { id: "本人" },
          belongings: {
            skills: [{ text: skill, basis }],
            items: [{ label: tool, id: "a" }],
          },
        },
        {
          node: { id: "他人" },
          belongings: { skills: [{ text: "糸を染める" }] },
        },
      ],
      proposals: [
        "糸を買う",
        "布を光らせる",
        "枠を使う",
        "もう一台拾う",
        "過去の所属",
        "糸を染める",
      ].map((text, i) => ({ text, itemGeneration: i !== 4 })),
    }),
    "fixture",
    "hash",
    vi.fn(),
    async () => ({
      stock0: 0.31,
      support0: 0.1,
      stock1: 0.22,
      technology1: 0.9,
      support1: 0.6,
      technology2: 0.9,
      support2: 0.6,
      stock3: 0.9,
      technology3: 0.95,
      support3: 0.6,
      history4: 0.9,
      support4: 0.6,
      technology5: 0.9,
      support5: 0.6,
    }),
  );
  const roll = { successThrough: 11 };
  const quoted = (originQuote: string) => ({ ...roll, originQuote });
  const check = (originQuote?: unknown, repair = false) => {
    const reject = { reject: "対象外" };
    const result = assembleDiceResult(
      {
        settings: [
          roll,
          { ...roll, originQuote },
          reject,
          reject,
          reject,
          reject,
        ],
      },
      role,
      assembly,
      prepared,
      repair,
    );
    return (result.settings as unknown[])[1];
  };
  for (const parts of [[skill, tool], skill + "\n" + tool])
    expect(check(parts)).toEqual(roll);
  expect(check([skill, basis])).toEqual({
    reject: expect.stringContaining("現物や由来"),
  });
  expect(() => check(undefined, true)).toThrow("originQuote");
  expect(check()).toEqual({
    reject: expect.stringContaining("引用が回答に含まれていません"),
  });
  const mismatch = { reject: expect.any(String) };
  expect(
    assembleDiceResult(
      {
        settings: [
          roll,
          quoted(skill),
          quoted(tool),
          quoted(tool),
          quoted(basis),
          quoted("糸を染める"),
        ],
      },
      role,
      assembly,
      prepared,
    ),
  ).toEqual({ settings: [roll, roll, roll, mismatch, mismatch, mismatch] });
});

test("未着の道具を使う案だけを差し戻し、別の現物を使う案と、過去の観察で確かめられなかったことを今から試す案は主GMへ渡す", async () => {
  const role = "world-creation-dice",
    observation = "色が変わったが温度は測れなかった。";
  const pendingItems = [{ label: "検査器", dueAt: "2030-01-01T00:00:00Z" }];
  const { assembly, messages: prepared } = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt, {
      pendingItems,
      recentAttempts: { actor: [{ observation }] },
      nodes: [
        {
          node: { id: "actor" },
          belongings: { items: [{ id: "old", label: "旧式の検査器" }] },
        },
      ],
      proposals: [
        "注文中の検査器で測った",
        "手持ちの旧式で測る",
        "色と温度の関係をこれから調べる",
      ].map((text) => ({ text })),
    }),
    "fixture",
    "hash",
    vi.fn(),
    async (state, questions) => {
      expect(state).toMatchObject({
        pendingItems: ["検査器"],
        world: {
          observations: [observation],
          records: [{ items: [["旧式の検査器", undefined]] }],
        },
      });
      expect(questions).toHaveProperty("pendingUse0");
      expect(Object.keys(questions).join()).not.toContain("overclaim");
      return { pendingUse0: 0.92, pendingUse1: 0.1 };
    },
  );
  const roll = { successThrough: 12 },
    apply = { apply: true, ops: [] };
  // 差し戻しを固定した案の理由に、以前の観察の未確認を無いことの根拠として挙げさせない。
  expect(prepared[0]!.content).toContain("無いことの根拠に挙げない");
  expect(
    assembleDiceResult(
      { settings: [apply, roll, roll] },
      role,
      assembly,
      prepared,
    ),
  ).toEqual({
    settings: [{ reject: expect.stringContaining("届いて") }, roll, roll],
  });
});

test("厳格審査では曖昧な裏付けから在庫を認めず、自然な採集と十分な裏付けのある案の成功範囲を保つ", async () => {
  const role = "world-creation-dice";
  const premise = "工房の星図盤が一台、納品を待っている。";
  const roll = { successThrough: 12 };
  for (const strict of [false, true]) {
    const { messages: prepared, assembly } = await prepareDiceAdjudication(
      role,
      messages(groundingPrompt + (strict ? strictReviewPrompt : ""), {
        premise,
        proposals: ["星図盤を受け取る", "浜で小枝を拾う", "二台目を探す"].map(
          (text) => ({ text, itemGeneration: true }),
        ),
      }),
      "fixture",
      "hash",
      vi.fn(),
      async () => ({
        stock0: 1,
        support0: 0.9,
        stock1: 0.05,
        support1: 0.1,
        stock2: 0.7,
        support2: 0.4,
      }),
    );
    const item = { ...roll, originQuote: premise };
    const result = assembleDiceResult(
      { settings: [item, roll, item] },
      role,
      assembly,
      prepared,
    );
    expect(result).toEqual({
      settings: [roll, roll, strict ? { reject: expect.any(String) } : roll],
    });
  }
});

test("Jevは世界と申請の主張を別に照合し、裏付けのない飛躍だけを抽選・取り分けから除く", async () => {
  const role = "world-creation-dice";
  const premise = "航海には星と風を読む島々。";
  const observation = "箱の刻印は見えたが、中身は確かめられなかった。";
  const { assembly, messages: prepared } = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, {
      premise,
      nodes: [
        { node: { kind: "event", text: observation } },
        {
          node: { kind: "existence", text: "港" },
          states: [{ node: { text: "古代船が一隻沈んでいる。" } }],
        },
      ],
      proposals: [
        { text: "軌道港という浜で衛星を回収する" },
        { text: "箱には衛星があったので取り分ける", fromPlace: true },
        { text: "記録された古代船を引き上げる" },
        { text: "浜の漂木を拾う" },
      ].map((p) => ({ ...p, itemGeneration: true })),
    }),
    "fixture",
    "hash",
    vi.fn(),
    async (state, questions) => {
      expect(state).toMatchObject({
        world: {
          premise,
          records: expect.arrayContaining([
            expect.objectContaining({ text: observation }),
          ]),
        },
      });
      expect(questions).toHaveProperty("missing0");
      expect(questions).toHaveProperty("stock1");
      expect(questions).toHaveProperty("technology2");
      return {
        technology0: 0.8,
        support0: 0.2,
        stock1: 0.54,
        support1: 0,
        stock2: 1,
        support2: 0.97,
        stock3: 0.1,
        support3: 0,
      };
    },
  );
  const roll = { successThrough: 6 };
  const apply = { apply: true, ops: [] };
  const raw = {
    settings: [
      roll,
      { ...apply, originQuote: "箱には衛星があった" },
      { ...roll, originQuote: "古代船が一隻沈んでいる" },
      apply,
    ],
  };
  const refused = { reject: expect.any(String) };
  expect(assembleDiceResult(raw, role, assembly, prepared)).toEqual({
    settings: [refused, refused, roll, apply],
  });
});

test.each(["探索", "登場", "観察", "判断欠測"] as const)(
  "由来の判定を案に適用する（%s）",
  async (kind) => {
    const role = kind === "探索" ? "world-explore-dice" : "world-creation-dice";
    const { assembly, messages: prepared } = await prepareDiceAdjudication(
      role,
      messages(groundingPrompt + (kind === "探索" ? explorePrompt : ""), {
        premise: "星を読む島々",
        text: "空に浮かぶ港",
        ...(kind === "観察" && { observerId: randomUUID() }),
        ...(kind === "登場" && { currencyLabels: [] }),
      }),
      "fixture",
      "hash",
      vi.fn(),
      async () =>
        kind === "判断欠測"
          ? undefined
          : { technology0: 1, support0: 0, part: 1 },
    );
    const roll = { successThrough: 8, ops: [] };
    const result = assembleDiceResult(roll, role, assembly);
    if (kind === "登場" || kind === "探索") {
      expect(result).toEqual({ reject: expect.any(String) });
      const refusal = { reject: "港の浮力を説明できない" };
      expect(assembleDiceResult(refusal, role, assembly)).toEqual(refusal);
    } else {
      expect(result).toEqual(roll);
      expect(prepared[0]?.content).toContain(groundingPrompt);
      if (kind === "観察")
        expect(prepared[1]?.content).toContain("checkOrigin");
    }
  },
);

test("限定した地名の原文を場所の説明に残し、内側の区画でも接続元から引用できる", async () => {
  const role = "world-explore-dice",
    meaning = "星とは海辺の花を指す";
  let description = "";
  for (const part of [false, true]) {
    const placeId = randomUUID();
    const { messages: input, assembly } = await prepareDiceAdjudication(
      role,
      messages(groundingPrompt + explorePrompt, {
        placeId,
        text: part ? "港の内側へ" : meaning + "。星の港へ進む。",
        changes: { edges: [{ text: "route", source: "port" }] },
        nodes: [
          { node: { id: "port" }, states: [{ node: { text: description } }] },
          { node: { id: "seen", kind: "event", text: "四角いくぼみを見た" } },
        ],
      }),
      "fixture",
      "hash",
      vi.fn(),
      async () => ({ meaning: 0.6, part: Number(part) }),
    );
    const ops = [{ op: "describe", target: placeId, text: "風が吹く。" }];
    expect(input[0]?.content).toContain("観察本文と照合");
    expect(() => assembleDiceResult({ ops }, role, assembly, input)).toThrow(
      "nameMeaning",
    );
    expect(() =>
      assembleDiceResult(
        { ops, nameMeaning: "船がある" },
        role,
        assembly,
        input,
      ),
    ).toThrow("nameMeaning");
    const result = assembleDiceResult(
      {
        ops,
        nameMeaning: part ? `地名の意味は「${meaning}」。` : meaning + "。",
      },
      role,
      assembly,
      input,
    );
    expect(result).toMatchObject({
      ops: [
        {
          text: `地名の意味は「${meaning}」。風が吹く。`,
          ...(part && { mark: "part-of" }),
        },
      ],
    });
    description = (result.ops as typeof ops)[0]!.text;
  }
});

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

test("現物の取得だけを発見物に結び、別の製作や複数候補で勝手に材料を決めない", async () => {
  const role = "world-creation-dice",
    item = { id: randomUUID(), label: "布：青染め", count: 4 };
  const inputs = [[item], [item], [item, { ...item, id: randomUUID() }]].map(
    (candidates) => ({
      text: "布を得る",
      itemGeneration: true,
      groundSources: [{ label: "布", count: 2, candidates }],
      changes: { nodes: [{ kind: "existence", text: "布" }] },
    }),
  );
  const plan = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, { proposals: inputs }),
    "fixture",
    "hash",
    vi.fn(),
    async () => ({
      pickup0: 0.95,
      stock0: 0.9,
      support0: 0.1,
      pickup1: 0.1,
      pickup2: 1,
    }),
  );
  const take = { apply: true, ops: [], requiredMaterials: [] },
    craft = { successThrough: 11, independentSupply: ["布"] };
  expect(
    assembleDiceResult(
      { settings: [take, craft, take] },
      role,
      plan.assembly,
      plan.messages,
    ),
  ).toEqual({
    settings: [
      { ...take, requiredMaterials: [{ id: item.id, count: 2 }] },
      craft,
      { reject: expect.any(String) },
    ],
  });
});

test("対価・媒体・出所・引用の不足は初回に全案分を返し、未解消の案だけを止める", async () => {
  const role = "world-creation-dice",
    cash = randomUUID(),
    paper = randomUUID();
  const plan = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, {
      actor: "本人",
      nodes: [
        {
          node: { id: "本人" },
          belongings: { items: [{ id: cash, label: "銀貨", count: 3 }] },
        },
      ],
      proposals: [
        { text: "商品を購入", itemGeneration: true },
        { text: "新たな技術で図面を一枚描く", itemGeneration: true },
        {
          text: "書架の本を取る",
          itemGeneration: true,
          changes: { nodes: [{ kind: "existence", text: "本" }] },
          groundSources: [
            {
              label: "本",
              count: 2,
              candidates: [{ id: paper, count: 2, label: "本" }],
            },
          ],
        },
      ],
    }),
    "fixture",
    "hash",
    vi.fn(),
    async () => ({
      payment0: 0.93,
      medium1: 0.92,
      technology1: 0.86,
      support1: 0.64,
      stock2: 0.96,
      pickup2: 0.51,
      support2: 0.55,
    }),
  );
  const roll = { successThrough: 12, requiredMaterials: [] };
  const check = (settings: unknown[], repair = false) =>
    assembleDiceResult(
      { settings },
      role,
      plan.assembly,
      plan.messages,
      repair,
    );
  expect(() => check([roll, roll, roll], true)).toThrow(
    /payment.*medium.*originQuote.*groundSources/s,
  );
  const buy = {
    ...roll,
    requiredMaterials: [{ id: cash, count: 2, purpose: "payment" }],
  };
  const book = { ...roll, requiredMaterials: [{ id: paper, count: 2 }] };
  expect(check([buy, roll, book])).toEqual({
    settings: [buy, { reject: expect.any(String) }, book],
  });
  expect(check([roll, roll, roll])).toEqual({
    settings: Array(3).fill({ reject: expect.any(String) }),
  });
});

test("確定した必要数を指定した現物の取り分けに、別の在庫証明を求めない", async () => {
  const role = "world-creation-dice",
    id = randomUUID();
  const plan = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, {
      text: "取り分ける",
      itemGeneration: true,
      fromPlace: true,
      declaredMaterials: [{ id, count: 3, available: 4 }],
    }),
    "fixture",
    "hash",
    vi.fn(),
    async (state) => {
      expect(state).toMatchObject({
        world: { available: [[{ id, count: 3, available: 4 }]] },
      });
      return { stock0: 0.72, support0: 0.11 };
    },
  );
  const apply = { apply: true, ops: [], requiredMaterials: [{ id, count: 3 }] };
  expect(assembleDiceResult(apply, role, plan.assembly, plan.messages)).toEqual(
    apply,
  );
  expect(
    assembleDiceResult(
      { ...apply, requiredMaterials: [] },
      role,
      plan.assembly,
      plan.messages,
    ),
  ).toEqual({ reject: expect.any(String) });
});

test("単案製作の本文・成果・材料を一度に照合し、範囲外の結果を成功や無判定で通さない", async () => {
  const role = "world-creation-dice";
  const material = { id: randomUUID(), label: "白紙", count: 1, available: 3 };
  const product = {
    id: randomUUID(),
    kind: "existence",
    text: "招待状",
    count: 2,
  };
  const input = {
    text: "白紙1枚に招待状を書く",
    itemGeneration: true,
    declaredMaterials: [material],
    changes: {
      nodes: [product],
      edges: [
        {
          kind: "has",
          target: product.id,
          source: "actor",
          text: "招待を全員が承諾した",
        },
      ],
    },
  };
  const decide = vi.fn(async () => ({ conflict0: 0.95 }));
  const plan = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, input),
    "fixture",
    "hash",
    vi.fn(),
    decide,
  );
  expect(decide).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      proposals: [
        expect.objectContaining({
          text: input.text,
          proposed: [{ id: product.id, text: product.text, count: 2 }],
          relations: input.changes.edges,
        }),
      ],
      evidence: expect.objectContaining({ conflict0: [material] }),
    }),
    expect.objectContaining({
      conflict0: expect.anything(),
      missing0: expect.anything(),
    }),
  );
  for (const result of [{ apply: true }, { successThrough: 15 }])
    expect(
      assembleDiceResult(result, role, plan.assembly, plan.messages),
    ).toEqual({ reject: expect.stringContaining("本文") });
});

test("物品の生成では材料の確認を省かず、前提の不足を出目や即時反映で補わない", async () => {
  const role = "world-creation-dice";
  const plan = await prepareDiceAdjudication(
    role,
    messages(groundingPrompt + workMaterialPrompt, {
      proposals: ["布に図柄を染める", "布を買う"].map((text) => ({
        text,
        itemGeneration: true,
      })),
    }),
    "fixture",
    "hash",
    vi.fn(),
    async (_, q) => {
      expect(q).not.toHaveProperty("material0");
      return { missing0: 0.92, missing1: 0.12 };
    },
  );
  expect(plan.messages[0]!.content).toContain(workMaterialPrompt);
  const buy = {
    successThrough: 12,
    requiredMaterials: [{ label: "銀貨", count: 1 }],
  };
  for (const invalid of [{ apply: true }, { successThrough: 3 }])
    expect(
      assembleDiceResult(
        { settings: [invalid, buy] },
        role,
        plan.assembly,
        plan.messages,
      ),
    ).toEqual({ settings: [{ reject: expect.any(String) }, buy] });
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
