import {
  diceContent,
  decisionRequest,
  openaiDecision,
  withinDecisionLimit,
} from "./decision-request.js";
import { selection, type DecisionCall } from "./selection.js";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Authority } from "../runtime/control.js";
import { ExecutionBudget, ExecutionLimit } from "../execution-budget.js";
import { ModelSettings, type SettingsSnapshot } from "./settings.js";
import type pg from "pg";
import { z } from "zod";
import {
  BudgetLedger,
  ModelCallInProgress,
  ModelCallWithoutAnswer,
  PrimaryModelUnavailable,
  NANO_USD,
  UncertainResponse,
  ResponseFormatError,
  type SavedCompletion,
} from "./budget.js";
import { ModelLimits } from "./limits.js";
import { responseDeadline } from "./response-deadline.js";
import { generationFetch, UnsentGeneration } from "./generation-fetch.js";
import {
  museEmber,
  vertexMuseId,
  vertexLongContext,
  vertexMuse,
} from "./vertex-muse.js";
import { JSON_WHITESPACE_ERROR, streamedChat, streamEvents } from "./stream.js";
import {
  preparePrompt,
  canonical,
  parseOutput,
  compactJsonWhitespace,
  strictOutput,
  stablePrefix,
} from "./prompt.js";
import { NpcRefusal, prepareNpcTurn } from "../runtime/npc-input.js";
import { derivedId } from "../world/model.js";
import {
  assembleDiceResult,
  prepareDiceAdjudication,
  preserveDiceStates,
  type DiceAssembly,
} from "./dice-adjudication.js";
import {
  PromptCache,
  geminiCachePlan,
  renderCachedPrompt,
  openAiExplicitCache,
} from "./cache.js";
import {
  diceJudgmentMaterials,
  diceStoragePlace,
  prepareDicePrompt,
} from "./dice-prompt.js";
import {
  settings,
  profiles,
  providerFor,
  budgetSettings,
  decisionSettings,
  type Provider,
  type Api,
  type LlmTarget,
} from "./config.js";
export {
  BudgetLedger,
  ModelCallInProgress,
  BudgetUnavailable,
  ResponseFormatError,
} from "./budget.js";
export { MODEL_VERSION, llmApiKey, type LlmTarget } from "./config.js";
export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
  [diceStoragePlace]?: string | undefined;
  [diceJudgmentMaterials]?: boolean | undefined;
  [stablePrefix]?: number | undefined;
};
export type Connection = {
  baseUrl: string;
  context: number;
  inputMiss: number;
  inputHit: number;
  output: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  cacheWrite30m?: number;
  cacheWrite12h?: number;
  cacheStorage?: number;
  provider?: Provider;
  api?: Api;
  longContext?: { threshold: number; multiplier: number };
};
type StoredRequest = {
  model: string;
  system?: string;
  messages?: ChatMessage[];
  input?: ChatMessage[];
  reasoning_effort?: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  max_output_tokens?: number;
  reasoning?: { effort: string; exclude?: boolean };
  output_config?: { effort?: string };
  thinking?: { type: string };
};
type FallbackModel = Parameters<typeof ModelSettings.fallback>[0];
type ModelRoute = {
  modelOverride?: string | undefined;
  localNpc?: boolean;
  configuredModel?: FallbackModel;
};
export type NpcDecision = {
  origin: "assignment" | "summon" | "promotion" | "appearance";
  reference: string;
  purpose: "action" | "receipt" | "memory" | "item";
};
type StoredInput = {
  npcDecision?: NpcDecision;
  diceAssembly?: DiceAssembly;
  sourceMessages?: ChatMessage[];
  configurationVersion?: number;
  role: string;
  requestedVersion: string;
  pricingDate: string;
  connection?: Connection;
  request: StoredRequest;
};
const count = z.number().int().nonnegative().safe();
const CacheDetails = z.object({
  cached_tokens: count.optional(),
  cache_write_tokens: count.optional(),
  cache_write_tokens_details: z
    .object({ ttl_30m_tokens: count, ttl_12h_tokens: count })
    .optional(),
});
function cacheWrites(details: z.infer<typeof CacheDetails> | null | undefined) {
  const split = details?.cache_write_tokens_details;
  if (
    split &&
    details.cache_write_tokens !== undefined &&
    split.ttl_30m_tokens + split.ttl_12h_tokens !== details.cache_write_tokens
  )
    throw new Error(
      "キャッシュ作成の使用量内訳が整合しません。予約枠は保持します",
    );
  return split
    ? {
        cache_write_30m_tokens: split.ttl_30m_tokens,
        cache_write_12h_tokens: split.ttl_12h_tokens,
      }
    : details?.cache_write_tokens === undefined
      ? {}
      : {
          cache_write_30m_tokens: details.cache_write_tokens,
          cache_write_12h_tokens: 0,
        };
}
const ChatResponse = z.object({
  id: z.string(),
  model: z.string(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string(),
        message: z.object({ content: z.string().nullish() }),
      }),
    )
    .length(1),
  usage: z.object({
    prompt_tokens: count,
    completion_tokens: count,
    total_tokens: count.optional(),
    prompt_cache_hit_tokens: count.optional(),
    prompt_cache_miss_tokens: count.optional(),
    prompt_tokens_details: CacheDetails.nullish(),
    completion_tokens_details: z
      .object({ reasoning_tokens: count.optional() })
      .nullish(),
  }),
});
export const MessageUsage = z.object({
  input_tokens: count,
  output_tokens: count,
  cache_creation_input_tokens: count.optional(),
  cache_read_input_tokens: count.optional(),
  cache_creation: z
    .object({
      ephemeral_5m_input_tokens: count,
      ephemeral_1h_input_tokens: count,
    })
    .optional(),
});
export function messageUsage(
  input: z.infer<typeof MessageUsage>,
): SavedCompletion["usage"] {
  if (
    input.cache_creation &&
    input.cache_creation_input_tokens !== undefined &&
    input.cache_creation.ephemeral_5m_input_tokens +
      input.cache_creation.ephemeral_1h_input_tokens !==
      input.cache_creation_input_tokens
  )
    throw new Error("キャッシュ作成の使用量内訳が整合しません");
  const miss =
      input.input_tokens +
      (input.cache_creation_input_tokens ??
        (input.cache_creation
          ? input.cache_creation.ephemeral_5m_input_tokens +
            input.cache_creation.ephemeral_1h_input_tokens
          : 0)),
    hit = input.cache_read_input_tokens ?? 0;
  return {
    prompt_tokens: miss + hit,
    completion_tokens: input.output_tokens,
    prompt_cache_hit_tokens: hit,
    prompt_cache_miss_tokens: miss,
    ...(input.cache_creation
      ? {
          cache_write_5m_tokens: input.cache_creation.ephemeral_5m_input_tokens,
          cache_write_1h_tokens: input.cache_creation.ephemeral_1h_input_tokens,
        }
      : input.cache_creation_input_tokens === undefined
        ? {}
        : {
            cache_write_5m_tokens: input.cache_creation_input_tokens,
            cache_write_1h_tokens: 0,
          }),
  };
}
const MessageResponse = z.object({
  id: z.string(),
  model: z.string(),
  stop_reason: z.string().nullable(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: MessageUsage,
});
const MessageEvent = z.object({
  type: z.string(),
  message: MessageResponse.optional(),
  index: count.optional(),
  content_block: z
    .object({ type: z.string(), text: z.string().optional() })
    .optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      stop_reason: z.string().nullable().optional(),
    })
    .optional(),
  usage: MessageUsage.partial().optional(),
});
async function streamedMessage(response: Response, onData: () => void) {
  let message: z.infer<typeof MessageResponse> | undefined;
  let finalUsage = false;
  const open = new Set<number>();
  for await (const data of streamEvents(response, onData)) {
    const event = MessageEvent.parse(JSON.parse(data));
    if (event.type === "error")
      throw new UncertainResponse(
        { type: "stream-error" },
        "LLM応答中にAPIエラーが発生しました。予約枠は保持します",
      );
    if (event.type === "message_start") message = event.message;
    else if (
      event.type === "content_block_start" &&
      message &&
      event.index !== undefined &&
      event.content_block
    ) {
      // Thinking and signatures are never accumulated or persisted.
      message.content[event.index] =
        event.content_block.type === "text"
          ? event.content_block
          : { type: event.content_block.type };
      open.add(event.index);
    } else if (
      event.type === "content_block_delta" &&
      event.delta?.type === "text_delta"
    ) {
      const block = message?.content[event.index ?? -1];
      if (!block || block.type !== "text" || !open.has(event.index!))
        throw new Error("LLM応答の本文ブロックが不正です");
      block.text = (block.text ?? "") + (event.delta.text ?? "");
    } else if (event.type === "content_block_stop" && event.index !== undefined)
      open.delete(event.index);
    else if (event.type === "message_delta" && message) {
      message.usage = MessageUsage.parse({
        ...message.usage,
        ...event.usage,
      });
      if (event.usage?.output_tokens !== undefined) finalUsage = true;
      if (event.delta?.stop_reason !== undefined)
        message.stop_reason = event.delta.stop_reason;
    } else if (event.type === "message_stop") {
      if (!message?.stop_reason || !finalUsage || open.size)
        throw new UncertainResponse(
          { type: "stream-incomplete" },
          "LLM応答の終了または使用量を確認できません。予約枠は保持します",
        );
      return MessageResponse.parse(message);
    }
  }
  throw new UncertainResponse(
    { type: "stream-incomplete" },
    "LLM応答が完了前に切断されました。予約枠は保持します",
  );
}

