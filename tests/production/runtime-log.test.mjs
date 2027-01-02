import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  truncate,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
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

async function plannedRecords(root, count) {
  for (let i = 0; i < 120; i++) {
    const controls = (await readStream(root, "monitor")).entries
      .map((line) => line.entry)
      .filter((entry) => entry.kind.startsWith("planned_stop_"));
    if (controls.length >= count) return controls;
    await delay(50);
  }
  assert.fail("planned stop records did not arrive");
}

async function failNeedCommit() {
  const { endTurnNeeds } =
    await import("../../packages/server/dist/runtime/needs.js");
  const result = await endTurnNeeds(
    {
      query: async (sql) => ({
        rows: sql.startsWith("SELECT key,")
          ? [{ key: `buff:${worlds[1]}` }]
          : [],
      }),
    },
    {
      context: () => ({ marked: async () => [{ id: worlds[1], turns: 1 }] }),
      receipt: async () => {
        throw Error("omit-me");
      },
    },
    {
      world: worlds[0],
      actor: worlds[1],
      graph: "fixture",
      at: start,
      turnKey: "fixture",
      buffsOnly: async () => true,
    },
  );
  assert.deepEqual(result, []);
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
  const { IdentityError } = await import("@gestaloka/server/identity");
  const { ReadSlots } =
    await import("../../packages/server/dist/runtime/observation.js");
  const { z } = await import("zod");
  const access = { botChoices: async () => ({}) };
  const identity = { session: async () => ({ userId: worlds[1] }) };
  let scopes = ["worlds.read"];
  const operations = {
    authorize: async () => {},
    pool: { query: async () => ({ rowCount: 1 }) },
    mcp: {
      resource: "https://example.test/mcp",
      options: {},
      verify: async () => ({
        userId: worlds[1],
        scopes,
        advertisedReadScopes: [],
      }),
    },
    execute: async () => {
      throw new Error("omit-me");
    },
    state: async () => z.number().parse("omit-me"),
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
    world = worlds[0],
  ) =>
    app.inject({
      method: "POST",
      url: `/api/worlds/${world}/session/choices`,
      headers: { "x-gestaloka-request": "1" },
      payload,
    });
  assert.equal((await choices({})).statusCode, 400);
  identity.session = async () => {
    throw new IdentityError(401);
  };
  assert.equal((await choices()).statusCode, 401);
  identity.session = async () => {
    throw new IdentityError(503);
  };
  assert.equal((await choices()).statusCode, 503);
  identity.session = async () => ({ userId: worlds[1] });
  access.botChoices = async () => {
    throw new AccessError(503, "BILLING_NOT_CONFIGURED", "omit-me");
  };
  assert.equal((await choices(undefined, worlds[1])).statusCode, 503);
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
  assert.equal((await app.inject({ url: "/api/account" })).statusCode, 400);
  const mcp = (world = worlds[0]) =>
    app.inject({
      url: "/mcp",
      method: "POST",
      headers: {
        host: "example.test",
        accept: "application/json, text/event-stream",
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "worlds_read",
          arguments: { worldId: world, requestId: worlds[1] },
        },
      },
    });
  const mcpResult = async (world) =>
    JSON.parse((await mcp(world)).body.match(/^data: (.*)$/m)[1]);
  assert.equal((await mcpResult()).result?.isError, true);
  operations.execute = async () => {
    throw new AccessError(403, "DENIED", "omit-me");
  };
  assert.equal((await mcpResult()).result?.isError, true);
  scopes = [];
  operations.execute = async () => {
    throw Error("omit-me");
  };
  assert.equal((await mcp()).statusCode, 500);
  operations.execute = async () => {
    throw new AccessError(403, "DENIED", "omit-me");
  };
  assert.equal((await mcp()).statusCode, 403);
  const slots = new ReadSlots(0);
  operations.execute = () => slots.run(() => assert.fail("read was admitted"));
  scopes = ["worlds.read"];
  assert.equal((await mcpResult(worlds[1])).result?.isError, true);
  await failNeedCommit();
  await stopRuntimeLog();
  const entries = (await readStream(root, `${worlds[0]}/api`)).entries.map(
    (line) => line.entry,
  );
  await t.test("unexpected identity and MCP failures each add a record", () => {
    assert.deepEqual(
      entries
        .filter(
          (entry) =>
            entry.operation !== "/mcp" && entry.operation !== "end_turn_needs",
        )
        .map((entry) => entry.classification),
      [
        "internal_error",
        "dependency_read_failed",
        "dependency_read_failed",
        "response_invalid",
        "unknown_format_error",
        "internal_error",
      ],
    );
  });
  await t.test(
    "MCP retains the parsed world when execution fails before scope denial",
    async () => {
      const unscoped = (await readStream(root, "unknown/api")).entries;
      assert.equal(
        unscoped.filter(({ entry }) => entry.operation === "/mcp").length,
        0,
      );
      assert.equal(
        entries.filter((entry) => entry.operation === "/mcp").length,
        2,
      );
    },
  );
  await t.test(
    "READ_BUSY does not create an internal error record",
    async () => {
      const secondWorld = (await readStream(root, `${worlds[1]}/api`)).entries;
      assert.equal(
        secondWorld.filter(({ entry }) => entry.operation === "/mcp").length,
        0,
      );
    },
  );
  await t.test("need commit failure adds one API record", () => {
    assert.deepEqual(
      entries
        .filter((entry) => entry.operation === "end_turn_needs")
        .map((entry) => entry.service),
      ["api"],
    );
  });
  await t.test("unconfigured billing is an expected refusal", async () => {
    const secondWorld = (await readStream(root, `${worlds[1]}/api`)).entries;
    assert.equal(
      secondWorld.filter(
        ({ entry }) => entry.operation === "/api/worlds/:id/session/choices",
      ).length,
      0,
    );
  });
  await t.test(
    "an operations ZodError is an unknown format error",
    async () => {
      const unscoped = (await readStream(root, "unknown/api")).entries.map(
        (line) => line.entry,
      );
      assert.deepEqual(
        unscoped.map(({ operation, classification }) => [
          operation,
          classification,
        ]),
        [["/api/account", "unknown_format_error"]],
      );
    },
  );
  assert.ok(!JSON.stringify(entries).includes("omit-me"));
});

