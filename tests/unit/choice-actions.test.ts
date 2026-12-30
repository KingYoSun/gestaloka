import {
  choices,
  chosenCommand,
} from "../../packages/server/src/runtime/choices.js";
import { randomUUID } from "node:crypto";
import {
  ExtensionLaw,
  type ItemUse,
  PlayerPlayCommand,
  PlayerReportInput,
  applicationSp,
  lawEffects,
  playQuote,
} from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import {
  choiceAction,
  itemEffectText,
  lastingEffect,
  supplyGuide,
  type ChoiceFacts,
  type PickChoice,
} from "../../packages/server/src/runtime/choice-actions.js";
const option = (label: string) => ({ id: randomUUID(), label });
const material = { ...option("のりの瓶"), count: 4 },
  place = option("工房"),
  next = option("広場");
const need = { ...option("渇き"), turns: 17 },
  skill = option("折り方");
const npc = {
  ...option("職人"),
  server: true,
  items: [{ ...option("飾り"), count: 5 }],
};
const group = {
  ...option("一団"),
  instant: true,
  count: 3,
  npcIndex: 0,
  sourceRequestId: randomUUID(),
};
const facts: ChoiceFacts = {
  template: "",
  actor: randomUUID(),
  requestId: randomUUID(),
  items: [material, { ...option("紐"), count: 2 }],
  people: [npc, group],
  places: [place, next],
  states: [option("疲れ"), option("泥汚れ")],
  skills: [skill],
  needs: [need],
  laws: [],
  nearby: [{ ...option("端材"), count: 2, placeId: place.id }],
  removable: [{ ...option("空き箱"), count: 2 }],
};
function selected(
  template: string,
  picks: Record<string, string> = {},
  extra: Partial<ChoiceFacts> = {},
  proposal?: Parameters<typeof choiceAction>[2],
) {
  const pick: PickChoice = (slot, _label, options, optional) => {
    if (picks[slot]) return options.find((o) => o.id === picks[slot]);
    return optional ? undefined : options[0];
  };
  const command = choiceAction(
    { ...facts, ...extra, template },
    pick,
    proposal,
  );
  expect(PlayerPlayCommand.parse(command)).toEqual(command);
  if (command?.command === "apply")
    expect(command.expectedSp).toBe(applicationSp(command.action));
  return command;
}

test("必須の選択がそろったときだけ既存の手番操作に変換する", () => {
  for (const template of "consume craft learn increase-count state treat replace end oppose appear observe companion-request explore travel demand rename clarify attach seize npc-action draw-configure remove-place-item promote-npc".split(
    " ",
  )) {
    expect(
      choiceAction({ ...facts, template }, () => undefined),
    ).toBeUndefined();
    selected(template);
  }
});
test("初回は量に応じて切り捨て・最小1、定義済みの作用には提案を足さない", () => {
  for (const [restore, n] of Object.entries({ 10: 1, 25: 4, 50: 8, 100: 17 })) {
    expect(selected("consume", { item: place.id, restore })).toMatchObject({
      action: {
        operations: [
          {
            id: place.id,
            onSelf: true,
            use: { satisfies: [need.id], restore: { [need.id]: n } },
          },
        ],
      },
    });
  }
  expect(
    selected("consume", { restore: "10" }, { needs: [{ ...need, turns: 2 }] }),
  ).toMatchObject({
    action: { operations: [{ use: { restore: { [need.id]: 1 } } }] },
  });
  const held = selected(
    "consume",
    {},
    {
      items: [
        {
          ...material,
          use: { satisfies: [need.id], restore: { [need.id]: 11 } },
        },
      ],
    },
  );
  expect(held).toMatchObject({
    action: { operations: [{ id: material.id, count: 1 }] },
  });
  expect(held).not.toHaveProperty("action.operations.0.use");
});

test("手持ちと現地の現物を1個ずつ使い、効果が未定のときだけごく少量の回復を選べる", () => {
  const local = { ...option("井戸水の瓶"), count: 2, reserved: 1 };
  const fixed = {
    ...option("果汁"),
    count: 1,
    use: { satisfies: [need.id], restore: { [need.id]: 5 } },
  };
  const reserved = { ...option("取り置きの水"), count: 1, reserved: 1 };
  const choose = (
    picks: Record<string, string>,
    extra: Partial<ChoiceFacts> = {},
  ) =>
    choices(
      { template: "consume", requestId: facts.requestId, picks, evidence: [] },
      {
        ...facts,
        template: "consume",
        items: [material],
        localItems: [local, fixed, reserved],
        needs: [{ ...need, turns: 20 }],
        ...extra,
      },
      [],
    );
  const listed = (extra?: Partial<ChoiceFacts>) =>
    choose({}, extra).preview.fields[0]!.options.map((o) => o.id);
  expect(listed()).toEqual([material.id, local.id, fixed.id, place.id]);
  const consume = (id: string) => ({
    type: "consume",
    id,
    count: 1,
    onSelf: true,
  });
  for (const item of [material.id, local.id]) {
    const picks = { item, need: need.id, restore: "1" };
    const { preview, command } = choose(picks);
    expect(
      preview.fields.find((f) => f.slot === "restore")!.options[0],
    ).toEqual({
      id: "1",
      label: "ごく少量（残り＋1）",
    });
    const use = { satisfies: [need.id], restore: { [need.id]: 1 } };
    expect(command).toHaveProperty("action.operations", [
      { ...consume(item), use },
    ]);
    expect(() => choose(picks, { needs: [need] })).toThrow(/restore/);
  }
  const known = choose({ item: fixed.id });
  // 効果が決まった品は欲求と量を選ばない。残る品がなければ、残る品だけを選べる（ADR-229）。
  expect(known.preview.fields.map((f) => f.slot)).toEqual(["item", "leaves"]);
  expect(known.command).toHaveProperty("action.operations", [
    consume(fixed.id),
  ]);
  expect(
    choose({ item: fixed.id, leaves: "container" }).command,
  ).toHaveProperty("action.operations", [
    {
      ...consume(fixed.id),
      use: {
        satisfies: [need.id],
        restore: { [need.id]: 1 },
        leaves: "「果汁」の空き容器",
      },
    },
  ]);
  expect(() => choose({ item: fixed.id, restore: "1" })).toThrow(/restore/);
  expect(() => choose({ item: reserved.id })).toThrow(/item/);
  const locked = { places: [{ ...place, canUse: false }], localItems: [] };
  // 登録者でなくても、場所に備わるものは選べる。置かれた品は選べない。
  expect(listed(locked)).toEqual([material.id, place.id]);
  expect(() => choose({ item: local.id }, locked)).toThrow(/item/);
});

test("品に記録された効果だけを候補に示し、未定の品と欲求を満たさない品を区別する", () => {
  const other = randomUUID();
  const text = (use?: ItemUse) => itemEffectText(use, [need]);
  expect(text()).toBe("効果は未定で、申請した後に判定する");
  expect(text({ satisfies: [need.id], restore: { [need.id]: 5 } })).toBe(
    "記録済みの効果: 「渇き」を＋5",
  );
  expect(
    text({ satisfies: [need.id], buff: { text: "温まる", turns: 3 } }),
  ).toBe("記録済みの効果: 「渇き」を最大まで戻す、使った後に続く効果がある");
  expect(text({ satisfies: [other], restore: { [other]: 5 } })).toBe(
    "記録済みの効果は、今の欲求を満たさない",
  );
});

