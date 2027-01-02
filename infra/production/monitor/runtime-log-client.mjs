import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { errorCodes, unknownWorld } from "./runtime-log-format.mjs";

function transmit(path, row, ref = false) {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    let response = "";
    if (!ref) socket.unref();
    socket.setEncoding("utf8");
    socket.setTimeout(1000, () => socket.destroy());
    socket.on("connect", () => socket.write(`${JSON.stringify(row)}\n`));
    socket.on("data", (chunk) => {
      response += chunk;
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => resolve(response === "ok\n"));
  });
}

let active;

export function beginRuntimeLog(service) {
  const path = process.env.GESTALOKA_RUNTIME_LOG_SOCKET;
  if (!path || active) return;
  const worldIds = new Set(
    (process.env.GESTALOKA_RUNTIME_LOG_WORLDS ?? "").split(","),
  );
  worldIds.delete("");
  const source = {
    slot:
      service === "worker"
        ? service
        : process.env.GESTALOKA_RUNTIME_LOG_SLOT === "api-next"
          ? "api-next"
          : "api",
    generation: randomUUID(),
  };
  const revisionValue = process.env.GESTALOKA_SOURCE_REVISION ?? "";
  const revision = /^[a-f0-9]{40}$/.test(revisionValue)
    ? revisionValue
    : "unknown";
  const queue = [];
  const drops = new Map();
  let sending = false;
  let preferDrop = true;
  let retry;
  let closing;
  const clock = () => new Date().toISOString();

  function markDrop(row) {
    const world = row.world ?? unknownWorld;
    const at = row.at ?? row.from;
    const until = row.until ?? new Date(Date.parse(at) + 1).toISOString();
    const dropped = drops.get(world);
    if (dropped) {
      dropped.count += row.count ?? 1;
      if (at < dropped.from) dropped.from = at;
      if (until > dropped.until) dropped.until = until;
    } else {
      drops.set(world, {
        kind: "dropped",
        world,
        service,
        from: at,
        until,
        count: row.count ?? 1,
      });
    }
  }

  async function drain() {
    if (sending || retry) return;
    sending = true;
    try {
      while (queue.length || drops.size) {
        const drop = drops.values().next().value;
        const row = (preferDrop ? drop : undefined) ?? queue.shift() ?? drop;
        if (row.kind === "dropped") drops.delete(row.world);
        // An interrupted acknowledgement can follow a successful append. Do not replay the row.
        if (!(await transmit(path, row))) {
          markDrop(row);
          retry = setTimeout(() => {
            retry = undefined;
            void drain();
          }, 1000).unref();
          return;
        }
        preferDrop = row.kind !== "dropped";
      }
      closing?.();
    } finally {
      sending = false;
    }
  }

  function enqueue(row) {
    if (queue.length < 64) queue.push(row);
    else markDrop(row);
    void drain();
  }

  const lifecycle = (kind) => enqueue({ kind, at: clock(), source });
  lifecycle("start");
  const heartbeat = setInterval(() => lifecycle("heartbeat"), 60_000).unref();
  const onFatal = () => active?.record("uncaught_exception", "internal_error");
  process.on("uncaughtExceptionMonitor", onFatal);
  active = {
    service,
    record(operation, classification, context = {}) {
      enqueue({
        at: clock(),
        world: worldIds.has(context.world) ? context.world : unknownWorld,
        service,
        revision,
        operation,
        classification,
        code: errorCodes.includes(context.code) ? context.code : null,
      });
    },
    stop() {
      clearInterval(heartbeat);
      process.removeListener("uncaughtExceptionMonitor", onFatal);
      return new Promise((resolve) => {
        const timeout = setTimeout(resolve, 1000);
        closing = () => {
          clearTimeout(timeout);
          resolve();
        };
        lifecycle("stop");
      });
    },
  };
}

export function recordRuntimeError(operation, classification, context) {
  active?.record(operation, classification, context);
}

export function recordWorkerRuntimeError(operation, context) {
  if (active?.service === "worker")
    active.record(operation, "internal_error", context);
}

export async function stopRuntimeLog() {
  const client = active;
  active = undefined;
  await client?.stop();
}

export function beginPlannedRuntimeStop(path, reason, slots) {
  if (!path) return;
  const id = randomUUID();
  const now = Date.now();
  const at = new Date(now).toISOString();
  const plannedUntil = new Date(now + 30 * 60_000).toISOString();
  const start = {
    kind: "planned_stop_start",
    id,
    at,
    plannedUntil,
    reason,
    slots,
  };
  try {
    const sender = fork(
      new URL(import.meta.url),
      [path, JSON.stringify(start)],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        execArgv: [],
        windowsHide: true,
      },
    );
    sender.on("error", () => {});
    sender.unref();
    sender.channel?.unref();
    return () => {
      if (!sender.connected) return;
      sender.channel?.ref();
      sender.send(
        { kind: "planned_stop_end", id, at: new Date().toISOString() },
        () => {
          if (sender.connected) sender.disconnect();
        },
      );
    };
  } catch {
    // The recorder is optional during a service transition.
  }
}

if (import.meta.main && process.send) {
  const [, , path, encodedStart] = process.argv;
  const end = new Promise((resolve) => {
    process.once("message", resolve);
    process.once("disconnect", () => resolve(undefined));
  });
  const send = async (entry) => {
    while (!(await transmit(path, entry, true).catch(() => false)))
      await delay(1000);
  };
  await send(JSON.parse(encodedStart));
  const finished = await end;
  if (finished) await send(finished);
}
