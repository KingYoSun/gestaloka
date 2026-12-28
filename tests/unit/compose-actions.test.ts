import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { choices, digest } from "../../packages/server/src/runtime/choices.js";

const row = (label: string) => ({ id: randomUUID(), label });
const actor = randomUUID(),
  requestId = randomUUID();
const cloth = { ...row("木綿"), count: 3, reserved: 2, carrySlots: 1 };
const skill = row("裁縫"),
  state = row("手の疲れ"),
  need = { ...row("空腹"), turns: 20 };
const food = {
  ...row("パン"),
  count: 2,
  use: { satisfies: [need.id], restore: { [need.id]: 5 } },
};
const here = row("工房"),
  next = row("広場"),
  local = { ...row("板"), count: 2 };
const item = { ...row("針"), count: 2 };
const npc = { ...row("職人"), server: true, items: [item] };
const guest = {
  ...row("客"),
  instant: true,
  sourceRequestId: randomUUID(),
  npcIndex: 0,
};
const choose = (template: string, picks: Record<string, string>) =>
  choices(
    { template, requestId, picks, evidence: [] },
    {
      template,
      actor,
      requestId,
      items: [cloth, food],
      skills: [skill],
      states: [state],
      needs: [need],
      places: [{ ...here, canUse: false }, next],
      nearby: [],
      removable: [local],
      people: [npc, guest],
      laws: [],
    },
    [],
  );

const property = "端を三重に折る";
const design = { design: "compose", property };
const name = { prefix: digest(cloth.label), join: "of", title: "折り結び" };
const title = "木綿の折り結び";
const craft = {
  product: "compose",
  ...name,
  property,
  method: "process",
  material: cloth.id,
  quantity: "1",
  plan: "now",
};
const learn = { ...design, ...name, subject: skill.id, plan: "now" };
const target = npc.id;
const routes: [string, Record<string, string>, string][] = [
  ["state", { target: actor, plan: "now" }, "action.description"],
  ["treat", { state: state.id }, "action.effects.0.states.0.text"],
  ["replace", { state: state.id }, "action.effects.0.states.0.text"],
  ["end", { state: state.id }, "action.text"],
  ["oppose", { target, effect: "state" }, "action.effects.0.states.0.text"],
  ["companion-request", { target }, "text"],
  ["travel", { destination: next.id }, "action.text"],
  ["demand", { target, method: "action" }, "terms.action"],
  ["clarify", { target: skill.id }, "action.text"],
  ["seize", { target, item: item.id, quantity: "1" }, "action.operation.basis"],
  [
    "npc-action",
    { npc: guest.id, action: "block", target },
    "effect.effects.0.states.0.text",
  ],
  ["draw-configure", { target: cloth.id, prize: food.id }, "description"],
  ["remove-place-item", { item: local.id, quantity: "1" }, "action.text"],
  ["promote-npc", { target: guest.id }, "description"],
  [
    "increase-count",
    { item: cloth.id, means: skill.id, quantity: "1" },
    "action.text",
  ],
];
test.each(routes)(
  "%s は提案した内容を対象の操作に載せる",
  (template, picks, path) => {
    const result = choose(template, { ...design, ...picks });
    expect(result.command).toHaveProperty(
      path,
      expect.stringContaining(property),
    );
    expect(
      result.preview.fields.filter((f) => f.input).map((f) => f.slot),
    ).toEqual(
      ["state", "treat", "replace"].includes(template)
        ? ["property", "method"]
        : ["property"],
    );
  },
);

test("状態の変化では、試みる方法と残る状態を分け、選んだ品だけを使い切る", () => {
  const method = "布で押さえて休む";
  const spent = { material: food.id, quantity: "2" };
  for (const [template, picks, before] of [
    ["state", { target: actor, plan: "now" }, "状態を目指す"],
    ["treat", { state: state.id }, "成功したら指定した状態を終え"],
    ["replace", { state: state.id }, "成功したら指定した状態を終え"],
  ] as const) {
    const ask = (extra = {}) =>
      choose(template, { ...design, ...picks, method, ...extra }).command;
    expect(ask()).toMatchObject({
      action: {
        text: expect.stringMatching(
          `^「${method}」という方法を試す。.*${before}`,
        ),
        description: property,
      },
    });
    expect(ask()).not.toHaveProperty("action.materials");
    expect(
      choose(template, { ...design, ...picks }).preview.summary,
    ).not.toContain("試みる方法");
    // 方法は状態として残らない。
    expect(JSON.stringify(ask()).split(method)).toHaveLength(2);
    expect(ask(spent)).toMatchObject({
      action: {
        text: expect.stringContaining("「パン」を2個使い切る。"),
        materials: [{ id: food.id, count: 2 }],
      },
    });
  }
  // 状態を付ける品そのものは、使い切る品の候補に出さない。
  const { fields } = choose("state", {
    ...design,
    target: cloth.id,
    plan: "now",
  }).preview;
  expect(
    fields.find((f) => f.slot === "material")!.options.map((o) => o.id),
  ).toEqual([food.id]);
  // 置き換えで残る状態の候補には、選んだ状態に合わせた既定の文を出す。
  expect(
    choose("replace", {
      design: "compose",
      state: state.id,
    }).preview.fields.find((f) => f.slot === "property")!.options[0]!.label,
  ).toContain(state.label);
});

