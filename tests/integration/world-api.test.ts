import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { Operation, WORLD_DAY_MS, type Change } from "@gestaloka/contracts";
import { LlmClient } from "@gestaloka/server/llm";
import { WorldAgent } from "@gestaloka/server/agent";
import { WorldBuilder } from "@gestaloka/server/build";
import { WorldConstruction } from "@gestaloka/server/construction";
import { WorldAccess } from "@gestaloka/server/access";
import { legalVersion } from "@gestaloka/server/legal";
import { createApp } from "../../apps/api/src/app.js";
import {
  modelEnvironment,
  approvedTransport,
  fixtureBody,
} from "../support/model.js";
import { fixtureAuth } from "../support/auth.js";
import { legacyPlayer } from "../support/legacy-player.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { recordPermanentDeath } from "../../packages/server/src/runtime/death-policy.js";

const isolated = isolatedDatabases(),
  { databases } = isolated,
  budgetId = randomUUID();
const subjects: string[] = [],
  ids: string[] = [],
  worlds: string[] = [];
const queueName = `api-test-${randomUUID()}`;
const empty = () => ({ nodes: [], edges: [], revisions: [], endEdges: [] });
const model = new LlmClient(
  databases.postgres,
  modelEnvironment(budgetId),
  approvedTransport(async (_url, options) => {
    const user = JSON.parse(
      JSON.parse(String(options?.body)).messages.find(
        (message: { role: string }) => message.role === "user",
      ).content,
    );
    const actor = randomUUID(),
      place = randomUUID(),
      state = randomUUID();
    const content = user.initialPrompt
      ? {
          changes: {
            ...empty(),
            nodes: [
              { id: actor, kind: "existence", text: "PRIVATE_ACTOR" },
              { id: place, kind: "existence", text: "PRIVATE_PLACE" },
            ],
            edges: [
              {
                id: randomUUID(),
                kind: "see",
                source: actor,
                target: place,
                text: "試遊主体だけが得た情報",
                period: { from: 0 },
              },
            ],
          },
          playerId: actor,
          rootIds: [place],
          report: "管理者向けの初期記録",
        }
      : {
          type: "propose",
          summary: "管理者向けの参加診断",
          resolvedUntil: user.request.until,
          newParticipantId: actor,
          wakeups: [],
          changes: {
            ...empty(),
            nodes: [
              { id: actor, kind: "existence", text: "PRIVATE_NEW_ACTOR" },
              { id: state, kind: "script", text: "PRIVATE_STATE" },
            ],
            edges: [
              {
                id: randomUUID(),
                kind: "status",
                role: "content",
                source: actor,
                target: state,
                period: { from: 0 },
              },
              {
                id: randomUUID(),
                kind: "status",
                role: "about",
                source: state,
                target: user.request.rootIds[0],
                period: { from: 0 },
              },
              {
                id: randomUUID(),
                kind: "see",
                source: actor,
                target: user.request.rootIds[0],
                text: "自分で見た風景。川へ向かう人を見かけた。",
                observation: {
                  aspect: "風景の様子",
                  through: user.request.at,
                  sourceIds: [user.request.rootIds[0]],
                  pathIds: [],
                },
                period: { from: user.request.at },
              },
            ],
          },
        };
    return new Response(
      JSON.stringify({
        id: randomUUID(),
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(content) },
          },
        ],
        usage: {
          prompt_tokens: 1,
          completion_tokens: 1,
          prompt_cache_hit_tokens: 0,
          prompt_cache_miss_tokens: 1,
        },
      }),
    );
  }),
);
const runtime = new WorldConstruction(
  new WorldBuilder(
    databases.postgres,
    databases.graph,
    databases.checkpointer,
    model,
  ),
  new WorldAgent(
    databases.postgres,
    databases.graph,
    databases.checkpointer,
    model,
  ),
  databases.queue,
  queueName,
);
const access = new WorldAccess(runtime);
let app: Awaited<ReturnType<typeof createApp>>, address: string;
let auth: Awaited<ReturnType<typeof fixtureAuth>>;
const headers = (cookie: string) => ({ cookie, "x-gestaloka-request": "1" });
async function session(role: "admin" | "user" = "admin") {
  const person = await auth.person(role);
  const reply = await app.inject({
    method: "POST",
    url: "/api/session",
    headers: { "x-gestaloka-request": "1", cookie: person.cookie },
  });
  expect(reply.statusCode).toBe(200);
  const subject = reply.json<{ id: string }>().id;
  expect(reply.headers["x-gestaloka-subject"]).toBe(subject);
  subjects.push(subject);
  const cookie = person.cookie;
  expect(reply.headers["set-cookie"]).toBeUndefined();
  return { subject, cookie };
}
async function fixture() {
  const browser = await session(),
    requestId = randomUUID();
  const created = await app.inject({
    method: "POST",
    url: "/api/worlds",
    headers: headers(browser.cookie),
    payload: { requestId, prompt: "初期世界の自由記述", budgetUsd: 100 },
  });
  expect(created.statusCode).toBe(202);
  const id = created.json<{ id: string }>().id;
  ids.push(id);
  await runtime.tick(id);
  worlds.push((await runtime.get(id)).world_id!);
  return { ...browser, id, requestId, created: created.json() };
}
async function legacyFixture() {
  const scene = await fixture();
  await archivedParticipant(scene);
  const legacyId = randomUUID(),
    token = randomUUID();
  subjects.push(legacyId);
  await databases.postgres.query(
    "INSERT INTO world_subject(id,token_hash) VALUES($1,$2)",
    [legacyId, createHash("sha256").update(token).digest("hex")],
  );
  const action = {
    requestId: randomUUID(),
    actionText: "見える範囲を確かめる",
  };
  for (const table of ["world_access", "world_event", "api_request"])
    await databases.postgres.query(
      `UPDATE ${table} SET subject_id=$2 WHERE subject_id=$1`,
      [scene.subject, legacyId],
    );
  return { ...scene, legacyId, token, action };
}
async function archivedParticipant(scene: { subject: string; id: string }) {
  await access.command(scene.subject, scene.id, {
    requestId: randomUUID(),
    command: "finish",
  });
  const actor = await legacyPlayer(runtime, scene.id);
  await databases.postgres.query(
    "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
    [scene.subject, scene.id, actor],
  );
}
beforeAll(async () => {
  await isolated.setup();
  await databases.verify();
  databases.queue.on("error", console.error);
  await databases.queue.start();
  auth = await fixtureAuth(databases.postgres);
  await access.setup();
  app = await createApp(access, auth.identity, undefined, auth.operations);
  address = await app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  await databases.postgres.query(
    "DELETE FROM world_budget WHERE world_id=ANY($1)",
    [worlds],
  );
  await app?.close();
  await databases.queue.deleteQueue(queueName);
  await databases.queue.deleteQueue(`${queueName}-play`);
  await databases.queue.deleteQueue(`${queueName}-scenes`);
  await databases.queue.deleteQueue(`${queueName}-joins`);
  await databases.queue.deleteQueue(`${queueName}-shared-scenes`);
  await databases.queue.deleteQueue(`${queueName}-scene-deadlines`);
  await databases.postgres.query(
    "DELETE FROM world_event WHERE construction_id=ANY($1)",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM world_access WHERE construction_id=ANY($1)",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM api_request WHERE subject_id=ANY($1)",
    [subjects],
  );
  await databases.postgres.query("DELETE FROM world_subject WHERE id=ANY($1)", [
    subjects,
  ]);
  await auth.cleanup();
  await databases.postgres.query(
    "DELETE FROM construction_log WHERE construction_id=ANY($1)",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM bot_record WHERE chat_id IN (SELECT c.id FROM bot_chat c JOIN bot_session s ON s.id=c.session_id WHERE s.world_id=ANY($1))",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM bot_chat WHERE session_id IN (SELECT id FROM bot_session WHERE world_id=ANY($1))",
    [ids],
  );
  for (const table of [
    "bot_scene",
    "bot_session",
    "bot_npc",
    "player_report_usage",
    "player_report",
    "npc_promotion",
    "player_waiting",
  ])
    await databases.postgres.query(
      `DELETE FROM ${table} WHERE world_id=ANY($1)`,
      [ids],
    );
  await databases.postgres.query(
    "DELETE FROM world_construction WHERE id=ANY($1)",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM world_build WHERE run_id=ANY($1)",
    [ids],
  );
  await databases.postgres.query(
    "DELETE FROM world_operation WHERE request->>'worldId'=ANY($1)",
    [worlds],
  );
  await databases.postgres.query(
    "DELETE FROM world_controlled_actor WHERE world_id=ANY($1)",
    [worlds],
  );
  await databases.postgres.query("DELETE FROM llm_call WHERE budget_id=$1", [
    budgetId,
  ]);
  await databases.postgres.query("DELETE FROM llm_budget WHERE id=$1", [
    budgetId,
  ]);
  for (const worldId of worlds)
    await databases.graph.executeQuery(
      "MATCH(n) WHERE n.worldId=$worldId DETACH DELETE n",
      { worldId },
    );
  await databases.queue.stop();
  await isolated.close();
});

