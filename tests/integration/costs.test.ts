import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CostQuery, CostReport } from "@gestaloka/contracts";
import { ExecutionBudget, summarizeCostHour } from "@gestaloka/server";
import { LlmClient } from "@gestaloka/server/llm";
import { diceStoragePlace } from "../../packages/server/src/llm/dice-prompt.js";
import { ModelSettings } from "../../packages/server/src/llm/settings.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { fixtureAuth } from "../support/auth.js";
import { createApp } from "../../apps/api/src/app.js";
import type { z } from "zod";
import {
  createCountedClient,
  withTokenCount,
} from "../support/token-counting.js";

let isolated: ReturnType<typeof isolatedDatabases>,
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  admin: string,
  user: string,
  model: LlmClient;
const messages = [{ role: "user" as const, content: "private prompt" }],
  query = {
    from: "2026-01-01T00:00:00Z",
    to: new Date(Date.now() + 86400000).toISOString(),
    interval: "day" as const,
  };
const env = (budget: string) => ({
  LLM_BUDGET_ID: budget,
  LLM_PROVIDER: "anthropic",
  LLM_MODEL: "test-claude",
  ANTHROPIC_API_KEY: "private-key",
  LLM_CONTEXT_TOKENS: "10000",
  LLM_MAX_OUTPUT_TOKENS: "1000",
  LLM_INPUT_USD_PER_MILLION: "2",
  LLM_CACHED_INPUT_USD_PER_MILLION: "0.2",
  LLM_OUTPUT_USD_PER_MILLION: "10",
});
const response = () =>
  Response.json({
    id: "upstream-id",
    model: "reported-claude",
    stop_reason: "end_turn",
    content: [{ type: "text", text: '{"text":"private response"}' }],
    usage: {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 70,
      cache_creation: {
        ephemeral_5m_input_tokens: 40,
        ephemeral_1h_input_tokens: 30,
      },
    },
  });
const read = async (input: z.input<typeof CostQuery>) =>
  CostReport.parse(
    await auth.operations.execute(admin, randomUUID(), {
      operation: "costs.read",
      query: CostQuery.parse(input),
    }),
  );
beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  auth = await fixtureAuth(isolated.databases.postgres);
  admin = (await auth.person()).id;
  user = (await auth.person("user")).id;
  model = createCountedClient(
    isolated.databases.postgres,
    env(randomUUID()),
    async () => response(),
  );
  await model.ledger.setup();
  await isolated.databases.postgres.query(
    "CREATE TABLE world_build(run_id uuid PRIMARY KEY,world_id uuid UNIQUE NOT NULL)",
  );
});
afterEach(async () => {
  await isolated.close();
});

test("採算は世界をまたぐ同一アカウントを日・月ごとに一度数え、遅れた精算も反映する", async () => {
  const db = isolated.databases.postgres,
    world = randomUUID(),
    graph = randomUUID(),
    other = randomUUID();
  await db.query("INSERT INTO world_build VALUES($1,$2)", [world, graph]);
  await db.query(
    "CREATE TABLE IF NOT EXISTS player_report_usage(user_id uuid,world_id uuid,day date,turns bigint)",
  );
  await db.query(
    `INSERT INTO player_report_usage(user_id,world_id,day,turns) VALUES
    ($1,$3,'2025-04-01',1),($1,$4,'2025-04-01',2),($1,$3,'2025-04-02',3),
    ($2,$4,'2025-04-02',1),($2,$3,'2025-04-03',0)`,
    [user, admin, world, other],
  );
  const q = {
    view: "economics",
    from: "2025-04-01T00:00:00+09:00",
    to: "2025-05-01T00:00:00+09:00",
    assumptions: {
      yenPerUsd: 100,
      monthlyPriceYen: 500,
      feeRate: 0.04,
      paidShare: 0.5,
      openaiCreditUsd: 10,
      lunaReplacementRatio: 0.5,
    },
  } as const;
  const id = randomUUID();
  await db.query(
    `INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,request,response,state,delivery,created_at,world_id)
    VALUES($1,$2,'a',0,2000000000,'{"role":"judge","connection":{"provider":"openai"},"request":{"model":"gpt-6-luna"}}','{"usage":{"prompt_tokens":12}}','complete','reserved',$3,$4),
    ($5,$2,'b',0,NULL,'{}',NULL,'pending','reserved',$3,NULL),
    ($6,$2,'c',0,0,'{}',NULL,'complete','skipped',$3,NULL),
    ($7,$2,'d',0,10,'{}',NULL,'complete','reserved',$8,NULL)`,
    [
      randomUUID(),
      model.ledger.budgetId,
      q.from,
      graph,
      id,
      randomUUID(),
      randomUUID(),
      q.to,
    ],
  );
  const first = (await read(q)).economics!;
  expect(first).toMatchObject({
    accounts: 2,
    activeDays: 3,
    turns: 7,
    calls: 2,
    appliedCreditUsd: 2,
    netRevenueYen: 480,
    afterCredit: { costYen: 0 },
    withoutCredit: { yenPerAccount: 100 },
    atScale: { costYen: 100, contributionYen: 380, breakEvenSubscribers: 1 },
  });
  expect(first.daily).toHaveLength(30);
  const day = (await read({ ...q, to: "2025-04-02T00:00:00+09:00" }))
    .economics!;
  expect(day.netRevenueYen).toBeCloseTo(8);
  expect(day.withoutCredit.breakEvenShare).toBeCloseTo(12.5);
  expect(first.daily[0]).toMatchObject({
    day: "2025-04-01",
    accounts: 1,
    turns: 3,
    calls: 2,
  });
  expect(first.daily[2]).toMatchObject({ accounts: 0, turns: 0, calls: 0 });
  expect(first.breakdown[0]).toMatchObject({ task: "judge", inputTokens: 12 });
  expect(first.breakdown[1]).toMatchObject({ unsettledCalls: 1 });
  await summarizeCostHour(db);
  await summarizeCostHour(db);
  expect((await read(q)).economics).toEqual({
    ...first,
    asOf: expect.any(String),
  });
  await db.query(
    "UPDATE llm_call SET state='complete',charged_nano=1000000000 WHERE id=$1",
    [id],
  );
  expect((await read(q)).economics!.afterCredit.costYen).toBe(100);
  await summarizeCostHour(db);
  expect((await read(q)).economics!.calculatedNanoUsd).toBe("3000000000");
  expect((await read({ ...q, worldId: world })).economics).toMatchObject({
    accounts: 1,
    activeDays: 2,
    turns: 4,
    calls: 1,
  });
  expect(
    (await read({ ...q, worldId: randomUUID() })).economics!.atScale
      .yenPerAccount,
  ).toBeNull();
  expect(CostQuery.safeParse({ ...q, task: "judge" }).success).toBe(false);
  expect(
    CostQuery.safeParse({ ...q, from: "2025-04-01T01:00:00+09:00" }).success,
  ).toBe(false);
});