test("worker records separate job failures and preserves expected control-flow outcomes", async (t) => {
  const root = await fixture(t);
  const path = socketPath(root);
  const keys = ["GESTALOKA_RUNTIME_LOG_SOCKET", "GESTALOKA_RUNTIME_LOG_WORLDS"];
  const previous = keys.map((key) => process.env[key]);
  [
    process.env.GESTALOKA_RUNTIME_LOG_SOCKET,
    process.env.GESTALOKA_RUNTIME_LOG_WORLDS,
  ] = [path, worlds.join(",")];
  const server = listenRuntimeLog(root, path, worlds);
  await once(server, "listening");
  t.after(async () => {
    await stopRuntimeLog();
    for (const [i, key] of keys.entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
    server.close();
    await once(server, "close");
  });
  const { WorldConstruction } = await import("@gestaloka/server/construction");
  const { WorldPlayers } = await import("@gestaloka/server/players");
  const { InspectionWorker } = await import("@gestaloka/server");
  const { runEvaluation } =
    await import("../../packages/server/dist/inspection/evaluate.js");
  const { BotPlay } = await import("@gestaloka/server/play");
  const { AccessError } = await import("@gestaloka/server/access");
  const { RuntimeStopped } =
    await import("../../packages/server/dist/runtime/control.js");
  const { SupersededWorker } = await import("@gestaloka/server/agent");
  const failures = [
    Error("omit-me"),
    new AccessError(403, "DENIED", "omit-me"),
    new RuntimeStopped("MAINTENANCE", "omit-me"),
    new SupersededWorker("omit-me"),
    Error("omit-me"),
  ];
  const queue = {
    work: async (...args) =>
      args.at(-1)(
        failures.map((_, i) => ({ id: String(i), data: { id: String(i) } })),
      ),
  };
  const construction = new WorldConstruction({}, {}, queue);
  construction.get = async () => ({ state: "running", world_id: worlds[0] });
  construction.tick = async (id) => {
    throw failures[Number(id)];
  };
  const players = new WorldPlayers(construction);
  players.tick = construction.tick;
  const inspection = new InspectionWorker({}, queue, "fixture");
  inspection.tick = async () => {
    throw Error("omit-me");
  };
  const session = {
    id: worlds[1],
    world_id: worlds[0],
    data: {
      number: 1,
      turn: worlds[1],
      members: [{ actorId: worlds[1], instant: {} }],
    },
  };
  const pool = {
    query: async (sql) => {
      if (
        sql.startsWith("SELECT s.* FROM bot_session") ||
        sql.startsWith("SELECT * FROM bot_session WHERE data ? 'nextRegular'")
      )
        return { rows: [session] };
      if (sql.includes("SELECT n.user_id,n.memory")) return { rows: [{}] };
      if (sql.includes("FROM bot_plan p JOIN bot_request r"))
        return {
          rows: [{ id: worlds[1], world_id: worlds[0], actor_id: worlds[1] }],
        };
      return { rows: [] };
    },
    connect: async () => ({
      query: async (sql) => {
        if (sql.startsWith("SELECT id,prepared_turn")) throw Error("omit-me");
        return { rows: [] };
      },
      release() {},
    }),
  };
  const play = new BotPlay({ pool, agent: { store: {} } });
  play.world = play.advance = async () => {
    throw Error("omit-me");
  };
  const due = { world_id: worlds[0], actor_id: worlds[1], due: new Date() };
  play.npcWork.due = async () => [due];
  play.npcWork.claim = async () => ({ ...due, work_claim: worlds[1] });
  play.npcWork.release = async () => {};
  play.blueprints.recover =
    play.applications.expire =
    play.tools.remindAppointments =
      async () => {};
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "info", () => {});
  beginRuntimeLog("worker");
  await construction.work();
  await players.work();
  await assert.rejects(inspection.work(), /omit-me/);
  const evaluation = await runEvaluation(
    {
      query: async (sql) => {
        if (sql.includes("RETURNING manifest_id"))
          return { rows: [{ manifest_id: "fixture", configuration: {} }] };
        if (sql.startsWith("SELECT data FROM inspection_manifest"))
          return { rows: [{ data: { rejected: "omit-me" } }] };
        return { rows: [] };
      },
    },
    worlds[1],
    "fixture",
  );
  assert.equal(evaluation.status, "failed");
  await play.tickNpcs();
  await play.expire();
  const { recordReservationPatrol } =
    await import("../../packages/server/dist/runtime/reservation-patrol.js");
  const patrol = {
    startedAt: new Date(),
    complete: true,
    reached: 0,
    held: [],
    refused: [],
  };
  for (const error of [failures[0], failures[2]])
    await recordReservationPatrol(
      {
        connect: async () => {
          throw error;
        },
      },
      patrol,
      new Date(),
    );
  await failNeedCommit();

  const turnPlay = new BotPlay({
    pool: {
      query: async (sql) => ({
        rows: sql.includes("SELECT n.user_id,n.memory")
          ? [{ user_id: worlds[1] }]
          : sql.startsWith("SELECT user_id,authority,started_at")
            ? [{ started_at: new Date() }]
            : [],
      }),
    },
    agent: {
      store: {
        context: () => ({
          inventorySettings: async () => ({ enabled: false }),
        }),
      },
    },
  });
  turnPlay.world = async () => ({ id: worlds[0] });
  turnPlay.current = async () => ({
    ...session,
    data: {
      ...session.data,
      receiving: { id: worlds[1], recipients: [worlds[1]], decided: [] },
    },
  });
  turnPlay.status = async () => ({
    actorId: worlds[1],
    turn: 1,
    callsLimit: 10,
    receiving: { applicationId: worlds[1] },
  });
  turnPlay.companions.of = async () => undefined;
  let failingDecisions = 0;
  turnPlay.search = async () => {
    failingDecisions++;
    throw Error("omit-me");
  };
  turnPlay.submit = async () => ({});
  Object.assign(turnPlay.npcWork, {
    due: async () => [due],
    claim: async () => ({
      ...due,
      work_claim: worlds[1],
      assignment_id: worlds[1],
    }),
    pending: async () => undefined,
    conversationTasks: async () => ({}),
    recent: async () => [],
    release: async () => {},
    discard: async (_claim, _id, reason) =>
      assert.equal(reason, "NPC_TURN_FAILED"),
    prepare: async () => {},
    recover: async () => {},
  });
  for (let attempt = 0; attempt < 3; attempt++) await turnPlay.tickNpcs();
  assert.equal(failingDecisions, 3);
  await stopRuntimeLog();
  const entries = (await readStream(root, `${worlds[0]}/worker`)).entries.map(
    (line) => line.entry,
  );
  const unscoped = (await readStream(root, "unknown/worker")).entries.map(
    (line) => line.entry,
  );
  assert.deepEqual(entries.map((entry) => entry.operation).slice(0, 6), [
    "world_construction",
    "world_construction",
    "instant_turn",
    "server_npc_turn",
    "expire_turn",
    "settle_ended_turn",
  ]);
  assert.deepEqual(unscoped.map((entry) => entry.operation).slice(0, 4), [
    "world_join",
    "world_join",
    "narrative_inspection",
    "inspection_evaluation",
  ]);
  await t.test(
    "patrol recording failure adds one record and maintenance adds zero",
    () => {
      assert.deepEqual(
        unscoped.slice(4).map((entry) => entry.operation),
        ["reservation_patrol"],
      );
    },
  );
  await t.test("need commit failure adds one worker record", () => {
    assert.deepEqual(
      entries
        .filter((entry) => entry.operation === "end_turn_needs")
        .map((entry) => entry.service),
      ["worker"],
    );
  });
  await t.test(
    "all three failed NPC attempts are recorded once even when the last hands off the turn",
    () => {
      assert.deepEqual(
        entries
          .filter((entry) => entry.operation !== "end_turn_needs")
          .slice(6)
          .map((entry) => entry.operation),
        Array(3).fill("server_npc_turn"),
      );
    },
  );
  assert.ok(!JSON.stringify([...entries, ...unscoped]).includes("omit-me"));
});