const ResponsesResponse = z.object({
  id: z.string(),
  model: z.string(),
  status: z.string(),
  output: z.array(
    z.object({
      type: z.string(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    }),
  ),
  usage: z.object({
    input_tokens: count,
    output_tokens: count,
    input_tokens_details: CacheDetails.optional(),
    output_tokens_details: z
      .object({ reasoning_tokens: count.optional() })
      .optional(),
  }),
});
const configurationScope = new AsyncLocalStorage<SettingsSnapshot | null>();
function primaryDiceModel(env: NodeJS.ProcessEnv, role: string) {
  if (role !== "world-creation-dice") return undefined;
  return env.LLM_CREATION_DICE_MODEL || env.LLM_DICE_PRIMARY_MODEL || undefined;
}
// 担当NPCが実行予定から順番を待った秒数。
export const npcWait = new AsyncLocalStorage<number>();
export class LlmClient {
  readonly #baseEnvironment: NodeJS.ProcessEnv;
  readonly #actorRouting?: {
    baseUrl: string;
    apiKey: string;
    models: Record<string, string>;
  };
  readonly #vertexMuse: ReturnType<typeof vertexMuse>;
  readonly #npcOpenRouterVertexOnly: boolean;
  #configuration: ModelSettings | undefined;
  readonly ledger: BudgetLedger;
  readonly limits: ModelLimits;
  constructor(
    pool: pg.Pool,
    environment: NodeJS.ProcessEnv = process.env,
    readonly transport: typeof fetch = fetch,
    managed = false,
  ) {
    this.#baseEnvironment = { ...environment };
    if (environment.LLM_NPC_ACTOR_ROUTING)
      this.#actorRouting = z
        .strictObject({
          baseUrl: z.url({ protocol: /^https?$/ }),
          apiKey: z.string().min(1),
          models: z.record(z.string(), z.string().min(1)),
        })
        .parse(JSON.parse(environment.LLM_NPC_ACTOR_ROUTING));
    this.#npcOpenRouterVertexOnly =
      z
        .enum(["true", "false"])
        .parse(
          environment.LLM_NPC_OPENROUTER_VERTEX_ONLY?.trim() || "false",
        ) === "true";
    if (this.#npcOpenRouterVertexOnly) {
      const primaryMuse =
        environment.LLM_NPC_MODEL === museEmber &&
        !environment.LLM_NPC_BASE_URL &&
        !environment.LLM_NPC_FALLBACK_MODEL;
      const fallbackMuse =
        environment.LLM_NPC_MODEL &&
        environment.LLM_NPC_MODEL !== museEmber &&
        environment.LLM_NPC_FALLBACK_MODEL === museEmber;
      if (environment.LLM_NPC_VERTEX_PROJECT || (!primaryMuse && !fallbackMuse))
        throw new Error(
          "LLM_NPC_OPENROUTER_VERTEX_ONLYにはOpenRouterで使うmeta/muse-emberを担当NPCの専用モデルまたは切り替え先に指定し、LLM_NPC_VERTEX_PROJECTは空欄にしてください",
        );
    }
    this.#vertexMuse = vertexMuse(environment);
    if (!managed) settings(this.#baseEnvironment);
    const budget = budgetSettings(environment);
    this.limits = new ModelLimits(
      pool,
      environment.LLM_MODEL_LIMITS || "{}",
      managed ? "service" : undefined,
    );
    this.ledger = new BudgetLedger(
      pool,
      budget.budgetId,
      budget.budgetUsd === null
        ? null
        : Math.round(budget.budgetUsd * NANO_USD),
      this.limits,
    );
  }
  static async create(
    pool: pg.Pool,
    environment: NodeJS.ProcessEnv = process.env,
    transport: typeof fetch = fetch,
  ) {
    const store = new ModelSettings(
      pool,
      environment.OPERATIONS_TOKEN_SECRET ?? "",
      transport,
    );
    await ModelSettings.setup(pool);
    const env = {
      ...environment,
      LLM_MAX_OUTPUT_TOKENS: environment.LLM_MAX_OUTPUT_TOKENS ?? "65536",
    };
    await store.initialize(env);
    const current = await store.latest();
    const model = new LlmClient(
      pool,
      {
        ...env,
        ...(current ? ModelSettings.environment(current.configuration) : {}),
      },
      transport,
      true,
    );
    model.#configuration = store;
    return model;
  }
  get environment() {
    const config = this.#configuration && configurationScope.getStore();
    return config
      ? {
          ...this.#baseEnvironment,
          ...ModelSettings.environment(
            config.configuration,
            config.billingVersion,
          ),
        }
      : this.#baseEnvironment;
  }
  get settings() {
    return this.settingsFor();
  }
  get configurationVersion() {
    return this.#configuration
      ? (configurationScope.getStore()?.version ?? null)
      : null;
  }
  async settingsAt(
    target: LlmTarget,
    id: string,
    database: Pick<pg.Pool, "query">,
  ) {
    if (!this.#configuration) return this.settingsFor(target);
    const snapshot = await this.#configuration.capture(
      id,
      database,
      configurationScope.getStore()?.version,
      configurationScope.getStore()?.billingVersion,
    );
    if (!snapshot) throw new Error("モデルの運用設定を有効にしてください");
    return this.#targetSettings(
      {
        ...this.#baseEnvironment,
        ...ModelSettings.environment(
          snapshot.configuration,
          snapshot.billingVersion,
        ),
      },
      target,
    );
  }
  async run<T>(
    id: string,
    work: () => Promise<T>,
    worldId?: string,
    userId?: string,
    authority?: Authority,
  ): Promise<T> {
    return ExecutionBudget.run(
      this.ledger.pool,
      id,
      async () => {
        if (!this.#configuration || configurationScope.getStore() !== undefined)
          return work();
        const child = await this.#configuration.capture(id),
          rootId = ExecutionBudget.id!;
        const snapshot =
          rootId === id
            ? child
            : await this.#configuration.capture(
                rootId,
                undefined,
                child?.version,
                child?.billingVersion,
              );
        return configurationScope.run(snapshot ?? null, work);
      },
      worldId,
      userId,
      authority,
    );
  }
  bind<A extends unknown[], R>(work: (...args: A) => R) {
    const current = configurationScope.getStore();
    return ExecutionBudget.bind(
      current === undefined
        ? work
        : (...args: A) => configurationScope.run(current, () => work(...args)),
    );
  }
  settingsFor(target: LlmTarget = "default", diceModel?: string) {
    if (this.#configuration && configurationScope.getStore() === null)
      throw new Error("モデルの運用設定を有効にしてください");
    return this.#targetSettings(this.environment, target, diceModel);
  }
  #targetSettings(
    env: NodeJS.ProcessEnv,
    target: LlmTarget,
    diceModel = env.LLM_DICE_MODEL,
  ) {
    if (target !== "dice") return settings(env, target);
    // 判定用のモデルも、モデル名から決まるプロバイダーへ送る。
    const provider = providerFor(z.string().min(1).parse(diceModel));
    return settings(
      {
        ...env,
        LLM_DICE_MODEL: diceModel,
        LLM_DICE_REASONING_EFFORT: env.LLM_DICE_REASONING_EFFORT || "max",
        ...(this.#configuration && {
          [`${provider.toUpperCase()}_API_KEY`]: "stored-credential",
        }),
      },
      "dice",
    );
  }
  get requestedVersion() {
    return this.settings.version;
  }
  async apiKey(provider: Provider) {
    const key =
      (await this.#configuration?.secret(provider)) ??
      this.#baseEnvironment[`${provider.toUpperCase()}_API_KEY`];
    if (!key) throw new Error(`${provider}のAPIキーを設定してください`);
    return key;
  }
  async headers(provider: Provider, suppliedKey?: string) {
    const key = suppliedKey ?? (await this.apiKey(provider));
    return provider === "anthropic"
      ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
      : { Authorization: `Bearer ${key}` };
  }
  async verifyModel(target: LlmTarget = "default") {
    const config = this.settingsFor(target);
    const response = await this.transport(`${config.baseUrl}/models`, {
      headers: await this.headers(config.provider),
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw new Error(`モデル一覧を取得できません: HTTP ${response.status}`);
    const body = z
      .object({ data: z.array(z.object({ id: z.string() })) })
      .parse(await response.json());
    if (
      !body.data.some(
        (item) =>
          item.id === config.model ||
          (config.provider === "gemini" &&
            item.id === `models/${config.model}`),
      )
    )
      throw new Error("指定モデルのAPI識別子が利用できません");
    return { requestedVersion: config.version, apiModel: config.model };
  }
  get decision() {
    return decisionSettings(this.environment);
  }
  // 判断モデルに、状態についてのはい／いいえの質問を送り、質問ごとの「はい」の確率を返す。
  // 判断モデルが未設定ならundefinedを返す。文章は生成されない。
  // 設定した順に尋ね、月次クレジットの残りが無いか回答を得られないモデルは次へ進む。
  // 見送りと失敗も台帳に残るため、再送でも同じ順をたどる。
  async decide(
    baseId: string,
    role: string,
    state: unknown,
    questions: Record<
      string,
      { instructions: string; criteria: { true: string; false: string } }
    >,
    reuseMinutes?: number,
  ): Promise<Record<string, number> | undefined> {
    const models = this.decision?.models;
    if (!models) return undefined;
    const last = models.at(-1)!;
    const request = decisionRequest(last, state, questions);
    if (
      (selection.getStore() || role === "world-dice-fields") &&
      !withinDecisionLimit(request)
    )
      return undefined;
    const prior = await this.ledger.priorDecision(baseId);
    const call: DecisionCall = { id: baseId, role, hash: "" };
    selection.getStore()?.calls?.push(call);
    // 送信内容をIDに含める前の記録は、最後のモデルへの要求だけにある。
    for (const model of prior ? [last] : models)
      try {
        return await this.#decideWith(
          baseId,
          { ...request, model },
          model !== last,
          call,
          prior,
          reuseMinutes,
        );
      } catch (error) {
        if (model === last || error instanceof ModelCallInProgress) throw error;
      }
  }
  async #decideWith(
    baseId: string,
    request: ReturnType<typeof decisionRequest>,
    canFailOver: boolean,
    call: DecisionCall,
    prior: { hash: string } | undefined,
    reuseMinutes?: number,
  ) {
    const { model, questions } = request;
    const { role } = call;
    const openai = profiles[model]?.provider === "openai";
    const provider = openai ? "openai" : "openrouter";
    // 再送・回答再利用の鍵は境界を設ける前の並びを保つ。
    const decision = openai ? openaiDecision(request) : undefined;
    const original = JSON.stringify(decision ?? request);
    const stored = {
      role,
      request: { model, body: original },
      connection: { provider, api: "decisions" },
    };
    const digest = (value: unknown) =>
      createHash("sha256").update(canonical(value)).digest("hex");
    // #1542 より前の形式は送信順を復元できない。同一申請の再開時だけ
    // 当時の形式で照合し、別申請の回答キャッシュには使わない。
    const legacy = { ...stored, request };
    const input = prior && prior.hash === digest(legacy) ? legacy : stored;
    const hash = digest(input);
    const id = prior ? baseId : derivedId(`${baseId}:${hash}`);
    Object.assign(call, { id, hash });
    // 同じ世界に同じ文字列を送り、指定した分のうちに全問の回答があれば、送らずにそれを使う。
    if (!prior && reuseMinutes) {
      const recent = await this.ledger.recentDecision(hash, reuseMinutes);
      const answers =
        recent && (JSON.parse(recent.content) as Record<string, number>);
      if (answers && Object.keys(questions).every((key) => key in answers)) {
        Object.assign(call, { reused: recent.id, answers });
        return answers;
      }
    }
    const content =
      decision && role === "world-dice-fields" && diceContent(request.state);
    const sent = content
      ? JSON.stringify({ ...decision, input: [{ role: "user", content }] })
      : original;
    if (content) stored.request.body = sent;
    const credit = canFailOver
      ? (await this.#configuration?.latest())?.configuration.fallbacks
          ?.monthlyCreditsUsd?.[provider]
      : undefined;
    call.answers = await this.limits.run(
      {
        name: `${provider}:${model}`,
        key: () => this.apiKey(provider),
        request,
        maxOutput: 0,
        cached: false,
      },
      async (quota) => {
        const saved = await this.ledger.reserve(
          id,
          hash,
          0,
          input,
          undefined,
          undefined,
          credit === undefined
            ? undefined
            : { provider, limitNano: Math.round(credit * NANO_USD) },
        );
        if (saved) return JSON.parse(saved.content) as Record<string, number>;
        const result = await this.ledger.track(id, async () => {
          const started = performance.now(),
            elapsed = () => Math.round(performance.now() - started);
          let stage: "transport" | "body" | "format" | "settlement" =
            "transport";
          let httpStatus: number | undefined;
          let providerResponseId: string | undefined;
          try {
            const send =
              this.transport === fetch ? generationFetch : this.transport;
            quota.sent();
            const response = await send(
              openai
                ? "https://api.openai.com/v1/decisions"
                : "https://openrouter.ai/api/alpha/decisions",
              {
                method: "POST",
                headers: {
                  ...(await this.headers(provider, quota.key)),
                  "Content-Type": "application/json",
                },
                body: sent,
                signal: AbortSignal.timeout(10000),
              },
            ).catch((error: unknown) => {
              if (error instanceof UnsentGeneration) return error;
              throw error;
            });
            if (response instanceof UnsentGeneration) {
              stage = "settlement";
              await this.ledger.settle(
                id,
                0,
                {
                  error: response.message,
                  // 次のモデルへ進むときは、再送で元のモデルへ戻らないよう失敗として残す。
                  ...(!canFailOver && {
                    rejection: { type: "unsent", code: response.code },
                  }),
                },
                elapsed(),
              );
              quota.used(0);
              return { error: response };
            }
            httpStatus = response.status;
            if (!response.ok) {
              const error = `判断APIがHTTP ${response.status}を返しました`;
              let diagnostic:
                | { body: string | null; providerCode?: string | number }
                | undefined;
              if (response.status === 400) {
                const body = await response.text().catch(() => null);
                diagnostic = { body };
                try {
                  const code: unknown = JSON.parse(body ?? "")?.error?.code;
                  if (typeof code === "number" || typeof code === "string")
                    diagnostic.providerCode = code;
                } catch {
                  // Keep the body even when it is not JSON.
                }
              }
              stage = "settlement";
              await this.ledger.settle(
                id,
                0,
                {
                  error,
                  httpStatus: response.status,
                  ...(diagnostic ? { diagnostic } : {}),
                },
                elapsed(),
              );
              return { error: new Error(error) };
            }
            stage = "body";
            const raw: unknown = await response.json();
            stage = "format";
            const identity = z.object({ id: z.string() }).safeParse(raw);
            providerResponseId = identity.data?.id;
            const body = z
              .object({
                // OpenAIの応答本文にはIDが無い。
                id: z
                  .string()
                  .default(response.headers.get("x-request-id") ?? ""),
                model: z.string(),
                usage: z.object({
                  input_tokens: count,
                  input_tokens_details: CacheDetails.nullish(),
                  output_tokens: count,
                  cost: openai
                    ? z.undefined().optional()
                    : z.number().nonnegative(),
                }),
              })
              .parse(raw);
            const details = openai
              ? body.usage.input_tokens_details
              : undefined;
            const hit = details?.cached_tokens ?? 0;
            const usage = {
              prompt_tokens: body.usage.input_tokens,
              completion_tokens: body.usage.output_tokens,
              prompt_cache_hit_tokens: hit,
              prompt_cache_miss_tokens: count.parse(
                body.usage.input_tokens - hit,
              ),
              ...cacheWrites(details),
            };
            const rates = profiles[model]!;
            const charged = count.parse(
              body.usage.cost === undefined
                ? calculatedCharge(usage, {
                    inputMiss: rates.inputMiss,
                    inputHit: rates.inputHit,
                    output: 0,
                    cacheWrite30m: rates.inputMiss * 1.25,
                  })
                : Math.ceil(body.usage.cost * NANO_USD),
            );
            const probability = z.number().min(0).max(1);
            const parsed = openai
              ? z
                  .object({
                    answers: z
                      .array(z.object({ name: z.string(), probability }))
                      .transform((rows) =>
                        Object.fromEntries(
                          rows.map((a) => [a.name, { noul: a.probability }]),
                        ),
                      ),
                  })
                  .safeParse(raw)
              : z
                  .object({
                    answers: z.record(
                      z.string(),
                      z.object({ noul: probability }),
                    ),
                  })
                  .safeParse(raw);
            const metadata = {
              id: body.id,
              model: body.model,
              usage,
            };
            quota.used(body.usage.input_tokens);
            const answers = parsed.success
              ? Object.fromEntries(
                  Object.entries(parsed.data.answers).map(([key, a]) => [
                    key,
                    a.noul,
                  ]),
                )
              : undefined;
            const error = "判断APIの回答形式を確認できません";
            stage = "settlement";
            await this.ledger.settle(
              id,
              charged,
              answers
                ? {
                    ...metadata,
                    content: JSON.stringify(answers),
                    finishReason: "stop",
                  }
                : {
                    ...metadata,
                    error,
                    httpStatus,
                    diagnostic: {
                      stage: "format",
                      errorName: "ZodError",
                      providerResponseId,
                    },
                  },
              elapsed(),
            );
            return answers ? { answers } : { error: new Error(error) };
          } catch (error) {
            const cause = error instanceof Error ? error.cause : undefined;
            const withCode = z.object({ code: z.string() });
            const code =
              withCode.safeParse(cause).data?.code ??
              withCode.safeParse(error).data?.code;
            throw new UncertainResponse(
              {
                stage,
                errorName: error instanceof Error ? error.name : "unknown",
                code,
                elapsedMs: elapsed(),
                httpStatus,
                providerResponseId,
              },
              "判断APIの応答または費用を確認できません",
            );
          }
        });
        if (result.error) throw result.error;
        return result.answers;
      },
    );
    return call.answers;
  }
  async complete(
    id: string,
    role: string,
    messages: ChatMessage[],
    target: LlmTarget = "default",
    effortTarget: LlmTarget = target,
    formatAttempts = 0,
    validate?: (content: string) => unknown,
    // 出力上限で途中まで書いた応答を、形式の誤りとして出し直す。
    // 指定しない呼び出し元は、未完了の応答を受け取って自分で保留する。
    retryCutOff = false,
    npc?: { world_id: string; actor_id: string },
    npcDecision?: NpcDecision,
  ): Promise<SavedCompletion> {
    if (this.#configuration && configurationScope.getStore() === undefined)
      return this.run(id, () =>
        this.complete(
          id,
          role,
          messages,
          target,
          effortTarget,
          formatAttempts,
          validate,
          retryCutOff,
          npc,
          npcDecision,
        ),
      );
    let diceAssembly: DiceAssembly | undefined;
    // 旧版の探索・対抗・隠密は、修復分を含めて台帳からだけ再生する。
    const replayOnly =
      role === "world-explore-dice" ||
      role === "world-opposition-dice" ||
      role === "world-stealth-dice";
    if (role === "world-creation-dice" || replayOnly) {
      const previous = (await this.ledger.input(id)) as StoredInput | undefined;
      if (replayOnly && !previous)
        throw new Error("旧判定の保存記録がありません");
      const hash = createHash("sha256")
        .update(canonical(messages))
        .digest("hex");
      if (previous?.diceAssembly) {
        if (previous.role !== role || previous.diceAssembly.inputHash !== hash)
          throw new Error("同じ呼出しIDに異なる要求を使用できません");
        diceAssembly = previous.diceAssembly;
        messages = messages.map((m, i) => ({
          ...m,
          content: previous.sourceMessages![i]!.content,
        }));
      } else if (!previous && this.environment.LLM_DICE_MODEL) {
        const fieldId = (data: unknown) =>
          derivedId(
            id +
              ":fields:" +
              createHash("sha256").update(canonical(data)).digest("hex"),
          );
        const optional = async <T>(work: () => Promise<T>) => {
          try {
            return await ExecutionBudget.withCallReserve(1, work);
          } catch (error) {
            if (
              error instanceof ExecutionLimit ||
              (error instanceof Error &&
                error.message.startsWith("判断APIがHTTP "))
            )
              return undefined;
            throw error;
          }
        };
        const prepared = await prepareDiceAdjudication(
          messages,
          this.settingsFor("dice").model,
          hash,
          (state, questions) =>
            optional(() =>
              this.decide(
                fieldId([state, questions]),
                "world-dice-fields",
                state,
                questions,
              ),
            ),
        );
        diceAssembly = prepared.assembly;
        messages = prepared.messages;
      }
    }
    const stateRepair =
      diceAssembly && role === "world-opposition-dice"
        ? preserveDiceStates(messages, diceAssembly)
        : undefined;
    let upper = false,
      previous: ResponseFormatError | undefined;
    const formatHistory: string[] = [];
    const structured =
      /^(scene-|world-|initial-|narrative-inspection$|intent$)/.test(role);
    // 担当NPCの判断と出現個体の受領判断は、専用モデルがあればそれを先に使う。
    // 出現個体の行動選択（world-instant-npc）は下位モデルのままにする。
    // 専用モデルは、接続先があればローカルのサーバー、なければモデル名から決まるAPIへ送る。
    const routing = this.#actorRouting;
    const actorModel =
      role === "world-server-npc" &&
      npc &&
      routing?.models[`${npc.world_id}/${npc.actor_id}`];
    const env =
      actorModel && routing
        ? {
            ...this.#baseEnvironment,
            LLM_NPC_PRIMARY_MODEL: "",
            LLM_NPC_FALLBACK_MODEL: "",
            LLM_NPC_BASE_URL: routing.baseUrl,
            LLM_NPC_API_KEY: routing.apiKey,
            LLM_NPC_MODEL: actorModel,
          }
        : this.#baseEnvironment;
    const npcPrimary =
      (role === "world-server-npc" && env.LLM_NPC_PRIMARY_MODEL) || undefined;
    const npcModel =
      npcPrimary ||
      (role === "world-server-npc" && env.LLM_NPC_MODEL) ||
      undefined;
    const dicePrimary = primaryDiceModel(env, role);
    const fallbackRoute = dicePrimary ? "creation" : "npc";
    const localNpc = !npcPrimary && !!npcModel && !!env.LLM_NPC_BASE_URL;
    const fallbackModel = npcPrimary
      ? env.LLM_NPC_MODEL
      : npcModel
        ? env.LLM_NPC_FALLBACK_MODEL
        : undefined;
    const fallbacks = actorModel
      ? undefined
      : configurationScope.getStore()?.configuration.fallbacks;
    const configured = dicePrimary
      ? fallbacks?.diceFallbacks
      : npcModel
        ? fallbacks?.npcFallbacks
        : undefined;
    const routes: ModelRoute[] = [
      { modelOverride: npcModel ?? dicePrimary, localNpc },
      ...(configured
        ? configured.map((configuredModel) => ({ configuredModel }))
        : fallbackModel || dicePrimary || npcPrimary
          ? [{ modelOverride: fallbackModel }]
          : []),
    ];
    // 順番待ちが上限を超えた判断は、専用モデルを待たずに切り替え先へ送る。
    const maxWait = Number(env.LLM_NPC_MAX_WAIT_SECONDS);
    const waiting =
      (configured ? !!npcModel : !!fallbackModel) &&
      maxWait > 0 &&
      (npcWait.getStore() ?? 0) > maxWait;
    let routeIndex = waiting && !configured ? 1 : 0;
    for (let attempt = formatAttempts; attempt < 4; attempt++) {
      const repair = attempt === 3;
      if (repair || previous?.missingBody) upper = true;
      const input: ChatMessage[] =
        previous && !previous.missingBody
          ? [
              ...messages,
              {
                role: "assistant",
                content:
                  previous.body ??
                  (typeof previous.raw === "string"
                    ? previous.raw
                    : canonical(previous.raw)),
              },
              {
                role: "user",
                content: JSON.stringify({
                  validationErrors: previous.message,
                  instruction: repair
                    ? "直前の未表示の応答を、元の入力と出力形式に沿って再解釈してください。意味の評価や改善は行わず、指定のJSONだけを返してください。"
                    : "直前の未表示の応答は形式が不正です。元の入力と出力形式に沿ってJSONを返してください。",
                }),
              },
            ]
          : messages;
      try {
        const call =
          attempt > formatAttempts ? derivedId(`${id}:format:${attempt}`) : id;
        const frozen =
          attempt > formatAttempts
            ? await this.ledger.savedInput(call)
            : undefined;
        if (replayOnly && previous && !frozen)
          throw new Error("旧判定の修復記録がありません");
        // A repair written by an older worker retains its exact saved request.
        let response: SavedCompletion;
        for (;;) {
          const canFailOver = routeIndex + 1 < routes.length;
          try {
            response =
              routeIndex === 0 && frozen
                ? (await this.ledger.reserve(
                    call,
                    frozen.hash,
                    0,
                    frozen.request,
                  ))!
                : await this.#complete(
                    routeIndex === 0
                      ? call
                      : derivedId(
                          `${call}:${fallbackRoute}-fallback${routeIndex === 1 ? "" : `:${routeIndex}`}`,
                        ),
                    role,
                    input,
                    diceAssembly ? "dice" : upper ? "resolution" : target,
                    diceAssembly ? "dice" : upper ? "resolution" : effortTarget,
                    diceAssembly,
                    {
                      ...routes[routeIndex],
                      canFailOver,
                      skipForWait: !!configured && waiting && routeIndex === 0,
                    },
                    env,
                    npcDecision,
                  );
            break;
          } catch (error) {
            if (!canFailOver || !(error instanceof PrimaryModelUnavailable))
              throw error;
            routeIndex++;
          }
        }
        if (response.formatError)
          throw new ResponseFormatError(
            response.rawResponse ?? response.content,
            !response.content.trim(),
            response.formatError,
            response.content,
          );
        if (!response.content.trim())
          throw new ResponseFormatError(
            response.rawResponse ?? response.content,
            true,
            "LLM応答に本文がありません",
          );
        if (retryCutOff && response.finishReason !== "stop")
          throw new ResponseFormatError(
            response.content,
            false,
            "出力上限に達して応答が途中で切れました",
            response.content,
          );
        let parsed: unknown;
        if (structured && response.finishReason === "stop") {
          try {
            parsed = parseOutput(response.content);
          } catch {
            throw new ResponseFormatError(
              response.content,
              false,
              "LLM応答がJSONではありません",
            );
          }
        }
        let content = response.content;
        if ((validate || diceAssembly) && response.finishReason === "stop") {
          try {
            if (diceAssembly) {
              const assembled = assembleDiceResult(
                parsed,
                role,
                diceAssembly,
                messages,
                attempt === formatAttempts,
              );
              stateRepair?.check(assembled);
              content = JSON.stringify(assembled);
            }
            validate?.(content);
          } catch (error) {
            if (
              !(error instanceof z.ZodError) &&
              !(error instanceof SyntaxError)
            )
              throw error;
            throw new ResponseFormatError(
              response.content,
              false,
              role.endsWith("-npc") && error instanceof z.ZodError
                ? z.prettifyError(error)
                : error.message,
            );
          }
        }
        return {
          ...response,
          content,
          ...(attempt > formatAttempts || upper
            ? {
                formatAttempts: attempt - formatAttempts,
                upperModel: upper,
                formatHistory,
              }
            : {}),
        };
      } catch (error) {
        if (error instanceof NpcRefusal && !repair) {
          messages = error.reselect(messages);
          previous = undefined;
          continue;
        }
        if (!(error instanceof ResponseFormatError) || repair) throw error;
        const body =
          error.body ?? (typeof error.raw === "string" ? error.raw : undefined);
        if (body?.trim()) {
          formatHistory.push(body);
          stateRepair?.remember(body);
        }
        previous = error;
      }
    }
    throw previous!;
  }
  async #complete(
    id: string,
    role: string,
    messages: ChatMessage[],
    target: LlmTarget = "default",
    effortTarget: LlmTarget = target,
    diceAssembly?: DiceAssembly,
    {
      localNpc = false,
      modelOverride,
      configuredModel,
      canFailOver = false,
      skipForWait = false,
    }: ModelRoute & { canFailOver?: boolean; skipForWait?: boolean } = {},
    env = this.#baseEnvironment,
    npcDecision?: NpcDecision,
  ): Promise<SavedCompletion> {
    z.uuid().parse(id);
    const cachedInput = await this.ledger.savedInput(id);
    const previous = cachedInput?.request as StoredInput | undefined;
    if (previous) {
      const original =
        previous.sourceMessages ??
        (previous.request.system !== undefined
          ? {
              system: previous.request.system,
              messages: previous.request.messages,
            }
          : (previous.request.messages ?? previous.request.input));
      const current =
        !previous.sourceMessages && previous.request.system !== undefined
          ? {
              system: messages
                .filter((m) => m.role === "system")
                .map((m) => m.content)
                .join("\n\n"),
              messages: messages.filter((m) => m.role !== "system"),
            }
          : messages;
      if (previous.role !== role || canonical(original) !== canonical(current))
        throw new Error("同じ呼出しIDに異なる要求を使用できません");
      return (await this.ledger.reserve(id, cachedInput!.hash, 0, previous))!;
    }
    const vertex =
      role === "world-server-npc" && !localNpc && modelOverride === museEmber
        ? this.#vertexMuse
        : undefined;
    const dicePrimary =
      !!modelOverride && modelOverride === primaryDiceModel(env, role);
    const npcPrimary =
      role === "world-server-npc" &&
      !!modelOverride &&
      modelOverride === env.LLM_NPC_PRIMARY_MODEL;
    const primaryLabel =
      role === "world-creation-dice" ? "生成判定のモデル" : "NPCの判断モデル";
    const npcModel = localNpc
      ? z.string().min(1).parse(env.LLM_NPC_MODEL)
      : undefined;
    const selected = npcModel
        ? {
            model: npcModel,
            version: npcModel,
            provider: "openai" as const,
            api: "chat-completions" as const,
            baseUrl: z.url().parse(env.LLM_NPC_BASE_URL).replace(/\/+$/, ""),
            context: 65536,
            maxOutput: 1536,
            inputMiss: 0,
            inputHit: 0,
            output: 0,
            effort: "none",
            initialEffort: "none",
            pricingDate: "2026-11-30",
            longContext: undefined,
            cacheStorage: undefined,
            cacheWrite5m: undefined,
            cacheWrite1h: undefined,
            cacheWrite30m: undefined,
            cacheWrite12h: undefined,
          }
        : vertex
          ? {
              ...settings({
                LLM_MODEL: museEmber,
                OPENROUTER_API_KEY: "vertex-adc",
                LLM_MAX_OUTPUT_TOKENS: "8192",
              }),
              model: vertexMuseId,
              version: vertexMuseId,
              baseUrl: vertex.baseUrl,
              api: "responses" as const,
              pricingDate: "2026-12-06",
            }
          : configuredModel
            ? ModelSettings.fallback(configuredModel)
            : modelOverride
              ? // 専用モデルはモデル名から決まるプロバイダーへ直接送る。
                settings({
                  LLM_MODEL: modelOverride,
                  [`${providerFor(modelOverride).toUpperCase()}_API_KEY`]:
                    await this.apiKey(providerFor(modelOverride)),
                  ...(dicePrimary
                    ? {
                        LLM_REASONING_EFFORT:
                          env.LLM_DICE_REASONING_EFFORT || "max",
                        LLM_MAX_OUTPUT_TOKENS: String(
                          this.settingsFor(target, diceAssembly?.model)
                            .maxOutput,
                        ),
                      }
                    : { LLM_MAX_OUTPUT_TOKENS: "8192" }),
                })
              : this.settingsFor(target, diceAssembly?.model),
      model = selected.model,
      provider = selected.provider,
      api = selected.api,
      maxOutput = selected.maxOutput;
    const effort =
      target === "dice"
        ? selected.effort
        : role === "initial-generation"
          ? selected.initialEffort
          : // 担当NPCの従来経路は、設定済みの推論量で送る。
            role === "world-server-npc" &&
              !npcPrimary &&
              !npcModel &&
              env.LLM_NPC_REASONING_EFFORT &&
              !configuredModel
            ? env.LLM_NPC_REASONING_EFFORT
            : !configuredModel && effortTarget !== target
              ? this.settingsFor(effortTarget).effort
              : selected.effort;
    // 送信時だけ短縮し、再送照合に使う元の入力と保存する応答は従来の形にする。
    const npcInput =
      role === "world-server-npc"
        ? messages.find(
            (message) =>
              message.role === "user" && message[stablePrefix] !== undefined,
          )
        : undefined;
    const npc =
      npcInput &&
      prepareNpcTurn(
        npcInput,
        !localNpc && (provider === "meta" || provider === "anthropic"),
        // 形式修復と最終試行には返信専用の文法を使う。
        provider === "meta" && messages.length === 2 && target !== "resolution",
      );
    const wire = messages.map((message) => {
      if (npc && message === npcInput) return npc.message;
      if (npc?.recipientSchema && message.role === "system")
        return {
          ...message,
          content:
            message.content +
            "\n送信形式は decision と workJson。decision.choice は availableOperations の choices から選び、宛先は引数に書かない。choices がなければ操作名を選ぶ。argsJson が true の操作と choices のない操作では、引数のJSONを文字列 argsJson に入れ、不要な任意項目は省く。それ以外は args に入れ、不要な任意項目は null。記憶の照会は choice が recall、argsJson が照会条件。記帳は work のJSONを文字列 workJson に入れ、記帳しない場合は null。",
        };
      if (
        message.role === "assistant" &&
        message.content.trimStart().startsWith("{")
      )
        return { ...message, content: compactJsonWhitespace(message.content) };
      return message;
    });
    const explicitDiceCache =
      provider === "openai" &&
      api === "responses" &&
      openAiExplicitCache(model);
    const dice =
      role === "world-creation-dice"
        ? prepareDicePrompt(wire, explicitDiceCache)
        : undefined;
    const prompt =
      dice ??
      (!localNpc && provider !== "deepseek"
        ? // The full world schema exceeds Anthropic's grammar limit; retain Zod validation.
          preparePrompt(
            wire,
            provider === "openrouter" ||
              ((api === "messages" ||
                (provider === "gemini" && role === "narrative-inspection")) &&
                [
                  "scene-resolve",
                  "scene-result",
                  "narrative-inspection",
                  "world-commit",
                  "initial-commit",
                ].includes(role)),
            ["intent", "scene-intent"].includes(role),
            provider === "anthropic" ||
              (provider === "openai" &&
                api === "responses" &&
                ["scene-background", "world-update"].includes(role)),
            provider === "openrouter",
          )
        : undefined);
    const rendered = prompt
      ? renderCachedPrompt(prompt, provider, api, model)
      : undefined;
    const strict =
      !vertex &&
      target !== "dice" &&
      provider === "openrouter" &&
      prompt?.format
        ? strictOutput(prompt.format.schema)
        : undefined;
    const streamChat =
      localNpc ||
      (provider === "openrouter" && api === "chat-completions" && !!strict);
    const cache = new PromptCache(this.ledger, this.transport);
    const candidate =
      provider === "gemini" && prompt && selected.cacheStorage !== undefined
        ? geminiCachePlan(prompt)
        : undefined;
    const gemini =
      candidate &&
      (candidate.prefix.systemInstruction || candidate.prefix.contents.length)
        ? candidate
        : undefined;
    const cacheName = gemini
      ? await cache.gemini(
          selected,
          await this.apiKey(provider),
          gemini,
          this.configurationVersion,
        )
      : undefined;
    const request = localNpc
      ? {
          model,
          messages: wire,
          stream: true,
          stream_options: { include_usage: true },
          response_format: { type: "json_object" },
          max_tokens: maxOutput,
          temperature: 0,
          chat_template_kwargs: { enable_thinking: false },
        }
      : api === "messages"
        ? {
            model,
            system:
              rendered?.system ??
              wire
                .filter((m) => m.role === "system")
                .map((m) => m.content)
                .join("\n\n"),
            messages:
              rendered?.messages ?? wire.filter((m) => m.role !== "system"),
            max_tokens: maxOutput,
            thinking: { type: effort === "none" ? "disabled" : "adaptive" },
            output_config: {
              ...(effort === "none" ? {} : { effort }),
              ...(npc?.recipientSchema
                ? {
                    format: {
                      type: "json_schema",
                      schema: npc.recipientSchema,
                    },
                  }
                : prompt?.format
                  ? { format: prompt.format }
                  : {}),
            },
            stream: true,
          }
        : api === "responses"
          ? {
              model,
              ...rendered,
              text: { format: { type: "json_object" } },
              reasoning: { effort },
              max_output_tokens: maxOutput,
              store: false,
              stream: false,
              ...(!vertex && { service_tier: "default" }),
            }
          : {
              model,
              ...rendered,
              ...(!prompt ? { messages: wire } : {}),
              ...(cacheName && gemini
                ? {
                    messages: gemini.tail,
                    extra_body: { google: { cached_content: cacheName } },
                  }
                : {}),
              response_format: npc?.recipientSchema
                ? {
                    type: "json_schema",
                    json_schema: {
                      name: "npc_decision",
                      strict: true,
                      schema: npc.recipientSchema,
                    },
                  }
                : target !== "dice" &&
                    (provider === "gemini" || provider === "openrouter") &&
                    prompt?.format
                  ? {
                      type: "json_schema",
                      json_schema: {
                        name: "narrative_inspection",
                        strict: true,
                        schema: strict?.schema ?? prompt.format.schema,
                      },
                    }
                  : { type: "json_object" },
              ...(provider === "deepseek"
                ? {
                    thinking: {
                      type: effort === "none" ? "disabled" : "enabled",
                    },
                    ...(effort === "none" ? {} : { reasoning_effort: effort }),
                  }
                : provider === "openrouter"
                  ? {
                      reasoning: { effort, exclude: true },
                      provider: {
                        require_parameters: true,
                        ...(this.#npcOpenRouterVertexOnly &&
                          role === "world-server-npc" &&
                          model === museEmber && {
                            order: ["google-vertex/global"],
                            allow_fallbacks: false,
                          }),
                      },
                    }
                  : { reasoning_effort: effort }),
              ...(provider === "openai"
                ? { max_completion_tokens: maxOutput }
                : { max_tokens: maxOutput }),
              stream: streamChat,
              ...(streamChat
                ? { stream_options: { include_usage: true } }
                : {}),
              ...(provider === "openai" ? { service_tier: "default" } : {}),
            };
    // Cache routing belongs to the sent request, outside the replay identity.
    const sentRequest =
      provider === "meta" &&
      (role === "world-server-npc" || role === "world-creation-dice")
        ? {
            ...request,
            prompt_cache_key: `gestaloka-${role}`,
          }
        : request;
    const connection: Connection = {
      baseUrl: selected.baseUrl,
      context: selected.context,
      inputMiss: selected.inputMiss,
      inputHit: selected.inputHit,
      output: selected.output,
      ...(vertex ? { longContext: vertexLongContext } : { provider }),
      api,
      ...(selected.cacheWrite5m === undefined
        ? {}
        : {
            cacheWrite5m: selected.cacheWrite5m,
            cacheWrite1h: selected.cacheWrite1h!,
          }),
      ...(selected.cacheWrite30m === undefined
        ? {}
        : {
            cacheWrite30m: selected.cacheWrite30m,
            cacheWrite12h: selected.cacheWrite12h!,
          }),
    };
    const stored = {
      ...(npcDecision && { npcDecision }),
      ...(diceAssembly && { diceAssembly }),
      ...(prompt || localNpc || npc ? { sourceMessages: messages } : {}),
      role,
      requestedVersion: selected.version,
      pricingDate: selected.pricingDate,
      ...(this.configurationVersion === null
        ? {}
        : { configurationVersion: this.configurationVersion }),
      request,
      connection,
    };
    const requestHash = () =>
      createHash("sha256")
        .update(prompt ? canonical(stored) : JSON.stringify(stored))
        .digest("hex");
    const skip = async (unavailable: string) =>
      (await this.ledger.reserve(
        id,
        requestHash(),
        0,
        { ...stored, request: sentRequest },
        undefined,
        undefined,
        { unavailable },
      ))!;
    if (skipForWait) return skip("NPCの判断モデルの待ち時間が上限を超えました");
    return this.limits.run(
      {
        name: `${provider}:${vertex ? museEmber : model}`,
        key: vertex
          ? vertex.accessToken
          : localNpc
            ? z.string().min(1).parse(env.LLM_NPC_API_KEY)
            : () => this.apiKey(provider),
        request: cacheName ? { ...request, ...rendered } : request,
        maxOutput,
        cached: false,
      },
      async (quota) => {
        const countedApi =
          provider === "anthropic" && api === "messages"
            ? "messages/count_tokens"
            : provider === "openai" && api === "responses"
              ? "responses/input_tokens"
              : null;
        const countInput = async () => {
          if (gemini)
            return cache.countGemini(selected, quota.key, {
              ...gemini.full,
              ...(prompt?.format
                ? {
                    generationConfig: {
                      responseMimeType: "application/json",
                      responseJsonSchema: prompt.format.schema,
                    },
                  }
                : {}),
            });
          if (!countedApi) return undefined;
          const input = Object.fromEntries(
            Object.entries(request).filter(
              ([key]) =>
                ![
                  "max_tokens",
                  "max_output_tokens",
                  "stream",
                  "store",
                  "service_tier",
                  "prompt_cache_options",
                  "prompt_cache_key",
                ].includes(key),
            ),
          );
          const counted = await this.transport(
            `${connection.baseUrl}/${countedApi}`,
            {
              method: "POST",
              headers: {
                ...(await this.headers(provider, quota.key)),
                "Content-Type": "application/json",
              },
              body: JSON.stringify(input),
              signal: AbortSignal.timeout(30000),
            },
          );
          if (!counted.ok)
            throw new Error(
              `入力トークン数を確認できません: HTTP ${counted.status}。生成は送信していません`,
            );
          return z.object({ input_tokens: count }).parse(await counted.json())
            .input_tokens;
        };
        let inputTokens: number | undefined;
        try {
          inputTokens = await countInput();
        } catch (error) {
          if (!configuredModel || !canFailOver) throw error;
          return skip("切り替え先の入力トークン数を確認できません");
        }
        if (
          inputTokens !== undefined &&
          selected.longContext &&
          inputTokens > selected.longContext.threshold
        ) {
          for (const key of [
            "inputMiss",
            "inputHit",
            "cacheWrite5m",
            "cacheWrite1h",
            "cacheWrite30m",
            "cacheWrite12h",
          ] as const)
            if (connection[key] !== undefined)
              connection[key] *= selected.longContext.input;
          connection.output *= selected.longContext.output;
        }
        const hash = requestHash();
        const credit = configuredModel
          ? configurationScope.getStore()?.configuration.fallbacks
              ?.monthlyCreditsUsd?.[provider]
          : undefined;
        const cached = await this.ledger.reserve(
          id,
          hash,
          Math.ceil(
            ((inputTokens ?? connection.context) *
              Math.max(
                connection.inputMiss,
                connection.inputHit,
                connection.cacheWrite5m ?? 0,
                connection.cacheWrite1h ?? 0,
                connection.cacheWrite30m ?? 0,
                connection.cacheWrite12h ?? 0,
              ) +
              maxOutput * connection.output) *
              (connection.longContext?.multiplier ?? 1),
          ),
          { ...stored, request: sentRequest },
          inputTokens,
          provider === "openai"
            ? "openai-input-tokens"
            : provider === "gemini"
              ? "gemini-count-tokens"
              : "anthropic-count-tokens",
          credit === undefined
            ? undefined
            : { provider, limitNano: Math.round(credit * NANO_USD) },
        );
        if (cached) return cached;
        return this.ledger.track(id, async () => {
          const started = performance.now();
          const path =
            api === "messages"
              ? "messages"
              : api === "responses"
                ? "responses"
                : "chat/completions";
          quota.sent();
          // 次の候補があるモデルの無応答は、60秒で打ち切って候補へ送る。
          const deadline = responseDeadline(
            api === "messages",
            canFailOver ? 60_000 : undefined,
          );
          let received: unknown;
          let interrupted = false;
          let contextRejection:
            { httpStatus: number; message: string } | undefined;
          try {
            const send =
              this.transport === fetch ? generationFetch : this.transport;
            const response = await send(`${connection.baseUrl}/${path}`, {
              method: "POST",
              headers: {
                ...(vertex
                  ? {
                      Authorization: `Bearer ${quota.key}`,
                      "x-goog-user-project": vertex.project,
                    }
                  : await this.headers(provider, quota.key)),
                "Content-Type": "application/json",
              },
              body: JSON.stringify(sentRequest),
              signal: deadline.signal,
            }).catch((error: unknown) => {
              if (canFailOver)
                throw new PrimaryModelUnavailable(
                  `${primaryLabel}への接続に失敗しました`,
                  { cause: error },
                );
              throw error;
            });
            if (!response.ok) {
              if (localNpc && response.status === 400) {
                const rejected = z
                  .object({
                    error: z.object({
                      message: z.string(),
                      param: z.literal("input_tokens"),
                      type: z.literal("BadRequestError"),
                    }),
                  })
                  .safeParse(
                    await response
                      .clone()
                      .json()
                      .catch(() => null),
                  );
                if (
                  rejected.success &&
                  /^This model's maximum context length is \d+ tokens\./.test(
                    rejected.data.error.message,
                  )
                ) {
                  contextRejection = {
                    httpStatus: response.status,
                    message: rejected.data.error.message,
                  };
                }
              }
              if (canFailOver || contextRejection) {
                await response.body?.cancel().catch(() => {});
                throw new PrimaryModelUnavailable(
                  contextRejection
                    ? "NPCの判断モデルの入力がコンテキスト上限を超えました"
                    : `${primaryLabel}がHTTP ${response.status}を返しました`,
                );
              }
              const rejection = await this.ledger.reject(
                id,
                vertex ? "vertex" : provider,
                response.clone(),
                Math.round(performance.now() - started),
              );
              if (rejection) {
                quota.used(0);
                throw new ModelCallWithoutAnswer(rejection);
              }
              throw new UncertainResponse(
                {
                  type: "http",
                  provider,
                  model,
                  httpStatus: response.status,
                  requestId:
                    response.headers.get("x-request-id") ??
                    response.headers.get("request-id"),
                  contentType: response.headers.get("content-type"),
                  body: await response.text().catch(() => null),
                },
                `LLM要求の結果を確定できません: HTTP ${response.status}。予約枠は保持します`,
              );
            }
            const raw: unknown = await (
              (api === "messages" || streamChat) &&
              response.headers
                .get("content-type")
                ?.includes("text/event-stream")
                ? api === "messages"
                  ? streamedMessage(response, deadline.touch)
                  : streamedChat(response, deadline.touch, () => {
                      interrupted = true;
                      deadline.cancel();
                    })
                : new Response(
                    response.body?.pipeThrough(
                      new TransformStream<Uint8Array, Uint8Array>({
                        transform(chunk, controller) {
                          deadline.touch();
                          controller.enqueue(chunk);
                        },
                      }),
                    ),
                  )
                    .text()
                    .then((text) => {
                      try {
                        return JSON.parse(text) as unknown;
                      } catch {
                        throw new ResponseFormatError(
                          text,
                          !text.trim(),
                          "LLM応答の受信本文がJSONではありません",
                        );
                      }
                    })
            ).catch((error: unknown) => {
              if (error instanceof ResponseFormatError) throw error;
              if (canFailOver)
                throw new PrimaryModelUnavailable(
                  `${primaryLabel}の応答を受信できませんでした`,
                  { cause: error },
                );
              if (error instanceof UncertainResponse) throw error;
              throw new UncertainResponse(
                {
                  requestId: response.headers.get("request-id"),
                  contentType: response.headers.get("content-type"),
                  errorName: error instanceof Error ? error.name : "unknown",
                  timeoutKind: deadline.timeoutKind,
                  receivedChunks: deadline.receivedChunks,
                  ...(error instanceof z.ZodError
                    ? {
                        issues: error.issues.map(({ code, path }) => ({
                          code,
                          path,
                        })),
                      }
                    : {}),
                },
                deadline.signal.aborted
                  ? "LLM応答の待機上限に達しました。予約枠は保持します"
                  : undefined,
              );
            });
            received = raw;
            const interruptedError = () => {
              const content = (raw as Awaited<ReturnType<typeof streamedChat>>)
                .choices[0]!.message.content;
              return new ResponseFormatError(
                raw,
                !content.trim(),
                JSON_WHITESPACE_ERROR,
                content,
              );
            };
            let completion: SavedCompletion;
            if (api === "messages") {
              const result = MessageResponse.parse(raw);
              completion = {
                id: result.id,
                model: result.model,
                content: result.content
                  .filter((c) => c.type === "text")
                  .map((c) => c.text ?? "")
                  .join(""),
                finishReason:
                  result.stop_reason === "end_turn"
                    ? "stop"
                    : (result.stop_reason ?? "incomplete"),
                usage: messageUsage(result.usage),
              };
            } else if (api === "responses") {
              const result = ResponsesResponse.parse(raw),
                hit = result.usage.input_tokens_details?.cached_tokens ?? 0;
              completion = {
                id: result.id,
                model: result.model,
                content: result.output
                  .filter((o) => o.type === "message")
                  .flatMap((o) => o.content ?? [])
                  .filter((c) => c.type === "output_text")
                  .map((c) => c.text ?? "")
                  .join(""),
                finishReason:
                  result.status === "completed" ? "stop" : result.status,
                usage: {
                  prompt_tokens: result.usage.input_tokens,
                  completion_tokens: result.usage.output_tokens,
                  prompt_cache_hit_tokens: hit,
                  prompt_cache_miss_tokens: result.usage.input_tokens - hit,
                  ...cacheWrites(result.usage.input_tokens_details),
                  ...(result.usage.output_tokens_details?.reasoning_tokens ===
                  undefined
                    ? {}
                    : {
                        reasoning_tokens:
                          result.usage.output_tokens_details.reasoning_tokens,
                      }),
                },
              };
            } else {
              const parsed = ChatResponse.safeParse(raw);
              if (!parsed.success)
                throw interrupted ? interruptedError() : parsed.error;
              const result = parsed.data,
                usage = result.usage;
              if (
                (provider !== "deepseek" && usage.total_tokens === undefined) ||
                (usage.total_tokens !== undefined &&
                  usage.total_tokens <
                    usage.prompt_tokens + usage.completion_tokens)
              )
                throw interrupted
                  ? interruptedError()
                  : new Error(
                      "LLMの総使用量を確認できません。予約枠は保持します",
                    );
              const hit =
                usage.prompt_cache_hit_tokens ??
                usage.prompt_tokens_details?.cached_tokens ??
                0;
              completion = {
                id: result.id,
                model: result.model,
                content: result.choices[0]!.message.content ?? "",
                finishReason: result.choices[0]!.finish_reason,
                usage: {
                  prompt_tokens: usage.prompt_tokens,
                  completion_tokens: Math.max(
                    usage.completion_tokens,
                    (usage.total_tokens ?? 0) - usage.prompt_tokens,
                  ),
                  prompt_cache_hit_tokens: hit,
                  prompt_cache_miss_tokens:
                    usage.prompt_cache_miss_tokens ?? usage.prompt_tokens - hit,
                  ...(provider === "openai"
                    ? cacheWrites(usage.prompt_tokens_details)
                    : {}),
                  ...(usage.completion_tokens_details?.reasoning_tokens ===
                  undefined
                    ? {}
                    : {
                        reasoning_tokens:
                          usage.completion_tokens_details.reasoning_tokens,
                      }),
                },
              };
            }
            if (npc && completion.finishReason === "stop") {
              try {
                completion.content = npc.resolve(completion.content);
              } catch (error) {
                completion.formatError = `担当NPCの選択を復元できません: ${error instanceof Error ? error.message : String(error)}`;
              }
            }
            const usage = completion.usage;
            if (interrupted) {
              completion.formatError = JSON_WHITESPACE_ERROR;
              completion.rawResponse = raw;
            }
            if (!completion.content.trim()) completion.rawResponse = raw;
            if (prompt && completion.finishReason === "stop") {
              try {
                const content = strict
                  ? JSON.stringify(
                      strict.decode(parseOutput(completion.content)),
                    )
                  : completion.content;
                completion.content = JSON.stringify(parseOutput(content));
              } catch (error) {
                if (strict)
                  completion.formatError = `応答の復元に失敗しました: ${error instanceof Error ? error.message : String(error)}`;
              }
            }
            quota.used(usage.prompt_tokens + usage.completion_tokens);
            if (
              usage.prompt_cache_hit_tokens + usage.prompt_cache_miss_tokens !==
                usage.prompt_tokens ||
              usage.prompt_cache_miss_tokens < 0 ||
              usage.prompt_cache_hit_tokens > usage.prompt_tokens
            )
              throw interrupted
                ? interruptedError()
                : new Error(
                    "LLMの使用量内訳が整合しません。予約枠は保持します",
                  );
            await this.ledger.settle(
              id,
              calculatedCharge(usage, connection),
              completion,
              Math.round(performance.now() - started),
            );
            return completion;
          } catch (error) {
            if (error instanceof PrimaryModelUnavailable) {
              await this.ledger.settle(
                id,
                0,
                {
                  error: error.message,
                  rejection: dicePrimary
                    ? "primary-model-unavailable"
                    : "local-npc-unavailable",
                  ...(contextRejection && {
                    httpStatus: contextRejection.httpStatus,
                    diagnostic: contextRejection,
                  }),
                },
                Math.round(performance.now() - started),
              );
              quota.used(0);
              throw error;
            }
            if (error instanceof UnsentGeneration) {
              await this.ledger.settle(
                id,
                0,
                {
                  error: error.message,
                  rejection: { type: "unsent", code: error.code },
                },
                Math.round(performance.now() - started),
              );
              quota.used(0);
              throw error;
            }
            if (error instanceof z.ZodError && received !== undefined) {
              let text: string | null | undefined;
              if (api === "chat-completions") {
                const body = z
                  .object({
                    choices: z
                      .array(
                        z.object({
                          message: z.object({ content: z.string().nullish() }),
                        }),
                      )
                      .default([]),
                  })
                  .safeParse(received);
                text = body.success
                  ? body.data.choices[0]?.message.content
                  : undefined;
              } else if (api === "messages") {
                const body = MessageResponse.pick({ content: true }).safeParse(
                  received,
                );
                text = body.success
                  ? body.data.content
                      .filter((c) => c.type === "text")
                      .map((c) => c.text ?? "")
                      .join("")
                  : undefined;
              } else {
                const body = ResponsesResponse.pick({ output: true }).safeParse(
                  received,
                );
                text = body.success
                  ? body.data.output
                      .flatMap((o) => o.content ?? [])
                      .filter((c) => c.type === "output_text")
                      .map((c) => c.text ?? "")
                      .join("")
                  : undefined;
              }
              throw new ResponseFormatError(
                received,
                !text?.trim(),
                error.message,
                text ?? undefined,
              );
            }
            if (
              deadline.signal.aborted &&
              !(error instanceof UncertainResponse)
            )
              throw new UncertainResponse(
                {
                  errorName: error instanceof Error ? error.name : "unknown",
                  timeoutKind: deadline.timeoutKind,
                  receivedChunks: deadline.receivedChunks,
                },
                "LLM応答の待機上限に達しました。予約枠は保持します",
              );
            throw error;
          } finally {
            deadline.close();
          }
        });
      },
    );
  }
}
export { LlmClient as DeepSeekClient };

