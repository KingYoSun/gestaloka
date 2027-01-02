import { chmodSync } from "node:fs";
import { createServer } from "node:net";
import { openRuntimeLog } from "./runtime-log-store.mjs";
import {
  classifications,
  errorCodes,
  eventStream,
  monitorStream,
  services,
  slots,
  unknownWorld,
} from "./runtime-log-format.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const revisionPattern = /^[a-f0-9]{40}$/;
const operationPattern = /^[a-zA-Z0-9_/:.-]{1,160}$/;
const timestamp = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

function ingest(store, worlds, row) {
  if (!row || typeof row !== "object")
    throw Error("invalid runtime log record");
  const { kind, at, world, service } = row;
  if (!kind) {
    const { revision, operation, classification, code } = row;
    if (
      !timestamp(at) ||
      !worlds.has(world) ||
      !services.includes(service) ||
      typeof revision !== "string" ||
      !(revision === "unknown" || revisionPattern.test(revision)) ||
      typeof operation !== "string" ||
      !operationPattern.test(operation) ||
      !classifications.includes(classification) ||
      !(code === null || errorCodes.includes(code))
    )
      throw Error("invalid runtime log event");
    return store.append(eventStream(world, service), {
      at,
      world,
      service,
      revision,
      operation,
      classification,
      code,
    });
  }
  if (kind === "dropped") {
    const { from, until, count } = row;
    if (
      !worlds.has(world) ||
      !services.includes(service) ||
      !timestamp(from) ||
      !timestamp(until) ||
      from >= until ||
      !Number.isSafeInteger(count) ||
      count < 1
    )
      throw Error("invalid runtime log drop");
    return store.append(monitorStream, {
      kind,
      from,
      until,
      count,
      world,
      service,
    });
  }
  if (!timestamp(at)) throw Error("invalid runtime log timestamp");
  if (kind === "start" || kind === "stop" || kind === "heartbeat") {
    const { slot, generation } = row.source ?? {};
    if (
      !slots.includes(slot) ||
      typeof generation !== "string" ||
      !uuid.test(generation)
    )
      throw Error("invalid runtime log source");
    return store.append(monitorStream, {
      kind,
      at,
      source: { slot, generation },
    });
  }
  const { id } = row;
  if (typeof id !== "string" || !uuid.test(id))
    throw Error("invalid planned stop ID");
  if (kind === "planned_stop_end")
    return store.append(monitorStream, { kind, id, at });
  const { reason, plannedUntil } = row;
  if (
    kind !== "planned_stop_start" ||
    !["deploy", "backup"].includes(reason) ||
    !timestamp(plannedUntil) ||
    plannedUntil <= at ||
    !Array.isArray(row.slots) ||
    row.slots.length < 1 ||
    row.slots.length > slots.length ||
    row.slots.some((slot) => !slots.includes(slot))
  )
    throw Error("invalid planned stop");
  return store.append(monitorStream, {
    kind,
    id,
    at,
    reason,
    plannedUntil,
    slots: row.slots,
  });
}

export function listenRuntimeLog(root, path, knownWorlds, options) {
  if (
    knownWorlds.length !== 2 ||
    new Set(knownWorlds).size !== 2 ||
    knownWorlds.some((world) => !uuid.test(world))
  )
    throw Error("two world UUIDs are required");
  const worlds = new Set([...knownWorlds, unknownWorld]);
  let store;
  let sweep;
  const server = createServer((socket) => {
    if (!store) return socket.destroy();
    let input = Buffer.alloc(0);
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      if (input.length + chunk.length > 2048) return socket.destroy();
      input = Buffer.concat([input, chunk]);
      if (!input.includes(10)) return;
      try {
        ingest(store, worlds, JSON.parse(input.toString("utf8")));
        socket.end("ok\n");
      } catch {
        socket.end("unavailable\n");
      }
    });
  });
  server.maxConnections = 16;
  server.on("close", () => clearInterval(sweep));
  server.listen(path, () => {
    if (process.platform !== "win32") chmodSync(path, 0o660);
    store = openRuntimeLog(root, knownWorlds, options);
    sweep = setInterval(() => {
      try {
        store.sweep();
      } catch {
        /* The next sweep retries after storage recovers. */
      }
    }, 300_000).unref();
  });
  return server;
}

if (import.meta.main) {
  const [root, path, ...worlds] = process.argv.slice(2);
  if (!root || !path)
    throw Error("runtime-log-collector <root> <socket> <world> <world>");
  const server = listenRuntimeLog(root, path, worlds);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
