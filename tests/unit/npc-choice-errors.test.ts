import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import { recipientDecisions } from "../../packages/server/src/runtime/npc-recipient.js";
import {
  locatedIssues,
  NpcAction,
  PlayCommand,
  PlayerPlayCommand,
} from "../../packages/contracts/src/index.js";
import {
  compactCommandSchema,
  npcOperations,
  promptSchema,
  visibleMaterialChanges,
} from "../../packages/server/src/runtime/npc-work.js";
import {
  ErrandTaskChoice,
  npcTurnUpdates,
} from "../../packages/server/src/runtime/npc-orchestrator.js";

test("担当NPCの6操作では、提示した相手だけが初回の出力文法に存在する", () => {
  const [next, other, remote] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const ops = npcOperations(
    [next, other],
    false,
    undefined,
    undefined,
    undefined,
    [],
    false,
    [next, other],
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    { reach: [remote] },
  );
  const spec = recipientDecisions({
    availableOperations: ops.availableOperations,
    normalPassTo: next,
    status: {
      characters: [
        { actorId: next, name: "ベル" },
        { actorId: other, name: "ベル" },
      ],
    },
    tasks: {
      names: [{ id: remote, name: "依頼人" }],
      selected: { counterpartId: remote },
    },
  })!;
  const grammar = z.fromJSONSchema(spec.schema);
  // 用件の相手は不在。再度重複した場合のみ、同席者への相談に加えて手番も渡せる。
  const pass = { operation: "pass_turn", args: {} };
  expect(ops.availableOperations.map((op) => op.name)).not.toContain(
    "pass_turn",
  );
  expect(ops.replies.map((op) => op.name)).toEqual([
    "communicate",
    "pass_turn",
  ]);
  expect(() => ops.read(pass)).toThrow();
  expect(ops.read(pass, true)?.action).toEqual({ command: "end-turn" });
  const ref = (id: string) =>
    spec.input.recipients.find((p) => p.id === id)!.ref;
  const examples = [
    [
      "communicate",
      "passTurnTo",
      [other],
      { text: "確認します", mode: "voice" },
    ],
    [
      "hand_over",
      "to",
      [next, other, remote],
      { itemLabel: "札", count: 1, text: null },
    ],
    ["tell", "to", [remote], { text: "確認します" }],
    [
      "offer_exchange",
      "buyerId",
      [next, other, remote],
      {
        count: 1,
        paymentLabel: "銀貨",
        paymentCount: 2,
        itemLabel: "札",
        personal: null,
      },
    ],
    [
      "buy_exchange",
      "sellerId",
      [next, other, remote],
      { count: 1, paymentLabel: "銀貨", paymentCount: 2, itemLabel: "札" },
    ],
    [
      "oppose_person",
      "targetId",
      [next, other],
      {
        text: "道をふさぐ",
        description: "立ち止まる",
      },
    ],
  ] as const;
  for (const [name, field, ids, args] of examples) {
    const entry = spec.input.availableOperations.find((o) => o.name === name)!;
    if (!("choices" in entry)) throw Error("宛先の選択肢がない");
    const choices = entry.choices.map((c) => c.choice);
    const bound = ids.map((id) =>
      ids.length === 1 && name !== "communicate" ? name : name + ":" + ref(id),
    );
    expect(choices).toEqual(
      name === "communicate"
        ? ["communicate:continue", "communicate:next", ...bound]
        : bound,
    );
    for (const [index, choice] of bound.entries()) {
      const payload =
        name === "oppose_person"
          ? { argsJson: JSON.stringify(args) }
          : { args };
      const value = { decision: { choice, ...payload }, workJson: null };
      expect(grammar.safeParse(value).success).toBe(true);
      expect(JSON.parse(spec.decode(JSON.stringify(value))).args[field]).toBe(
        ids[index],
      );
      expect(
        grammar.safeParse({
          ...value,
          decision: { choice, args: { ...args, [field]: randomUUID() } },
        }).success,
      ).toBe(false);
      expect(
        grammar.safeParse({
          ...value,
          decision: { choice: name + ":p999", ...payload },
        }).success,
      ).toBe(false);
    }
  }
  const effects = [
    {
      targetId: other,
      states: [{ text: "立ち止まっている", minutes: 3, release: "道が開く" }],
    },
  ];
  const args = {
    text: "道をふさぐ",
    description: "立ち止まる",
    effects,
    aids: [{ id: randomUUID(), when: "used" }],
    materials: [{ id: randomUUID(), count: 1, leaves: null }],
    fumble: { text: "足がもつれる", minutes: 1 },
  };
  const choice = "oppose_person:" + ref(other);
  const encoded = (value: unknown) =>
    JSON.stringify({
      decision: { choice, argsJson: JSON.stringify(value) },
      workJson: null,
    });
  const decoded = JSON.parse(spec.decode(encoded(args)));
  expect(decoded).toEqual({
    operation: "oppose_person",
    args: { ...args, targetId: other },
  });
  expect(ops.read(decoded)).toMatchObject({
    action: {
      command: "apply",
      action: { type: "oppose", targetId: other, ...args },
    },
  });
  expect(() => spec.decode(encoded({ ...args, targetId: next }))).toThrow();
  expect(() =>
    spec.decode(encoded(args).replace(choice, "oppose_person:p999")),
  ).toThrow();
  expect(() =>
    ops.read(JSON.parse(spec.decode(encoded({ ...args, effects: "invalid" })))),
  ).toThrow();
  for (const [choice, endOnSuccess] of [
    ["communicate:next", true],
    ["communicate:continue", false],
  ] as const) {
    const value = {
      decision: { choice, args: { text: "確認します", mode: "voice" } },
      workJson: null,
    };
    expect(grammar.safeParse(value).success).toBe(true);
    expect(JSON.parse(spec.decode(JSON.stringify(value))).args).toEqual({
      ...value.decision.args,
      endOnSuccess,
    });
  }
  const work = {
    task: { action: "progress", note: "確認した", state: "ready" },
  };
  const command = { action: { command: "end-turn" }, endOnSuccess: true };
  expect(
    JSON.parse(
      spec.decode(
        JSON.stringify({
          decision: {
            choice: "world_command",
            argsJson: JSON.stringify(command),
          },
          workJson: JSON.stringify(work),
        }),
      ),
    ),
  ).toEqual({ operation: "world_command", args: command, work });
});