test("本人の確認で匿名主体を結び付け、操作対象・世界・履歴を保持する", async () => {
  const legacy = await legacyFixture(),
    person = await session("user");
  const cookie = `${person.cookie}; gestaloka=${legacy.token}`;
  const before = await runtime.get(legacy.id);
  const known = await runtime.agent.store
    .context(before.world_id!)
    .history(before.participant_id!, "see", "out", 0);
  expect(
    (
      await app.inject({
        url: `/api/worlds/${legacy.id}/play`,
        headers: headers(cookie),
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (
      await app.inject({
        url: "/api/session",
        headers: { cookie: `gestaloka=${legacy.token}` },
      })
    ).statusCode,
  ).toBe(401);
  const preview = await app.inject({
    url: "/api/account/legacy",
    headers: headers(cookie),
  });
  expect(preview.statusCode).toBe(200);
  expect(preview.json()).toMatchObject({
    subjectId: legacy.legacyId,
    linked: false,
    total: 1,
    items: [{ id: legacy.id, actorId: before.participant_id }],
  });
  expect(
    (
      await databases.postgres.query(
        "SELECT user_id FROM world_subject WHERE id=$1",
        [legacy.legacyId],
      )
    ).rows[0].user_id,
  ).toBeNull();
  const payload = {
    requestId: randomUUID(),
    command: { operation: "account.claim", version: preview.json().version },
  };
  const claim = await app.inject({
    method: "POST",
    url: "/api/operations",
    headers: headers(cookie),
    payload,
  });
  expect(claim.statusCode).toBe(200);
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/operations",
        headers: headers(cookie),
        payload,
      })
    ).json(),
  ).toEqual(claim.json());
  expect(
    (
      await app.inject({
        url: `/api/worlds/${legacy.id}`,
        headers: headers(cookie),
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        url: `/api/worlds/${legacy.id}/play`,
        headers: headers(cookie),
      })
    ).json().viewerId,
  ).toBe(before.participant_id);
  const replay = await app.inject({
    method: "POST",
    url: `/api/worlds/${legacy.id}/actions`,
    headers: headers(cookie),
    payload: legacy.action,
  });
  expect(replay.statusCode).toBe(409);
  expect(replay.json().code).toBe("PLAY_API_CHANGED");
  expect(await runtime.get(legacy.id)).toEqual(before);
  expect(
    await runtime.agent.store
      .context(before.world_id!)
      .history(before.participant_id!, "see", "out", 0),
  ).toEqual(known);
  expect(
    (
      await databases.postgres.query(
        "SELECT count(*) FROM operation_audit WHERE request_id=$1 AND outcome='accepted'",
        [payload.requestId],
      )
    ).rows[0].count,
  ).toBe("1");
  expect(
    JSON.stringify(
      (
        await databases.postgres.query(
          "SELECT * FROM operation_audit WHERE actor_id=$1",
          [person.subject],
        )
      ).rows,
    ),
  ).not.toContain(legacy.token);
});

test("他人の引き継ぎ・対象変更・同時確定を拒否する", async () => {
  const legacy = await legacyFixture(),
    one = await session("user"),
    two = await session("user");
  const preview = await auth.operations.legacyPreview(
    one.subject,
    legacy.token,
  );
  await expect(
    auth.operations.execute(
      one.subject,
      randomUUID(),
      { operation: "account.claim", version: preview.version },
      { legacyToken: randomUUID() },
    ),
  ).rejects.toMatchObject({ code: "LEGACY_COOKIE_REQUIRED" });
  await databases.postgres.query(
    "UPDATE world_access SET actor_id=$2 WHERE subject_id=$1 AND role='player'",
    [legacy.legacyId, randomUUID()],
  );
  await expect(
    auth.operations.execute(
      one.subject,
      randomUUID(),
      { operation: "account.claim", version: preview.version },
      { legacyToken: legacy.token },
    ),
  ).rejects.toMatchObject({ code: "CLAIM_CHANGED" });
  const updated = await auth.operations.legacyPreview(
    one.subject,
    legacy.token,
  );
  const results = await Promise.allSettled(
    [one, two].map((p) =>
      auth.operations.execute(
        p.subject,
        randomUUID(),
        { operation: "account.claim", version: updated.version },
        { legacyToken: legacy.token },
      ),
    ),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: { code: "LEGACY_ALREADY_CLAIMED" },
  });
});

test("BANと降格を既存の世界APIと再送へ反映する", async () => {
  const scene = await fixture();
  await databases.postgres.query(
    "UPDATE app_user SET role='user' WHERE id=$1",
    [scene.subject],
  );
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/worlds",
        headers: headers(scene.cookie),
        payload: {
          requestId: scene.requestId,
          prompt: "初期世界の自由記述",
          budgetUsd: 100,
        },
      })
    ).statusCode,
  ).toBe(403);
  await databases.postgres.query(
    "UPDATE app_user SET banned=true WHERE id=$1",
    [scene.subject],
  );
  await expect(access.status(scene.subject, scene.id)).rejects.toMatchObject({
    code: "USER_BANNED",
  });
  expect(
    (
      await app.inject({ url: "/api/session", headers: headers(scene.cookie) })
    ).json().code,
  ).toBe("USER_BANNED");
});

test.each(["users.ban", "users.role"] as const)(
  "%sを接続済みSSEへ反映する",
  async (operation) => {
    const scene = await fixture(),
      manager = await session();
    const controller = new AbortController();
    const response = await fetch(
      `${address}/api/worlds/${scene.id}/events?role=admin`,
      { headers: { cookie: scene.cookie }, signal: controller.signal },
    );
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    try {
      await reader.read();
      await auth.operations.execute(
        manager.subject,
        randomUUID(),
        operation === "users.ban"
          ? { operation, userId: scene.subject, banned: true, reason: "テスト" }
          : {
              operation,
              userId: scene.subject,
              role: "user",
              reason: "テスト",
            },
      );
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        while (!(await reader.read()).done) {
          /* Revocation closes the stream. */
        }
      } finally {
        clearTimeout(timeout);
      }
    } finally {
      controller.abort();
      await reader.cancel();
    }
  },
);

test("認証済みでも未登録の利用者は世界APIへ進めない", async () => {
  const person = await auth.person("user");
  await databases.postgres.query("DELETE FROM app_user WHERE id=$1", [
    person.id,
  ]);
  const r = await app.inject({
    url: "/api/session",
    headers: headers(person.cookie),
  });
  expect(r.statusCode).toBe(403);
  expect(r.json().code).toBe("REGISTRATION_REQUIRED");
});

test("引き継ぎ対象は全件をページで確認でき、確定も全対象へ適用する", async () => {
  const legacy = await legacyFixture(),
    person = await session("user");
  for (let i = 0; i < 53; i++) {
    const id = await runtime.builder.create(`引き継ぎ対象 ${i}`, 100);
    ids.push(id);
    await databases.postgres.query(
      "INSERT INTO world_construction(id,state) VALUES($1,'generating')",
      [id],
    );
    await databases.postgres.query(
      "INSERT INTO world_access(subject_id,construction_id,role) VALUES($1,$2,'admin')",
      [legacy.legacyId, id],
    );
  }
  const first = await auth.operations.legacyPreview(
    person.subject,
    legacy.token,
  );
  expect(first.total).toBe(54);
  expect(first.items).toHaveLength(50);
  const next = await auth.operations.legacyPreview(
    person.subject,
    legacy.token,
    first.next!,
  );
  expect(next.items).toHaveLength(4);
  expect(next.next).toBeNull();
  expect(next.version).toBe(first.version);
  expect(new Set([...first.items, ...next.items].map((w) => w.id)).size).toBe(
    54,
  );
  const result = await auth.operations.execute(
    person.subject,
    randomUUID(),
    { operation: "account.claim", version: first.version },
    { legacyToken: legacy.token },
  );
  expect(result.worldCount).toBe(54);
  expect(
    (await auth.operations.legacyPreview(person.subject, legacy.token)).linked,
  ).toBe(true);
});

test("戦闘モードの移行で既存世界をPvPにし、新規世界の既定をPvEにする", async () => {
  const existing = await fixture();
  // この試験専用のPostgreSQLスキーマを、戦闘モード追加前の形に戻す。
  await databases.postgres.query(
    "ALTER TABLE world_construction DROP COLUMN combat_mode",
  );
  await runtime.setup();
  const fresh = await fixture();
  await runtime.setup();
  expect((await runtime.get(existing.id)).combat_mode).toBe("pvp");
  expect((await runtime.get(fresh.id)).combat_mode).toBe("pve");
});

