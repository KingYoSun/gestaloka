import type pg from "pg";
import { z } from "zod";
import { ExecutionBudget } from "../execution-budget.js";
import { ModelLimits } from "./limits.js";
import { WorldBudget } from "./world-budget.js";
import { defineSchema } from "../schema.js";

export const NANO_USD = 1_000_000_000;
export class BudgetUnavailable extends Error {}
export class ModelCallInProgress extends BudgetUnavailable {}
export class UnknownModelResult extends BudgetUnavailable {}
export class ModelCallWithoutAnswer extends Error {}
export class PrimaryModelUnavailable extends Error {}
class SkippedModel extends PrimaryModelUnavailable {}
export class UncertainResponse extends Error {
  constructor(
    readonly diagnostic: unknown,
    message = "LLM応答の形式を確認できません。予約枠は保持します",
  ) {
    super(message);
  }
}
export class ResponseFormatError extends UncertainResponse {
  constructor(
    readonly raw: unknown,
    readonly missingBody: boolean,
    message = "受信したLLM応答の形式を確認できません",
    readonly body?: string,
  ) {
    super(
      {
        type: "format",
        raw,
        missingBody,
        ...(body !== undefined ? { body } : {}),
      },
      message,
    );
  }
}
export type SavedCompletion = {
  rawResponse?: unknown;
  formatError?: string;
  formatAttempts?: number;
  formatHistory?: string[];
  upperModel?: boolean;
  id: string;
  model: string;
  content: string;
  finishReason: string;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    prompt_cache_hit_tokens: number;
    prompt_cache_miss_tokens: number;
    cache_write_5m_tokens?: number;
    cache_write_1h_tokens?: number;
    cache_write_30m_tokens?: number;
    cache_write_12h_tokens?: number;
    reasoning_tokens?: number;
    cache_storage_token_seconds?: number;
  };
};
type SavedResponse =
  | SavedCompletion
  | {
      error: string;
      id?: string;
      model?: string;
      usage?: SavedCompletion["usage"];
      rejection?: unknown;
      diagnostic?: unknown;
      httpStatus?: number;
      retryAfter?: string;
    };

