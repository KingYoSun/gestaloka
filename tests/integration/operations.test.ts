import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { connectDatabases } from "@gestaloka/server";
import { OryIdentity } from "@gestaloka/server/identity";
import { Operations } from "@gestaloka/server/operations";
import {
  beginRegistrationConsent,
  legalVersion,
  recordLegalConsent,
} from "@gestaloka/server/legal";
import { CommerceDisclosure, type Operation } from "@gestaloka/contracts";
import type { z } from "zod";
import { createApp } from "../../apps/api/src/app.js";

const root = connectDatabases(),
  key = "1".repeat(64);
let db: ReturnType<typeof connectDatabases>,
  ops: Operations,
  identity: OryIdentity,
  app: Awaited<ReturnType<typeof createApp>>,
  schema: string,
  testUrl: string;
const cookies = new Map<string, string>();
beforeEach(async () => {
  schema = "ops_test_" + randomUUID().replaceAll("-", "");
  await root.postgres.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.set("options", `-c search_path=${schema}`);
  testUrl = url.toString();
  db = connectDatabases({ ...process.env, DATABASE_URL: testUrl });
  cookies.clear();
  identity = new OryIdentity(
    db.postgres,
    "http://ory.invalid",
    async (_url, options) => {
      const id = cookies.get(new Headers(options?.headers).get("cookie") ?? "");
      return id
        ? Response.json({
            id: randomUUID(),
            active: true,
            expires_at: new Date(Date.now() + 60000).toISOString(),
            identity: { id, state: "active", traits: { role: "admin" } },
          })
        : new Response(null, { status: 401 });
    },
  );
  await identity.setup();
  ops = new Operations(db.postgres, key);
  await ops.setup();
  app = await createApp(undefined, identity, undefined, ops);
});
afterEach(async () => {
  await app?.close();
  await db?.close();
  await root.postgres.query(`DROP SCHEMA ${schema} CASCADE`);
});
afterAll(() => root.close());
async function person() {
  const id = randomUUID(),
    ory = randomUUID(),
    cookie = `ory_test=${randomUUID()}`;
  await db.postgres.query("INSERT INTO app_identity(id,ory_id) VALUES($1,$2)", [
    id,
    ory,
  ]);
  cookies.set(cookie, ory);
  await recordLegalConsent(db.postgres, id);
  return { id, cookie };
}
const run = (
  actor: string,
  input: z.infer<typeof Operation>,
  request = randomUUID(),
) => ops.execute(actor, request, input);
test("外部ログインの新規登録では本人が同意した版を一つの認証フローに結び付ける", async () => {
  const flow = randomUUID();
  const hook = (flow: string, receipt?: string) =>
    app.inject({
      method: "POST",
      url: "/internal/auth/invitation?method=oidc",
      payload: { flow, receipt },
    });
  expect((await hook(flow)).statusCode).toBe(403);
  const receipt = await beginRegistrationConsent(db.postgres);
  const accepted = await hook(flow, receipt);
  expect(accepted.json().identity.metadata_public.registrationConsent).toEqual({
    version: legalVersion,
    acceptedAt: expect.any(String),
  });
  expect((await hook(flow, receipt)).statusCode).toBe(200);
  expect((await hook(randomUUID(), receipt)).statusCode).toBe(403);
  await db.postgres.query(
    "UPDATE app_legal_registration SET version='previous-edition' WHERE id=$1",
    [receipt],
  );
  expect((await hook(flow, receipt)).statusCode).toBe(403);
});
test("使えない招待URLは、IDの作成と利用登録の前に、枠が埋まったかどうかを分けて伝える", async () => {
  const admin = await founder();
  const created = await run(admin.id, {
    operation: "invites.create",
    maxUses: 1,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    reason: "test",
  });
  const token = created.token as string;
  const page = (url: string, cookie = "") =>
    app.inject({ url, headers: { cookie } });
  expect(
    (await page(`/auth/registration?invitation=${token}`)).headers.location,
  ).toMatch(/^\/auth\/legal/);
  await run((await person()).id, {
    operation: "account.register",
    invitation: token,
  });
  const full =
    "この招待URLは招待枠が埋まったため使えません。招待を送った人に確認してください。";
  const unusable =
    "この招待URLは使えません。招待を送った人に確認してください。";
  const back = `http://app.invalid/auth/player?${new URLSearchParams({ code: "ABCDEF0123", invitation: token })}`;
  for (const [url, text, cookie] of [
    [`/auth/registration?invitation=${token}`, full],
    [`/auth/registration?${new URLSearchParams({ return_to: back })}`, full],
    ["/auth/registration?invitation=unknown", unusable],
    [`/auth/register?invitation=${token}`, full, (await person()).cookie],
  ]) {
    const response = await page(url!, cookie);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(text);
    expect(response.body).not.toContain("<form");
  }
  const hook = await app.inject({
    method: "POST",
    url: "/internal/auth/invitation?method=password",
    payload: {
      flow: randomUUID(),
      receipt: await beginRegistrationConsent(db.postgres),
      requestUrl: `http://ory.invalid/self-service/registration?${new URLSearchParams({ return_to: back })}`,
    },
  });
  expect(hook.statusCode).toBe(403);
  expect(hook.json().messages[0].messages[0].text).toBe(full);
});
async function founder() {
  const actor = await person();
  await run(actor.id, { operation: "account.register" });
  return actor;
}
async function join(admin: string) {
  const created = await run(admin, {
    operation: "invites.create",
    maxUses: 1,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    reason: "test",
  });
  const actor = await person();
  await run(actor.id, {
    operation: "account.register",
    invitation: created.token as string,
  });
  return actor;
}

