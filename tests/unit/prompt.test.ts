import { expect, test } from "vitest";
import { z } from "zod";
import { SceneRecordQuery } from "../../packages/server/src/runtime/scene-records.js";
import { expandPrompt } from "../support/expand-prompt.js";
import {
  preparePrompt,
  compact,
  outputSchema,
  parseOutput,
  compactJsonWhitespace,
  strictOutput,
} from "../../packages/server/src/llm/prompt.js";

test("履歴・配送本文の追加照会でも任意条件とページ位置を復元する", () => {
  const codec = strictOutput(
    outputSchema(
      z.toJSONSchema(
        z
          .object({
            type: z.literal("query"),
            requests: z.array(SceneRecordQuery),
          })
          .strict(),
        { io: "output" },
      ),
    ),
  );
  const restored = codec.decode({
    response: {
      type: "query",
      requests: [
        {
          kind: "scene-records",
          source: "contacts",
          id: null,
          actorId: null,
          observerId: null,
          inputId: null,
          text: { value: "会話  の続き" },
          from: { value: 0 },
          through: null,
          offset: 12,
        },
      ],
    },
  });
  expect(restored).toEqual({
    type: "query",
    requests: [
      {
        kind: "scene-records",
        source: "contacts",
        text: "会話  の続き",
        from: 0,
        offset: 12,
      },
    ],
  });
});

test("strictの必須項目化でも、未指定・明示null・任意オブジェクトを区別する", () => {
  const schema = outputSchema(
    z.toJSONSchema(
      z.object({
        role: z.string().nullable().optional(),
        nested: z.object({ value: z.string().optional() }).optional(),
        actionText: z.string(),
      }),
    ),
  );
  const codec = strictOutput(schema);
  expect(codec.schema).toMatchObject({
    type: "object",
    required: ["response"],
  });
  expect(
    codec.decode({
      response: { role: null, nested: null, actionText: "返答を待つ" },
    }),
  ).toEqual({ actionText: "返答を待つ" });
  expect(
    codec.decode({
      response: {
        role: { value: null },
        nested: { value: { value: { value: "選択  を保つ" } } },
        actionText: "返答を待つ",
      },
    }),
  ).toEqual({
    role: null,
    nested: { value: "選択  を保つ" },
    actionText: "返答を待つ",
  });
  expect(schema.properties).toHaveProperty("role");
});

test("修復候補の文字列とトークンを保ち、未完成JSONの空白だけを縮める", () => {
  const strings = [
    JSON.stringify("日本語  の台詞\n次の行"),
    JSON.stringify('引用"  続き'),
  ];
  const content = `{\n\t"text": ${strings[0]}, "pending": ${strings[1]}, "id": 123\n${" \t\r\n".repeat(10000)}`;
  const compacted = compactJsonWhitespace(content);
  expect(compacted).toBe(
    `{ "text": ${strings[0]}, "pending": ${strings[1]}, "id": 123 `,
  );
  expect(() => JSON.parse(compacted)).toThrow();
  const complete = content + "}";
  expect(JSON.parse(compactJsonWhitespace(complete))).toEqual(
    JSON.parse(complete),
  );
  expect(compactJsonWhitespace('{"text":"未完成  \\')).toBe(
    '{"text":"未完成  \\',
  );
  expect(compactJsonWhitespace('{"x":1 \n 2}')).toBe('{"x":1 2}');
});

test.each([
  [true, true],
  [false, true],
  [false, false],
])(
  "形式修復で最後に指定した応答スキーマを使う（構造化=%s、参照変換=%s）",
  (structured, graphReferences) => {
    const messages = [
      { role: "system" as const, content: "シーンを進める" },
      {
        role: "user" as const,
        content: JSON.stringify({
          responseSchema: z.toJSONSchema(
            z.object({ concluded: z.literal(true) }),
          ),
        }),
      },
      { role: "assistant" as const, content: '{"concluded":false}' },
      {
        role: "user" as const,
        content: JSON.stringify({
          preserveConclusion: false,
          responseSchema: z.toJSONSchema(
            z.object({ concluded: z.literal(false) }),
          ),
        }),
      },
    ];
    const original = structuredClone(messages),
      prompt = preparePrompt(messages, structured, false, graphReferences);
    if (structured)
      expect(prompt.format).toMatchObject({
        schema: { properties: { concluded: { const: false } } },
      });
    else if (graphReferences)
      expect(prompt.system[0]!.text).toContain('"const":false');
    else {
      const schemas = prompt.messages
        .filter((m) => m.role === "user")
        .map(
          (m) =>
            JSON.parse(
              typeof m.content === "string"
                ? m.content
                : m.content.map((p) => p.text).join(""),
            ).responseSchema,
        )
        .filter(Boolean);
      expect(schemas).toHaveLength(1);
      expect(schemas[0]).toMatchObject({
        properties: { concluded: { const: false } },
      });
    }
    expect(messages).toEqual(original);
  },
);

