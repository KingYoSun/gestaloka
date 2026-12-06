import { describe, expect, test } from "vitest";
import { npcTurnPrompt } from "../../packages/server/src/runtime/npc-input.js";

describe("担当NPCの判断入力の短縮", () => {
  test("同名の別の品、数量、配列順を復元し、返答の参照を元の品に戻す", () => {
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
      current: details,
      previous: details,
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
      if ("$r" in row) return refs.get(row.$r);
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
    expect(JSON.parse(resolve('{"args":{"itemId":"~u1~"}}'))).toEqual({
      args: { itemId: second },
    });
  });

  test("短縮用の記号を含む文章は元の表記で送る", () => {
    const input = { premise: "街", speech: "この札には ~u0~ と書いてある" };
    const { message, resolve } = npcTurnPrompt(input, ["premise"]);
    expect(JSON.parse(message.content)).toEqual(input);
    expect(resolve(input.speech)).toBe(input.speech);
  });
});
