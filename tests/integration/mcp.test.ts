import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { z } from "zod";
import { Operation } from "@gestaloka/contracts";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import {
  ReadSlots,
  readSnapshot,
} from "../../packages/server/dist/runtime/observation.js";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import { RuntimeControl } from "@gestaloka/server";
import { WorldAccess } from "@gestaloka/server/access";
import type { McpPrincipal } from "@gestaloka/server/mcp";
import { fixtureRuntime } from "../support/provider.js";
import { fixtureAuth } from "../support/auth.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { createApp } from "../../apps/api/src/app.js";
let isolated: ReturnType<typeof isolatedDatabases>,
  runtime: Awaited<ReturnType<typeof fixtureRuntime>>["runtime"],
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  access: WorldAccess,
  admin: string,
  scope: string;
let transform:
  ((c: unknown, u: Record<string, unknown>) => unknown) | undefined;
const tokens = new Map<string, Record<string, unknown>>();
async function delegation(
  scopes: string[],
  worldIds: string[] | null = null,
  userId = admin,
  registeredScopes = scopes,
) {
  const clientId = randomUUID();
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.clients.put",
    clientId,
    configuration: {
      name: "試験クライアント",
      enabled: true,
      redirectUris: ["http://127.0.0.1:18981/callback"],
      scopes: registeredScopes,
      worldIds,
    },
    expectedVersion: 0,
    reason: "試験",
  });
  const grantId = randomUUID(),
    token = randomUUID();
  await isolated.databases.postgres.query(
    "INSERT INTO mcp_grant(id,client_id,user_id,scopes,world_ids,consent_hash) VALUES($1,$2,$3,$4,$5,$6)",
    [
      grantId,
      clientId,
      userId,
      ["mcp.connect", ...scopes],
      worldIds,
      randomUUID(),
    ],
  );
  const principal: McpPrincipal = {
    grantId,
    clientId,
    userId,
    scopes: ["mcp.connect", ...scopes],
    worldIds,
    scope: "mcp.connect",
  };
  tokens.set(token, {
    active: true,
    client_id: clientId,
    sub: userId,
    aud: [auth.operations.mcp.resource],
    scope: principal.scopes.join(" "),
    exp: Math.ceil(Date.now() / 1000) + 3600,
    ext: { gestaloka_grant: grantId },
  });
  return { principal, token };
}
beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  scope = `mcp-${randomUUID()}`;
  transform = undefined;
  tokens.clear();
  ({ runtime } = await fixtureRuntime(
    scope,
    (c, u) => transform?.(c, u) ?? c,
    isolated.databases,
  ));
  auth = await fixtureAuth(isolated.databases.postgres, undefined, {
    resource: "http://127.0.0.1:18980/mcp",
    issuer: "http://127.0.0.1:24444",
  });
  admin = (await auth.person()).id;
  access = new WorldAccess(runtime);
  await access.setup();
  vi.spyOn(auth.operations.mcp, "hydra").mockImplementation(
    async (path, _method, body) =>
      path.endsWith("introspect")
        ? (tokens.get((body as URLSearchParams).get("token")!) ?? {
            active: false,
          })
        : {},
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  const db = isolated.databases;
  for (const w of (await db.postgres.query("SELECT world_id FROM world_build"))
    .rows)
    await db.graph.executeQuery(
      "MATCH(n) WHERE n.worldId=$id DETACH DELETE n",
      { id: w.world_id },
    );
  for (const suffix of [
    "",
    "-play",
    "-scenes",
    "-joins",
    "-shared-scenes",
    "-scene-deadlines",
  ])
    await db.queue.deleteQueue(`e2e-${scope}${suffix}`);
  await db.queue.stop();
  await isolated.close();
});
const create = async () => {
  const id = (
    await access.create(admin, {
      requestId: randomUUID(),
      prompt: "MCPの検証",
      budgetUsd: 100,
    })
  ).id;
  await runtime.tick(id);
  return id;
};

test("運営MCPのNPC指示と管理修正は許可された世界で一度だけ確定する", async () => {
  const worldId = await create();
  const otherWorld = await create();
  const actorId = (await runtime.get(worldId)).actor_id!;
  const otherActor = (await runtime.get(otherWorld)).actor_id!;
  await auth.operations.execute(
    admin,
    randomUUID(),
    {
      operation: "npcs.put",
      worldId,
      actorId,
      controller: "server",
      reason: "試験",
    },
    { players: access.players },
  );
  const { token } = await delegation(
    ["npcs.tasks.put", "npcs.tasks.list", "npcs.memory.read", "worlds.edit"],
    [worldId],
  );
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const client = new Client({ name: "npc-operator", version: "1" });
  try {
    await app.listen({ host: "127.0.0.1", port: 18980 });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(auth.operations.mcp.resource), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });
    const unpack = (result: Awaited<ReturnType<typeof call>>) => {
      expect(result.isError).not.toBe(true);
      return JSON.parse(
        result.content.find((part) => part.type === "text")!.text,
      );
    };
    const instance = {
      requestId: randomUUID(),
      worldId,
      actorId,
      reason: "案内の指示",
      command: {
        action: "instruct",
        purpose: "到着した旅人を案内する",
        completion: "道を伝える",
      },
    };
    expect(unpack(await call("npcs_tasks_put", instance))).toMatchObject({
      taskId: instance.requestId,
      version: 1,
    });
    expect(unpack(await call("npcs_tasks_put", instance))).toMatchObject({
      taskId: instance.requestId,
      version: 1,
    });
    expect(
      unpack(
        await call("npcs_tasks_list", {
          requestId: randomUUID(),
          worldId,
          actorId,
        }),
      ).items,
    ).toEqual([expect.objectContaining({ id: instance.requestId })]);
    const denied = await call("npcs_tasks_put", {
      ...instance,
      requestId: randomUUID(),
      worldId: otherWorld,
      actorId: otherActor,
    });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).toContain("MCP_TARGET_DENIED");
    const edit = {
      requestId: randomUUID(),
      worldId,
      at: 0,
      dependencies: [],
      reason: "地下の案内所を設ける",
      changes: {
        nodes: [{ id: randomUUID(), kind: "existence", text: "地下の案内所" }],
        edges: [],
        revisions: [],
        endEdges: [],
      },
    };
    const edited = unpack(await call("worlds_edit", edit));
    expect(edited.commitId).toBe(edit.requestId);
    expect(unpack(await call("worlds_edit", edit))).toEqual(edited);
    expect(
      unpack(
        await call("npcs_memory_read", {
          requestId: randomUUID(),
          worldId,
          actorId,
          query: { referenceId: edit.changes.nodes[0]!.id },
        }),
      ),
    ).toEqual({ items: [], next: null });
  } finally {
    await client.close();
    await app.close();
  }
});