test("提供情報の対応配列は生成時に必須とし、旧記録を読む元schemaは変えない", () => {
  const schema = z.toJSONSchema(
    z
      .object({
        text: z.string(),
        information: z.array(z.string()).optional(),
        synopsisInformation: z.array(z.string()).optional(),
      })
      .strict(),
    { io: "input" },
  );
  const original = structuredClone(schema),
    converted = outputSchema(schema);
  expect(converted.required).toEqual([
    "text",
    "information",
    "synopsisInformation",
  ]);
  expect(schema).toEqual(original);
});

test("引用本文は生成させず、保存契約の元schemaにだけ残す", () => {
  const schema = z.toJSONSchema(
    z
      .object({
        kind: z.string(),
        id: z.string(),
        aspect: z.string(),
        origin: z.string(),
        evidence: z.string(),
      })
      .strict(),
  );
  const converted = outputSchema(schema);
  expect(converted.properties).not.toHaveProperty("evidence");
  expect(schema.properties).toHaveProperty("evidence");
});

test("重複したグラフと観測を参照へ置換し、期間・来歴・変更フラグ・依存版を完全に復元できる", () => {
  const edge = {
    id: "edge",
    kind: "see",
    source: "person",
    target: "event",
    period: { from: 3, until: 9 },
    observation: {
      sourceIds: ["event"],
      pathIds: ["cause"],
      through: 9,
      aspect: "本人が実際に聞いた自由な記述".repeat(10),
    },
  };
  const input = {
    observations: [{ edge, sourceChanged: true, timeAdvanced: true }],
    history: [edge],
    node: {
      id: "event",
      kind: "event",
      text: edge.observation.aspect,
      period: edge.period,
    },
    anchors: {
      nodes: [
        {
          id: "event",
          kind: "event",
          text: edge.observation.aspect,
          period: edge.period,
        },
      ],
      edges: [edge],
    },
    dependencies: [{ key: "node:event", version: 7 }],
  };
  const packed = compact(input) as {
    values: Record<string, unknown>;
    context: unknown;
  };
  expect(expandPrompt(packed.context, packed.values)).toEqual(input);
  expect(JSON.stringify(packed).length).toBeLessThan(
    JSON.stringify(input).length,
  );
});

test("照会をまたぐグラフの参照を共有し、追記で既存のprefixを変更しない", () => {
  const node = {
    id: "00000000-0000-4000-8000-000000000001",
    kind: "existence",
    text: "本人",
  };
  const schema = z.toJSONSchema(z.object({ text: z.string() }).strict());
  const initial = [
    { role: "system" as const, content: "指示" },
    {
      role: "user" as const,
      content: JSON.stringify({
        initialContext: [node, node],
        controlledActorIds: [node.id],
        request: { at: 1 },
        responseSchema: schema,
      }),
    },
  ];
  const first = preparePrompt(initial)!;
  const next = preparePrompt([
    ...initial,
    { role: "assistant", content: '{"type":"query"}' },
    {
      role: "user",
      content: JSON.stringify({
        results: [node],
        dependencies: [{ key: `node:${node.id}`, version: 7 }],
      }),
    },
  ])!;
  expect(next.messages[0]).toEqual(first.messages[0]);
  const source = JSON.stringify(next.messages);
  expect(source.match(/\\"kind\\":\\"existence\\"/g)?.length).toBe(1);
  expect(source).toContain("$ref");
  expect(source).toContain(`node:${node.id}`);
});

test("キャッシュ境界で分割しても単一のJSONを復元でき、履歴・参照・変更フラグを失わない", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const node = { id, kind: "existence", text: "同一性を維持する存在" };
  const schema = z.toJSONSchema(z.object({ text: z.string() }).strict());
  const original = {
    initialContext: [
      { node },
      { node, sourceChanged: null, period: { from: 1, until: 9 } },
    ],
    controlledActorIds: [id],
    request: { at: 9, rootIds: [id] },
  };
  const prompt = preparePrompt([
    { role: "system", content: "指示" },
    {
      role: "user",
      content: JSON.stringify({ ...original, responseSchema: schema }),
    },
  ])!;
  const blocks = prompt.messages[0]!.content as {
    text: string;
    cacheBoundary?: unknown;
  }[];
  const packet = JSON.parse(blocks.map((b) => b.text).join("")) as {
    records: Record<string, unknown>;
    [key: string]: unknown;
  };
  expect(
    expandPrompt(
      Object.fromEntries(
        Object.entries(packet).filter(([key]) => key !== "records"),
      ),
      packet.records,
    ),
  ).toEqual(original);
  expect(
    blocks.filter((b) => b.cacheBoundary).length + prompt.system.length,
  ).toBeLessThanOrEqual(4);
  const history = Array.from({ length: 105 }, (_, at) => ({
    text: `出来事${at}`,
    period: { from: at },
  }));
  const own = {
    observerId: id,
    interpretations: [],
    observations: history,
    at: 105,
    ownIntentions: ["本人だけの意図"],
  };
  const ownPrompt = preparePrompt([
    { role: "system", content: "本人の意図" },
    {
      role: "user",
      content: JSON.stringify({ ...own, responseSchema: schema }),
    },
  ])!;
  const ownBlocks = ownPrompt.messages[0]!.content as { text: string }[];
  expect(JSON.parse(ownBlocks.map((b) => b.text).join(""))).toEqual(own);
});

