import { npcOperations } from "../../packages/server/src/runtime/npc-work.js";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  connectDatabases,
  ExecutionBudget,
  ExecutionLimit,
} from "@gestaloka/server";
import {
  BudgetUnavailable,
  LlmClient,
  npcWait,
  ResponseFormatError,
  llmApiKey,
} from "@gestaloka/server/llm";
import { createCountedClient } from "../support/token-counting.js";
import { expandPrompt } from "../support/expand-prompt.js";
import {
  canonical,
  stablePrefix,
} from "../../packages/server/src/llm/prompt.js";
import { selectJudgmentMaterials } from "../../packages/server/src/runtime/judgment-materials.js";
import { groundingPrompt } from "../../packages/server/src/llm/dice-instructions.js";

afterEach(() => {
  vi.useRealTimers();
});
const databases = connectDatabases();
const budgets: string[] = [];
const environment = () => {
  const id = randomUUID();
  budgets.push(id);
  return {
    DEEPSEEK_API_KEY: "unused",
    LLM_BUDGET_ID: id,
    LLM_BUDGET_USD: "40",
  };
};
const response = () =>
  new Response(
    JSON.stringify({
      id: randomUUID(),
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: '{"connected":true}',
            reasoning_content: "not persisted",
          },
        },
      ],
      usage: {
        prompt_tokens: 30,
        completion_tokens: 20,
        prompt_cache_hit_tokens: 10,
        prompt_cache_miss_tokens: 20,
      },
    }),
  );

test("OpenRouterのGoogle Vertex固定は担当NPCのMuse Emberにだけ適用する", async () => {
  const config = {
    ...environment(),
    LLM_MODEL: "meta/muse-ember",
    LLM_NPC_MODEL: "meta/muse-ember",
    LLM_NPC_OPENROUTER_VERTEX_ONLY: "true",
    OPENROUTER_API_KEY: "unused",
  };
  const routed = {
    require_parameters: true,
    order: ["google-vertex/global"],
    allow_fallbacks: false,
  };
  const messages = [{ role: "user" as const, content: "操作を選ぶ。" }];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe("https://openrouter.ai/api/v1/chat/completions");
    const { model, provider } = JSON.parse(String(init?.body));
    expect(model).toBe("meta/muse-ember");
    expect(provider).toEqual(
      transport.mock.calls.length === 2 ? { require_parameters: true } : routed,
    );
    if (transport.mock.calls.length === 3)
      return new Response(null, { status: 503 });
    return Response.json({
      id: randomUUID(),
      model,
      choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    });
  });
  const client = new LlmClient(databases.postgres, config, transport);
  await client.ledger.setup();
  await client.complete(randomUUID(), "world-server-npc", messages);
  await client.complete(randomUUID(), "world-instant-npc", messages);
  await expect(
    client.complete(randomUUID(), "world-server-npc", messages),
  ).rejects.toThrow(/503/);
  expect(transport).toHaveBeenCalledTimes(3);
  expect(
    () =>
      new LlmClient(databases.postgres, {
        ...config,
        LLM_NPC_FALLBACK_MODEL: "claude-haiku-5-5",
      }),
  ).toThrow("LLM_NPC_OPENROUTER_VERTEX_ONLY");
});

test("担当NPCのMuse EmberをVertexへ直接送り、キャッシュと長文料金を精算する", async () => {
  const requireServer = createRequire(
    new URL("../../packages/server/package.json", import.meta.url),
  );
  const { GoogleAuth } = requireServer("google-auth-library") as {
    GoogleAuth: { prototype: { getAccessToken(): Promise<string | null> } };
  };
  const credential = vi
    .spyOn(GoogleAuth.prototype, "getAccessToken")
    .mockResolvedValue("fixture-vertex-token");
  const counts = [200_000, 200_001];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe(
      "https://aiplatform.googleapis.com/v1/projects/test-world/locations/global/publishers/meta/v1/responses",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer fixture-vertex-token",
    );
    expect(new Headers(init?.headers).get("x-goog-user-project")).toBe(
      "test-world",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "muse-ember-1.0",
      input: [
        { role: "system", content: "操作を選ぶ。" },
        { role: "user", content: "{}" },
      ],
      text: { format: { type: "json_object" } },
      reasoning: { effort: "low" },
      max_output_tokens: 8192,
      store: false,
      stream: false,
    });
    return Response.json({
      id: randomUUID(),
      model: "muse-ember-1.0",
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: '{"operation":"pass_turn"}' }],
        },
      ],
      usage: {
        input_tokens: counts.shift(),
        input_tokens_details: { cached_tokens: 1000 },
        output_tokens: 20,
      },
    });
  });
  try {
    const client = new LlmClient(
      databases.postgres,
      {
        ...environment(),
        LLM_NPC_MODEL: "meta/muse-ember",
        LLM_NPC_VERTEX_PROJECT: "test-world",
      },
      transport,
    );
    await client.ledger.setup();
    const ids = [randomUUID(), randomUUID()];
    const messages = [
      { role: "system", content: "操作を選ぶ。" },
      { role: "user", content: "{}" },
    ] as const;
    for (const id of ids) {
      const result = await client.complete(id, "world-server-npc", [
        ...messages,
      ]);
      expect(result.usage.prompt_cache_hit_tokens).toBe(1000);
      expect(result.content).toBe('{"operation":"pass_turn"}');
    }
    const { rows } = await databases.postgres.query(
      "SELECT id,charged_nano::int AS charge,request FROM llm_call WHERE id=ANY($1::uuid[])",
      [ids],
    );
    expect(ids.map((id) => rows.find((row) => row.id === id)?.charge)).toEqual([
      19_914_000, 59_742_300,
    ]);
    expect(JSON.stringify(rows)).not.toContain("fixture-vertex-token");
    expect(transport).toHaveBeenCalledTimes(2);
  } finally {
    credential.mockRestore();
  }
});

test("担当NPCの判断は送信時に短縮し、返答の識別子を復元して再送に使う", async () => {
  const item = randomUUID();
  const prefix = { workSchema: {}, workRules: "", commandSchema: {} };
  const entry = {
    itemId: item,
    text: "青い布に包んだ石を棚にしまった。".repeat(24),
  };
  const prompt = JSON.stringify({
    ...prefix,
    item: entry,
    history: [entry],
    pointer: item,
  });
  const messages = [
    { role: "system" as const, content: "操作をJSONで選ぶ。" },
    {
      role: "user" as const,
      content: prompt,
      [stablePrefix]: JSON.stringify(prefix).length - 1,
    },
  ];
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    const sent = JSON.parse(String(init?.body)).messages[1].content;
    const data = JSON.parse(sent);
    expect(sent.length).toBeLessThan(prompt.length);
    expect(data.inputIds).toEqual([item]);
    return Response.json({
      id: randomUUID(),
      model: "meta/muse-ember",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: '{"operation":"read_item_text","args":{"itemId":"~u0~"}}',
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
    });
  });
  const client = new LlmClient(
    databases.postgres,
    {
      ...environment(),
      LLM_MODEL: "meta/muse-ember",
      OPENROUTER_API_KEY: "unused",
    },
    transport,
  );
  await client.ledger.setup();
  const id = randomUUID();
  for (let attempt = 0; attempt < 2; attempt++) {
    const answer = await client.complete(id, "world-server-npc", messages);
    expect(JSON.parse(answer.content).args.itemId).toBe(item);
  }
  expect(transport).toHaveBeenCalledTimes(1);
  const { rows } = await databases.postgres.query(
    "SELECT request->'sourceMessages' AS messages FROM llm_call WHERE id=$1",
    [id],
  );
  expect(rows[0]?.messages[1]?.content).toBe(prompt);
});

test("判断APIの未送信・送信後切断・回答形式違反を台帳に記録し、次の選別へ進める", async () => {
  const reply = {
    id: "decision-fixture",
    model: "fixture/decision",
    usage: { input_tokens: 20, output_tokens: 2, cost: 0.0001 },
  };
  let mode = "disconnect";
  const server = createServer(async (req, res) => {
    if (mode === "disconnect") return req.socket.destroy();
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const { questions } = JSON.parse(body);
    res.end(
      JSON.stringify({
        ...reply,
        answers: Object.fromEntries(
          Object.keys(questions).map((key) => [
            key,
            { noul: mode === "invalid" ? "invalid" : 0.9 },
          ]),
        ),
      }),
    );
  });
  const listen = (port: number) =>
    new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const close = () =>
    new Promise<void>((resolve) => server.close(() => resolve()));
  await listen(0);
  const { port } = server.address() as AddressInfo;
  await close();

  const native = fetch;
  const send = vi.fn<typeof fetch>((_url, init) =>
    native(`http://127.0.0.1:${port}/decisions`, init),
  );
  vi.stubGlobal("fetch", send);
  try {
    const client = new LlmClient(databases.postgres, {
      ...environment(),
      OPENROUTER_API_KEY: "unused",
      LLM_DECISION_MODEL: reply.model,
    });
    await client.ledger.setup();
    const decide = (id: string) =>
      client.decide(
        id,
        "world-judgment-materials",
        {},
        {
          relevant: {
            instructions: "この資料が申請に関係するか。",
            criteria: { true: "関係する", false: "無関係" },
          },
        },
      );
    const row = async (id: string) =>
      (
        await databases.postgres.query(
          "SELECT state,delivery,charged_nano,response,elapsed_ms FROM llm_call WHERE id=$1",
          [id],
        )
      ).rows[0];

    const unsent = randomUUID();
    await expect(decide(unsent)).rejects.toThrow("ECONNREFUSED");
    expect(await row(unsent)).toMatchObject({
      state: "complete",
      charged_nano: "0",
      elapsed_ms: expect.any(Number),
      response: { rejection: { type: "unsent", code: "ECONNREFUSED" } },
    });

    await listen(port);
    mode = "success";
    expect(await decide(unsent)).toEqual({ relevant: 0.9 });

    mode = "invalid";
    const invalid = randomUUID();
    await expect(decide(invalid)).rejects.toThrow("回答形式");
    expect(await row(invalid)).toMatchObject({
      state: "complete",
      charged_nano: "100000",
      elapsed_ms: expect.any(Number),
      response: {
        id: reply.id,
        httpStatus: 200,
        usage: { prompt_tokens: 20, completion_tokens: 2 },
        diagnostic: {
          stage: "format",
          errorName: "ZodError",
          providerResponseId: reply.id,
        },
      },
    });
    await expect(decide(invalid)).rejects.toThrow("回答形式");
    expect(send).toHaveBeenCalledTimes(3);

    const disconnected = randomUUID();
    const next = randomUUID();
    const skill = { id: "fold", text: "紙を折って形を作る" };
    const packets = await selectJudgmentMaterials({
      materials: [
        {
          node: { id: "actor", kind: "existence", text: "細工師" },
          belongings: { skills: [skill], items: [], storages: [] },
        },
      ],
      requiredIds: new Set(["actor"]),
      requests: ["紙札を作る", "紙袋を作る"].map((text) => ({
        text,
        subjects: ["actor"],
        effect: "折り方の記録。".repeat(350),
      })),
      directLimit: 0,
      wholeFiltered: true,
      decide: (state, questions, batch) => {
        mode = batch === 0 ? "disconnect" : "success";
        return client.decide(
          batch === 0 ? disconnected : next,
          "world-judgment-materials",
          state,
          questions,
        );
      },
    });
    expect(await row(disconnected)).toMatchObject({
      state: "pending",
      delivery: "unknown",
      charged_nano: null,
      response: {
        diagnostic: {
          stage: "transport",
          errorName: "TypeError",
          code: "UND_ERR_SOCKET",
          elapsedMs: expect.any(Number),
        },
      },
    });

    expect(await row(next)).toMatchObject({
      state: "complete",
      charged_nano: "100000",
    });
    expect(packets[1]).toMatchObject([{ belongings: { skills: [skill] } }]);
    expect(send).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllGlobals();
    if (server.listening) await close();
  }
});

