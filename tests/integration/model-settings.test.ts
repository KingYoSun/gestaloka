import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { z } from "zod";
import { ModelConfiguration } from "@gestaloka/contracts";
import { ExecutionBudget } from "@gestaloka/server";
import { BudgetLedger, LlmClient, npcWait } from "@gestaloka/server/llm";
import { Operations } from "@gestaloka/server/operations";
import { WorldAgent } from "@gestaloka/server/agent";
import { ModelSettings } from "../../packages/server/src/llm/settings.js";
import { UnsentGeneration } from "../../packages/server/dist/llm/generation-fetch.js";
import {
  selection,
  type DecisionCall,
} from "../../packages/server/dist/llm/selection.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { fixtureAuth } from "../support/auth.js";

const master = "2".repeat(64),
  messages = [{ role: "user" as const, content: "設定版の確認" }];
const base = {
  provider: "openai" as const,
  model: "base-model",
  baseUrl: "https://model.invalid/v1",
  api: "chat-completions" as const,
  effort: "low" as const,
  initialEffort: "high" as const,
  contextTokens: 100,
  maxOutputTokens: 10,
  inputUsdPerMillion: 1,
  cachedInputUsdPerMillion: 0,
  outputUsdPerMillion: 1,
  pricingDate: "2026-10-21",
};
const configuration: z.infer<typeof ModelConfiguration> = {
  default: base,
  resolution: { ...base, model: "upper-model" },
  judgment: "separate",
};
let isolated: ReturnType<typeof isolatedDatabases>,
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  ops: Operations,
  model: LlmClient,
  admin: string,
  user: string;
let requests: { model: string; path: string; key: string | null }[],
  probeFailure: boolean,
  probeGate: Promise<void> | undefined,
  probes: number;