test.each([
  { provider: "anthropic", structured: false },
  { provider: "anthropic", structured: true },
  { provider: "gemini", structured: false },
  { provider: "openrouter", structured: false },
])(
  "$provider / 構造化入力=$structured: 非課金のHTTP 400は全体・世界の予約を解除し、拒否を保存して再送しない",
  async ({ provider, structured }) => {
    const pool = isolated.databases.postgres,
      id = randomUUID(),
      worldId = randomUUID(),
      config = {
        ...env(model.ledger.budgetId),
        LLM_PROVIDER: provider,
        LLM_MODEL: `test-${provider}`,
        GEMINI_API_KEY: "private-key",
        OPENROUTER_API_KEY: "private-key",
      },
      rejection =
        provider === "openrouter"
          ? {
              error: {
                message: "The total text input size exceeds 8 MB",
                code: 400,
              },
            }
          : provider === "anthropic"
            ? {
                type: "error",
                error: {
                  type: "invalid_request_error",
                  message: "Schema is too large",
                },
                request_id: "rejected-request",
              }
            : [
                {
                  error: {
                    code: 400,
                    message: "Please pass a valid API key",
                    status: "INVALID_ARGUMENT",
                  },
                },
              ],
      input = [
        {
          role: "user" as const,
          content: structured
            ? JSON.stringify({
                confirmed: { text: "確定情報" },
                responseSchema: {
                  type: "object",
                  properties: { text: { type: "string" } },
                  required: ["text"],
                  additionalProperties: false,
                },
              })
            : "JSON",
        },
      ],
      transport = vi.fn<typeof fetch>().mockImplementation(async () => {
        expect((await model.ledger.summary()).upperCostUsd).toBeGreaterThan(0);
        expect(
          (
            await pool.query(
              "SELECT used_nano FROM world_budget WHERE world_id=$1",
              [worldId],
            )
          ).rows[0].used_nano,
        ).not.toBe("0");
        return Response.json(rejection, { status: 400 });
      });
    model = createCountedClient(pool, config, transport);
    await pool.query(
      "INSERT INTO world_budget(world_id,limit_nano) VALUES($1,40000000000)",
      [worldId],
    );
    await expect(
      model.run(
        id,
        () => model.complete(id, "scene-result", input),
        worldId,
        user,
      ),
    ).rejects.toThrow("HTTP 400で拒否されました。予約枠を解除しました");
    const saved = (await pool.query("SELECT * FROM llm_call WHERE id=$1", [id]))
      .rows[0];
    expect(saved).toMatchObject({
      state: "complete",
      charged_nano: "0",
      response: { rejection },
    });
    expect(saved.response).not.toHaveProperty("usage");
    expect(saved.request.sourceMessages).toEqual(input);
    const reopened = createCountedClient(pool, config, transport);
    await expect(reopened.complete(id, "scene-result", input)).rejects.toThrow(
      saved.response.error,
    );
    await expect(
      reopened.complete(id, "scene-result", [
        { role: "user", content: "別の要求" },
      ]),
    ).rejects.toThrow("異なる要求");
    expect(transport).toHaveBeenCalledTimes(1);
    expect(
      (await pool.query("SELECT * FROM llm_call WHERE id=$1", [id])).rows[0],
    ).toEqual(saved);
    expect(await model.ledger.summary()).toMatchObject({
      upperCostUsd: 0,
      calls: 1,
      unsettled: 0,
    });
    expect(
      (
        await pool.query(
          "SELECT used_nano FROM world_budget WHERE world_id=$1",
          [worldId],
        )
      ).rows[0].used_nano,
    ).toBe("0");
    expect(
      (await pool.query("SELECT tokens FROM llm_model_use")).rows.map(
        (r) => r.tokens,
      ),
    ).toEqual(["0"]);
    expect((await read({ ...query, view: "summary" })).totals).toEqual({
      calls: 1,
      calculatedNanoUsd: "0",
      reservedNanoUsd: "0",
      unknownNanoUsd: "0",
      reservedCalls: 0,
      unknownCalls: 0,
    });
    expect((await read({ ...query, view: "calls" })).calls![0]).toMatchObject({
      status: "calculated",
      calculatedNanoUsd: "0",
      responseModel: null,
      usage: null,
    });
  },
);

