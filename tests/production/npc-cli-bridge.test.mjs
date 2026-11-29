import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { forwardWakes } from "../../infra/production/wake-sender.mjs";
import { npcWakeLease } from "../../infra/production/npc-cli-lease.mjs";
import {
  createNpcBridge,
  createNpcMcpServer,
  listenNpcBridge,
  validateInvocation,
} from "../../infra/production/npc-cli-bridge.mjs";

test(
  "再起動時に発行済みの起床と実行中の応答を保ち、新しい起床を再起動後に届ける",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "npc-restart-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await mkdir(join(dir, "profiles"));
    await mkdir(join(dir, "bridge"));
    await writeFile(join(dir, "bridge", "alpha"), "enabled");
    const directory = pathToFileURL(dir + "/");
    const config = {
      address: "127.0.0.1",
      port: 0,
      roles: { alpha: {} },
      sockets: [join(dir, "profiles", ".npc-cli.sock")],
    };
    const running = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const ttl = 1000;
    const create = () =>
      createNpcBridge({
        roles: config.roles,
        ttl,
        verify: async () => {},
        async run(_role, [command]) {
          if (command === "end-turn") {
            running.resolve();
            await finish.promise;
          }
          return { command };
        },
      });
    const start = async (bridge) => {
      const service = await listenNpcBridge(bridge, config);
      let stopping;
      const stop = () => (stopping ??= service.stop());
      t.after(async () => {
        finish.resolve();
        await stop();
      });
      return { ...service, stop };
    };
    const call = async (service, grant, command) => {
      const response = await fetch(
        `http://127.0.0.1:${service.server.address().port}/mcp`,
        {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "npc_cli",
              arguments: {
                npc: grant.npc,
                lease: grant.lease,
                callId: command,
                args: [command],
              },
            },
          }),
        },
      );
      return JSON.parse((await response.json()).result.content[0].text);
    };
    const original = create();
    const before = await start(original);
    const old = await npcWakeLease(
      directory,
      "alpha",
      true,
      false,
      "a".repeat(64),
    );
    const queued = { state: "turn", actionable: true, wakeKey: "b".repeat(64) };
    const saved = [];
    const delivered = [];
    const sendQueued = () =>
      forwardWakes({
        retrySignal: () => AbortSignal.abort(),
        async listen() {
          return delivered.length ? { state: "inactive" } : queued;
        },
        mint: (wakeKey) =>
          npcWakeLease(directory, "alpha", true, false, wakeKey),
        post: (_state, body) => delivered.push(body),
        save: (kind, key) => saved.push([kind, key]),
      });

    const stopped = before.stop();
    assert.throws(() => original.issue("alpha", true), /NPC_BRIDGE_DRAINING/);
    await assert.rejects(sendQueued(), { code: "ENOENT" });
    assert.deepEqual(delivered, []);
    assert.deepEqual(saved, []);
    assert.deepEqual(await call(before, old, "status"), { command: "status" });
    const endTurn = call(before, old, "end-turn");
    await running.promise;
    await delay(ttl);
    assert.equal(before.server.listening, false);
    assert.equal(
      await Promise.race([stopped.then(() => true), delay(0, false)]),
      false,
    );
    finish.resolve();
    assert.deepEqual(await endTurn, { command: "end-turn" });
    await stopped;

    const after = await start(create());
    await sendQueued();
    assert.deepEqual(saved, [["key", queued.wakeKey]]);
    assert.equal(delivered.length, 1);
    assert.deepEqual(await call(after, delivered[0], "status"), {
      command: "status",
    });
  },
);

test("待機通知と重なって手番の起床を逃しても、現在の手番を再配信して一度だけ進める", async () => {
  const commands = [];
  const bridge = createNpcBridge({
    roles: { alpha: {} },
    verify: async () => {},
    run: async (_role, [command]) => {
      commands.push(command);
      return {};
    },
  });
  const notice = {
    state: "standby",
    noticeKey: "11111111-1111-4111-8111-111111111111",
  };
  const turn = { state: "turn", actionable: true, wakeKey: "b".repeat(64) };
  const retry = new AbortController();
  const frames = [notice, turn, "timeout", turn, turn, { state: "inactive" }];
  const delivered = [];
  const saved = [];
  const call = (grant, command) =>
    bridge.call({ ...grant, callId: command, args: [command] });
  await forwardWakes({
    retrySignal: () => retry.signal,
    async listen(afterWake, afterNotice, signal) {
      const frame = frames.shift();
      if (frame === "timeout") {
        assert.equal(afterWake, turn.wakeKey);
        assert.equal(afterNotice, notice.noticeKey);
        assert.equal(signal, retry.signal);
        // The notice worker still owns the lock. The first turn wake exited.
        await call(delivered[0], "status");
        await assert.rejects(call(delivered[0], "say"), /COMMAND_DENIED/);
        await call(delivered[1], "status");
        retry.abort();
        throw new DOMException("retry", "AbortError");
      }
      if (frame === turn) assert.notEqual(afterWake, turn.wakeKey);
      return frame;
    },
    mint(key, receive) {
      const lease = bridge.issue("alpha", !!key, receive, key);
      return lease === "USED" ? { used: true } : { npc: "alpha", lease };
    },
    async post(_state, body) {
      delivered.push(body);
      if (delivered.length !== 3) return;
      assert.equal(body.wakeKey, turn.wakeKey);
      assert.notEqual(body.lease, delivered[1].lease);
      for (const command of ["status", "say", "end-turn"])
        await call(body, command);
      await assert.rejects(call(delivered[1], "say"), /WAKE_ALREADY_HANDLED/);
    },
    save: (kind, key) => saved.push([kind, key]),
  });
  assert.equal(frames.length, 0);
  assert.equal(delivered.length, 3);
  assert.deepEqual(commands, ["status", "status", "status", "say", "end-turn"]);
  assert.deepEqual(saved, [
    ["notice", notice.noticeKey],
    ["key", turn.wakeKey],
  ]);
});

