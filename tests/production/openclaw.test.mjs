import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import plugin from "../../infra/production/openclaw/index.mjs";
import {
  queueOperations,
  drain,
} from "../../infra/production/monitor/openclaw.mjs";

test("人物の台帳操作は宛先を固定し、同じ直接指示を一つの要求・返送先につなぐ", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-claw-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keys"));
  await writeFile(
    join(dir, "keys", "mcp-access.json"),
    JSON.stringify({ token: "test", exp: Date.now() + 200000 }),
  );
  const tools = new Map(),
    calls = [];
  plugin.register({
    pluginConfig: {
      worldId: "world",
      actors: { first: "actor-1", second: "actor-2" },
      operationsAgent: "main",
      controlDirectory: dir,
      api: "http://test",
    },
    registerTool: (factory, { name }) => tools.set(name, factory),
    registerHttpRoute: () => {},
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    if (r.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (r.method === "initialize")
      return Response.json({ result: { protocolVersion: "2025-11-25" } });
    calls.push(r.params.arguments);
    return Response.json({
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ taskId: r.params.arguments.requestId }),
          },
        ],
      },
    });
  });
  const factory = tools.get("gestaloka_instruction");
  assert.equal(
    factory.create({ agentId: "second", senderIsOwner: false }),
    null,
  );
  const ctx = {
    agentId: "first",
    senderIsOwner: true,
    runId: "run",
    currentMessageId: "message",
    sessionKey: "conversation",
    assertInvocationCurrent() {},
  };
  const args = {
    person: "second",
    purpose: "本を返す",
    completion: "持ち主が受け取る",
  };
  await factory.create(ctx).execute("call", args);
  await factory.create({ ...ctx, runId: "retry" }).execute("call2", args);
  assert.equal(calls[0].actorId, "actor-1");
  assert.equal(calls[0].requestId, calls[1].requestId);
  const db = new DatabaseSync(join(dir, "operations-state.sqlite"));
  try {
    assert.deepEqual(
      db
        .prepare("SELECT session FROM direct")
        .all()
        .map((x) => x.session),
      ["conversation"],
    );
  } finally {
    db.close();
  }
});

test("変化通知は再送をまとめ、受付後の終端結果を確認する", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hookKeyFile = join(dir, "key");
  await writeFile(hookKeyFile, "test");
  const cfg = {
    controlDirectory: dir,
    hookKeyFile,
    hookUrl: "http://test",
    operationsAgent: "main",
  };
  const observed = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    observed.push([init.headers["Idempotency-Key"], JSON.parse(init.body)]);
    return Response.json({
      ok: true,
      runId: "run",
      completion: { status: "ok" },
    });
  });
  assert.equal(await drain(cfg), false);
  const event = {
    kind: "npc-review",
    caseKey: "one",
    details: { question: "支払条件" },
  };
  queueOperations(cfg, event);
  queueOperations(cfg, event);
  assert.equal(await drain(cfg), true);
  assert.equal(await drain(cfg), false);
  assert.equal(observed.length, 1);
  assert.equal(observed[0][0], "one");
  assert.equal(observed[0][1].waitForCompletion, true);
});