test("キャッシュの読取・5分作成・1時間作成を分け、標準倍率と上書き単価を保存する", async () => {
  const id = randomUUID(),
    root = randomUUID(),
    operation = randomUUID(),
    pool = isolated.databases.postgres;
  await ExecutionBudget.run(
    pool,
    root,
    () =>
      model.run(operation, () => model.complete(id, "scene-resolve", messages)),
    undefined,
    user,
  );
  // (100*2 + 200*0.2 + 40*2.5 + 30*4 + 50*10) / 1e6 = .00096
  const calls = (await read({ ...query, view: "calls" })).calls!;
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    id,
    responseId: root,
    operationId: operation,
    userId: user,
    task: "scene-resolve",
    provider: "anthropic",
    requestedModel: "test-claude",
    responseModel: "reported-claude",
    status: "calculated",
    calculatedNanoUsd: "960000",
    usage: {
      input: 370,
      cachedInput: 200,
      cacheMissInput: 170,
      output: 50,
      cacheWrite5m: 40,
      cacheWrite1h: 30,
      reasoning: null,
    },
    ratesNanoUsdPerToken: {
      input: 2000,
      cachedInput: 200,
      cacheWrite5m: 2500,
      cacheWrite1h: 4000,
      output: 10000,
    },
  });
  expect(JSON.stringify(calls)).not.toMatch(
    /private prompt|private response|private-key/,
  );
  const override = createCountedClient(
    pool,
    {
      ...env(model.ledger.budgetId),
      LLM_CACHE_WRITE_5M_USD_PER_MILLION: "3",
      LLM_CACHE_WRITE_1H_USD_PER_MILLION: "5",
    },
    async () => response(),
  );
  await override.complete(randomUUID(), "override", messages);
  expect(
    (await read({ ...query, task: "override", view: "summary" })).totals!
      .calculatedNanoUsd,
  ).toBe("1010000");
  await model.complete(id, "scene-resolve", messages);
  expect(
    (await read({ ...query, task: "scene-resolve", view: "summary" })).totals,
  ).toMatchObject({ calls: 1, calculatedNanoUsd: "960000", unknownCalls: 0 });
});

test("旧応答の算定を保持し、次の応答から新しい区分単価を使う", async () => {
  const pool = isolated.databases.postgres,
    store = new ModelSettings(pool, "2".repeat(64)),
    old = randomUUID();
  await ModelSettings.setup(pool);
  const base = {
    provider: "anthropic" as const,
    model: "test-claude",
    baseUrl: "https://model.invalid",
    api: "messages" as const,
    effort: "low" as const,
    initialEffort: "high" as const,
    contextTokens: 10000,
    maxOutputTokens: 1000,
    inputUsdPerMillion: 2,
    cachedInputUsdPerMillion: 0.2,
    outputUsdPerMillion: 10,
    pricingDate: "2026-10-21",
  };
  await store.put(
    pool,
    { default: base, resolution: base, judgment: "separate" },
    0,
    null,
  );
  await store.putSecret(pool, "anthropic", "private-key", 0, null);
  await pool.query(
    "INSERT INTO llm_response_settings(id,version) VALUES($1,1)",
    [old],
  );
  const managed = await LlmClient.create(
    pool,
    {
      LLM_BUDGET_ID: model.ledger.budgetId,
      OPERATIONS_TOKEN_SECRET: "2".repeat(64),
    },
    withTokenCount(async () => response()),
  );
  await managed.run(old, () => managed.complete(randomUUID(), "old", messages));
  expect(
    (await read({ ...query, view: "calls", task: "old" })).calls![0],
  ).toMatchObject({
    configurationVersion: 1,
    calculatedNanoUsd: "880000",
    ratesNanoUsdPerToken: { cacheWrite5m: null, cacheWrite1h: null },
  });
  await managed.run(randomUUID(), async () => {
    await managed.complete(randomUUID(), "new", messages);
    await store.put(
      pool,
      {
        default: { ...base, inputUsdPerMillion: 4 },
        resolution: base,
        judgment: "separate",
      },
      1,
      null,
    );
    await managed.complete(randomUUID(), "same-response", messages);
  });
  const held = (await read({ ...query, view: "calls", task: "same-response" }))
    .calls![0]!;
  expect(held).toMatchObject({
    configurationVersion: 1,
    calculatedNanoUsd: "960000",
  });
  await managed.run(randomUUID(), () =>
    managed.complete(randomUUID(), "next-response", messages),
  );
  expect(
    (await read({ ...query, view: "calls", task: "next-response" })).calls![0],
  ).toMatchObject({
    configurationVersion: 2,
    calculatedNanoUsd: "1380000",
    ratesNanoUsdPerToken: {
      input: 4000,
      cacheWrite5m: 5000,
      cacheWrite1h: 8000,
    },
  });
  await store.put(
    pool,
    {
      default: {
        ...base,
        inputUsdPerMillion: 4,
        cacheWrite5mUsdPerMillion: 3,
        cacheWrite1hUsdPerMillion: 5,
      },
      resolution: base,
      judgment: "separate",
    },
    2,
    admin,
  );
  await managed.run(randomUUID(), () =>
    managed.complete(randomUUID(), "admin-override", messages),
  );
  expect(
    (await read({ ...query, view: "calls", task: "admin-override" })).calls![0],
  ).toMatchObject({
    configurationVersion: 3,
    calculatedNanoUsd: "1210000",
    ratesNanoUsdPerToken: { cacheWrite5m: 3000, cacheWrite1h: 5000 },
  });
});