test("同時登録でも初代管理者は一度だけ成立し、再送・再起動で増えず、その後は招待必須", async () => {
  const actors = await Promise.all(Array.from({ length: 8 }, person));
  const outcomes = await Promise.allSettled(
    actors.map((a) => run(a.id, { operation: "account.register" })),
  );
  expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(
    (await db.postgres.query("SELECT * FROM app_user")).rows,
  ).toMatchObject([{ role: "admin", banned: false }]);
  const first = actors[outcomes.findIndex((r) => r.status === "fulfilled")]!;
  const again = new Operations(db.postgres, key);
  await again.setup();
  await again.execute(first.id, randomUUID(), {
    operation: "account.register",
  });
  expect(await ops.state(first.id)).toMatchObject({
    inviteRequired: true,
    bootstrapAvailable: false,
  });
  expect(
    Number(
      (await db.postgres.query("SELECT count(*) FROM app_user")).rows[0].count,
    ),
  ).toBe(1);
});

test("受付照会は本人の要求だけを返し、未受付・受付待ち・受付済み・失敗と秘密値を区別する", async () => {
  const a = await founder(),
    b = await join(a.id);
  await run(a.id, {
    operation: "users.role",
    userId: b.id,
    role: "admin",
    reason: "照会の主体を分ける",
  });
  const id = randomUUID();
  expect(await run(a.id, { operation: "requests.read", id })).toMatchObject({
    state: "unreceived",
  });
  const invite = await run(
    a.id,
    {
      operation: "invites.create",
      maxUses: 2,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      reason: "復帰の確認",
    },
    id,
  );
  expect(await run(a.id, { operation: "requests.read", id })).toMatchObject({
    state: "accepted",
    operation: "invites.create",
    result: invite,
  });
  expect(await run(b.id, { operation: "requests.read", id })).toMatchObject({
    state: "unreceived",
  });
  const pending = randomUUID();
  await db.postgres.query(
    "INSERT INTO operation_request(id,actor_id,operation,input_hash) VALUES($1,$2,'credentials.put','fixture')",
    [pending, a.id],
  );
  expect(
    await run(a.id, { operation: "requests.read", id: pending }),
  ).toMatchObject({ state: "pending", result: null, error: null });
  const failed = randomUUID();
  await expect(
    run(
      a.id,
      {
        operation: "users.role",
        userId: randomUUID(),
        role: "user",
        reason: "存在しない対象",
      },
      failed,
    ),
  ).rejects.toMatchObject({ code: "USER_NOT_FOUND" });
  expect(
    await run(a.id, { operation: "requests.read", id: failed }),
  ).toMatchObject({ state: "failed", error: { code: "USER_NOT_FOUND" } });
  const secret = randomUUID();
  await run(
    a.id,
    {
      operation: "credentials.put",
      provider: "anthropic",
      value: "fixture-write-only-secret",
      expectedVersion: 0,
      reason: "キーの照会に値を出さない",
    },
    secret,
  );
  const receipt = await run(a.id, { operation: "requests.read", id: secret });
  expect(receipt).toMatchObject({
    state: "accepted",
    result: { provider: "anthropic", version: 1 },
  });
  expect(JSON.stringify(receipt)).not.toMatch(
    /fixture-write-only-secret|input_hash|cipher/,
  );
});