test("MCPの専用ツールが同じ設計図の下書きを再送で再利用し、IDで公開する", async () => {
  const worldId = await create();
  const authorId = (await runtime.get(worldId)).actor_id!;
  const { token } = await delegation(
    ["blueprints.create", "blueprints.publish"],
    [worldId],
  );
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const client = new Client({ name: "blueprint-author", version: "1" });
  try {
    await app.listen({ host: "127.0.0.1", port: 18980 });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(auth.operations.mcp.resource), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    expect((await client.listTools()).tools).toContainEqual(
      expect.objectContaining({ name: "blueprints_create" }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      return JSON.parse(
        result.content.find((part) => part.type === "text")!.text,
      );
    };
    const input = {
      requestId: randomUUID(),
      worldId,
      reason: "試遊用の下書き",
      template: {
        name: "川辺の小屋",
        mode: "build",
        version: 1,
        authorId,
        instructions: "板を持ち寄ると、川辺に保管できる小屋ができる。",
        materials: [{ label: "板", count: 2, usage: "consume" }],
      },
    };
    const draft = await call("blueprints_create", input);
    expect(draft).toMatchObject({
      ...input.template,
      origin: worldId,
      state: "draft",
    });
    expect(await call("blueprints_create", input)).toEqual(draft);
    expect(
      await call("blueprints_create", {
        ...input,
        requestId: randomUUID(),
        template: { ...input.template, name: "丘の小屋" },
      }),
    ).not.toMatchObject({ id: draft.id });
    expect(
      await call("blueprints_publish", {
        requestId: randomUUID(),
        worldId,
        template: { templateId: draft.id },
        reason: "試遊済みの版を公開",
      }),
    ).toMatchObject({ id: draft.id, materials: input.template.materials });
    const definition = JSON.parse(
      await readFile("examples/blueprints/item-handoff-storage.json", "utf8"),
    );
    const crafted = await call("blueprints_create", {
      requestId: randomUUID(),
      worldId,
      reason: "製作テンプレートの試遊",
      template: { ...definition, authorId },
    });
    expect(crafted).toMatchObject({ ...definition, state: "draft" });
    expect(
      await call("blueprints_publish", {
        requestId: randomUUID(),
        worldId,
        reason: "隔離環境で確認",
        template: { templateId: crafted.id },
      }),
    ).toMatchObject({ id: crafted.id, installation: definition.installation });
  } finally {
    await client.close();
    await app.close();
  }
});

test("世界を限定したMCPでNPC昇格を許可し、報告を読み、対象外の世界は拒否する", async () => {
  const world = await create(),
    row = await runtime.get(world),
    actor = row.actor_id!;
  await isolated.databases.postgres.query(
    "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
    [admin, world, actor],
  );
  await access.botCommand(
    admin,
    world,
    { requestId: randomUUID(), command: "start" },
    actor,
  );
  const source = randomUUID();
  vi.spyOn(runtime.agent.model, "decision", "get").mockReturnValue(
    decisionSettings({ LLM_DECISION_MODEL: "fixture/decision" }),
  );
  const decide = vi
    .spyOn(runtime.agent.model, "decide")
    .mockImplementation(async (_id, _role, _state, questions) =>
      questions.darkness ? { darkness: 0 } : { appearanceConflict: 0 },
    );
  vi.spyOn(diceRuntime, "rollDice").mockReturnValue(9);
  await access.botCommand(
    admin,
    world,
    {
      requestId: source,
      command: "say",
      text: "小さな動物が姿を見せる",
      instantNpcs: ["そばに来た小さな動物"],
    },
    actor,
  );
  expect(decide.mock.calls.some((call) => call[3].appearanceConflict)).toBe(
    true,
  );
  const promotion = await access.botCommand(
    admin,
    world,
    {
      requestId: randomUUID(),
      command: "promote-npc",
      sourceRequestId: source,
      npcIndex: 0,
      description: "そばで暮らす小さな動物",
    },
    actor,
  );
  const { token } = await delegation(
    ["npcs.promotions", "npcs.decidePromotion", "reports.list"],
    [world],
  );
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  await app.listen({ host: "127.0.0.1", port: 18980 });
  const client = new Client({ name: "player-tools", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://127.0.0.1:18980/mcp"), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const listed = await client.callTool({
      name: "npcs_promotions",
      arguments: { requestId: randomUUID(), worldId: world },
    });
    expect(listed.isError).not.toBe(true);
    expect(JSON.stringify(listed.content)).toContain("そばに来た小さな動物");
    const decision = await client.callTool({
      name: "npcs_decidePromotion",
      arguments: {
        requestId: randomUUID(),
        worldId: world,
        promotionId: promotion.promotionId,
        approve: true,
        reason: "継続する存在として許可する",
      },
    });
    expect(decision.isError).not.toBe(true);
    expect(JSON.stringify(decision.content)).toContain("approved");
    expect(
      (
        await client.callTool({
          name: "reports_list",
          arguments: { requestId: randomUUID(), worldId: world },
        })
      ).isError,
    ).not.toBe(true);
    const outside = await client.callTool({
      name: "npcs_promotions",
      arguments: { requestId: randomUUID(), worldId: randomUUID() },
    });
    expect(outside.isError).toBe(true);
    expect(JSON.stringify(outside.content)).toContain("MCP_TARGET_DENIED");
  } finally {
    await client.close();
    await app.close();
  }
});

test("STORIESの作品・各話・投稿状況は、閲覧条件とMCPの対象世界をともに満たす世界から読む", async () => {
  const world = await create(),
    neighbor = await create(),
    unjoined = randomUUID(),
    subject = randomUUID(),
    db = isolated.databases.postgres;
  await db.query("INSERT INTO world_subject(id,user_id) VALUES($1,$2)", [
    subject,
    admin,
  ]);
  for (const id of [world, neighbor])
    await db.query(
      "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
      [subject, id, randomUUID()],
    );
  const publish = async (worldId: string, episodes: string[]) => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO player_story(id,world_id,world_title,author_id,author,title) VALUES($1,$2,'村',$3,'船主','航海記')",
      [id, worldId, admin],
    );
    for (const [index, body] of episodes.entries())
      await db.query(
        "INSERT INTO player_story_episode(story_id,number,request_id,body) VALUES($1,$2,$3,$4)",
        [id, index + 1, index ? randomUUID() : id, body],
      );
    return id;
  };
  const story = await publish(world, ["帆を揚げた。", "岸を離れた。"]),
    nearby = await publish(neighbor, ["隣の港に着いた。"]),
    hidden = await publish(unjoined, ["参加していない村の話。"]);
  const scopes = ["stories.list", "stories.read", "stories.stats"];
  const limited = (await delegation(scopes, [world])).principal,
    open = (await delegation(scopes)).principal;
  const run = (
    principal: McpPrincipal,
    input: Extract<
      z.infer<typeof Operation>,
      { operation: `stories.${string}` }
    >,
  ) => auth.operations.execute(admin, randomUUID(), input, { mcp: principal });

  expect(
    await run(limited, { operation: "stories.list", worldId: world }),
  ).toEqual({
    items: [
      expect.objectContaining({
        id: story,
        publishedAt: expect.any(String),
        updatedAt: expect.any(String),
      }),
    ],
    next: null,
  });
  expect(
    await run(limited, {
      operation: "stories.read",
      storyId: story,
      episode: "2",
    }),
  ).toMatchObject({
    episodes: [{ number: 1 }, { number: 2 }],
    episode: { number: 2, body: "岸を離れた。" },
  });
  expect(
    await run(limited, { operation: "stories.stats", worldId: world }),
  ).toMatchObject({
    stories: 1,
    episodes: 2,
    firstEpisodes: 1,
    continuedEpisodes: 1,
    players: 1,
  });
  for (const input of [
    { operation: "stories.list" },
    { operation: "stories.list", worldId: neighbor },
    { operation: "stories.read", storyId: nearby },
    { operation: "stories.stats", worldId: neighbor },
  ] as const)
    await expect(run(limited, input)).rejects.toMatchObject({
      code: "MCP_TARGET_DENIED",
    });

  const listed = await run(open, { operation: "stories.list" });
  expect((listed.items as { id: string }[]).map(({ id }) => id).sort()).toEqual(
    [story, nearby].sort(),
  );
  await expect(
    run(open, { operation: "stories.read", storyId: hidden }),
  ).rejects.toMatchObject({ code: "STORY_NOT_FOUND" });
  expect(
    await run(open, { operation: "stories.stats", worldId: unjoined }),
  ).toMatchObject({ stories: 0, episodes: 0, players: 0 });
});

test("一般利用者、読取専用の許可、取消後の許可では課金設定を変更できない", async () => {
  const run = (user: string, mcp?: McpPrincipal) =>
    auth.operations.execute(
      user,
      randomUUID(),
      {
        operation: "billing.put",
        acceptingPlans: false,
        billedWorldIds: [],
        expectedVersion: 1,
        reason: "権限の確認",
      },
      mcp ? { mcp } : {},
    );
  const read = () =>
    auth.operations.execute(admin, randomUUID(), { operation: "billing.read" });
  const before = await read();
  await expect(run((await auth.person("user")).id)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const reader = await delegation(["billing.read"]);
  await expect(run(admin, reader.principal)).rejects.toMatchObject({
    code: "MCP_SCOPE_DENIED",
  });
  const writer = await delegation(["billing.put"]);
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.grants.revoke",
    grantId: writer.principal.grantId,
    reason: "紛失した端末の許可を取り消す",
  });
  await expect(run(admin, writer.principal)).rejects.toMatchObject({
    code: "MCP_AUTH_REVOKED",
  });
  expect(await read()).toEqual(before);
  await expect(run(admin)).resolves.toMatchObject({ version: 2 });
});
test("要求の受付照会にも元の操作のscopeが必要となる", async () => {
  const id = randomUUID();
  await auth.operations.execute(admin, id, { operation: "settings.read" });
  const limited = await delegation(["requests.read"]);
  await expect(
    auth.operations.execute(
      admin,
      randomUUID(),
      { operation: "requests.read", id },
      { mcp: limited.principal },
    ),
  ).rejects.toMatchObject({ code: "MCP_SCOPE_DENIED" });
  const allowed = await delegation(["requests.read", "settings.read"]);
  expect(
    await auth.operations.execute(
      admin,
      randomUUID(),
      { operation: "requests.read", id },
      { mcp: allowed.principal },
    ),
  ).toMatchObject({ state: "accepted", operation: "settings.read" });
});