test("record-check installation lists the runtime query module alongside the existing entry point", async () => {
  const instructions = await readFile(
    new URL("../../infra/production/openclaw/record-check.md", import.meta.url),
    "utf8",
  );
  assert.match(instructions, /record-check\.py[^\n]*runtime_log_query\.py/);
});

test("controller uses the isolated Compose overlay when recreating runtime services", async (t) => {
  const { BackupEngine } = await import("../../infra/production/engine.mjs");
  const calls = [];
  const engine = new BackupEngine(await fixture(t), async (args) => {
    calls.push(args);
  });
  engine.project = "runtime-fixture";
  const name = "GESTALOKA_RUNTIME_LOG_SOCKET_DIR";
  const previous = process.env[name];
  process.env[name] = "/tmp/fixture-runtime-log";
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  engine.env = { DEPLOYMENT_MODE: "testing" };
  await engine.compose("up", "-d", "api", "worker");
  assert.ok(
    calls[0].includes("/app/infra/production/runtime-log.isolated.yaml"),
  );
  engine.env.DEPLOYMENT_MODE = "production";
  await engine.compose("up", "-d", "api", "worker");
  assert.ok(
    !calls[1].includes("/app/infra/production/runtime-log.isolated.yaml"),
  );
});

test("failed index replacement after deletion does not reuse the removed segment", async (t) => {
  for (const restart of [false, true]) {
    await t.test(
      restart ? "after restarting" : "while collector is still running",
      async (t) => {
        const root = await fixture(t);
        let now = start;
        const options = { now: () => now, eventLimit: 810 };
        let store = openRuntimeLog(root, worlds, options);
        const stream = `${worlds[0]}/api`;
        store.append(stream, event(now));
        const temporary = file(root, stream, "index.json.tmp");
        await mkdir(temporary);
        now += 10;
        assert.throws(() => store.append(stream, event(now)));
        await rmdir(temporary);
        if (restart) store = openRuntimeLog(root, worlds, options);
        now += 10;
        const entry = {
          ...event(now),
          revision: "unknown",
          operation: "fixture",
          classification: "internal_error",
          code: null,
        };
        store.append(stream, entry);
        const { index, entries } = await readStream(root, stream);
        assert.equal(index.lastSegment, 2);
        assert.deepEqual(
          entries.map((line) => line.entry),
          [entry],
        );
      },
    );
  }
});