test("根拠の引用がなければ一度だけ形式修復し、再送では修復済みの回答を使う", async () => {
  let calls = 0;
  const premise = "庭の池に水草がある。";
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    const usage = { input_tokens: 20, output_tokens: 2, cost: 0.0001 };
    if (String(url).endsWith("/decisions"))
      return Response.json({
        id: randomUUID(),
        model: body.model,
        usage,
        answers: Object.fromEntries(
          Object.keys(body.questions).map((k) => [
            k,
            { noul: k === "stock0" || k === "support0" ? 0.95 : 0.1 },
          ]),
        ),
      });
    calls++;
    if (calls === 2)
      expect(JSON.stringify(body.messages)).toContain("originQuote");
    const content = JSON.stringify({
      successThrough: 13,
      ...(calls === 2 && { originQuote: premise }),
    });
    return Response.json({
      id: randomUUID(),
      model: body.model,
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
    });
  });
  const model = new LlmClient(
    databases.postgres,
    {
      ...environment(),
      OPENROUTER_API_KEY: "unused",
      LLM_DECISION_MODEL: "fixture/decision",
      LLM_DICE_MODEL: "meta/muse-ember",
    },
    transport,
  );
  await model.ledger.setup();
  const id = randomUUID();
  const ask = () =>
    model.complete(
      id,
      "world-creation-dice",
      [
        { role: "system", content: groundingPrompt },
        {
          role: "user",
          content: JSON.stringify({
            premise,
            itemGeneration: true,
            text: "池の水草を取る",
          }),
        },
      ],
      "resolution",
    );
  for (let i = 0; i < 2; i++)
    expect(JSON.parse((await ask()).content)).toEqual({ successThrough: 13 });
  expect(calls).toBe(2);
});

test("ダイス専用の分解・判断・最終生成を台帳に残し、形式修復と設定切替後の再送でも結合結果を保つ", async () => {
  const target = randomUUID(),
    id = randomUUID(),
    env = {
      ...environment(),
      OPENROUTER_API_KEY: "unused",
      LLM_DECISION_MODEL: "fixture/decision",
      LLM_DICE_MODEL: "meta/muse-ember",
    };
  const location = { eq: ["$actor.directPlaceId", "$target.directPlaceId"] };
  const raw = {
    ops: [
      {
        op: "describe",
        target,
        text: "帯でつなぎ止められている",
        while: location,
      },
    ],
    useStateCandidate: "s1",
  };
  const replies = [{ ...raw, unexpected: true }, { ops: [] }, raw];
  const stages: string[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith("/decisions")) {
      stages.push("jev");
      expect(body.state.stateCandidates).toHaveLength(2);
      const answers = Object.fromEntries(
        Object.keys(body.questions).map((k) => [
          k,
          { noul: ["s1_move", "s1_bound"].includes(k) ? 0.95 : 0.1 },
        ]),
      );
      return Response.json({
        id: randomUUID(),
        model: body.model,
        answers,
        usage: { input_tokens: 20, output_tokens: 2, cost: 0.0001 },
      });
    }
    expect(body.response_format).toEqual({ type: "json_object" });
    const effort = body.reasoning?.effort;
    stages.push(effort ?? "legacy");
    const split = effort === "minimal";
    if (split) expect(body.max_tokens).toBe(4096);
    if (effort) expect(body.model).toBe("meta/muse-ember");
    const value = split
      ? {
          stateCandidates: [
            {
              sourceSpan: "帯でつなぎ止められ",
              stateText: "帯でつなぎ止められている",
            },
            { sourceSpan: "膝をついている", stateText: "膝をついている" },
          ],
        }
      : effort === "max"
        ? replies.shift()
        : { ops: [] };
    return Response.json({
      id: randomUUID(),
      model: body.model,
      choices: [
        { message: { content: JSON.stringify(value) }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
    });
  });
  const model = new LlmClient(databases.postgres, env, transport),
    legacy = new LlmClient(
      databases.postgres,
      { ...env, LLM_DICE_MODEL: "" },
      transport,
    );
  await model.ledger.setup();
  const messages = [
    {
      role: "system" as const,
      content: '状態の条件は {id:"$effect"} と $actor.directPlaceId を使える。',
    },
    {
      role: "user" as const,
      content: JSON.stringify({
        action: "帯を留める",
        changes: {
          targetId: target,
          state: "帯でつなぎ止められ、膝をついている",
        },
        affected: [target],
        materials: [],
      }),
    },
  ];
  const validate = (body: string) =>
    z.strictObject({ ops: z.array(z.unknown()) }).parse(JSON.parse(body));
  const result = await model.complete(
    id,
    "world-opposition-dice",
    messages,
    "resolution",
    "resolution",
    0,
    validate,
  );
  expect(stages).toEqual(["minimal", "jev", "max", "max", "max"]);
  expect(result.formatAttempts).toBe(2);
  expect(JSON.parse(result.content)).toEqual({
    ops: [
      {
        op: "describe",
        target,
        text: "帯でつなぎ止められている",
        while: { all: [{ id: "$effect" }, location] },
        commandRestrictions: ["move"],
      },
    ],
  });
  const again = await legacy.complete(
    id,
    "world-opposition-dice",
    messages,
    "resolution",
    "resolution",
    0,
    validate,
  );
  expect(again.content).toBe(result.content);
  expect(transport).toHaveBeenCalledTimes(5);
  await expect(
    legacy.complete(id, "world-opposition-dice", [
      messages[0]!,
      { role: "user", content: "{}" },
    ]),
  ).rejects.toThrow("異なる要求");
  const oldId = randomUUID();
  const old = await legacy.complete(oldId, "world-opposition-dice", messages);
  expect(
    (await model.complete(oldId, "world-opposition-dice", messages)).content,
  ).toBe(old.content);
  expect(stages).toEqual(["minimal", "jev", "max", "max", "max", "legacy"]);
  for (const role of ["world-update", "world-commit"])
    await model.complete(randomUUID(), role, messages, "resolution");
  expect(stages.slice(6)).toEqual(["legacy", "legacy"]);
});

test("判定用のモデルを名前から決まるOpenAIへ送り、生成は指定の推論量、状態の分解は推論なしにする", async () => {
  const target = randomUUID();
  const sent: { url: string; effort?: string }[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith("/decisions"))
      return Response.json({
        id: randomUUID(),
        model: body.model,
        answers: Object.fromEntries(
          Object.keys(body.questions).map((k) => [k, { noul: 0.1 }]),
        ),
        usage: { input_tokens: 20, output_tokens: 2, cost: 0.0001 },
      });
    if (String(url).endsWith("/input_tokens"))
      return Response.json({ input_tokens: 20 });
    sent.push({ url: String(url), effort: body.reasoning?.effort });
    const value =
      body.reasoning?.effort === "none"
        ? {
            stateCandidates: [
              { sourceSpan: "帯で縛られ", stateText: "帯で縛られている" },
              { sourceSpan: "膝をついている", stateText: "膝をついている" },
            ],
          }
        : { ops: [{ op: "describe", target, text: "帯で縛られている" }] };
    return Response.json({
      id: randomUUID(),
      model: body.model,
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(value) }],
        },
      ],
      usage: { input_tokens: 20, output_tokens: 3 },
    });
  });
  const client = new LlmClient(
    databases.postgres,
    {
      ...environment(),
      OPENAI_API_KEY: "unused",
      OPENROUTER_API_KEY: "unused",
      LLM_DECISION_MODEL: "fixture/decision",
      LLM_DICE_MODEL: "gpt-6.1-terra",
      LLM_DICE_REASONING_EFFORT: "medium",
    },
    transport,
  );
  await client.ledger.setup();
  await client.complete(
    randomUUID(),
    "world-opposition-dice",
    [
      { role: "system", content: "JSONで返す" },
      {
        role: "user",
        content: JSON.stringify({
          action: "帯で縛る",
          changes: { targetId: target, state: "帯で縛られ、膝をついている" },
          affected: [target],
          materials: [],
        }),
      },
    ],
    "resolution",
  );
  expect(sent).toEqual([
    {
      url: expect.stringMatching(/api\.openai\.com.*\/responses$/),
      effort: "none",
    },
    {
      url: expect.stringMatching(/api\.openai\.com.*\/responses$/),
      effort: "medium",
    },
  ]);
});

test("OpenRouter Decisionsの400応答を呼び出しごとに台帳へ保存する", async () => {
  const cases = [
    {
      body: ' { "error": { "code": 400, "message": "invalid request" } }\n',
      providerCode: 400,
    },
    {
      body: '{"error":{"code":"provider_error","metadata":{"raw":"upstream error"}}}',
      providerCode: "provider_error",
    },
    { body: "Bad Request\n" },
    { body: "" },
  ];
  const transport = vi.fn<typeof fetch>();
  for (const { body } of cases)
    transport.mockResolvedValueOnce(new Response(body, { status: 400 }));

  const client = createCountedClient(
    databases.postgres,
    {
      ...environment(),
      OPENROUTER_API_KEY: "unused",
      LLM_DECISION_MODEL: "fixture/decision",
    },
    transport,
  );
  await client.ledger.setup();
  const operationIds = [randomUUID(), randomUUID()];
  const ids = cases.map(() => randomUUID());
  const decide = (id: string, batch: number) =>
    client.decide(
      id,
      "world-judgment-materials",
      { batch },
      {
        relevant: {
          instructions: "この資料が申請に関係するか。",
          criteria: { true: "関係する", false: "無関係" },
        },
      },
    );
  try {
    for (const [group, operationId] of operationIds.entries()) {
      await ExecutionBudget.run(databases.postgres, operationId, async () => {
        const first = group * 2;
        for (const batch of [first, first + 1]) {
          await expect(decide(ids[batch]!, batch)).rejects.toThrow(
            "判断APIがHTTP 400を返しました",
          );
        }
        await expect(decide(randomUUID(), first + 2)).rejects.toBeInstanceOf(
          ExecutionLimit,
        );
        await expect(decide(ids[first]!, first)).rejects.toThrow(
          "判断APIがHTTP 400を返しました",
        );
      });
    }
    const { rows } = await databases.postgres.query(
      "SELECT id, operation_id, state, charged_nano, request, response FROM llm_call WHERE operation_id=ANY($1::uuid[])",
      [operationIds],
    );
    expect(rows).toHaveLength(cases.length);
    for (const [batch, { body, providerCode }] of cases.entries()) {
      const row = rows.find(({ id }) => id === ids[batch]);
      expect(row).toMatchObject({
        operation_id: operationIds[Math.floor(batch / 2)],
        state: "complete",
        charged_nano: "0",
        request: {
          role: "world-judgment-materials",
          request: { state: { batch } },
        },
      });
      expect(row?.response).toEqual({
        error: "判断APIがHTTP 400を返しました",
        httpStatus: 400,
        diagnostic:
          providerCode === undefined ? { body } : { body, providerCode },
      });
    }
  } finally {
    await databases.postgres.query(
      "DELETE FROM execution_budget WHERE id=ANY($1::uuid[])",
      [operationIds],
    );
  }
  expect(transport).toHaveBeenCalledTimes(cases.length);
});