test("推論は出力の内数とし、Chat/Responsesで重複加算せず、使用量不明を未確定にする", async () => {
  const pool = isolated.databases.postgres,
    transport = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: "chat",
        model: "reported-openai",
        choices: [{ finish_reason: "stop", message: { content: "{}" } }],
        usage: {
          prompt_tokens: 30,
          completion_tokens: 20,
          total_tokens: 50,
          prompt_tokens_details: { cached_tokens: 10 },
          completion_tokens_details: { reasoning_tokens: 15 },
        },
      }),
    );
  const settings = {
    ...env(model.ledger.budgetId),
    LLM_PROVIDER: "openai",
    OPENAI_API_KEY: "private-key",
    LLM_MODEL: "test-openai",
  };
  const chat = createCountedClient(pool, settings, transport);
  await chat.complete(randomUUID(), "chat", messages);
  expect(
    (await read({ ...query, task: "chat", view: "calls" })).calls![0],
  ).toMatchObject({
    calculatedNanoUsd: "242000",
    usage: { output: 20, reasoning: 15 },
  });
  const responses = createCountedClient(
    pool,
    { ...settings, LLM_API: "responses" },
    async () =>
      Response.json({
        id: "resp",
        model: "reported-openai",
        status: "completed",
        output: [
          { type: "message", content: [{ type: "output_text", text: "{}" }] },
        ],
        usage: {
          input_tokens: 30,
          output_tokens: 20,
          input_tokens_details: { cached_tokens: 10 },
          output_tokens_details: { reasoning_tokens: 15 },
        },
      }),
  );
  await responses.complete(randomUUID(), "responses", messages);
  expect(
    (await read({ ...query, task: "responses", view: "calls" })).calls![0],
  ).toMatchObject({
    calculatedNanoUsd: "242000",
    usage: { output: 20, reasoning: 15 },
  });
  transport.mockRejectedValue(new Error("connection lost"));
  const id = randomUUID();
  await expect(chat.complete(id, "unknown", messages)).rejects.toThrow();
  await expect(chat.complete(id, "unknown", messages)).rejects.toThrow(
    "未確定",
  );
  expect(transport).toHaveBeenCalledTimes(2);
  expect(
    (await read({ ...query, task: "unknown", view: "calls" })).calls![0],
  ).toMatchObject({ status: "unknown", calculatedNanoUsd: null, usage: null });
});

test("送信中の予約と通信失敗後の未確定額を区別し、精算を二重適用しない", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
      release = r;
    }),
    pool = isolated.databases.postgres;
  const waiting = createCountedClient(
      pool,
      env(model.ledger.budgetId),
      async () => {
        await gate;
        return response();
      },
    ),
    id = randomUUID();
  const running = waiting.complete(id, "running", messages);
  try {
    await vi.waitFor(async () =>
      expect(
        (await read({ ...query, task: "running", view: "summary" })).totals!
          .reservedCalls,
      ).toBe(1),
    );
    expect(
      (await read({ ...query, task: "running", view: "calls" })).calls![0],
    ).toMatchObject({ status: "reserved", calculatedNanoUsd: null });
  } finally {
    release();
    await running;
  }
  await waiting.ledger.settle(
    id,
    960000,
    await waiting.complete(id, "running", messages),
    1,
  );
  const failed = createCountedClient(
    pool,
    env(model.ledger.budgetId),
    async () => {
      throw new Error("connection lost");
    },
  );
  await expect(
    failed.complete(randomUUID(), "failed", messages),
  ).rejects.toThrow("connection lost");
  const totals = (await read({ ...query, view: "summary" })).totals!;
  expect(totals).toMatchObject({
    calls: 2,
    calculatedNanoUsd: "960000",
    reservedCalls: 0,
    unknownCalls: 1,
    unknownNanoUsd: "11480000",
  });
  expect((await model.ledger.summary()).upperCostUsd).toBe(
    (Number(totals.calculatedNanoUsd) + Number(totals.unknownNanoUsd)) / 1e9,
  );
});

