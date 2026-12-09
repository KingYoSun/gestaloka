import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  locatedIssues,
  NpcAction,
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
      return expand($defs?.[key]);
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, expand(child)]),
    );
  };
  expect(expand(compacted)).toEqual(original);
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