test.each(["正常完了", "未受信のまま上限", "一部受信後に上限"])(
  "JSON応答の%sを10分上限で扱い、未確定要求と受信進捗を保持する",
  async (mode) => {
    const body = await response().json();
    body.usage.total_tokens = 50;
    const bytes = new TextEncoder().encode(JSON.stringify(body));
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let signal!: AbortSignal;
    let sent!: () => void;
    const started = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const transport = vi.fn<typeof fetch>(async (_url, init) => {
      signal = init!.signal!;
      const stream = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
          if (mode !== "未受信のまま上限")
            controller.enqueue(bytes.slice(0, 10));
          signal.addEventListener(
            "abort",
            () => controller.error(signal.reason),
            { once: true },
          );
        },
      });
      sent();
      return new Response(stream, {
        headers: {
          "content-type": "application/json",
          "request-id": "req-212",
        },
      });
    });
    const client = createCountedClient(
      databases.postgres,
      {
        ...environment(),
        LLM_MODEL: "meta/muse-ember",
        OPENROUTER_API_KEY: "unused",
      },
      transport,
    );
    await client.ledger.setup();
    const id = randomUUID();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const completion = client.complete(id, "deadline-probe", []);
    void completion.catch(() => {});
    try {
      await started;
      await vi.advanceTimersByTimeAsync(200_000);
      expect(signal.aborted).toBe(false);
      if (mode === "正常完了") {
        controller.enqueue(bytes.slice(10));
        controller.close();
        await expect(completion).resolves.toHaveProperty(
          "content",
          '{"connected":true}',
        );
        expect((await client.ledger.summary()).unsettled).toBe(0);
        await client.complete(id, "deadline-probe", []);
        expect(transport).toHaveBeenCalledTimes(1);
      } else {
        if (mode === "一部受信後に上限")
          controller.enqueue(bytes.slice(10, 20));
        await vi.advanceTimersByTimeAsync(400_000);
        await expect(completion).rejects.toThrow("待機上限");
        const before = (
          await databases.postgres.query("SELECT * FROM llm_call WHERE id=$1", [
            id,
          ])
        ).rows[0];
        expect(before).toMatchObject({
          state: "pending",
          delivery: "unknown",
          charged_nano: null,
          response: {
            diagnostic: {
              timeoutKind: "total",
              receivedChunks: mode === "未受信のまま上限" ? 0 : 2,
            },
          },
        });
        expect(Number(before.reserved_nano)).toBeGreaterThan(0);
        await expect(
          client.complete(id, "deadline-probe", []),
        ).rejects.toBeInstanceOf(BudgetUnavailable);
        expect(transport).toHaveBeenCalledTimes(1);
        transport.mockResolvedValueOnce(Response.json(body));
        await expect(
          client.complete(randomUUID(), "deadline-probe", []),
        ).resolves.toHaveProperty("content", '{"connected":true}');
        expect(
          (
            await databases.postgres.query(
              "SELECT * FROM llm_call WHERE id=$1",
              [id],
            )
          ).rows[0],
        ).toEqual(before);
      }
    } finally {
      if (signal && !signal.aborted)
        controller.error(new Error("test finished"));
      await completion.catch(() => {});
      vi.useRealTimers();
    }
  },
);

test.each(["missing", "missing-envelope", "json", "schema", "envelope"])(
  "形式エラー%sを保存し、上位モデルへ引き継いで再送を重複させない",
  async (fault) => {
    const models: string[] = [];
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) => {
        const request = JSON.parse(String(init?.body));
        models.push(request.model);
        const fail = fault.startsWith("missing")
          ? models.length === 1
          : models.length <= 3;
        if (fault === "missing-envelope" && fail)
          return Response.json({ id: randomUUID(), model: request.model });
        return Response.json({
          id: randomUUID(),
          model: request.model,
          choices: [
            {
              finish_reason: "stop",
              message: fail
                ? fault === "missing"
                  ? {}
                  : {
                      content:
                        fault === "schema"
                          ? '{"wrong":true}'
                          : fault === "envelope"
                            ? '{"concluded":false,"narrative":"本文"}'
                            : "INVALID JSON",
                    }
                : { content: '{"connected":true}' },
            },
          ],
          ...(fault === "envelope" && fail
            ? {}
            : {
                usage: {
                  prompt_tokens: 30,
                  completion_tokens: 20,
                  total_tokens: 50,
                },
              }),
        });
      });
    const client = createCountedClient(
      databases.postgres,
      {
        ...environment(),
        LLM_PROVIDER: "deepseek",
        LLM_MODEL: "deepseek-flash",
        LLM_RESOLUTION_PROVIDER: "openai",
        LLM_RESOLUTION_API: "chat-completions",
        LLM_RESOLUTION_MODEL: "gpt-6-luna",
        OPENAI_API_KEY: "unused",
      },
      transport,
    );
    await client.ledger.setup();
    const id = randomUUID(),
      messages = [
        { role: "user" as const, content: "指定のJSONで返してください" },
      ];
    const validate = (content: string) =>
      z.object({ connected: z.boolean() }).parse(JSON.parse(content));
    const result = await client.complete(
      id,
      "scene-result",
      messages,
      undefined,
      undefined,
      0,
      validate,
    );
    expect(JSON.parse(result.content)).toEqual({ connected: true });
    if (fault === "envelope")
      expect(result.formatHistory).toEqual(
        Array(3).fill('{"concluded":false,"narrative":"本文"}'),
      );
    expect(models).toEqual(
      fault.startsWith("missing")
        ? ["deepseek-flash", "gpt-6-luna"]
        : ["deepseek-flash", "deepseek-flash", "deepseek-flash", "gpt-6-luna"],
    );
    expect(
      await client.complete(
        id,
        "scene-result",
        messages,
        undefined,
        undefined,
        0,
        validate,
      ),
    ).toEqual(result);
    expect(transport).toHaveBeenCalledTimes(models.length);
    const saved = (
      await databases.postgres.query(
        "SELECT state,response FROM llm_call WHERE id=$1",
        [id],
      )
    ).rows[0];
    expect(saved.state).toBe(
      fault.includes("envelope") ? "pending" : "complete",
    );
    if (fault === "missing")
      expect(saved.response.rawResponse.choices[0].message).toEqual({});
    else if (fault.includes("envelope"))
      expect(saved.response.diagnostic.type).toBe("format");
    else
      expect(saved.response.content).toBe(
        fault === "schema" ? '{"wrong":true}' : "INVALID JSON",
      );
  },
);

test("OpenAI Responsesへ同じ記録を一度だけ送り、旧保存要求は再送せず再利用する", async () => {
  const config = {
    ...environment(),
    LLM_PROVIDER: "openai",
    LLM_MODEL: "gpt-6.1-terra",
    LLM_API: "responses",
    OPENAI_API_KEY: "unused",
  };
  const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      id: randomUUID(),
      model: config.LLM_MODEL,
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: '{"connected":true}' }],
        },
      ],
      usage: { input_tokens: 20, output_tokens: 3 },
    }),
  );
  const client = createCountedClient(databases.postgres, config, transport);
  await client.ledger.setup();
  const edge = {
    id: randomUUID(),
    kind: "see",
    source: randomUUID(),
    target: randomUUID(),
    text: "受容した範囲を限定した長い記述。".repeat(100),
    period: { from: 1, until: 4 },
  };
  const original = {
    initialContext: [
      { observations: [{ edge, sourceChanged: false, timeAdvanced: true }] },
      { history: [edge] },
    ],
    request: { at: 5 },
  };
  const messages = [
    { role: "system" as const, content: "JSONで返す" },
    {
      role: "user" as const,
      content: JSON.stringify({
        ...original,
        responseSchema: z.toJSONSchema(
          z.object({ connected: z.boolean() }).strict(),
        ),
      }),
    },
  ];
  const id = randomUUID(),
    completion = await client.complete(id, "scene-background", messages);
  const request = JSON.parse(String(transport.mock.calls[0]![1]!.body));
  const user = request.input.find((m: { role: string }) => m.role === "user");
  const packet = JSON.parse(
    Array.isArray(user.content)
      ? user.content.map((b: { text: string }) => b.text).join("")
      : user.content,
  );
  const { records, ...context } = packet;
  expect(expandPrompt(context, records)).toEqual(original);
  expect(
    Object.values(records).filter(
      (v: unknown) =>
        v && typeof v === "object" && "id" in v && v.id === edge.id,
    ),
  ).toHaveLength(1);
  const frozen = (await client.ledger.input(id)) as {
    request: Record<string, unknown>;
    sourceMessages: typeof messages;
  };
  const old = {
    ...frozen,
    request: {
      ...frozen.request,
      input: messages,
    },
  };
  await databases.postgres.query(
    "UPDATE llm_call SET request=$2,hash=$3 WHERE id=$1",
    [id, old, createHash("sha256").update(canonical(old)).digest("hex")],
  );
  const calls = transport.mock.calls.length;
  expect(
    await createCountedClient(databases.postgres, config, transport).complete(
      id,
      "scene-background",
      messages,
    ),
  ).toEqual(completion);
  expect(transport).toHaveBeenCalledTimes(calls);
  expect(await client.ledger.input(id)).toEqual(old);
  const actionInput = {
    background: { synopsis: "背景" },
    sceneHistory: [],
    request: { at: 5 },
    responseSchema: z.toJSONSchema(
      z.object({ connected: z.boolean() }).strict(),
    ),
  };
  await client.complete(randomUUID(), "scene-resolve", [
    { role: "system", content: "JSONで返す" },
    { role: "user", content: JSON.stringify(actionInput) },
  ]);
  const actionRequest = JSON.parse(
    String(transport.mock.calls.at(-1)![1]!.body),
  );
  const actionUser = actionRequest.input.find(
    (m: { role: string }) => m.role === "user",
  );
  expect(
    JSON.parse(
      actionUser.content.map((b: { text: string }) => b.text).join(""),
    ),
  ).toEqual(actionInput);
});

