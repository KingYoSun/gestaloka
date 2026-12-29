import { expect, test } from "vitest";
import { learningPreviewNote } from "../../packages/server/src/runtime/learning-preview.js";

test("元技能を選んだ場合は、失う指定と加点の照合を分けて案内する", () => {
  expect(learningPreviewNote(true)).toBe(
    "失う元技能に選んだだけでは、加点の対象に入りません。練習の題材や根拠にも選んだ技能は、今回の習得に役立つかを内容で照合します。",
  );
});

test("元技能を選んでおらず枠がある場合は、今の技能が残ると案内する", () => {
  expect(learningPreviewNote(false)).toBe(
    "失う元技能を選んでいないので、成功しても今までの技能は残ります。置き換えるときは「発展・統合で失う元技能」で選んでください。",
  );
});

test("元技能を選んでおらず枠が足りない場合は、既存の停止理由をそのまま返す", () => {
  const capacityMessage = "技能枠に空きがありません。";
  expect(learningPreviewNote(false, capacityMessage)).toBe(capacityMessage);
});
