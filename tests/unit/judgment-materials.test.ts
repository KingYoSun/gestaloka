import { expect, test, vi } from "vitest";
import { measureDiceMaterials } from "../../packages/server/src/llm/dice-prompt.js";
import { selection } from "../../packages/server/src/llm/selection.js";
import {
  shortId,
  selectJudgmentMaterials,
} from "../../packages/server/src/runtime/judgment-materials.js";
import { stripJudgmentPreview } from "../../packages/server/src/runtime/judgment-records.js";
import { namedIn } from "../../packages/server/src/world/judgment-semantic.js";

const bytes = (data: unknown) => Buffer.byteLength(JSON.stringify(data));
const material = (
  id: string,
  skills: { id: string; text: string; name?: string; basis?: string }[],
  extra: { states?: unknown[]; items?: unknown[] } = {},
) => ({
  node: { id, kind: "existence", text: `${id}のプロフィール` },
  states: extra.states ?? [],
  omittedStates: 0,
  belongings: { skills, items: extra.items ?? [], storages: [] },
});

const state = (id: string, text: string) => ({ node: { id, text } });
const select = (materials: unknown[], text: string, budget?: number) =>
  selectJudgmentMaterials({
    materials,
    requiredIds: new Set(["actor"]),
    requests: [{ text, subjects: ["actor"] }],
    wholeFiltered: true,
    ...(budget === undefined ? {} : { budget }),
  });
test("助詞だけの一致では品を選ばず、かなの手掛かりと明示した名前を残す", async () => {
  const post = {
    id: "postcard",
    label: "絵葉書",
    basis: "旅先でもらった記念品",
  };
  const tool = { id: "spool", label: "糸巻き", basis: "ひもを巻ける" };
  const actor = material("actor", [], { items: [post, tool] });
  const [night, named] = await selectJudgmentMaterials({
    materials: [actor],
    requiredIds: new Set(["actor"]),
    requests: ["霧の夜でもひもを結ぶ", "絵葉書を包む"].map((text) => ({
      craft: { learners: [] },
      text,
      subjects: ["actor"],
    })),
  });
  expect(night).toMatchObject([{ belongings: { items: [tool] } }]);
  expect(named).toMatchObject([{ belongings: { items: [post] } }]);
});

test("製作は枠に収まっても手持ちと現地の品を選び、明示・同名・由来の手掛かりを保つ", async () => {
  const other = { id: "postcard", label: "旅の絵葉書", basis: "旅行の記念" };
  const source = { id: "ore", label: "鉱石", basis: "青い鉱脈から採れた" };
  const tool = {
    id: "board",
    label: "型板",
    basis: "鉱石を砕く台として使える",
  };
  const paper = { id: "paper", label: "紙" };
  const actor = material("actor", [], { items: [source, other, paper] });
  const twin = { ...source, id: "another" };
  const place = material("place", [], {
    items: [tool, twin, { ...other, id: "souvenir" }],
  });
  const hydrate = vi.fn(async (rows: unknown[]) => rows);
  const [selected] = await selectJudgmentMaterials({
    hydrate,
    previewComplete: true,
    materials: [actor, place],
    requiredIds: new Set(["actor", "place"]),
    requests: [
      {
        craft: { learners: [] },
        text: "青い鉱脈の塊を砕いて紙に塗る",
        requiredIds: new Set(["ore"]),
        subjects: ["actor", "place"],
      },
    ],
  });
  expect(hydrate).toHaveBeenCalledTimes(1);
  expect(selected).toMatchObject([
    { belongings: { items: [source, paper] } },
    { belongings: { items: [tool, twin] } },
  ]);
});