test("追加管理者も任命でき、一般ユーザーは拒否され、最後の有効な管理者を保護する", async () => {
  const first = await founder(),
    second = await join(first.id),
    third = await join(first.id),
    user = await join(first.id);
  await run(first.id, {
    operation: "users.role",
    userId: second.id,
    role: "admin",
    reason: "任命",
  });
  await run(second.id, {
    operation: "users.role",
    userId: third.id,
    role: "admin",
    reason: "追加管理者から任命",
  });
  await expect(
    run(user.id, {
      operation: "users.role",
      userId: user.id,
      role: "admin",
      reason: "自己申告",
    }),
  ).rejects.toMatchObject({ status: 403, code: "ADMIN_REQUIRED" });
  const changes = await Promise.allSettled(
    [first, second, third].map((a) =>
      run(third.id, {
        operation: "users.role",
        userId: a.id,
        role: "user",
        reason: "同時降格",
      }),
    ),
  );
  expect(changes.some((r) => r.status === "fulfilled")).toBe(true);
  const remaining = (
    await db.postgres.query(
      "SELECT id FROM app_user WHERE role='admin' AND NOT banned",
    )
  ).rows;
  expect(remaining.length).toBeGreaterThan(0);
  const last = remaining[0]!.id;
  for (const other of remaining.slice(1))
    await run(last, {
      operation: "users.role",
      userId: other.id,
      role: "user",
      reason: "最後の管理者を残す",
    });
  await expect(
    run(last, {
      operation: "users.ban",
      userId: last,
      banned: true,
      reason: "最後の管理者",
    }),
  ).rejects.toMatchObject({ code: "LAST_ADMIN" });
  expect((await ops.state(last)).member).toMatchObject({
    role: "admin",
    banned: false,
  });
});