test("置かれた品を選んだとき、現在地が候補にある場合だけ場所の説明を読み、供給の案内は出さない", async () => {
  const local = {
    ...option("置かれた水"),
    count: 2,
    detail: "残り2個から1個を使う",
    use: { satisfies: [need.id], restore: { [need.id]: 5 } },
  };
  const readDescription = vi.fn(async () => "本人が読める井戸の説明");
  const picks = { item: local.id };
  const guide = async (needs: ChoiceFacts["needs"]) => {
    const consume = {
      ...facts,
      template: "consume",
      localItems: [local],
      places: [{ ...place, detail: "短い候補の説明" }, next],
      needs,
    };
    const { preview } = choices(
      { template: "consume", requestId: facts.requestId, picks, evidence: [] },
      consume,
      [],
    );
    expect(
      await supplyGuide(consume, preview, picks.item, readDescription),
    ).toEqual([]);
    return preview.fields[0]!.options;
  };

  const withoutPlace = await guide([]);
  expect(readDescription).not.toHaveBeenCalled();
  expect(withoutPlace).toContainEqual({
    id: local.id,
    label: local.label,
    detail: "残り2個から1個を使う。記録済みの効果は、今の欲求を満たさない",
  });

  const withPlace = await guide([need]);
  expect(readDescription).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(place),
  );
  expect(withPlace).toContainEqual({
    ...place,
    detail: "本人が読める井戸の説明",
  });
});

test("NPCが書いた消費の値は候補と照合し、プレイヤーの選択と同じ申請だけを作る", () => {
  const local = { ...option("置かれた木の実"), count: 1 };
  const known = {
    ...option("地ビール"),
    count: 1,
    use: { satisfies: [need.id], leaves: "空き瓶" },
  };
  const usable = {
    ...facts,
    template: "consume",
    items: [material, known],
    localItems: [local],
    places: [
      { ...place, description: "井戸と野草がある。", canUse: true },
      next,
    ],
    needs: [{ ...need, turns: 20 }],
  };
  const command = (wanted: Record<string, string>) =>
    chosenCommand(usable, wanted);
  const picked = (picks: Record<string, string>) =>
    choices(
      {
        template: "consume",
        requestId: facts.requestId,
        picks,
        evidence: [],
      },
      usable,
      [],
    ).command;
  for (const item of [material.id, local.id])
    expect(command({ item, need: "渇き", restore: "25" })).toEqual(
      picked({ item, need: need.id, restore: "25" }),
    );
  expect(
    command({ item: place.id, source: "drink", need: "渇き", restore: "10" }),
  ).toEqual(
    picked({ item: place.id, source: "drink", need: need.id, restore: "10" }),
  );
  // 効果が決まった品には、量や残品の案を重ねない。
  expect(
    command({ item: known.id, need: "渇き", restore: "100", leaves: "皿" }),
  ).toEqual(picked({ item: known.id }));
  // 未指定・候補にない値・上限を超える量は、申請にせず候補を返す。
  for (const [wanted, shown] of [
    [{ item: randomUUID() }, material.id],
    [{ item: material.id }, "渇き"],
    [{ item: material.id, need: "空腹", restore: "25" }, "渇き"],
    [{ item: material.id, need: "渇き" }, "restore"],
    [{ item: material.id, need: "渇き", restore: "200" }, "restore"],
    [
      { item: material.id, need: "渇き", restore: "25", leaves: "皿" },
      "container",
    ],
    [{ item: place.id, need: "渇き", restore: "25" }, "drink"],
  ] as [Record<string, string>, string][])
    expect(() => command(wanted)).toThrow(shown);
  // 品が多くても、選び直しの案内に現在地を残す。
  const items = Array.from({ length: 30 }, (_, i) => ({
    ...option(`荷${i}`),
    count: 1,
  }));
  expect(() => chosenCommand({ ...usable, items }, { item: next.id })).toThrow(
    place.id,
  );
});

test("支払う品と個数、消える状態、対抗の対象と作用を選んだIDに結び付ける", () => {
  expect(
    selected("craft", {
      product: facts.items[1]!.id,
      method: "buy",
      quantity: "2",
    }),
  ).toMatchObject({
    action: {
      plans: [
        { materials: [{ id: material.id, purpose: "payment", count: 2 }] },
      ],
    },
  });
  expect(selected("increase-count", { quantity: "2" })).toMatchObject({
    action: { itemId: material.id, count: 6 },
  });
  expect(selected("end", { state2: facts.states[1]!.id })).toMatchObject({
    action: { endStateIds: facts.states.map((s) => s.id) },
  });
  expect(
    selected("oppose", { target: group.id, effect: "damage" }),
  ).toMatchObject({
    action: {
      effects: [
        {
          targetId: group.id,
          damage: true,
          states: [{ text: "傷を負っている。", minutes: 10 }],
        },
      ],
    },
  });
  // その場から退ける試みは、出現個体にだけ出す（ADR-241）。
  expect(
    selected("oppose", { target: group.id, effect: "remove" }),
  ).toMatchObject({
    action: {
      effects: [
        {
          targetId: group.id,
          separate: 1,
          stays: false,
          states: [{ minutes: 10 }],
        },
      ],
    },
  });
  expect(() =>
    selected("oppose", { target: npc.id, effect: "remove" }),
  ).toThrow();
  // 足止めや体勢崩しで付く状態は、次の働きかけまで残る長さにする（ADR-224）。
  expect(
    selected("oppose", { target: group.id, effect: "push" }),
  ).toMatchObject({
    action: { effects: [{ targetId: group.id, states: [{ minutes: 10 }] }] },
  });
  expect(selected("seize")).toMatchObject({
    action: {
      operation: { item: npc.items[0]!.id, from: npc.id, to: facts.actor },
    },
  });
  expect(selected("demand", { method: "buy" })).toMatchObject({
    terms: {
      kind: "trade",
      itemLabel: npc.items[0]!.label,
      paymentLabel: material.label,
    },
  });
});

test("出現個体に状態を残す働きかけは、受領や予約を伴わない対抗として申請する", () => {
  const input = {
    template: "state",
    requestId: facts.requestId,
    evidence: [],
    picks: { target: group.id, effect: "rest" },
  };
  const { command, preview } = choices(
    input,
    { ...facts, template: "state" },
    [],
  );
  expect(preview.fields.map((f) => f.slot)).not.toContain("plan");
  const states = [{ text: "呼吸が落ち着いている。" }];
  expect(command).toMatchObject({
    expectedSp: 1,
    action: {
      type: "oppose",
      targetId: group.id,
      effects: [{ targetId: group.id, states }],
    },
  });
  expect(selected("state", { target: npc.id, effect: "rest" })).toMatchObject({
    action: { type: "state", targetId: npc.id },
  });
});