test("宛先候補が空なら人物を指定する操作は文法にも載らない", () => {
  const spec = recipientDecisions({
    availableOperations: npcOperations([], false).availableOperations,
  })!;
  const grammar = z.fromJSONSchema(spec.schema);
  for (const choice of [
    "hand_over",
    "tell",
    "oppose_person",
    "offer_exchange",
    "buy_exchange",
    "communicate:p1",
    "communicate:next",
  ]) {
    expect(
      grammar.safeParse({
        decision: { choice, argsJson: "{}" },
        workJson: null,
      }).success,
    ).toBe(false);
    expect(
      grammar.safeParse({ decision: { choice, args: {} }, workJson: null })
        .success,
    ).toBe(false);
  }
});

test("進捗のIDと版を省けるのは記帳先が確定した手番だけ", () => {
  const selected = { id: randomUUID(), version: 7 };
  const task = {
    action: "progress",
    note: "見積もりを受け取った",
    state: "ready",
  };
  expect(ErrandTaskChoice.safeParse(task).success).toBe(true);
  expect(npcTurnUpdates(selected).parse({ task }).task).toEqual({
    ...task,
    taskId: selected.id,
    expectedVersion: 7,
  });
  expect(npcTurnUpdates().safeParse({ task }).success).toBe(false);
  expect(
    npcTurnUpdates(selected).safeParse({ task: { action: "progress" } })
      .success,
  ).toBe(false);
});