test("a restored collector receives both boundaries of a planned stop", async (t) => {
  const root = await fixture(t);
  const path = socketPath(root);
  const end = beginPlannedRuntimeStop(path, "backup", ["api", "worker"]);
  await delay(200);
  const server = listenRuntimeLog(root, path, worlds);
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  try {
    assert.deepEqual(
      (await plannedRecords(root, 1)).map(({ kind }) => kind),
      ["planned_stop_start"],
    );
  } finally {
    end();
  }
  const controls = await plannedRecords(root, 2);
  assert.deepEqual(
    controls.map(({ kind }) => kind),
    ["planned_stop_start", "planned_stop_end"],
  );
  assert.equal(controls[0].id, controls[1].id);
  assert.equal(
    Date.parse(controls[0].plannedUntil) - Date.parse(controls[0].at),
    30 * 60_000,
  );
});

test("a planned stop can finish while collection is down and retries after the caller exits", async (t) => {
  const root = await fixture(t);
  const path = socketPath(root);
  const client = new URL(
    "../../infra/production/monitor/runtime-log-client.mjs",
    import.meta.url,
  ).href;
  const run = promisify(execFile);
  await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import { beginPlannedRuntimeStop } from ${JSON.stringify(client)};
    beginPlannedRuntimeStop(${JSON.stringify(path)}, "deploy", ["api"])();
  `,
    ],
    { timeout: 4000 },
  );
  const server = listenRuntimeLog(root, path, worlds);
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await once(server, "close");
  });
  const [started, ended] = await plannedRecords(root, 2);
  assert.equal(started.kind, "planned_stop_start");
  assert.equal(ended.kind, "planned_stop_end");
  assert.equal(ended.id, started.id);
});

test("a segment shorter than the published offset is discarded on reopening", async (t) => {
  const root = await fixture(t);
  const stream = `${worlds[0]}/api`;
  const options = { now: () => start };
  openRuntimeLog(root, worlds, options).append(stream, event(start));
  await truncate(file(root, stream, "1.jsonl"), 190);
  openRuntimeLog(root, worlds, options).append(stream, event(start + 1));
  const { index, entries } = await readStream(root, stream);
  assert.deepEqual(
    index.segments.map(({ id }) => id),
    [2],
  );
  assert.deepEqual(
    entries.map((line) => line.entry),
    [event(start + 1)],
  );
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
  const end = beginPlannedRuntimeStop(path, "backup", ["api", "worker"]);
  end();
  const controls = await plannedRecords(root, 2);
  const [planned, ended] = controls.slice(-2);
  assert.equal(planned.kind, "planned_stop_start");
  assert.deepEqual(planned.slots, ["api", "worker"]);
  assert.equal(ended.kind, "planned_stop_end");
  assert.equal(ended.id, planned.id);
});