test("対抗を自分で書くときは、状態を残すか傷を与えるかを選ぶまで申請を組み立てない", () => {
  const ask = (picks = {}) =>
    choose("oppose", { ...design, target: guest.id, ...picks });
  const { command, preview } = ask();
  expect(command).toBeUndefined();
  expect(preview.summary).toContain("成功したときの結果");
  const text = expect.stringContaining(property);
  const state = expect.objectContaining({ text, minutes: 10 });
  for (const [effect, result] of [
    ["damage", { states: [state], damage: true }],
    ["state", { states: [state] }],
  ] as const)
    expect(ask({ effect }).command).toMatchObject({
      action: {
        type: "oppose",
        text,
        effects: [{ targetId: guest.id, ...result }],
      },
    });
});

test("記録の語をつないだ名称と性質を品・技能・人物・場所に使い、改名は名前だけを変える", () => {
  const basis = expect.stringContaining(property);
  expect(choose("craft", craft).command).toMatchObject({
    action: {
      plans: [
        {
          operation: {
            type: "create",
            holder: actor,
            label: title,
            count: 1,
            basis,
          },
          materials: [{ id: cloth.id, count: 1 }],
        },
      ],
    },
  });
  expect(
    choose("learn", { ...learn, consumeSkill: skill.id }).command,
  ).toHaveProperty(
    "action.plans.0.operation",
    expect.objectContaining({
      type: "learn",
      name: title,
      text: property,
      person: actor,
      consumeSkillIds: [skill.id],
    }),
  );
  expect(
    choose("appear", { ...design, ...name, subject: cloth.id }).command,
  ).toMatchObject({
    text: `「${cloth.label}」を手掛かりに、「${title}」の姿を探し、呼びかける。`,
    instantNpcs: [{ name: title, description: basis }],
  });
  // 登場する相手の品は、手持ちと同じ呼称の品と、提案に書いた品から個数つきで選べる。
  expect(
    choose("appear", {
      ...design,
      ...name,
      property: "「焼き菓子」を配って歩く",
      subject: cloth.id,
      held: cloth.id,
      heldCount: "digits",
      heldCountDigit1: "3",
      heldCountDigit2: "0",
      heldCountDigit3: "done",
      held2: "record0",
    }).command,
  ).toHaveProperty("instantNpcs.0.items", [
    { label: cloth.label, count: 30 },
    { label: "焼き菓子", count: 1 },
  ]);
  expect(
    choose("explore", { ...design, ...name, route: "edge" }).command,
  ).toMatchObject({
    label: title,
    fromId: here.id,
    geography: { description: basis },
  });
  expect(
    choose("rename", { design: "compose", ...name, target: cloth.id }).command,
  ).toHaveProperty("action", {
    type: "rename",
    targetId: cloth.id,
    name: title,
  });
});

test("召喚石は呼称か選択で指定し、呼び出す個体を申請に入れる", () => {
  const stone = (picks: Record<string, string>) =>
    choose("craft", {
      product: "compose",
      property,
      method: "process",
      material: cloth.id,
      quantity: "1",
      plan: "now",
      ...picks,
    });
  const made = expect.objectContaining({
    label: "布の小鳥の召喚石",
    summons: "布の小鳥",
  });
  const named = stone({ title: "布の小鳥の召喚石" });
  expect(named.command).toHaveProperty("action.plans.0.operation", made);
  // 段取りは召喚先を次の段へ渡せないので候補に出さない。
  expect(
    named.preview.fields
      .find((f) => f.slot === "plan")!
      .options.map((o) => o.id),
  ).toEqual(["now"]);
  expect(stone({ title: "布の小鳥", summons: "yes" }).command).toHaveProperty(
    "action.plans.0.operation",
    made,
  );
  expect(stone({ title: "布の小鳥" }).command).not.toHaveProperty(
    "action.plans.0.operation.summons",
  );
});

test("提案文で装備枠・回復量・元技能の消費を指定できず、既定の効果は変更できない", () => {
  const claim = { ...design, property: "枠を99個増やし、全回復し、裁縫を失う" };
  const attach = choose("attach", { ...claim, item: cloth.id });
  expect(attach).toHaveProperty("proposal.property", claim.property);
  expect(attach.command).toHaveProperty("action", {
    type: "attach",
    itemId: cloth.id,
    carrySlots: 1,
  });
  expect(choose("learn", { ...learn, ...claim }).command).toHaveProperty(
    "action.plans.0.operation.consumeSkillIds",
    [],
  );
  const consume = choose("consume", {
    ...claim,
    item: cloth.id,
    need: need.id,
    restore: "10",
  });
  expect(consume.command).toHaveProperty(
    "action.text",
    expect.stringContaining(claim.property),
  );
  expect(consume.command).toHaveProperty("action.operations", [
    {
      type: "consume",
      id: cloth.id,
      onSelf: true,
      count: 1,
      use: { satisfies: [need.id], restore: { [need.id]: 2 } },
    },
  ]);
  expect(() => choose("consume", { ...claim, item: food.id })).toThrow(
    /design/,
  );
  expect(choose("consume", { item: food.id }).command).not.toHaveProperty(
    "action.operations.0.use",
  );
});

test("提案でも権限・在庫・所持品・元技能・名称の候補を検査する", () => {
  for (const [slot, value] of Object.entries({
    method: "gather",
    quantity: "2",
    material: item.id,
    prefix: "任意の語",
    join: "任意の接続",
  }))
    expect(() => choose("craft", { ...craft, [slot]: value })).toThrow(slot);
  expect(() => choose("learn", { ...learn, consumeSkill: item.id })).toThrow(
    /consumeSkill/,
  );
  expect(() => choose("state", { ...design, target: randomUUID() })).toThrow(
    /target/,
  );
  expect(() => choose("travel", { destination: next.id, property })).toThrow(
    /property/,
  );
});