test("手当て・置き換え・終了は選んだ相手の状態を対象にし、出現個体には対抗として申請する", () => {
  const wound = option("腕に切り傷がある。");
  const picks = { target: npc.id, state: wound.id };
  const extra = { targetStates: [wound] };
  for (const template of ["treat", "replace"])
    expect(selected(template, picks, extra)).toMatchObject({
      action: {
        targetId: npc.id,
        text: expect.stringContaining(`「${npc.label}」`),
        effects: [{ targetId: npc.id, endStateIds: [wound.id] }],
      },
    });
  expect(selected("end", picks, extra)).toMatchObject({
    action: {
      targetId: npc.id,
      text: `「${npc.label}」の「${wound.label}」を終える。`,
      endStateIds: [wound.id],
    },
  });
  const { fields } = choices(
    {
      template: "end",
      requestId: facts.requestId,
      evidence: [],
      picks: { target: npc.id },
    },
    { ...facts, ...extra, template: "end" },
    [],
  ).preview;
  expect(fields.map((f) => f.slot)).toEqual(["design", "target", "state"]);
  const ids = fields[1]!.options.map((o) => o.id);
  expect(ids).toEqual(
    expect.arrayContaining([facts.actor, npc.id, group.id, place.id]),
  );
  expect(fields[2]!.options).toEqual([wound]);
  // 出現個体は受領できないので、終える状態と残る状態を対抗の変更案に入れる。
  const property = "傷口を覆う布が巻かれている。";
  const instant = { target: group.id, state: wound.id };
  const day = { duration: "days", durationCount: "1" };
  for (const [template, more, states, proposal] of [
    ["end", {}, []],
    ["treat", { material: material.id, quantity: "2" }, []],
    [
      "treat",
      day,
      [{ text: property, minutes: 1440 }],
      { title: "", property },
    ],
    ["replace", {}, [{ text: expect.any(String) }]],
  ] as const) {
    const command = selected(
      template,
      { ...instant, ...more },
      extra,
      proposal,
    );
    expect(command).toMatchObject({
      expectedSp: 1,
      action: {
        type: "oppose",
        targetId: group.id,
        text: expect.stringContaining(`「${group.label}」`),
        effects: [{ targetId: group.id, states, endStateIds: [wound.id] }],
        ...("material" in more && {
          materials: [{ id: material.id, count: 2 }],
        }),
      },
    });
  }
});

test("手当ては同じ文の状態だけをまとめて終え、置き換えは選んだ1件だけを終える", () => {
  const wound = option("噛み跡が痛む。");
  const sameStates = [randomUUID(), wound.id];
  const extra = { targetStates: [wound], sameStates };
  for (const [template, ids, text] of [
    ["treat", sameStates, "指定した状態と、同じ文の状態1件を終え"],
    ["replace", [wound.id], "指定した状態を終え"],
  ] as const)
    expect(
      selected(template, { target: npc.id, state: wound.id }, extra),
    ).toMatchObject({
      action: {
        text: expect.stringContaining(text),
        effects: [
          {
            targetId: npc.id,
            endStateIds: ids,
            states: template === "treat" ? [] : [expect.anything()],
          },
        ],
      },
    });
  // 文の違う状態は、続けて選んだものだけを一緒に終える。
  const burn = option("腕に火傷を負っている。");
  const several = [...sameStates, burn.id];
  const treat = { target: npc.id, state: wound.id, state2: burn.id };
  expect(
    selected("treat", treat, {
      targetStates: [wound, burn, option("すねに青あざがある。")],
      sameStates: several,
    }),
  ).toMatchObject({
    expectedSp: 1,
    action: {
      text: expect.stringContaining(
        `「${wound.label}」「${burn.label}」と、同じ文の状態1件を終える。`,
      ),
      effects: [{ targetId: npc.id, endStateIds: several, states: [] }],
    },
  });
  // 手当ての後に残る状態は、書いたときだけ付ける。
  const property = "傷口を覆う布が巻かれている。";
  expect(
    selected("treat", { target: npc.id, state: wound.id }, extra, {
      title: "",
      property,
    }),
  ).toMatchObject({ action: { effects: [{ states: [{ text: property }] }] } });
});

test("複数の手当ては同席の出現個体を5体まで選び、同文の傷も個体ごとの関係IDで組む", () => {
  const people = Array.from({ length: 6 }, (_, i) => ({
    ...option(`旅人${i + 1}`),
    instant: true,
  }));
  const wounds = people.map(() => option("指に切り傷がある。"));
  const duplicate = option(wounds[0]!.label);
  const primary = {
    target: people[0]!.id,
    state: wounds[0]!.id,
    state2: duplicate.id,
  };
  const extra = Object.fromEntries(
    people.slice(1, 5).flatMap(({ id }, i) => {
      const slot = `target${i + 2}`;
      return [
        [slot, id],
        [slot + "State", wounds[i + 1]!.id],
      ];
    }),
  );
  const form = {
    ...facts,
    template: "treat",
    people: [...people, npc],
    treatmentPeople: people,
    targetStates: [wounds[0]!, duplicate],
    sameStates: [wounds[0]!.id, duplicate.id],
    additionalTreatments: new Map(
      wounds
        .slice(1, 5)
        .map((wound, i) => [
          `target${i + 2}`,
          { options: [wound], sameStates: [wound.id] },
        ]),
    ),
  };
  const choose = (picks: Record<string, string>) =>
    choices(
      { requestId: facts.requestId, template: "treat", picks, evidence: [] },
      form,
      [],
    );
  const { preview, command } = choose({ ...primary, ...extra });
  expect(preview.fields.some(({ slot }) => slot === "target6")).toBe(false);
  expect(command).toMatchObject({
    expectedSp: 1,
    action: {
      type: "oppose",
      targetId: people.slice(0, 5).map(({ id }) => id),
      effects: people.slice(0, 5).map(({ id }, i) => ({
        targetId: id,
        endStateIds: [wounds[i]!.id, ...(i ? [] : [duplicate.id])],
      })),
    },
  });
  expect(() =>
    choose({ ...primary, ...extra, target6: people[5]!.id }),
  ).toThrow(expect.objectContaining({ code: "CHOICE_CONFLICT" }));
  for (const patch of [
    { target2: people[0]!.id },
    { target2: npc.id },
    { target2State: wounds[0]!.id },
  ])
    expect(() => choose({ ...primary, ...extra, ...patch })).toThrow(
      expect.objectContaining({ code: "CHOICE_CHANGED" }),
    );
});