test("保存しない照会は応答を残さず、再送のたびに権限を確かめて読み直す", async () => {
  const worldId = await create(),
    otherWorld = await create(),
    db = isolated.databases.postgres,
    query = {
      worldId,
      from: "2026-12-01T00:00:00+09:00",
      to: "2026-12-02T00:00:00+09:00",
    };
  // 既存の操作名を借り、共通の経路だけを確かめる。
  const read = vi.fn(
    async (_input: unknown, source: object): Promise<object> => ({
      ...source,
      context: undefined,
      secret: "対象者の明細",
    }),
  );
  Object.assign(auth.operations.liveReads, { "playUsage.read": read });
  let now = Date.parse("2026-12-26T00:00:00Z");
  auth.operations.clock = () => new Date((now += 1000));
  const { principal } = await delegation(["playUsage.read"], [worldId]);
  const id = randomUUID();
  const run = (requestId = id, target = worldId) =>
    auth.operations.execute(
      admin,
      requestId,
      { operation: "playUsage.read", query: { ...query, worldId: target } },
      { mcp: principal, players: access.players },
    );
  const receipt = (requestId: string) =>
    auth.operations.execute(admin, randomUUID(), {
      operation: "requests.read",
      id: requestId,
    });
  const audits = async (requestId: string) =>
    (
      await db.query(
        "SELECT outcome,details FROM operation_audit WHERE request_id=$1 ORDER BY id",
        [requestId],
      )
    ).rows;
  const by = {
    clientId: principal.clientId,
    grantId: principal.grantId,
  };

  const graph = (await runtime.get(worldId)).world_id;
  expect(await run()).toMatchObject({
    observedAt: "2026-12-26T00:00:01.000Z",
    graph,
    secret: "対象者の明細",
  });
  expect(await run()).toMatchObject({
    observedAt: "2026-12-26T00:00:02.000Z",
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(await receipt(id)).toMatchObject({
    state: "accepted",
    outcome: "accepted",
    result: {},
  });
  await expect(run(id, otherWorld)).rejects.toMatchObject({
    code: "REQUEST_CONFLICT",
  });
  expect(read).toHaveBeenCalledTimes(2);

  const outside = randomUUID();
  await expect(run(outside, otherWorld)).rejects.toMatchObject({
    code: "MCP_TARGET_DENIED",
  });
  const unknown = randomUUID();
  await expect(
    auth.operations.execute(admin, unknown, {
      operation: "playUsage.read",
      query: { ...query, worldId: randomUUID() },
    }),
  ).rejects.toMatchObject({ status: 404, code: "WORLD_NOT_FOUND" });
  expect(read).toHaveBeenCalledTimes(2);

  const failed = randomUUID();
  vi.spyOn(console, "error").mockImplementation(() => {});
  read.mockRejectedValueOnce(new Error("DBの接続先など内部の事情"));
  await expect(run(failed)).rejects.toMatchObject({
    status: 503,
    code: "READ_FAILED",
    message: expect.not.stringContaining("内部の事情"),
  });
  expect(await receipt(failed)).toMatchObject({
    state: "pending",
    outcome: "denied",
    code: "READ_FAILED",
    result: null,
  });
  expect(await run(failed)).toMatchObject({ secret: "対象者の明細" });

  // 読んでいる間に許可が消えたら、読み終えた内容も返さない。
  read.mockImplementationOnce(async () => {
    await db.query("UPDATE mcp_grant SET revoked=true WHERE id=$1", [
      principal.grantId,
    ]);
    return { secret: "対象者の明細" };
  });
  await expect(run()).rejects.toMatchObject({ code: "MCP_AUTH_REVOKED" });
  const calls = read.mock.calls.length;
  await expect(run()).rejects.toMatchObject({ code: "MCP_AUTH_REVOKED" });
  expect(read).toHaveBeenCalledTimes(calls);

  expect(await audits(id)).toEqual([
    { outcome: "accepted", details: by },
    { outcome: "accepted", details: by },
    { outcome: "conflict", details: {} },
    { outcome: "denied", details: { ...by, code: "MCP_AUTH_REVOKED" } },
    { outcome: "denied", details: { ...by, code: "MCP_AUTH_REVOKED" } },
  ]);
  expect(await audits(outside)).toEqual([
    { outcome: "denied", details: { ...by, code: "MCP_TARGET_DENIED" } },
  ]);
  expect(await audits(unknown)).toEqual([
    { outcome: "denied", details: { code: "WORLD_NOT_FOUND" } },
  ]);
  const { rows } = await db.query(
    "SELECT to_jsonb(r)::text AS saved FROM operation_request r UNION ALL SELECT to_jsonb(a)::text FROM operation_audit a",
  );
  expect(rows.filter((row) => row.saved.includes("対象者の明細"))).toEqual([]);
});
test("要求IDの照会は、対象世界の権限を確かめ、別の世界の申請をない申請と区別せず、応答を残さない（#1750）", async () => {
  const worldId = await create(),
    otherWorld = await create(),
    db = isolated.databases.postgres;
  const [own, foreign] = [randomUUID(), randomUUID()];
  for (const [id, world] of [
    [own, worldId],
    [foreign, otherWorld],
  ])
    await db.query(
      "INSERT INTO bot_request(id,actor_id,world_id,hash,command) VALUES($1,$2,$3,'fixture','update')",
      [id, randomUUID(), world],
    );
  // 別の世界に残る、同じ要求IDの提供の記録は使わない。
  await db.query(
    "INSERT INTO reservation_mutation(request,world,reservation,result) VALUES($1,$2,$3,$4)",
    [own, otherWorld, randomUUID(), { requirements: null, paid: "架空" }],
  );
  const { principal } = await delegation(["playRequests.read"], [worldId]);
  const read = (
    id: string,
    target = worldId,
    actor = admin,
    mcp: McpPrincipal | undefined = principal,
    requestId = randomUUID(),
  ) =>
    auth.operations.execute(
      actor,
      requestId,
      { operation: "playRequests.read", worldId: target, id },
      { mcp, players: access.players },
    );
  const requestId = randomUUID();
  expect(await read(own, worldId, admin, principal, requestId)).toMatchObject({
    requestId: own,
    request: { state: "unfinished", world: "absent" },
    payment: { savedRun: "unrecorded", from: null },
    reservations: [],
  });
  // 候補の記録がない申請と、探して0件の申請は、MCPの応答でも説明でも見分けられる。
  const zero = randomUUID();
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,command,result,reservation)
     VALUES($1,$2,$3,'fixture','update','{"state":"accepted"}','{"candidates":[],"end":"no_match"}')`,
    [zero, randomUUID(), worldId],
  );
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  await app.listen({ host: "127.0.0.1", port: 18980 });
  const { token } = await delegation(["playRequests.read"], [worldId]);
  const client = new Client({ name: "試験クライアント", version: "1.0.0" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(auth.operations.mcp.resource), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    const { tools } = await client.listTools();
    expect(
      tools.find(({ name }) => name === "playRequests_read")!.description,
    ).toContain("noneは探して0件、missingはこの判定に使った候補を確認できない");
    for (const [id, trace] of [
      [own, "missing"],
      [zero, "none"],
    ]) {
      const { content } = await client.callTool({
        name: "playRequests_read",
        arguments: { requestId: randomUUID(), worldId, id },
      });
      expect(
        JSON.parse((content as { text: string }[])[0]!.text),
      ).toMatchObject({ request: { trace } });
    }
    // 正常な0 SP・記録不足・該当なし・照会できないを、応答だけで見分けられる（#1775）。
    const [stopped, old] = [randomUUID(), randomUUID()];
    for (const [id, result] of [
      [
        stopped,
        {
          state: "accepted",
          instantNpcs: [],
          spentSp: 0,
          outcome: { success: false, reason: "ITEM_POLICY_REJECTED" },
        },
      ],
      [old, { state: "accepted", instantNpcs: ["架空の旅人"] }],
    ] as const)
      await db.query(
        "INSERT INTO bot_request(id,actor_id,world_id,hash,command,result) VALUES($1,$2,$3,'fixture','say',$4)",
        [id, randomUUID(), worldId, result],
      );
    const call = async (id: string) => {
      const { content, isError } = await client.callTool({
        name: "playRequests_read",
        arguments: { requestId: randomUUID(), worldId, id, appearance: true },
      });
      const body = JSON.parse((content as { text: string }[])[0]!.text);
      return isError ? body.code : body.appearance;
    };
    expect(await call(stopped)).toMatchObject({
      draw: "stopped",
      stop: "ITEM_POLICY_REJECTED",
      speech: "absent",
      sp: { reported: 0, charged: 0 },
    });
    expect(await call(old)).toMatchObject({
      draw: "unknown",
      sp: { reported: null, charged: 0 },
    });
    expect(await call(randomUUID())).toBe("PLAY_REQUEST_NOT_FOUND");
    // 指定しない照会は、発言の申請でも登場の項目を足さない。
    const { content: usual } = await client.callTool({
      name: "playRequests_read",
      arguments: { requestId: randomUUID(), worldId, id: old },
    });
    expect((usual as { text: string }[])[0]!.text).not.toMatch(
      /appearance|consumption/,
    );
    const { content: used } = await client.callTool({
      name: "playRequests_read",
      arguments: {
        requestId: randomUUID(),
        worldId,
        id: old,
        consumption: true,
      },
    });
    expect(
      JSON.parse((used as { text: string }[])[0]!.text).consumption,
    ).toEqual({ consumed: null, items: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const graph = vi
      .spyOn(access.botPlay.store, "receipts")
      .mockRejectedValue(new Error("ServiceUnavailable"));
    expect(await call(stopped)).toMatchObject({
      draw: "stopped",
      speech: "unavailable",
      entry: "unavailable",
      sp: { reported: 0, charged: 0 },
    });
    graph.mockRestore();
    await db.query("ALTER TABLE bot_reservation RENAME TO unreadable");
    expect(await call(stopped)).toBe("READ_FAILED");
    await db.query("ALTER TABLE unreadable RENAME TO bot_reservation");
  } finally {
    await client.close();
    await app.close();
  }
  const refused = (work: Promise<unknown>) =>
    work.then(
      () => undefined,
      ({ status, code, message }) => ({ status, code, message }),
    );
  const absent = await refused(read(randomUUID()));
  expect(absent).toMatchObject({ status: 404, code: "PLAY_REQUEST_NOT_FOUND" });
  expect(await refused(read(foreign))).toEqual(absent);
  // 対象外の世界は、申請の有無によらず同じ拒否にする。
  const outside = await refused(read(foreign, otherWorld));
  expect(outside).toMatchObject({ code: "MCP_TARGET_DENIED" });
  expect(await refused(read(randomUUID(), otherWorld))).toEqual(outside);
  const user = (await auth.person("user")).id;
  expect(await refused(read(own, worldId, user, undefined))).toMatchObject({
    status: 403,
  });
  const { principal: unscoped } = await delegation(
    ["playUsage.read"],
    [worldId],
  );
  expect(await refused(read(own, worldId, admin, unscoped))).toMatchObject({
    code: "MCP_SCOPE_DENIED",
  });
  expect(
    (
      await db.query(
        "SELECT r.result,r.error,a.outcome,a.details FROM operation_request r JOIN operation_audit a ON a.request_id=r.id WHERE r.id=$1",
        [requestId],
      )
    ).rows,
  ).toEqual([
    {
      result: {},
      error: null,
      outcome: "accepted",
      details: { clientId: principal.clientId, grantId: principal.grantId },
    },
  ]);
});
test("照会用の読み取りは書き込みを拒み、長い集計と応答のないグラフを打ち切る", async () => {
  const pool = isolated.databases.postgres;
  const pid = async (db: { query: typeof pool.query }) =>
    (
      await db.query(
        "SELECT pg_backend_pid() AS pid,current_setting('statement_timeout') AS timeout",
      )
    ).rows[0];
  expect(await readSnapshot(pool, pid, 50)).toMatchObject({ timeout: "50ms" });
  await expect(
    readSnapshot(pool, (db) => db.query("SELECT pg_sleep(5)"), 50),
  ).rejects.toMatchObject({ code: "57014" });
  await expect(
    readSnapshot(pool, (db) => db.query("DELETE FROM world_build")),
  ).rejects.toMatchObject({ code: "25006" });
  // 接続を返した後に、時間制限と読み取り専用を残さない。
  for (let i = 0; i < 3; i++)
    expect(await pid(pool)).toMatchObject({ timeout: "0" });
  vi.spyOn(console, "error").mockImplementation(() => {});
  // 1文ずつは短くても、取引全体で打ち切る。
  await expect(
    readSnapshot(
      pool,
      async (db) => {
        for (let i = 0; i < 10; i++) await db.query("SELECT pg_sleep(0.1)");
      },
      200,
    ),
  ).rejects.toThrow();
  expect(await pid(pool)).toMatchObject({ timeout: "0" });

  const slots = new ReadSlots(1);
  const failed = () =>
    slots.run((within) => within(() => Promise.reject(new Error("切断"))));
  expect(await failed()).toBeUndefined();
  // 終わった読み取りの枠は、すぐに空く。
  await new Promise(setImmediate);
  expect(
    await slots.run((within) => within(() => Promise.resolve([]))),
  ).toEqual([]);
  await new Promise(setImmediate);
  // 待つのをやめても、裏の読み取りが終わるまで次の照会を始めない。
  let finish = () => {};
  const hung = new Promise<void>((resolve) => (finish = resolve));
  const later = vi.fn(async () => []);
  expect(
    await slots.run(async (within) => [
      await within(() => hung, 10),
      await within(later),
    ]),
  ).toEqual([undefined, undefined]);
  expect(later).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++)
    await expect(failed()).rejects.toMatchObject({
      status: 503,
      code: "READ_BUSY",
    });
  finish();
  await vi.waitFor(async () => expect(await failed()).toBeUndefined());
  await new Promise(setImmediate);
  // 裏に残る問い合わせはグラフ側でも打ち切られ、枠が空く。
  const settled = vi.fn();
  expect(
    await slots.run((within) =>
      within((config) => {
        const read = isolated.databases.graph.executeQuery(
          "UNWIND range(1,1000000) AS a UNWIND range(1,1000000) AS b RETURN count(*)",
          {},
          config,
        );
        read.catch((error) => settled(error.code));
        return read;
      }, 200),
    ),
  ).toBeUndefined();
  await vi.waitFor(
    () =>
      expect(settled).toHaveBeenCalledWith(
        expect.stringContaining("TransactionTimedOut"),
      ),
    { timeout: 5000 },
  );
  expect(await failed()).toBeUndefined();
});

test("外部MCPクライアントが世界を構築・完了・読取・編集し、同じ確定と費用を再利用する", async () => {
  const { token } = await delegation([
    "worlds.create",
    "worlds.command",
    "worlds.read",
    "worlds.graph",
    "worlds.edit",
    "requests.read",
    "costs.read",
    "activity.read",
    "jobs.list",
  ]);
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  await app.listen({ host: "127.0.0.1", port: 18980 });
  const client = new Client({ name: "world-operator", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://127.0.0.1:18980/mcp"), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({
        name,
        arguments: { requestId: randomUUID(), ...args },
      });
      expect(result.isError).not.toBe(true);
      const text = result.content.find((v) => v.type === "text")?.text;
      if (typeof text !== "string") throw new Error("MCPの応答がありません");
      return JSON.parse(text) as Record<string, unknown>;
    };
    const created = await call("worlds_create", {
        prompt: "外部MCPから作る世界",
        budgetUsd: 10,
        reason: "一貫検証",
      }),
      worldId = String(created.id);
    await runtime.tick(worldId);
    expect(await call("worlds_read", { worldId })).toMatchObject({
      world: { id: worldId, state: "ready" },
    });
    expect(
      await call("worlds_command", {
        worldId,
        command: { command: "finish" },
        reason: "構築完了",
      }),
    ).toMatchObject({ state: "finished" });
    const graph = await call("worlds_graph", {
        worldId,
        query: { kind: "nodes" },
      }),
      nodeId = randomUUID(),
      requestId = randomUUID();
    const input = {
      requestId,
      worldId,
      at: 0,
      dependencies: graph.dependencies,
      changes: {
        nodes: [
          { id: nodeId, kind: "existence", text: "外部LLMが設定した目印" },
        ],
        edges: [],
        revisions: [],
        endEdges: [],
      },
      reason: "管理者による明示的な世界修正",
    };
    const db = isolated.databases.postgres;
    const count = async () =>
      (await db.query("SELECT count(*)::int AS n FROM llm_call")).rows[0].n;
    const calls = await count(),
      first = await call("worlds_edit", input);
    expect(first.commitId).toBe(requestId);
    expect(await call("worlds_edit", input)).toEqual(first);
    expect(await count()).toBe(calls);
    expect(await call("requests_read", { id: requestId })).toMatchObject({
      state: "accepted",
      operation: "worlds.edit",
      result: { commitId: requestId },
    });
    expect(
      JSON.stringify(
        await call("worlds_graph", {
          worldId,
          query: { kind: "node", id: nodeId },
        }),
      ),
    ).toContain("外部LLMが設定した目印");
    const receipts = await isolated.databases.graph.executeQuery(
      "MATCH(r:WorldReceipt {commitId:$id}) RETURN r",
      { id: requestId },
    );
    expect(receipts.records).toHaveLength(1);
    expect(
      await call("costs_read", {
        query: {
          from: new Date(Date.now() - 86400000).toISOString(),
          to: new Date(Date.now() + 86400000).toISOString(),
          worldId,
          view: "summary",
        },
      }),
    ).toMatchObject({ basis: "calculated", totals: { calls } });
    expect(
      await call("costs_read", {
        query: {
          from: "2025-04-01T00:00:00+09:00",
          to: "2025-05-01T00:00:00+09:00",
          worldId,
          view: "economics",
          assumptions: {
            yenPerUsd: 150,
            monthlyPriceYen: 600,
            paidShare: 0.2,
            feeRate: 0.043,
            openaiCreditUsd: 200,
            lunaReplacementRatio: 0.505,
          },
        },
      }),
    ).toMatchObject({
      economics: {
        accounts: 0,
        activeDays: 0,
        atScale: { breakEvenShare: null },
      },
    });
    expect(await call("jobs_list", { query: { worldId } })).toMatchObject({
      items: [{ id: worldId, state: "finished" }],
    });
  } finally {
    await client.close();
    await app.close();
  }
});
test("外部SDKのMCP接続で全共通操作を列挙し、認証・scope・再送・監査を適用する", async () => {
  const readScopes = [
      "activity.read",
      "playUsage.read",
      "stories.list",
      "stories.read",
      "stories.stats",
    ],
    granted = ["users.list", "users.role"],
    { token, principal } = await delegation(granted, null, admin, [
      ...granted,
      ...readScopes,
      "jobs.list",
    ]),
    user = (await auth.person("user")).id;
  const db = isolated.databases.postgres;
  await db.query("ALTER TABLE mcp_client DROP COLUMN advertised_read_scopes");
  await RuntimeControl.setup(db);
  const stored = (await auth.operations.mcp.clients(db)).items[0];
  expect(stored.advertisedReadScopes).toEqual(readScopes);
  const update = {
    operation: "mcp.clients.put" as const,
    clientId: principal.clientId,
    configuration: stored.configuration,
    expectedVersion: stored.version,
    reason: "通知する読み取り権限の変更",
  };
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  await app.listen({ host: "127.0.0.1", port: 18980 });
  const client = new Client({ name: "external-test", version: "1" });
  try {
    const unauth = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: { host: "127.0.0.1:18980" },
      payload: { jsonrpc: "2.0", id: 1, method: "ping" },
    });
    expect(unauth.statusCode).toBe(401);
    expect(unauth.headers["www-authenticate"]).toContain(
      "oauth-protected-resource/mcp",
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://127.0.0.1:18980/mcp"), {
        requestInit: {
          headers: { authorization: `Bearer ${token}` },
        },
      }),
    );
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual(
      Operation.options
        .map((s) => s.shape.operation.value.replaceAll(".", "_"))
        .sort(),
    );
    const tagged = tools.tools.filter((t) => t._meta?.securitySchemes);
    expect(tagged.map((t) => t.name).sort()).toEqual(
      readScopes.map((scope) => scope.replaceAll(".", "_")).sort(),
    );
    for (const tool of tagged)
      expect(tool._meta?.securitySchemes).toEqual([
        {
          type: "oauth2",
          scopes: ["mcp.connect", tool.name.replaceAll("_", ".")],
        },
      ]);
    for (const scope of ["users.role", "costs.read"])
      await expect(
        auth.operations.execute(admin, randomUUID(), {
          ...update,
          advertisedReadScopes: [scope],
        }),
      ).rejects.toMatchObject({ code: "MCP_ADVERTISED_SCOPE_DENIED" });
    const nextScopes = [...readScopes, "jobs.list"];
    await auth.operations.execute(admin, randomUUID(), {
      ...update,
      advertisedReadScopes: nextScopes,
    });
    await auth.operations.execute(admin, randomUUID(), {
      ...update,
      expectedVersion: update.expectedVersion + 1,
    });
    expect(
      (await auth.operations.mcp.clients(db)).items[0].advertisedReadScopes,
    ).toEqual(nextScopes);
    expect(
      (await client.listTools()).tools.find((t) => t.name === "jobs_list")
        ?._meta?.securitySchemes,
    ).toEqual([{ type: "oauth2", scopes: ["mcp.connect", "jobs.list"] }]);
    await expect(
      client.callTool({
        name: "stories_stats",
        arguments: { requestId: randomUUID(), worldId: randomUUID() },
      }),
    ).rejects.toThrow("stories.stats");
    await auth.operations.execute(admin, randomUUID(), {
      ...update,
      expectedVersion: update.expectedVersion + 2,
      advertisedReadScopes: [],
    });
    await RuntimeControl.setup(db);
    expect(
      (await client.listTools()).tools.some((t) => t._meta?.securitySchemes),
    ).toBe(false);
    const id = randomUUID(),
      args = {
        requestId: id,
        userId: user,
        role: "admin",
        reason: "追加管理者の任命",
      };
    const first = await client.callTool({
      name: "users_role",
      arguments: args,
    });
    expect(first.isError).not.toBe(true);
    await client.callTool({ name: "users_role", arguments: args });
    expect((await auth.operations.state(user)).member?.role).toBe("admin");
    const audit = (
      await isolated.databases.postgres.query(
        "SELECT outcome,details FROM operation_audit WHERE request_id=$1 ORDER BY id",
        [id],
      )
    ).rows;
    expect(audit.map((r) => r.outcome)).toEqual(["accepted", "replayed"]);
    expect(audit[0].details.clientId).toBe(principal.clientId);
    const third = (await auth.person("user")).id,
      additional = await delegation(["users.role"], null, user),
      appointed = new Client({ name: "additional-admin", version: "1" });
    try {
      await appointed.connect(
        new StreamableHTTPClientTransport(
          new URL("http://127.0.0.1:18980/mcp"),
          {
            requestInit: {
              headers: { authorization: `Bearer ${additional.token}` },
            },
          },
        ),
      );
      const result = await appointed.callTool({
        name: "users_role",
        arguments: {
          requestId: randomUUID(),
          userId: third,
          role: "admin",
          reason: "追加管理者から任命",
        },
      });
      expect(result.isError).not.toBe(true);
      expect((await auth.operations.state(third)).member?.role).toBe("admin");
    } finally {
      await appointed.close();
    }
    const banId = randomUUID(),
      ban = { requestId: banId, userId: user, banned: true, reason: "scope外" };
    await expect(
      client.callTool({
        name: "users_ban",
        arguments: ban,
      }),
    ).rejects.toThrow("users.ban");
    const renewed = await delegation(["users.ban"]),
      second = new Client({ name: "renewed-test", version: "1" });
    try {
      await second.connect(
        new StreamableHTTPClientTransport(
          new URL("http://127.0.0.1:18980/mcp"),
          {
            requestInit: {
              headers: { authorization: `Bearer ${renewed.token}` },
            },
          },
        ),
      );
      expect(
        (await second.listTools()).tools.some((t) => t._meta?.securitySchemes),
      ).toBe(false);
      const afterConsent = await second.callTool({
        name: "users_ban",
        arguments: ban,
      });
      expect(afterConsent.isError).not.toBe(true);
      expect((await auth.operations.state(user)).member?.banned).toBe(true);
      const attempts = (
        await isolated.databases.postgres.query(
          "SELECT outcome FROM operation_audit WHERE request_id=$1 ORDER BY id",
          [banId],
        )
      ).rows;
      expect(attempts.map((r) => r.outcome)).toEqual(["denied", "accepted"]);
    } finally {
      await second.close();
    }
    await auth.operations.execute(admin, randomUUID(), {
      operation: "mcp.grants.revoke",
      grantId: principal.grantId,
      reason: "接続後に失効",
    });
    await expect(
      client.callTool({
        name: "users_list",
        arguments: { requestId: randomUUID() },
      }),
    ).rejects.toThrow();
  } finally {
    await client.close();
    await app.close();
  }
});
test("限定対象・scopeの縮小・一般ユーザー・別audienceを共通の認可で拒否する", async () => {
  const world = await create(),
    other = await create(),
    { principal, token } = await delegation(
      [
        "worlds.list",
        "worlds.read",
        "costs.read",
        "worlds.disableActorRespawn",
      ],
      [world],
    );
  const invoke = (command: Parameters<typeof auth.operations.execute>[2]) =>
    auth.operations.execute(admin, randomUUID(), command, {
      players: access.players,
      mcp: principal,
    });
  expect((await invoke({ operation: "worlds.list" })).items).toEqual([
    { id: world },
  ]);
  await invoke({ operation: "worlds.read", worldId: world });
  await expect(
    invoke({ operation: "worlds.read", worldId: other }),
  ).rejects.toMatchObject({ code: "MCP_TARGET_DENIED" });
  await expect(
    invoke({
      operation: "worlds.disableActorRespawn",
      worldId: other,
      actorId: randomUUID(),
      reason: "対象外の世界では変更できないことを確かめる",
    }),
  ).rejects.toMatchObject({ code: "MCP_TARGET_DENIED" });
  const q = {
    from: "2020-01-01T00:00:00Z",
    to: "2099-01-01T00:00:00Z",
    view: "summary" as const,
    interval: "day" as const,
  };
  await expect(
    invoke({ operation: "costs.read", query: q }),
  ).rejects.toMatchObject({ code: "MCP_TARGET_DENIED" });
  await invoke({ operation: "costs.read", query: { ...q, worldId: world } });
  await expect(
    invoke({
      operation: "costs.read",
      query: {
        ...q,
        worldId: world,
        from: "2025-04-01T00:00:00+09:00",
        to: "2025-05-01T00:00:00+09:00",
        view: "economics",
        assumptions: {
          yenPerUsd: 150,
          monthlyPriceYen: 600,
          paidShare: 0.2,
          feeRate: 0.043,
          openaiCreditUsd: 200,
          lunaReplacementRatio: 0.505,
        },
      },
    }),
  ).rejects.toMatchObject({ code: "MCP_SCOPE_DENIED" });
  const client = (
    await auth.operations.mcp.clients(isolated.databases.postgres)
  ).items.find((c) => c.id === principal.clientId)!;
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.clients.put",
    clientId: principal.clientId,
    configuration: { ...client.configuration, scopes: ["worlds.list"] },
    expectedVersion: 1,
    reason: "scopeを縮小",
  });
  await expect(
    invoke({ operation: "worlds.read", worldId: world }),
  ).rejects.toMatchObject({ code: "MCP_SCOPE_DENIED" });
  tokens.get(token)!.aud = ["https://another.invalid/mcp"];
  await expect(
    auth.operations.mcp.verify(`Bearer ${token}`),
  ).rejects.toMatchObject({ code: "MCP_TOKEN_INVALID" });
  tokens.get(token)!.aud = [auth.operations.mcp.resource];
  tokens.get(token)!.exp = 0;
  await expect(
    auth.operations.mcp.verify(`Bearer ${token}`),
  ).rejects.toMatchObject({ code: "MCP_TOKEN_INVALID" });
  tokens.get(token)!.exp = Math.ceil(Date.now() / 1000) + 3600;
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.clients.put",
    clientId: principal.clientId,
    configuration: {
      ...client.configuration,
      scopes: ["worlds.list"],
      enabled: false,
    },
    expectedVersion: 2,
    reason: "クライアントの利用を終了",
  });
  await expect(
    auth.operations.mcp.verify(`Bearer ${token}`),
  ).rejects.toMatchObject({ code: "MCP_AUTH_REVOKED" });
  const user = (await auth.person("user")).id,
    ordinary = await delegation(["users.role"], null, user);
  await expect(
    auth.operations.mcp.verify(`Bearer ${ordinary.token}`),
  ).rejects.toMatchObject({ code: "MCP_AUTH_REVOKED" });
});
test("管理修正で依存版・履歴・構造と原子的確定を守り、通信断後の再送でも重ねない", async () => {
  const world = await create(),
    row = await runtime.get(world),
    nodeId = row.actor_id!,
    { principal } = await delegation(["worlds.graph", "worlds.edit"], [world]);
  const invoke = (
    id: string,
    command: Parameters<typeof auth.operations.execute>[2],
  ) =>
    auth.operations.execute(admin, id, command, {
      players: access.players,
      mcp: principal,
    });
  const read = await invoke(randomUUID(), {
    operation: "worlds.graph",
    worldId: world,
    query: { kind: "node", id: nodeId },
  });
  const id = randomUUID(),
    changes = {
      nodes: [],
      edges: [],
      endEdges: [],
      revisions: [
        {
          ...(read.node as { id: string; kind: "existence"; text: string }),
          text: "改訂後の呼称",
        },
      ],
    };
  const command = {
    operation: "worlds.edit" as const,
    worldId: world,
    at: 1000,
    dependencies: read.dependencies as { key: string; version: number }[],
    changes,
    reason: "管理者による呼称の改訂",
  };
  const result = await invoke(id, command);
  expect(result.management).toMatchObject({
    editorId: admin,
    reason: command.reason,
  });
  expect(await invoke(id, command)).toEqual(result);
  const editedAudit = (
    await isolated.databases.postgres.query(
      "SELECT details FROM operation_audit WHERE request_id=$1 ORDER BY id LIMIT 1",
      [id],
    )
  ).rows[0].details;
  expect(editedAudit).toMatchObject({
    commitId: id,
    clientId: principal.clientId,
    management: { editorId: admin, reason: command.reason },
    changes: { revisions: changes.revisions },
  });
  expect(
    await runtime.agent.store
      .context(row.world_id!)
      .history(nodeId, "see", "out", 3000),
  ).toHaveLength(1);
  expect(
    await runtime.agent.store
      .context(row.world_id!)
      .history(nodeId, "interpret", "out", 3000),
  ).toHaveLength(0);
  // The graph commit is durable even when the application transaction rolls back.
  const interrupted = randomUUID(),
    before = await invoke(randomUUID(), {
      operation: "worlds.graph",
      worldId: world,
      query: { kind: "node", id: nodeId },
    });
  const write = {
    ...command,
    dependencies: before.dependencies as { key: string; version: number }[],
    at: 2000,
    changes: {
      ...changes,
      revisions: [
        { id: nodeId, kind: "existence" as const, text: "保存された改訂" },
      ],
    },
  };
  const commit = vi.spyOn(runtime.agent.store, "commit"),
    original = runtime.agent.store.commit.bind(runtime.agent.store);
  commit.mockImplementationOnce(async (...args) => {
    await original(...args);
    throw new TypeError("simulated disconnect");
  });
  await expect(invoke(interrupted, write)).rejects.toThrow("disconnect");
  commit.mockRestore();
  await expect(
    invoke(interrupted, {
      ...write,
      dependencies: [
        ...write.dependencies,
        { key: `node:${randomUUID()}`, version: 0 },
      ],
    }),
  ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
  const recovered = await invoke(interrupted, write);
  expect(recovered.commitId).toBe(interrupted);
  const prior = await invoke(randomUUID(), {
    operation: "worlds.graph",
    worldId: world,
    query: { kind: "node", id: nodeId, at: 0 },
  });
  expect(prior.node).toEqual(read.node);
  await expect(
    invoke(randomUUID(), { ...command, at: 3000 }),
  ).rejects.toMatchObject({ code: "WORLD_CHANGED" });
  const invalid = {
    ...command,
    at: 3000,
    dependencies: [],
    changes: {
      nodes: [
        { id: randomUUID(), kind: "script" as const, text: "成立しない差分" },
      ],
      revisions: [],
      endEdges: [],
      edges: [
        {
          id: randomUUID(),
          kind: "has" as const,
          source: randomUUID(),
          target: nodeId,
          period: { from: 3000 },
        },
      ],
    },
  };
  await expect(invoke(randomUUID(), invalid)).rejects.toMatchObject({
    code: "WORLD_EDIT_REJECTED",
  });
  const receipts = await invoke(randomUUID(), {
    operation: "worlds.graph",
    worldId: world,
    query: { kind: "receipts" },
  });
  expect(
    (receipts.items as { commitId: string }[]).filter(
      (r) => r.commitId === interrupted,
    ),
  ).toHaveLength(1);
  const graph = (
    await isolated.databases.graph.executeQuery(
      "MATCH(n:WorldNode {worldId:$id}) RETURN count(n) AS n",
      { id: row.world_id },
    )
  ).records[0]!.get("n").toNumber();
  expect(graph).toBe(3);
});
test("実行中の応答を保存し、MCP認可の失効後は次の推論と確定を止め、新しい認可で再開する", async () => {
  const first = await delegation(["worlds.create"]);
  let entered!: () => void, release!: () => void;
  const arrived = new Promise<void>((r) => {
      entered = r;
    }),
    waiting = new Promise<void>((r) => {
      release = r;
    });
  transform = async (content, user) => {
    if (user.initialPrompt) {
      entered();
      await waiting;
    }
    return content;
  };
  const created = await auth.operations.execute(
    admin,
    randomUUID(),
    {
      operation: "worlds.create",
      prompt: "実行中の失効",
      budgetUsd: 100,
      reason: "試験",
    },
    { players: access.players, mcp: first.principal },
  );
  const id = String(created.id),
    execution = runtime.tick(id).then(
      () => null,
      (error) => error,
    );
  await arrived;
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.grants.revoke",
    grantId: first.principal.grantId,
    reason: "応答待ちの間に失効",
  });
  release();
  expect(await execution).toMatchObject({ code: "MCP_AUTH_REVOKED" });
  expect((await runtime.get(id)).state).toBe("paused");
  expect((await runtime.agent.model.ledger.summary()).calls).toBe(1);
  const next = await delegation(["jobs.resume"]);
  await auth.operations.execute(
    admin,
    randomUUID(),
    {
      operation: "jobs.resume",
      kind: "construction",
      id,
      reason: "新しい認可で保存状態から再開",
    },
    { players: access.players, mcp: next.principal },
  );
  transform = undefined;
  await runtime.tick(id);
  expect((await runtime.get(id)).state).toBe("ready");
  expect((await runtime.agent.model.ledger.summary()).calls).toBe(2);
});
test("グラフ全体と各関係の履歴はページで辿り、依存版と全記録を保持する", async () => {
  const world = await create(),
    row = await runtime.get(world),
    actor = row.actor_id!,
    { principal } = await delegation(["worlds.graph", "worlds.edit"], [world]);
  const invoke = (command: Parameters<typeof auth.operations.execute>[2]) =>
    auth.operations.execute(admin, randomUUID(), command, {
      players: access.players,
      mcp: principal,
    });
  const nodes = Array.from({ length: 75 }, (_, i) => ({
      id: randomUUID(),
      kind: "script" as const,
      text: `自由記述の性質 ${i}`,
    })),
    edges = nodes.map((n) => ({
      id: randomUUID(),
      kind: "has" as const,
      source: actor,
      target: n.id,
      period: { from: 0 },
    }));
  await invoke({
    operation: "worlds.edit",
    worldId: world,
    at: 0,
    dependencies: [],
    changes: { nodes, edges, revisions: [], endEdges: [] },
    reason: "ページ取得の確認",
  });
  let cursor: string | undefined,
    all: string[] = [];
  do {
    const page = await invoke({
      operation: "worlds.graph",
      worldId: world,
      query: {
        kind: "relations",
        id: actor,
        relation: "has",
        direction: "out",
        at: 0,
        ...(cursor ? { after: cursor } : {}),
      },
    });
    expect((page.items as unknown[]).length).toBeLessThanOrEqual(50);
    expect(page.dependencies).toEqual([
      expect.objectContaining({ key: `relations:${actor}:has:out` }),
    ]);
    all.push(...(page.items as { id: string }[]).map((e) => e.id));
    cursor = (page.next as string | null) ?? undefined;
  } while (cursor);
  expect(all.sort()).toEqual(edges.map((e) => e.id).sort());
  let historyCursor: { from: number; id: string } | undefined;
  all = [];
  do {
    const page = await invoke({
      operation: "worlds.graph",
      worldId: world,
      query: {
        kind: "history",
        id: actor,
        relation: "has",
        direction: "out",
        through: 0,
        from: 0,
        ...(historyCursor ? { after: historyCursor } : {}),
      },
    });
    all.push(...(page.items as { id: string }[]).map((e) => e.id));
    historyCursor = page.next as typeof historyCursor;
  } while (historyCursor);
  expect(all.sort()).toEqual(edges.map((e) => e.id).sort());
  cursor = undefined;
  all = [];
  do {
    const page = await invoke({
      operation: "worlds.graph",
      worldId: world,
      query: { kind: "nodes", ...(cursor ? { after: cursor } : {}) },
    });
    all.push(...(page.items as { id: string }[]).map((n) => n.id));
    cursor = (page.next as string | null) ?? undefined;
  } while (cursor);
  expect(new Set(all).size).toBe(78);
});

// 出現設定の照会（#1836）。場所・設定・個体は、どれも架空の例で作る。
async function spawnWorld() {
  const world = await create(),
    row = await runtime.get(world),
    graph = row.world_id!,
    actor = row.actor_id!,
    store = runtime.agent.store,
    at = Number(row.at);
  const nodes: unknown[] = [],
    edges: unknown[] = [];
  const existence = (text: string) => {
    const id = randomUUID();
    nodes.push({ id, kind: "existence", text });
    return id;
  };
  const script = (text: string) => {
    const id = randomUUID();
    nodes.push({ id, kind: "script", text });
    return id;
  };
  const link = (
    source: string,
    target: string,
    text?: string,
    role: "about" | "content" = "about",
  ) => {
    const id = randomUUID();
    edges.push({
      id,
      kind: "status",
      role,
      source,
      target,
      ...(text ? { text } : {}),
      period: { from: at },
    });
    return id;
  };
  const rule = (
    species: string,
    description: string,
    text: string,
    links: [target: string, text: string][] = [],
  ) => {
    const id = randomUUID();
    nodes.push({
      id,
      kind: "script",
      text,
      spawn: {
        kind: "instant-npc",
        species,
        description,
        probability: 0.5,
        minCount: 1,
        maxCount: 3,
      },
    });
    link(actor, id, undefined, "content");
    for (const [target, label] of links) link(id, target, label);
    return id;
  };
  const commit = async (
    endEdges: string[] = [],
    newFixedPlaces: string[] = [],
  ) => {
    const commitId = randomUUID();
    await store.commit(
      await store.claim(graph, commitId),
      store.context(graph),
      {
        commitId,
        at: endEdges.length ? at + 1 : at,
        changes: {
          nodes: nodes.splice(0),
          edges: edges.splice(0),
          revisions: [],
          endEdges,
        },
        newFixedPlaces,
      },
    );
  };
  return {
    world,
    graph,
    actor,
    nodes,
    edges,
    at,
    existence,
    script,
    link,
    rule,
    commit,
  };
}
type SpawnQuery = { name?: string; place?: string };
const spawnReader =
  (world: string, mcp?: McpPrincipal) =>
  async (spawn?: SpawnQuery, after?: string) =>
    (await auth.operations.execute(
      admin,
      randomUUID(),
      {
        operation: "worlds.graph",
        worldId: world,
        query: {
          kind: "nodes",
          ...(spawn ? { spawn } : {}),
          ...(after ? { after } : {}),
        },
      },
      { players: access.players, ...(mcp ? { mcp } : {}) },
    )) as {
      items: { id: string; spawn?: { species: string } }[];
      dependencies: { key: string; version: number }[];
      next: string | null;
    };

test("出現設定を名称と直接の配置場所で絞り、返った参照を個別照会へ渡せる", async () => {
  const f = await spawnWorld();
  const [grove, twin, hut, ferry, tower, box, keeper] = [
    "霧の林",
    "霧の林",
    "霧の林の小屋",
    "渡し場",
    "見張り台",
    "小箱",
    "番人",
  ].map(f.existence) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  // 同名の場所の2つ目は道から、渡し場は滞在の記録から、見張り台は出現の現在地から場所と分かる。
  const path = f.script("林の奥の小道"),
    stay = f.script("渡し場にいる");
  f.link(twin, path, "route", "content");
  f.link(path, hut);
  // 崖下は入る道だけ、古い祠は終わった道だけを持つ。通行の条件にした通行証は場所ではない。
  const [cliff, shrine, pass] = ["崖下", "古い祠", "通行証"].map(
      f.existence,
    ) as [string, string, string],
    descent = f.script("崖を下りる道"),
    oldPath = f.script("祠への旧道");
  f.link(twin, descent, "route", "content");
  f.link(descent, cliff);
  f.link(descent, pass, "route-requires");
  f.link(twin, oldPath, "route", "content");
  const closed = f.link(oldPath, shrine);
  f.link(f.actor, stay, "location", "content");
  f.link(stay, ferry, "direct-place");
  const formation = "青い灯を持つ。三体が横一列に並ぶ";
  const patrol = f.rule("灯守り", formation, "林の見回り", [
      [grove, "spawn-hit"],
      [grove, "spawn-at"],
    ]),
    second = f.rule("灯守り", "赤い灯を持つ", "奥の見回り", [
      [twin, "spawn-hit"],
    ]),
    porter = f.rule("荷運び", "薪を背負う", "灯守りの交代要員", [
      [hut, "spawn-hit"],
    ]),
    shard = f.rule("石くれ", "灯守りが落とす欠片", "落とし物", [
      [patrol, "spawn-death"],
    ]),
    boatman = f.rule("船頭", "竿を持つ", "渡しの番", [[ferry, "spawn-hit"]]),
    lookout = f.rule("物見", "遠眼鏡を持つ", "台の番", [[tower, "spawn-at"]]),
    climber = f.rule("岩登り", "縄を持つ", "崖下の番", [[cliff, "spawn-hit"]]),
    dweller = f.rule("箱の主", "小さな影", "箱の中", [[box, "spawn-hit"]]),
    guest = f.rule("客人", "番人を訪ねる", "来客", [[keeper, "spawn-hit"]]),
    posted = f.rule("掲示の的", "札に描かれた影", "依頼だけで現れる");
  f.rule("祠守り", "鈴を持つ", "祠の番", [[shrine, "spawn-hit"]]);
  f.rule("検め役", "印を持つ", "通行証の番", [[pass, "spawn-hit"]]);
  const gone = f.rule("去った者", "もう来ない", "昔の番"),
    ended = f.link(gone, grove, "spawn-at");
  // 発生済みの個体・出来事・ただの記述は、同じ名称を含んでも返さない。
  const seen = randomUUID(),
    individual = f.existence("灯守り");
  f.script("灯守りの噂");
  f.nodes.push({
    id: seen,
    kind: "event",
    text: "灯守りが現れた",
    appearances: [
      {
        id: individual,
        kind: "instant-npc",
        species: "灯守り",
        description: formation,
        count: 1,
        ruleId: patrol,
      },
    ],
    period: { from: f.at },
  });
  f.edges.push({
    id: randomUUID(),
    kind: "happen",
    source: f.actor,
    target: seen,
    period: { from: f.at },
  });
  await f.commit([], [grove, hut]);
  await f.commit([ended, closed]);
  // 許可していない別の世界にも、同名の場所と設定を置く。
  const other = await spawnWorld(),
    otherGrove = other.existence("霧の林");
  other.rule("灯守り", formation, "別の世界の見回り", [
    [otherGrove, "spawn-at"],
  ]);
  await other.commit([], [otherGrove]);

  const { principal } = await delegation(
      ["worlds.graph", "worlds.read"],
      [f.world],
    ),
    read = spawnReader(f.world, principal);
  const found = async (spawn: SpawnQuery) => {
    const page = await read(spawn);
    expect(page.next).toBeNull();
    return page.items.map((n) => n.id);
  };
  const cases: [SpawnQuery, string[]][] = [
    [{ name: "灯守り" }, [patrol, second, porter, shard]],
    [{ name: "三体が横一列" }, [patrol]],
    [{ name: "交代要員" }, [porter]],
    // 項目名と、呼称・説明・本文ではない値には当てない。
    [{ name: "probability" }, []],
    [{ name: "instant-npc" }, []],
    [{ place: "霧の林" }, [patrol, second]],
    [{ place: grove }, [patrol]],
    [{ place: "霧の林の小屋" }, [porter]],
    [{ place: "渡し場" }, [boatman]],
    [{ place: "見張り台" }, [lookout]],
    [{ place: "崖下" }, [climber]],
    [{ place: cliff }, [climber]],
    [{ place: "古い祠" }, []],
    [{ place: "通行証" }, []],
    [{ name: "赤い灯", place: "霧の林" }, [second]],
    [{ name: "荷運び", place: "霧の林" }, []],
    // 物・人物に結んだ設定、掲示だけの設定、結び付きを終えた設定は、名称で探す。
    [{ place: "小箱" }, []],
    [{ place: box }, []],
    [{ place: "番人" }, []],
    [{ name: "箱の主" }, [dweller]],
    [{ name: "客人" }, [guest]],
    [{ name: "掲示の的" }, [posted]],
    [{ name: "去った者" }, [gone]],
    [{ name: "記録にない呼び名" }, []],
  ];
  for (const [spawn, ids] of cases)
    expect([spawn, await found(spawn)]).toEqual([spawn, ids.sort()]);

  const page = await read({ name: "三体が横一列" });
  const graph = (query: Record<string, unknown>, worldId = f.world) =>
    auth.operations.execute(
      admin,
      randomUUID(),
      Operation.parse({ operation: "worlds.graph", worldId, query }),
      { players: access.players, mcp: principal },
    );
  const single = await graph({ kind: "node", id: page.items[0]!.id });
  expect(single.node).toEqual(page.items[0]);
  expect(single.node).toMatchObject({
    spawn: { species: "灯守り", description: formation, maxCount: 3 },
  });
  expect(single.dependencies).toEqual(page.dependencies);
  expect(single.dependencies).toEqual([
    { key: `node:${patrol}`, version: expect.any(Number) },
  ]);
  const placed = await graph({
    kind: "relations",
    id: patrol,
    relation: "status",
    direction: "out",
    at: Number.MAX_SAFE_INTEGER,
  });
  expect(
    (placed.items as { target: string; text: string }[])
      .map(({ target, text }) => [target, text])
      .sort(),
  ).toEqual([
    [grove, "spawn-at"],
    [grove, "spawn-hit"],
  ]);
  expect(
    await auth.operations.execute(
      admin,
      randomUUID(),
      { operation: "worlds.read", worldId: f.world },
      { players: access.players, mcp: principal },
    ),
  ).toMatchObject({
    world: { publication: { instantNpcMultiplier: expect.any(Number) } },
  });

  await expect(
    graph({ kind: "nodes", spawn: { name: "灯守り" } }, other.world),
  ).rejects.toMatchObject({ status: 403, code: "MCP_TARGET_DENIED" });
  const unscoped = await delegation(["worlds.read"], [f.world]);
  await expect(
    spawnReader(f.world, unscoped.principal)({ name: "灯守り" }),
  ).rejects.toMatchObject({ status: 403, code: "MCP_SCOPE_DENIED" });
});

test("51件の同名の出現設定を重複も欠落もなく読み、絞り込みのない一覧は変えない", async () => {
  const f = await spawnWorld(),
    place = f.existence("水車小屋");
  const ids = Array.from({ length: 51 }, () =>
    f.rule("粉ひき", "白い前掛け", "水車の番", [[place, "spawn-at"]]),
  ).sort();
  f.rule("川守り", "網を持つ", "川の番", [[place, "spawn-at"]]);
  await f.commit([], [place]);
  const read = spawnReader(f.world);
  for (const spawn of [
    { name: "粉ひき" },
    { name: "粉ひき", place: "水車小屋" },
  ]) {
    const first = await read(spawn);
    expect(first.items.map((n) => n.id)).toEqual(ids.slice(0, 50));
    expect(first.next).toBe(ids[49]);
    const rest = await read(spawn, first.next!);
    expect(rest.items.map((n) => n.id)).toEqual(ids.slice(50));
    expect(rest.next).toBeNull();
  }
  expect(await read({ name: "記録にない呼び名" })).toEqual({
    items: [],
    dependencies: [],
    next: null,
  });
  const all = (
    await isolated.databases.graph.executeQuery(
      "MATCH(n:WorldNode {worldId:$world}) WHERE n.skillSummaryUntil IS NULL RETURN n.id AS id ORDER BY id",
      { world: f.graph },
    )
  ).records.map((r) => r.get("id") as string);
  const plain = await read();
  expect(plain.items.map((n) => n.id)).toEqual(all.slice(0, 50));
  expect(plain.next).toBe(all[49]);
});

test("遅い出現設定の検索は10秒で打ち切って取得不能を返し、待っていた運用操作が再開する", async () => {
  const f = await spawnWorld(),
    rule = f.rule("鐘つき", "木槌を持つ", "鐘の番");
  await f.commit();
  const driver = runtime.agent.store.driver,
    run = driver.executeQuery.bind(driver),
    stopped = vi.fn();
  const search = vi
    .spyOn(driver, "executeQuery")
    .mockImplementationOnce((_query, _parameters, config) => {
      const slow = run(
        "UNWIND range(1,1000000) AS a UNWIND range(1,1000000) AS b RETURN count(*)",
        {},
        config,
      );
      slow.catch((error) => stopped(error.code));
      return slow;
    });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const requestId = randomUUID(),
    started = Date.now();
  const send = () =>
    auth.operations.execute(
      admin,
      requestId,
      {
        operation: "worlds.graph",
        worldId: f.world,
        query: { kind: "nodes", spawn: { name: "鐘つき" } },
      },
      { players: access.players },
    );
  const failed = send().then(
    () => undefined,
    (error) => ({ error, ms: Date.now() - started }),
  );
  await vi.waitFor(() => expect(search).toHaveBeenCalled());
  const resumed = vi.fn();
  const waiting = auth.operations
    .execute(admin, randomUUID(), { operation: "worlds.list" })
    .then((result) => {
      resumed();
      return result;
    });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  // 検索の間は、ほかの運用操作が待っている。
  expect(resumed).not.toHaveBeenCalled();
  const outcome = await failed;
  expect(outcome).toMatchObject({
    error: { status: 503, code: "READ_FAILED" },
  });
  expect(outcome!.ms).toBeGreaterThan(9000);
  expect(outcome!.ms).toBeLessThan(13000);
  expect(await waiting).toMatchObject({ items: [{ id: f.world }] });
  // グラフ側の問い合わせも残さない。
  await vi.waitFor(
    () =>
      expect(stopped).toHaveBeenCalledWith(
        expect.stringContaining("TransactionTimedOut"),
      ),
    { timeout: 5000 },
  );
  // 失敗は確定しないので、同じ要求で読み直せる。
  expect(await send()).toMatchObject({ items: [{ id: rule }], next: null });
});