test("管理者が参加記録のない既存人物のリスポーンを無効にし、理由を監査に残す", async () => {
  const legacy = await legacyFixture(),
    other = await fixture(),
    person = await session("user");
  await access.setup();
  const before = await runtime.get(legacy.id);
  const actorId = before.participant_id!;
  const input = {
    operation: "worlds.disableActorRespawn" as const,
    worldId: legacy.id,
    actorId,
    reason: "既存人物の個別設定を変更する試験",
  };
  const policy = async () =>
    (
      await databases.postgres.query(
        "SELECT respawn_disabled FROM world_controlled_actor WHERE world_id=$1 AND actor_id=$2",
        [before.world_id, actorId],
      )
    ).rows[0].respawn_disabled;
  expect(await policy()).toBe(false);
  await expect(
    auth.operations.execute(person.subject, randomUUID(), input),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  await expect(
    auth.operations.execute(legacy.subject, randomUUID(), {
      ...input,
      worldId: other.id,
    }),
  ).rejects.toMatchObject({ code: "ACTOR_NOT_FOUND" });
  expect(await policy()).toBe(false);

  const requestId = randomUUID();
  const expected = { worldId: legacy.id, actorId, respawnDisabled: true };
  expect(
    await auth.operations.execute(legacy.subject, requestId, input),
  ).toEqual(expected);
  expect(
    await auth.operations.execute(legacy.subject, requestId, input),
  ).toEqual(expected);
  expect(await policy()).toBe(true);
  expect((await runtime.get(legacy.id)).respawn_enabled).toBe(
    before.respawn_enabled,
  );
  const audit = await databases.postgres.query(
    "SELECT outcome,details FROM operation_audit WHERE request_id=$1 ORDER BY id",
    [requestId],
  );
  expect(audit.rows).toEqual([
    { outcome: "accepted", details: { ...expected, reason: input.reason } },
    { outcome: "replayed", details: {} },
  ]);
});

test("招待待ちは、フォームを設定した公開中の世界だけで、対象の世界が分かる招待と登録の入口から案内する", async () => {
  const admin = await fixture(),
    world = admin.id,
    other = (await fixture()).id;
  const form = (name: string) =>
    `https://docs.google.com/forms/d/e/${name}/viewform`;
  const configure = (
    worldId: string,
    title: string,
    waitlistUrl?: string | null,
    published = true,
  ) =>
    auth.operations.execute(admin.subject, randomUUID(), {
      operation: "worlds.configure",
      worldId,
      title,
      description: title,
      published,
      accepting: false,
      ...(waitlistUrl === undefined ? {} : { waitlistUrl }),
      reason: "test",
    });
  const invite = async (worldId?: string, spent = {}) => {
    const { id, token } = await auth.operations.execute(
      admin.subject,
      randomUUID(),
      {
        operation: "invites.create",
        maxUses: 1,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        ...(worldId ? { worldId } : {}),
        reason: "test",
      },
    );
    for (const [column, value] of Object.entries(spent))
      await databases.postgres.query(
        `UPDATE app_invite SET ${column}=$2 WHERE id=$1`,
        [id, value],
      );
    return token as string;
  };
  const full = await invite(world, { uses: 1 });
  const unusable = [
    full,
    await invite(world, { expires_at: new Date(0) }),
    await invite(world, { revoked: true }),
  ];
  const unknown = [await invite(undefined, { uses: 1 }), "unknown"];
  const page = (url: string, cookie = "") =>
    app.inject({ url, headers: { cookie } });
  const registration = (token: string) =>
    page(`/auth/registration?invitation=${token}`);
  const here = `href="/auth/waitlist?world=${world}"`;

  // 設定していない運営では、どこにも案内を出さない。
  expect((await registration(full)).body).not.toContain("/auth/waitlist");
  expect((await page("/auth/waitlist")).statusCode).toBe(404);
  const policy = async () => (await page("/auth/privacy")).body;
  expect(await policy()).toContain("現在、ありません。");

  await configure(other, "別の<街>", form("other"));
  expect((await registration(full)).body).not.toContain("/auth/waitlist");
  expect(await configure(world, "潮見の街", form("shiomi"))).toMatchObject({
    waitlistUrl: form("shiomi"),
  });
  for (const token of unusable)
    expect((await registration(token)).body).toContain(here);
  for (const token of unknown)
    expect((await registration(token)).body).not.toContain("/auth/waitlist");
  // 最初の管理者が登録するまでは招待が要らず、案内も出ない。
  await databases.postgres.query(
    "UPDATE operation_state SET bootstrapped=true",
  );
  const outsider = await auth.person("user");
  await databases.postgres.query("DELETE FROM app_user WHERE id=$1", [
    outsider.id,
  ]);
  expect(
    (await page(`/auth/register?invitation=${full}`, outsider.cookie)).body,
  ).toContain(here);
  expect((await page("/auth/register", outsider.cookie)).body).toContain(
    'href="/auth/waitlist"',
  );
  // 使える招待は、これまでどおり同意と登録へ進む。
  expect((await registration(await invite(world))).headers.location).toMatch(
    /^\/auth\/legal/,
  );

  const guide = await page(`/auth/waitlist?world=${world}`);
  expect(guide.statusCode).toBe(200);
  expect(guide.body).toContain(
    `<a href="${form("shiomi")}" target="_blank" rel="noopener noreferrer">`,
  );
  expect(guide.body).not.toContain(form("other"));
  expect(guide.body).not.toMatch(/<(script|iframe|img)/);
  expect(guide.headers["referrer-policy"]).toBe("no-referrer");
  const list = (await page("/auth/waitlist")).body;
  expect(list).toContain(form("shiomi"));
  expect(list).toContain("別の&lt;街&gt;");
  const usage = await policy();
  expect(usage).toContain("潮見の街");
  expect(usage).toContain("別の&lt;街&gt;");
  expect(usage).toContain(legalVersion);
  expect(usage).not.toContain("docs.google.com");
  const catalog = async () =>
    (await auth.operations.catalog(admin.subject, undefined, world)).items[0]!
      .waitlist;
  expect(await catalog()).toBe(true);

  // 省略は設定を保ち、差し替え・非公開・停止はすぐに反映する。
  await configure(world, "潮見の街");
  expect((await page(`/auth/waitlist?world=${world}`)).statusCode).toBe(200);
  await configure(world, "潮見の街", form("next"));
  expect((await page(`/auth/waitlist?world=${world}`)).body).toContain(
    form("next"),
  );
  await configure(world, "潮見の街", undefined, false);
  expect((await page(`/auth/waitlist?world=${world}`)).statusCode).toBe(404);
  await configure(world, "潮見の街", null);
  expect(await catalog()).toBe(false);
  expect(await policy()).not.toContain("潮見の街");
  expect((await registration(full)).body).not.toContain("/auth/waitlist");
  for (const id of [world, "invalid"])
    expect((await page(`/auth/waitlist?world=${id}`)).statusCode).toBe(404);

  // 回答用以外のURLは保存できない。
  for (const url of [
    "http://docs.google.com/forms/d/e/shiomi/viewform",
    "https://docs.google.com/forms/d/shiomi/edit",
    "https://docs.google.com/forms/d/e/shiomi/viewanalytics",
    form("shiomi") + "?entry.1=value",
    "https://docs.google.com.example.com/forms/d/e/shiomi/viewform",
    "https://forms.gle/shiomi",
  ])
    expect(
      Operation.safeParse({
        operation: "worlds.configure",
        worldId: world,
        title: "潮見の街",
        description: "",
        published: true,
        accepting: false,
        waitlistUrl: url,
        reason: "test",
      }).success,
    ).toBe(false);
});

test("公開と参加受付を分け、非公開化後も参加者の参照と操作対象を保持する", async () => {
  const legacy = await legacyFixture(),
    person = await session("user");
  const cfg = {
    operation: "worlds.configure" as const,
    worldId: legacy.id,
    title: "公開用の村",
    description: "登録者向けの説明",
    published: true,
    accepting: false,
    reason: "公開設定の検証",
  };
  const initial = (
    await databases.postgres.query(
      "SELECT published,accepting FROM world_construction WHERE id=$1",
      [legacy.id],
    )
  ).rows[0];
  expect(initial).toEqual({ published: false, accepting: false });
  expect(
    (await auth.operations.catalog(person.subject)).items.find(
      (w) => w.id === legacy.id,
    ),
  ).toBeUndefined();
  await expect(
    auth.operations.execute(person.subject, randomUUID(), cfg),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  const req = randomUUID();
  // 一覧の提供は既定で無効、出現個体の倍率は既定で2、人物の死亡判定は既定で有効。省略した設定変更では保たれる。
  expect(await auth.operations.execute(legacy.subject, req, cfg)).toMatchObject(
    {
      playerList: false,
      instantNpcMultiplier: 2,
      deathJudgment: true,
      combatMode: "pve",
      respawnEnabled: true,
      deathCriteria: "",
      deathPlaceId: null,
      nonCombatAreas: [],
    },
  );
  const changed = {
    playerList: true,
    instantNpcMultiplier: 1,
    deathJudgment: false,
    combatMode: "pvp" as const,
    respawnEnabled: false,
    deathCriteria: "致命傷で死亡する",
    deathPlaceId: randomUUID(),
    nonCombatPlaceSeries: ["水車村"],
    nonCombatAreas: [
      {
        rootId: (await runtime.get(legacy.id)).root_ids[0]!,
        memberPlaceIds: [],
      },
    ],
  };
  expect(
    await auth.operations.execute(
      legacy.subject,
      randomUUID(),
      { ...cfg, ...changed },
      { players: access.players },
    ),
  ).toMatchObject(changed);
  for (const combatMode of ["pve", "pvp"] as const) {
    await auth.operations.execute(legacy.subject, randomUUID(), {
      ...cfg,
      combatMode,
    });
    expect(
      (await access.status(legacy.subject, legacy.id)).publication,
    ).toMatchObject({
      combatMode,
      nonCombatAreas: changed.nonCombatAreas,
      nonCombatPlaceSeries: changed.nonCombatPlaceSeries,
    });
    const list = await app.inject({
      url: "/api/catalog/worlds",
      headers: { cookie: person.cookie },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().items).toContainEqual(
      expect.objectContaining({ id: legacy.id, combatMode }),
    );
    const detail = await app.inject({
      url: `/api/catalog/worlds/${legacy.id}`,
      headers: { cookie: person.cookie },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).toMatchObject({ id: legacy.id, combatMode });
  }
  await expect(
    auth.operations.execute(
      legacy.subject,
      randomUUID(),
      {
        ...cfg,
        nonCombatAreas: [{ rootId: randomUUID(), memberPlaceIds: [] }],
      },
      { players: access.players },
    ),
  ).rejects.toMatchObject({ code: "PLACE_NOT_FOUND" });
  expect(
    await auth.operations.execute(legacy.subject, randomUUID(), cfg),
  ).toMatchObject(changed);
  expect(
    await auth.operations.execute(legacy.subject, randomUUID(), {
      ...cfg,
      deathPlaceId: null,
      nonCombatAreas: [],
    }),
  ).toMatchObject({ ...changed, deathPlaceId: null, nonCombatAreas: [] });
  expect(
    await auth.operations.execute(legacy.subject, randomUUID(), {
      ...cfg,
      nonCombatPlaceSeries: [],
    }),
  ).toMatchObject({ nonCombatPlaceSeries: [] });
  let catalog = await auth.operations.catalog(person.subject);
  expect(catalog.items.find((w) => w.id === legacy.id)).toMatchObject({
    title: cfg.title,
    description: cfg.description,
    canJoin: false,
  });
  expect(JSON.stringify(catalog)).not.toContain("初期世界の自由記述");
  await auth.operations.execute(legacy.subject, randomUUID(), {
    ...cfg,
    accepting: true,
  });
  expect(
    (await auth.operations.catalog(person.subject)).items.find(
      (w) => w.id === legacy.id,
    )?.canJoin,
  ).toBe(true);
  const preview = await auth.operations.legacyPreview(
    person.subject,
    legacy.token,
  );
  await auth.operations.execute(
    person.subject,
    randomUUID(),
    { operation: "account.claim", version: preview.version },
    { legacyToken: legacy.token },
  );
  await auth.operations.execute(legacy.subject, randomUUID(), {
    ...cfg,
    published: false,
  });
  catalog = await auth.operations.catalog(person.subject);
  expect(catalog.items.find((w) => w.id === legacy.id)).toMatchObject({
    canJoin: false,
    accepting: false,
  });
  const stranger = await session("user");
  expect(
    (await auth.operations.catalog(stranger.subject)).items.find(
      (w) => w.id === legacy.id,
    ),
  ).toBeUndefined();
  expect((await access.player(person.subject, legacy.id)).viewerId).toBe(
    (await runtime.get(legacy.id)).participant_id,
  );
  await auth.operations.execute(legacy.subject, req, cfg);
  expect(
    (
      await databases.postgres.query(
        "SELECT published FROM world_construction WHERE id=$1",
        [legacy.id],
      )
    ).rows[0].published,
  ).toBe(false);
});

test("期限付きのSP使用禁止は管理者だけが付与・解除できる", async () => {
  const scene = await fixture(),
    player = await session("user");
  await archivedParticipant(scene);
  const world = await runtime.get(scene.id);
  const graph = world.world_id!,
    actor = world.participant_id!,
    store = runtime.agent.store;
  await databases.postgres.query(
    "INSERT INTO world_subject(id,user_id) VALUES($1,$1) ON CONFLICT DO NOTHING",
    [player.subject],
  );
  await databases.postgres.query(
    "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
    [player.subject, scene.id, actor],
  );

  const script = randomUUID(),
    relation = randomUUID(),
    until = Date.now() + 3_600_000;
  const change: Change = {
    ...empty(),
    nodes: [{ id: script, kind: "script", text: "SP使用禁止" }],
    edges: [
      {
        id: relation,
        kind: "status",
        role: "content",
        source: actor,
        target: script,
        text: "system:sp-use-prohibited",
        period: { from: 0, until },
      },
    ],
  };
  const commitAsPlayer = async (changes: Change) => {
    const commitId = randomUUID();
    return store.commit(
      await store.claim(graph, commitId),
      store.context(graph),
      { commitId, at: Date.now(), changes, playerAction: true },
      true,
    );
  };
  const edit = (
    cookie: string,
    changes: Change,
    dependencies: { key: string; version: number }[] = [],
  ) =>
    app.inject({
      method: "POST",
      url: "/api/operations",
      headers: headers(cookie),
      payload: {
        requestId: randomUUID(),
        command: {
          operation: "worlds.edit",
          worldId: scene.id,
          at: 0,
          dependencies,
          changes,
          reason: "SP使用禁止を管理する",
        },
      },
    });

  await expect(commitAsPlayer(change)).rejects.toThrow(/SP使用禁止/);
  const denied = await edit(player.cookie, change);
  expect(denied.statusCode).toBe(403);
  expect(denied.json()).toMatchObject({ code: "ADMIN_REQUIRED" });
  const noExpiry = await edit(scene.cookie, {
    ...change,
    edges: [{ ...change.edges[0]!, period: { from: 0 } }],
  });
  expect(noExpiry.statusCode).toBe(409);
  expect(noExpiry.json()).toMatchObject({ code: "WORLD_CHANGED" });

  const granted = await edit(scene.cookie, change);
  expect(granted.statusCode).toBe(200);
  const context = store.context(graph);
  expect(await context.edge(relation)).toMatchObject({ period: { until } });

  const end = { ...empty(), endEdges: [relation] };
  await expect(commitAsPlayer(end)).rejects.toThrow(/SP使用禁止/);
  expect((await edit(scene.cookie, end, context.dependencies)).statusCode).toBe(
    200,
  );
  expect(
    (await store.context(graph).edge(relation))?.period.until,
  ).toBeLessThan(until);
});

test("自由記述のプリセットを版付きで編集し、本文は管理者以外へ返さない", async () => {
  const admin = await session(),
    person = await session("user"),
    presetId = randomUUID();
  const input = {
    operation: "presets.put" as const,
    presetId,
    title: "森を渡る人",
    description: "森の暮らしを知る立場",
    settings: "生成に渡す非公開の設定",
    expectedVersion: 0,
    reason: "設定の検証",
  };
  await expect(
    auth.operations.execute(person.subject, randomUUID(), input),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  const req = randomUUID();
  expect(await auth.operations.execute(admin.subject, req, input)).toEqual({
    id: presetId,
    version: 1,
  });
  const read = await app.inject({
    url: "/api/catalog/presets",
    headers: headers(person.cookie),
  });
  expect(read.statusCode).toBe(200);
  expect(
    read.json().items.find((p: { id: string }) => p.id === presetId),
  ).toEqual({
    id: presetId,
    title: input.title,
    description: input.description,
    version: 1,
  });
  expect(read.body).not.toContain(input.settings);
  expect(
    JSON.stringify(
      await auth.operations.execute(admin.subject, randomUUID(), {
        operation: "presets.list",
      }),
    ),
  ).toContain(input.settings);
  expect(
    await auth.operations.execute(admin.subject, randomUUID(), {
      ...input,
      settings: "編集後の設定",
      expectedVersion: 1,
    }),
  ).toEqual({ id: presetId, version: 2 });
  await expect(
    auth.operations.execute(admin.subject, randomUUID(), {
      ...input,
      expectedVersion: 1,
    }),
  ).rejects.toMatchObject({ code: "PRESET_CHANGED" });
  expect(await auth.operations.execute(admin.subject, req, input)).toEqual({
    id: presetId,
    version: 1,
  });
  expect(
    (
      await databases.postgres.query(
        "SELECT version FROM player_preset WHERE id=$1",
        [presetId],
      )
    ).rows[0].version,
  ).toBe(2);
  expect(
    JSON.stringify(
      (
        await databases.postgres.query(
          "SELECT details FROM operation_audit WHERE actor_id=$1",
          [admin.subject],
        )
      ).rows,
    ),
  ).not.toContain(input.settings);
});

test("世界別の招待を登録済みの本人に追加し、同時要求でも1人分だけ受け付ける", async () => {
  const a = await fixture(),
    b = await legacyFixture();
  await access.command(a.subject, a.id, {
    requestId: randomUUID(),
    command: "finish",
  });
  const configure = (world: typeof a, freePlayerLimit?: number) =>
    auth.operations.execute(world.subject, randomUUID(), {
      operation: "worlds.configure",
      worldId: world.id,
      title: "参加受付中",
      description: "",
      published: true,
      accepting: true,
      ...(freePlayerLimit === undefined ? {} : { freePlayerLimit }),
      reason: "世界別の招待を検証",
    });
  for (const world of [a, b])
    expect(await configure(world)).toMatchObject({ freePlayerLimit: 1 });
  const player = await auth.person("user"),
    returning = await auth.person("user");
  subjects.push(player.id, returning.id);
  await databases.postgres.query(
    "UPDATE operation_state SET bootstrapped=true",
  );
  await databases.postgres.query("DELETE FROM app_user WHERE id=$1", [
    player.id,
  ]);
  const redeem = (invitation: string) =>
    auth.operations.execute(player.id, randomUUID(), {
      operation: "account.register",
      invitation,
    });
  const join = (worldId: string, requestId = randomUUID()) =>
    app.inject({
      method: "POST",
      url: "/api/operations",
      headers: headers(player.cookie),
      payload: {
        requestId,
        command: {
          operation: "worlds.join",
          worldId,
          character: "世界に暮らす人物",
        },
      },
    });
  await redeem(await auth.worldInvite(a.subject, a.id));
  const wrong = await join(b.id);
  expect(wrong.json().code).toBe("WORLD_INVITATION_REQUIRED");
  const device = async () => {
    const secret = createHash("sha256").update(randomUUID()).digest("hex");
    return access.devices.begin(randomUUID(), b.id, secret, "世界に暮らす人物");
  };
  const pairing = await device();
  await expect(
    access.devices.approve(player.id, pairing.userCode, { character: true }),
  ).rejects.toMatchObject({ code: "WORLD_INVITATION_REQUIRED" });
  expect(await access.players.list(player.id, b.id)).toMatchObject({
    items: [],
  });
  expect(
    (
      await databases.postgres.query(
        "SELECT 1 FROM world_operation WHERE request->>'worldId'=$1 AND request->>'phase'='participant'",
        [(await runtime.get(b.id)).world_id],
      )
    ).rowCount,
  ).toBe(1); // Bには移行前の人物の生成記録だけがある。
  const invitation = await auth.worldInvite(b.subject, b.id);
  await Promise.all([redeem(invitation), redeem(invitation)]);
  await redeem(await auth.worldInvite(b.subject, b.id));
  expect(
    (
      await databases.postgres.query(
        "SELECT count(*)::int AS uses FROM invite_use WHERE user_id=$1",
        [player.id],
      )
    ).rows[0].uses,
  ).toBe(2);
  await access.devices.approve(player.id, pairing.userCode, {
    character: true,
  });
  const pair = await Promise.all([join(b.id), join(b.id)]);
  expect(pair.map((response) => response.statusCode).sort()).toEqual([
    200, 409,
  ]);
  expect(
    pair.find((response) => response.statusCode === 409)!.json().code,
  ).toBe("PLAYER_LIMIT_REACHED");
  expect((await access.players.list(player.id, b.id)).items).toHaveLength(1);
  expect((await join(a.id)).statusCode).toBe(200);

  await databases.postgres.query(
    "UPDATE world_subject SET user_id=$1 WHERE id=$2",
    [returning.id, b.legacyId],
  );
  const old = (await access.players.list(returning.id, b.id)).items[0]!;
  expect(old.actorId).toBeTruthy();
  await access.devices.approve(returning.id, (await device()).userCode, {
    actorId: old.actorId!,
  });
  expect(
    (
      await auth.operations.catalog(
        returning.id,
        undefined,
        a.id,
        access.players,
      )
    ).items[0]?.joinBlock,
  ).toBe("WORLD_INVITATION_REQUIRED");
  expect(
    (
      await auth.operations.catalog(
        returning.id,
        undefined,
        b.id,
        access.players,
      )
    ).items[0]?.joinBlock,
  ).toBe("PLAYER_LIMIT_REACHED");
  expect(await configure(b, 2)).toMatchObject({ freePlayerLimit: 2 });
  expect(await configure(b)).toMatchObject({ freePlayerLimit: 2 });
  await access.players.tick(
    pair.find((response) => response.statusCode === 200)!.json().result.id,
  );
  expect((await join(b.id)).statusCode).toBe(200);
  expect((await join(b.id)).json().code).toBe("PLAYER_LIMIT_REACHED");
  expect((await join(a.id)).json().code).toBe("PLAYER_LIMIT_REACHED");
  expect(await configure(b, 0)).toMatchObject({ freePlayerLimit: 0 });
  await access.devices.approve(returning.id, (await device()).userCode, {
    actorId: old.actorId!,
  });
  expect((await join(b.id)).json().code).toBe("PLAYER_LIMIT_REACHED");
  await configure(b, 1);
  const graph = (await runtime.get(b.id)).world_id!;
  const store = runtime.agent.store;
  const now = Date.now(),
    commitId = randomUUID(),
    changes = empty();
  recordPermanentDeath(changes, old.actorId!, now);
  await store.commit(await store.claim(graph, commitId), store.context(graph), {
    commitId,
    at: now,
    changes,
  });
  expect(
    (
      await auth.operations.catalog(
        returning.id,
        undefined,
        b.id,
        access.players,
      )
    ).items[0]?.canJoin,
  ).toBe(true);
  expect(
    (await access.players.list(returning.id, b.id)).items[0]?.actorId,
  ).toBe(old.actorId);
});

test("2人の参加要求から別の人物を生成し、他人の操作対象とシーンを拒否する", async () => {
  const scene = await fixture(),
    one = await session("user"),
    two = await session("user"),
    presetId = randomUUID();
  await access.command(scene.subject, scene.id, {
    requestId: randomUUID(),
    command: "finish",
  });
  await auth.operations.execute(scene.subject, randomUUID(), {
    operation: "worlds.configure",
    worldId: scene.id,
    title: "共有の世界",
    description: "参加用",
    published: true,
    accepting: true,
    reason: "検証",
  });
  await auth.operations.execute(scene.subject, randomUUID(), {
    operation: "presets.put",
    presetId,
    title: "この地で暮らす人",
    description: "世界に合わせた立場",
    settings: "この世界の事情と両立する役割と所属を持つ。",
    expectedVersion: 0,
    reason: "検証",
  });
  const join = async (cookie: string, requestId: string, presetVersion = 1) =>
    app.inject({
      method: "POST",
      url: "/api/operations",
      headers: headers(cookie),
      payload: {
        requestId,
        command: {
          operation: "worlds.join",
          worldId: scene.id,
          presetId,
          presetVersion,
        },
      },
    });
  const id1 = randomUUID(),
    id2 = randomUUID();
  for (const [published, accepting, status] of [
    [false, true, 404],
    [true, false, 409],
  ] as const) {
    await auth.operations.execute(scene.subject, randomUUID(), {
      operation: "worlds.configure",
      worldId: scene.id,
      title: "共有の世界",
      description: "参加用",
      published,
      accepting,
      reason: "受付条件の検証",
    });
    expect((await join(one.cookie, randomUUID())).statusCode).toBe(status);
  }
  await auth.operations.execute(scene.subject, randomUUID(), {
    operation: "worlds.configure",
    worldId: scene.id,
    title: "共有の世界",
    description: "参加用",
    published: true,
    accepting: true,
    reason: "受付再開",
  });
  const startingItems = [
    { label: "架空の硬貨", count: 100000, seriesId: randomUUID() },
  ];
  const configure = (items?: typeof startingItems) =>
    auth.operations.execute(scene.subject, randomUUID(), {
      operation: "worlds.configure",
      worldId: scene.id,
      title: "共有の世界",
      description: "参加用",
      published: true,
      accepting: true,
      ...(items && { startingItems: items }),
      reason: "参加時の物品",
    });
  expect(await configure(startingItems)).toMatchObject({ startingItems });
  // 省略すると現在の設定を保つ。
  expect(await configure()).toMatchObject({ startingItems });
  const denied = await join(one.cookie, randomUUID());
  expect(denied.statusCode).toBe(403);
  expect(denied.json().code).toBe("WORLD_INVITATION_REQUIRED");
  const invitation = await auth.worldInvite(scene.subject, scene.id, 2);
  for (const person of [one, two])
    await auth.operations.execute(person.subject, randomUUID(), {
      operation: "account.register",
      invitation,
    });
  expect((await join(one.cookie, randomUUID(), 2)).statusCode).toBe(409);
  const repeated = await Promise.all([
    join(one.cookie, id1),
    join(one.cookie, id1),
  ]);
  expect(repeated.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(repeated[0]!.json()).toEqual(repeated[1]!.json());
  const full = await join(one.cookie, randomUUID());
  expect(full.statusCode).toBe(409);
  expect(full.json().code).toBe("PLAYER_LIMIT_REACHED");
  const joinRequest = (
    await databases.postgres.query(
      "SELECT o.request FROM world_join j JOIN world_operation o ON o.id=j.operation_id WHERE j.id=$1",
      [id1],
    )
  ).rows[0].request;
  expect(joinRequest.startingItems).toEqual(startingItems);
  const participantCriteria = {
    creation: "世界外からの招来は認めない",
    skill: "防御技能には使用条件が必要",
  };
  const policy = (await auth.operations.execute(
    scene.subject,
    randomUUID(),
    {
      operation: "creationPolicy.put",
      worldId: scene.id,
      criteria: participantCriteria.creation,
      skillCriteria: participantCriteria.skill,
      reason: "参加ごとの生成基準を確認",
    },
    { players: access.players },
  )) as { defaultCriteria: string; defaultSkillCriteria: string };
  expect(joinRequest.participantCriteria).toEqual({
    creation: policy.defaultCriteria,
    skill: policy.defaultSkillCriteria,
  });
  const oldSettings = joinRequest.actionText;
  await auth.operations.execute(scene.subject, randomUUID(), {
    operation: "presets.put",
    presetId,
    title: "この地で暮らす人",
    description: "編集後",
    settings: "変更後の役割設定",
    expectedVersion: 1,
    reason: "版の保持を検証",
  });
  expect((await join(two.cookie, id2, 2)).statusCode).toBe(200);
  expect(
    (
      await databases.postgres.query(
        "SELECT o.request FROM world_join j JOIN world_operation o ON o.id=j.operation_id WHERE j.id=$1",
        [id1],
      )
    ).rows[0].request.actionText,
  ).toBe(oldSettings);
  expect(
    (await access.players.list(one.subject, scene.id)).items[0],
  ).toMatchObject({ id: id1, actorId: null, state: "joining" });
  await access.players.tick(id1);
  // 初回の候補を差し戻し、次の候補だけがグラフに残ることを確認する。
  const transport = model.transport;
  let firstCandidate: string | undefined;
  const review = vi
    .spyOn(model, "transport")
    .mockImplementation(async (url, options) => {
      const result = await transport(url, options);
      if (String(url).endsWith(":countTokens")) return result;
      const { messages } = fixtureBody(options);
      const input = JSON.parse(messages[1].content);
      const request = input.commitReview?.request ?? input.request;
      expect(request.participantCriteria).toEqual(participantCriteria);
      if (!input.commitReview) return result;
      expect(input.commitReview.evidence[0]).not.toHaveProperty(
        "responseSchema",
      );
      expect(request.startingItems).toEqual(startingItems);
      expect(messages[0].content).toContain(
        "付与結果の確認を求めずに候補の変更を評価します",
      );
      if (firstCandidate) return result;
      firstCandidate = input.commitReview.candidate.newParticipantId;
      const data = await result.json();
      data.choices[0].message.content = JSON.stringify({
        type: "revise",
        reason: "来歴だけに基づく効力を除いてください",
      });
      return Response.json(data);
    });
  try {
    await access.players.tick(id2);
  } finally {
    review.mockRestore();
  }
  expect(firstCandidate).toBeDefined();
  expect(
    await runtime.agent.store
      .context((await runtime.get(scene.id)).world_id!)
      .node(firstCandidate!),
  ).toBeUndefined();
  const a = (await access.players.list(one.subject, scene.id)).items[0]!
      .actorId!,
    b = (await access.players.list(two.subject, scene.id)).items[0]!.actorId!;
  expect(a).not.toBe(b);
  const own = await app.inject({
    url: `/api/worlds/${scene.id}/players/${id1}`,
    headers: headers(one.cookie),
  });
  expect(own.json().player.actorId).toBe(a);
  expect(
    (
      await app.inject({
        url: `/api/worlds/${scene.id}/players/${id2}`,
        headers: headers(one.cookie),
      })
    ).json().player,
  ).toBeNull();
  expect((await runtime.get(scene.id)).participant_id).toBeNull();
  expect((await access.player(one.subject, scene.id)).viewerId).toBe(a);
  expect((await access.player(two.subject, scene.id)).viewerId).toBe(b);
  expect(
    (
      await app.inject({
        url: `/api/worlds/${scene.id}/play?actorId=${b}`,
        headers: headers(one.cookie),
      })
    ).statusCode,
  ).toBe(404);
  await access.botCommand(
    one.subject,
    scene.id,
    { requestId: randomUUID(), command: "start" },
    a,
  );
  await access.botCommand(
    two.subject,
    scene.id,
    { requestId: randomUUID(), command: "start" },
    b,
  );
  const x = await access.botStatus(one.subject, scene.id, a),
    y = await access.botStatus(two.subject, scene.id, b);
  expect(x.sceneId).not.toBe(y.sceneId);
  expect((await access.botStatus(one.subject, scene.id, a)).sceneId).toBe(
    x.sceneId,
  );
  expect((await access.botStatus(two.subject, scene.id, b)).sceneId).toBe(
    y.sceneId,
  );
  await expect(
    runtime.agent.intent(
      (await runtime.get(scene.id)).world_id!,
      b,
      0,
      randomUUID(),
    ),
  ).rejects.toThrow("本人の入力");
  const id3 = randomUUID();
  await auth.operations.execute(scene.subject, randomUUID(), {
    operation: "users.role",
    userId: one.subject,
    role: "admin",
    reason: "管理アカウントの複数作成を検証",
  });
  expect((await join(one.cookie, id3, 2)).statusCode).toBe(200);
  const original = runtime.agent.run.bind(runtime.agent);
  const calls = vi.spyOn(runtime.agent.model, "complete");
  vi.spyOn(runtime.agent, "run").mockImplementationOnce(async (id) => {
    await original(id);
    throw new Error("世界確定後に停止");
  });
  try {
    await expect(access.players.tick(id3)).rejects.toThrow("世界確定後に停止");
    const operation = (
      await databases.postgres.query(
        "SELECT o.result FROM world_join j JOIN world_operation o ON o.id=j.operation_id WHERE j.id=$1",
        [id3],
      )
    ).rows[0].result;
    await expect(
      runtime.agent.intent(
        (await runtime.get(scene.id)).world_id!,
        operation.newParticipantId,
        0,
        randomUUID(),
      ),
    ).rejects.toThrow("本人の入力");
    const count = calls.mock.calls.length;
    await expect(
      auth.operations.execute(
        two.subject,
        randomUUID(),
        { operation: "worlds.resumeJoin", joinId: id3 },
        { players: access.players },
      ),
    ).rejects.toMatchObject({ code: "JOIN_NOT_FOUND" });
    await auth.operations.execute(
      one.subject,
      randomUUID(),
      { operation: "worlds.resumeJoin", joinId: id3 },
      { players: access.players },
    );
    await access.players.tick(id3);
    expect(calls.mock.calls.length).toBe(count);
    expect(
      (await access.players.list(one.subject, scene.id)).items.find(
        (p) => p.id === id3,
      ),
    ).toMatchObject({ actorId: operation.newParticipantId, state: "ready" });
    // 完了済みの参加要求への再開は、IDの指定を求めず、再開が不要なことを伝える。
    await expect(
      auth.operations.execute(
        one.subject,
        randomUUID(),
        { operation: "worlds.resumeJoin", joinId: id3 },
        { players: access.players },
      ),
    ).rejects.toMatchObject({
      code: "STATE_CONFLICT",
      message: "人物の作成は完了しています。再開は不要です",
    });
    await expect(access.player(one.subject, scene.id)).rejects.toMatchObject({
      code: "ACTOR_REQUIRED",
    });
    expect((await access.player(one.subject, scene.id, a)).viewerId).toBe(a);
    expect((await access.botStatus(one.subject, scene.id, a)).sceneId).toBe(
      x.sceneId,
    );
    await databases.postgres.query(
      "UPDATE world_join SET hidden_from_selection=true WHERE id=$1",
      [id1],
    );
    expect(
      (await access.players.list(one.subject, scene.id)).items.map((p) => p.id),
    ).toEqual([id3]);
    expect((await access.player(one.subject, scene.id)).viewerId).toBe(
      operation.newParticipantId,
    );
    expect(
      (await access.players.list(one.subject, scene.id, undefined, id1))
        .items[0],
    ).toMatchObject({ actorId: a, state: "ready" });
    expect((await access.botStatus(one.subject, scene.id, a)).sceneId).toBe(
      x.sceneId,
    );
    await auth.operations.execute(scene.subject, randomUUID(), {
      operation: "worlds.configure",
      worldId: scene.id,
      title: "共有の世界",
      description: "参加用",
      published: false,
      accepting: false,
      reason: "非公開後の継続検証",
    });
    const catalog = await app.inject({
      url: `/api/catalog/worlds/${scene.id}`,
      headers: headers(one.cookie),
    });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().canJoin).toBe(false);
    expect((await access.player(one.subject, scene.id, a)).viewerId).toBe(a);
  } finally {
    vi.restoreAllMocks();
  }
});

test("Oryの主体・世界の操作権・同一オリジンを確認し、要求を同時保存して再送する", async () => {
  const scene = await fixture();
  const missing = await app.inject({
    method: "POST",
    url: "/api/worlds",
    headers: headers(scene.cookie),
    payload: { requestId: randomUUID(), prompt: "予算未指定" },
  });
  expect(missing.statusCode).toBe(400);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: headers(scene.cookie),
        payload: { requestId: randomUUID(), command: "join" },
      })
    ).statusCode,
  ).toBe(400);
  expect((await runtime.get(scene.id)).participant_id).toBeNull();
  const duplicate = await app.inject({
    method: "POST",
    url: "/api/worlds",
    headers: headers(scene.cookie),
    payload: {
      requestId: scene.requestId,
      prompt: "初期世界の自由記述",
      budgetUsd: 100,
    },
  });
  expect(duplicate.json()).toEqual(scene.created);
  expect(
    (await app.inject({ url: `/api/worlds/${scene.id}` })).statusCode,
  ).toBe(401);
  const other = await session("user");
  expect(
    (
      await app.inject({
        url: `/api/worlds/${scene.id}`,
        headers: headers(other.cookie),
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: { cookie: scene.cookie },
        payload: { requestId: randomUUID(), command: "finish" },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: { ...headers(scene.cookie), origin: "https://other.invalid" },
        payload: { requestId: randomUUID(), command: "finish" },
      })
    ).statusCode,
  ).toBe(403);
  const input = {
    requestId: randomUUID(),
    command: "advance",
    duration: WORLD_DAY_MS,
  };
  for (const duration of [0, WORLD_DAY_MS - 1, WORLD_DAY_MS * 1.5])
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/worlds/${scene.id}/commands`,
          headers: headers(scene.cookie),
          payload: { ...input, duration },
        })
      ).statusCode,
    ).toBe(400);
  expect((await runtime.get(scene.id)).state).toBe("ready");
  const results = await Promise.all(
    [1, 2].map(() =>
      app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: headers(scene.cookie),
        payload: input,
      }),
    ),
  );
  expect(results.map((reply) => reply.statusCode)).toEqual([202, 202]);
  expect(results[0]!.json()).toEqual(results[1]!.json());
  expect((await runtime.get(scene.id)).target).toBe(WORLD_DAY_MS);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: headers(scene.cookie),
        payload: { ...input, duration: WORLD_DAY_MS * 2 },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${scene.id}/commands`,
        headers: headers(scene.cookie),
        payload: { requestId: randomUUID(), command: "finish" },
      })
    ).statusCode,
  ).toBe(409);
  const jobs = await databases.postgres.query(
    "SELECT id FROM pgboss.job WHERE name=$1 AND data->>'id'=$2",
    [queueName, scene.id],
  );
  expect(jobs.rowCount).toBe(2);
});