test("状態・手当て・置き換えでは続く時間を選べ、選ばなければ期限を付けない", () => {
  const day = { duration: "days", durationCount: "1" };
  for (const [template, picks, proposal] of [
    ["state", { effect: "rest", plan: "now" }],
    ["state", { effect: "rest", plan: "when" }],
    ["treat", {}, { title: "", property: "傷口を覆う布が巻かれている。" }],
    ["replace", {}],
  ] as const) {
    expect(
      selected(template, { ...picks, ...day }, {}, proposal),
    ).toMatchObject({
      action: {
        minutes: 1440,
        text: expect.stringContaining("成立から1日で自然に終わる。"),
      },
    });
    const command = selected(template, picks, {}, proposal);
    expect(command?.command === "apply" && command.action).not.toHaveProperty(
      "minutes",
    );
  }
  expect(
    selected("state", {
      effect: "rest",
      plan: "now",
      duration: "minutes",
      durationCount: "digits",
      durationCountDigit1: "4",
      durationCountDigit2: "5",
      durationCountDigit3: "done",
    }),
  ).toMatchObject({ action: { minutes: 45 } });
  // 段取りの成果には期限を付けられないので、選ぶ欄を出さない。
  const slots = (plan: string) =>
    choices(
      {
        template: "state",
        requestId: facts.requestId,
        evidence: [],
        picks: { target: facts.actor, effect: "rest", plan },
      },
      { ...facts, template: "state" },
      [],
    ).preview.fields.map((f) => f.slot);
  expect(slots("now")).toContain("duration");
  expect(slots("stages")).not.toContain("duration");
});

test("加工・技能・採取・取り分けでは得る個数を選べ、選ばなければ1個になる", () => {
  const made = (picks: Record<string, string>, extra?: Partial<ChoiceFacts>) =>
    selected("craft", { product: "part", plan: "now", ...picks }, extra);
  const plan = (count: number) => ({
    action: {
      plans: [
        {
          text: expect.stringContaining(`を${count}個作る`),
          operation: { type: "create", count },
        },
      ],
    },
  });
  expect(made({ method: "process" })).toMatchObject(plan(1));
  expect(made({ method: "process", count: "4" })).toMatchObject(plan(4));
  for (const picks of [{ method: "gather", plan: "now" }, { method: "supply" }])
    expect(
      selected("craft", { product: facts.items[1]!.id, count: "4", ...picks }),
    ).toMatchObject({
      action: {
        plans: [
          {
            text: expect.stringContaining("を4個取り分ける"),
            operation: { type: "create", count: 4 },
          },
        ],
      },
    });
  expect(
    made({
      method: "process",
      count: "digits",
      countDigit1: "1",
      countDigit2: "2",
      countDigit3: "done",
    }),
  ).toMatchObject(plan(12));
  const fields = (picks: Record<string, string>, laws: ChoiceFacts["laws"]) =>
    choices(
      {
        template: "craft",
        requestId: facts.requestId,
        evidence: [],
        picks: {
          product: facts.items[1]!.id,
          material: material.id,
          quantity: "1",
          plan: "now",
          ...picks,
        },
      },
      { ...facts, template: "craft", laws },
      [],
    ).preview.fields.find((f) => f.slot === "count");
  const process = { method: "process" };
  expect(fields(process, [])).toMatchObject({ optional: true });
  expect(fields({ ...process, plan: "stages" }, [])).toBeUndefined();
  expect(fields({ method: "buy" }, [])).toBeUndefined();
  const law = {
    ...option("束ね方"),
    law: {
      scope: "generate" as const,
      name: "束ね方",
      condition: "紐を使う",
      outcome: "紐の束",
      maxOutput: 2,
      adjustment: 1,
      requireMaterial: false,
      requireSkill: false,
    },
  };
  expect(
    fields({ ...process, law: law.id }, [law])?.options.map((o) => o.id),
  ).toEqual(["1", "2"]);
});

test("条件を式と組にし、多段の最後を申請の種類にそろえ、法則の版を保つ", () => {
  const rule = {
    ...option("手作業"),
    revision: randomUUID(),
    law: {
      scope: "learn" as const,
      name: "手作業",
      condition: "練習する",
      outcome: "扱い方",
      adjustment: 1,
      maxOutput: 2,
      minMinutes: 5,
    },
  };
  expect(
    selected("learn", { plan: "when", law: rule.id }, { laws: [rule] }),
  ).toMatchObject({
    lawId: rule.id,
    lawRevision: rule.revision,
    action: {
      waitMinutes: 5,
      whenCondition: { eq: ["$actor.directPlaceId", next.id] },
    },
  });
  for (const [template, kind] of Object.entries({
    state: "state",
    learn: "skill",
    craft: "item",
  })) {
    expect(selected(template, { plan: "stages" })).toMatchObject({
      action: {
        growth: true,
        stages: [
          {},
          {
            outcome: { kind },
            // 行動の要件名は成果の名前を含み、後の行為をどの予約の要件か照合できる。
            needs: [
              {
                label: expect.stringMatching(
                  kind === "skill"
                    ? /^「.+」を練習して手順を確かめる$/
                    : /^「.+」の仕上げを行う$/,
                ),
              },
            ],
          },
        ],
      },
    });
  }
});
test.each([
  { method: "process", limit: 5 },
  { method: "buy", limit: 1 },
])(
  "$method は最大$limit種類。同じ呼称・系列の別の束は残数まで使える",
  ({ method, limit }) => {
    const first = {
      ...option("銅片"),
      ...(method === "buy" && { seriesId: randomUUID() }),
      count: 12,
    };
    const same = { ...first, id: randomUUID(), count: 4, reserved: 2 };
    const other = { ...first, id: randomUUID(), seriesId: randomUUID() };
    const parts = [
      first,
      ...Array.from({ length: limit - 1 }, (_, i) => ({
        ...option("木片" + i),
        count: 1,
      })),
    ];
    const product = option("飾り箱");
    const source = {
      ...facts,
      template: "craft",
      items: [...parts, same, other, material],
      products: [product],
    };
    const picks: Record<string, string> = {
      method,
      product: product.id,
      plan: "now",
    };
    parts.forEach((item, i) => {
      const suffix = i ? i + 1 : "";
      picks["material" + suffix] = item.id;
      picks["quantity" + suffix] = String(item.count);
    });
    const choose = (more: Record<string, string> = {}) =>
      choices(
        {
          template: "craft",
          requestId: facts.requestId,
          picks: { ...picks, ...more },
          evidence: [],
        },
        source,
        [],
      );
    const slot = "material" + (limit + 1);
    const count = "quantity" + (limit + 1);
    const next = choose().preview.fields.find((f) => f.slot === slot)!;
    expect(next.options.map((o) => o.id)).toEqual([same.id]);
    for (const item of [other, material, first])
      expect(() => choose({ [slot]: item.id })).toThrow(`${limit}種類まで`);
    expect(() => choose({ [slot]: same.id, [count]: "3" })).toThrow(/使う個数/);
    const extra = { [slot]: same.id, [count]: "2" };
    expect(choose(extra).command).toMatchObject({
      action: {
        plans: [
          {
            materials: [...parts, { ...same, count: 2 }].map(
              ({ id, count }) => ({
                id,
                count,
                ...(method === "buy" && { purpose: "payment" }),
              }),
            ),
          },
        ],
      },
    });
    const blocked = "material" + (limit + 2);
    expect(() => choose({ ...extra, [blocked]: other.id })).toThrow(blocked);
  },
);