test("通常手番でも書き込み前の拒否から再配信し、成功後や手番交代後は再配信しない", async () => {
  const key = "a".repeat(64);
  const next = "b".repeat(64);
  const frames = [key, key, key, next, null];
  const delivered = [];
  const saved = [];
  const commands = [];
  const bridge = createNpcBridge({
    roles: { alpha: {} },
    verify: async () => {},
    run: async (_role, [command]) => commands.push(command),
  });
  const call = (body, command) =>
    bridge.call({ ...body, callId: command, args: [command] });
  await forwardWakes({
    retrySignal: () => AbortSignal.abort(),
    async listen(afterWake) {
      const wakeKey = frames.shift();
      if (wakeKey === null) return { state: "inactive" };
      assert.notEqual(afterWake, wakeKey);
      return { state: "turn", actionable: true, wakeKey };
    },
    mint(wakeKey) {
      const lease = bridge.issue("alpha", true, false, wakeKey);
      return lease === "USED" ? { used: true } : { npc: "alpha", lease };
    },
    async post(_state, body) {
      delivered.push(body);
      if (body.wakeKey === next) return;
      if (delivered.length === 1) {
        await call(body, "status");
        await assert.rejects(call(body, "unknown"), /COMMAND_DENIED/);
        return;
      }
      assert.notEqual(body.lease, delivered[0].lease);
      // The original worker resumes just as the retry arrives.
      await call(delivered[0], "say");
      await assert.rejects(call(body, "say"), /WAKE_ALREADY_HANDLED/);
    },
    save: (_kind, wakeKey) => saved.push(wakeKey),
  });
  assert.deepEqual(
    delivered.map((body) => body.wakeKey),
    [key, key, next],
  );
  assert.deepEqual(commands, ["status", "say"]);
  assert.deepEqual(saved, [key, next]);
});

test("起床の権限は別のNPCへ渡らず、期限を過ぎると使えない", async () => {
  let now = 10;
  const bridge = createNpcBridge({
    roles: { alpha: "merchant", beta: "village chief" },
    verify: async () => {},
    run: async (role) => role,
    clock: () => now,
    ttl: 1000,
  });
  const lease = bridge.issue("alpha", false);
  const input = { lease, callId: "1", args: ["status", "--full-ids"] };
  await assert.rejects(bridge.call({ ...input, npc: "beta" }), /WRONG_NPC/);
  assert.equal(await bridge.call({ ...input, npc: "alpha" }), "merchant");
  await assert.rejects(
    bridge.call({ ...input, npc: "alpha", callId: "2", args: ["finish"] }),
    /COMMAND_DENIED/,
  );
  now += 1000;
  await assert.rejects(
    bridge.call({ ...input, npc: "alpha" }),
    /LEASE_INVALID/,
  );
});

test("手番のleaseで交換を申し出られ、通知用のleaseや許可外のplay入力は拒否される", async () => {
  const bridge = createNpcBridge({
    roles: { alpha: {} },
    verify: async () => {},
    run: async (_role, args, input) => ({ args, input }),
  });
  const npc = "alpha";
  const turn = bridge.issue(npc, true, false, "a".repeat(64));
  const notice = bridge.issue(npc, false, true);
  const args = ["play"];
  const call = (lease, command) =>
    bridge.call({ npc, lease, callId: command, args, input: { command } });

  for (const command of ["offer", "offer-exchange"]) {
    assert.deepEqual(await call(turn, command), { args, input: { command } });
    await assert.rejects(call(notice, command), { message: "COMMAND_DENIED" });
  }
  for (const command of ["exchange", "say"])
    await assert.rejects(call(turn, command), { message: "INPUT_DENIED" });
});

