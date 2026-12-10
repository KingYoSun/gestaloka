-- psql -v graph=<graph UUID> -v start_at=<ISO timestamp> -v end_at=<ISO timestamp> -f scripts/judgment-material-window.sql
BEGIN READ ONLY;
-- Group ledger entries by response, including nested operations. Calls are counted
-- by creation time, so use the same window boundaries for both releases.
WITH calls AS (
  SELECT coalesce(response_id, operation_id, id) AS response,
         request->>'role' AS role, charged_nano, elapsed_ms, state
    FROM llm_call
   WHERE world_id = :'graph'::uuid AND created_at >= :'start_at'::timestamptz
     AND created_at < :'end_at'::timestamptz
), responses AS (
  SELECT response, count(*) AS calls,
         count(*) FILTER (WHERE role='world-judgment-materials') AS selections,
         sum(elapsed_ms) FILTER (WHERE role='world-judgment-materials') AS selection_ms,
         sum(charged_nano) FILTER (WHERE role='world-judgment-materials' AND state='complete') AS selection_nano,
         sum(charged_nano) FILTER (WHERE state='complete') AS total_nano,
         count(*) FILTER (WHERE state<>'complete') AS unsettled
    FROM calls GROUP BY response
)
SELECT count(*) AS ranked_responses, sum(selections) AS ranking_calls,
       count(*) FILTER (WHERE selections=2) AS two_calls,
       round(sum(selection_nano)/1e9,6) AS ranking_usd,
       round(sum(total_nano)/1e9,6) AS all_llm_usd,
       round(100*sum(total_nano)/nullif(count(*),0)/1e9,6) AS usd_per_100_ranked_responses,
       percentile_cont(ARRAY[0.5,0.95]) WITHIN GROUP (ORDER BY selection_ms) AS ranking_ms_p50_p95,
       sum(unsettled) AS unsettled
  FROM responses WHERE selections>0;
SELECT coalesce(r.command,'unknown') AS command, count(*) AS requests,
       count(*) FILTER (WHERE r.result IS NOT NULL) AS returned,
       count(*) FILTER (WHERE r.result IS NULL) AS unfinished,
       count(*) FILTER (WHERE r.result IS NULL AND now()-r.received_at > interval '10 minutes') AS unfinished_over_10m
  FROM bot_request r JOIN world_build b ON b.run_id=r.world_id
 WHERE b.world_id=:'graph'::uuid AND r.received_at >= :'start_at'::timestamptz
   AND r.received_at < :'end_at'::timestamptz
 GROUP BY 1 ORDER BY requests DESC;
COMMIT;
