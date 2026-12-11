import pg from "pg";
import { npcWorkerTiming } from "./npc-worker-timing.js";
import { startWorldLockTrace, stopWorldLockTrace } from "./world-lock-trace.js";

const stealthPools = new WeakMap<pg.Pool, pg.Pool>();

export function stealthPool(main: pg.Pool) {
  let pool = stealthPools.get(main);
  if (!pool) {
    pool = new pg.Pool({
      ...main.options,
      password: main.options.password,
      max: 1,
    });
    pool.on("error", (error) => console.error(error));
    pool.on("connect", (client) =>
      client.on("error", (error) => console.error(error)),
    );
    stealthPools.set(main, pool);
  }
  return pool;
}

export async function closeStealthPool(main: pg.Pool) {
  await stealthPools.get(main)?.end();
}

export async function acquireWorldLock(
  db: Pick<pg.Pool, "query">,
  world: string,
  mode: "read" | "write" = "write",
) {
  await db.query(
    mode === "read"
      ? "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,225))"
      : "SELECT pg_advisory_xact_lock(hashtextextended($1,225))",
    [world],
  );
}

const stageMarks = new WeakMap<object, (stage: string) => void>();

// ロックに使う接続で、直前の区切りからの時間を工程の名前で記録する。ほかの接続では何もしない。
export function markLockStage(db: object, stage: string) {
  stageMarks.get(db)?.(stage);
}

export async function worldLockConnection(
  pool: pg.Pool,
  operation: string,
  stealthCheckoutMs?: number,
) {
  const started = performance.now();
  const db = await pool.connect();
  const checkoutMs = Math.round(performance.now() - started);
  const traced = operation === "update" || operation === "receive";
  let mode: "read" | "write" | undefined;
  let waiting: number | undefined;
  let acquired: number | undefined;
  let settled: number | undefined;
  let marked = performance.now();
  const stages: Record<string, number> = {};
  const mark = (stage: string) => {
    const now = performance.now();
    stages[stage] = (stages[stage] ?? 0) + Math.round(now - marked);
    marked = now;
  };
  stageMarks.set(db, mark);
  return {
    db,
    async lock(world: string, kind: "read" | "write" = "write") {
      mode = kind;
      waiting = performance.now();
      await acquireWorldLock(db, world, kind);
      acquired = performance.now();
      // ロックの前に済ませた工程と後の工程を、記録の順で見分ける。
      mark("lockWait");
      if (traced) startWorldLockTrace(db);
    },
    async settle(sql: "COMMIT" | "ROLLBACK") {
      try {
        await db.query(sql);
      } finally {
        if (traced) stopWorldLockTrace();
        settled ??= performance.now();
      }
    },
    release() {
      if (traced) stopWorldLockTrace();
      stageMarks.delete(db);
      db.release();
      if (waiting === undefined || mode === undefined) return;
      const end = settled ?? performance.now();
      const waitMs = Math.round((acquired ?? end) - waiting);
      const holdMs = acquired === undefined ? null : Math.round(end - acquired);
      const timing = npcWorkerTiming.getStore();
      timing?.lock(mode, checkoutMs, waitMs, holdMs ?? 0);
      if (
        Math.max(
          checkoutMs,
          stealthCheckoutMs ?? 0,
          Math.round(end - started) - checkoutMs,
        ) >= 1000
      )
        console.warn(
          JSON.stringify({
            event: "world-lock-timing",
            npcClaimId: timing?.claimId,
            operation,
            mode,
            checkoutMs,
            stealthCheckoutMs,
            waitMs,
            holdMs,
            stages,
          }),
        );
    },
  };
}