test("BAN・権限剥奪は成功済み要求の再送にも適用され、復旧CLIは監査付きで管理者を復旧する", async () => {
  const first = await founder(),
    second = await join(first.id);
  await run(first.id, {
    operation: "users.role",
    userId: second.id,
    role: "admin",
    reason: "任命",
  });
  const id = randomUUID();
  await run(first.id, { operation: "settings.read" }, id);
  await run(second.id, {
    operation: "users.ban",
    userId: first.id,
    banned: true,
    reason: "停止",
  });
  await expect(
    run(first.id, { operation: "settings.read" }, id),
  ).rejects.toMatchObject({ code: "USER_BANNED" });
  await expect(
    run(first.id, { operation: "account.register" }),
  ).rejects.toMatchObject({ code: "USER_BANNED" });
  const output = execFileSync(
    process.execPath,
    ["--import", "tsx", "scripts/recover-admin.ts", first.id, "保守による復旧"],
    {
      env: {
        ...process.env,
        DATABASE_URL: testUrl,
        OPERATIONS_TOKEN_SECRET: key,
      },
      encoding: "utf8",
    },
  );
  expect(JSON.parse(output).result.member).toMatchObject({
    id: first.id,
    role: "admin",
    banned: false,
  });
  expect(
    (
      await db.postgres.query(
        "SELECT actor_id,details FROM operation_audit WHERE operation='recovery.admin'",
      )
    ).rows[0],
  ).toMatchObject({ actor_id: null, details: { reason: "保守による復旧" } });
  await run(second.id, {
    operation: "users.role",
    userId: first.id,
    role: "user",
    reason: "降格",
  });
  await expect(
    run(first.id, { operation: "settings.read" }, id),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
});

test("招待の上限・期限・失効をサーバーで判定し、同時利用・登録再送で重複消費しない", async () => {
  const admin = await founder();
  const inviteId = randomUUID(),
    command = {
      operation: "invites.create",
      maxUses: 1,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      reason: "同時招待",
    } as const;
  const invite = await run(admin.id, command, inviteId);
  expect(
    await new Operations(db.postgres, key).execute(admin.id, inviteId, command),
  ).toEqual(invite);
  const actors = await Promise.all(Array.from({ length: 5 }, person));
  const outcomes = await Promise.allSettled(
    actors.map((a) =>
      run(a.id, {
        operation: "account.register",
        invitation: invite.token as string,
      }),
    ),
  );
  expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const winner = actors[outcomes.findIndex((r) => r.status === "fulfilled")]!;
  await run(winner.id, {
    operation: "account.register",
    invitation: invite.token as string,
  });
  expect(
    Number(
      (
        await db.postgres.query("SELECT uses FROM app_invite WHERE id=$1", [
          invite.id,
        ])
      ).rows[0].uses,
    ),
  ).toBe(1);
  const expired = await run(admin.id, command);
  await db.postgres.query(
    "UPDATE app_invite SET expires_at=now()-interval '1 second' WHERE id=$1",
    [expired.id],
  );
  await expect(
    run((await person()).id, {
      operation: "account.register",
      invitation: expired.token as string,
    }),
  ).rejects.toMatchObject({ code: "INVITATION_REQUIRED" });
  const revoked = await run(admin.id, command);
  await run(admin.id, {
    operation: "invites.revoke",
    inviteId: revoked.id as string,
    reason: "失効",
  });
  await expect(
    run((await person()).id, {
      operation: "account.register",
      invitation: revoked.token as string,
    }),
  ).rejects.toMatchObject({ code: "INVITATION_REQUIRED" });
  await run(admin.id, {
    operation: "settings.invites",
    enabled: false,
    reason: "一般登録を許可",
  });
  expect(
    (await run((await person()).id, { operation: "account.register" })).member,
  ).toMatchObject({ role: "user" });
});

test("監査は成功・拒否・再送・衝突を区別し、招待秘密値と一覧本文を複製しない", async () => {
  const admin = await founder(),
    user = await person(),
    request = randomUUID();
  const command = {
    operation: "invites.create",
    maxUses: 2,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    reason: "audit",
  } as const;
  const invite = await run(admin.id, command, request);
  await run(admin.id, command, request);
  await expect(
    run(admin.id, { ...command, maxUses: 3 }, request),
  ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
  await expect(run(user.id, { operation: "users.list" })).rejects.toMatchObject(
    { code: "REGISTRATION_REQUIRED" },
  );
  const rows = (
    await db.postgres.query("SELECT * FROM operation_audit ORDER BY id")
  ).rows;
  expect(rows.map((r) => r.outcome)).toEqual([
    "accepted",
    "accepted",
    "replayed",
    "conflict",
    "denied",
  ]);
  expect(JSON.stringify(rows)).not.toContain(invite.token as string);
  const listed = await run(admin.id, { operation: "audit.list" });
  expect((listed.items as unknown[]).length).toBe(5);
  expect(
    (
      await db.postgres.query(
        "SELECT details FROM operation_audit ORDER BY id DESC LIMIT 1",
      )
    ).rows[0].details,
  ).toEqual({});
  await db.postgres.query(
    "INSERT INTO operation_audit(request_id,actor_id,operation,outcome,details) SELECT $1,$2,'users.list','accepted','{}' FROM generate_series(1,100)",
    [request, admin.id],
  );
  const expected = (
    await db.postgres.query<{ id: string }>(
      "SELECT a.id::text FROM operation_audit a ORDER BY a.id DESC",
    )
  ).rows.map((r) => r.id);
  const paged: string[] = [];
  let before: string | undefined;
  do {
    const page = await run(admin.id, { operation: "audit.list", before });
    paged.push(...(page.items as { id: string }[]).map((item) => item.id));
    before = (page.next as string | null) ?? undefined;
  } while (before);
  expect(paged).toEqual(expected);
});

test("APIは本人セッションとCSRFを要求し、役割の自己申告・招待制の直接迂回を拒否する", async () => {
  expect((await app.inject("/api/account")).statusCode).toBe(401);
  const admin = await person(),
    user = await person();
  const post = (who: typeof admin, command: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/operations",
      headers: { cookie: who.cookie, "x-gestaloka-request": "1" },
      payload: { requestId: randomUUID(), command },
    });
  expect(
    (await post(admin, { operation: "account.register", role: "admin" }))
      .statusCode,
  ).toBe(400);
  expect(
    (await post(admin, { operation: "account.register" })).statusCode,
  ).toBe(200);
  expect((await post(user, { operation: "account.register" })).statusCode).toBe(
    403,
  );
  expect(
    (
      await app.inject({
        method: "POST",
        url: "/api/operations",
        headers: { cookie: admin.cookie },
        payload: {
          requestId: randomUUID(),
          command: { operation: "settings.read" },
        },
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        url: "/api/account",
        headers: { cookie: admin.cookie },
      })
    ).json().member,
  ).toMatchObject({ id: admin.id, role: "admin" });
});

test("観戦の公開設定は非公開で始まり、登録済みの本人だけが変更できる", async () => {
  const admin = await founder(),
    owner = await join(admin.id),
    unregistered = await person();
  const url = "/api/account/spectating";
  const read = (cookie?: string) =>
    app.inject({ url, headers: cookie ? { cookie } : {} });
  const update = (cookie: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url,
      headers: { cookie, "x-gestaloka-request": "1" },
      payload,
    });

  expect((await read()).statusCode).toBe(401);
  expect((await update("", { public: true })).statusCode).toBe(401);
  expect((await read(unregistered.cookie)).json().code).toBe(
    "REGISTRATION_REQUIRED",
  );
  expect(
    (await update(unregistered.cookie, { public: true })).json().code,
  ).toBe("REGISTRATION_REQUIRED");
  const initial = await read(owner.cookie);
  expect(initial.json()).toEqual({ public: false, publicDiceBasis: false });
  expect(initial.headers["cache-control"]).toBe("private, no-store");
  expect(
    (
      await app.inject({
        method: "PUT",
        url,
        headers: { cookie: owner.cookie },
        payload: { public: true },
      })
    ).json().code,
  ).toBe("ORIGIN_REQUIRED");
  expect(
    (await update(admin.cookie, { public: true, userId: owner.id })).statusCode,
  ).toBe(400);
  expect((await update(owner.cookie, { public: true })).json()).toEqual({
    public: true,
    publicDiceBasis: false,
  });
  expect((await read(owner.cookie)).json()).toEqual({
    public: true,
    publicDiceBasis: false,
  });
  expect((await read(admin.cookie)).json()).toEqual({
    public: false,
    publicDiceBasis: false,
  });
  expect(
    (await update(owner.cookie, { publicDiceBasis: true })).json(),
  ).toEqual({ public: true, publicDiceBasis: true });
  expect((await update(owner.cookie, { public: false })).json()).toEqual({
    public: false,
    publicDiceBasis: true,
  });
  await run(admin.id, {
    operation: "users.ban",
    userId: owner.id,
    banned: true,
    reason: "テスト",
  });
  expect((await read(owner.cookie)).json().code).toBe("USER_BANNED");
  expect((await update(owner.cookie, { public: true })).json().code).toBe(
    "USER_BANNED",
  );
});