test.each([
  "scene-result",
  "scene-intent",
  "scene-background",
  "scene-resolve",
  "initial-generation",
])(
  "%sの構造化出力と参照を復元し、設定変更・再開でも凍結した入力と料金を再利用する",
  async (role) => {
    const actor = randomUUID();
    const schema = z
      .object({
        decisions: z.record(z.uuid(), z.enum(["pending", "finished"])),
      })
      .strict();
    const config = {
      ...environment(),
      LLM_MODEL: "claude-sonnet-5-5",
      ANTHROPIC_API_KEY: "unused",
      LLM_CONTEXT_TOKENS: "1000000",
      LLM_INPUT_USD_PER_MILLION: "2",
      LLM_CACHED_INPUT_USD_PER_MILLION: "0.1",
      LLM_OUTPUT_USD_PER_MILLION: "10",
    };
    const transport = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            id: "structured",
            model: "claude-sonnet-5-5",
            stop_reason: "end_turn",
            content: [
              {
                type: "text",
                text:
                  role === "initial-generation"
                    ? "```json\n" +
                      JSON.stringify({ decisions: { [actor]: "pending" } }) +
                      "\n```"
                    : JSON.stringify({ decisions: { [actor]: "pending" } }),
              },
            ],
            usage: {
              input_tokens: 10,
              cache_creation_input_tokens: 20,
              cache_read_input_tokens: 30,
              output_tokens: 5,
            },
          }),
        ),
    );
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const messages = [
      { role: "system" as const, content: "固定の指示" },
      {
        role: "user" as const,
        content: JSON.stringify({
          background: { synopsis: "背景" },
          sceneHistory: [],
          request: {
            at: 1,
            actorId: actor,
            intentions: [
              { actorId: actor, actionText: "返答を待つ", continuing: true },
            ],
          },
          responseSchema: z.toJSONSchema(schema, { io: "input" }),
        }),
      },
    ];
    const id = randomUUID(),
      result = await client.complete(id, role, messages);
    expect(schema.parse(JSON.parse(result.content))).toEqual({
      decisions: { [actor]: "pending" },
    });
    const request = JSON.parse(String(transport.mock.calls[0]![1]!.body));
    expect(await client.ledger.input(id)).toMatchObject({
      sourceMessages: messages,
    });
    if (
      ["scene-background", "scene-intent", "initial-generation"].includes(role)
    )
      expect(request.output_config.format).toBeUndefined();
    else
      expect(
        request.output_config.format.schema.properties.decisions.type,
      ).toBe("object");
    expect(request.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(
      request.messages[0].content.find((b: { text: string }) =>
        b.text.includes("background"),
      ).cache_control,
    ).toBeDefined();
    expect(request.messages[0].content.at(-1).cache_control).toBeUndefined();
    const reopened = createCountedClient(
      databases.postgres,
      { ...config, LLM_MODEL: "claude-haiku-5-5" },
      transport,
    );
    expect(await reopened.complete(id, role, messages)).toEqual(result);
    expect(transport).toHaveBeenCalledTimes(1);
    await expect(
      reopened.complete(id, role, [{ role: "user", content: "別の入力" }]),
    ).rejects.toThrow("異なる要求");
    const summary = await client.ledger.summary();
    expect(summary.upperCostUsd).toBeCloseTo(0.000123, 9);
    const pending = createCountedClient(
      databases.postgres,
      config,
      vi.fn<typeof fetch>().mockRejectedValue(new Error("response lost")),
    );
    const pendingId = randomUUID();
    await expect(pending.complete(pendingId, role, messages)).rejects.toThrow(
      "response lost",
    );
    await expect(reopened.complete(pendingId, role, messages)).rejects.toThrow(
      "自動では再送",
    );
    expect(transport).toHaveBeenCalledTimes(1);
  },
);
beforeAll(() => databases.verify());

const localContextError =
  "This model's maximum context length is 65536 tokens. However, you requested 1536 output tokens and your prompt contains at least 64500 input tokens.";
const localContextResponse = () =>
  Response.json(
    {
      error: {
        message: localContextError,
        param: "input_tokens",
        type: "BadRequestError",
      },
    },
    { status: 400 },
  );

test("同一世界・人物の担当NPC判断だけを指定された接続先に送り、確定済みの応答を再利用する", async () => {
  const npc = { world_id: randomUUID(), actor_id: randomUUID() };
  const routed = {
    baseUrl: "http://resident-gateway/v1",
    apiKey: "agent-test-key",
    models: { [`${npc.world_id}/${npc.actor_id}`]: "openclaw/resident" },
  };
  const config = {
    ...environment(),
    LLM_NPC_BASE_URL: "http://ordinary.test/v1",
    LLM_NPC_API_KEY: "ordinary-test-key",
    LLM_NPC_MODEL: "ordinary",
    LLM_NPC_ACTOR_ROUTING: JSON.stringify(routed),
  };
  const requests: string[] = [];
  const client = new LlmClient(
    databases.postgres,
    config,
    async (url, init) => {
      const { model } = JSON.parse(String(init!.body));
      const isResident = model === "openclaw/resident";
      expect(String(url)).toBe(
        (isResident ? routed.baseUrl : config.LLM_NPC_BASE_URL) +
          "/chat/completions",
      );
      expect(new Headers(init!.headers).get("authorization")).toBe(
        "Bearer " + (isResident ? routed.apiKey : config.LLM_NPC_API_KEY),
      );
      requests.push(model);
      return Response.json({
        id: randomUUID(),
        model,
        choices: [
          { finish_reason: "stop", message: { content: '{"ok":true}' } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
      });
    },
  );
  await client.ledger.setup();
  const ask = (id: string, actor?: typeof npc) =>
    client.complete(
      id,
      "world-server-npc",
      [{ role: "user", content: "JSONで答える" }],
      "default",
      "default",
      0,
      undefined,
      false,
      actor,
    );
  const id = randomUUID();
  await ask(id, npc);
  await ask(id, npc);
  await ask(randomUUID(), { ...npc, world_id: randomUUID() });
  await ask(randomUUID(), { ...npc, actor_id: randomUUID() });
  await ask(randomUUID());
  expect(requests).toEqual([
    "openclaw/resident",
    "ordinary",
    "ordinary",
    "ordinary",
  ]);
});

test.each(["http", "disconnect", "stream", "context", "silence"])(
  "ローカルNPCの%s障害を精算し、同じ判断には一度だけMuse Emberを使う",
  async (failure) => {
    if (failure === "silence")
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const config = {
      ...environment(),
      LLM_NPC_MODEL: "local-test",
      LLM_NPC_BASE_URL: "http://spark.test/v1",
      LLM_NPC_API_KEY: "local-only",
      LLM_NPC_FALLBACK_MODEL: "meta/muse-ember",
      OPENROUTER_API_KEY: "cloud-only",
    };
    let offline = true;
    const aborted: boolean[] = [];
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const request = JSON.parse(String(init!.body));
      const key = new Headers(init!.headers).get("authorization");
      if (request.model === config.LLM_NPC_MODEL) {
        expect(String(url)).toBe(config.LLM_NPC_BASE_URL + "/chat/completions");
        expect(key).toBe("Bearer local-only");
        if (offline) {
          if (failure === "context") return localContextResponse();
          if (failure === "http") return new Response(null, { status: 503 });
          if (failure === "silence") {
            const signal = init!.signal!;
            for (const ms of [59_999, 1]) {
              vi.advanceTimersByTime(ms);
              aborted.push(signal.aborted);
            }
          }
          if (failure === "stream")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(new Error("connection reset"));
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          throw new TypeError("connection refused");
        }
      } else if (request.model === config.LLM_NPC_FALLBACK_MODEL) {
        expect(String(url)).toBe(
          "https://openrouter.ai/api/v1/chat/completions",
        );
        expect(key).toBe("Bearer cloud-only");
      } else {
        expect(request.model).toBe("deepseek-flash");
        expect(key).toBe("Bearer unused");
      }
      return Response.json({
        id: randomUUID(),
        model: request.model,
        choices: [
          { finish_reason: "stop", message: { content: '{"ok":true}' } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
      });
    });
    const client = new LlmClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const ask = (id: string, role = "world-server-npc") =>
      client.complete(id, role, [{ role: "user", content: "JSONで答える" }]);
    const id = randomUUID();
    expect((await ask(id)).model).toBe(config.LLM_NPC_FALLBACK_MODEL);
    expect(aborted).toEqual(failure === "silence" ? [false, true] : []);
    const calls = await databases.postgres.query(
      "SELECT request->'request'->>'model' AS model, charged_nano, response FROM llm_call WHERE budget_id=$1 ORDER BY charged_nano",
      [config.LLM_BUDGET_ID],
    );
    expect(calls.rows.map((r) => [r.model, Number(r.charged_nano)])).toEqual([
      ["local-test", 0],
      ["meta/muse-ember", 2500],
    ]);
    if (failure === "context")
      expect(calls.rows[0]?.response).toMatchObject({
        rejection: "local-npc-unavailable",
        diagnostic: { httpStatus: 400, message: localContextError },
      });
    offline = false;
    expect((await ask(id)).model).toBe(config.LLM_NPC_FALLBACK_MODEL);
    expect(transport).toHaveBeenCalledTimes(2);
    expect((await ask(randomUUID())).model).toBe("local-test");
    expect((await ask(randomUUID(), "world-test")).model).toBe(
      "deepseek-flash",
    );
  },
);

test.each([false, true])(
  "HaikuのHTTPエラーは0で精算してMuse Emberへ切り替える（Google Vertex固定=%s）",
  async (vertexOnly) => {
    const config = {
      ...environment(),
      LLM_NPC_MODEL: "claude-haiku-5-5",
      LLM_NPC_BASE_URL: "",
      LLM_NPC_FALLBACK_MODEL: "meta/muse-ember",
      LLM_NPC_OPENROUTER_VERTEX_ONLY: String(vertexOnly),
      LLM_NPC_REASONING_EFFORT: "medium",
      ANTHROPIC_API_KEY: "claude-only",
      OPENROUTER_API_KEY: "cloud-only",
    };
    const efforts: unknown[] = [];
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).startsWith("https://api.anthropic.com/")) {
        expect(new Headers(init!.headers).get("x-api-key")).toBe("claude-only");
        if (String(url).endsWith("/count_tokens"))
          return Response.json({ input_tokens: 10 });
        efforts.push(JSON.parse(String(init!.body)).output_config.effort);
        return new Response(null, { status: 529 });
      }
      expect(String(url)).toBe("https://openrouter.ai/api/v1/chat/completions");
      const { model, reasoning, provider } = JSON.parse(String(init!.body));
      expect(provider).toEqual({
        require_parameters: true,
        ...(vertexOnly && {
          order: ["google-vertex/global"],
          allow_fallbacks: false,
        }),
      });
      efforts.push(reasoning.effort);
      return Response.json({
        id: randomUUID(),
        model,
        choices: [
          { finish_reason: "stop", message: { content: '{"ok":true}' } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
      });
    });
    const client = new LlmClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const reply = await client.complete(randomUUID(), "world-server-npc", [
      { role: "user", content: "JSONで答える" },
    ]);
    expect(reply.model).toBe("meta/muse-ember");
    // 担当NPCの判断は、専用モデルでも切り替え先でも指定した推論量で送る。
    expect(efforts).toEqual(["medium", "medium"]);
    const calls = await databases.postgres.query(
      "SELECT request->'request'->>'model' AS model, charged_nano, response->>'rejection' AS rejection FROM llm_call WHERE budget_id=$1 ORDER BY charged_nano",
      [config.LLM_BUDGET_ID],
    );
    expect(
      calls.rows.map((r) => [r.model, Number(r.charged_nano), r.rejection]),
    ).toEqual([
      ["claude-haiku-5-5", 0, "local-npc-unavailable"],
      ["meta/muse-ember", 2500, null],
    ]);
  },
);

