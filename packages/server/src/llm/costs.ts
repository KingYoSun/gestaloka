import { createHash } from "node:crypto";
import type pg from "pg";
import { z } from "zod";
import { CostQuery, CostReport } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";

const totals = `count(*)::int AS calls,
  coalesce(sum(charged_nano) FILTER(WHERE state='complete'),0)::text AS "calculatedNanoUsd",
  coalesce(sum(reserved_nano) FILTER(WHERE state<>'complete' AND delivery<>'unknown'),0)::text AS "reservedNanoUsd",
  coalesce(sum(reserved_nano) FILTER(WHERE state<>'complete' AND delivery='unknown'),0)::text AS "unknownNanoUsd",
  count(*) FILTER(WHERE state<>'complete' AND delivery<>'unknown')::int AS "reservedCalls",
  count(*) FILTER(WHERE state<>'complete' AND delivery='unknown')::int AS "unknownCalls"`;
const tokens = (key: string) => `(response->'usage'->>'${key}')::float8`,
  writes = ["5m", "1h", "30m", "12h"].map((w) =>
    tokens(`cache_write_${w}_tokens`),
  );
/** Sums stay null until a call in the part reports that usage, so a missing record never reads as zero. */
const usage = `${totals},
  count(*) FILTER(WHERE response->'usage' IS NULL)::int AS "usageMissingCalls",
  sum(${tokens("prompt_tokens")}) AS "inputTokens",
  sum(${tokens("prompt_cache_hit_tokens")}) AS "cachedInputTokens",
  sum(CASE WHEN coalesce(${writes.join(",")}) IS NOT NULL THEN ${writes.map((w) => `coalesce(${w},0)`).join("+")} END) AS "cacheWriteTokens",
  sum(${tokens("completion_tokens")}) AS "outputTokens",
  sum(${tokens("prompt_cache_hit_tokens")})/nullif(sum(${tokens("prompt_tokens")}),0) AS "cacheHitRate"`;
const groupKeys = {
  user: "user_id::text",
  task: "request->>'role'",
  model: "coalesce(request->'request'->>'model',response->>'model')",
};

// 集計には本文、申請ID、利用者IDを残さない。未集計の時間帯も同じ式で読む。
const hourReport = `(SELECT coalesce(jsonb_agg(g),'[]') FROM (
  SELECT world_id,request->>'role' task,${groupKeys.model} model,
    request#>>'{connection,provider}' provider,count(*) calls,
    coalesce(sum(charged_nano) FILTER(WHERE state='complete'),0) nano,
    count(*) FILTER(WHERE state<>'complete') unsettled,
    count(*) FILTER(WHERE response->'usage' IS NULL) missing,
    sum(${tokens("prompt_tokens")}) input,
    sum(${tokens("prompt_cache_hit_tokens")}) cached,
    sum(${tokens("completion_tokens")}) output
  FROM llm_call WHERE created_at>=h.bucket AND created_at<h.bucket+interval '1 hour'
    AND delivery<>'skipped' GROUP BY 1,2,3,4
) g)`;

export async function summarizeCostHour(db: Pick<pg.Pool, "query">) {
  await db.query(`UPDATE llm_cost_hour h SET report=${hourReport}
    WHERE bucket=(SELECT bucket FROM llm_cost_hour WHERE report IS NULL
      AND bucket<date_trunc('hour',now(),'UTC') ORDER BY bucket DESC LIMIT 1 FOR UPDATE SKIP LOCKED)`);
}