test("期間境界、絞込み、同日時の明細と長期間の時系列をページ取得し合計を一致させる", async () => {
  const pool = isolated.databases.postgres,
    world = randomUUID(),
    graph = randomUUID();
  await pool.query("INSERT INTO world_build VALUES($1,$2)", [world, graph]);
  const request = {
      role: "fixture",
      request: { model: "requested" },
      connection: { provider: "openai", inputMiss: 1, inputHit: 0, output: 1 },
      configurationVersion: 2,
      pricingDate: "2026-10-21",
    },
    completion = {
      id: "response",
      model: "actual",
      content: "private response",
      finishReason: "stop",
      usage: {
        prompt_tokens: 1,
        completion_tokens: 1,
        prompt_cache_hit_tokens: 0,
        prompt_cache_miss_tokens: 1,
      },
    };
  await pool.query(
    `INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,request,response,state,created_at,world_id,user_id)
    SELECT gen_random_uuid(),$1,'fixture',100,2,$2,$3,'complete','2026-01-01'::timestamptz + n * interval '1 day',$4,$5 FROM generate_series(0,59) n`,
    [model.ledger.budgetId, request, completion, graph, user],
  );
  // More than one page at the exact same timestamp.
  await pool.query(
    `INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,request,response,state,created_at,world_id,user_id)
    SELECT gen_random_uuid(),$1,'fixture',100,2,$2,$3,'complete','2026-01-01T00:00:00.123456Z'::timestamptz,$4,$5 FROM generate_series(1,60) n`,
    [model.ledger.budgetId, request, completion, graph, user],
  );
  const filters = {
    ...query,
    provider: "openai" as const,
    model: "actual",
    worldId: world,
    userId: user,
    task: "fixture",
  };
  const summary = (await read({ ...filters, view: "summary" })).totals!;
  expect(summary).toMatchObject({ calls: 120, calculatedNanoUsd: "240" });
  let after: string | undefined;
  const all: z.infer<typeof CostReport>["calls"] = [];
  do {
    const p = await read({
      ...filters,
      view: "calls",
      ...(after ? { after } : {}),
    });
    all.push(...p.calls!);
    after = p.next ?? undefined;
  } while (after);
  expect(new Set(all.map((c) => c.id)).size).toBe(120);
  expect(
    all.reduce((sum, c) => sum + BigInt(c.calculatedNanoUsd!), 0n).toString(),
  ).toBe(summary.calculatedNanoUsd);
  const p1 = await read({ ...filters, view: "timeline" }),
    p2 = await read({ ...filters, view: "timeline", after: p1.next! });
  expect(p1.timeline).toHaveLength(50);
  expect(p2.timeline).toHaveLength(10);
  expect(p2.next).toBeNull();
  expect(
    [...p1.timeline!, ...p2.timeline!]
      .reduce((n, p) => n + BigInt(p.calculatedNanoUsd), 0n)
      .toString(),
  ).toBe("240");
  expect(
    (
      await read({
        ...filters,
        from: "2026-01-01T00:00:00Z",
        to: "2026-01-02T00:00:00Z",
        view: "summary",
      })
    ).totals!.calls,
  ).toBe(61);
  expect(
    (
      await read({
        ...filters,
        from: "2026-01-02T09:00:00+09:00",
        to: "2026-01-03T09:00:00+09:00",
        view: "summary",
      })
    ).totals!.calls,
  ).toBe(1);
  await expect(
    read({ ...filters, task: "changed", view: "timeline", after: p1.next! }),
  ).rejects.toMatchObject({ code: "CURSOR_INVALID" });
});

