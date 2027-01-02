import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import neo4j from "neo4j-driver";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { z } from "zod";
import { closeStealthPool } from "./runtime/world-lock.js";
import {
  traceGraphWaits,
  tracePoolCheckout,
} from "./runtime/world-lock-trace.js";
export { ExecutionBudget, ExecutionLimit } from "./execution-budget.js";
export { defineSchema } from "./schema.js";
export { WorldBudget } from "./llm/world-budget.js";

const Environment = z.object({
  DATABASE_URL: z.url(),
  NEO4J_URI: z.string().default("bolt://127.0.0.1:27687"),
  NEO4J_USER: z.string().default("neo4j"),
  NEO4J_PASSWORD: z.string().min(1),
});

export function connectDatabases(environment: NodeJS.ProcessEnv = process.env) {
  const config = Environment.parse(environment);
  // ADR-096: ロック待ちで埋まりにくい上限と、止まった取引・接続待ちの打ち切り。
  const postgres = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 30,
    connectionTimeoutMillis: 120_000,
    idle_in_transaction_session_timeout: 120_000,
  });
  // 切られた接続のエラーを受けないと、プロセスごと止まる。貸し出し中はプールが受けないので、接続にも付ける。
  postgres.on("connect", (client) =>
    client.on("error", (error) =>
      console.error("PostgreSQLの接続が切れました", error),
    ),
  );
  postgres.on("error", () => {});
  tracePoolCheckout(postgres);
  const graph = neo4j.driver(
    config.NEO4J_URI,
    neo4j.auth.basic(config.NEO4J_USER, config.NEO4J_PASSWORD),
  );
  traceGraphWaits(graph);
  return {
    postgres,
    graph,
    queue: new PgBoss(config.DATABASE_URL),
    checkpointer: new PostgresSaver(postgres),
    async verify() {
      await Promise.all([
        postgres.query("SELECT 1"),
        graph.verifyConnectivity(),
      ]);
    },
    async close() {
      await Promise.all([
        postgres.end(),
        closeStealthPool(postgres),
        graph.close(),
      ]);
    },
  };
}

export { RuntimeControl, RuntimeStopped } from "./runtime/control.js";
export { RuntimeExecutions } from "./runtime/executions.js";

export { RuntimeMonitor } from "./runtime/monitor.js";
export { recordWorkerFailure } from "./runtime/worker-failure.js";
export { summarizeCostHour } from "./llm/costs.js";
export { InspectionWorker } from "./inspection/worker.js";
export { indexJudgmentMaterials } from "./runtime/judgment-records.js";
