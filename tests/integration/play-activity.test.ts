import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WorldAccess } from "@gestaloka/server/access";
import type { McpPrincipal } from "../../packages/server/src/http/mcp.js";
import { ReadSlots } from "../../packages/server/src/runtime/observation.js";
import { digest } from "../../packages/server/src/runtime/choices.js";
import { readPlayActivity } from "../../packages/server/src/runtime/play-activity.js";
import { derivedId } from "../../packages/server/src/world/model.js";
import { fixtureAuth } from "../support/auth.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { fixtureRuntime } from "../support/provider.js";

let isolated: ReturnType<typeof isolatedDatabases>,
  runtime: Awaited<ReturnType<typeof fixtureRuntime>>["runtime"],
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  access: WorldAccess,
  admin: string,
  scope: string;
const sql = (text: string, values: unknown[] = []) =>
  isolated.databases.postgres.query(text, values);

beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  scope = `activity-${randomUUID()}`;
  ({ runtime } = await fixtureRuntime(scope, undefined, isolated.databases));
  auth = await fixtureAuth(isolated.databases.postgres, undefined, {
    resource: "http://127.0.0.1:18981/mcp",
    hydraAdminUrl: "http://hydra.invalid",
    transport: async () => Response.json({}),
  });
  admin = (await auth.person()).id;
  access = new WorldAccess(runtime);
  await access.setup();
});
afterEach(async () => {
  vi.restoreAllMocks();
  const d = isolated.databases;
  for (const { world_id } of (await sql("SELECT world_id FROM world_build"))
    .rows)
    await d.graph.executeQuery(
      "MATCH(n) WHERE n.worldId=$worldId DETACH DELETE n",
      { worldId: world_id },
    );
  for (const suffix of [
    "",
    "-play",
    "-scenes",
    "-joins",
    "-shared-scenes",
    "-scene-deadlines",
  ])
    await d.queue.deleteQueue(`e2e-${scope}${suffix}`);
  await d.queue.stop();
  await isolated.close();
});

async function world() {
  const id = (
      await access.create(admin, {
        requestId: randomUUID(),
        prompt: "人物の記録の確認",
        budgetUsd: 10,
      })
    ).id,
    graph = randomUUID(),
    actor = randomUUID();
  await sql("UPDATE world_construction SET world_id=$2 WHERE id=$1", [
    id,
    graph,
  ]);
  await sql("UPDATE world_build SET world_id=$2 WHERE run_id=$1", [id, graph]);
  const store = runtime.agent.store;
  const commit = async (commitId: string, nodes: object[] = []) =>
    store.commit(await store.claim(graph, commitId), store.context(graph), {
      commitId,
      at: 0,
      changes: {
        nodes: nodes as never,
        edges: [],
        revisions: [],
        endEdges: [],
      },
    });
  await commit(randomUUID(), [{ id: actor, kind: "existence", text: "旅人" }]);
  return { id, graph, actor, commit };
}
type World = Awaited<ReturnType<typeof world>>;
const from = "2026-01-10T00:00:00.000Z",
  to = "2026-01-11T00:00:00.000Z",
  now = "2026-01-20T00:00:00.000Z";
async function request(
  w: World,
  received: string | null,
  extra: Partial<{
    id: string;
    actor: string;
    world: string;
    user: string | null;
    command: string | null;
    result: object | null;
    judgment: object | null;
  }> = {},
) {
  const row = {
    id: randomUUID(),
    actor: w.actor,
    world: w.id,
    user: randomUUID(),
    command: "update",
    result: { state: "accepted" },
    judgment: null,
    ...extra,
  };
  await sql(
    "INSERT INTO bot_request(id,actor_id,world_id,hash,received_at,user_id,command,result,judgment) VALUES($1,$2,$3,'試験',$4,$5,$6,$7,$8)",
    [
      row.id,
      row.actor,
      row.world,
      received,
      row.user,
      row.command,
      row.result,
      row.judgment,
    ],
  );
  return row.id;
}
async function notice(
  w: World,
  created: string,
  read = false,
  actor = w.actor,
) {
  const id = randomUUID();
  await sql(
    "INSERT INTO player_notice(id,world_id,actor_id,created_at,text,read) VALUES($1,$2,$3,$4,'秘密の知らせ',$5)",
    [id, w.id, actor, created, read],
  );
  return id;
}
const wait = (w: World, seen: string, active: boolean, connection: string) =>
  sql(
    "INSERT INTO player_waiting(world_id,actor_id,connection_id,user_id,active,last_seen) VALUES($1,$2,$3,$4,$5,$6)",
    [w.id, w.actor, connection, randomUUID(), active, seen],
  );