test("JSTの部分日を利用者・処理・モデル別に集計し、上位・その他・未設定の合計を総計と一致させる", async () => {
  const pool = isolated.databases.postgres,
    [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()],
    usage = (hit: number, miss: number, write?: number) => ({
      model: "reported",
      content: "private response",
      usage: {
        prompt_tokens: hit + miss,
        prompt_cache_hit_tokens: hit,
        prompt_cache_miss_tokens: miss,
        completion_tokens: 10,
        ...(write === undefined ? {} : { cache_write_5m_tokens: write }),
      },
    }),
    insert = (
      at: string,
      userId: string | null,
      role: string | undefined,
      name: string,
      state: string,
      charged: number | null,
      response: unknown,
    ) =>
      pool.query(
        `INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,request,response,state,delivery,created_at,user_id)
        VALUES(gen_random_uuid(),$1,'fixture',100,$2,$3,$4,$5,'unknown',$6,$7)`,
        [
          model.ledger.budgetId,
          charged,
          { role, request: { model: name }, sourceMessages: messages },
          response,
          state,
          at,
          userId,
        ],
      );
  // JSTの日付は3/1、UTCでは前日。
  for (const at of ["2026-03-01T00:00:00+09:00", "2026-03-01T00:30:00+09:00"])
    await insert(at, a, "scene", "m1", "complete", 10, usage(60, 40, 20));
  await insert(
    "2026-03-01T01:00:00+09:00",
    a,
    "scene",
    "m1",
    "complete",
    10,
    usage(0, 100),
  );
  await insert(
    "2026-03-01T02:00:00+09:00",
    b,
    "judge",
    "m2",
    "complete",
    100,
    usage(0, 50),
  );
  await insert(
    "2026-03-01T03:00:00+09:00",
    c,
    "scene",
    "m1",
    "pending",
    null,
    null,
  );
  await insert(
    "2026-03-01T04:00:00+09:00",
    d,
    "judge",
    "m2",
    "complete",
    1,
    usage(10, 0),
  );
  await insert(
    "2026-03-01T05:00:00+09:00",
    null,
    undefined,
    "m1",
    "complete",
    5,
    usage(5, 5),
  );
  await insert(
    "2026-02-28T23:59:59+09:00",
    a,
    "scene",
    "m1",
    "complete",
    1000,
    usage(1, 1),
  );
  await insert(
    "2026-03-01T12:00:00+09:00",
    a,
    "scene",
    "m1",
    "complete",
    1000,
    usage(1, 1),
  );
  const period = {
      ...query,
      from: "2026-03-01T00:00:00+09:00",
      to: "2026-03-01T12:00:00+09:00",
    },
    summary = (await read({ ...period, view: "summary" })).totals!;
  expect(summary).toEqual({
    calls: 7,
    calculatedNanoUsd: "136",
    reservedNanoUsd: "0",
    unknownNanoUsd: "100",
    reservedCalls: 0,
    unknownCalls: 1,
  });
  const cost = (await read({ ...period, view: "groups", by: "user", limit: 2 }))
    .groups!;
  expect(cost.top.map((g) => [g.key, g.calculatedNanoUsd])).toEqual([
    [b, "100"],
    [a, "30"],
  ]);
  expect(cost.top[1]).toMatchObject({
    calls: 3,
    usageMissingCalls: 0,
    inputTokens: 300,
    cachedInputTokens: 120,
    cacheWriteTokens: 40,
    outputTokens: 30,
    cacheHitRate: 0.4,
    callShare: 3 / 7,
    costShare: 30 / 136,
  });
  expect(cost.top[0]!.cacheWriteTokens).toBeNull();
  expect(cost.others).toMatchObject({
    groups: 2,
    calls: 2,
    calculatedNanoUsd: "1",
    unknownCalls: 1,
    unknownNanoUsd: "100",
    usageMissingCalls: 1,
    inputTokens: 10,
  });
  expect(cost.unassigned).toMatchObject({ calls: 1, calculatedNanoUsd: "5" });
  const parts = [...cost.top, cost.others, cost.unassigned];
  for (const key of Object.keys(summary) as (keyof typeof summary)[]) {
    expect(cost.total[key]).toEqual(summary[key]);
    expect(parts.reduce((n, p) => n + BigInt(p[key]), 0n).toString()).toBe(
      String(summary[key]),
    );
  }
  expect(
    (
      await read({
        ...period,
        view: "groups",
        by: "user",
        order: "calls",
        limit: 1,
      })
    ).groups!.top.map((g) => [g.key, g.calls, g.callShare]),
  ).toEqual([[a, 3, 3 / 7]]);
  const tasks = (await read({ ...period, view: "groups", by: "task" })).groups!;
  expect(tasks.top.map((g) => [g.key, g.calls])).toEqual([
    ["judge", 2],
    ["scene", 4],
  ]);
  expect(tasks.unassigned).toMatchObject({ calls: 1, cacheHitRate: 0.5 });
  expect(
    (await read({ ...period, view: "groups", by: "model" })).groups!.top.map(
      (g) => [g.key, g.calls],
    ),
  ).toEqual([
    ["m2", 2],
    ["m1", 5],
  ]);
  const missing = (
    await read({ ...period, userId: c, view: "groups", by: "model" })
  ).groups!;
  expect(missing.total).toMatchObject({
    calls: 1,
    usageMissingCalls: 1,
    inputTokens: null,
    cacheHitRate: null,
    costShare: null,
  });
  expect(missing.others).toMatchObject({
    groups: 0,
    calls: 0,
    inputTokens: null,
  });
  expect(JSON.stringify(cost)).not.toMatch(/private/);
  expect(() =>
    CostQuery.parse({ ...period, view: "summary", by: "user" }),
  ).toThrow();
  expect(() => CostQuery.parse({ ...period, view: "groups" })).toThrow();
});