test("選択式では題材・元技能・本人の不利と相手の抵抗を残し、他の所持品や経緯で枠を埋めない", async () => {
  const tool = { id: "knife", label: "小刀", basis: "研いだ刃" };
  const learned = { id: "carve", text: "彫刻", basis: "工房で練習した" };
  const unrelated = { id: "hat", label: "帽子", basis: "工房で彫刻を見た" };
  const cold = state("cold", "手がかじかんでいる");
  const opponent = material("other", [{ id: "defend", text: "受け流し" }], {
    items: [{ id: "shield", label: "盾" }],
  });
  const actor = material("actor", [learned], { states: [cold], items: [tool] });
  const requests = { text: "彫刻の手順を試す", subjects: ["actor", "other"] };
  const actual = await selection.run(
    { actor: "actor", picks: { subject: "knife" }, evidence: [] },
    () =>
      selectJudgmentMaterials({
        materials: [
          material("actor", [learned], {
            states: [cold],
            items: [tool, unrelated],
          }),
          opponent,
        ],
        requiredIds: new Set(["actor", "other", "knife", "carve"]),
        requests: [
          { ...requests, craft: { learners: ["actor"] } },
          { ...requests, opponents: ["other"] },
        ],
      }),
  );
  expect(actual).toEqual([
    [actor, material("other", [])],
    [actor, opponent],
  ]);
});

test("操作制限・所在と明示対象は必須で、収まらない案だけを差し戻す", async () => {
  const stuck = {
    ...state("stuck", "足元が固まる"),
    commandRestrictions: ["move"],
  };
  const place = { ...state("where", "作業場"), judgmentLocation: true };
  const tired = state("tired", "指がかじかむ");
  const item = { id: "2b36d703-21b4-4133-a870-36e68f866356", label: "木槌" };
  const actor = material("actor", [], {
    states: [tired, stuck, place],
    items: [item],
  });
  const required = { ...actor, states: [stuck, place], omittedStates: 1 };
  const target = material("target", [], { states: [stuck] });
  const actual = await selectJudgmentMaterials({
    materials: [actor, target],
    requiredIds: new Set(),
    budget: bytes([required]),
    requests: [
      { text: shortId(item.id), subjects: ["actor"] },
      {
        text: "相手を調べる",
        subjects: ["actor"],
        requiredIds: new Set(["target"]),
      },
    ],
  });
  expect(actual).toEqual([[required], undefined]);
  expect(stripJudgmentPreview(actual[0]!)).not.toEqual(actual[0]);
  expect(await select([actor], item.id, bytes([required]) - 1)).toEqual([
    undefined,
  ]);
});

test("自由文の不利な状態を申告しなくても技能や経緯より先に残す。収まらなければほかの候補を試す", async () => {
  const hand = state("hand", "指先が冷えて力が入らない。");
  const note = state("old", "倉庫の帳面の記録。".repeat(900));
  const skills = [
    {
      id: "skill",
      text: "染料を作れる。",
      basis: "作業台で覚えた。".repeat(50),
    },
  ];
  const actor = material("actor", skills, { states: [note, hand] });
  const wanted = {
    ...material("actor", [], { states: [hand] }),
    omittedStates: 1,
  };
  expect(
    await select([actor], "発光草をすり潰して染料を作る", bytes([wanted])),
  ).toEqual([[wanted]]);
});

test("本人と現在地の状態が資料枠を超えても、申請に関わる状態だけを主判定へ渡す", async () => {
  const practiced = {
    node: { id: "practice", text: "版画の色合わせを学んだ" },
  };
  const prepared = { node: { id: "prepared", text: "版画の試し刷りを終えた" } };
  const noise = Array.from({ length: 32 }, (_, i) => ({
    node: { id: `other-${i}`, text: "昨日の天気の記録。".repeat(30) },
  }));
  const materials = [
    material("actor", [], { states: [...noise, practiced] }),
    material("studio", [], { states: [...noise, prepared] }),
  ];
  expect(bytes(materials)).toBeGreaterThan(24 * 1024);

  const load = vi.fn(async (rows: unknown[]) => rows);
  const options = {
    materials,
    requiredIds: new Set(["actor", "studio"]),
    requests: [
      {
        text: "この作業を身につける",
        effect: { nodes: [{ text: "版画の色を合わせて刷る" }] },
        subjects: ["actor"],
      },
    ],
    hydrate: load,
    previewComplete: true,
  };
  const [packet] = await selectJudgmentMaterials(options);
  expect(load).toHaveBeenCalledTimes(1);
  expect(packet).toMatchObject([
    { states: expect.arrayContaining([practiced]) },
    { states: expect.arrayContaining([prepared]) },
  ]);
  expect(bytes(packet)).toBeLessThanOrEqual(24 * 1024);
  expect(await selectJudgmentMaterials(options)).toEqual([packet]);
});

