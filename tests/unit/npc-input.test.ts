import { describe, expect, test } from "vitest";
import {
  NpcRefusal,
  npcSelf,
  npcTurnPrompt,
  prepareNpcTurn,
} from "../../packages/server/src/runtime/npc-input.js";
import { stablePrefix } from "../../packages/server/src/llm/prompt.js";
import { recipientDecisions } from "../../packages/server/src/runtime/npc-recipient.js";

describe("担当NPCの判断入力の短縮", () => {
  test("共有メモの差分は同じ側の重複だけまとめ、本文と参加者を復元できる形で操作候補より先に置く", () => {
    const text = "貸主の許可があれば代理で返却できる";
    const participants = [{ id: "甲", name: "貸主" }];
    const memo = { id: "m1", text, participants };
    const revised = { ...memo, text: "貸主本人に返す" };
    const change = {
      field: "material",
      before: [revised, revised],
      after: [memo, { ...memo, id: "m2" }, memo, { ...memo, participants: [] }],
    };
    const pack = (reply: string, kind = "memos") =>
      npcTurnPrompt({
        memos: [
          { id: "m1", 共有当時の記録: { "当時のメモ本文（引用）": text } },
        ],
        self: {},
        availableOperations: [],
        completedWork: {
          query: { kind },
          alreadyDelivered: "本人に返してください",
          changes: [change],
          afterReport: [{ id: "1.0", text: reply }],
        },
      }).message.content;
    const raw = pack("誰に返す？");
    const d = JSON.parse(raw);
    expect(d.completedWork.changes[0]).toEqual({
      field: "material",
      before: [{ ...revised, participants: 0 }],
      after: [
        { id: "m1", participants: 0 },
        { ...memo, id: "m2", participants: 0 },
        { id: "m1", participants: 1 },
      ],
    });
    expect(d.completedWork.参加者一覧).toEqual([participants, []]);
    expect(raw.indexOf('"completedWork"')).toBeLessThan(
      raw.indexOf('"availableOperations"'),
    );
    expect(pack("本人に届けます")).toBe(
      raw.replace("誰に返す？", "本人に届けます"),
    );
    expect(d.afterReport[0].text).toBe("誰に返す？");
    expect(
      JSON.parse(pack("誰に返す？", "history")).completedWork.afterReport,
    ).toEqual(d.afterReport);
  });
  test("再び拒否されたときは直前の宛先番号で発言か手番渡しだけを復元する", () => {
    const replies = [
      {
        name: "communicate",
        parameters: { properties: { passTurnTo: { enum: ["次", "他"] } } },
      },
      { name: "pass_turn", parameters: {} },
    ];
    const message = {
      role: "user" as const,
      [stablePrefix]: 0,
      content: JSON.stringify({
        normalPassTo: "次",
        commandSchema: {},
        availableOperations: [
          {
            name: "tell",
            parameters: { properties: { to: { enum: ["次"] } } },
          },
          ...replies,
        ],
        reconsider: "選び直す",
      }),
    };
    const [reply] = new NpcRefusal("NG", undefined, replies).reselect([
      message,
    ]);
    const before = prepareNpcTurn(message, true);
    const after = prepareNpcTurn(reply!, true, true);
    expect(after.recipientSchema).toEqual(before.recipientSchema);
    expect(
      after.message.content.startsWith(
        before.message.content.split('"reconsider"')[0]!,
      ),
    ).toBe(true);
    const read = (choice: string, workJson: string | null = null) =>
      JSON.parse(
        after.resolve(
          JSON.stringify({
            decision: { choice, args: {}, argsJson: "{}" },
            workJson,
          }),
        ),
      );
    expect(read("communicate:p2").args).toEqual({
      passTurnTo: "他",
      endOnSuccess: true,
    });
    expect(read("pass_turn").operation).toBe("pass_turn");
    for (const name of [
      "tell",
      "communicate:p1",
      "communicate:continue",
      "recall",
    ])
      expect(() => read(name)).toThrow();
    expect(() => read("communicate:next", "{}")).toThrow();
  });
  test("移動や注文の交代で過去の約束・持ち物・操作定義まで変わらず、候補は今回の値に戻る", () => {
    const pack = (place: string, refs: string[], to: string) => {
      const turn = {
        actorId: "本人",
        self: {
          material: {
            locations: [place],
            states: [place],
            belongings: ["匙"],
            interpretations: ["預かり物"],
          },
        },
        availableOperations: [
          ...(refs.length
            ? [
                {
                  name: "accept_order",
                  description: "受注",
                  parameters: {
                    properties: {
                      orders: {
                        items: { properties: { requestRef: { enum: refs } } },
                      },
                    },
                  },
                },
              ]
            : []),
          {
            name: "tell",
            description: "伝言",
            parameters: {
              properties: {
                to: { enum: [to] },
                text: { type: "string" as const },
              },
              required: ["to", "text"],
            },
          },
        ],
        history: [place],
        origin: ["匙を返す約束"],
        guidelines: ["貸主を確かめる"],
        profile: ["職人"],
      };
      const expected = recipientDecisions(turn)!;
      const { message, resolve, recipientSchema } = prepareNpcTurn(
        { role: "user", content: JSON.stringify(turn), [stablePrefix]: 0 },
        true,
      );
      expect(recipientSchema).toEqual(expected.schema);
      const input = JSON.parse(message.content);
      const ops = JSON.parse(
        JSON.stringify(input.availableOperations),
        (_, v) =>
          v?.$options === undefined ? v : input.operationOptions[v.$options],
      );
      expect(ops).toEqual(expected.input.availableOperations);
      const reply = JSON.stringify({
        decision: { choice: "tell", args: { text: "確認します" } },
        workJson: null,
      });
      expect(JSON.parse(resolve(reply)).args.to).toBe(to);
      return message.content;
    };
    const a = pack("工房", ["1.1"], "甲");
    const b = pack("広場", ["2.1", "3.1"], "乙");
    expect(a.split('"locations":')[0]).toBe(b.split('"locations":')[0]);
    for (const key of [
      "origin",
      "profile",
      "guidelines",
      "belongings",
      "interpretations",
      "availableOperations",
    ])
      expect(a.split('"locations":')[0]).toContain('"' + key + '"');
    expect(b).not.toContain("1.1");
    expect(pack("広場", [], "乙")).not.toContain("accept_order");
  });
  test("本人のプロフィールだけを状態から分け、検索結果と参照を保つ", () => {
    const profile = { relation: {}, node: { text: "物静か" } };
    const place = { relation: { text: "location" } };
    const effect = { relation: { stateOrigin: { requestId: "r" } } };
    const needs = [{ label: "空腹", remaining: 3 }];
    const material = { states: [place, profile, effect], needs };
    expect(npcSelf(material)).toEqual({
      profile: [profile],
      needs,
      roleplay: expect.stringContaining("profile"),
      material: { states: [place, effect] },
    });
    expect(material.states).toEqual([place, profile, effect]);
    expect(npcSelf({ states: [place] })).toMatchObject({
      profile: [],
      roleplay: "",
    });
  });
  test("一か所が変わっても、その手前までは前の判断と同じ文字列になる", () => {
    const id = (n: number) =>
      `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const pack = (history: object[]) =>
      prepareNpcTurn({
        role: "user",
        content: JSON.stringify({
          workSchema: {},
          workRules: "作業規則",
          commandSchema: {},
          premise: "世界の前提",
          memos: [{ id: id(1), text: "棚の鍵を預かった" }],
          history,
        }),
        [stablePrefix]: 1,
      }).message;
    const first = pack([{ by: id(2), text: "一人目の発言" }]);
    // 後ろに出典と同じ本文が増えても、手前のメモの表記は変わらない。
    const second = pack([
      { by: id(3), text: "棚の鍵を預かった", about: id(1) },
      { by: id(2), text: "二人目の発言", about: id(1) },
    ]);
    expect(Object.keys(JSON.parse(first.content))).toEqual([
      "premise",
      "commandSchema",
      "workRules",
      "workSchema",
      "inputEncoding",
      "memos",
      "history",
    ]);
    const before = (content: string) => content.split('"history":')[0];
    expect(before(first.content)).toBe(before(second.content));
    expect(first.content.slice(0, first[stablePrefix])).not.toContain("memos");
  });
  test("宛先の選択肢を作った後で一致する引数だけを共有し、元の操作に戻す", () => {
    const to = "00000000-0000-4000-8000-000000000001";
    const text = {
      type: "string",
      description: "相手に伝える内容。".repeat(40),
    };
    const other = { ...text, minLength: 1 };
    const commandSchema = {
      $defs: {
        a: text,
        b: { type: "array", items: { $ref: "#/$defs/a" } },
        condition: { items: { $ref: "#/$defs/condition" } },
      },
    };
    const turn = {
      commandSchema,
      availableOperations: [
        {
          name: "tell",
          parameters: { properties: { to: { enum: [to] }, text, other } },
        },
        { name: "list", parameters: { type: "array", items: text } },
      ],
    };
    const raw = JSON.stringify(turn);
    const { message, resolve, recipientSchema } = prepareNpcTurn(
      {
        role: "user",
        content: raw,
        [stablePrefix]: 0,
      },
      true,
    );
    const input = JSON.parse(message.content);
    expect(input.commandSchema).toEqual(commandSchema);
    expect(input.availableOperations[0].parameters.properties).toEqual({
      text: { $c: "a" },
      other,
    });
    expect(input.availableOperations[1].parameters).toEqual({ $c: "b" });
    expect(input.sharedReadme).toContain("commandSchema.$defs");
    expect(JSON.stringify(recipientSchema)).not.toContain("$c");
    expect(
      JSON.parse(
        resolve(
          JSON.stringify({
            decision: {
              choice: "tell",
              args: { text: "届けます", other: null },
            },
          }),
        ),
      ),
    ).toEqual({ operation: "tell", args: { to, text: "届けます" } });
  });

  test("選択肢の略記は必須項目・上限・説明・補助の消費時点を区別する", () => {
    const item = {
      type: "object",
      properties: {
        id: { type: "string", format: "uuid" },
        when: { type: "string", enum: ["used", "success"] },
        text: { type: "string", minLength: 1 },
        count: { type: "integer", maximum: 3 },
      },
      required: ["id", "when"],
      additionalProperties: false,
      description: "text",
    };
    const input = { commandSchema: item, workSchema: item, history: item };
    const raw = JSON.stringify(input);
    const {
      message: { content },
    } = prepareNpcTurn({ role: "user", content: raw, [stablePrefix]: 0 });
    const { commandSchema, workSchema, history, schemaReadme } =
      JSON.parse(content);
    expect(schemaReadme).toContain("必須");
    expect(JSON.stringify(commandSchema).length).toBeLessThan(
      JSON.stringify(item).length,
    );
    expect(history).toEqual(item);
    expect(workSchema).toEqual(commandSchema);
    expect(commandSchema).toEqual({
      $object: {
        id: "UUID",
        when: item.properties.when,
        "text?": "text",
        "count?": item.properties.count,
      },
      description: "text",
    });
  });

  test("一覧と識別子を短縮しても元の値に戻り、返答の参照を復元する", () => {
    const first = "00000000-0000-4000-8000-000000000001";
    const second = "00000000-0000-4000-8000-000000000002";
    const note = "薄い青色の布に包んで棚に置いてある。";
    const input = {
      premise: "街",
      actorId: first,
      items: [
        { id: first, label: "石", count: 1, note },
        { id: second, label: "石", count: 2, note },
        { id: second, label: "札", count: 2, note },
      ],
      mixed: [{ text: note, actor: first }, { text: "品を数えた" }],
      empty: [{}, {}],
      line: `${first} と ${second}`,
    };
    const { message, resolve } = npcTurnPrompt(input);
    const { inputEncoding, ...fields } = JSON.parse(message.content);
    expect(inputEncoding).toBeTruthy();
    expect(message.content).not.toContain(second);
    expect(fields.items.$rows).toHaveLength(3);

    const restore = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(restore);
      if (!value || typeof value !== "object") return value;
      const row = value as Record<string, unknown>;
      if ("$cols" in row)
        return (row.$rows as unknown[][]).map((values) =>
          Object.fromEntries(
            (row.$cols as string[]).map((column, i) => [
              column,
              restore(values[i]),
            ]),
          ),
        );
      return Object.fromEntries(
        Object.entries(row).map(([key, child]) => [key, restore(child)]),
      );
    };
    expect(restore(JSON.parse(resolve(JSON.stringify(fields))))).toEqual(input);
    const short = fields.items.$rows[1][0];
    // 引数の中のJSON文字列でも、本文の途中でも、元の識別子に戻す。
    const args = JSON.stringify({ itemId: short, text: `${short}の札` });
    expect(
      JSON.parse(JSON.parse(resolve(JSON.stringify({ args }))).args),
    ).toEqual({ itemId: second, text: `${second}の札` });
    expect(resolve('"@00000000"')).toBe('"@00000000"');

    // 相手が短縮形で書いた発言は、その表記のまま読み、返答でも書き換えない。
    const said = npcTurnPrompt({ ...input, speech: `${short}を渡して` });
    expect(said.message.content).toContain(`${short}を渡して`);
    expect(said.message.content).toContain(second);
    expect(said.resolve(`"${short}ですね"`)).toBe(`"${short}ですね"`);
  });
});