test("発言で指定した宛先だけが候補外なら、発言を受理し手番は通常順に戻す", () => {
  const peer = randomUUID();
  const operations = npcOperations([peer], false);
  const speak = (passTurnTo: string, text = "確認しました") =>
    operations.read({
      operation: "communicate",
      args: { text, mode: "voice", endOnSuccess: true, passTurnTo },
    });
  expect(speak(peer)?.passTo).toBe(peer);
  expect(speak(randomUUID())).toMatchObject({
    action: { command: "say", text: "確認しました" },
    endOnSuccess: true,
    passTo: undefined,
  });
  expect(() => speak(randomUUID(), "")).toThrow();
});

test("NPCの補助には予約条件を除いても使用時と成功時の指定が必須で残る", () => {
  const command = {
    command: "apply",
    requestId: randomUUID(),
    dependencies: [],
    expectedSp: 1,
  };
  const action = {
    type: "oppose",
    targetId: randomUUID(),
    text: "灯りで目をくらませる",
    description: "目がくらんでいる",
    performed: "灯りを向けた",
  };
  const id = randomUUID();
  const accepts = (when?: string) =>
    PlayerPlayCommand.safeParse({
      ...command,
      action: { ...action, aids: [{ id, when }] },
    }).success;
  expect(accepts("used")).toBe(true);
  expect(accepts("success")).toBe(true);
  expect(accepts()).toBe(false);
  const schema = promptSchema(PlayerPlayCommand, [
    "when",
    "whenCondition",
    "stages",
  ]);
  let aids = 0;
  JSON.stringify(schema, (key, value) => {
    if (key === "aids") {
      aids++;
      expect(value.items).toMatchObject({
        properties: { when: { enum: ["used", "success"] } },
        required: expect.arrayContaining(["when"]),
      });
    }
    if (key === "when") expect(value.enum).toEqual(["used", "success"]);
    return value;
  });
  expect(aids).toBeGreaterThan(0);
});

test("NPCの操作定義を参照から展開すると全コマンドと引数条件が元の定義に戻る", () => {
  const original = promptSchema(z.union(PlayerPlayCommand.options), [
    "requestId",
    "expectedSp",
    "when",
    "requirements",
  ]);
  const { $defs, ...compacted } = compactCommandSchema(original);
  const expand = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(expand);
    if (!value || typeof value !== "object") return value;
    if ("$ref" in value && typeof value.$ref === "string") {
      expect(Object.keys(value)).toEqual(["$ref"]);
      const key = value.$ref.replace(/^#\/\$defs\//, "");
      expect($defs?.[key]).toBeDefined();
      if (original.$defs?.[key]) return value;
      return expand($defs?.[key]);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, expand(child)]),
    );
  };
  const { $defs: originals, ...source } = original;
  expect(expand(compacted)).toEqual(source);
  if (originals) expect($defs).toMatchObject(originals);
  expect(JSON.stringify({ ...compacted, $defs }).length).toBeLessThan(
    JSON.stringify(original).length,
  );
});

test("一覧の資料を比べると、変わらない項目の件数によらず変わった項目だけを示す", () => {
  const record = (text: string) => ({ id: randomUUID(), kind: "see", text });
  const market = record("市場は閉じている"),
    reopened = { ...market, text: "市場は再開した" },
    bell = record("灯台の鐘が鳴った");
  const compare = (count: number) => {
    const kept = Array.from({ length: count }, (_, i) => record(`記録${i}`));
    return visibleMaterialChanges([...kept, market], [...kept, reopened, bell]);
  };
  expect(compare(3)).toEqual([
    { field: "material", before: [market], after: [reopened, bell] },
  ]);
  expect(compare(300)).toEqual(compare(3));
  // 本人が場面で見た確定による項目は、新しい根拠として示さない。
  expect(
    visibleMaterialChanges([market], [market, bell], new Set([bell.id])),
  ).toEqual([]);
});