test("依頼の品を先に選び、技能・加工のどちらでも道具を消費せず手持ちの材料を使う", () => {
  const goal = {
    ...option("折り箱"),
    detail: "広場に折り箱を届ける",
    instruction: "工房で紙を受け取り、折り目を付ける",
    remaining: 1,
    placeId: next.id,
    destinationId: place.id,
    destinationName: place.label,
  };
  const paper = { ...option("紙"), count: 2 };
  const tool = { ...option("へら"), count: 1 };
  const source = {
    ...facts,
    template: "craft",
    goals: [goal],
    places: [{ ...place, canUse: false }],
    items: [paper, tool],
  };
  const choose = (picks: Record<string, string>) =>
    choices(
      { template: "craft", requestId: facts.requestId, picks, evidence: [] },
      source,
      [],
    );
  const product = goal.id;
  expect(choose({}).preview.fields.map((f) => f.slot)).toEqual(["product"]);
  expect(choose({ product }).preview.fields[1]?.slot).toBe("method");
  expect(() =>
    choose({ product, method: "gather", procedure: "order" }),
  ).toThrow(/method/);
  for (const method of ["process", "skill"]) {
    const picks = {
      product,
      method,
      skill: skill.id,
      material: paper.id,
      quantity: "1",
      tool: tool.id,
      plan: "now",
    };
    expect(() => choose({ ...picks, tool: paper.id })).toThrow(/tool/);
    const plain = choose(picks);
    const guided = choose({ ...picks, procedure: "order" });
    expect(guided.selected).toEqual(plain.selected);
    expect(guided.selected.map((e) => e.id).sort()).toEqual(
      [paper.id, tool.id, skill.id].sort(),
    );
    expect(guided.command).toHaveProperty("action.plans.0.materials", [
      { id: paper.id, count: 1, leaves: null },
    ]);
    const attempt = expect.stringContaining("推奨手順を試す");
    expect(plain.command).not.toHaveProperty("action.plans.0.text", attempt);
    expect(guided.command).toHaveProperty("action.plans.0.text", attempt);
    expect(guided.command).toHaveProperty(
      "action.plans.0.operation.label",
      goal.label,
    );
    expect(guided.command).not.toHaveProperty(
      "action.plans.0.operation.basis",
      expect.stringContaining(goal.instruction),
    );
  }
});

test("材料ごとの個数と残品を在庫から分け、取り分け限定と技能での製作を区別する", () => {
  const product = option("折り箱"),
    second = facts.items[1]!;
  const extra = {
    products: [product],
    skills: [{ ...skill, detail: "紙で折り箱を作る" }],
  };
  const made = selected(
    "craft",
    {
      method: "process",
      material: material.id,
      quantity: "2",
      leaves: "container",
      material2: second.id,
      quantity2: "1",
      product: product.id,
    },
    extra,
  );
  expect(made).toMatchObject({
    action: {
      plans: [
        {
          operation: { label: product.label, count: 1 },
          intent: "craft",
          materials: [
            { id: material.id, count: 2, leaves: "「のりの瓶」の空き容器" },
            { id: second.id, count: 1, leaves: null },
          ],
        },
      ],
    },
  });
  // 作る品は残る品に選べない。同じ品が二重にできるのを防ぐ。
  expect(
    selected(
      "craft",
      {
        method: "process",
        material: material.id,
        leaves: product.id,
        product: product.id,
      },
      extra,
    ),
  ).toMatchObject({
    action: { plans: [{ materials: [{ id: material.id, leaves: null }] }] },
  });
  // 端材からは、さらに端材を残せない。空き容器は選べる。
  for (const [label, leaves, rest] of [
    ["木の板", "part", "木の板の端材"],
    ["木の板の端材", "part", null],
    ["木の板の端材", "container", "「木の板の端材」の空き容器"],
  ] as const) {
    const wood = { ...option(label), count: 1 };
    const picks = { method: "process", material: wood.id, leaves };
    expect(
      selected("craft", { ...picks, product: "part" }, { items: [wood] }),
    ).toMatchObject({
      action: { plans: [{ materials: [{ id: wood.id, leaves: rest }] }] },
    });
  }
  // 採取と材料なしの技能は意図を付けず、取り分けるだけかどうかを判定に任せる。
  for (const picks of [
    { method: "gather", product: product.id, plan: "now" },
    { method: "skill", skill: skill.id, product: product.id, plan: "now" },
  ]) {
    const picked = selected("craft", picks, extra);
    expect(playQuote(picked!).expectedSp).toBe(1);
    expect(JSON.stringify(picked)).not.toContain('"intent"');
  }
  const gathered = selected(
    "craft",
    { method: "supply", product: product.id },
    extra,
  );
  expect(playQuote(gathered!).expectedSp).toBe(0);
  expect(gathered).toMatchObject({
    action: {
      plans: [
        {
          intent: "supply",
          materials: [{ id: place.id, purpose: "source", count: 1 }],
        },
      ],
    },
  });
  // 採取・取り分けでは、容器や餌など一緒に使い切る品を1種類まで添えられる。
  const filled = selected(
    "craft",
    {
      method: "supply",
      product: product.id,
      material: material.id,
      quantity: "1",
    },
    extra,
  );
  expect(filled).toMatchObject({
    action: {
      plans: [
        {
          text: expect.stringContaining(`「${material.label}」を1個使い切り、`),
          intent: "supply",
          materials: [
            { id: place.id, purpose: "source", count: 1 },
            { id: material.id, count: 1, leaves: null },
          ],
        },
      ],
    },
  });
  // 採取・取り分けでも名称と性質を提案できる。購入では提案できない。
  const named = selected(
    "craft",
    {
      method: "supply",
      product: "compose",
      material: material.id,
      quantity: "1",
    },
    extra,
    { title: "水入りの瓶", property: "瓶に汲んだ飲み水" },
  );
  expect(named).toMatchObject({
    action: {
      plans: [
        {
          text: expect.stringContaining("性質・用途は「瓶に汲んだ飲み水」。"),
          operation: { label: "水入りの瓶" },
          intent: "supply",
        },
      ],
    },
  });
  expect(() =>
    selected("craft", { method: "buy", product: "compose" }, extra, {
      title: "水入りの瓶",
      property: "瓶に汲んだ飲み水",
    }),
  ).toThrow();
  const usingSkill = selected(
    "craft",
    { method: "skill", skill: skill.id },
    extra,
  );
  expect(usingSkill).toMatchObject({
    action: {
      plans: [
        {
          operation: { label: product.label },
          text: expect.stringContaining(skill.label),
        },
      ],
    },
  });
  expect(selected("increase-count", { means: second.id })).toMatchObject({
    action: { materials: [{ id: second.id, count: 1, leaves: null }] },
  });
});