test("復旧CLIによる初回登録にも本人の同意を要し、自動初代付与を繰り返さない", async () => {
  const actor = await person();
  await db.postgres.query("DELETE FROM app_legal_consent WHERE user_id=$1", [
    actor.id,
  ]);
  await expect(
    ops.recover(actor.id, randomUUID(), "管理者登録"),
  ).rejects.toMatchObject({ code: "LEGAL_CONSENT_REQUIRED" });
  expect((await ops.state(actor.id)).member).toBeNull();
  await recordLegalConsent(db.postgres, actor.id);
  const result = await ops.recover(
    actor.id,
    randomUUID(),
    "最初の管理者の保守登録",
  );
  expect(result.member).toMatchObject({
    id: actor.id,
    role: "admin",
    banned: false,
  });
  expect((await ops.state(actor.id)).bootstrapAvailable).toBe(false);
  await expect(
    run((await person()).id, { operation: "account.register" }),
  ).rejects.toMatchObject({ code: "INVITATION_REQUIRED" });
});

test("ユーザー一覧をページを跨いで全件取得し、監査へ一覧本文を重複保存しない", async () => {
  const admin = await founder();
  await db.postgres.query(
    "WITH added AS(INSERT INTO app_identity(id,ory_id) SELECT gen_random_uuid(),gen_random_uuid() FROM generate_series(1,60) RETURNING id) INSERT INTO app_user(id,role) SELECT id,'user' FROM added",
  );
  const first = await run(admin.id, { operation: "users.list" });
  const next = await run(admin.id, {
    operation: "users.list",
    before: first.next as string,
  });
  const rows = [
    ...(first.items as { id: string }[]),
    ...(next.items as { id: string }[]),
  ];
  expect(rows).toHaveLength(61);
  expect(new Set(rows.map((r) => r.id)).size).toBe(61);
  expect(next.next).toBeNull();
  const audit = (
    await db.postgres.query(
      "SELECT details FROM operation_audit WHERE operation='users.list'",
    )
  ).rows;
  expect(audit.every((r) => Object.keys(r.details).length === 0)).toBe(true);
});