async function economics(
  db: Pick<pg.Pool, "query">,
  q: z.infer<typeof CostQuery>,
) {
  const assumptions = q.assumptions!;
  const {
    rows: [data],
  } = await db.query(
    `WITH
    activity AS (
      SELECT day,user_id,sum(turns) turns FROM player_report_usage
      WHERE day>=($1::timestamptz AT TIME ZONE 'Asia/Tokyo')::date
        AND day<($2::timestamptz AT TIME ZONE 'Asia/Tokyo')::date
        AND turns>0 AND ($3::uuid IS NULL OR world_id=$3) GROUP BY 1,2
    ), costs AS (
      SELECT (h.bucket AT TIME ZONE 'Asia/Tokyo')::date AS day,c.*
      FROM llm_cost_hour h CROSS JOIN LATERAL jsonb_to_recordset(coalesce(h.report,${hourReport}))
        AS c(world_id uuid,task text,model text,provider text,calls int,nano numeric,
          unsettled int,missing int,input float8,cached float8,output float8)
      WHERE h.bucket>=$1 AND h.bucket<$2 AND
        ($3::uuid IS NULL OR c.world_id=(SELECT world_id FROM world_build WHERE run_id=$3))
    ), breakdown AS (
      SELECT task,model,provider,sum(calls) calls,sum(nano)::text "calculatedNanoUsd",
        sum(unsettled) "unsettledCalls",sum(missing) "usageMissingCalls",
        sum(input) "inputTokens",sum(cached) "cachedInputTokens",sum(output) "outputTokens"
      FROM costs GROUP BY 1,2,3 ORDER BY sum(nano) DESC,task,model,provider
    ), daily AS (
      SELECT to_char(d.day,'YYYY-MM-DD') AS day,coalesce(accounts,0) accounts,
        coalesce(turns,0) turns,coalesce(calls,0) calls,coalesce(nano,0)::text "calculatedNanoUsd"
      FROM generate_series($1::timestamptz AT TIME ZONE 'Asia/Tokyo',
        ($2::timestamptz AT TIME ZONE 'Asia/Tokyo')-interval '1 day',interval '1 day') d(day)
      LEFT JOIN (SELECT day,count(*) accounts,sum(turns) turns FROM activity GROUP BY day) a USING(day)
      LEFT JOIN (SELECT day,sum(calls) calls,sum(nano) nano FROM costs GROUP BY day) c USING(day)
    )
    SELECT now() AS at,count(DISTINCT user_id)::int accounts,count(*)::int AS days,
      (SELECT sum(1 / extract(day FROM date_trunc('month', day::timestamp) + interval '1 month - 1 day'))::float8 FROM daily) AS fraction,
      coalesce(sum(turns),0)::float8 turns,
      (SELECT json_agg(daily ORDER BY day) FROM daily) daily,
      (SELECT coalesce(json_agg(breakdown),'[]') FROM breakdown) breakdown
    FROM activity`,
    [q.from, q.to, q.worldId],
  );
  const { accounts, days, turns, daily, breakdown, fraction } = data;
  const {
    yenPerUsd,
    monthlyPriceYen,
    paidShare,
    feeRate,
    openaiCreditUsd,
    lunaReplacementRatio,
  } = assumptions;
  let nano = 0n,
    calls = 0,
    openai = 0,
    luna = 0;
  for (const row of breakdown) {
    calls += row.calls;
    nano += BigInt(row.calculatedNanoUsd);
    if (row.provider === "openai") {
      openai += Number(row.calculatedNanoUsd) / 1e9;
      if (row.model === "gpt-6-luna")
        luna += Number(row.calculatedNanoUsd) / 1e9;
    }
  }
  const usd = Number(nano) / 1e9,
    appliedCreditUsd = Math.min(openaiCreditUsd, openai);
  const unit = monthlyPriceYen * (1 - feeRate) * fraction,
    netRevenueYen = accounts * paidShare * unit;
  function scenario(amount: number) {
    const costYen = amount * yenPerUsd;
    return {
      costYen,
      yenPerAccount: accounts ? costYen / accounts : null,
      yenPerActiveDay: days ? costYen / days : null,
      yenPerTurn: turns ? costYen / turns : null,
      breakEvenSubscribers: Math.ceil(costYen / unit),
      breakEvenShare: accounts ? costYen / unit / accounts : null,
      contributionYen: netRevenueYen - costYen,
    };
  }
  return CostReport.parse({
    currency: "USD",
    basis: "calculated",
    next: null,
    economics: {
      assumptions,
      from: q.from,
      to: q.to,
      asOf: data.at.toISOString(),
      accounts,
      activeDays: days,
      turns,
      calls,
      calculatedNanoUsd: nano.toString(),
      daily,
      breakdown,
      monthFraction: fraction,
      openaiUsd: openai,
      lunaUsd: luna,
      appliedCreditUsd,
      netRevenueYen,
      afterCredit: scenario(usd - appliedCreditUsd),
      withoutCredit: scenario(usd),
      atScale: scenario(usd - luna + luna * lunaReplacementRatio),
    },
  });
}