const read = (w: World, query: object = {}, limit?: number) =>
  new ReadSlots().run((within) =>
    readPlayActivity(
      isolated.databases.postgres,
      runtime.agent.store,
      { observedAt: now, graph: w.graph, within },
      { worldId: w.id, actorId: w.actor, from, to, ...query },
      limit,
    ),
  );

test("受付の期間で選び、結果の保存・世界の確定・記録なしを別々に示す", async () => {
  const w = await world(),
    other = await world(),
    reservation = randomUUID();
  const first = await request(w, from, {
      judgment: { template: "consume", picks: { item: "秘密の品" } },
    }),
    unsaved = await request(w, "2026-01-10T01:00:00Z", {
      result: null,
      judgment: { template: "travel" },
    }),
    talk = await request(w, "2026-01-10T02:00:00Z", { command: "say" }),
    refused = await request(w, "2026-01-10T03:00:00Z", {
      result: null,
      judgment: { template: "秘密の種類" },
    }),
    // 設計図の段階を完成させた提供は、要求IDでなく段階のIDで確定する。
    finished = await request(w, "2026-01-10T04:00:00Z", { command: "provide" }),
    partial = await request(w, "2026-01-10T05:00:00Z", { command: "provide" }),
    // サーバーの処理が作る行には、操作名と利用者がない。
    offer = await request(w, "2026-01-10T06:00:00Z", {
      command: null,
      user: null,
    });
  for (const [id, requirements] of [
    [finished, null],
    [partial, [{ count: 3, provided: 1 }]],
  ])
    await sql(
      "INSERT INTO reservation_mutation(request,world,reservation,result) VALUES($1,$2,$3,$4)",
      [
        id,
        w.id,
        reservation,
        { requirements, quest: { template: { mode: "build" } } },
      ],
    );
  const phase = derivedId(`blueprint:${reservation}:build`);
  for (const id of [first, unsaved, phase, partial]) await w.commit(id);
  // 期間の外、ほかの人物、ほかの世界の申請は含めない。
  await request(w, "2026-01-09T23:59:59.999999Z");
  await request(w, to);
  await request(w, "2026-01-10T07:00:00Z", { actor: randomUUID() });
  await request(w, "2026-01-10T07:00:00Z", { world: other.id });
  const report = await read(w);
  expect(report).toMatchObject({
    observedAt: now,
    completeness: "complete",
    missing: [],
    commitsInPeriod: "not-exhaustive",
    presence: [],
    notices: [],
    next: null,
  });
  const receipts = await runtime.agent.store.receipts(w.graph, [first, phase]);
  const committedAt = (id: string) =>
    receipts.find(({ commitId }) => commitId === id)!.committedAt;
  // 確定時刻は試験を流した時刻で、期間の外でも切り捨てない。
  expect(committedAt(first) > to).toBe(true);
  expect(
    report.requests.map(
      ({ requestId, attributed, command, template, state, world }) => [
        requestId,
        attributed,
        command,
        template,
        state,
        world,
      ],
    ),
  ).toEqual([
    [first, true, "update", "consume", "completed", "present"],
    [unsaved, true, "update", "travel", "unfinished", "present"],
    [talk, true, "say", null, "completed", "absent"],
    [refused, true, "update", "other", "unfinished", "absent"],
    [finished, true, "provide", null, "completed", "present"],
    [partial, true, "provide", null, "completed", "present"],
    [offer, false, null, null, "completed", "absent"],
  ]);
  expect(report.requests[0]).toMatchObject({
    receivedAt: "2026-01-10T00:00:00.000000Z",
    committedAt: committedAt(first),
  });
  expect(report.requests[4]!.committedAt).toBe(committedAt(phase));
  expect(report.requests[2]!.committedAt).toBeNull();

  // 受付時刻のない旧記録は、期間に入れずに欠測とする。
  await request(w, null);
  expect(await read(w)).toMatchObject({
    completeness: "complete",
    missing: [{ item: "requests.receivedAt", reason: "not-recorded" }],
    requests: { length: 7 },
  });
  // 世界を読めないときは、記録なしと示さない。
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(runtime.agent.store, "receipts").mockRejectedValue(
    new Error("ServiceUnavailable"),
  );
  const unread = await read(w);
  expect(unread).toMatchObject({
    completeness: "partial",
    missing: [
      { item: "requests.receivedAt", reason: "not-recorded" },
      { item: "requests.world", reason: "read-failed" },
    ],
  });
  expect(
    unread.requests.every(
      ({ world, committedAt }) => world === "unavailable" && !committedAt,
    ),
  ).toBe(true);
});