test("モデル共有枠は管理者だけが版を指定して変更でき、再送・監査で版を増殖しない", async () => {
  const admin = await founder(),
    user = await join(admin.id),
    name = "openai:model-without-fixed-id";
  const command = {
    operation: "modelLimits.put" as const,
    name,
    limits: { concurrency: 2, requestsPerMinute: 30 },
    expectedVersion: 0,
    reason: "契約上の利用枠を設定",
  };
  expect(
    await run(admin.id, { operation: "modelLimits.read", name }),
  ).toMatchObject({ version: 0, limits: null });
  await expect(run(user.id, command)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const id = randomUUID(),
    result = await run(admin.id, command, id);
  expect(result).toMatchObject({
    version: 1,
    limits: command.limits,
    updatedBy: admin.id,
    previous: null,
  });
  expect(await run(admin.id, command, id)).toEqual(result);
  await expect(run(admin.id, command)).rejects.toMatchObject({
    code: "SETTINGS_CHANGED",
  });
  const cleared = await run(admin.id, {
    ...command,
    limits: null,
    expectedVersion: 1,
  });
  expect(cleared).toMatchObject({
    version: 2,
    limits: null,
    previous: command.limits,
  });
  const audit = (
    await db.postgres.query(
      "SELECT outcome,details FROM operation_audit WHERE request_id=$1 ORDER BY id",
      [id],
    )
  ).rows;
  expect(audit.map((a) => a.outcome)).toEqual(["accepted", "replayed"]);
  expect(audit[0].details).toMatchObject({
    name,
    limits: command.limits,
    previous: null,
    version: 1,
    reason: command.reason,
  });
  const invalid = await app.inject({
    method: "POST",
    url: "/api/operations",
    headers: { cookie: admin.cookie, "x-gestaloka-request": "1" },
    payload: {
      requestId: randomUUID(),
      command: { ...command, limits: { concurrency: 0 } },
    },
  });
  expect(invalid.statusCode).toBe(400);
});

test("世界予算は明示設定時から開始し、増減・再送でも既存費用と開始時点を戻さない", async () => {
  const admin = await founder(),
    user = await join(admin.id),
    worldId = randomUUID(),
    graphId = randomUUID();
  await db.postgres.query(
    "CREATE TABLE world_build(run_id uuid PRIMARY KEY,world_id uuid NOT NULL)",
  );
  await db.postgres.query("INSERT INTO world_build VALUES($1,$2)", [
    worldId,
    graphId,
  ]);
  expect(
    await run(admin.id, { operation: "worldBudgets.read", worldId }),
  ).toMatchObject({ version: 0, limitUsd: null, upperCostUsd: null });
  const command = {
    operation: "worldBudgets.put" as const,
    worldId,
    budgetUsd: 20,
    expectedVersion: 0,
    reason: "世界の運用予算",
  };
  await expect(run(user.id, command)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const requestId = randomUUID(),
    first = await run(admin.id, command, requestId);
  expect(first).toMatchObject({
    version: 1,
    limitUsd: 20,
    upperCostUsd: 0,
    historyScope: "sinceBudgetConfigured",
    updatedBy: admin.id,
  });
  await db.postgres.query(
    "UPDATE world_budget SET used_nano=3000000000 WHERE world_id=$1",
    [graphId],
  );
  expect(await run(admin.id, command, requestId)).toEqual(first);
  const changed = await run(admin.id, {
    ...command,
    budgetUsd: 2,
    expectedVersion: 1,
  });
  expect(changed).toMatchObject({
    version: 2,
    limitUsd: 2,
    upperCostUsd: 3,
    since: first.since,
  });
  await expect(
    run(admin.id, { ...command, expectedVersion: 1 }),
  ).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
});

test("応答のcall上限は管理者が変更し、版の衝突と再送で設定を増殖しない", async () => {
  const admin = await founder(),
    user = await join(admin.id),
    before = await run(admin.id, { operation: "responseLimits.read" });
  const command = {
    operation: "responseLimits.put" as const,
    calls: 20,
    expectedVersion: before.version as number,
    reason: "ループ防止の上限",
  };
  await expect(run(user.id, command)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const requestId = randomUUID(),
    saved = await run(admin.id, command, requestId);
  expect(saved).toMatchObject({
    calls: 20,
    version: 2,
    previous: 64,
    updatedBy: admin.id,
  });
  expect(await run(admin.id, command, requestId)).toEqual(saved);
  await expect(run(admin.id, command)).rejects.toMatchObject({
    code: "SETTINGS_CHANGED",
  });
});

test("手番の初期設定は8回・600秒で、管理者だけが版を確認して変更できる", async () => {
  const admin = await founder(),
    user = await join(admin.id);
  expect(await run(admin.id, { operation: "playPolicy.read" })).toMatchObject({
    turnCalls: 8,
    receiptTimeoutSeconds: 600,
    version: 1,
  });
  const input = {
    operation: "playPolicy.put" as const,
    turnCalls: 12,
    receiptTimeoutSeconds: 300,
    expectedVersion: 1,
    reason: "試遊の設定を変更",
  };
  await expect(run(user.id, input)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });
  const request = randomUUID(),
    saved = await run(admin.id, input, request);
  expect(saved).toMatchObject({
    turnCalls: 12,
    receiptTimeoutSeconds: 300,
    version: 2,
    updatedBy: admin.id,
    previous: { turnCalls: 8, receiptTimeoutSeconds: 600 },
  });
  expect(await run(admin.id, input, request)).toEqual(saved);
  await expect(run(admin.id, input)).rejects.toMatchObject({
    code: "SETTINGS_CHANGED",
  });
  await ops.setup();
  expect(await run(admin.id, { operation: "playPolicy.read" })).toMatchObject({
    turnCalls: 12,
    receiptTimeoutSeconds: 300,
    version: 2,
  });
});

test("特商法表記は公開中だけログインなしで読め、切り替えても内容を保つ", async () => {
  const admin = await founder(),
    user = await join(admin.id);
  const [individual, corporate] = await Promise.all(
    ["individual", "corporate"].map(async (name) =>
      CommerceDisclosure.parse(
        JSON.parse(
          await readFile(`examples/commerce-disclosure/${name}.json`, "utf8"),
        ),
      ),
    ),
  );
  const page = () => app.inject({ url: "/auth/commerce" });
  const published = async () =>
    (await app.inject({ url: "/api/commerce-disclosure" })).json().disclosure;
  const read = () =>
    run(admin.id, { operation: "commerceDisclosure.read" }) as Promise<{
      version: number;
    }>;
  const put = async (configuration: typeof individual) =>
    run(admin.id, {
      operation: "commerceDisclosure.put",
      configuration: configuration!,
      expectedVersion: (await read()).version,
      reason: "表記を準備",
    });
  const publish = async (disclosed: boolean, actor = admin.id) =>
    run(actor, {
      operation: "commerceDisclosure.publish",
      disclosed,
      expectedVersion: (await read()).version,
      reason: "公開を切り替え",
    });

  expect(await read()).toMatchObject({ disclosed: false, version: 1 });
  expect((await page()).statusCode).toBe(404);
  await expect(publish(true)).rejects.toMatchObject({
    code: "DISCLOSURE_NOT_READY",
  });
  await put(individual);
  expect((await page()).statusCode).toBe(404);
  expect((await page()).body).not.toContain(individual!.seller);
  expect(await published()).toBeNull();
  await expect(publish(true, user.id)).rejects.toMatchObject({
    code: "ADMIN_REQUIRED",
  });

  await publish(true);
  const shown = await page();
  expect(shown.statusCode).toBe(200);
  for (const text of [
    individual!.seller,
    individual!.email,
    "月額700円（税込）: 1日20 SP",
    "月額3,000円（税込）: 1日60 SP",
    "受付開始後の予定は5 SP",
    "現在は各世界の設定が適用されます",
  ])
    expect(shown.body).toContain(text);
  expect(shown.body).not.toContain("毎日09:00（日本時間）");
  expect(shown.body.match(/ご請求があれば遅滞なくメールで開示/g)).toHaveLength(
    2,
  );
  expect(shown.body).not.toContain("募集期限");
  expect(await published()).toEqual(individual);

  await publish(false);
  expect((await page()).statusCode).toBe(404);
  expect(await published()).toBeNull();
  // 項目が増える前の版で保存した内容は、既定値を補って返す。
  await db.postgres.query(
    "UPDATE commerce_disclosure SET configuration=configuration #- '{plans,0,playersPerUnit}'",
  );
  await ops.setup();
  await publish(true);
  expect(await published()).toEqual(individual);

  await put(corporate);
  const company = (await page()).body;
  for (const text of [
    corporate!.seller,
    corporate!.address!,
    corporate!.phone!,
    corporate!.offerPeriod!,
    "月額980円（税込）: 1日80 SP",
    "当日すでに使ったSPを差し引きます",
    "翌日に繰り越せません",
  ])
    expect(company).toContain(text);
  expect(company).not.toContain("ご請求があれば");
  await expect(
    run(admin.id, {
      operation: "commerceDisclosure.publish",
      disclosed: false,
      expectedVersion: 1,
      reason: "古い版",
    }),
  ).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
});