test("同一対象の実演・同系列・ほかの経験を案ごとに選び、過去の出目や成功回数を優先順位に使わない", async () => {
  const actor = material("actor", []);
  const event = (id: string, match: string, roll: number) => ({
    node: { id, kind: "event", text: "糊で本を繕った。" },
    confirmedAction: { roll, success: true },
    experiencedBy: "actor",
    sharedReferences: [{ match }],
  });
  const same = event("A", "sameId", 3),
    series = event("B", "sameSeries", 9),
    other = event("C", "sameSeries", 7);
  const input = {
    materials: [actor],
    requiredIds: new Set(["actor"]),
    requests: [
      { text: "製本", subjects: ["actor"] },
      { text: "紙の修繕", subjects: ["actor"] },
    ],
    experiences: [[series, same], [other]],
    budget: bytes([actor, series]),
  };
  expect(await selectJudgmentMaterials(input)).toEqual([
    [actor, same],
    [actor, other],
  ]);
});
test("状態・観察は空き枠があっても現在地が同じだけの経験を外し、対象・実演・明示参照を残す", async () => {
  const actor = material("person", [], {
    states: [state("hurt", "左手を動かせない")],
  });
  const place = material("market", []);
  const target = material("book", [], { states: [state("old", "封がある")] });
  const past = (id: string, ref: string, text: string) => ({
    node: { id, kind: "event", text },
    experiencedBy: "person",
    sharedReferences: [{ id: ref, match: "sameId" }],
  });
  const early = past("seen", "book", "表紙を拭いた");
  const cited = past("cited", "market", "朝市の花を見た");
  const related = past("related", "market", "筆跡を確かめた");
  const other = past("far", "market", "昨日は広場で踊った");
  const request = {
    text: "開く",
    subjects: ["person", "market"],
    targets: ["person", "book"],
    requiredIds: new Set(["cited"]),
    effect: { targetId: "book", state: "筆跡" },
  };
  const rows = [actor, place, target, early, cited, related];
  for (const wholeFiltered of [false, true]) {
    const stock = {
      id: "remote",
      label: "山の倉庫",
      items: [{ id: "dish", label: "皿" }],
    };
    const [packet] = await selectJudgmentMaterials({
      requests: [request],
      materials: [
        { ...actor, belongings: { ...actor.belongings, storages: [stock] } },
        ...rows.slice(1),
        other,
      ],
      requiredIds: new Set(["person", "market", "book"]),
      wholeFiltered,
    });
    expect(packet).toEqual(rows);
  }
});
test("意味索引の近さが同じときはIDで採否を決める", async () => {
  const a = { id: "a", label: "A" },
    b = { id: "b", label: "B" },
    z = { id: "z", label: "Z" };
  const expected = [material("actor", [], { items: [a] })];
  for (const items of [
    [b, a, z],
    [a, z, b],
  ]) {
    expect(
      await selectJudgmentMaterials({
        materials: [material("actor", [], { items })],
        requiredIds: new Set(["actor"]),
        requests: [{ text: "実験" }],
        ranks: new Map([
          ["a", 0.9],
          ["b", 0.9],
          ["z", 0.5],
        ]),
        budget: bytes(expected),
      }),
    ).toEqual([expected]);
  }
});
test("変更案の一字の対象を手掛かりに現場の状態を選ぶ", async () => {
  const egg = state("egg", "敷物の上に卵がある。");
  const yard = material("yard", [], {
    states: [state("broom", "箒は戸棚に入っている。"), egg],
  });
  const expected = [{ ...yard, states: [egg], omittedStates: 1 }];
  expect(
    await selectJudgmentMaterials({
      materials: [yard],
      requiredIds: new Set(["yard"]),
      requests: [
        {
          text: "庭で鶏が残したものを拾う",
          effect: { nodes: [{ text: "卵" }] },
        },
      ],
      budget: bytes(expected),
    }),
  ).toEqual([expected]);
});