test("管理記録と村民の知識を分離し、全件を省略せずページで取得する", async () => {
  const scene = await fixture();
  const initial = await app.inject({
    url: `/api/worlds/${scene.id}/records`,
    headers: headers(scene.cookie),
  });
  expect(initial.json().items).toEqual([
    expect.objectContaining({ id: "initial", summary: "管理者向けの初期記録" }),
  ]);
  await archivedParticipant(scene);
  const row = await runtime.get(scene.id),
    store = runtime.agent.store;
  const adminCursor = (
    await access.events(scene.subject, scene.id, "admin", "0")
  )[0]!.id;
  expect(
    (
      await app.inject({
        url: `/api/worlds/${scene.id}/events?role=player&after=${adminCursor}`,
        headers: headers(scene.cookie),
      })
    ).statusCode,
  ).toBe(409);
  await store.commit(
    await store.claim(row.world_id!, randomUUID()),
    store.context(row.world_id!),
    {
      commitId: randomUUID(),
      at: 0,
      changes: {
        ...empty(),
        edges: Array.from({ length: 55 }, (_, index) => ({
          id: randomUUID(),
          kind: "see",
          source: row.participant_id!,
          target: row.root_ids[0]!,
          text: `追加の知覚 ${index}`,
          period: { from: 0 },
        })),
      },
    },
  );
  let before: string | undefined;
  let newer: string | undefined;
  let firstIds: string[] = [];
  const records: { id: string; text: string }[] = [];
  do {
    const reply = await app.inject({
      url: `/api/worlds/${scene.id}/knowledge${before ? `?before=${before}` : ""}`,
      headers: headers(scene.cookie),
    });
    expect(reply.statusCode).toBe(200);
    for (const secret of ["PRIVATE_", "試遊主体だけが得た情報", "管理者向け"])
      expect(reply.body).not.toContain(secret);
    const page = reply.json();
    if (!before) firstIds = page.items.map((item: { id: string }) => item.id);
    else newer = page.previous;
    expect(page.items.length).toBeLessThanOrEqual(50);
    records.push(...page.items);
    before = page.next;
  } while (before);
  expect(records).toHaveLength(56);
  expect(records.map((item) => item.text)).toContain(
    "自分で見た風景。川へ向かう人を見かけた。",
  );
  expect(new Set(records.map((item) => item.id)).size).toBe(56);
  const reverse = (
    await app.inject({
      url: `/api/worlds/${scene.id}/knowledge?after=${newer}`,
      headers: headers(scene.cookie),
    })
  ).json();
  expect(reverse.items.map((item: { id: string }) => item.id)).toEqual(
    firstIds,
  );
  expect(reverse.previous).toBeNull();
  const beforeReads = (
    await store
      .context(row.world_id!)
      .history(row.participant_id!, "see", "out", 0)
  ).length;
  await app.inject({
    url: `/api/worlds/${scene.id}/knowledge`,
    headers: headers(scene.cookie),
  });
  expect(
    (
      await store
        .context(row.world_id!)
        .history(row.participant_id!, "see", "out", 0)
    ).length,
  ).toBe(beforeReads);
  // 桁数の境界をまたぐIDで、文字列順ではなく数値順に並ぶことを確かめる
  const operations = Array.from({ length: 120 }, () => randomUUID());
  await databases.postgres.query(
    "INSERT INTO world_operation(id,run_id,commit_id,request,system_prompt) SELECT id,$2,gen_random_uuid(),$3,'' FROM unnest($1::uuid[]) id",
    [operations, scene.id, { worldId: row.world_id }],
  );
  const logIds = (
    await databases.postgres.query<{ id: string }>(
      `INSERT INTO construction_log(id,construction_id,operation_id,at,result)
       SELECT base+n-60,$2,o.id,0,$3 FROM unnest($1::uuid[]) WITH ORDINALITY o(id,n),
         (SELECT power(10,length(coalesce(max(id),0)::text)+2)::bigint AS base FROM construction_log) b
       RETURNING id::text`,
      [
        operations,
        scene.id,
        { summary: "追加の構築記録", changes: { nodes: [], edges: [] } },
      ],
    )
  ).rows
    .map((item) => item.id)
    .sort((a, b) => Number(b) - Number(a));
  const logs: string[] = [],
    pages: { items: { id: string }[]; previous: string | null }[] = [];
  let cursor: string | undefined;
  do {
    const page = (
      await app.inject({
        url: `/api/worlds/${scene.id}/records${cursor ? `?before=${cursor}` : ""}`,
        headers: headers(scene.cookie),
      })
    ).json();
    pages.push(page);
    logs.push(...page.items.map((item: { id: string }) => item.id));
    cursor = page.next;
  } while (cursor);
  expect(logs.slice(0, 120)).toEqual(logIds);
  expect(new Set(logs).size).toBe(logs.length);
  expect(
    (
      await app.inject({
        url: `/api/worlds/${scene.id}/records?after=${pages[1]!.previous}`,
        headers: headers(scene.cookie),
      })
    )
      .json()
      .items.map((item: { id: string }) => item.id),
  ).toEqual(logIds.slice(0, 50));
});

