import { AsyncLocalStorage } from "node:async_hooks";
import type { Driver } from "neo4j-driver";
import type pg from "pg";
import { npcWorkerTiming } from "./npc-worker-timing.js";

type Wait = {
  source: string;
  started: number;
  call: Error;
  pool: pg.Pool | undefined;
};

type Trace = {
  operation: string;
  endPhase?: ((phase: string) => void) | undefined;
  phase: string;
  phaseStarted: number;
  lockedAt?: number;
  timer?: ReturnType<typeof setInterval>;
  restoreQuery?: () => void;
  pending: Set<Wait>;
};

const traces = new AsyncLocalStorage<Trace>();

export function traceWorldCommand<T>(operation: string, work: () => T) {
  return traces.run(
    {
      operation,
      phase: "check-request",
      phaseStarted: 0,
      pending: new Set(),
    },
    work,
  );
}

export function worldLockPhase(phase: string) {
  const trace = traces.getStore();
  if (trace?.lockedAt === undefined) return;
  trace.endPhase?.(trace.phase);
  trace.phase = phase;
  trace.phaseStarted = performance.now();
}

function frames(call: Error) {
  return (call.stack ?? "")
    .replaceAll("\\", "/")
    .split("\n")
    .filter((line) => !line.includes("world-lock-trace"))
    .flatMap(
      (line) => line.match(/(?:packages|apps)\/[\w./-]+:\d+:\d+/)?.[0] ?? [],
    )
    .slice(0, 6);
}

export function startWorldLockTrace(
  client: pg.PoolClient,
  endPhase?: (phase: string) => void,
) {
  const trace = traces.getStore();
  if (!trace) return;
  trace.endPhase = endPhase;
  const started = performance.now();
  trace.lockedAt = trace.phaseStarted = started;
  const queryProperty = Object.getOwnPropertyDescriptor(client, "query");
  const query = client.query;
  client.query = ((...args: unknown[]) => {
    const done = pendingWait("postgres-transaction-query");
    const callback = args.at(-1);
    if (done && typeof callback === "function")
      args[args.length - 1] = function (this: unknown, ...values: unknown[]) {
        done();
        return Reflect.apply(callback, this, values);
      };
    try {
      const result = Reflect.apply(query, client, args);
      return done && result instanceof Promise ? result.finally(done) : result;
    } catch (error) {
      done?.();
      throw error;
    }
  }) as pg.PoolClient["query"];
  trace.restoreQuery = () => {
    if (queryProperty) Object.defineProperty(client, "query", queryProperty);
    else Reflect.deleteProperty(client, "query");
  };
  const pid = "processID" in client ? client.processID : undefined;
  const npcClaimId = npcWorkerTiming.getStore()?.claimId;
  trace.timer = setInterval(() => {
    const now = performance.now();
    console.warn(
      JSON.stringify({
        event: "world-lock-pending",
        npcClaimId,
        operation: trace.operation,
        pid: typeof pid === "number" ? pid : undefined,
        heldMs: Math.round(now - started),
        phase: trace.phase,
        phaseMs: Math.round(now - trace.phaseStarted),
        pending: [...trace.pending].slice(0, 4).map((wait) => ({
          source: wait.source,
          elapsedMs: Math.round(now - wait.started),
          frames: frames(wait.call),
          ...(wait.pool && {
            pool: {
              total: wait.pool.totalCount,
              idle: wait.pool.idleCount,
              waiting: wait.pool.waitingCount,
              max: wait.pool.options.max,
            },
          }),
        })),
      }),
    );
  }, 10_000).unref();
}

export function stopWorldLockTrace() {
  const trace = traces.getStore();
  if (!trace) return;
  trace.endPhase?.(trace.phase);
  clearInterval(trace.timer);
  trace.restoreQuery?.();
  delete trace.endPhase;
  delete trace.timer;
  delete trace.restoreQuery;
  delete trace.lockedAt;
  trace.pending.clear();
}

function pendingWait(source: string, pool?: pg.Pool) {
  const trace = traces.getStore();
  if (trace?.lockedAt === undefined) return;
  const wait = { source, started: performance.now(), call: new Error(), pool };
  trace.pending.add(wait);
  return () => {
    trace.pending.delete(wait);
  };
}

export function tracePoolCheckout(pool: pg.Pool) {
  const connect = pool.connect.bind(pool);
  pool.connect = ((callback?: Parameters<pg.Pool["connect"]>[0]) => {
    const done = pendingWait("postgres-pool-checkout", pool);
    if (callback)
      return done
        ? connect((error, client, release) => {
            done();
            callback(error, client, release);
          })
        : connect(callback);
    const result = connect();
    return done ? result.finally(done) : result;
  }) as pg.Pool["connect"];
}

function tracePromise<A extends unknown[], T>(
  source: string,
  call: (...args: A) => Promise<T>,
) {
  return (...args: A) => {
    const done = pendingWait(source);
    try {
      const result = call(...args);
      return done ? result.finally(done) : result;
    } catch (error) {
      done?.();
      throw error;
    }
  };
}

export function traceGraphWaits(driver: Driver) {
  driver.executeQuery = tracePromise(
    "neo4j-query",
    driver.executeQuery.bind(driver),
  ) as Driver["executeQuery"];
  const openSession = driver.session.bind(driver);
  driver.session = (...args) => {
    const session = openSession(...args);
    if (traces.getStore()?.lockedAt !== undefined) {
      session.executeRead = tracePromise(
        "neo4j-read-transaction",
        session.executeRead.bind(session),
      );
      session.executeWrite = tracePromise(
        "neo4j-write-transaction",
        session.executeWrite.bind(session),
      );
    }
    return session;
  };
}