test("既存の金額・未確定額・欠けた対応を保持し、管理者だけが共通契約で取得できる", async () => {
  const pool = isolated.databases.postgres;
  await pool.query(
    "INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,request,state) VALUES($1,$2,'legacy',10,7,'{}','complete'),($3,$2,'legacy',13,NULL,'{}','pending')",
    [randomUUID(), model.ledger.budgetId, randomUUID()],
  );
  const before = await read({ ...query, view: "summary" });
  await model.ledger.setup();
  expect(await read({ ...query, view: "summary" })).toEqual(before);
  expect(before.totals).toMatchObject({
    calculatedNanoUsd: "7",
    unknownNanoUsd: "13",
    unknownCalls: 1,
  });
  const calls = (
    await read({
      ...query,
      userId: null,
      worldId: null,
      provider: null,
      view: "calls",
    })
  ).calls!;
  expect(calls).toHaveLength(2);
  expect(calls[0]).toMatchObject({
    userId: null,
    worldId: null,
    provider: null,
    usage: null,
    ratesNanoUsdPerToken: null,
  });
  await expect(
    auth.operations.execute(user, randomUUID(), {
      operation: "costs.read",
      query: CostQuery.parse({ ...query, view: "summary" }),
    }),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  const person = await auth.person(),
    app = await createApp(undefined, auth.identity, undefined, auth.operations);
  try {
    const reply = await app.inject({
      method: "POST",
      url: "/api/operations",
      headers: { cookie: person.cookie, "x-gestaloka-request": "1" },
      payload: {
        requestId: randomUUID(),
        command: {
          operation: "costs.read",
          query: { ...query, view: "summary" },
        },
      },
    });
    expect(reply.statusCode).toBe(200);
    expect(reply.json().result).toEqual(before);
    expect(JSON.stringify(reply.json())).not.toMatch(
      /private|request:|content:/,
    );
  } finally {
    await app.close();
  }
});

test("OpenAIの30分・12時間書込を重複せず精算し、旧応答の料金版と再利用を保持する", async () => {
  const pool = isolated.databases.postgres,
    store = new ModelSettings(pool, "2".repeat(64));
  await ModelSettings.setup(pool);
  const setting = {
    provider: "openai" as const,
    model: "gpt-6.1-terra",
    api: "responses" as const,
    baseUrl: "https://api.openai.com/v1",
    effort: "low" as const,
    initialEffort: "low" as const,
    contextTokens: 1050000,
    maxOutputTokens: 65536,
    inputUsdPerMillion: 1,
    cachedInputUsdPerMillion: 0.05,
    outputUsdPerMillion: 5,
    pricingDate: "2026-10-29",
  };
  await store.put(
    pool,
    { default: setting, resolution: setting, judgment: "combined" },
    0,
    null,
  );
  await store.putSecret(pool, "openai", "private-key", 0, null);
  const legacy = randomUUID();
  await pool.query(
    "INSERT INTO llm_response_settings(id,version,billing_version) VALUES($1,1,2)",
    [legacy],
  );
  const transport = vi.fn<typeof fetch>().mockImplementation(async (url) =>
    String(url).endsWith("/input_tokens")
      ? Response.json({ input_tokens: 12000 })
      : Response.json({
          id: "upstream",
          model: "gpt-6.1-terra",
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "output_text", text: "{}" }],
            },
          ],
          usage: {
            input_tokens: 12000,
            input_tokens_details: {
              cached_tokens: 4000,
              cache_write_tokens: 7000,
              cache_write_tokens_details: {
                ttl_30m_tokens: 3000,
                ttl_12h_tokens: 4000,
              },
            },
            output_tokens: 100,
            output_tokens_details: { reasoning_tokens: 40 },
          },
        }),
  );
  const managed = await LlmClient.create(
    pool,
    {
      LLM_BUDGET_ID: model.ledger.budgetId,
      OPERATIONS_TOKEN_SECRET: "2".repeat(64),
    },
    transport,
  );
  const oldCall = randomUUID(),
    newCall = randomUUID();
  await managed.run(legacy, async () => {
    const child = randomUUID();
    await managed.settingsAt("resolution", child, pool);
    expect(
      (
        await pool.query(
          "SELECT billing_version FROM llm_response_settings WHERE id=$1",
          [child],
        )
      ).rows[0].billing_version,
    ).toBe(2);
    await managed.complete(oldCall, "openai-cache", messages);
  });
  await managed.run(randomUUID(), () =>
    managed.complete(newCall, "openai-cache", messages),
  );
  expect(
    (await read({ ...query, callId: oldCall, view: "calls" })).calls![0],
  ).toMatchObject({
    calculatedNanoUsd: "8700000",
    ratesNanoUsdPerToken: { cacheWrite30m: null, cacheWrite12h: null },
  });
  const row = (await read({ ...query, callId: newCall, view: "calls" }))
    .calls![0];
  expect(row).toMatchObject({
    calculatedNanoUsd: "15450000",
    usage: {
      input: 12000,
      cachedInput: 4000,
      cacheMissInput: 8000,
      output: 100,
      cacheWrite30m: 3000,
      cacheWrite12h: 4000,
      reasoning: 40,
    },
    ratesNanoUsdPerToken: {
      input: 1000,
      cachedInput: 50,
      output: 5000,
      cacheWrite30m: 1250,
      cacheWrite12h: 2500,
    },
  });
  const saved = await managed.ledger.input(newCall);
  await managed.run(randomUUID(), () =>
    managed.complete(newCall, "openai-cache", messages),
  );
  expect(transport).toHaveBeenCalledTimes(4);
  expect(await managed.ledger.input(newCall)).toEqual(saved);
  expect(JSON.stringify(row)).not.toContain("private-key");
});