test.each([
  ["world-server-npc", "low", "claude-haiku-5-5", "gestaloka-world-server-npc"],
  [
    "world-creation-dice",
    "medium",
    "gpt-6.1-terra",
    "gestaloka-world-creation-dice",
  ],
  [
    "world-explore-dice",
    "medium",
    "gpt-6.1-terra",
    "gestaloka-world-explore-dice",
  ],
  [
    "world-opposition-dice",
    "medium",
    "gpt-6.1-terra",
    "gestaloka-world-opposition-dice",
  ],
] as const)(
  "Meta直結の%sは推論量%sで呼び、HTTP 429なら%sへ一度切り替える",
  async (role, effort, fallback, cacheKey) => {
    const config = {
      ...environment(),
      LLM_CREATION_DICE_MODEL: "muse-ember-1.1",
      ...(role === "world-explore-dice" || role === "world-opposition-dice"
        ? { LLM_DICE_PRIMARY_MODEL: "muse-ember-1.1" }
        : {}),
      LLM_DICE_MODEL: "gpt-6.1-terra",
      LLM_RESOLUTION_MODEL:
        role === "world-creation-dice" ? "gpt-6.1-terra" : "gpt-6.1-sol",
      LLM_DICE_REASONING_EFFORT: "medium",
      LLM_NPC_PRIMARY_MODEL: "muse-ember-1.1",
      LLM_NPC_MODEL: "claude-haiku-5-5",
      LLM_NPC_REASONING_EFFORT: "medium",
      LLM_NPC_FALLBACK_MODEL: "meta/muse-ember",
      LLM_NPC_OPENROUTER_VERTEX_ONLY: "true",
      META_API_KEY: "meta-fixture",
      OPENAI_API_KEY: "openai-fixture",
      ANTHROPIC_API_KEY: "anthropic-fixture",
    };
    const peer = randomUUID();
    const memoText = "受け渡した品の控えは受付に置いてある。".repeat(12);
    const npcInput = JSON.stringify({
      premise: "街",
      actorId: randomUUID(),
      history: [{ text: memoText, source: peer }],
      memos: [{ text: memoText, source: peer }],
      availableOperations: npcOperations(
        [peer],
        false,
        undefined,
        undefined,
        undefined,
        [],
        false,
        [peer],
      ).availableOperations,
      status: { characters: [{ actorId: peer, name: "ベル" }] },
      normalPassTo: peer,
    });
    const decision = {
      decision: {
        choice: "hand_over",
        args: { itemLabel: "札", count: 1, text: null },
      },
      workJson: null,
    };
    const checkSchema = (schema: z.core.JSONSchema.JSONSchema) => {
      const grammar = z.fromJSONSchema(schema);
      expect(grammar.safeParse(decision).success).toBe(true);
      expect(
        grammar.safeParse({
          ...decision,
          decision: { ...decision.decision, choice: "hand_over:p999" },
        }).success,
      ).toBe(false);
    };
    let unavailable = false;
    const requested: string[] = [];
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      const endpoint = String(url);
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body));
      if (endpoint.endsWith("/count_tokens"))
        return Response.json({ input_tokens: 10 });
      if (endpoint.endsWith("/input_tokens"))
        return Response.json({ input_tokens: 10 });
      requested.push(body.model);
      if (endpoint === "https://api.meta.ai/v1/chat/completions") {
        expect(headers.get("authorization")).toBe("Bearer meta-fixture");
        expect(body.reasoning_effort).toBe(effort);
        if (role === "world-server-npc") {
          expect(body.response_format.type).toBe("json_schema");
          expect(body.response_format.json_schema.strict).toBe(true);
          checkSchema(body.response_format.json_schema.schema);
          expect(
            Object.keys(JSON.parse(body.messages[1].content)).slice(0, 5),
          ).toEqual([
            "premise",
            "inputEncoding",
            "actorId",
            "memos",
            "history",
          ]);
        }
        expect(body.prompt_cache_key).toBe(cacheKey);
        if (unavailable) return new Response(null, { status: 429 });
        return Response.json({
          id: randomUUID(),
          model: body.model,
          choices: [
            {
              finish_reason: "stop",
              message: {
                content:
                  role === "world-server-npc"
                    ? JSON.stringify(decision)
                    : '{"ok":true}',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
        });
      }
      expect(body.model).toBe(fallback);
      expect(body.prompt_cache_key).toBeUndefined();
      if (role === "world-server-npc") {
        expect(endpoint).toBe("https://api.anthropic.com/v1/messages");
        expect(headers.get("x-api-key")).toBe("anthropic-fixture");
        expect(body.output_config.effort).toBe("medium");
        checkSchema(body.output_config.format.schema);
        const events = [
          {
            type: "message_start",
            message: {
              id: "msg",
              model: body.model,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 10, output_tokens: 1 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: JSON.stringify(decision) },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 3 },
          },
          { type: "message_stop" },
        ];
        return new Response(
          events
            .map(
              (event) =>
                `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
            )
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      expect(endpoint).toBe("https://api.openai.com/v1/responses");
      expect(headers.get("authorization")).toBe("Bearer openai-fixture");
      expect(body.reasoning.effort).toBe("medium");
      return Response.json({
        id: randomUUID(),
        model: body.model,
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: '{"ok":true}' }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 3 },
      });
    });
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const turnInput =
      role === "world-server-npc"
        ? { role: "user" as const, content: npcInput, [stablePrefix]: 0 }
        : { role: "user" as const, content: '{"text":"木片を加工する"}' };
    const run = (id: string) =>
      client.complete(
        id,
        role,
        [{ role: "system", content: "JSONで答える" }, turnInput],
        role === "world-server-npc" ? "default" : "resolution",
      );
    const firstId = randomUUID();
    expect((await run(firstId)).model).toBe("muse-ember-1.1");
    const { rows } = await databases.postgres.query(
      "SELECT request #>> '{request,prompt_cache_key}' AS key FROM llm_call WHERE id=$1",
      [firstId],
    );
    expect(rows).toEqual([{ key: cacheKey }]);
    unavailable = true;
    const id = randomUUID();
    const reply = await run(id);
    expect(reply.model).toBe(fallback);
    if (role === "world-server-npc")
      expect(JSON.parse(reply.content)).toEqual({
        operation: "hand_over",
        args: { to: peer, itemLabel: "札", count: 1 },
      });
    expect(await run(id)).toEqual(reply);
    expect(requested).toEqual(["muse-ember-1.1", "muse-ember-1.1", fallback]);
    if (role === "world-creation-dice") {
      await client.complete(
        randomUUID(),
        "world-explore-dice",
        [
          { role: "system", content: "JSONで答える" },
          { role: "user", content: '{"text":"地形を調べる"}' },
        ],
        "dice",
      );
      expect(requested.at(-1)).toBe("gpt-6.1-terra");
    }
    if (role === "world-explore-dice") {
      unavailable = false;
      const result = await client.complete(
        randomUUID(),
        "world-stealth-dice",
        [{ role: "user", content: '{"text":"気づかれずに移動する"}' }],
        "dice",
      );
      expect(result.model).toBe("gpt-6.1-terra");
    }
  },
);

test("担当NPCの順番待ちが上限を超えた判断は、専用モデルを待たずに切り替え先へ送る", async () => {
  const config = {
    ...environment(),
    LLM_NPC_MODEL: "local-test",
    LLM_NPC_BASE_URL: "http://spark.test/v1",
    LLM_NPC_API_KEY: "local-only",
    LLM_NPC_FALLBACK_MODEL: "meta/muse-ember",
    LLM_NPC_MAX_WAIT_SECONDS: "30",
    OPENROUTER_API_KEY: "cloud-only",
  };
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(String(init!.body));
    return Response.json({
      id: randomUUID(),
      model: request.model,
      choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    });
  });
  const ask = (
    client: LlmClient,
    waited?: number,
    role = "world-server-npc",
  ) => {
    const call = () =>
      client.complete(randomUUID(), role, [
        { role: "user", content: "JSONで答える" },
      ]);
    return waited === undefined ? call() : npcWait.run(waited, call);
  };
  const client = new LlmClient(databases.postgres, config, transport);
  await client.ledger.setup();
  expect((await ask(client, 31)).model).toBe("meta/muse-ember");
  expect(transport).toHaveBeenCalledTimes(1);
  expect((await ask(client, 30)).model).toBe("local-test");
  expect((await ask(client)).model).toBe("local-test");
  expect((await ask(client, 31, "world-test")).model).toBe("deepseek-flash");
  // 出現個体の行動選択は、専用モデルがあっても下位モデルへ送る。
  expect((await ask(client, undefined, "world-instant-npc")).model).toBe(
    "deepseek-flash",
  );
  // 上限を設定しなければ、どれだけ待っても専用モデルを使う。
  const waiting = new LlmClient(
    databases.postgres,
    { ...config, LLM_NPC_MAX_WAIT_SECONDS: "" },
    transport,
  );
  expect((await ask(waiting, 3600)).model).toBe("local-test");
});

test.each([
  [
    "順番待ちが上限を超えた判断は切り替え先",
    "local-test",
    "http://spark.test/v1",
    "claude-haiku-5-5",
    31,
  ],
  ["接続先のない専用モデル", "claude-haiku-5-5", "", "meta/muse-ember", 0],
])(
  "担当NPCの%sを、モデル名から決まるプロバイダーへ直接送り、出力上限で切れた応答を出し直して精算する",
  async (_, local, baseUrl, fallback, waited) => {
    const config = {
      ...environment(),
      LLM_NPC_MODEL: local,
      LLM_NPC_BASE_URL: baseUrl,
      LLM_NPC_FALLBACK_MODEL: fallback,
      LLM_NPC_MAX_WAIT_SECONDS: "30",
      ANTHROPIC_API_KEY: "claude-only",
    };
    const frame = (event: unknown) => `data: ${JSON.stringify(event)}\r\n\r\n`;
    const sent: unknown[] = [];
    const transport = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toMatch(
        /^https:\/\/api\.anthropic\.com\/v1\/messages/,
      );
      expect(new Headers(init!.headers).get("x-api-key")).toBe("claude-only");
      if (String(url).endsWith("/count_tokens"))
        return Response.json({ input_tokens: 10 });
      const { model, max_tokens, messages } = JSON.parse(String(init!.body));
      expect(max_tokens).toBe(8192);
      sent.push(messages);
      // 1回目は推論で上限を使い、本文が途中で切れる。
      const cut = sent.length === 1;
      return new Response(
        [
          {
            type: "message_start",
            message: {
              id: "msg",
              model,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 10, output_tokens: 1 },
            },
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: cut ? '```json\n{"ok":' : '{"ok":true}',
            },
          },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: cut ? "max_tokens" : "end_turn" },
            usage: { output_tokens: 3 },
          },
          { type: "message_stop" },
        ]
          .map(frame)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    const client = new LlmClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const reply = await npcWait.run(waited, () =>
      client.complete(
        randomUUID(),
        "world-server-npc",
        [{ role: "user", content: "JSONで答える" }],
        "default",
        "default",
        0,
        undefined,
        true,
      ),
    );
    expect(reply.model).toBe("claude-haiku-5-5");
    expect(reply.content).toBe('{"ok":true}');
    // 出し直しは、切れた応答に、途中で切れた理由を添えて送る。
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain(
      "出力上限に達して応答が途中で切れました",
    );
    const { rows } = await databases.postgres.query(
      "SELECT charged_nano FROM llm_call WHERE budget_id=$1",
      [config.LLM_BUDGET_ID],
    );
    // Haiku 5.5の単価: 入力10トークン×100 + 出力3トークン×500 を2回
    expect(rows.map((r) => Number(r.charged_nano))).toEqual([2500, 2500]);
  },
);

