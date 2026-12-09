import pg from "pg";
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
  return {
    db,
    async lock(world: string, kind: "read" | "write" = "write") {
      mode = kind;
      waiting = performance.now();
      await acquireWorldLock(db, world, kind);
      acquired = performance.now();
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
      db.release();
      if (waiting === undefined) return;
      const end = settled ?? performance.now();
      const waitMs = Math.round((acquired ?? end) - waiting);
      const holdMs = acquired === undefined ? null : Math.round(end - acquired);
      if (
        Math.max(checkoutMs, waitMs, holdMs ?? 0, stealthCheckoutMs ?? 0) >=
        1000
      )
        console.info(
          JSON.stringify({
            event: "world-lock-timing",
            operation,
            mode,
            checkoutMs,
            stealthCheckoutMs,
            waitMs,
            holdMs,
          }),
        );
    },
  };
}
