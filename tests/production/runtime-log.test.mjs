import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { listenRuntimeLog } from "../../infra/production/monitor/runtime-log-collector.mjs";
import { openRuntimeLog } from "../../infra/production/monitor/runtime-log-store.mjs";
import {
  beginPlannedRuntimeStop,
  beginRuntimeLog,
  recordRuntimeError,
  stopRuntimeLog,
} from "../../infra/production/monitor/runtime-log-client.mjs";

const worlds = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
];
const start = Date.parse("2027-01-02T00:00:00.000Z");
const event = (at, world = worlds[0], service = "api") => ({
  at: new Date(at).toISOString(),
  world,
  service,
  revision: "f".repeat(40),
  operation: "/api/worlds/:id/session/choices",
  classification: "dependency_read_failed",
  code: "EXPERIENCE_UNAVAILABLE",
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "gestaloka-runtime-log-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function socketPath(root) {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\gestaloka-${root.split("-").at(-1)}`
    : join(root, "collector.sock");
}

const file = (root, name, path) => join(root, name, path);
async function readStream(root, stream) {
  const index = JSON.parse(
    await readFile(file(root, stream, "index.json"), "utf8"),
  );
  const entries = [];
  for (const { id, bytes } of index.segments) {
    const data = (await readFile(file(root, stream, `${id}.jsonl`))).subarray(
      0,
      bytes,
    );
    assert.equal(data.length, bytes);
    entries.push(
      ...data
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    );
  }
  return { index, entries };
}

test("segments survive collector replacement and lose only the over-budget stream", async (t) => {
  const root = await fixture(t);
  let now = start;
  const options = { now: () => now, eventLimit: 1600 };
  let store = openRuntimeLog(root, worlds, options);
  for (const world of worlds)
    for (const service of ["api", "worker"])
      store.append(`${world}/${service}`, event(now, world, service));
  const generation = await readFile(join(root, "generation"), "utf8");
  store = openRuntimeLog(root, worlds, options);
  assert.equal(await readFile(join(root, "generation"), "utf8"), generation);
  const stream = `${worlds[0]}/api`;
  for (let i = 0; i < 10; i++) {
    now += 300_000;
    store.append(stream, event(now));
  }
  const { index, entries } = await readStream(root, stream);
  assert.equal(index.lastSegment, 11);
  assert.ok(index.segments[0].id > 1);
  assert.ok(entries.length < 11);
  assert.equal((await readStream(root, `${worlds[1]}/api`)).entries.length, 1);
  assert.equal(
    (await readStream(root, `${worlds[0]}/worker`)).entries.length,
    1,
  );
  const deleted = (await readStream(root, "monitor")).entries[0].entry;
  assert.equal(deleted.stream, stream);
  assert.equal(deleted.segment, 1);
  assert.equal(deleted.reason, "capacity");
  now += 72 * 60 * 60_000 + 1;
  openRuntimeLog(root, worlds, options);
  assert.deepEqual((await readStream(root, stream)).entries, []);
  assert.deepEqual(await readdir(join(root, stream)), ["index.json"]);
});

test("collector persists projected events and lifecycle metadata on separate streams", async (t) => {
  const root = await fixture(t);
  const path = socketPath(root);
  const server = listenRuntimeLog(root, path, worlds, {
    now: () => start + 500,
  });
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  async function send(entry) {
    const socket = createConnection(path);
    const chunks = [];
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.write(JSON.stringify(entry) + "\n");
    await once(socket, "end");
    return Buffer.concat(chunks).toString();
  }
  const entry = event(start);
  assert.equal(await send({ ...entry, secret: "omit-me" }), "ok\n");
  assert.equal(
    await send({ ...entry, world: "unresolved-user-input" }),
    "unavailable\n",
  );
  const control = {
    kind: "start",
    at: entry.at,
    source: { slot: "api-next", generation: worlds[0] },
  };
  assert.equal(await send(control), "ok\n");
  assert.deepEqual((await readStream(root, `${entry.world}/api`)).entries, [
    { savedAt: "2027-01-02T00:00:00.500Z", entry },
  ]);
  assert.deepEqual(
    (await readStream(root, "monitor")).entries.map((line) => line.entry),
    [control],
  );
});

test("choices records both dependency outcomes once and separates format errors and expected rejection", async (t) => {
  const root = await fixture(t);
  for (const [name, value] of Object.entries({
    GESTALOKA_RUNTIME_LOG_SOCKET: socketPath(root),
    GESTALOKA_RUNTIME_LOG_WORLDS: worlds.join(","),
    LEGAL_OPERATOR_NAME: "Fixture operator",
    LEGAL_CONTACT: "fixture@example.test",
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const server = listenRuntimeLog(root, socketPath(root), worlds);
  await once(server, "listening");
  let app;
  t.after(async () => {
    await stopRuntimeLog();
    await app?.close();
    server.close();
    await once(server, "close");
  });
  const { createApp } = await import("../../apps/api/dist/app.js");
  const { AccessError } = await import("@gestaloka/server/access");
  const access = { botChoices: async () => ({}) };
  const identity = { session: async () => ({ userId: worlds[1] }) };
  const operations = {
    authorize: async () => {},
    pool: { query: async () => ({ rowCount: 1 }) },
    mcp: { resource: "https://example.test/mcp", options: {} },
    tokenSecret: "fixture-signing-key-for-runtime-log-test",
  };
  app = await createApp(access, identity, undefined, operations);
  t.mock.method(console, "error", () => {});
  beginRuntimeLog("api");
  const choices = (
    payload = {
      requestId: worlds[0],
      template: "fixture",
      picks: {},
      evidence: [],
    },
  ) =>
    app.inject({
      method: "POST",
      url: `/api/worlds/${worlds[0]}/session/choices`,
      headers: { "x-gestaloka-request": "1" },
      payload,
    });
  assert.equal((await choices({})).statusCode, 400);
  access.botChoices = async () => {
    throw new AccessError(403, "DENIED", "omit-me");
  };
  assert.equal((await choices()).statusCode, 403);
  access.botChoices = async () => {
    throw new AccessError(503, "EXPERIENCE_UNAVAILABLE", "omit-me");
  };
  assert.equal((await choices()).statusCode, 503);
  access.botChoices = async () => ({
    fields: [],
    evidence: [],
    experienceState: "unavailable",
    ready: false,
    usedBytes: 0,
    limitBytes: 0,
    materialBytes: 0,
    materialLimitBytes: 0,
  });
  assert.equal((await choices()).statusCode, 200);
  access.botChoices = async () => ({ invalidResponse: "omit-me" });
  assert.equal((await choices()).statusCode, 500);
  access.botChoices = async () => {
    throw Object.assign(new Error("omit-me"), { validation: [] });
  };
  assert.equal((await choices()).statusCode, 400);
  access.botChoices = async () => {
    throw Error("omit-me");
  };
  assert.equal((await choices()).statusCode, 500);
  await stopRuntimeLog();
  const entries = (await readStream(root, `${worlds[0]}/api`)).entries.map(
    (line) => line.entry,
  );
  assert.deepEqual(
    entries.map((entry) => entry.classification),
    [
      "dependency_read_failed",
      "dependency_read_failed",
      "response_invalid",
      "unknown_format_error",
      "internal_error",
    ],
  );
  assert.ok(!JSON.stringify(entries).includes("omit-me"));
});

test("a stopped collector bounds producer memory and records measured losses after recovery", async (t) => {
  const root = await fixture(t);
  const path = socketPath(root);
  const keys = ["GESTALOKA_RUNTIME_LOG_SOCKET", "GESTALOKA_RUNTIME_LOG_WORLDS"];
  const previous = keys.map((key) => process.env[key]);
  [
    process.env.GESTALOKA_RUNTIME_LOG_SOCKET,
    process.env.GESTALOKA_RUNTIME_LOG_WORLDS,
  ] = [path, worlds.join(",")];
  let server;
  t.after(async () => {
    await stopRuntimeLog();
    for (const [i, key] of keys.entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
    if (server) {
      server.close();
      await once(server, "close");
    }
  });
  beginRuntimeLog("worker");
  for (let i = 0; i < 80; i++)
    recordRuntimeError("fixture_worker", "internal_error", {
      world: worlds[0],
    });
  await delay(25);
  server = listenRuntimeLog(root, path, worlds);
  await once(server, "listening");
  let recorded = 0;
  let dropped = 0;
  for (let i = 0; i < 120 && recorded + dropped < 80; i++) {
    await delay(100);
    const rows = (await readStream(root, "monitor")).entries.map(
      (line) => line.entry,
    );
    dropped = rows
      .filter((item) => item.kind === "dropped" && item.world === worlds[0])
      .reduce((count, item) => count + item.count, 0);
    recorded = (await readStream(root, `${worlds[0]}/worker`)).entries.length;
  }
  assert.ok(dropped >= 16, `saved ${recorded}, dropped ${dropped}`);
  assert.equal(recorded + dropped, 80);
  const end = await beginPlannedRuntimeStop(path, "backup", ["api", "worker"]);
  await end();
  const controls = (await readStream(root, "monitor")).entries.map(
    (line) => line.entry,
  );
  const [planned, ended] = controls.slice(-2);
  assert.equal(planned.kind, "planned_stop_start");
  assert.deepEqual(planned.slots, ["api", "worker"]);
  assert.equal(ended.kind, "planned_stop_end");
  assert.equal(ended.id, planned.id);
});