test("SSEを保存済みIDから再送し、他の世界のcursorと権限失効を拒否する", async () => {
  const scene = await fixture(),
    other = await fixture();
  const first = (await access.events(scene.subject, scene.id, "admin", "0"))[0]!
    .id;
  const foreign = (
    await access.events(other.subject, other.id, "admin", "0")
  )[0]!.id;
  expect(
    (
      await fetch(
        `${address}/api/worlds/${scene.id}/events?role=admin&after=${foreign}`,
        { headers: { cookie: scene.cookie } },
      )
    ).status,
  ).toBe(409);
  const controller = new AbortController();
  const response = await fetch(
    `${address}/api/worlds/${scene.id}/events?role=admin`,
    {
      headers: { cookie: scene.cookie, "Last-Event-ID": first },
      signal: controller.signal,
    },
  );
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let received = "";
  try {
    while (!received.includes("event: update"))
      received += new TextDecoder().decode((await reader.read()).value);
    expect(received).not.toContain(`id: ${first}\n`);
    expect(received).not.toContain("PRIVATE_");
    auth.logout(scene.cookie);
    while (!(await reader.read()).done) {
      /* Wait for the authorized stream to close. */
    }
    expect(
      (
        await app.inject({
          url: `/api/worlds/${scene.id}`,
          headers: headers(scene.cookie),
        })
      ).statusCode,
    ).toBe(401);
  } finally {
    controller.abort();
    await reader.cancel();
  }
});

