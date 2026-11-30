import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import { PlayerPlayCommand } from "../../packages/contracts/src/index.js";
import { locatedIssues } from "../../packages/server/src/runtime/npc-work.js";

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