test("増量では同じ品の別の束を材料に出さず、束をまとめる操作を案内する", () => {
  const twin = { ...option(material.label), count: 3 };
  const means = (items: ChoiceFacts["items"]) =>
    choices(
      {
        template: "increase-count",
        requestId: facts.requestId,
        picks: { item: material.id },
        evidence: [],
      },
      { ...facts, template: "increase-count", items },
      [],
    ).preview.fields.find((f) => f.slot === "means")!;
  const ids = facts.items.slice(1).map((i) => i.id);
  const plain = means(facts.items);
  const twins = means([...facts.items, twin]);
  for (const field of [plain, twins])
    expect(field.options.map((o) => o.id)).toEqual([
      skill.id,
      ...ids,
      place.id,
    ]);
  expect(plain.label).not.toContain("into");
  expect(twins.label).toContain("move の into");
});

test("場所の説明から特定する品の引用と配置済みのIDを保ち、新規保管枠の数を選べる", () => {
  const state = option("入口に「手桶」がある。奥に「麻布」がある。");
  const bucket = { ...option("手桶"), placeId: place.id };
  const extra = {
    nearby: [bucket],
    places: [
      { ...place, detail: state.label, states: [state], registerable: true },
    ],
    storageSlots: 65,
  };
  expect(
    selected(
      "craft",
      { product: "place-item", description: state.id, object: bucket.id },
      extra,
    ),
  ).toMatchObject({
    expectedSp: 0,
    action: {
      placeItem: {
        relationId: state.id,
        quote: "手桶",
        label: "手桶",
        itemId: bucket.id,
      },
    },
  });
  // 同じ文の別の物まで消す改訂は選ばせない。
  const { preview } = choices(
    {
      template: "craft",
      requestId: facts.requestId,
      picks: {
        product: "place-item",
        description: state.id,
        object: "record2",
      },
      evidence: [],
    },
    { ...facts, ...extra, template: "craft" },
    [],
  );
  expect(preview.fields.map(({ slot }) => slot)).toEqual([
    "product",
    "description",
    "object",
  ]);
  expect(
    selected(
      "craft",
      { product: "grant", slots: "digits", slotsDigit1: "3", slotsDigit2: "4" },
      extra,
    ),
  ).toMatchObject({
    action: {
      plans: [
        {
          operation: {
            type: "grant",
            storage: place.id,
            person: facts.actor,
            limitSlots: 34,
          },
        },
      ],
    },
  });
  expect(
    selected("craft", { method: "supply", product: "record3" }, extra),
  ).toMatchObject({ action: { plans: [{ operation: { label: "麻布" } }] } });
});

test("個数の記録がなければ0から加算し、習得で消費する元技能は指定したものだけ", () => {
  const item = { ...material, count: 1, before: 0 };
  expect(
    selected(
      "increase-count",
      { means: place.id, quantity: "2" },
      { items: [item] },
    ),
  ).toMatchObject({
    action: { count: 2, materials: [{ id: place.id, purpose: "source" }] },
  });
  expect(selected("learn", { consumeSkill: skill.id })).toMatchObject({
    action: { plans: [{ operation: { consumeSkillIds: [skill.id] } }] },
  });
});
test("習得の題材と失う元技能は別に選べるが、既に持つ定義の再取得はできない", () => {
  const subject = option("Ａ式の折り方");
  const text = `${subject.label}の応用。手順を確かめてから一人で実践できる。`;
  const learn = (held: ChoiceFacts["skills"][number], consumeSkill?: string) =>
    choices(
      {
        template: "learn",
        requestId: facts.requestId,
        picks: {
          subject: subject.id,
          plan: "now",
          ...(consumeSkill && { consumeSkill }),
        },
        evidence: [],
      },
      { ...facts, template: "learn", skills: [subject, held, skill] },
      [],
    );
  const other = { ...option(text), detail: "板を削って薄くする。" };
  const result = learn(other, other.id);
  expect(result.command).toMatchObject({
    action: { plans: [{ operation: { text, consumeSkillIds: [other.id] } }] },
  });
  expect(result.mandatory).toEqual([subject.id]);
  const duplicate = {
    ...option("別名"),
    detail: ` ${text.normalize("NFKC")} `,
  };
  for (const id of [undefined, duplicate.id, skill.id])
    expect(() => learn(duplicate, id)).toThrow(
      expect.objectContaining({
        code: "CHOICE_CONFLICT",
        message: expect.stringContaining("同じ定義"),
      }),
    );
  expect(() => learn(option(text))).toThrow("同じ定義");
});
test.each([0, 1, 2])("習得で失う元技能を%d件選ぶ", (count) => {
  const subject = option("木彫り");
  const first = option("木目を読む");
  const second = option("彫刻刀を研ぐ");
  const picks = {
    subject: subject.id,
    plan: "now",
    ...(count >= 1 && { consumeSkill: first.id }),
    ...(count === 2 && { consumeSkill2: second.id }),
  };
  const evidence = count === 2 ? [second.id] : [];
  const result = choices(
    { template: "learn", requestId: facts.requestId, picks, evidence },
    { ...facts, template: "learn", skills: [subject, first, second] },
    [],
  );
  expect(result.command).toMatchObject({
    action: {
      plans: [
        {
          operation: { consumeSkillIds: [first.id, second.id].slice(0, count) },
        },
      ],
    },
  });
  expect(result.mandatory).toEqual([subject.id]);
  expect(result.selected.map(({ id }) => id).sort()).toEqual(
    [subject.id, ...evidence].sort(),
  );
});
test("題材だけで得た技能を重ねて題材にしても、説明を包まずに段数で書く", () => {
  const practiced = "。手順を確かめてから一人で実践できる。";
  const learn = (text: string, held: string[] = []) => {
    const subject = option(text);
    const { preview, command } = choices(
      {
        template: "learn",
        requestId: facts.requestId,
        picks: { subject: subject.id, plan: "now" },
        evidence: [],
      },
      {
        ...facts,
        template: "learn",
        skills: [subject, ...held.map((v) => option(v))],
      },
      [],
    );
    return {
      label: preview.fields
        .find((f) => f.slot === "subject")!
        .options.find((o) => o.id === subject.id)!.label,
      ...(
        command as unknown as {
          action: { plans: [{ text: string; operation: { text: string } }] };
        }
      ).action.plans[0],
    };
  };
  let text = "木彫り";
  for (const name of [
    "木彫りの応用",
    "木彫りの応用（2段目）",
    "木彫りの応用（3段目）",
  ])
    expect((text = learn(text).operation.text)).toBe(name + practiced);
  // 段数で書く前に保存した入れ子も、題材に選んだときは重なりを数える。
  const nested = `木彫り${`の応用${practiced}`.repeat(11)}`;
  const next = learn(nested);
  expect(next).toMatchObject({
    label: "木彫りの応用（11段目）",
    operation: { text: `木彫りの応用（12段目）${practiced}` },
  });
  expect(next.text).toContain("「木彫りの応用（11段目）」を題材に");
  expect(
    learn(`小刀の扱い方${practiced}の応用${practiced}`).operation.text,
  ).toBe(`小刀の扱い方の応用（2段目）${practiced}`);
  expect(() =>
    learn(`木彫りの応用${practiced}`, [
      `木彫り${`の応用${practiced}`.repeat(2)}`,
    ]),
  ).toThrow("同じ定義");
});
test("隠密は選んだ本人の移動と奪取だけに付け、乗り物は手の届く物と、個体ではない人物を対象にする", () => {
  for (const template of ["travel", "seize"]) {
    expect(selected(template)).not.toHaveProperty("action.stealth");
    expect(selected(template, { stealth: "yes" })).toMatchObject({
      action: { stealth: true },
    });
  }
  const cart = option("荷車");
  for (const target of [
    material.id,
    facts.nearby[0]!.id,
    cart.id,
    facts.actor,
    npc.id,
  ]) {
    expect(
      selected("state", { target, effect: "vehicle" }, { things: [cart] }),
    ).toMatchObject({
      action: { type: "state", feature: "vehicle", targetId: target },
    });
  }
  for (const target of [group.id, place.id])
    expect(
      choiceAction({ ...facts, template: "state" }, (slot, _label, options) =>
        options.find((o) => o.id === { target, effect: "vehicle" }[slot]),
      ),
    ).toBeUndefined();
});