test("他者による世界確定を本人の受容に限って通知し、二重DB間の停止から配信だけを回復する", async () => {
  const scene = await fixture(),
    row = await runtime.get(scene.id);
  const actor = row.actor_id!,
    store = runtime.agent.store;
  await databases.postgres.query(
    "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
    [scene.subject, scene.id, actor],
  );
  const before = (await access.cursor(scene.subject, scene.id, "player"))
    .cursor;
  const secret = randomUUID();
  const commit = async (changes: unknown) =>
    store.commit(
      await store.claim(row.world_id!, randomUUID()),
      store.context(row.world_id!),
      { commitId: randomUUID(), at: 0, changes },
    );
  await commit({
    ...empty(),
    nodes: [{ id: secret, kind: "existence", text: "PRIVATE_UNOBSERVED" }],
  });
  expect(
    await access.events(scene.subject, scene.id, "player", before),
  ).toEqual([]);
  const receipt = await commit({
    ...empty(),
    edges: [
      {
        id: randomUUID(),
        kind: "see",
        source: actor,
        target: secret,
        text: "他者の働きかけで灯りが見えた",
        period: { from: 0 },
      },
    ],
  });
  // An older receipt is migrated only on first delivery access to its world.
  await databases.graph.executeQuery(
    "MATCH(r:WorldReceipt {worldId:$worldId,commitId:$commitId}) REMOVE r.pendingDelivery",
    { worldId: row.world_id!, commitId: receipt.commitId },
  );
  await databases.graph.executeQuery(
    "MATCH(g:WorldGuard {worldId:$worldId,key:'delivery:initialized'}) DELETE g",
    { worldId: row.world_id! },
  );
  const acknowledge = vi
    .spyOn(store, "ackReceipt")
    .mockRejectedValueOnce(new Error("通知保存後に停止"));
  try {
    await expect(
      access.events(scene.subject, scene.id, "player", before),
    ).rejects.toThrow("通知保存後に停止");
    const restarted = new WorldAccess(runtime);
    const events = await restarted.events(
      scene.subject,
      scene.id,
      "player",
      before,
    );
    expect(events).toHaveLength(1);
    expect(
      await restarted.events(scene.subject, scene.id, "player", before),
    ).toEqual(events);
    expect(
      await restarted.events(scene.subject, scene.id, "player", events[0]!.id),
    ).toEqual([]);
    expect(JSON.stringify(events)).not.toContain("PRIVATE_");
    expect(await store.receipt(row.world_id!, receipt.commitId)).toEqual(
      receipt,
    );
    expect(
      (
        await store.context(row.world_id!).history(actor, "see", "out", 0)
      ).filter((e) => e.target === secret),
    ).toHaveLength(1);
    expect(await store.pendingReceipts(row.world_id!)).toEqual([]);
  } finally {
    acknowledge.mockRestore();
  }
});