const unsentCall = "response#>>'{rejection,type}'='unsent'";
export class BudgetLedger {
  constructor(
    readonly pool: pg.Pool,
    readonly budgetId: string,
    readonly limitNano: number | null,
    readonly modelLimits = new ModelLimits(pool),
  ) {}
  async setup() {
    await ExecutionBudget.setup(this.pool);
    await this.modelLimits.setup();
    await defineSchema(
      this.pool,
      `CREATE TABLE IF NOT EXISTS llm_budget (
      id text PRIMARY KEY, limit_nano bigint NOT NULL, used_nano bigint NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS llm_call (
      id uuid PRIMARY KEY, budget_id text NOT NULL REFERENCES llm_budget(id), hash text NOT NULL,
      reserved_nano bigint NOT NULL, charged_nano bigint, request jsonb NOT NULL,
      response jsonb, state text NOT NULL DEFAULT 'pending', elapsed_ms integer,
      created_at timestamptz NOT NULL DEFAULT now());`,
    );
    await this.pool.query(
      "ALTER TABLE llm_budget ALTER COLUMN limit_nano DROP NOT NULL",
    );
    await defineSchema(
      this.pool,
      `ALTER TABLE llm_call ADD COLUMN IF NOT EXISTS world_id uuid;
      ALTER TABLE llm_call ADD COLUMN IF NOT EXISTS user_id uuid,
        ADD COLUMN IF NOT EXISTS response_id uuid, ADD COLUMN IF NOT EXISTS operation_id uuid,
        ADD COLUMN IF NOT EXISTS delivery text NOT NULL DEFAULT 'unknown';
      ALTER TABLE llm_call ADD COLUMN IF NOT EXISTS reservation_basis jsonb;
      CREATE INDEX IF NOT EXISTS llm_call_time ON llm_call(created_at,id);
      CREATE INDEX IF NOT EXISTS llm_call_user ON llm_call(user_id,created_at,id);
      CREATE INDEX IF NOT EXISTS llm_call_response ON llm_call(response_id,created_at,id);
      CREATE INDEX IF NOT EXISTS llm_call_world ON llm_call(world_id,created_at);
      CREATE INDEX IF NOT EXISTS llm_call_decision ON llm_call(hash,created_at)
        WHERE request->'connection'->>'api'='decisions';
      CREATE INDEX IF NOT EXISTS llm_call_pending ON llm_call(created_at) WHERE state='pending';`,
    );
    await defineSchema(
      this.pool,
      `SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':llm_provider_month',0));
      CREATE TABLE IF NOT EXISTS llm_provider_month (
        provider text NOT NULL, month date NOT NULL, used_nano bigint NOT NULL,
        PRIMARY KEY(provider,month));
      DO $$ BEGIN
        IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='llm_call'::regclass
          AND tgname='llm_provider_month_cost') THEN
          LOCK TABLE llm_call IN SHARE ROW EXCLUSIVE MODE;
          INSERT INTO llm_provider_month(provider,month,used_nano)
            SELECT request#>>'{connection,provider}',
              date_trunc('month',created_at AT TIME ZONE 'Asia/Tokyo')::date,
              sum(CASE WHEN state='complete' THEN coalesce(charged_nano,0) ELSE reserved_nano END)
            FROM llm_call WHERE request#>>'{connection,provider}' IS NOT NULL
            GROUP BY 1,2;
          CREATE FUNCTION llm_provider_month_cost() RETURNS trigger LANGUAGE plpgsql AS $fn$
          DECLARE entry llm_call := CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
            service text := entry.request#>>'{connection,provider}';
            delta bigint := 0;
          BEGIN
            IF TG_OP<>'DELETE' THEN
              delta := CASE WHEN NEW.state='complete' THEN coalesce(NEW.charged_nano,0) ELSE NEW.reserved_nano END;
            END IF;
            IF TG_OP<>'INSERT' THEN
              delta := delta - CASE WHEN OLD.state='complete' THEN coalesce(OLD.charged_nano,0) ELSE OLD.reserved_nano END;
            END IF;
            IF service IS NOT NULL AND delta <> 0 THEN
              INSERT INTO llm_provider_month(provider,month,used_nano)
                VALUES(service,date_trunc('month',entry.created_at AT TIME ZONE 'Asia/Tokyo')::date,delta)
                ON CONFLICT(provider,month) DO UPDATE
                SET used_nano=llm_provider_month.used_nano+excluded.used_nano;
            END IF;
            RETURN NULL;
          END $fn$;
          CREATE TRIGGER llm_provider_month_cost
            AFTER INSERT OR DELETE OR UPDATE OF state,charged_nano,reserved_nano ON llm_call
            FOR EACH ROW EXECUTE FUNCTION llm_provider_month_cost();
        END IF;
      END $$;`,
    );
    await this.pool.query(`CREATE TABLE IF NOT EXISTS llm_prompt_cache(
      key text PRIMARY KEY,call_id uuid NOT NULL,name text,expires_at timestamptz,
      tokens integer);`);
    await WorldBudget.setup(this.pool);
    await defineSchema(
      this.pool,
      `
      SELECT pg_advisory_xact_lock(hashtextextended(current_schema()||':llm_cost_hour',0));
      CREATE TABLE IF NOT EXISTS llm_cost_hour(bucket timestamptz PRIMARY KEY, report jsonb);
      CREATE INDEX IF NOT EXISTS llm_cost_pending_hour ON llm_cost_hour(bucket) WHERE report IS NULL;
      DO $$ BEGIN
        IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='llm_call'::regclass AND tgname='cost_hour_dirty') THEN
          CREATE FUNCTION cost_hour_dirty() RETURNS trigger LANGUAGE plpgsql AS $fn$
          DECLARE h timestamptz := date_trunc('hour',coalesce(NEW.created_at,OLD.created_at),'UTC');
          BEGIN
            -- 集計前の当時間は同じ行を精算のたびにロックしない。
            IF h=date_trunc('hour',clock_timestamp(),'UTC') THEN
              INSERT INTO llm_cost_hour(bucket) VALUES(h) ON CONFLICT DO NOTHING;
              RETURN NULL;
            END IF;
            INSERT INTO llm_cost_hour(bucket) VALUES(h)
            ON CONFLICT(bucket) DO UPDATE SET report=NULL WHERE llm_cost_hour.report IS NOT NULL;
            RETURN NULL;
          END $fn$;
          CREATE TRIGGER cost_hour_dirty AFTER INSERT OR UPDATE OR DELETE ON llm_call
            FOR EACH ROW EXECUTE FUNCTION cost_hour_dirty();
          INSERT INTO llm_cost_hour(bucket)
          SELECT generate_series(date_trunc('hour',min(created_at),'UTC'),date_trunc('hour',max(created_at),'UTC'),interval '1 hour')
          FROM llm_call ON CONFLICT DO NOTHING;
        END IF;
      END $$;`,
    );
    const result = await this.pool.query<{ limit_nano: string | null }>(
      `INSERT INTO llm_budget (id, limit_nano) VALUES ($1, $2)
       ON CONFLICT (id) DO UPDATE SET id = EXCLUDED.id RETURNING limit_nano`,
      [this.budgetId, this.limitNano],
    );
    if (
      (result.rows[0]!.limit_nano === null
        ? null
        : Number(result.rows[0]!.limit_nano)) !== this.limitNano
    )
      throw new BudgetUnavailable(
        "保存済み予算と設定が異なります。自動では予算を増額しません",
      );
  }