let generationGate: Promise<void> | undefined;
let malformedProbe = false;
let unavailableModels: Set<string>;
let countUnavailable: boolean;
let env: NodeJS.ProcessEnv;
const transport: typeof fetch = async (url, init) => {
  const path = new URL(String(url)).pathname,
    headers = new Headers(init?.headers);
  if (
    path.endsWith("/messages/count_tokens") ||
    path.endsWith("/responses/input_tokens")
  )
    return countUnavailable
      ? new Response(null, { status: 503 })
      : Response.json({ input_tokens: 1 });
  if (path.endsWith("/models")) {
    probes++;
    await probeGate;
    if (probeFailure) return new Response(null, { status: 503 });
    if (malformedProbe) return new Response("first-secret");
    return Response.json({
      data: ["base-model", "upper-model", "changed-model", "upper-claude"].map(
        (id) => ({ id }),
      ),
    });
  }
  const body = JSON.parse(String(init?.body));
  requests.push({
    model: body.model,
    path,
    key: headers.get("authorization") ?? headers.get("x-api-key"),
  });
  if (requests.length === 1) await generationGate;
  if (unavailableModels.has(body.model))
    return new Response(null, { status: 503 });
  if (path.endsWith("/responses"))
    return Response.json({
      id: randomUUID(),
      model: body.model,
      status: "completed",
      output: [
        { type: "message", content: [{ type: "output_text", text: "{}" }] },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  if (path.endsWith("/messages"))
    return Response.json({
      id: randomUUID(),
      model: body.model,
      stop_reason: "end_turn",
      content: [{ type: "text", text: "{}" }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  return Response.json({
    id: randomUUID(),
    model: body.model,
    choices: [{ finish_reason: "stop", message: { content: "{}" } }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
};
beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  requests = [];
  probeFailure = false;
  probeGate = undefined;
  probes = 0;
  generationGate = undefined;
  malformedProbe = false;
  unavailableModels = new Set();
  countUnavailable = false;
  const pool = isolated.databases.postgres;
  auth = await fixtureAuth(pool);
  admin = (await auth.person()).id;
  user = (await auth.person("user")).id;
  ops = new Operations(pool, master, transport);
  env = {
    ...ModelSettings.environment(configuration),
    OPENAI_API_KEY: "first-secret",
    OPERATIONS_TOKEN_SECRET: master,
    LLM_BUDGET_ID: randomUUID(),
  };
  model = await LlmClient.create(pool, env, transport);
  await model.ledger.setup();
});
afterEach(() => isolated.close());
const execute = (
  command: Parameters<Operations["execute"]>[2],
  requestId = randomUUID(),
) => ops.execute(admin, requestId, command);

test("別々の予算から同じプロバイダーの月次枠を並行予約できるのは残額まで", async () => {
  const other = new BudgetLedger(
    isolated.databases.postgres,
    randomUUID(),
    null,
  );
  await other.setup();
  const request = { connection: { provider: "anthropic" } };
  const credit = { provider: "anthropic", limitNano: 100 };
  const reserve = (ledger: BudgetLedger, id: string) =>
    ledger.reserve(id, id, 80, request, undefined, undefined, credit);
  const reservations = await Promise.allSettled([
    reserve(model.ledger, randomUUID()),
    reserve(other, randomUUID()),
  ]);
  expect(reservations.map((entry) => entry.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
});

test.each(["world-server-npc", "world-creation-dice"])(
  "%sの候補は接続失敗と月次枠で順に切り替わり、再送で同じ経路を使う",
  async (role) => {
    const pool = isolated.databases.postgres;
    const send = vi.fn(transport);
    model = await LlmClient.create(
      pool,
      {
        ...env,
        META_API_KEY: "meta-test",
        LLM_NPC_PRIMARY_MODEL: "muse-ember-1.1",
        LLM_NPC_MAX_WAIT_SECONDS: "30",
        LLM_DICE_PRIMARY_MODEL: "muse-ember-1.1",
      },
      send,
    );
    await execute({
      operation: "credentials.put",
      provider: "openrouter",
      value: "router-test",
      expectedVersion: 0,
      reason: "候補の接続",
    });
    const router = {
      ...base,
      baseUrl: "https://relay.invalid/v1",
      model: "changed-model",
      provider: "openrouter" as const,
      inputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
    };
    const candidates = [{ ...base, api: "responses" as const }, router];
    await execute({
      operation: "models.put",
      expectedVersion: 1,
      reason: "月次クレジットと候補順",
      configuration: {
        ...configuration,
        fallbacks: {
          npcFallbacks: candidates,
          diceFallbacks: candidates,
          monthlyCreditsUsd: { openai: 0.0005 },
        },
      },
    });
    unavailableModels.add("muse-ember-1.1");
    unavailableModels.add("base-model");
    const text = "石畳の足跡を調べる";
    const complete = (id: string) =>
      model.complete(id, role, [
        { role: "user", content: JSON.stringify({ text }) },
      ]);
    await expect(complete(randomUUID())).resolves.toMatchObject({
      model: router.model,
    });
    expect(requests.map((r) => r.model)).toEqual([
      "muse-ember-1.1",
      base.model,
      router.model,
    ]);
    unavailableModels.delete("base-model");

    // A prior month's settled spend must not consume the current credit.
    await pool.query(
      `INSERT INTO llm_call
      (id,budget_id,hash,request,reserved_nano,charged_nano,state,created_at)
      VALUES($1,$2,'old',$3,500000,500000,'complete',
        (date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo') - interval '1 second') AT TIME ZONE 'Asia/Tokyo')`,
      [
        randomUUID(),
        model.ledger.budgetId,
        { connection: { provider: "openai" } },
      ],
    );
    await expect(complete(randomUUID())).resolves.toMatchObject({
      model: base.model,
    });

    // This reservation belongs to another route but still uses the same provider credit.
    const pending = randomUUID();
    await model.ledger.reserve(pending, "pending", 500000, {
      connection: { provider: "openai" },
    });
    requests = [];
    const skipped = randomUUID();
    send.mockClear();
    await expect(complete(skipped)).resolves.toMatchObject({
      model: router.model,
    });
    // 月次枠で生成を見送った候補にも、予約前の計数で本文が届く。
    expect(requests.map((r) => r.model)).toEqual([
      "muse-ember-1.1",
      router.model,
    ]);
    expect(send.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.meta.ai/v1/chat/completions",
      "https://model.invalid/v1/responses/input_tokens",
      "https://relay.invalid/v1/chat/completions",
    ]);
    for (const [, init] of send.mock.calls) expect(init?.body).toContain(text);
    await model.ledger.settle(pending, 0, { error: "mock settlement" }, 0);
    requests = [];
    await expect(complete(skipped)).resolves.toMatchObject({
      model: router.model,
    });
    expect(requests).toHaveLength(0);
    await expect(complete(randomUUID())).resolves.toMatchObject({
      model: base.model,
    });
    requests = [];
    countUnavailable = true;
    const countFailed = randomUUID();
    await expect(complete(countFailed)).resolves.toMatchObject({
      model: router.model,
    });
    expect(requests.map((r) => r.model)).toEqual([
      "muse-ember-1.1",
      router.model,
    ]);
    requests = [];
    countUnavailable = false;
    await expect(complete(countFailed)).resolves.toMatchObject({
      model: router.model,
    });
    expect(requests).toHaveLength(0);
    if (role === "world-server-npc") {
      unavailableModels.delete("muse-ember-1.1");
      const delayed = randomUUID();
      await expect(
        npcWait.run(31, () => complete(delayed)),
      ).resolves.toMatchObject({
        model: base.model,
      });
      expect(requests.map((r) => r.model)).toEqual([base.model]);
      requests = [];
      await expect(complete(delayed)).resolves.toMatchObject({
        model: base.model,
      });
      expect(requests).toHaveLength(0);
    }
  },
);

test("判断はOpenAIから尋ね、クレジット切れ・失敗・回答拒否ではOpenRouterへ進み、再送でも同じ順をたどる", async () => {
  const pool = isolated.databases.postgres;
  const usage = { input_tokens: 1200, output_tokens: 1 };
  const answer = (item: object) => () =>
    Response.json({
      model: "gpt-6-luna",
      answers: [{ name: "paid", ...item }],
      usage,
    });
  const accepted = answer({ type: "predicate", probability: 0.9 });
  let openai: () => Response = accepted;
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).startsWith("https://api.openai.com/")
      ? openai()
      : Response.json({
          id: randomUUID(),
          model: "fixture/decision",
          answers: { paid: { noul: 0.7 } },
          usage: { ...usage, cost: 0.0001 },
        }),
  );
  model = await LlmClient.create(
    pool,
    {
      ...env,
      OPENROUTER_API_KEY: "router-test",
      LLM_DECISION_MODEL: "gpt-6-luna,fixture/decision",
    },
    send,
  );
  const setCredit = (openai: number, expectedVersion: number) =>
    execute({
      operation: "models.put",
      expectedVersion,
      reason: "月次クレジット",
      configuration: {
        ...configuration,
        fallbacks: { monthlyCreditsUsd: { openai } },
      },
    });
  await setCredit(1, 1);

  const state = { item: "干し魚" };
  const question = {
    instructions: "品を得るために代金を渡すか。",
    criteria: { true: "渡す", false: "渡さない" },
  };
  const calls: DecisionCall[] = [];
  const decide = (id: string) =>
    selection.run({ calls, evidence: [], actor: "", picks: {} }, () =>
      model.decide(id, "world-dice-fields", state, { paid: question }),
    );
  const provider = async () =>
    (
      await pool.query(
        "SELECT request->'connection'->>'provider' AS provider,charged_nano FROM llm_call WHERE id=$1",
        [calls.at(-1)!.id],
      )
    ).rows[0];

  const first = randomUUID();
  expect(await decide(first)).toEqual({ paid: 0.9 });
  expect(await provider()).toEqual({
    provider: "openai",
    charged_nano: "120000",
  });
  expect(JSON.parse(String(send.mock.calls[0]![1]!.body))).toEqual({
    model: "gpt-6-luna",
    input: [{ role: "user", content: [{ type: "input_json", data: state }] }],
    questions: [
      {
        type: "predicate",
        name: "paid",
        instructions:
          "品を得るために代金を渡すか。\ntrue: 渡す\nfalse: 渡さない",
      },
    ],
    prompt_cache_options: { mode: "explicit" },
  });
  expect(await decide(first)).toEqual({ paid: 0.9 });
  expect(send).toHaveBeenCalledTimes(1);

  const rules = {
    recentAttempts: ["前の試行"],
    premise: "山川".repeat(1200),
    fumble: "転倒",
  };
  const attempt = { item: "干し魚", rules };
  const world = randomUUID();
  await pool.query(
    "INSERT INTO world_budget(world_id,limit_nano) VALUES($1,1000000000)",
    [world],
  );
  const cached = () =>
    ExecutionBudget.run(
      pool,
      randomUUID(),
      () =>
        model.decide(
          randomUUID(),
          "world-dice-fields",
          attempt,
          { paid: question },
          30,
        ),
      world,
    );
  openai = () =>
    Response.json({
      model: "gpt-6-luna",
      answers: [{ name: "paid", probability: 0.9 }],
      usage: {
        ...usage,
        input_tokens: 3000,
        input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 1200 },
      },
    });
  expect(await cached()).toEqual({ paid: 0.9 });
  expect(await cached()).toEqual({ paid: 0.9 });
  expect(send).toHaveBeenCalledTimes(2);
  const {
    rows: [saved],
  } = await pool.query(
    "SELECT request #>> '{request,body}' AS body,response->'usage' AS usage,charged_nano FROM llm_call WHERE world_id=$1",
    [world],
  );
  expect(saved.charged_nano).toBe("237840");
  expect(saved.body).toBe(send.mock.calls[1]![1]!.body);
  expect(saved.usage).toMatchObject({
    prompt_cache_hit_tokens: 1024,
    prompt_cache_miss_tokens: 1976,
    cache_write_30m_tokens: 1200,
  });
  const [head, tail] = JSON.parse(saved.body).input[0].content;
  expect(head.prompt_cache_breakpoint).toEqual({ mode: "explicit" });
  expect(head.text).not.toContain("recentAttempts");
  expect(tail.prompt_cache_breakpoint).toBeUndefined();
  expect(JSON.parse(head.text + tail.text)).toEqual(attempt);

  for (const failure of [
    () => new Response(null, { status: 429 }),
    answer({ type: "refusal" }),
    () => {
      throw new UnsentGeneration("ECONNREFUSED");
    },
    () => {
      throw new TypeError("接続が切れました");
    },
  ]) {
    openai = failure;
    send.mockClear();
    const id = randomUUID();
    expect(await decide(id)).toEqual({ paid: 0.7 });
    expect(await provider()).toEqual({
      provider: "openrouter",
      charged_nano: "100000",
    });
    openai = accepted;
    expect(await decide(id)).toEqual({ paid: 0.7 });
    expect(send).toHaveBeenCalledTimes(2);
  }

  // 使った額が上限を超えたら送らない。上限を戻した後の再送も、同じ順をたどる。
  await setCredit(0.0001, 2);
  send.mockClear();
  const exhausted = randomUUID();
  expect(await decide(exhausted)).toEqual({ paid: 0.7 });
  await setCredit(1, 3);
  expect(await decide(exhausted)).toEqual({ paid: 0.7 });
  expect(send.mock.calls.map(([url]) => String(url))).toEqual([
    "https://openrouter.ai/api/alpha/decisions",
  ]);
  expect(await decide(randomUUID())).toEqual({ paid: 0.9 });
});

test("APIキーを差し替えても共有枠を戻さず、待機中の要求は取得時の新しいキーを使う", async () => {
  await execute({
    operation: "modelLimits.put",
    name: "openai:base-model",
    limits: { concurrency: 1 },
    expectedVersion: 0,
    reason: "並行枠の確認",
  });
  let release!: () => void;
  generationGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = model.run(randomUUID(), () =>
    model.complete(randomUUID(), "test", messages),
  );
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  const second = model.run(randomUUID(), () =>
    model.complete(randomUUID(), "test", messages),
  );
  try {
    await delay(300);
    expect(requests).toHaveLength(1);
    await execute({
      operation: "credentials.put",
      provider: "openai",
      value: "replacement-key",
      expectedVersion: 1,
      reason: "待機中に差替え",
    });
    await delay(300);
    expect(requests).toHaveLength(1);
    release();
    await first;
    await second;
    expect(requests.map((r) => r.key)).toEqual([
      "Bearer first-secret",
      "Bearer replacement-key",
    ]);
  } finally {
    release();
    await Promise.allSettled([first, second]);
  }
});

test("応答中と再開・再接続はモデル・API形式・単価の版を保持し、次の応答だけ新設定を使う", async () => {
  const responseId = randomUUID(),
    first = randomUUID();
  const changed = {
    ...configuration,
    resolution: {
      ...configuration.resolution,
      model: "changed-model",
      api: "responses" as const,
      inputUsdPerMillion: 2.5,
      outputUsdPerMillion: 3,
    },
  };
  await model.run(responseId, async () => {
    await model.complete(first, "world-update", messages, "resolution");
    await execute({
      operation: "models.put",
      configuration: changed,
      expectedVersion: 1,
      reason: "次の応答から変更",
    });
    await model.complete(randomUUID(), "world-update", messages, "resolution");
  });
  const restarted = await LlmClient.create(
    isolated.databases.postgres,
    { OPERATIONS_TOKEN_SECRET: master, LLM_BUDGET_ID: env.LLM_BUDGET_ID },
    transport,
  );
  await restarted.run(responseId, () =>
    restarted.complete(randomUUID(), "world-update", messages, "resolution"),
  );
  await restarted.run(randomUUID(), () =>
    restarted.complete(randomUUID(), "world-update", messages, "resolution"),
  );
  expect(requests.map((r) => [r.model, r.path])).toEqual([
    ["upper-model", "/v1/chat/completions"],
    ["upper-model", "/v1/chat/completions"],
    ["upper-model", "/v1/chat/completions"],
    ["changed-model", "/v1/responses"],
  ]);
  const before = requests.length;
  await restarted.run(responseId, () =>
    restarted.complete(first, "world-update", messages, "resolution"),
  );
  expect(requests).toHaveLength(before);
  const calls = (
    await isolated.databases.postgres.query(
      "SELECT request,charged_nano::int FROM llm_call ORDER BY created_at",
    )
  ).rows;
  expect(calls.map((c) => c.request.configurationVersion)).toEqual([
    1, 1, 1, 2,
  ]);
  expect(calls.map((c) => c.charged_nano)).toEqual([2000, 2000, 2000, 5500]);
  expect(calls.every((c) => c.request.pricingDate === "2026-10-21")).toBe(true);
  expect((await execute({ operation: "models.read" })).updatedBy).toBe(admin);
});

test("APIキーは暗号化し、読取・監査・要求・再送へ原文を保存せず、差替えを次の送信で使う", async () => {
  const id = randomUUID(),
    responseId = randomUUID();
  await model.run(responseId, () =>
    model.complete(randomUUID(), "test", messages),
  );
  const command = {
    operation: "credentials.put" as const,
    provider: "openai" as const,
    value: "second-secret",
    expectedVersion: 1,
    reason: "資格情報の差替え",
  };
  await expect(ops.execute(user, id, command)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const saved = await execute(command);
  const retry = randomUUID();
  expect(
    await execute(
      { ...command, value: "third-secret", expectedVersion: 2 },
      retry,
    ),
  ).toEqual({ provider: "openai", version: 3 });
  expect(
    await execute(
      { ...command, value: "third-secret", expectedVersion: 2 },
      retry,
    ),
  ).toEqual({ provider: "openai", version: 3 });
  expect(saved).toEqual({ provider: "openai", version: 2 });
  await model.run(responseId, () =>
    model.complete(randomUUID(), "test", messages),
  );
  expect(requests.map((r) => r.key)).toEqual([
    "Bearer first-secret",
    "Bearer third-secret",
  ]);
  const read = await execute({ operation: "models.read" });
  expect(read.credentials).toEqual([
    expect.objectContaining({
      provider: "openai",
      version: 3,
      updatedBy: admin,
    }),
  ]);
  const db = isolated.databases.postgres;
  const stored = JSON.stringify([
    read,
    (await db.query("SELECT * FROM llm_credential")).rows,
    (await db.query("SELECT * FROM operation_request")).rows,
    (await db.query("SELECT * FROM operation_audit")).rows,
    (await db.query("SELECT * FROM llm_call")).rows,
  ]);
  for (const value of ["first-secret", "second-secret", "third-secret"])
    expect(stored).not.toContain(value);
  await expect(
    new ModelSettings(db, "4".repeat(64)).secret("openai"),
  ).rejects.toThrow();
  const restarted = await LlmClient.create(db, env, transport);
  expect(await restarted.apiKey("openai")).toBe("third-secret");
});

test("モデルの接続確認中にDBの運用ロックを持たず、接続失敗と権限不足は設定を変えない", async () => {
  const command = {
    operation: "models.put" as const,
    configuration,
    expectedVersion: 1,
    reason: "接続確認",
  };
  await expect(ops.execute(user, randomUUID(), command)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  expect(probes).toBe(0);
  await expect(
    ops.execute(user, randomUUID(), { operation: "models.read" }),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  await expect(
    execute({
      ...command,
      configuration: {
        ...configuration,
        resolution: { ...configuration.resolution, provider: "anthropic" },
      },
    }),
  ).rejects.toMatchObject({ code: "MODEL_CHECK_FAILED" });
  probeFailure = true;
  await expect(execute(command)).rejects.toMatchObject({
    code: "MODEL_CHECK_FAILED",
  });
  expect((await ops.models.latest())?.version).toBe(1);
  malformedProbe = true;
  const malformed = await execute(command).catch((error) => error);
  expect(malformed).toMatchObject({ code: "MODEL_CHECK_FAILED" });
  expect(malformed.message).not.toContain("first-secret");
  expect(
    JSON.stringify(
      (
        await isolated.databases.postgres.query(
          "SELECT error FROM operation_request",
        )
      ).rows,
    ),
  ).not.toContain("first-secret");
  malformedProbe = false;
  probeFailure = false;
  let release!: () => void;
  probeGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const count = probes,
    pending = execute(command);
  try {
    await vi.waitFor(() => expect(probes).toBeGreaterThan(count));
    let read = false;
    const other = execute({ operation: "settings.read" }).then(() => {
      read = true;
    });
    await vi.waitFor(() => expect(read).toBe(true));
    await other;
  } finally {
    release();
    await pending;
    probeGate = undefined;
  }
  await expect(execute(command)).rejects.toMatchObject({
    code: "SETTINGS_CHANGED",
  });
  expect((await ops.models.latest())?.version).toBe(2);
});

test("提案前に作成した操作の担当と審査方式を、親のcall管理や再開でも差し替えない", async () => {
  const db = isolated.databases,
    agent = new WorldAgent(db.postgres, db.graph, db.checkpointer, model);
  await agent.setup();
  const input = {
    worldId: randomUUID(),
    rootIds: [randomUUID()],
    phase: "interaction" as const,
    at: 0,
    until: 0,
    intentions: [],
    actionText: "",
  };
  const first = await agent.create(input);
  await execute({
    operation: "credentials.put",
    provider: "anthropic",
    value: "anthropic-secret",
    expectedVersion: 0,
    reason: "追加",
  });
  await execute({
    operation: "models.put",
    configuration: {
      ...configuration,
      judgment: "combined",
      resolution: {
        ...configuration.resolution,
        provider: "anthropic",
        model: "upper-claude",
        api: "messages",
        baseUrl: "https://anthropic.invalid/v1",
      },
    },
    expectedVersion: 1,
    reason: "上位担当の変更",
  });
  await ExecutionBudget.run(db.postgres, randomUUID(), () =>
    model.run(first, async () => {
      expect(model.settingsFor("resolution").provider).toBe("openai");
    }),
  );
  const next = await agent.create(input);
  expect(
    (
      await db.postgres.query(
        "SELECT combined_judgment FROM world_operation WHERE id=$1",
        [first],
      )
    ).rows[0].combined_judgment,
  ).toBe(false);
  expect(
    (
      await db.postgres.query(
        "SELECT combined_judgment FROM world_operation WHERE id=$1",
        [next],
      )
    ).rows[0].combined_judgment,
  ).toBe(true);
  await model.run(next, () =>
    model.complete(randomUUID(), "world-commit", messages, "resolution"),
  );
  expect(requests.at(-1)).toMatchObject({
    model: "upper-claude",
    path: "/v1/messages",
    key: "anthropic-secret",
  });
});

test.each(["models", "credentials"] as const)(
  "%sの接続確認中に変更された依存設定を検出して保存を拒否する",
  async (kind) => {
    let release!: () => void;
    probeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = {
      ...configuration,
      resolution: { ...configuration.resolution, model: "changed-model" },
    };
    const change = {
      operation: "credentials.put" as const,
      provider: "openai" as const,
      value: "concurrent-key",
      expectedVersion: 1,
      reason: "同時の設定変更",
    };
    const pending = execute(
      kind === "models"
        ? {
            operation: "models.put",
            configuration: next,
            expectedVersion: 1,
            reason: "上位担当の変更",
          }
        : change,
    );
    try {
      await vi.waitFor(() => expect(probes).toBeGreaterThan(0));
      probeGate = undefined;
      await execute(
        kind === "models"
          ? change
          : {
              operation: "models.put",
              configuration: next,
              expectedVersion: 1,
              reason: "同時のモデル変更",
            },
      );
      release();
      await expect(pending).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
      expect((await ops.models.latest())?.version).toBe(
        kind === "models" ? 1 : 2,
      );
      expect(await model.apiKey("openai")).toBe(
        kind === "models" ? "concurrent-key" : "first-secret",
      );
    } finally {
      release();
      probeGate = undefined;
      await pending.catch(() => {});
    }
  },
);

test("キーだけを運用登録した初期状態を環境変数で上書きせず、モデルの有効化を待つ", async () => {
  await execute({
    operation: "credentials.put",
    provider: "openai",
    value: "operator-key",
    expectedVersion: 1,
    reason: "初期のキー登録",
  });
  const db = isolated.databases.postgres;
  await db.query("DELETE FROM llm_settings");
  const restarted = await LlmClient.create(db, env, transport),
    id = randomUUID();
  expect(await ops.models.latest()).toBeUndefined();
  expect(await restarted.apiKey("openai")).toBe("operator-key");
  await expect(
    restarted.run(id, () => restarted.complete(randomUUID(), "test", messages)),
  ).rejects.toThrow("モデルの運用設定");
  expect(requests).toHaveLength(0);
  await execute({
    operation: "models.put",
    configuration,
    expectedVersion: 0,
    reason: "初期設定の有効化",
  });
  await restarted.run(id, () =>
    restarted.complete(randomUUID(), "test", messages),
  );
  expect(requests.at(-1)?.key).toBe("Bearer operator-key");
});

test("廃止した接続先を含む旧設定版は内容を保持し、通常APIの設定として読み取れる", async () => {
  const pool = isolated.databases.postgres,
    store = new ModelSettings(pool, master);
  const legacy = {
    ...configuration,
    resolution: {
      ...configuration.resolution,
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com",
      harnessBaseUrl: "https://old-harness.invalid",
    },
  };
  await pool.query(
    "INSERT INTO llm_settings(version,configuration) VALUES(2,$1)",
    [JSON.stringify(legacy)],
  );
  const read = await store.read(),
    captured = await store.capture(randomUUID());
  expect(
    ModelConfiguration.parse(read.configuration).resolution,
  ).not.toHaveProperty("harnessBaseUrl");
  expect(captured?.configuration.resolution).toMatchObject({
    provider: "deepseek",
    baseUrl: "https://api.deepseek.com",
    api: "chat-completions",
  });
  expect(
    Object.keys(ModelSettings.environment(captured!.configuration)),
  ).not.toContain("DEEPSEEK_HARNESS_BASE_URL");
  expect(
    (await pool.query("SELECT configuration FROM llm_settings WHERE version=2"))
      .rows[0].configuration,
  ).toEqual(legacy);
});