export function calculatedCharge(
  usage: SavedCompletion["usage"],
  rates: Pick<
    Connection,
    | "inputMiss"
    | "inputHit"
    | "output"
    | "cacheWrite5m"
    | "cacheWrite1h"
    | "cacheWrite30m"
    | "cacheWrite12h"
    | "longContext"
  >,
) {
  const write5m = usage.cache_write_5m_tokens ?? 0,
    write1h = usage.cache_write_1h_tokens ?? 0,
    write30m = usage.cache_write_30m_tokens ?? 0,
    write12h = usage.cache_write_12h_tokens ?? 0;
  if (
    write5m + write1h + write30m + write12h > usage.prompt_cache_miss_tokens ||
    (usage.reasoning_tokens ?? 0) > usage.completion_tokens
  )
    throw new Error("LLMの使用量内訳が整合しません。予約枠は保持します");
  const multiplier =
    rates.longContext && usage.prompt_tokens > rates.longContext.threshold
      ? rates.longContext.multiplier
      : 1;
  return Math.round(
    multiplier *
      (usage.prompt_cache_hit_tokens * rates.inputHit +
        usage.prompt_cache_miss_tokens * rates.inputMiss +
        write5m * ((rates.cacheWrite5m ?? rates.inputMiss) - rates.inputMiss) +
        write1h * ((rates.cacheWrite1h ?? rates.inputMiss) - rates.inputMiss) +
        write30m *
          ((rates.cacheWrite30m ?? rates.inputMiss) - rates.inputMiss) +
        write12h *
          ((rates.cacheWrite12h ?? rates.inputMiss) - rates.inputMiss) +
        usage.completion_tokens * rates.output),
  );
}