test("在席は照会時点の登録と10分の境界で示し、通知は作成の期間で選んで既読の印を示す", async () => {
  const w = await world();
  await wait(w, "2026-01-19T23:50:00.000Z", true, "接続1");
  await wait(w, "2026-01-19T23:49:59.999Z", true, "接続2");
  await wait(w, "2026-01-19T23:59:00.000Z", false, "接続3");
  await notice(w, "2026-01-09T23:59:59.999999Z");
  await notice(w, from, true);
  await notice(w, "2026-01-10T12:00:00.000001Z");
  await notice(w, to);
  expect(await read(w)).toMatchObject({
    completeness: "complete",
    requests: [],
    presence: [
      { active: false, lastSeen: "2026-01-19T23:59:00.000Z", present: false },
      { active: true, lastSeen: "2026-01-19T23:50:00.000Z", present: true },
      { active: true, lastSeen: "2026-01-19T23:49:59.999Z", present: false },
    ],
    notices: [
      { createdAt: "2026-01-10T00:00:00.000000Z", read: true },
      { createdAt: "2026-01-10T12:00:00.000001Z", read: false },
    ],
  });
  expect(await read(w, {}, 2)).toMatchObject({
    completeness: "partial",
    missing: [{ item: "presence", reason: "truncated" }],
    presence: { length: 2 },
    next: null,
  });
});