test("切り替え先がなければ専用モデルの入力長超過を0で精算し、60秒を過ぎても待ち、受信断は未確定で残す", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const config = {
    ...environment(),
    LLM_NPC_MODEL: "local-test",
    LLM_NPC_BASE_URL: "http://spark.test/v1",
    LLM_NPC_API_KEY: "local-only",
    LLM_NPC_FALLBACK_MODEL: "",
  };
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async () => localContextResponse())
    .mockImplementationOnce(async (_url, init) => {
      vi.advanceTimersByTime(60_000);
      init!.signal!.throwIfAborted();
      throw new TypeError("connection reset");
    });
  const client = new LlmClient(databases.postgres, config, transport);
  await client.ledger.setup();
  const ask = (id: string) =>
    client.complete(id, "world-server-npc", [
      { role: "user", content: "JSONで答える" },
    ]);
  const rejected = randomUUID();
  await expect(ask(rejected)).rejects.toThrow("コンテキスト上限");
  await expect(ask(rejected)).rejects.toThrow("コンテキスト上限");
  const interrupted = randomUUID();
  await expect(ask(interrupted)).rejects.toThrow("connection reset");
  expect(transport).toHaveBeenCalledTimes(2);
  const { rows } = await databases.postgres.query(
    "SELECT id, state, delivery, charged_nano, response FROM llm_call WHERE budget_id=$1",
    [config.LLM_BUDGET_ID],
  );
  expect(rows.find((row) => row.id === rejected)).toMatchObject({
    state: "complete",
    charged_nano: "0",
    response: {
      httpStatus: 400,
      rejection: "local-npc-unavailable",
      diagnostic: { httpStatus: 400, message: localContextError },
    },
  });
  expect(rows.find((row) => row.id === interrupted)).toMatchObject({
    state: "pending",
    delivery: "unknown",
    charged_nano: null,
  });
});

test.each([
  "complete",
  "disconnect",
  "error",
  "missing-usage",
  "malformed-usage",
])(
  "Anthropicストリームの%sを区別し、実使用量だけ精算して再送しない",
  async (ending) => {
    const frame = (event: unknown) => `data: ${JSON.stringify(event)}\r\n\r\n`;
    const start = {
      type: "message_start",
      message: {
        id: "msg_stream",
        model: "claude-sonnet-5-5",
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: 10,
          output_tokens: 1,
          cache_read_input_tokens: 30,
          cache_creation_input_tokens: 20,
          ...(ending === "malformed-usage"
            ? { output_tokens: "PRIVATE_THINKING" }
            : {}),
        },
      },
    };
    const wire = [
      start,
      { type: "ping" },
      { type: "future_event" },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "PRIVATE_THINKING" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "PRIVATE_THINKING" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 1,
        delta: { type: "text_delta", text: '{"挨拶":"こんにちは"}' },
      },
      { type: "content_block_stop", index: 1 },
      ...(ending === "disconnect"
        ? []
        : ending === "error"
          ? [{ type: "error", error: { type: "overloaded_error" } }]
          : [
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn" },
                ...(ending === "missing-usage"
                  ? {}
                  : { usage: { output_tokens: 5 } }),
              },
              { type: "message_stop" },
            ]),
    ]
      .map(frame)
      .join("");
    const bytes = new TextEncoder().encode(wire);
    const transport = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < bytes.length; i += 7)
                controller.enqueue(bytes.slice(i, i + 7));
              controller.close();
            },
          }),
          {
            headers: {
              "content-type": "text/event-stream",
              "request-id": "req_stream",
            },
          },
        ),
    );
    const client = createCountedClient(
      databases.postgres,
      {
        ...environment(),
        LLM_MODEL: "claude-sonnet-5-5",
        ANTHROPIC_API_KEY: "unused",
        LLM_CONTEXT_TOKENS: "1000000",
        LLM_INPUT_USD_PER_MILLION: "2",
        LLM_CACHED_INPUT_USD_PER_MILLION: "0.1",
        LLM_OUTPUT_USD_PER_MILLION: "10",
      },
      transport,
    );
    await client.ledger.setup();
    const id = randomUUID(),
      messages = [{ role: "user" as const, content: "挨拶" }];
    if (ending === "complete") {
      const result = await client.complete(id, "stream-test", messages);
      expect(result).toMatchObject({
        content: '{"挨拶":"こんにちは"}',
        finishReason: "stop",
        usage: {
          prompt_tokens: 60,
          completion_tokens: 5,
          prompt_cache_hit_tokens: 30,
          prompt_cache_miss_tokens: 30,
        },
      });
      expect(await client.complete(id, "stream-test", messages)).toEqual(
        result,
      );
      expect((await client.ledger.summary()).upperCostUsd).toBeCloseTo(
        0.000123,
        9,
      );
    } else {
      await expect(
        client.complete(id, "stream-test", messages),
      ).rejects.toThrow("予約枠");
      await expect(
        client.complete(id, "stream-test", messages),
      ).rejects.toThrow("自動では再送");
      expect((await client.ledger.summary()).unsettled).toBe(1);
    }
    expect(transport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(transport.mock.calls[0]![1]!.body)).stream).toBe(
      true,
    );
    const saved = await databases.postgres.query(
      "SELECT response FROM llm_call WHERE id=$1",
      [id],
    );
    expect(JSON.stringify(saved.rows)).not.toContain("PRIVATE_THINKING");
    if (ending === "malformed-usage")
      expect(saved.rows[0].response).toMatchObject({
        diagnostic: {
          requestId: "req_stream",
          errorName: "ZodError",
          issues: [
            {
              code: "invalid_type",
              path: ["message", "usage", "output_tokens"],
            },
          ],
        },
      });
  },
);

test.each(["stop", "length"])(
  "本文が欠落しても使用量と終了理由（%s）を保存・精算し、再開時に再送しない",
  async (finish) => {
    const config = {
      ...environment(),
      LLM_MODEL: "gemini-3.8-flash",
      GEMINI_API_KEY: "unused",
      LLM_INPUT_USD_PER_MILLION: "2",
      LLM_CACHED_INPUT_USD_PER_MILLION: "0.1",
      LLM_OUTPUT_USD_PER_MILLION: "10",
    };
    const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({
        id: randomUUID(),
        model: config.LLM_MODEL,
        choices: [{ finish_reason: finish, message: {} }],
        usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 },
      }),
    );
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const id = randomUUID();
    await expect(client.complete(id, "scene-background", [])).rejects.toThrow(
      "本文",
    );
    expect(
      (
        await databases.postgres.query(
          "SELECT state,charged_nano,response FROM llm_call WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toMatchObject({
      state: "complete",
      charged_nano: "80000",
      response: { content: "", finishReason: finish },
    });
    expect((await client.ledger.summary()).unsettled).toBe(0);
    await expect(
      createCountedClient(databases.postgres, config, transport).complete(
        id,
        "scene-background",
        [],
      ),
    ).rejects.toThrow("本文");
    expect(transport).toHaveBeenCalledTimes(4);
  },
);

test("未完了出力はJSONとして補完せず、使用量だけ精算し再開時も自動再送しない", async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      id: "truncated",
      model: "claude-sonnet-5-5",
      stop_reason: "max_tokens",
      content: [{ type: "text", text: '{"text":"未完了' }],
      usage: { input_tokens: 20, output_tokens: 4 },
    }),
  );
  const client = createCountedClient(
    databases.postgres,
    {
      ...environment(),
      LLM_MODEL: "claude-sonnet-5-5",
      ANTHROPIC_API_KEY: "unused",
      LLM_CONTEXT_TOKENS: "10000",
      LLM_MAX_OUTPUT_TOKENS: "4",
      LLM_INPUT_USD_PER_MILLION: "2",
      LLM_CACHED_INPUT_USD_PER_MILLION: "0.1",
      LLM_OUTPUT_USD_PER_MILLION: "10",
    },
    transport,
  );
  await client.ledger.setup();
  const id = randomUUID(),
    messages = [
      {
        role: "user" as const,
        content: JSON.stringify({
          confirmed: { observations: [] },
          responseSchema: z.toJSONSchema(
            z.object({ text: z.string().min(1) }).strict(),
          ),
        }),
      },
    ];
  const first = await client.complete(id, "scene-result", messages);
  expect(first.finishReason).toBe("max_tokens");
  expect(first.content).toBe('{"text":"未完了');
  expect(await client.complete(id, "scene-result", messages)).toEqual(first);
  expect(transport).toHaveBeenCalledTimes(1);
  expect((await client.ledger.summary()).unsettled).toBe(0);
});
afterAll(async () => {
  await databases.postgres.query(
    "DELETE FROM llm_call WHERE budget_id = ANY($1)",
    [budgets],
  );
  await databases.postgres.query("DELETE FROM llm_budget WHERE id = ANY($1)", [
    budgets,
  ]);
  await databases.close();
});

test("開発用の100ドルを製品の固定上限にせず、管理者のAPI費用枠を独立に設定できる", () => {
  const model = createCountedClient(databases.postgres, {
    ...environment(),
    LLM_BUDGET_USD: "1000",
  });
  expect(model.settings.budgetUsd).toBe(1000);
});

test("使用量をピーク料金で精算し、再接続後も保存済み応答を再送なしで再利用する", async () => {
  const config = environment();
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => response());
  const client = createCountedClient(databases.postgres, config, transport);
  await client.ledger.setup();
  const id = randomUUID();
  const messages = [{ role: "user" as const, content: "JSON" }];
  const first = await client.complete(id, "probe", messages);
  const another = createCountedClient(databases.postgres, config, transport);
  expect(await another.complete(id, "probe", messages)).toEqual(first);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveProperty("reasoning_content");
  expect(await client.ledger.summary()).toMatchObject({
    limitUsd: 40,
    calls: 1,
    unsettled: 0,
    upperCostUsd: 0.00003006,
  });
  const body = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
  expect(body).toMatchObject({
    model: "deepseek-flash",
    max_tokens: 16384,
    response_format: { type: "json_object" },
  });
  await expect(
    client.complete(id, "probe", [{ role: "user", content: "different JSON" }]),
  ).rejects.toThrow("異なる要求");
});

test("複数呼出しの予約が競合しても、費用上限を超えて送信しない", async () => {
  const config = { ...environment(), LLM_BUDGET_USD: "0.34" };
  const transport = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("connection lost"));
  const a = createCountedClient(databases.postgres, config, transport);
  const b = createCountedClient(databases.postgres, config, transport);
  await a.ledger.setup();
  const results = await Promise.allSettled([
    a.complete(randomUUID(), "probe", []),
    b.complete(randomUUID(), "probe", []),
  ]);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(
    results.some(
      (result) =>
        result.status === "rejected" &&
        result.reason instanceof BudgetUnavailable,
    ),
  ).toBe(true);
  const saved = await a.ledger.summary();
  expect(saved.upperCostUsd).toBeLessThanOrEqual(0.34);
  expect(saved.unsettled).toBe(1);
});

