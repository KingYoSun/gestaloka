import type pg from "pg";
import { expect, test, vi } from "vitest";
import {
  startWorldLockTrace,
  stopWorldLockTrace,
  tracePoolCheckout,
  traceWorldCommand,
  worldLockPhase,
} from "../../packages/server/src/runtime/world-lock-trace.js";

test("ロック保持中に別接続の取得と取引の問い合わせを区別して記録する", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const pending = new Promise<never>(() => {});
  const query = vi.fn(() => pending);
  const client = Object.assign(Object.create({ query }), {
    processID: 42,
  }) as pg.PoolClient;
  const pool = {
    connect: vi.fn(),
    totalCount: 30,
    idleCount: 0,
    waitingCount: 1,
    options: { max: 30 },
  } as unknown as pg.Pool;
  try {
    tracePoolCheckout(pool);
    await traceWorldCommand("receive", async () => {
      startWorldLockTrace(client);
      worldLockPhase("commit-receipt-changes");
      pool.connect(() => {});
      void client.query("SELECT 'private test value'");
      await vi.advanceTimersByTimeAsync(10_000);
      const line = String(warning.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toMatchObject({
        event: "world-lock-pending",
        operation: "receive",
        pid: 42,
        phase: "commit-receipt-changes",
        pending: [
          { source: "postgres-pool-checkout", pool: { total: 30, idle: 0 } },
          { source: "postgres-transaction-query" },
        ],
      });
      expect(line).not.toContain("private test value");
      stopWorldLockTrace();
      expect(client.query).toBe(query);
      expect(Object.hasOwn(client, "query")).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(warning).toHaveBeenCalledTimes(1);
    });
  } finally {
    warning.mockRestore();
    vi.useRealTimers();
  }
});