test("同時刻とマイクロ秒だけ違う行を境界に置いても、続きは漏れも重なりもない", async () => {
  const w = await world(),
    times = [
      from,
      "2026-01-10T03:00:00.123456Z",
      "2026-01-10T03:00:00.123456Z",
      "2026-01-10T03:00:00.123456Z",
      "2026-01-10T03:00:00.123457Z",
      "2026-01-10T03:00:00.123999Z",
      "2026-01-10T03:00:00.124Z",
    ];
  for (const time of times) await request(w, time);
  // 通知だけが先に尽きても、申請の続きで読み直さない。
  for (const [i, time] of times.slice(0, 5).entries())
    await notice(w, time, i % 2 === 0);
  const whole = await read(w);
  expect(whole.next).toBeNull();
  expect(whole.requests.map(({ requestId }) => requestId)).toEqual(
    (
      await sql(
        "SELECT id FROM bot_request WHERE world_id=$1 ORDER BY received_at,id::text",
        [w.id],
      )
    ).rows.map(({ id }) => id),
  );
  expect(whole.notices.length).toBe(5);
  const ids = (await sql("SELECT id::text FROM player_notice")).rows;
  for (const limit of [1, 2, 3, 5, 7]) {
    const requests = [],
      notices = [];
    let after: string | undefined;
    do {
      const page = await read(w, { after }, limit);
      requests.push(...page.requests);
      notices.push(...page.notices);
      expect(page.completeness).toBe(page.next ? "partial" : "complete");
      expect(ids.some(({ id }) => page.next?.includes(id))).toBe(false);
      after = page.next ?? undefined;
    } while (after);
    expect(requests).toEqual(whole.requests);
    expect(notices).toEqual(whole.notices);
  }
  // 位置は、同じ世界・人物・期間で、返したままのものだけに使える。違えばDBへ接続せずに断る。
  const { next } = await read(w, {}, 1);
  const parts = next!.split("/");
  const change = (values: Record<number, string>) => ({
    after: Object.assign([...parts], values).join("/"),
  });
  // 照合値まで正しく作り直した位置。
  const forge = (values: Record<number, string>) => {
    const position: string[] = Object.assign(parts.slice(0, 4), values);
    return {
      after: [
        ...position,
        digest([
          "playActivity.read",
          w.id,
          w.actor,
          Date.parse(from),
          Date.parse(to),
          ...position,
        ]),
      ].join("/"),
    };
  };
  expect(forge({}).after).toBe(next);
  const connect = vi.spyOn(isolated.databases.postgres, "connect");
  for (const query of [
    { after: next, worldId: randomUUID() },
    { after: next, actorId: randomUUID() },
    { after: next, from: "2026-01-10T00:00:00.001Z" },
    { after: next, to: "2026-01-10T23:59:59.999Z" },
    { after: "" },
    { after: "壊れた位置" },
    { after: parts.slice(0, 4).join("/") },
    { after: [...parts, ""].join("/") },
    change({ 0: "", 1: "" }),
    change({ 2: "", 3: "" }),
    ...[0, 1, 2, 3, 4].map((i) => change({ [i]: "" })),
    ...["昨日", "0000-01-01T00:00:00.000000Z", from].flatMap((at) => [
      change({ 0: at }),
      change({ 2: at }),
    ]),
    change({ 1: randomUUID() }),
    change({ 0: parts[2]!, 2: "2026-01-10T03:00:00.123457Z" }),
    // 書式と期間は、照合値が合っていても確かめる。
    forge({ 0: "", 1: "", 2: "", 3: "" }),
    ...[0, 1, 2, 3].map((i) => forge({ [i]: "" })),
    ...[
      "昨日",
      "0000-01-01T00:00:00.000000Z",
      "2026-13-10T00:00:00.000000Z",
      "2026-01-10T00:00:00Z",
      "2026-01-10T09:00:00.000000+09:00",
      "2026-01-09T23:59:59.999999Z",
      "2026-01-11T00:00:00.000000Z",
    ].flatMap((at) => [forge({ 0: at }), forge({ 2: at })]),
    forge({ 1: "申請" }),
    forge({ 3: randomUUID() }),
  ])
    await expect(read(w, query)).rejects.toMatchObject({
      status: 409,
      code: "POSITION_MISMATCH",
    });
  expect(connect).not.toHaveBeenCalled();
  // 一方をまだ返していない位置と、期間の最後の時刻は使える。
  expect(await read(w, forge({ 2: "", 3: "" }))).toMatchObject({
    requests: { length: times.length - 1 },
    notices: { length: 5 },
  });
  expect(
    await read(w, forge({ 0: "2026-01-10T23:59:59.999999Z" })),
  ).toMatchObject({ requests: [], notices: { length: 4 } });
  // 書き方だけが違う同じ期間なら、続きを読める。
  expect(
    await read(w, { after: next, from: "2026-01-10T09:00:00+09:00" }, 1),
  ).toMatchObject({ requests: { length: 1 }, notices: { length: 1 } });
  expect(connect).toHaveBeenCalled();
});