test("同じ世界の同時通知はコミット順に採番し、取得済みcursorの後へ遅い通知を残す", async () => {
  const scene = await fixture();
  await access.cursor(scene.subject, scene.id, "admin");
  const first = await databases.postgres.connect(),
    second = await databases.postgres.connect();
  const sql =
    "INSERT INTO world_event(subject_id,construction_id,role,event_key) VALUES($1,$2,'admin',$3) RETURNING id::text";
  try {
    await first.query("BEGIN");
    await second.query("BEGIN");
    const pid = (await second.query("SELECT pg_backend_pid() AS id")).rows[0]
      .id;
    await first.query(sql, [scene.subject, scene.id, randomUUID()]);
    const blocked = second.query(sql, [scene.subject, scene.id, randomUUID()]);
    await vi.waitFor(async () =>
      expect(
        (
          await databases.postgres.query(
            "SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND NOT granted",
            [pid],
          )
        ).rowCount,
      ).toBe(1),
    );
    await first.query(sql, [scene.subject, scene.id, randomUUID()]);
    await first.query("COMMIT");
    const late = (await blocked).rows[0].id;
    const cursor = (await access.cursor(scene.subject, scene.id, "admin"))
      .cursor;
    await second.query("COMMIT");
    expect(BigInt(late)).toBeGreaterThan(BigInt(cursor));
    expect(
      await access.events(scene.subject, scene.id, "admin", cursor),
    ).toEqual([{ id: late }]);
  } finally {
    await first.query("ROLLBACK");
    await second.query("ROLLBACK");
    first.release();
    second.release();
  }
});