test("各案の必須資料を分け、必須資料が収まらない案から結果を作らない", async () => {
  const first = { id: "first", text: "小さな紙を折る。" };
  const second = { id: "second", text: "別の案にだけ必要。".repeat(50) };
  const materials = [material("actor", [first, second])];
  const wanted = [material("actor", [first])];
  expect(
    await selectJudgmentMaterials({
      materials,
      requiredIds: new Set(),
      requests: [
        { text: "折り紙", requiredIds: new Set([first.id]) },
        { text: "別案", requiredIds: new Set([second.id]) },
      ],
      budget: bytes(wanted) + 2,
    }),
  ).toEqual([wanted, undefined]);
});

test("資料枠を超すプレビューを復元せず、正本が収まる次の資料を残す", async () => {
  const required = {
    id: "required",
    name: "作業の手順",
    text: "手順書の内容。",
  };
  const unknown = { id: "unknown", text: "x".repeat(30 * 1024) };
  const large = { id: "large", text: "長い技能の抜粋。" };
  const short = { id: "short", text: "仕上げを助ける技能。" };
  const materials = [material("actor", [required, unknown, large, short])];
  const hydrate = vi.fn(async (packet: unknown[]) =>
    JSON.parse(
      JSON.stringify(packet).replace(large.text, "y".repeat(25 * 1024)),
    ),
  );
  const onFiltered = vi.fn();
  const measure = (nodes: unknown[]) =>
    measureDiceMaterials({
      role: "user",
      content: JSON.stringify({
        actor: "actor",
        nodes,
        text: "木の板を加工する",
      }),
    });
  const [selected] = await selectJudgmentMaterials({
    materials,
    requiredIds: new Set([required.id]),
    requests: [{ text: "木の板を加工する", subjects: ["actor"] }],
    hydrate,
    measure,
    onFiltered,
  });
  expect(JSON.stringify(hydrate.mock.calls)).not.toContain(unknown.id);
  expect(onFiltered).toHaveBeenCalledExactlyOnceWith(0);
  expect(hydrate).toHaveBeenCalledWith(
    [material("actor", [required, large])],
    0,
  );
  expect(selected).toEqual([material("actor", [required, short])]);
  expect(measure(selected!)).toBeLessThanOrEqual(24 * 1024);
});

test("元のJSONが24KiBを超えていても、圧縮後に収まる資料は一度だけ正本を確認する", async () => {
  const basis = "同じ習得の記録。".repeat(850);
  const materials = [
    material(
      "actor",
      [1, 2, 3].map((n) => ({ id: `skill-${n}`, text: "木を仕上げる", basis })),
    ),
  ];
  const measure = (materials: unknown[]) =>
    measureDiceMaterials({
      role: "user",
      content: JSON.stringify({
        actor: "actor",
        action: "木を仕上げる",
        materials,
      }),
    });
  expect(bytes(materials)).toBeGreaterThan(24 * 1024);
  expect(measure(materials)).toBeGreaterThan(12 * 1024);
  expect(measure(materials)).toBeLessThan(24 * 1024);

  const hydrate = vi.fn(async (packet: unknown[]) => {
    return packet;
  });
  expect(
    await selectJudgmentMaterials({
      materials,
      requiredIds: new Set(),
      requests: [{ text: "木を仕上げる" }],
      previewComplete: true,
      hydrate,
      measure,
    }),
  ).toEqual([materials]);
  expect(hydrate).toHaveBeenCalledExactlyOnceWith(materials, 0);
});

const heldItem = (id: string, judgmentEdgeId = `held-${id}`) => ({
  id,
  label: "木製の型板",
  basis: "深い溝を使う場合に限り布を傷めなかった。",
  judgmentEdgeId,
});