test.each([
  [3, 0],
  [0, 3],
  [1, 3],
  [3, 1],
])(
  "申請%i件と通知%i件で、片方が0件でも先に終わっても、返した位置のまま全件を1回ずつ読む",
  async (requestCount, noticeCount) => {
    const w = await world(),
      time = (i: number) => `2026-01-10T03:00:00.12345${i}Z`;
    for (let i = 0; i < requestCount; i++) await request(w, time(i));
    for (let i = 0; i < noticeCount; i++) await notice(w, time(i));
    const requests: string[] = [],
      notices: string[] = [];
    let after: string | undefined,
      pages = 0;
    do {
      const page = await read(w, { after }, 1);
      requests.push(...page.requests.map(({ receivedAt }) => receivedAt));
      notices.push(...page.notices.map(({ createdAt }) => createdAt));
      after = page.next ?? undefined;
      pages++;
    } while (after);
    expect([pages, requests, notices]).toEqual([
      3,
      Array.from({ length: requestCount }, (_, i) => time(i)),
      Array.from({ length: noticeCount }, (_, i) => time(i)),
    ]);
  },
);

test("期間を24時間に限り、記録のない人物を0件と区別する", async () => {
  const w = await world();
  await expect(read(w)).rejects.toMatchObject({
    status: 404,
    code: "ACTOR_NOT_FOUND",
  });
  await sql(
    "INSERT INTO bot_npc(world_id,actor_id,assignment_id) VALUES($1,$2,gen_random_uuid())",
    [w.id, w.actor],
  );
  expect(await read(w)).toMatchObject({
    completeness: "complete",
    requests: [],
    presence: [],
    notices: [],
    next: null,
  });
  for (const query of [{ to: from }, { to: "2026-01-11T00:00:00.001Z" }])
    await expect(read(w, query)).rejects.toThrow("24時間以内");
  // ミリ秒より細かい端は、丸めると違う期間を同じとみなすので断る。
  for (const query of [
    { from: "2026-01-10T00:00:00.0001Z" },
    { to: "2026-01-10T12:00:00.123000Z" },
    { to: "2026-01-10T12:00:00.1234+09:00" },
  ])
    await expect(read(w, query)).rejects.toThrow("秒の小数は3桁");
  for (const query of [
    { from: "2026-01-10T00:00:00Z" },
    { from: "2026-01-10T09:00:00.1+09:00" },
    { to: "2026-01-10T23:59:59.999Z" },
  ])
    expect(await read(w, query)).toMatchObject(query);
});

test("期間の外にだけ申請か通知がある人物は0件とし、どこにも記録がない人物と区別する", async () => {
  const w = await world(),
    other = await world(),
    [requested, noticed, elsewhere] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
  await request(w, "2026-01-09T23:59:59.999999Z", { actor: requested });
  await notice(w, to, false, noticed);
  await request(other, from, { actor: elsewhere });
  await notice(other, from, false, elsewhere);
  for (const actorId of [requested, noticed]) {
    const report = await read(w, { actorId });
    expect(report).toEqual({
      observedAt: now,
      completeness: "complete",
      missing: [],
      worldId: w.id,
      actorId,
      from,
      to,
      requests: [],
      commitsInPeriod: "not-exhaustive",
      presence: [],
      notices: [],
      next: null,
    });
  }
  const missed = async (actorId: string) =>
    read(w, { actorId }).catch(({ status, code, message }) => ({
      status,
      code,
      message,
    }));
  // ほかの世界に記録があることは、答えから分からない。
  expect(await missed(elsewhere)).toEqual(await missed(randomUUID()));
  expect(await missed(elsewhere)).toMatchObject({
    status: 404,
    code: "ACTOR_NOT_FOUND",
  });
});