test("旧書込は移行先を示し、新しい手番だけで発言を受け付ける", async () => {
  const scene = await fixture();
  await archivedParticipant(scene);
  const actor = (await runtime.get(scene.id)).participant_id!;
  const input = { requestId: randomUUID(), actionText: "近くの人に挨拶する" };
  const post = (cookie: string, suffix: string, payload: object) =>
    app.inject({
      method: "POST",
      url: `/api/worlds/${scene.id}/${suffix}`,
      headers: headers(cookie),
      payload,
    });
  expect(
    (await post(scene.cookie, "actions", { ...input, actorId: randomUUID() }))
      .statusCode,
  ).toBe(400);
  const retired = await post(scene.cookie, "actions", input);
  expect(retired.statusCode).toBe(409);
  expect(retired.json()).toMatchObject({ code: "PLAY_API_CHANGED" });
  expect(JSON.stringify(retired.json())).toContain("/session");
  const other = await session();
  expect((await post(other.cookie, "actions", input)).statusCode).toBe(404);
  expect((await runtime.get(scene.id)).agenda).toEqual([]);
  const started = await post(scene.cookie, "session", {
    requestId: randomUUID(),
    command: "start",
  });
  expect(started.statusCode).toBe(200);
  const speech = {
    requestId: randomUUID(),
    command: "say",
    text: input.actionText,
  };
  const accepted = await Promise.all(
    [1, 2].map(() => post(scene.cookie, "session", speech)),
  );
  expect(accepted.map((r) => r.statusCode)).toEqual([200, 200]);
  expect(accepted[0]!.json()).toEqual(accepted[1]!.json());
  expect(
    (await access.botStatus(scene.subject, scene.id, actor)).callsUsed,
  ).toBe(1);
  // 拒否の応答は、現在の手番で使った通常枠の数を返す。拒否では枠が増えない。
  const refused = await post(scene.cookie, "session", {
    ...speech,
    text: "別の内容",
  });
  expect(refused.statusCode).toBe(409);
  expect(refused.json()).toEqual({
    code: "REQUEST_CONFLICT",
    message: expect.any(String),
    callsUsed: 1,
  });
  expect(
    (
      await post(other.cookie, "session", {
        ...speech,
        requestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(404);
});