test("NPC専用のMCP接続から起床なしで本人のセッションを開始し、交換を申し出られる", async (t) => {
  const tokens = {
    alpha: randomBytes(32).toString("base64url"),
    beta: randomBytes(32).toString("base64url"),
  };
  const roles = Object.fromEntries(
    Object.entries(tokens).map(([name, token]) => [
      name,
      {
        name,
        directTokenSha256: createHash("sha256").update(token).digest("hex"),
      },
    ]),
  );
  let starts = 0;
  const bridge = createNpcBridge({
    roles,
    verify: async (role) => assert.equal(role, roles.alpha),
    async run(role, [command], input) {
      if (command === "start") starts++;
      if (command === "play") return input;
      return { actor: role.name, state: starts ? "active" : "standby" };
    },
  });
  const server = createNpcMcpServer(bridge, roles).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  function request(path, token, method, params) {
    return fetch(origin + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token && { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }
  const path = "/direct/alpha/mcp";
  for (const [url, token] of [
    [path, undefined],
    [path, tokens.beta],
    ["/direct/beta/mcp", tokens.alpha],
  ]) {
    const response = await request(url, token, "tools/list");
    assert.equal(response.status, 401);
  }
  const tools = await request(path, tokens.alpha, "tools/list").then((r) =>
    r.json(),
  );
  assert.deepEqual(
    tools.result.tools.map((tool) => tool.name),
    ["npc_cli_direct"],
  );
  const wake = await request("/mcp", undefined, "tools/list").then((r) =>
    r.json(),
  );
  assert.deepEqual(
    wake.result.tools.map((tool) => tool.name),
    ["npc_cli"],
  );
  async function call(callId, args, input) {
    const r = await request(path, tokens.alpha, "tools/call", {
      name: "npc_cli_direct",
      arguments: { callId, args, input },
    });
    assert.equal(r.status, 200);
    return JSON.parse((await r.json()).result.content[0].text);
  }
  assert.deepEqual(await call("status", ["status"]), {
    actor: "alpha",
    state: "standby",
  });
  const opened = { actor: "alpha", state: "active" };
  assert.deepEqual(
    await Promise.all([call("start", ["start"]), call("start", ["start"])]),
    [opened, opened],
  );
  assert.deepEqual(await call("status-after", ["status"]), opened);
  for (const command of ["offer", "offer-exchange"]) {
    const input = { command };
    assert.deepEqual(await call(command, ["play"], input), input);
  }
  for (const command of ["exchange", "say"])
    assert.deepEqual(await call(command, ["play"], { command }), {
      error: "INPUT_DENIED",
    });
  assert.deepEqual(await call("start", ["finish"]), {
    error: "DUPLICATE_REQUEST_ID",
  });
  assert.deepEqual(await call("profile", ["start", "--profile", "beta.json"]), {
    error: "INVALID_ARGUMENTS",
  });
  assert.equal(starts, 1);
});

test("再送は同じCLI操作を繰り返さず、資格情報やパスを指定できない", async () => {
  let runs = 0;
  const bridge = createNpcBridge({
    roles: { alpha: {} },
    verify: async () => {},
    run: async () => ++runs,
  });
  const input = {
    npc: "alpha",
    lease: bridge.issue("alpha", true),
    callId: "finish",
    args: ["finish"],
  };
  assert.deepEqual(
    await Promise.all([bridge.call(input), bridge.call(input)]),
    [1, 1],
  );
  assert.equal(runs, 1);
  await assert.rejects(
    bridge.call({ ...input, args: ["end-turn"] }),
    /DUPLICATE_REQUEST_ID/,
  );
  for (const args of [
    ["status", "--profile", "another.json"],
    ["status", "--", "dummy"],
    ["say", "--file", "/etc/passwd"],
    ["update"],
    ["connect"],
    ["stories", "post"],
  ])
    assert.throws(() => validateInvocation(args, undefined, true));
  assert.equal(
    validateInvocation(["play", "--quote"], { command: "apply" }, true).command,
    "play",
  );
});

test("通知で起床したNPCは通常の手番がなくても受領を判断できる", async () => {
  const bridge = createNpcBridge({
    roles: { alpha: {} },
    verify: async () => {},
    run: async (_role, args) => args,
  });
  const request = {
    npc: "alpha",
    callId: "receive",
    args: ["receive", "--application", "@12ab34cd", "--accept"],
  };
  await assert.rejects(
    bridge.call({ ...request, lease: bridge.issue("alpha", false) }),
    /COMMAND_DENIED/,
  );
  const lease = bridge.issue("alpha", false, true);
  assert.deepEqual(await bridge.call({ ...request, lease }), request.args);
  const reject = ["receive", "--application", "@12ab34cd", "--reject"];
  assert.deepEqual(
    await bridge.call({ ...request, lease, callId: "reject", args: reject }),
    reject,
  );
  await assert.rejects(
    bridge.call({ ...request, lease, callId: "finish", args: ["finish"] }),
    /COMMAND_DENIED/,
  );
});
