import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { entrypoint, interrupt, task, Command } from "@langchain/langgraph";
import { connectDatabases } from "@gestaloka/server";
import {
  markLockStage,
  worldLockConnection,
} from "../../packages/server/src/runtime/world-lock.js";

const databases = connectDatabases();
beforeAll(async () => {
  await databases.verify();
  await databases.checkpointer.setup();
  databases.queue.on("error", (error) => console.error(error));
  await databases.queue.start();
});
afterAll(async () => {
  await databases.queue.stop();
  await databases.close();
});

test("PostgreSQLの接続待ちと取引中の無通信に2分の上限を適用する", async () => {
  expect(databases.postgres.options.connectionTimeoutMillis).toBe(120_000);
  const { rows } = await databases.postgres.query(
    "SELECT setting::int AS timeout, unit FROM pg_settings WHERE name='idle_in_transaction_session_timeout'",
  );
  expect(rows).toEqual([{ timeout: 120_000, unit: "ms" }]);
});

test("世界ロックの保持時間を解放時に記録する", async () => {
  const lines: string[] = [];
  const warning = vi.spyOn(console, "warn").mockImplementation((value) => {
    lines.push(String(value));
  });
  const { db, lock, settle, release } = await worldLockConnection(
    databases.postgres,
    "test-command",
  );
  try {
    await db.query("BEGIN");
    await lock(randomUUID());
    await db.query("SELECT pg_sleep(1.05)");
    markLockStage(db, "sleep");
  } finally {
    try {
      await settle("ROLLBACK");
    } finally {
      release();
      warning.mockRestore();
    }
  }
  const event = JSON.parse(
    lines.find((line) => line.includes('"event":"world-lock-timing"'))!,
  );
  expect(event).toMatchObject({
    operation: "test-command",
    mode: "write",
    checkoutMs: expect.any(Number),
    waitMs: expect.any(Number),
    holdMs: expect.any(Number),
    stages: { sleep: expect.any(Number) },
  });
  expect(event.stages.sleep).toBeGreaterThanOrEqual(1000);
  expect(event.holdMs).toBeGreaterThanOrEqual(1000);
});

test("取引中に切られた接続は、その接続の問い合わせだけを失敗させる", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const client = await databases.postgres.connect();
  try {
    await client.query("BEGIN");
    const ended = new Promise((resolve) => client.once("end", resolve));
    await databases.postgres.query("SELECT pg_terminate_backend($1)", [
      (await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid,
    ]);
    await ended;
    await expect(client.query("SELECT 1")).rejects.toThrow();
    expect(logged).toHaveBeenCalled();
  } finally {
    client.release();
    logged.mockRestore();
  }
  expect((await databases.postgres.query("SELECT 1")).rowCount).toBe(1);
});

test("Neo4jに保存した運用テストレコードを接続し直して読める", async () => {
  const id = randomUUID();
  await databases.graph.executeQuery(
    "CREATE (:InfrastructureProbe {id: $id})",
    { id },
  );
  const another = connectDatabases();
  try {
    const result = await another.graph.executeQuery(
      "MATCH (p:InfrastructureProbe {id: $id}) RETURN p.id AS id",
      { id },
    );
    expect(result.records[0]?.get("id")).toBe(id);
  } finally {
    await another.close();
    await databases.graph.executeQuery(
      "MATCH (p:InfrastructureProbe {id: $id}) DELETE p",
      { id },
    );
  }
});

test("キュー投入のロールバックとコミットを実DBで区別できる", async () => {
  const name = `probe-${randomUUID()}`;
  await databases.queue.createQueue(name);
  const client = await databases.postgres.connect();
  const db = {
    executeSql: (text: string, values: unknown[]) => client.query(text, values),
  };
  try {
    await client.query("BEGIN");
    await databases.queue.send(name, { requestId: "rolled-back" }, { db });
    await client.query("ROLLBACK");
    expect(await databases.queue.fetch(name)).toEqual([]);
    await client.query("BEGIN");
    const id = await databases.queue.send(
      name,
      { requestId: "committed" },
      { db },
    );
    await client.query("COMMIT");
    const [job] = await databases.queue.fetch(name);
    expect(job?.id).toBe(id);
    await databases.queue.complete(name, id!);
  } finally {
    client.release();
    await databases.queue.deleteQueue(name);
  }
});

test("LangGraphの中断後に接続を作り直しても保存済みtaskを再実行しない", async () => {
  let calls = 0;
  const work = task("persisted-probe", async () => {
    calls++;
    return { requestId: randomUUID() };
  });
  const makeWorkflow = (checkpointer: typeof databases.checkpointer) =>
    entrypoint({ name: "probe", checkpointer }, async () => {
      const result = await work();
      interrupt("resume");
      return result;
    });
  const config = { configurable: { thread_id: randomUUID() } };
  await makeWorkflow(databases.checkpointer).invoke({}, config);
  expect(calls).toBe(1);
  const another = connectDatabases();
  try {
    const resumed = await makeWorkflow(another.checkpointer).invoke(
      new Command({ resume: true }),
      config,
    );
    expect(resumed).toHaveProperty("requestId");
    expect(calls).toBe(1);
  } finally {
    await another.close();
  }
});