test("動的な判断主体のキーをAPIの固定オブジェクトへ展開し、値の意味とZod検証を維持する", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const schema = z
    .object({
      decisions: z.record(z.uuid(), z.enum(["pending", "finished"])),
      elapsed: z.number().int().nonnegative(),
      text: z.string().min(1),
    })
    .strict();
  const original = z.toJSONSchema(schema, { io: "input" });
  const wire = outputSchema(original, [id]);
  expect(wire).toMatchObject({
    properties: {
      decisions: {
        type: "object",
        properties: { [id]: { enum: ["pending", "finished"] } },
        required: [id],
        additionalProperties: false,
      },
    },
  });
  expect(JSON.stringify(wire)).not.toMatch(/minimum|minLength|propertyNames/);
  expect(
    schema.parse(
      parseOutput(
        JSON.stringify({
          decisions: { [id]: "pending" },
          elapsed: 0,
          text: "自由な内容",
        }),
      ),
    ),
  ).toEqual({ decisions: { [id]: "pending" }, elapsed: 0, text: "自由な内容" });
  expect(() =>
    schema.parse(parseOutput('{"decisions":{},"elapsed":-1,"text":""}')),
  ).toThrow();
});

test("応答全体が単一のJSONコードフェンスの場合だけ正規化する", () => {
  expect(parseOutput('```json\n{"text":"自由な内容"}\n```')).toEqual({
    text: "自由な内容",
  });
  for (const text of [
    "説明\n```json\n{}\n```",
    "```json\n{}\n```\n追加説明",
    "```json\n{}\n```\n```json\n{}\n```",
    '{"text":',
  ])
    expect(() => parseOutput(text)).toThrow();
});

test("閉じ括弧の数え違いだけを直し、ほかの壊れ方は直さない", () => {
  const expected = {
    operation: "a",
    args: { text: "x}" },
    work: { state: "ready" },
  };
  for (const text of [
    // 全体を閉じたあとに項目を続けた応答
    '{"operation":"a","args":{"text":"x}"}},"work":{"state":"ready"}}',
    // 末尾の閉じ括弧が多い応答
    '{"operation":"a","args":{"text":"x}"},"work":{"state":"ready"}}}',
    '```json\n{"operation":"a","args":{"text":"x}"}},"work":{"state":"ready"}}}\n```',
  ])
    expect(parseOutput(text)).toEqual(expected);
  for (const text of [
    '説明\n{"a":1}',
    '{"a":1}\n説明',
    '{"a":1,"b":2',
    '{"a":[1}],"b":2}',
  ])
    expect(() => parseOutput(text)).toThrow();
});

test("背景・追記履歴を可変の入力より前に置き、本人以外の知識を加えず同じprefixを再利用する", () => {
  const schema = z.toJSONSchema(z.object({ text: z.string() }).strict());
  const messages = (history: unknown[], at: number) => [
    { role: "system" as const, content: "固定の指示" },
    {
      role: "user" as const,
      content: JSON.stringify({
        background: { synopsis: "背景" },
        sceneHistory: history,
        request: { at },
        responseSchema: schema,
      }),
    },
  ];
  const first = preparePrompt(messages([{ text: "出来事1" }], 1))!;
  const next = preparePrompt(
    messages([{ text: "出来事1" }, { text: "出来事2" }], 2),
  )!;
  expect(first.system).toEqual(next.system);
  const blocks = (p: typeof first) =>
    p.messages[0]!.content as { text: string; cacheBoundary?: unknown }[];
  expect(
    blocks(first)
      .slice(0, 2)
      .map((b) => b.text),
  ).toEqual(
    blocks(next)
      .slice(0, 2)
      .map((b) => b.text),
  );
  expect(
    blocks(first).find((b) => b.text.includes("background"))!.cacheBoundary,
  ).toBeDefined();
  expect(blocks(first).at(-1)!.cacheBoundary).toBeUndefined();
  expect(JSON.stringify(first.messages)).not.toContain("responseSchema");
  const own = preparePrompt([
    { role: "system", content: "本人の意図" },
    {
      role: "user",
      content: JSON.stringify({
        observerId: "本人",
        observations: [{ text: "本人だけが知る情報" }],
        interpretations: [],
        at: 2,
        responseSchema: schema,
      }),
    },
  ])!;
  expect(JSON.stringify(own.messages)).toContain("本人だけが知る情報");
  expect(JSON.stringify(own.messages)).not.toContain("他人の秘密");
  const empty = preparePrompt(messages([], 0))!;
  expect(JSON.stringify(empty.messages)).toContain("sceneHistory");
  const fallback = preparePrompt(messages([], 0), false)!;
  expect(fallback.format).toBeUndefined();
  expect(fallback.system[0]!.text).toContain(
    "responseSchema=" + JSON.stringify(outputSchema(schema)),
  );
});