  async reserve(
    id: string,
    hash: string,
    reservation: number,
    request: unknown,
    inputTokens?: number,
    countSource = "anthropic-count-tokens",
    eligibility?:
      { provider: string; limitNano: number } | { unavailable: string },
  ): Promise<SavedCompletion | undefined> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const budget = await client.query<{
        used_nano: string;
        limit_nano: string | null;
      }>(
        "SELECT used_nano, limit_nano FROM llm_budget WHERE id = $1 FOR UPDATE",
        [this.budgetId],
      );
      // 送信できなかった要求は、数えた回数ごと取り消し、同じIDで送り直す。
      await client.query(
        `WITH unsent AS (DELETE FROM llm_call WHERE id=$1 AND budget_id=$2 AND ${unsentCall} RETURNING response_id)
         UPDATE execution_budget SET llm_used=llm_used-1 WHERE id=(SELECT response_id FROM unsent)`,
        [id, this.budgetId],
      );
      const prior = await client.query<{
        hash: string;
        budget_id: string;
        state: string;
        delivery: string;
        response: SavedResponse;
      }>(
        "SELECT hash, budget_id, state, delivery, response FROM llm_call WHERE id = $1",
        [id],
      );
      if (prior.rows[0]) {
        if (
          prior.rows[0].hash !== hash ||
          prior.rows[0].budget_id !== this.budgetId
        )
          throw new Error("同じ呼出しIDに異なる要求は対応させられません");
        if (prior.rows[0].state !== "complete") {
          const diagnostic =
            prior.rows[0].response && "diagnostic" in prior.rows[0].response
              ? prior.rows[0].response.diagnostic
              : undefined;
          if (
            diagnostic &&
            typeof diagnostic === "object" &&
            "type" in diagnostic &&
            diagnostic.type === "format" &&
            "raw" in diagnostic &&
            "missingBody" in diagnostic
          )
            throw new ResponseFormatError(
              diagnostic.raw,
              diagnostic.missingBody === true,
              prior.rows[0].response && "error" in prior.rows[0].response
                ? prior.rows[0].response.error
                : undefined,
              "body" in diagnostic && typeof diagnostic.body === "string"
                ? diagnostic.body
                : undefined,
            );
          const Unavailable =
            prior.rows[0].delivery === "reserved" && !prior.rows[0].response
              ? ModelCallInProgress
              : UnknownModelResult;
          throw new Unavailable(
            "送信済み要求の結果が未確定です。自動では再送しません",
          );
        }
        const saved = prior.rows[0].response;
        if ("error" in saved) {
          if (
            saved.rejection === "local-npc-unavailable" ||
            saved.rejection === "primary-model-unavailable" ||
            saved.rejection === "monthly-credit"
          )
            throw new PrimaryModelUnavailable(saved.error);
          if (
            saved.rejection === "settlement-limit" ||
            saved.httpStatus !== undefined
          )
            throw new ModelCallWithoutAnswer(saved.error);
          throw new Error(saved.error);
        }
        await client.query("COMMIT");
        return saved;
      }
      let skipped =
        eligibility && "unavailable" in eligibility
          ? {
              error: eligibility.unavailable,
              rejection: "primary-model-unavailable",
            }
          : undefined;
      if (eligibility && "limitNano" in eligibility) {
        const { provider, limitNano } = eligibility;
        const month =
          "date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo')::date";
        await client.query(
          `INSERT INTO llm_provider_month VALUES($1,${month},0) ON CONFLICT DO NOTHING`,
          [provider],
        );
        const { rows } = await client.query<{ used_nano: string }>(
          `SELECT used_nano FROM llm_provider_month WHERE provider=$1 AND month=${month} FOR UPDATE`,
          [provider],
        );
        if (
          BigInt(rows[0]!.used_nano) + BigInt(reservation) >
          BigInt(limitNano)
        )
          skipped = {
            error: `${provider}の月次クレジット残額でモデルの呼び出しを予約できません`,
            rejection: "monthly-credit",
          };
      }
      if (skipped) {
        // A replay must follow the same route even after a settlement or month change.
        await client.query(
          `INSERT INTO llm_call(id,budget_id,hash,reserved_nano,charged_nano,
           request,response,world_id,user_id,response_id,operation_id,state,delivery)
           VALUES($1,$2,$3,0,0,$4,$5,$6,$7,$8,$9,'complete','skipped')`,
          [
            id,
            this.budgetId,
            hash,
            JSON.stringify(request),
            JSON.stringify(skipped),
            ExecutionBudget.worldId ?? null,
            ExecutionBudget.attribution.userId,
            ExecutionBudget.attribution.responseId,
            ExecutionBudget.attribution.operationId,
          ],
        );
        await client.query("COMMIT");
        throw new SkippedModel(skipped.error);
      }
      if (
        !budget.rows[0] ||
        (budget.rows[0].limit_nano !== null &&
          Number(budget.rows[0].used_nano) + reservation >
            Number(budget.rows[0].limit_nano))
      )
        throw new BudgetUnavailable("費用上限のため実行を保留します");
      const worldId = ExecutionBudget.worldId;
      if (worldId) {
        const world = (
          await client.query<{ used_nano: string; limit_nano: string }>(
            "SELECT used_nano,limit_nano FROM world_budget WHERE world_id=$1 FOR UPDATE",
            [worldId],
          )
        ).rows[0];
        if (!world)
          throw new BudgetUnavailable(
            "世界の予算を設定してから再開してください",
          );
        if (Number(world.used_nano) + reservation > Number(world.limit_nano))
          throw new BudgetUnavailable("世界の予算上限のため実行を保留します");
        await client.query(
          "UPDATE world_budget SET used_nano=used_nano+$2 WHERE world_id=$1",
          [worldId, reservation],
        );
      }
      await ExecutionBudget.take(client);
      await client.query(
        "INSERT INTO llm_call (id, budget_id, hash, reserved_nano, request,world_id,user_id,response_id,operation_id,delivery,reservation_basis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'reserved',$10)",
        [
          id,
          this.budgetId,
          hash,
          reservation,
          JSON.stringify(request),
          worldId ?? null,
          ExecutionBudget.attribution.userId,
          ExecutionBudget.attribution.responseId,
          ExecutionBudget.attribution.operationId,
          inputTokens === undefined
            ? null
            : JSON.stringify({
                version: 1,
                source: countSource,
                inputTokens,
              }),
        ],
      );
      await client.query(
        "UPDATE llm_budget SET used_nano = used_nano + $2 WHERE id = $1",
        [this.budgetId, reservation],
      );
      await client.query("COMMIT");
      return undefined;
    } catch (error) {
      if (!(error instanceof SkippedModel)) await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async reviseReservation(
    id: string,
    hash: string,
    reservedNano: number,
    inputTokens: number,
  ) {
    if (
      !Number.isSafeInteger(reservedNano) ||
      reservedNano < 0 ||
      !Number.isSafeInteger(inputTokens) ||
      inputTokens < 0
    )
      throw new Error("予約額と入力トークン数を確認してください");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM llm_budget WHERE id=$1 FOR UPDATE", [
        this.budgetId,
      ]);
      const call = (
        await client.query<{
          hash: string;
          state: string;
          reserved_nano: string;
          world_id: string | null;
          reservation_basis: unknown;
        }>(
          "SELECT hash,state,reserved_nano::text,world_id,reservation_basis FROM llm_call WHERE id=$1 AND budget_id=$2 FOR UPDATE",
          [id, this.budgetId],
        )
      ).rows[0];
      if (!call || call.hash !== hash)
        throw new Error("予約改定の元の要求が一致しません");
      if (call.state !== "pending" || call.reservation_basis !== null) {
        await client.query("COMMIT");
        return false;
      }
      if (reservedNano > Number(call.reserved_nano))
        throw new Error("既存予約を超える改定はできません");
      const released = Number(call.reserved_nano) - reservedNano;
      if (call.world_id)
        await client.query(
          "UPDATE world_budget SET used_nano=used_nano-$2 WHERE world_id=$1",
          [call.world_id, released],
        );
      await client.query(
        "UPDATE llm_budget SET used_nano=used_nano-$2 WHERE id=$1",
        [this.budgetId, released],
      );
      await client.query(
        "UPDATE llm_call SET reserved_nano=$2,reservation_basis=$3 WHERE id=$1",
        [
          id,
          reservedNano,
          JSON.stringify({
            version: 1,
            source: "anthropic-count-tokens",
            inputTokens,
            previousNanoUsd: call.reserved_nano,
            requestHash: hash,
            revisedAt: new Date().toISOString(),
          }),
        ],
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async settle(
    id: string,
    charged: number,
    response: SavedResponse,
    elapsedMs: number,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM llm_budget WHERE id = $1 FOR UPDATE", [
        this.budgetId,
      ]);
      const result = await client.query<{
        reserved_nano: string;
        state: string;
        world_id: string | null;
      }>(
        "SELECT reserved_nano, state,world_id FROM llm_call WHERE id = $1 AND budget_id = $2 FOR UPDATE",
        [id, this.budgetId],
      );
      const call = result.rows[0];
      if (!call || !Number.isSafeInteger(charged) || charged < 0)
        throw new Error("使用量が予約した費用上限と整合しません");
      if (call.state === "pending") {
        if (call.world_id)
          await client.query(
            "UPDATE world_budget SET used_nano=used_nano-$2+$3 WHERE world_id=$1",
            [call.world_id, Number(call.reserved_nano), charged],
          );
        await client.query(
          "UPDATE llm_budget SET used_nano = used_nano - $2 + $3 WHERE id = $1",
          [this.budgetId, Number(call.reserved_nano), charged],
        );
        await client.query(
          `UPDATE llm_call SET charged_nano = $2, response = $3, state = 'complete', elapsed_ms = $4 WHERE id = $1`,
          [id, charged, JSON.stringify(response), elapsedMs],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // 送信内容をIDに含める前の台帳。別申請の完了分だけ新しい照会に進める。
  // 未確定・予算違いは元のIDを reserve に渡して従来の保護を通す。
  async priorDecision(id: string) {
    const { rows } = await this.pool.query<{ hash: string }>(
      `SELECT hash FROM llm_call WHERE id=$1 AND
       (budget_id<>$2 OR state<>'complete' OR response_id IS NOT DISTINCT FROM $3)
       AND (${unsentCall}) IS NOT TRUE`,
      [id, this.budgetId, ExecutionBudget.attribution.responseId],
    );
    return rows[0];
  }

  // 同じ世界で同じ判断の要求に、指定した分のうちに返った回答。失敗した呼び出しは含めない。
  async recentDecision(hash: string, minutes: number) {
    const worldId = ExecutionBudget.worldId;
    if (!worldId) return;
    return (
      await this.pool.query<{ id: string; content: string }>(
        `SELECT id,response->>'content' AS content FROM llm_call
         WHERE hash=$1 AND request->'connection'->>'api'='decisions' AND world_id=$2 AND budget_id=$4
           AND state='complete' AND response ? 'content' AND created_at>now()-make_interval(mins=>$3)
         ORDER BY created_at DESC LIMIT 1`,
        [hash, worldId, minutes, this.budgetId],
      )
    ).rows[0];
  }

  async track<T>(id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      await this.pool.query(
        "UPDATE llm_call SET delivery='unknown',response=coalesce($3::jsonb,response) WHERE id=$1 AND budget_id=$2 AND state='pending'",
        [
          id,
          this.budgetId,
          error instanceof UncertainResponse
            ? JSON.stringify({
                error: error.message,
                diagnostic: error.diagnostic,
              })
            : null,
        ],
      );
      throw error;
    }
  }

  async reject(
    id: string,
    provider: string,
    response: Response,
    elapsedMs: number,
  ) {
    if (!(
      (provider === "gemini" && [400, 429].includes(response.status)) ||
      (provider === "vertex" &&
        [400, 401, 403, 404, 429].includes(response.status)) ||
      (provider === "openai" && response.status === 503) ||
      (["anthropic", "openrouter"].includes(provider) &&
        response.status === 400)
    ))
      return;
    const raw: unknown = await response.json().catch(() => null);
    const gemini = z.object({
      error: z.object({
        code: z.literal(response.status),
        message: z.string(),
        status:
          response.status === 429
            ? z.literal("RESOURCE_EXHAUSTED")
            : z.string().min(1),
      }),
    });
    const rejected = (
      provider === "gemini" || provider === "vertex"
        ? z.union([gemini, z.tuple([gemini])])
        : provider === "openrouter"
          ? z.object({
              error: z.object({
                code: z.literal(400),
                message: z
                  .string()
                  .startsWith("The total text input size exceeds"),
              }),
            })
          : provider === "openai"
            ? z.object({
                error: z.object({
                  code: z.literal("server_is_overloaded"),
                  type: z.literal("service_unavailable_error"),
                }),
              })
            : z.object({
                type: z.literal("error"),
                error: z.object({
                  type: z.literal("invalid_request_error"),
                  message: z.string(),
                }),
                request_id: z.string(),
              })
    ).safeParse(raw);
    if (!rejected.success) return;
    const error = `LLM要求がHTTP ${response.status}で拒否されました。予約枠を解除しました`;
    const retryAfter = response.headers.get("retry-after");
    await this.settle(
      id,
      0,
      {
        error,
        rejection: raw,
        httpStatus: response.status,
        ...(retryAfter ? { retryAfter } : {}),
      },
      elapsedMs,
    );
    return error;
  }

  async hasPendingOperation(id: string) {
    return !!(
      await this.pool.query(
        "SELECT id FROM llm_call WHERE state='pending' AND coalesce(response#>>'{diagnostic,type}','')<>'format' AND (operation_id=$1 OR request->>'operationId'=$1::text) LIMIT 1",
        [id],
      )
    ).rowCount;
  }
  async state(id: string) {
    const result = await this.pool.query<{ state: string }>(
      "SELECT CASE WHEN state='complete' AND response ? 'rejection' THEN 'rejected' ELSE state END AS state FROM llm_call WHERE id=$1 AND budget_id=$2",
      [id, this.budgetId],
    );
    return result.rows[0]?.state;
  }
  async incomplete(id: string) {
    return !!(
      await this.pool.query(
        "SELECT 1 FROM llm_call WHERE id=$1 AND budget_id=$2 AND state='complete' AND response->>'finishReason'<>'stop'",
        [id, this.budgetId],
      )
    ).rowCount;
  }
  async input(id: string) {
    return (await this.savedInput(id))?.request;
  }
  async savedInput(id: string) {
    const result = await this.pool.query<{ hash: string; request: unknown }>(
      `SELECT hash,request FROM llm_call WHERE id=$1 AND budget_id=$2 AND (${unsentCall}) IS NOT TRUE`,
      [id, this.budgetId],
    );
    return result.rows[0];
  }

  async summary() {
    const result = await this.pool.query<{
      limit_nano: string;
      used_nano: string;
      calls: string;
      unsettled: string;
    }>(
      `SELECT b.limit_nano, b.used_nano, count(c.id) AS calls,
       count(c.id) FILTER (WHERE c.state <> 'complete') AS unsettled
       FROM llm_budget b LEFT JOIN llm_call c ON c.budget_id = b.id
       WHERE b.id = $1 GROUP BY b.id`,
      [this.budgetId],
    );
    const row = result.rows[0]!;
    return {
      limitUsd:
        row.limit_nano === null ? null : Number(row.limit_nano) / NANO_USD,
      upperCostUsd: Number(row.used_nano) / NANO_USD,
      calls: Number(row.calls),
      unsettled: Number(row.unsettled),
    };
  }
}