test("応答喪失後は予約を維持し、同じ呼出しを自動再送しない", async () => {
  const config = environment();
  const transport = vi
    .fn<typeof fetch>()
    .mockRejectedValue(new Error("response lost"));
  const client = createCountedClient(databases.postgres, config, transport);
  await client.ledger.setup();
  const id = randomUUID();
  await expect(client.complete(id, "probe", [])).rejects.toThrow(
    "response lost",
  );
  const reopened = createCountedClient(databases.postgres, config, transport);
  await expect(reopened.complete(id, "probe", [])).rejects.toBeInstanceOf(
    BudgetUnavailable,
  );
  expect(transport).toHaveBeenCalledTimes(1);
  expect((await client.ledger.summary()).upperCostUsd).toBeGreaterThan(0);
  const raised = createCountedClient(
    databases.postgres,
    { ...config, LLM_BUDGET_USD: "100" },
    transport,
  );
  await expect(raised.ledger.setup()).rejects.toBeInstanceOf(BudgetUnavailable);
  const before = await client.ledger.summary();
  expect(before.limitUsd).toBe(40);
  await databases.postgres.query(
    "UPDATE llm_budget SET limit_nano=100000000000 WHERE id=$1",
    [config.LLM_BUDGET_ID],
  );
  await raised.ledger.setup();
  expect(await raised.ledger.summary()).toEqual({ ...before, limitUsd: 100 });
  await expect(raised.complete(id, "probe", [])).rejects.toBeInstanceOf(
    BudgetUnavailable,
  );
  expect(transport).toHaveBeenCalledTimes(1);
});

const geminiQuota = {
  error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota exceeded" },
};
test.each([
  {
    name: "Geminiの429拒否",
    model: "gemini-3.8-flash",
    status: 429,
    raw: geminiQuota,
  },
  {
    name: "Geminiの429拒否（配列）",
    model: "gemini-3.8-flash",
    status: 429,
    raw: [geminiQuota],
  },
  {
    name: "OpenAIの過負荷による503",
    model: "gpt-6-luna",
    status: 503,
    raw: {
      error: {
        code: "server_is_overloaded",
        message: "Our servers are currently overloaded.",
        param: null,
        type: "service_unavailable_error",
      },
    },
  },
])(
  "$name: 拒否を保存し、新しい要求で再開できる",
  async ({ model, status, raw }) => {
    const config = {
      ...environment(),
      LLM_MODEL: model,
      GEMINI_API_KEY: "unused",
      OPENAI_API_KEY: "unused",
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(raw, { status, headers: { "retry-after": "60" } }),
      )
      .mockImplementation(async () =>
        Response.json({
          id: randomUUID(),
          model,
          choices: [
            {
              finish_reason: "stop",
              message: { content: '{"connected":true}' },
            },
          ],
          usage: { prompt_tokens: 30, completion_tokens: 20, total_tokens: 50 },
        }),
      );
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    const id = randomUUID();
    await expect(client.complete(id, "scene-result", [])).rejects.toThrow(
      `HTTP ${status}で拒否`,
    );
    expect(await client.ledger.state(id)).toBe("rejected");
    expect(await client.ledger.summary()).toMatchObject({
      unsettled: 0,
      upperCostUsd: 0,
    });
    expect(
      (
        await databases.postgres.query(
          "SELECT response FROM llm_call WHERE id=$1",
          [id],
        )
      ).rows[0].response,
    ).toMatchObject({ rejection: raw, httpStatus: status, retryAfter: "60" });
    const resumed = createCountedClient(databases.postgres, config, transport);
    await expect(resumed.complete(id, "scene-result", [])).rejects.toThrow(
      `HTTP ${status}で拒否`,
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(
      (await resumed.complete(randomUUID(), "scene-result", [])).content,
    ).toBe('{"connected":true}');
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

test.each([
  {
    name: "タイムアウト",
    reply: () => {
      throw new DOMException("timeout", "TimeoutError");
    },
  },
  {
    name: "HTTP 400の本文喪失",
    reply: () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("body lost"));
          },
        }),
        { status: 400 },
      ),
  },
  {
    name: "HTTP 400の不正なJSON",
    reply: () => new Response("not JSON", { status: 400 }),
  },
  {
    name: "HTTP 400の未確認の拒否形式",
    reply: () => Response.json({ error: "Bad Request" }, { status: 400 }),
  },
  {
    name: "OpenRouterの非課金を確認できないHTTP 400",
    model: "meta/muse-ember",
    reply: () =>
      new Response('{"error":{"message":"invalid schema","code":400}}', {
        status: 400,
        headers: {
          "x-request-id": "request-204",
          "content-type": "application/json",
        },
      }),
  },
  {
    name: "HTTP 500",
    reply: () =>
      Response.json(
        {
          type: "error",
          error: { type: "invalid_request_error", message: "failure" },
          request_id: "failed",
        },
        { status: 500 },
      ),
  },
  {
    name: "DeepSeekの非課金を確認できないHTTP 400",
    model: "deepseek-flash",
    reply: () =>
      Response.json(
        {
          error: {
            type: "invalid_request_error",
            message: "failure",
            param: null,
            code: "invalid_request_error",
          },
        },
        { status: 400 },
      ),
  },
  ...["chat-completions", "responses"].map((api) => ({
    name: `OpenAI ${api}の非課金を確認できないHTTP 400`,
    model: "gpt-6-luna",
    api,
    reply: () =>
      Response.json(
        {
          error: {
            type: "invalid_request_error",
            message: "failure",
            param: "input",
            code: "invalid_value",
          },
        },
        { status: 400 },
      ),
  })),
  {
    name: "Geminiの本文を確認できないHTTP 400",
    model: "gemini-3.8-flash",
    reply: () => new Response("not JSON", { status: 400 }),
  },
  {
    name: "Geminiの不整合な拒否形式",
    model: "gemini-3.8-flash",
    reply: () =>
      Response.json(
        [{ error: { code: 500, message: "failure", status: "INTERNAL" } }],
        { status: 400 },
      ),
  },
  {
    name: "Geminiの本文を確認できないHTTP 429",
    model: "gemini-3.8-flash",
    reply: () => new Response("not JSON", { status: 429 }),
  },
  {
    name: "Geminiの本文欠落と使用量不明",
    format: true,
    model: "gemini-3.8-flash",
    reply: () =>
      Response.json({
        id: randomUUID(),
        model: "gemini-3.8-flash",
        choices: [{ finish_reason: "stop", message: {} }],
      }),
  },
])("$name: 予約を保持し、同じ呼出しを再送しない", async (failure) => {
  const { model, reply } = failure;
  const config = {
    ...environment(),
    LLM_MODEL: model ?? "claude-sonnet-5-5",
    LLM_API: "api" in failure ? failure.api : undefined,
    ANTHROPIC_API_KEY: "unused",
    OPENAI_API_KEY: "unused",
    GEMINI_API_KEY: "unused",
    OPENROUTER_API_KEY: "unused",
    LLM_CONTEXT_TOKENS: "10000",
    LLM_MAX_OUTPUT_TOKENS: "1000",
    LLM_INPUT_USD_PER_MILLION: "2",
    LLM_CACHED_INPUT_USD_PER_MILLION: "0.1",
    LLM_OUTPUT_USD_PER_MILLION: "10",
  };
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => reply());
  const client = createCountedClient(databases.postgres, config, transport);
  await client.ledger.setup();
  const id = randomUUID();
  await expect(client.complete(id, "probe", [])).rejects.toThrow();
  const before = await client.ledger.summary();
  const format = "format" in failure;
  expect(before.unsettled).toBe(format ? 4 : 1);
  expect(before.upperCostUsd).toBeGreaterThan(0);
  expect(
    (
      await databases.postgres.query(
        "SELECT state,delivery,charged_nano,response FROM llm_call WHERE id=$1",
        [id],
      )
    ).rows[0],
  ).toEqual({
    state: "pending",
    delivery: "unknown",
    charged_nano: null,
    response: format
      ? expect.objectContaining({
          diagnostic: expect.objectContaining({
            type: "format",
            missingBody: true,
          }),
        })
      : failure.name === "タイムアウト"
        ? null
        : expect.objectContaining({
            diagnostic: expect.objectContaining({ type: "http" }),
          }),
  });
  const reopened = createCountedClient(databases.postgres, config, transport);
  await expect(reopened.complete(id, "probe", [])).rejects.toBeInstanceOf(
    format ? ResponseFormatError : BudgetUnavailable,
  );
  expect(transport).toHaveBeenCalledTimes(format ? 4 : 1);
  expect(await client.ledger.summary()).toEqual(before);
  if (model === "meta/muse-ember") {
    const original = (
      await databases.postgres.query("SELECT * FROM llm_call WHERE id=$1", [id])
    ).rows[0];
    expect(original.response.diagnostic).toEqual({
      type: "http",
      provider: "openrouter",
      model,
      httpStatus: 400,
      requestId: "request-204",
      contentType: "application/json",
      body: '{"error":{"message":"invalid schema","code":400}}',
    });
    const accepted = await response().json();
    accepted.usage.total_tokens = 50;
    transport.mockResolvedValueOnce(Response.json(accepted));
    await expect(
      reopened.complete(randomUUID(), "probe", []),
    ).resolves.toHaveProperty("content", '{"connected":true}');
    expect(
      (
        await databases.postgres.query("SELECT * FROM llm_call WHERE id=$1", [
          id,
        ])
      ).rows[0],
    ).toEqual(original);
    expect(transport).toHaveBeenCalledTimes(2);
  }
});

test("推論量の設定を変更しても保存済み呼出しを再送せず、新しい呼出しだけへ適用する", async () => {
  const config = environment(),
    transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => response());
  const high = createCountedClient(databases.postgres, config, transport);
  await high.ledger.setup();
  const id = randomUUID(),
    messages = [{ role: "user" as const, content: "JSONで返す" }];
  const saved = await high.complete(id, "probe", messages);
  const low = createCountedClient(
    databases.postgres,
    { ...config, LLM_REASONING_EFFORT: "none" },
    transport,
  );
  expect(await low.complete(id, "probe", messages)).toEqual(saved);
  expect(transport).toHaveBeenCalledTimes(1);
  await low.complete(randomUUID(), "probe", messages);
  expect(
    JSON.parse(String(transport.mock.calls[1]![1]!.body)).thinking,
  ).toEqual({ type: "disabled" });
  await low.complete(randomUUID(), "initial-generation", messages);
  expect(
    JSON.parse(String(transport.mock.calls[2]![1]!.body)).reasoning_effort,
  ).toBe("high");
  expect(
    ((await low.ledger.input(id)) as { request: { reasoning_effort: string } })
      .request.reasoning_effort,
  ).toBe("high");
});