type HeldItem = Omit<ReturnType<typeof heldItem>, "basis"> & {
  basis: string | null;
};

const holdingMaterials = (stored: HeldItem[], local = stored) => {
  const place = material("workshop", [], { items: local });
  const actor = material("actor", []);
  return [
    {
      ...actor,
      belongings: {
        ...actor.belongings,
        storages: [{ id: "workshop", label: "共同工房", items: stored }],
      },
    },
    place,
  ];
};

test("同じ所持関係の説明は手持ちと保管先の両方に残す。異なる関係はまとめない", async () => {
  const item = heldItem("plate");
  const materials = holdingMaterials([item]);
  expect(await select(materials, "型板を使う")).toEqual([materials]);
  const unrelated = heldItem("unused", "other");
  const actor = holdingMaterials([unrelated], [item]);
  const [packet] = await selectJudgmentMaterials({
    materials: actor,
    requiredIds: new Set(["actor", "workshop", "plate"]),
    requests: [{ text: "形を確かめる" }],
    wholeFiltered: true,
  });
  expect(JSON.stringify(packet)).not.toContain(unrelated.id);
  expect(JSON.stringify(packet)).toContain(item.basis);
});

test("名前は全文のほか、先頭と末尾の2字が名前の長さ以内に順に並ぶ言い換えでも指したと見る", () => {
  expect(namedIn("鉄の穂先を付けた長槍", "鉄の穂先の長槍で突く")).toBe(true);
  expect(namedIn("道具を調整しながら稽古した", "道具を使って稽古した")).toBe(
    false,
  );
  expect(namedIn("革の手袋", "革の手袋を着ける")).toBe(true);
  expect(namedIn("灯", "灯をともす")).toBe(false);
  expect(namedIn("rope", "use the rope")).toBe(true);
  expect(namedIn("rope", "use the ropeway")).toBe(false);
});

test("前に付いた修飾を省き、名前の後ろ側だけで指した場合は区別して返す", () => {
  const text = "手持ちの木の盾を2枚重ねて構える";
  expect(namedIn("鉄の縁取りを付けた木の盾", text)).toBe("tail");
  expect(namedIn("木の盾", text)).toBe(true);
  expect(namedIn("鉄の穂先を付けた長槍", "長槍の鉄の穂先を外す")).toBe("tail");
  expect(namedIn("革の手袋", "革の厚い手袋")).toBe("tail");
  // 1字の基本名、ひらがなで終わる名前、ひらがなに続かない途中からの一致は手がかりにしない。
  expect(namedIn("鉄の縁取りを付けた木の盾", "盾を構える")).toBe(false);
  expect(namedIn("鉄の縁取りを付けた木の盾", "鉄の盾を構える")).toBe(false);
  expect(namedIn("道具を調整しながら稽古した", "稽古した")).toBe(false);
  expect(namedIn("市街図", "街図を広げる")).toBe(false);
  expect(namedIn("紙を折って形を作る", "紙札を作る")).toBe(false);
  expect(namedIn("長槍の石突き", "石突きで突く")).toBe(false);
});

test("名前の後ろ側だけで当たった手持ちの品は、持ち主ごとに資料の並び順で5件まで本体を残す", async () => {
  const held = (id: string, label: string) => ({
    id,
    label,
    basis: "川で釣って干した。".repeat(40),
  });
  const materials = [
    material("actor", [], {
      items: [
        held("shield", "鉄の縁取りを付けた木の盾"),
        held("plain", "木の盾"),
        ...Array.from({ length: 6 }, (_, i) =>
          held(`fish${i}`, `${i}日目に干した川魚の干物`),
        ),
      ],
    }),
  ];
  const wanted = material("actor", [], {
    items: (materials[0]!.belongings.items as { id: string; label: string }[])
      .slice(0, 6)
      .map((item) => ({ ...item, basis: null })),
  });
  expect(
    await select(
      materials,
      "手持ちの木の盾を2枚重ねて構え、干物をかじる",
      bytes([wanted]),
    ),
  ).toEqual([[wanted]]);
});