test("報酬は依頼者が明示的に選び、全段の必要数を取り置ける範囲に収める", () => {
  const reward = { ...option("代価"), count: 8, reserved: 2 };
  const extra = { items: [material, reward] };
  const picks = {
    product: "bundle",
    method: "process",
    quantity: "2",
    plan: "stages",
  };
  expect(selected("craft", picks, extra)).not.toHaveProperty("action.reward");
  expect(
    selected("craft", { ...picks, reward: reward.id, rewardCount: "2" }, extra),
  ).toMatchObject({
    action: {
      reward: { itemId: reward.id, count: 2 },
      stages: [
        { needs: [{ label: material.label, count: 2 }] },
        { needs: [{ by: "action", count: 1 }] },
      ],
    },
  });
  const offered: string[] = [];
  const take: PickChoice = (slot, _label, rows, optional) => {
    if (slot === "rewardCount") {
      offered.push(...rows.map((r) => r.id));
      return;
    }
    const key: Record<string, string> = { ...picks, reward: reward.id };
    return key[slot]
      ? rows.find((r) => r.id === key[slot])
      : optional
        ? undefined
        : rows[0];
  };
  expect(
    choiceAction({ ...facts, ...extra, template: "craft" }, take),
  ).toBeUndefined();
  expect(offered).toEqual(["1", "2"]);
  expect(
    selected(
      "state",
      {
        target: npc.id,
        effect: "rest",
        plan: "stages",
        reward: reward.id,
        rewardCount: "1",
      },
      extra,
    ),
  ).not.toHaveProperty("action.reward");
  expect(
    selected(
      "state",
      {
        target: place.id,
        effect: "repair",
        plan: "stages",
        reward: reward.id,
        rewardCount: "3",
      },
      extra,
    ),
  ).toMatchObject({ action: { reward: { itemId: reward.id, count: 3 } } });
});

test("法則の前提を選ぶまで申請せず、材料を追加の根拠にも選んだときは一度だけ使う", () => {
  const law = {
    ...option("織り直し"),
    revision: randomUUID(),
    law: {
      scope: "generate" as const,
      name: "織り直し",
      condition: "手編みの技能と紐を使う",
      outcome: "紐の輪",
      requireMaterial: true,
      requireSkill: true,
      maxOutput: 1,
      adjustment: 1,
    },
  };
  const source = { ...facts, template: "craft", laws: [law] };
  const data = {
    template: "craft",
    requestId: facts.requestId,
    evidence: [material.id],
    picks: {
      method: "process",
      material: material.id,
      quantity: "1",
      law: law.id,
      product: "law",
      plan: "now",
    },
  };
  const first = choices(data, source, []);
  expect(first.command).toBeUndefined();
  expect(first.preview.fields.map((x) => x.slot)).toEqual(
    expect.arrayContaining(["lawSkill", "lawMaterial"]),
  );
  const picks = { ...data.picks, lawSkill: skill.id, lawMaterial: material.id };
  const { command, selected } = choices({ ...data, picks }, source, []);
  expect(command).toMatchObject({
    command: "apply",
    lawId: law.id,
    lawRevision: law.revision,
  });
  expect(selected.map((x) => x.id)).toEqual([material.id, skill.id]);
  const backwards = choices(
    { ...data, picks, evidence: [skill.id, material.id] },
    source,
    [],
  );
  expect(backwards.selected).toEqual(selected);
  expect(backwards.command).toEqual(command);
  expect(() =>
    choices({ ...data, picks: { ...picks, quantity: "8" } }, source, []),
  ).toThrow(/使う個数.*8/);
  expect(() =>
    choices({ ...data, picks: { ...picks, action: "別の成果" } }, source, []),
  ).toThrow(/action/);
  expect(() =>
    choices(
      { ...data, picks: {}, template: "direct", direct: command! },
      source,
      [],
    ),
  ).toThrow(/テンプレート/);
});

test("利用権のない場所は採取・取り分け・増量の供給元に表示せず、指定しても拒否する", () => {
  const choose = (template: string, picks: Record<string, string>) =>
    choices(
      { template, requestId: facts.requestId, picks, evidence: [] },
      { ...facts, template, places: [{ ...place, canUse: false }] },
      [],
    ).preview.fields;
  const product = facts.nearby[0]!.id;
  const methods = choose("craft", { product }).find(
    (f) => f.slot === "method",
  )!.options;
  expect(methods.map((m) => m.id)).toContain("process");
  for (const method of ["gather", "supply"]) {
    expect(methods.map((m) => m.id)).not.toContain(method);
    expect(() => choose("craft", { product, method })).toThrow(/method/);
  }
  const item = material.id;
  const means = choose("increase-count", { item }).find(
    (f) => f.slot === "means",
  )!.options;
  expect(means.map((m) => m.id)).not.toContain(place.id);
  expect(() => choose("increase-count", { item, means: place.id })).toThrow(
    /means/,
  );
});

test("多段の製作は手段・材料・代価の照合に選択した現物IDと個数を残し、今は消費しない", async () => {
  const { stageMaterials } =
    await import("../../packages/server/src/runtime/choice-actions.js");
  const second = { ...material, id: randomUUID() };
  const product = facts.nearby[0]!.id;
  const staged = (picks: Record<string, string>) => {
    const command = selected(
      "craft",
      { product, plan: "stages", ...picks },
      { items: [material, second] },
    );
    expect(command).toHaveProperty("action.growth", true);
    expect(command).not.toHaveProperty("action.plans.0.materials");
    return stageMaterials(command, picks, place);
  };
  const first = { material: material.id, quantity: "1" };
  for (const method of ["process", "skill"])
    expect(
      staged({
        method,
        skill: skill.id,
        ...first,
        material2: second.id,
        quantity2: "2",
      }),
    ).toEqual([
      { ...material, count: 1 },
      { ...second, count: 2 },
    ]);
  expect(staged({ method: "buy", ...first })).toEqual([
    { ...material, count: 1, purpose: "payment" },
  ]);
  expect(staged({ method: "gather" })).toEqual([
    { ...place, count: 1, purpose: "source" },
  ]);
  expect(staged({ method: "gather", ...first })).toEqual([
    { ...place, count: 1, purpose: "source" },
    { ...material, count: 1 },
  ]);
});

