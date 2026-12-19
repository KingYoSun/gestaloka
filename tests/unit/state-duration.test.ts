import { randomUUID } from "node:crypto";
import { PlayerPlayCommand, playQuote } from "@gestaloka/contracts";
import { expect, test } from "vitest";

const quote = (action: Record<string, unknown>) =>
  playQuote(
    PlayerPlayCommand.parse({
      command: "apply",
      requestId: randomUUID(),
      expectedSp: 1,
      dependencies: [],
      action: {
        type: "state",
        targetId: randomUUID(),
        text: "見張りの合図を覚える",
        description: "合図を覚えている",
        ...action,
      },
    }),
  ).stateDuration;

// 状態の申請の見積りで、付く期限の目安を返す（#1131、ADR-181）。
test("指定した分数はそのまま期限の目安になる", () => {
  expect(quote({ minutes: 1440 })).toEqual({
    minutes: 1440,
    message: "指定した1日が期限になる。",
  });
});

test("分数を省くと、自動では終わらないことを返す", () => {
  expect(quote({})).toEqual({
    message:
      "期限を指定していないため、本文に時間を書いても自動では終わらない。",
  });
});

test("手当てでは、手当て前の残りの半分までになることを添える", () => {
  expect(quote({ stateId: randomUUID(), minutes: 90 })?.message).toBe(
    "指定した1時間30分が期限になる。人物の状態の手当てでは、手当て前の状態に期限があれば、その残り時間の半分までになる。",
  );
});

test("プロフィールの項目と状態の終了には返さない", () => {
  expect(quote({ profile: true, waitMinutes: 60 })).toBeUndefined();
  expect(
    quote({
      operation: "end",
      description: undefined,
      endStateIds: [randomUUID()],
    }),
  ).toBeUndefined();
});