test("入れ子の操作が不正な応答には、応答の中の場所と項目を示す", () => {
  const holder = randomUUID();
  const parsed = PlayerPlayCommand.safeParse({
    command: "apply",
    requestId: randomUUID(),
    expectedSp: 0,
    dependencies: [],
    action: {
      type: "direct",
      text: "書類を作って渡す",
      operations: [
        { type: "create", label: "許可書", holder, basis: "申請の承認" },
        { type: "move", item: randomUUID(), from: holder, to: randomUUID() },
      ],
    },
  });
  expect(parsed.success).toBe(false);
  const plain = z.prettifyError(parsed.error!);
  const located = z.prettifyError(
    new z.ZodError(locatedIssues(parsed.error!.issues, ["args", "action"])),
  );
  // 整形前は、入れ子のどの操作のどの項目が不正かが出ない。
  expect(plain).not.toContain("operations");
  // 種別がどれにも合わない操作には選べる種別を、種別の合う操作には欠けた項目を示す。
  expect(located).toMatch(
    /次のどれかを指定してください: .*move.*\n\s+→ at args\.action\.action\.operations\[0\]\.type/,
  );
  expect(located).toContain("at args.action.action.operations[1].basis");
});

test("種別を持たない選択肢を含む応答には、どの項目が余分かを示す", () => {
  const choice = z.union([
    NpcAction,
    z.strictObject({ command: z.literal("end-turn") }),
  ]);
  const located = (value: unknown) =>
    z.prettifyError(
      new z.ZodError(locatedIssues(choice.safeParse(value).error!.issues)),
    );
  expect(
    z.prettifyError(
      choice.safeParse({ text: "休む", command: "end-turn" }).error!,
    ),
  ).toBe("✖ Invalid input");
  expect(located({ text: "休む", command: "end-turn" })).toContain('"command"');
});

test("担当NPCが製作案の種類をコマンド名に書いても、同じ申請を検証する", () => {
  const ops = npcOperations([], false);
  const plans = [
    {
      text: "枝を集める",
      operation: {
        type: "create",
        holder: randomUUID(),
        label: "枝",
        basis: "落ち枝",
      },
    },
  ];
  const choice = (action: object) => ({
    operation: "world_command",
    args: { endOnSuccess: true, action },
  });
  const flat = choice({ command: "generate", plans, waitMinutes: 5 });
  const normal = choice({
    command: "apply",
    action: { type: "generate", plans, waitMinutes: 5 },
  });
  expect(ops.read(flat)).toEqual(normal.args);
  expect(ops.read(normal)).toEqual(normal.args);
  expect(npcOperations([], true).read(flat)).toEqual(flat.args);
  const mixed = choice({ command: "generate", type: "direct", plans });
  expect(ops.read(mixed)).toEqual(mixed.args);
  const invalid = ops.read(choice({ command: "generate", plans: [] }));
  expect(
    PlayerPlayCommand.safeParse({
      ...invalid?.action,
      requestId: randomUUID(),
      expectedSp: 1,
      dependencies: [],
    }).success,
  ).toBe(false);
});

