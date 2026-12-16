import { describe, expect, test } from "vitest";
import {
  npcMemosFirst,
  npcSelf,
  npcTurnPrompt,
  prepareNpcTurn,
} from "../../packages/server/src/runtime/npc-input.js";
import { stablePrefix } from "../../packages/server/src/llm/prompt.js";

describe("担当NPCの判断入力の短縮", () => {
  test("本人のプロフィールだけを状態から分け、検索結果と参照を保つ", () => {
    const profile = { relation: {}, node: { text: "物静か" } };
    const place = { relation: { text: "location" } };
    const effect = { relation: { stateOrigin: { requestId: "r" } } };
    const material = { states: [place, profile, effect] };
    expect(npcSelf(material)).toMatchObject({
      profile: [profile],
      roleplay: expect.stringContaining("profile"),
      material: { states: [place, effect] },
    });
    expect(material.states).toEqual([place, profile, effect]);
    expect(npcSelf({ states: [place] })).toMatchObject({
      profile: [],
      roleplay: "",
    });
  });
  test("共通部分を先頭に置き、変わる接触候補と履歴をキャッシュ範囲から外す", () => {
    const pack = (contact: string, history: string) => {
      const fixed = {
        workSchema: {},
        workRules: "作業規則",
        commandSchema: { enum: [contact] },
      };
      const serialized = JSON.stringify(fixed);
      return prepareNpcTurn({
        role: "user",
        content: JSON.stringify({ ...fixed, premise: "世界の前提", history }),
        [stablePrefix]: serialized.indexOf(JSON.stringify(contact)),
      }).message;
    };
    const first = pack("00000000-0000-4000-8000-000000000001", "一人目の発言");
    const second = pack("00000000-0000-4000-8000-000000000002", "二人目の発言");
    expect(Object.keys(JSON.parse(first.content)).slice(0, 4)).toEqual([
      "premise",
      "workRules",
      "workSchema",
      "commandSchema",
    ]);
    const prefix = first.content.slice(0, first[stablePrefix]);
    expect(prefix).toBe(second.content.slice(0, second[stablePrefix]));
    expect(prefix).not.toContain("00000000");
    expect(prefix).not.toContain("発言");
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
    expect(content.length).toBeLessThan(raw.length);
    const { commandSchema, workSchema, history, schemaReadme } =
      JSON.parse(content);
    expect(schemaReadme).toContain("必須");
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

  test("メモを前に移しても本文・出典・履歴の順序と返答の参照を保つ", () => {
    const first = "00000000-0000-4000-8000-000000000001";
    const second = "00000000-0000-4000-8000-000000000002";
    const note = "薄い青色の布に包んで棚に置いてある。".repeat(18);
    const items = [
      { id: first, label: "石", count: 1 },
      { id: second, label: "石", count: 2 },
    ];
    const details = { note, items };
    const input = {
      premise: "街",
      actorId: first,
      current: details,
      previous: details,
      history: [
        { text: note, actor: first, at: 1 },
        { text: "あとから品を数えた", actor: second, at: 2 },
      ],
      memos: [{ text: note, source: second }],
      privateMemory: { text: note, source: first },
      line: `${first} と ${second}`,
    };
    const { message, resolve } = npcTurnPrompt(input, ["premise"]);
    const { inputEncoding, inputIds, ...fields } = JSON.parse(message.content);
    expect(inputEncoding).toBeTruthy();
    expect(inputIds).toEqual([first, second]);
    expect(message.content.length).toBeLessThan(JSON.stringify(input).length);

    const refs = new Map();
    function restore(value: unknown): unknown {
      if (typeof value === "string") return resolve(value);
      if (Array.isArray(value)) return value.map(restore);
      if (!value || typeof value !== "object") return value;
      const row = value as Record<string, unknown>;
      if ("$r" in row) {
        expect(refs.has(row.$r)).toBe(true);
        return refs.get(row.$r);
      }
      if ("$v" in row) {
        const restored = restore(row["="]);
        refs.set(row.$v, restored);
        return restored;
      }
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
        Object.entries(row).map(([key, child]) => [
          resolve(key),
          restore(child),
        ]),
      );
    }
    expect(restore(fields)).toEqual(input);
    refs.clear();
    const moved = npcMemosFirst(message.content);
    expect(moved).toBeDefined();
    const {
      inputEncoding: movedEncoding,
      inputIds: movedIds,
      ...movedFields
    } = JSON.parse(moved!);
    expect(Object.keys(movedFields).slice(0, 4)).toEqual([
      "premise",
      "actorId",
      "memos",
      "current",
    ]);
    expect(movedEncoding).toBe(inputEncoding);
    expect(movedIds).toEqual(inputIds);
    expect(Buffer.byteLength(moved!)).toBe(Buffer.byteLength(message.content));
    expect(restore(movedFields)).toEqual(input);
    expect(JSON.parse(resolve('{"args":{"itemId":"~u1~"}}'))).toEqual({
      args: { itemId: second },
    });
  });

  test("短縮用の記号を含む文章は元の表記で送る", () => {
    const input = { premise: "街", speech: "この札には ~u0~ と書いてある" };
    const { message, resolve } = npcTurnPrompt(input, ["premise"]);
    expect(JSON.parse(message.content)).toEqual(input);
    expect(npcMemosFirst(message.content)).toBeUndefined();
    expect(resolve(input.speech)).toBe(input.speech);
  });
});