/** The ledger is the sole source of amounts; reports never recompute old charges. */
export async function readCosts(
  db: Pick<pg.Pool, "query">,
  input: z.infer<typeof CostQuery>,
) {
  const q = CostQuery.parse(input),
    values: unknown[] = [q.from, q.to],
    conditions = [
      "c.created_at >= $1::timestamptz",
      "c.created_at < $2::timestamptz",
      "c.delivery <> 'skipped'",
    ];
  if (q.view === "economics") return economics(db, q);
  for (const [key, expression] of [
    ["provider", "c.request->'connection'->>'provider'"],
    ["worldId", "b.run_id"],
    ["userId", "c.user_id"],
    ["task", "c.request->>'role'"],
    ["responseId", "c.response_id"],
    ["operationId", "c.operation_id"],
    ["callId", "c.id"],
  ] as const) {
    if (q[key] === undefined) continue;
    if (q[key] === null) conditions.push(`${expression} IS NULL`);
    else {
      values.push(q[key]);
      conditions.push(`${expression}=$${values.length}`);
    }
  }
  if (q.model !== undefined) {
    values.push(q.model);
    conditions.push(
      `(c.request->'request'->>'model'=$${values.length} OR c.response->>'model'=$${values.length})`,
    );
  }
  const source = `WITH selected AS (SELECT c.*,b.run_id AS construction_id FROM llm_call c
    LEFT JOIN world_build b ON b.world_id=c.world_id WHERE ${conditions.join(" AND ")})`;
  if (q.view === "groups") {
    const cost =
        "sum(charged_nano) FILTER(WHERE state='complete') DESC NULLS LAST",
      order = q.order ?? "cost",
      top = `r.rank<=$${values.length + 1}`;
    // One statement, so the parts and the total come from the same snapshot.
    const rows = (
        await db.query(
          `${source}, keyed AS (SELECT *,${groupKeys[q.by!]} AS key FROM selected),
        ranked AS (SELECT key,row_number() OVER (ORDER BY ${order === "calls" ? `count(*) DESC,${cost}` : `${cost},count(*) DESC`},key) AS rank
          FROM keyed WHERE key IS NOT NULL GROUP BY key)
        SELECT 'total' AS part,NULL AS key,0 AS rank,0 AS groups,${usage} FROM selected
        UNION ALL SELECT 'empty',NULL,0,0,${usage} FROM selected WHERE false
        UNION ALL SELECT CASE WHEN k.key IS NULL THEN 'unassigned' WHEN ${top} THEN 'top' ELSE 'others' END,
          CASE WHEN ${top} THEN k.key END,min(r.rank),count(DISTINCT k.key)::int,${usage}
        FROM keyed k LEFT JOIN ranked r ON r.key=k.key GROUP BY 1,2 ORDER BY rank`,
          [...values, q.limit ?? 10],
        )
      ).rows,
      pick = (part: string) => rows.filter((r) => r.part === part),
      [all, empty] = [pick("total")[0], pick("empty")[0]],
      [others = { ...empty, groups: 0 }] = pick("others"),
      [unassigned = empty] = pick("unassigned");
    // Parsing drops the ranking columns; only the schema's fields are returned.
    const share = (part: typeof all) => ({
      ...part,
      callShare: all.calls ? part.calls / all.calls : null,
      costShare:
        all.calculatedNanoUsd === "0"
          ? null
          : Number(part.calculatedNanoUsd) / Number(all.calculatedNanoUsd),
    });
    return CostReport.parse({
      currency: "USD",
      basis: "calculated",
      next: null,
      groups: {
        by: q.by,
        order,
        total: share(all),
        top: pick("top").map(share),
        others: share(others),
        unassigned: share(unassigned),
      },
    });
  }
  if (q.view === "summary")
    return CostReport.parse({
      currency: "USD",
      basis: "calculated",
      next: null,
      totals: (
        await db.query(`${source} SELECT ${totals} FROM selected`, values)
      ).rows[0],
    });

  const scope = createHash("sha256")
    .update(JSON.stringify({ ...q, after: undefined }))
    .digest("hex");
  let cursor: { at: string; id?: string | undefined } | undefined;
  if (q.after) {
    const parsed = z
      .object({
        scope: z.literal(scope),
        at: z.iso.datetime(),
        id: z.uuid().optional(),
      })
      .safeParse(
        (() => {
          try {
            return JSON.parse(Buffer.from(q.after!, "base64url").toString());
          } catch {
            return null;
          }
        })(),
      );
    if (!parsed.success || (q.view === "calls" && !parsed.data.id))
      throw new AccessError(
        409,
        "CURSOR_INVALID",
        "同じ条件で費用を再取得してください",
      );
    cursor = parsed.data;
  }
  const encode = (at: Date | string, id?: string) =>
    Buffer.from(
      JSON.stringify({
        scope,
        at: typeof at === "string" ? at : at.toISOString(),
        ...(id ? { id } : {}),
      }),
    ).toString("base64url");
  if (q.view === "timeline") {
    values.push(q.interval, cursor?.at ?? null);
    const rows = (
      await db.query(
        `${source}, bucketed AS (SELECT *,date_trunc($${values.length - 1},created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS at FROM selected)
      SELECT at,${totals} FROM bucketed WHERE ($${values.length}::timestamptz IS NULL OR at>$${values.length}) GROUP BY at ORDER BY at LIMIT 51`,
        values,
      )
    ).rows;
    return CostReport.parse({
      currency: "USD",
      basis: "calculated",
      timeline: rows
        .slice(0, 50)
        .map((r) => ({ ...r, at: r.at.toISOString() })),
      next: rows.length > 50 ? encode(rows[49].at) : null,
    });
  }
  values.push(cursor?.at ?? null, cursor?.id ?? null);
  const rate = (key: string) => `(request->'connection'->>'${key}')::float8 *
    CASE WHEN (response->'usage'->>'prompt_tokens')::int > (request->'connection'->'longContext'->>'threshold')::int
      THEN (request->'connection'->'longContext'->>'multiplier')::float8 ELSE 1 END`;
  const rows = (
    await db.query(
      `${source} SELECT id,created_at,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,construction_id,world_id,user_id,response_id,operation_id,
    request->'connection'->>'provider' AS provider,request->'request'->>'model' AS requested_model,
    response->>'model' AS response_model,request->>'role' AS task,request->'configurationVersion' AS configuration_version,
    request->>'pricingDate' AS pricing_date,state,delivery,charged_nano,reserved_nano,elapsed_ms,
    CASE WHEN response->'usage'->'cache_storage_token_seconds' IS NULL THEN NULL ELSE jsonb_build_object(
      'tokenSeconds',response->'usage'->'cache_storage_token_seconds',
      'nanoUsdPerTokenSecond',request->'connection'->'cacheStorage') END AS cache_storage,
    CASE WHEN response->'usage' IS NULL THEN NULL ELSE jsonb_build_object(
      'input',response->'usage'->'prompt_tokens','cachedInput',response->'usage'->'prompt_cache_hit_tokens',
      'cacheMissInput',response->'usage'->'prompt_cache_miss_tokens','output',response->'usage'->'completion_tokens',
      'cacheWrite5m',response->'usage'->'cache_write_5m_tokens','cacheWrite1h',response->'usage'->'cache_write_1h_tokens',
      'cacheWrite30m',response->'usage'->'cache_write_30m_tokens','cacheWrite12h',response->'usage'->'cache_write_12h_tokens',
      'reasoning',response->'usage'->'reasoning_tokens') END AS usage,
    CASE WHEN request->'connection' IS NULL THEN NULL ELSE jsonb_build_object(
      'input',${rate("inputMiss")},'cachedInput',${rate("inputHit")},'output',${rate("output")},
      'cacheWrite5m',request->'connection'->'cacheWrite5m','cacheWrite1h',request->'connection'->'cacheWrite1h',
      'cacheWrite30m',request->'connection'->'cacheWrite30m','cacheWrite12h',request->'connection'->'cacheWrite12h') END AS rates
    FROM selected WHERE ($${values.length - 1}::timestamptz IS NULL OR (created_at,id)>($${values.length - 1},$${values.length}::uuid))
    ORDER BY created_at,id LIMIT 51`,
      values,
    )
  ).rows;
  return CostReport.parse({
    currency: "USD",
    basis: "calculated",
    next: rows.length > 50 ? encode(rows[49].cursor_at, rows[49].id) : null,
    calls: rows.slice(0, 50).map((r) => ({
      id: r.id,
      createdAt: r.created_at.toISOString(),
      worldId: r.construction_id,
      graphWorldId: r.world_id,
      userId: r.user_id,
      responseId: r.response_id,
      operationId: r.operation_id,
      provider: r.provider,
      requestedModel: r.requested_model,
      responseModel: r.response_model,
      task: r.task,
      configurationVersion: r.configuration_version,
      pricingDate: r.pricing_date,
      status:
        r.state === "complete"
          ? "calculated"
          : r.delivery === "unknown"
            ? "unknown"
            : "reserved",
      calculatedNanoUsd: r.charged_nano,
      reservationNanoUsd: r.reserved_nano,
      elapsedMs: r.elapsed_ms,
      cacheStorage: r.cache_storage,
      usage: r.usage,
      ratesNanoUsdPerToken: r.rates,
    })),
  });
}