test("即時の製作・技能・個数増加と単段の予約で工程と変化案を指定できる", () => {
  const holder = randomUUID(),
    id = randomUUID();
  const operation = {
    type: "create",
    holder,
    label: "封蝋",
    basis: "蝋を溶かす",
  };
  const text = "瓶の中の蝋を溶かして封蝋を作る";
  const materials = [{ id, count: 1, leaves: "空き瓶" }];
  const fumble = { text: "指が熱を持つ", minutes: 5, release: "水で冷やす" };
  const aids = [
    { id: randomUUID(), when: "used" },
    { id: randomUUID(), when: "success", text: "火種が尽きた" },
  ];
  const effects = { text, materials, fumble, method: "蝋を溶かす", aids };
  const plan = { ...effects, operation };
  const request = { requestId: randomUUID(), dependencies: [] };
  const generate = (...plans: unknown[]) => ({ type: "generate", plans });
  const command = {
    ...request,
    command: "apply",
    expectedSp: 1,
    action: generate(plan),
  };
  const update = {
    ...request,
    command: "update",
    ...effects,
    operations: [operation],
  };
  const learn = {
    type: "learn",
    person: holder,
    text: "封蝋を調合する",
    basis: text,
    consumeSkillIds: [randomUUID()],
  };
  const increase = {
    type: "increase-count",
    itemId: holder,
    count: 2,
    ...effects,
  };
  for (const action of [
    command.action,
    generate({ text, operation }, { text, operation: learn }),
    generate(
      { ...plan, operation: [operation, learn] },
      { text, aids, operation: learn },
    ),
    generate({ text, operation: learn, method: "蝋を溶かす" }),
    { ...command.action, waitMinutes: 5 },
    {
      ...generate({ text, aids, operation: learn }),
      when: "明かりが灯る",
      whenCondition: { kind: "status", source: "$actor", named: "明かり" },
    },
    increase,
  ]) {
    const input = { ...command, action };
    expect(PlayerPlayCommand.parse(input)).toEqual(input);
  }
  const proposal = { ...effects, operations: [operation, learn] };
  for (const input of [
    update,
    { ...update, waitMinutes: 5 },
    { ...update, operations: [{ type: "update", id: holder, count: 2 }] },
    {
      ...request,
      command: "create-batch",
      proposals: [proposal, { text, operations: [learn] }],
    },
  ])
    expect(PlayCommand.parse(input)).toEqual(input);
  for (const action of [
    { ...command.action, growth: true },
    { ...generate({ text, operation: learn }), whenCondition: { id } },
    generate({
      ...plan,
      operation: { type: "grant", person: holder, storage: id, basis: text },
    }),
    generate({ ...plan, materials: [...materials, { id }] }),
    generate({ ...plan, aids: [aids[0], aids[0]] }),
    { ...increase, aids: [{ id, when: "always" }] },
    ...[{ through: 18 }, { targetId: id }, { minutes: 0 }].map((extra) =>
      generate({ ...plan, fumble: { ...fumble, ...extra } }),
    ),
  ])
    expect(PlayerPlayCommand.safeParse({ ...command, action }).success).toBe(
      false,
    );
  expect(
    PlayerPlayCommand.safeParse({
      ...command,
      advances: { reservationId: id, requirement: 0 },
    }).success,
  ).toBe(true);
});

test("時間をかける製作は360分まで受け付け、超えると上限を示して断る", () => {
  const holder = randomUUID();
  const apply = (waitMinutes: number) =>
    PlayerPlayCommand.safeParse({
      command: "apply",
      requestId: randomUUID(),
      expectedSp: 1,
      dependencies: [],
      action: {
        type: "generate",
        waitMinutes,
        plans: [
          {
            text: "鉄を打って鍋を作る",
            operation: { type: "create", holder, label: "鍋", basis: "製作" },
          },
        ],
      },
    });
  expect(apply(360).success).toBe(true);
  // CLIは検証の失敗をそのまま表示し、NPCには応答の中の場所を添えて返す。
  expect(apply(361).error!.message).toContain(
    "時間指定は360分（6時間）までです",
  );
  expect(
    z.prettifyError(
      new z.ZodError(locatedIssues(apply(361).error!.issues, ["args"])),
    ),
  ).toContain(
    "時間指定は360分（6時間）までです\n  → at args.action.waitMinutes",
  );
});

test("ホームと違う場所にいるときだけ、そこをホームにする操作を選べる", () => {
  const settle = { place: "食堂の二階", home: "書店" };
  const operations = (receiving: boolean, place?: typeof settle) =>
    npcOperations(
      [randomUUID()],
      receiving,
      undefined,
      undefined,
      undefined,
      [],
      false,
      [],
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      place,
    );
  const offered = operations(false, settle);
  expect(
    offered.availableOperations.find((op) => op.name === "set_home")
      ?.description,
  ).toContain(
    "今いる場所（食堂の二階）を自分のホーム（status.home、今は書店）",
  );
  expect(offered.read({ operation: "set_home", args: {} })).toEqual({
    action: { command: "home-set" },
    endOnSuccess: false,
  });
  for (const ops of [operations(false), operations(true, settle)])
    expect(ops.availableOperations.map((op) => op.name)).not.toContain(
      "set_home",
    );
});