test("名前が同じ品は5件まで必須にし、記録の本文は名前として必須にしない", async () => {
  const items = Array.from({ length: 8 }, (_, i) => ({
    id: "nut" + i,
    label: "木の実",
  }));
  const actor = material("actor", [], { items });
  const seen = Array.from({ length: 8 }, (_, i) => ({
    node: {
      id: "seen" + i,
      kind: "event",
      text: `林を観察した。「枯れ葉」×${i}、「実を採った後の籠」`,
    },
    experiencedBy: "actor",
  }));
  const kept = (n: number) => [
    { ...actor, belongings: { ...actor.belongings, items: items.slice(0, n) } },
  ];
  const text = "「実を採った後の籠」を置いて木の実を採る";
  const pick = (budget: number) => select([actor, ...seen], text, budget);
  expect(await pick(bytes(kept(5)))).toEqual([kept(5)]);
  expect(await pick(bytes(kept(5)) - 1)).toEqual([undefined]);
  // 枠が空いていれば、6件目からの品と記録も候補に残る。
  expect(await pick(24 * 1024)).toEqual([[actor, ...seen]]);
});

test("取り分ける場所の説明は先に残し、枠を超える分だけ関係の薄いものから外す", async () => {
  const scenes = ["棚に紙がある", "窓が広い", "床が青い"].map((text, i) =>
    state("scene" + i, text),
  );
  const place = material("library", [], { states: scenes });
  const actor = material("actor", [], { states: [state("mood", "紙が好き")] });
  const ids = new Set(scenes.map(({ node }) => node.id));
  const pick = async (budget: number, preferred?: Set<string>) =>
    (
      await selectJudgmentMaterials({
        materials: [place, actor],
        requiredIds: new Set(["actor", "library"]),
        requests: [
          {
            text: "紙を取り出す",
            subjects: ["actor", "library"],
            requiredIds: ids,
            ...(preferred && { preferred }),
          },
        ],
        wholeFiltered: true,
        budget,
      })
    )[0];
  const kept = (n: number) => [
    { ...place, states: scenes.slice(0, n), omittedStates: 3 - n },
    { ...actor, states: [], omittedStates: 1 },
  ];
  expect(await pick(bytes(kept(3)), ids)).toEqual(kept(3));
  expect(await pick(bytes(kept(1)), ids)).toEqual(kept(1));
  expect(await pick(bytes(kept(1)))).toBeUndefined();
});

test("名指しした技能と結びつく本人の状態を優先し、保管先から取り出した物の元の説明と移動経緯を残す", async () => {
  const item = {
    id: "horn",
    label: "角笛",
    basis: "棚から取り出す",
    origin: { basis: "向きによって音色が変わる。" },
  };
  const skill = { id: "skill", text: "音合わせ。音の高さを測る。" };
  const active = state("active", "音合わせが今は使えない。");
  const actor = material("actor", [skill], { items: [item], states: [active] });
  expect(await select([actor], "音合わせで角笛を調べる")).toEqual([[actor]]);
  const needed = { ...actor, belongings: { ...actor.belongings, items: [] } };
  expect(await select([actor], "音合わせを試す", bytes([needed]) - 1)).toEqual([
    undefined,
  ]);
});
test("記録をIDで指すと、対象の現行状態は5件まで必須になる", async () => {
  const states = Array.from({ length: 7 }, (_, i) =>
    state("seal" + i, "封印" + i),
  );
  const tome = material("tome", [], { states });
  const expected = [{ ...tome, states: states.slice(0, 5), omittedStates: 2 }];
  const opts = {
    materials: [tome],
    requests: [
      { text: "写本を開く", subjects: [], pointed: new Set(["tome"]) },
    ],
    requiredIds: new Set<string>(),
  };
  expect(
    await selectJudgmentMaterials({ ...opts, budget: bytes(expected) }),
  ).toEqual([expected]);
  expect(
    await selectJudgmentMaterials({ ...opts, budget: bytes(expected) - 1 }),
  ).toEqual([undefined]);
});