const gate = {
  name: "対の門",
  scope: "change" as const,
  condition: "門の中心に立つ",
  outcome: "選んだ門へ移る",
  adjustment: 0,
  maxOutput: 1,
  places: [place.id, next.id],
  slots: [{ name: "to", label: "行き先", from: [place.id, next.id] }],
  effects: [
    { type: "locate", subjectId: "$actor", text: "門", aboutIds: ["$to"] },
  ],
};

test("変化を持つ法則は、既存の操作と選んだ枠だけで書ける", () => {
  const law = ExtensionLaw.parse(gate);
  expect(
    lawEffects(law, { actor: npc.id, here: place.id, to: next.id }),
  ).toEqual([
    { type: "locate", subjectId: npc.id, text: "門", aboutIds: [next.id] },
  ]);
  const issue = (change: object) =>
    ExtensionLaw.safeParse({ ...gate, ...change }).error?.issues[0];
  expect(issue({ effects: undefined })).toBeDefined();
  expect(issue({ scope: "state" })).toBeDefined();
  expect(issue({ minMinutes: 10 })).toBeDefined();
  expect(issue({ effects: [...gate.effects, ...gate.effects] })).toMatchObject({
    path: ["maxOutput"],
  });
  expect(issue({ slots: [] })).toMatchObject({
    path: ["effects", 0, "aboutIds", 0],
  });
  expect(
    issue({ effects: [{ type: "die", targetId: "$actor" }] }),
  ).toMatchObject({ message: expect.stringContaining("locate") });
});

test("法則の枠に候補が無いとき、合わなかった条件を返す", () => {
  const id = randomUUID();
  const summary = (
    slots: object[],
    picks: Record<string, string> = {},
    extra: Partial<ChoiceFacts> = {},
  ) =>
    choices(
      {
        requestId: randomUUID(),
        template: "law",
        picks: { law: id, ...picks },
        evidence: [],
      },
      {
        ...facts,
        ...extra,
        template: "law",
        laws: [
          {
            id,
            label: gate.name,
            revision: randomUUID(),
            law: ExtensionLaw.parse({
              ...gate,
              slots,
              effects: [{ ...gate.effects[0], aboutIds: ["$gate"] }],
            }),
          },
        ],
      },
      [],
    ).preview.summary;
  const thing = { name: "gate", label: "仕掛け", from: ["nearby"] };
  expect(summary([{ ...thing, nameIncludes: "姿見" }])).toContain(
    "ほかの条件に合う1件は、呼称に「姿見」を含みません。",
  );
  expect(
    summary(
      [thing, { name: "to", label: "行き先", from: ["$gate"] }],
      { gate: facts.nearby[0]!.id },
      { pairs: { $gate: [] }, unpaired: { $gate: "場所が違う。" } },
    ),
  ).toBe("「行き先」に使える候補がありません。場所が違う。");
});

test("対になる物の枠は、前の枠を1つだけ指し、その物のある場所を変化に使える", () => {
  const thing = { name: "gate", label: "仕掛け", from: ["nearby"] };
  const pair = { name: "to", label: "行き先", from: ["$gate"] };
  const effects = [{ ...gate.effects[0], aboutIds: ["$to.place"] }];
  const law = ExtensionLaw.parse({ ...gate, slots: [thing, pair], effects });
  expect(
    lawEffects(law, { actor: npc.id, here: place.id, "to.place": next.id }),
  ).toMatchObject([{ aboutIds: [next.id] }]);
  for (const slots of [
    [pair, thing],
    [thing, { ...pair, from: ["$gate", "items"] }],
    [thing, { ...pair, from: ["$other"] }],
  ])
    expect(
      ExtensionLaw.safeParse({ ...gate, slots, effects }).error?.issues[0],
    ).toMatchObject({ path: ["slots", expect.any(Number), "from"] });
  // 場所で書けるのは、対になる物を選ぶ枠だけ。
  expect(
    ExtensionLaw.safeParse({
      ...gate,
      slots: [thing, pair],
      effects: [{ ...gate.effects[0], aboutIds: ["$gate.place"] }],
    }).success,
  ).toBe(false);
});

test("法則の枠は、使える場所で今いる場所を除いた候補から選ぶ", () => {
  const law = { ...option(gate.name), revision: randomUUID(), law: gate };
  const extra = { laws: [law], named: [place, next] };
  expect(selected("law", { law: law.id }, extra)).toMatchObject({
    lawId: law.id,
    action: {
      type: "law",
      text: expect.stringContaining(`行き先は「${next.label}」`),
      picks: { to: next.id },
    },
  });
  expect(() =>
    selected("law", { law: law.id }, { ...extra, places: [option("野原")] }),
  ).toThrow("使える、変化を起こす法則はありません");
});

test("SPと抽選なしの指定は、運営者が定義する変化の法則だけに書け、申請の見積もりは0になる", () => {
  const free = { ...gate, free: true };
  expect(ExtensionLaw.safeParse(free).success).toBe(true);
  for (const change of [
    { requireSkill: true },
    { requireMaterial: true },
    { scope: "state", effects: undefined, places: undefined, slots: undefined },
  ])
    expect(
      ExtensionLaw.safeParse({ ...free, ...change }).error?.issues,
    ).toBeDefined();
  const report = { requestId: randomUUID(), text: "門を提案する" };
  expect(PlayerReportInput.safeParse({ ...report, law: gate }).success).toBe(
    true,
  );
  expect(
    PlayerReportInput.safeParse({ ...report, law: free }).error?.issues[0],
  ).toMatchObject({ path: ["law", "free"] });
  const law = { ...option(gate.name), revision: randomUUID(), law: free };
  const command = selected(
    "law",
    { law: law.id },
    { laws: [law], named: [place, next] },
  );
  expect(command).toMatchObject({
    expectedSp: 0,
    action: { type: "law", free: true },
  });
  expect(playQuote(PlayerPlayCommand.parse(command))).toEqual({
    expectedSp: 0,
    chargeWhen: "never",
  });
});

test("使った本人に残す本文は、製作の経緯を外し、性質と技能の説明を残す", () => {
  const head = "本人は「茶」を使った者として、次の説明にある効果を受けている。";
  const made = "製作記録。「湯」を1個使い、「茶」を1個作る。";
  const origin = "\n技能「茶」の説明: 飲むと体が温まる。";
  for (const [basis, states, rest] of [
    [
      made + "性質・用途は「体が温まる。\n香りは「森」。」。" + origin,
      "\n湯気が立つ。",
      "体が温まる。\n香りは「森」。\n湯気が立つ。",
    ],
    [
      made + "性質・用途は「体が温まる」。「湯」から「空の椀」が1個残る。",
      "",
      "体が温まる",
    ],
    [made + origin, "", origin.trim()],
    ["飲むと体が温まる。", "", "飲むと体が温まる。"],
  ] as const)
    expect(lastingEffect("茶", basis + states, basis)).toBe(head + rest);
});