test("ダイスの所持品を圧縮し、作成の共通指示と技能をキャッシュに書き込む", async () => {
  const pool = isolated.databases.postgres;
  const transport = vi.fn<typeof fetch>().mockImplementation(async () =>
    Response.json({
      id: "dice",
      model: "gpt-6.1-terra",
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: '{"sides":100,"successThrough":50}' },
          ],
        },
      ],
      usage: { input_tokens: 2000, output_tokens: 20 },
    }),
  );
  const model = createCountedClient(
    pool,
    {
      ...env(randomUUID()),
      LLM_PROVIDER: "openai",
      LLM_API: "responses",
      LLM_MODEL: "gpt-6.1-terra",
      OPENAI_API_KEY: "test-key",
    },
    transport,
  );
  await model.ledger.setup();
  const basis = "調査隊と一緒に回収した道具とその由来",
    held = { id: "held", label: "ひも", count: 3, basis, since: 2 },
    tool = { id: "tool", label: "金づち", basis: null, since: 3 },
    stored = { id: "stored", label: "板", basis, since: 4 },
    bolts = { id: "bolts", label: "ねじ", count: 7, basis: null, since: 6 },
    vise = { id: "vise", label: "万力", basis: null, since: 7 },
    extraRows = [
      ["bolts", "ねじ", null, 6, 7],
      ["vise", "万力", null, 7],
    ],
    skills = [
      { id: "skill", text: "作業手順。".repeat(450), basis: null, since: 5 },
    ];
  const input = (
    text: string,
    count: number,
    skillText = skills[0]!.text,
    allHeld = false,
    place?: string,
  ) => [
    { role: "system" as const, content: "ダイスの設定をJSONで返す。" },
    {
      role: "user" as const,
      ...(place ? { [diceStoragePlace]: place } : {}),
      content: JSON.stringify({
        premise: "世界の前提",
        actor: "actor",
        text,
        changes: { nodes: [] },
        nodes: [
          {
            node: { id: "actor", text: "工作をする人" },
            states: [
              { node: { id: "state", text: "濡れている" }, about: ["actor"] },
            ],
            belongings: {
              items: [{ ...held, count }, tool],
              storages: [
                { id: "box", label: "箱", items: [stored, bolts, vise] },
              ],
              skills: [{ ...skills[0], text: skillText }],
            },
          },
        ],
        consumable: [
          { id: held.id, label: held.label, count },
          allHeld
            ? { id: tool.id, label: tool.label }
            : { id: tool.id, label: tool.label, count: 2 },
        ],
      }),
    },
  ];
  const id = randomUUID(),
    first = input("ひもと板で工作する", 3),
    storedRef = "@" + createHash("sha256").update("stored").digest("hex");
  await model.complete(id, "world-creation-dice", first);
  await model.complete(
    randomUUID(),
    "world-creation-dice",
    input(`${storedRef.slice(0, 9)}で別の工作`, 2, undefined, false, "here"),
  );
  await model.complete(
    randomUUID(),
    "world-creation-dice",
    input("技能を変えて工作する", 2, skills[0]!.text + "変更"),
  );
  await model.complete(
    randomUUID(),
    "world-creation-dice",
    input("短い技能で工作する", 2, "鑿を使う", true),
  );
  await model.complete(
    id,
    "world-creation-dice",
    input("ひもと板で工作する", 3, undefined, false, "here"),
  );
  expect(transport).toHaveBeenCalledTimes(4);
  const [original, next, changed, short] = transport.mock.calls.map(
    ([, options]) => JSON.parse(String(options?.body)),
  );
  const prefix = original.input[1].content[0];
  expect(original.input[0]).toEqual(next.input[0]);
  expect(prefix).toEqual(next.input[1].content[0]);
  expect(
    JSON.parse(changed.input[1].content[0].text + "]}").actorSkills,
  ).toEqual([{ ...skills[0], text: skills[0]!.text + "変更" }]);
  expect(prefix.prompt_cache_breakpoint).toEqual({ mode: "explicit" });
  expect(original.input[0].content[0].prompt_cache_breakpoint).toEqual({
    mode: "explicit",
  });
  expect(JSON.parse(prefix.text + "]}")).toEqual({
    premise: "世界の前提",
    actor: "actor",
    actorSkills: skills,
  });
  expect(original.input[1].content[1]).not.toHaveProperty(
    "prompt_cache_breakpoint",
  );
  const current = (request: { input: { content: { text: string }[] }[] }) =>
    JSON.parse(request.input[1]!.content.at(-1)!.text.slice(2));
  expect(current(original)).toEqual({
    text: "ひもと板で工作する",
    changes: { nodes: [] },
    nodes: [
      {
        node: { id: "actor", text: "工作をする人" },
        states: [
          { node: { id: "state", text: "濡れている" }, about: ["actor"] },
        ],
        belongings: {
          items: [
            ["held", "ひも", 0, 2, 3],
            ["tool", "金づち", null, 3],
          ],
          storages: [["box", "箱", [["stored", "板", 0, 4], ...extraRows]]],
        },
      },
    ],
    consumable: ["held", { id: "tool", label: "金づち", count: 2 }],
    basisDictionary: [basis],
  });
  // 申請が指さない物品には取得経緯を付けない。短縮IDで指した物品には付ける。
  const nextInput = current(next);
  expect(nextInput.storageStockNote).toContain("遠隔保管先");
  const { belongings, ...unreferenced } = nextInput.nodes[0];
  expect(unreferenced.node.id).toBe("actor");
  expect(belongings).toEqual({
    items: [
      ["held", "ひも", null, 2, 2],
      ["tool", "金づち", null, 3],
    ],
    storages: [
      [
        "box",
        "箱",
        [
          ["stored", "板", basis, 4],
          [null, "ねじ", null, null, 7],
          [null, "万力", null, null],
        ],
      ],
    ],
  });
  expect(nextInput).not.toHaveProperty("basisDictionary");
  const shortInput = JSON.parse(short.input[1].content[0].text);
  expect(shortInput.consumable).toBe(true);
  expect(shortInput.nodes[0].belongings).toEqual({
    items: belongings.items,
    storages: [["box", "箱", [["stored", "板", null, 4], ...extraRows]]],
    skills: [["skill", "鑿を使う", null, 5]],
  });
  expect(await model.ledger.input(id)).toMatchObject({ sourceMessages: first });
});