test.each([
  { model: "gemini-3.8-flash", prefix: "GEMINI", output: 27, cost: 0.00012375 },
  { model: "gpt-6-luna", prefix: "OPENAI", output: 20, cost: 0.0000121 },
])(
  "$modelを専用キーとendpointで接続し、lowと使用量を扱う",
  async ({ model, prefix, output, cost }) => {
    const config = {
      ...environment(),
      DEEPSEEK_API_KEY: undefined,
      LLM_MODEL: model,
      LLM_REASONING_EFFORT: "high",
      LLM_INITIAL_REASONING_EFFORT: "high",
      [`${prefix}_API_KEY`]: "provider-key",
      [`${prefix}_BASE_URL`]: "https://provider.example/v1/",
      [`${prefix}_REASONING_EFFORT`]: "low",
      [`${prefix}_INITIAL_REASONING_EFFORT`]: "low",
    };
    const transport = vi.fn<typeof fetch>().mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith("/models")
              ? {
                  data: [
                    { id: prefix === "GEMINI" ? `models/${model}` : model },
                  ],
                }
              : {
                  id: randomUUID(),
                  model,
                  choices: [
                    {
                      finish_reason: "stop",
                      message: { content: '{"connected":true}' },
                    },
                  ],
                  usage: {
                    prompt_tokens: 30,
                    completion_tokens: 20,
                    total_tokens: 30 + output,
                    ...(prefix === "OPENAI"
                      ? { prompt_tokens_details: { cached_tokens: 10 } }
                      : {}),
                  },
                },
          ),
        ),
    );
    expect(llmApiKey(config)).toBe("provider-key");
    expect(
      llmApiKey({ ...config, [`${prefix}_API_KEY`]: undefined }),
    ).toBeUndefined();
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    expect((await client.verifyModel()).apiModel).toBe(model);
    const id = randomUUID(),
      messages = [{ role: "user" as const, content: "JSON" }];
    const completed = await client.complete(id, "probe", messages);
    expect(completed.usage.completion_tokens).toBe(output);
    expect((await client.ledger.summary()).upperCostUsd).toBe(cost);
    const [url, init] = transport.mock.calls[1]!;
    expect(String(url)).toBe("https://provider.example/v1/chat/completions");
    expect(init!.headers).toMatchObject({
      Authorization: "Bearer provider-key",
    });
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({
      model,
      reasoning_effort: "low",
      response_format: { type: "json_object" },
    });
    expect(
      body[prefix === "OPENAI" ? "max_completion_tokens" : "max_tokens"],
    ).toBe(16384);
    expect(body).not.toHaveProperty(
      prefix === "OPENAI" ? "max_tokens" : "max_completion_tokens",
    );
    if (prefix === "OPENAI") expect(body.service_tier).toBe("default");
    const reopened = createCountedClient(
      databases.postgres,
      {
        ...config,
        LLM_MODEL: "deepseek-flash",
        DEEPSEEK_API_KEY: "other-provider-key",
      },
      transport,
    );
    expect(await reopened.complete(id, "probe", messages)).toEqual(completed);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(await client.ledger.input(id))).not.toContain(
      "provider-key",
    );
    await client.complete(randomUUID(), "initial-generation", messages);
    expect(
      JSON.parse(String(transport.mock.calls[2]![1]!.body)).reasoning_effort,
    ).toBe("low");
  },
);

test("旧DeepSeek形式の保存済み要求はモデル切替後も同じハッシュで再利用する", async () => {
  const config = environment();
  const client = createCountedClient(
    databases.postgres,
    config,
    vi.fn<typeof fetch>(),
  );
  await client.ledger.setup();
  const id = randomUUID(),
    messages = [{ role: "user" as const, content: "JSON" }];
  const legacy = {
    role: "probe",
    requestedVersion: "DeepSeek-V4.1-Flash-1017",
    pricingDate: "2026-10-19",
    request: {
      model: "deepseek-flash",
      messages,
      response_format: { type: "json_object" },
      reasoning_effort: "high",
      max_tokens: 16384,
      stream: false,
    },
  };
  await client.ledger.reserve(
    id,
    createHash("sha256").update(JSON.stringify(legacy)).digest("hex"),
    400000000,
    legacy,
  );
  const saved = {
    id: "saved",
    model: "deepseek-flash",
    content: '{"connected":true}',
    finishReason: "stop",
    usage: {
      prompt_tokens: 1,
      completion_tokens: 1,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 1,
    },
  };
  await client.ledger.settle(id, 1500, saved, 1);
  const transport = vi.fn<typeof fetch>();
  const switched = createCountedClient(
    databases.postgres,
    {
      ...config,
      DEEPSEEK_API_KEY: undefined,
      LLM_MODEL: "gpt-6-luna",
      OPENAI_API_KEY: "unused",
    },
    transport,
  );
  expect(await switched.complete(id, "probe", messages)).toEqual(saved);
  expect(transport).not.toHaveBeenCalled();
});

test.each(["gemini-3.8-flash", "gpt-6-luna"])(
  "%sも共通の費用上限を超えて送信しない",
  async (model) => {
    const transport = vi.fn<typeof fetch>();
    const client = createCountedClient(
      databases.postgres,
      {
        ...environment(),
        LLM_MODEL: model,
        GEMINI_API_KEY: "unused",
        OPENAI_API_KEY: "unused",
        LLM_BUDGET_USD: "0.01",
      },
      transport,
    );
    await client.ledger.setup();
    await expect(
      client.complete(randomUUID(), "probe", []),
    ).rejects.toBeInstanceOf(BudgetUnavailable);
    expect(transport).not.toHaveBeenCalled();
    expect((await client.ledger.summary()).upperCostUsd).toBe(0);
  },
);

test.each(["messages", "responses"] as const)(
  "上位モデルを%sで提案・確定へ配分し、利用量と保存済み要求を維持する",
  async (api) => {
    const base = environment(),
      modelName =
        api === "messages" ? "claude-upper-for-test" : "custom-upper-for-test";
    const config = {
      ...base,
      LLM_RESOLUTION_PROVIDER: api === "messages" ? "anthropic" : "openai",
      LLM_RESOLUTION_MODEL: modelName,
      LLM_RESOLUTION_API: api,
      LLM_RESOLUTION_REASONING_EFFORT: "high",
      LLM_RESOLUTION_CONTEXT_TOKENS: "10000",
      LLM_RESOLUTION_MAX_OUTPUT_TOKENS: "1000",
      LLM_RESOLUTION_INPUT_USD_PER_MILLION: "20",
      LLM_RESOLUTION_CACHED_INPUT_USD_PER_MILLION: "2",
      LLM_RESOLUTION_OUTPUT_USD_PER_MILLION: "60",
      ANTHROPIC_API_KEY: "upper-secret",
      OPENAI_API_KEY: "upper-secret",
    };
    const transport = vi.fn<typeof fetch>().mockImplementation(async (url) => {
      if (String(url).endsWith("/models"))
        return new Response(JSON.stringify({ data: [{ id: modelName }] }));
      if (String(url).endsWith("/chat/completions")) return response();
      return new Response(
        JSON.stringify(
          api === "messages"
            ? {
                id: randomUUID(),
                model: modelName,
                stop_reason: "end_turn",
                content: [
                  { type: "thinking", thinking: "PRIVATE_THINKING" },
                  { type: "text", text: '{"connected":true}' },
                ],
                usage: {
                  input_tokens: 10,
                  cache_creation_input_tokens: 4,
                  cache_read_input_tokens: 6,
                  output_tokens: 3,
                },
              }
            : {
                id: randomUUID(),
                model: modelName,
                status: "completed",
                output: [
                  {
                    type: "reasoning",
                    content: [
                      { type: "summary_text", text: "PRIVATE_THINKING" },
                    ],
                  },
                  {
                    type: "message",
                    content: [
                      { type: "output_text", text: '{"connected":true}' },
                    ],
                  },
                ],
                usage: {
                  input_tokens: 20,
                  input_tokens_details: { cached_tokens: 6 },
                  output_tokens: 3,
                },
              },
        ),
      );
    });
    const client = createCountedClient(databases.postgres, config, transport);
    await client.ledger.setup();
    expect((await client.verifyModel("resolution")).apiModel).toBe(modelName);
    const messages = [
      { role: "system" as const, content: "JSON" },
      { role: "user" as const, content: "JSON" },
    ];
    await client.complete(randomUUID(), "observation", messages);
    const id = randomUUID(),
      result = await client.complete(
        id,
        "world-update",
        messages,
        "resolution",
      );
    await client.complete(randomUUID(), "world-commit", messages, "resolution");
    expect(result.content).toBe('{"connected":true}');
    expect(result.usage).toEqual({
      prompt_tokens: 20,
      completion_tokens: 3,
      prompt_cache_hit_tokens: 6,
      prompt_cache_miss_tokens: 14,
      ...(api === "messages"
        ? { cache_write_5m_tokens: 4, cache_write_1h_tokens: 0 }
        : {}),
    });
    const requests = transport.mock.calls
      .slice(2)
      .map((c) => JSON.parse(String(c[1]?.body)));
    expect(requests.every((r) => r.model === modelName)).toBe(true);
    if (api === "messages") {
      expect(requests[0]).toMatchObject({
        system: [
          { type: "text", text: "JSON", cache_control: { type: "ephemeral" } },
        ],
        messages: [{ role: "user", content: [{ type: "text", text: "JSON" }] }],
        thinking: { type: "adaptive" },
        output_config: { effort: "high" },
      });
      expect(transport.mock.calls[2]![1]!.headers).toMatchObject({
        "x-api-key": "upper-secret",
        "anthropic-version": "2023-06-01",
      });
    } else
      expect(requests[0]).toMatchObject({
        input: messages,
        reasoning: { effort: "high" },
        max_output_tokens: 1000,
        store: false,
      });
    const switched = createCountedClient(databases.postgres, base, transport);
    expect(
      await switched.complete(id, "world-update", messages, "resolution"),
    ).toEqual(result);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(await client.ledger.input(id))).not.toMatch(
      /upper-secret|PRIVATE_THINKING/,
    );
    expect((await client.ledger.summary()).upperCostUsd).toBeCloseTo(
      api === "messages" ? 0.00101406 : 0.00097406,
      9,
    );
  },
);

test("未登録モデルの料金・文脈上限が未設定なら送信前に拒否する", () => {
  expect(() =>
    createCountedClient(databases.postgres, {
      ...environment(),
      LLM_MODEL: "claude-upper-for-test",
      ANTHROPIC_API_KEY: "unused",
    }),
  ).toThrow("CONTEXT_TOKENS");
  expect(() =>
    createCountedClient(databases.postgres, {
      ...environment(),
      LLM_MODEL: "claude-upper-for-test",
      ANTHROPIC_API_KEY: "unused",
      LLM_CONTEXT_TOKENS: "100000",
    }),
  ).toThrow("料金が未設定");
});

test.each(["none", "low", "high", "max"])(
  "DeepSeekの%sを通常APIのthinkingとeffortへ渡し、推論過程を保存しない",
  async (effort) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => response());
    const client = createCountedClient(
      databases.postgres,
      { ...environment(), LLM_REASONING_EFFORT: effort },
      transport,
    );
    await client.ledger.setup();
    const id = randomUUID();
    await client.complete(id, "probe", [{ role: "user", content: "JSON" }]);
    const [url, init] = transport.mock.calls[0]!;
    expect(String(url)).toBe("https://api.deepseek.com/chat/completions");
    const body = JSON.parse(String(init?.body));
    expect(body.thinking).toEqual({
      type: effort === "none" ? "disabled" : "enabled",
    });
    expect(body.reasoning_effort).toBe(effort === "none" ? undefined : effort);
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(JSON.stringify(await client.ledger.input(id))).not.toContain(
      "reasoning_content",
    );
  },
);