test("管理者と許可された世界のMCPだけが読め、本文と接続・利用者を返さず、プレイの記録を変えない", async () => {
  const w = await world(),
    other = await world(),
    user = randomUUID();
  await request(w, "2026-01-10T01:00:00Z", {
    user,
    result: { state: "accepted", action: { message: "秘密の行動" } },
  });
  const noticed = await notice(w, "2026-01-10T01:00:00Z");
  await wait(w, now, true, "秘密の接続");
  const tables =
    "bot_request bot_session player_notice player_waiting player_appointment bot_reservation bot_chat bot_scene bot_plan bot_adjudication npc_task world_access".split(
      " ",
    );
  const state = async () => [
    ...(await Promise.all(
      tables.map(
        async (name) =>
          (
            await sql(
              `SELECT to_jsonb(t)::text AS row,xmin::text FROM ${name} t ORDER BY 1`,
            )
          ).rows,
      ),
    )),
    (
      await isolated.databases.graph.executeQuery(
        "MATCH (n) WHERE n.worldId IN $graphs RETURN labels(n) AS labels,properties(n) AS properties ORDER BY elementId(n)",
        { graphs: [w.graph, other.graph] },
      )
    ).records.map((row) => JSON.stringify(row.toObject())),
  ];
  const before = await state();
  const execute = (
    subject: string,
    worldId: string,
    mcp?: McpPrincipal,
    query: object = {},
    requestId = randomUUID(),
  ) =>
    auth.operations.execute(
      subject,
      requestId,
      {
        operation: "playActivity.read",
        query: { worldId, actorId: w.actor, from, to, ...query },
      },
      { players: access.players, access, ...(mcp && { mcp }) } as never,
    );
  const grant = async (scopes: string[]): Promise<McpPrincipal> => {
    const clientId = randomUUID(),
      grantId = randomUUID(),
      granted = ["mcp.connect", ...scopes];
    await auth.operations.execute(admin, randomUUID(), {
      operation: "mcp.clients.put",
      clientId,
      configuration: {
        name: "人物の記録の確認",
        enabled: true,
        redirectUris: ["http://127.0.0.1:18981/callback"],
        scopes,
        worldIds: [w.id],
      },
      expectedVersion: 0,
      reason: "試験",
    });
    await sql(
      "INSERT INTO mcp_grant(id,client_id,user_id,scopes,world_ids,consent_hash) VALUES($1,$2,$3,$4,$5,$6)",
      [grantId, clientId, admin, granted, [w.id], randomUUID()],
    );
    return {
      grantId,
      clientId,
      userId: admin,
      scopes: granted,
      worldIds: [w.id],
      scope: "mcp.connect",
    };
  };
  const mcp = await grant(["playActivity.read"]),
    requestId = randomUUID();
  const report = await execute(admin, w.id, mcp, {}, requestId);
  expect(report).toMatchObject({
    requests: { length: 1 },
    presence: { length: 1 },
    notices: [{ read: false }],
  });
  expect(await execute(admin, w.id)).toMatchObject({ requests: { length: 1 } });
  for (const hidden of ["秘密", user, noticed, w.graph])
    expect(JSON.stringify(report)).not.toContain(hidden);
  // 受付と監査は残し、応答は保存しない。
  expect(
    (
      await sql(
        "SELECT r.result,r.error,a.outcome FROM operation_request r JOIN operation_audit a ON a.request_id=r.id WHERE r.id=$1",
        [requestId],
      )
    ).rows,
  ).toEqual([{ result: {}, error: null, outcome: "accepted" }]);
  await expect(
    execute((await auth.person("user")).id, w.id),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  await expect(
    execute(admin, w.id, await grant(["playRequests.read"])),
  ).rejects.toMatchObject({ code: "MCP_SCOPE_DENIED" });
  // 権限外の世界は、あってもなくても同じ答えになる。
  for (const id of [other.id, randomUUID()])
    await expect(execute(admin, id, mcp)).rejects.toMatchObject({
      code: "MCP_TARGET_DENIED",
    });
  // 許可された世界でも、ほかの世界の人物の記録は返さない。
  await expect(
    execute(admin, w.id, mcp, { actorId: other.actor }),
  ).rejects.toMatchObject({ status: 404, code: "ACTOR_NOT_FOUND" });
  expect(await state()).toEqual(before);
});
