import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("未登録の参加要求は同じジョブの停止履歴で判定し、開始後の障害だけを再開・通知する", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-monitor-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, "monitor.mjs");
  await copyFile(
    new URL("../../infra/production/monitor/monitor.mjs", import.meta.url),
    script,
  );
  const startedAt = "2030-01-02T00:00:00Z",
    before = "2030-01-01T00:00:00Z",
    after = "2030-01-03T00:00:00Z";
  const worldId = randomUUID(),
    userId = randomUUID();
  const paused = (finishedAt) => ({
    id: randomUUID(),
    kind: "join",
    worldId,
    userId,
    state: "paused",
    executionState: "paused",
    at: Date.parse(before),
    startedAt: before,
    finishedAt,
  });
  const resumed = paused(after),
    observed = paused(after),
    prior = paused(before),
    fresh = paused(after),
    uncertain = {
      ...paused(after),
      state: "joining",
      executionState: "interrupted",
    },
    format = paused(after);
  const callId = randomUUID();
  const reservedAt = new Date(Date.now() - 25 * 60000).toISOString();
  const ready = {
    ...paused(after),
    at: Date.parse(after),
    state: "ready",
    executionState: "finished",
  };

  // 同じ利用者・世界の要求を、使い捨てのDBで本番と同じpsql経路に通す。
  const container = execFileSync(
    "docker",
    [
      "run",
      "-d",
      "--rm",
      "--network",
      "none",
      "--tmpfs",
      "/var/lib/postgresql/data",
      "-e",
      "POSTGRES_HOST_AUTH_METHOD=trust",
      "-e",
      "POSTGRES_DB=monitor",
      "-e",
      "POSTGRES_USER=monitor",
      "postgres:17",
    ],
    { encoding: "utf8" },
  ).trim();
  t.after(() => execFileSync("docker", ["rm", "-f", container]));
  execFileSync(
    "docker",
    [
      "exec",
      container,
      "sh",
      "-ec",
      "until pg_isready -q -h 127.0.0.1 -U monitor -d monitor; do sleep 0.2; done",
    ],
    { timeout: 60000 },
  );
  execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "monitor",
      "-d",
      "monitor",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    {
      input: `
      CREATE TABLE world_operation (id uuid, created_at timestamptz, commit_id uuid, state text);
      CREATE TABLE world_join (id uuid, operation_id uuid, state text);
      CREATE TABLE operation_audit (request_id int, operation text, outcome text, created_at timestamptz, details jsonb);
      CREATE TABLE operation_request (id int, result jsonb);
      CREATE TABLE llm_call (
        id uuid, operation_id uuid, created_at timestamptz, state text, delivery text,
        request jsonb, response jsonb, charged_nano bigint, reserved_nano bigint, response_id uuid
      );
      INSERT INTO world_operation VALUES ${[resumed, observed, prior, fresh, uncertain, format, ready].map((j) => `('${j.id}', '${before}', '${j.id}', 'paused')`).join(",")};
      INSERT INTO world_join SELECT id,id,'paused' FROM world_operation;
      UPDATE world_join SET state='joining' WHERE id='${uncertain.id}';
      UPDATE world_join SET state='ready' WHERE id='${ready.id}';
      INSERT INTO llm_call(id,operation_id,response_id,created_at,state,delivery,reserved_nano,request,response) VALUES
        ('${callId}','${uncertain.id}','${uncertain.id}','${reservedAt}','pending','reserved',455225000,'{}',NULL),
        (gen_random_uuid(),'${format.id}','${format.id}','${after}','pending','unknown',1000,'{}','{"diagnostic":{"type":"format"}}'),
        (gen_random_uuid(),'${ready.id}','${ready.id}','${after}','pending','reserved',1000,'{}',NULL),
        (gen_random_uuid(),'${ready.id}','${fresh.id}','${after}','pending','reserved',1000,'{}',NULL);
      INSERT INTO operation_audit VALUES
        (1,'worlds.resumeJoin','accepted','${before}','{"id":"${resumed.id}"}'),
        (2,'jobs.list','accepted','${after}','{}'),
        (3,'jobs.resume','denied','${before}','{"id":"${fresh.id}","kind":"join"}'),
        (4,'jobs.resume','accepted','${startedAt}','{"id":"${fresh.id}","kind":"join"}');
      INSERT INTO operation_request VALUES
        (2,'${JSON.stringify({ items: [{ ...observed, finishedAt: before }] })}');
    `,
    },
  );

  for (const name of ["keys", "state"]) await mkdir(join(dir, name));
  const json = (name, value) =>
    writeFile(join(dir, name), JSON.stringify(value));
  await writeFile(join(dir, "client-id"), "test");
  await writeFile(join(dir, "keys/webhook"), "test");
  await json("keys/mcp-access.json", {
    token: "test",
    exp: Date.now() + 3600000,
  });
  await json("config.json", { url: "https://monitor.invalid/webhook" });
  await json("join-monitoring.json", { startedAt, previousStops: {} });

  const resumes = [],
    notifications = [],
    uncertainAttempts = [],
    advances = [];
  let sessions = [],
    notStalled = new Set();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const message = JSON.parse(options.body);
    if (url === "https://monitor.invalid/webhook") {
      if (message.details.callId === callId) {
        uncertainAttempts.push(message);
        if (uncertainAttempts.length === 1)
          return new Response(null, { status: 503 });
      }
      notifications.push(message);
      return new Response(null, { status: 204 });
    }
    const reply = (result) =>
      Response.json({ id: message.id, jsonrpc: "2.0", result });
    if (message.method === "initialize")
      return reply({ protocolVersion: message.params.protocolVersion });
    if (message.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    const { name, arguments: args } = message.params;
    let result;
    switch (name) {
      case "worlds_list":
        result = { items: [{ id: worldId }] };
        break;
      case "playSessions_list":
        result = { items: sessions };
        break;
      case "playSessions_advance":
        advances.push(args.sessionId);
        if (notStalled.has(args.sessionId))
          return reply({
            isError: true,
            content: [{ type: "text", text: '{"code":"SESSION_NOT_STALLED"}' }],
          });
        result = {};
        break;
      case "jobs_list":
        if (args.query.kind !== "join") result = { items: [] };
        else if (args.query.before === "next")
          result = { items: [fresh, ready, uncertain, format] };
        else result = { items: [resumed, observed, prior], next: "next" };
        // 誤った場所にカーソルを送る実装では、無限に同じページを返さない。
        assert.equal(args.before, undefined);
        break;
      case "jobs_resume":
        resumes.push(args.id);
        result = {};
        break;
      case "worldBudgets_read":
        result = {};
        break;
      case "responseLimits_read":
        result = { calls: 10 };
        break;
      case "reports_list":
      case "npcs_promotions":
        result = { items: [] };
        break;
      default:
        throw new Error(`予期しない監視操作: ${name}`);
    }
    return reply({ structuredContent: result });
  });
  const previousPG = process.env.MONITOR_PG;
  process.env.MONITOR_PG = container;
  t.after(() => {
    if (previousPG === undefined) delete process.env.MONITOR_PG;
    else process.env.MONITOR_PG = previousPG;
  });
  const previousArgs = process.argv;
  process.argv = [process.execPath, script, "play"];
  t.after(() => {
    process.argv = previousArgs;
  });
  const scan = (n) => import(`${pathToFileURL(script).href}?scan=${n}`);
  await scan(0);
  prior.finishedAt = after;
  const updateCall = (change) =>
    execFileSync("docker", [
      "exec",
      container,
      "psql",
      "-U",
      "monitor",
      "-d",
      "monitor",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `UPDATE llm_call SET ${change} WHERE id='${callId}'`,
    ]);
  updateCall("delivery='unknown'");
  await scan(1);
  await scan(2);
  await scan(3);
  assert.deepEqual(resumes, [fresh.id, format.id, fresh.id, format.id]);
  assert.equal(uncertainAttempts.length, 2);
  assert.deepEqual(uncertainAttempts[0], uncertainAttempts[1]);
  assert.deepEqual(
    notifications.map((n) => [n.kind, n.details.jobId]),
    [
      ["job", uncertain.id],
      ["job", fresh.id],
      ["job", format.id],
    ],
  );
  const { details, at } = notifications[0];
  assert.deepEqual(
    { ...details, reservedAt: new Date(details.reservedAt).toISOString() },
    {
      kind: "join",
      worldId,
      jobId: uncertain.id,
      errorCode: "LLM_RESULT_UNCERTAIN",
      callId,
      reservedAt,
      reservedNanoUsd: "455225000",
      receivedAt: "2030-01-01T00:00:00+00:00",
      operationId: uncertain.id,
      commitId: uncertain.id,
      ageMinutes: Math.floor((Date.parse(at) - Date.parse(reservedAt)) / 60000),
    },
  );
  updateCall("state='complete'");
  await scan(4);
  assert.equal(resumes.at(-1), uncertain.id);
  assert.equal(notifications.length, 3);
  const baseline = JSON.parse(
    await readFile(join(dir, "join-monitoring.json"), "utf8"),
  );
  assert.deepEqual(
    Object.keys(baseline.previousStops).sort(),
    [resumed.id, observed.id, prior.id].sort(),
  );
  assert.equal(baseline.previousStops[resumed.id].source, "worlds.resumeJoin");
  assert.equal(baseline.previousStops[observed.id].source, "job-observation");

  await t.test(
    "外部botの手番は、同席者が待つ受領期限切れ・不在・無操作だけを進める",
    async () => {
      const ago = (minutes) =>
        new Date(Date.now() - minutes * 60000).toISOString();
      const serverNpc = randomUUID(),
        application = randomUUID();
      // 保持者(外部bot)の待受と最終操作、同席者の種類を変えた手番を並べる。
      const cases = {
        idle: { holderSeen: ago(1), activity: ago(15) },
        absence: { holderSeen: ago(30), holderActive: false, activity: ago(1) },
        receiving: { holderSeen: ago(1), activity: ago(1), deadline: ago(1) },
        fresh: { holderSeen: ago(1), activity: ago(2) },
        alone: { holderSeen: ago(1), activity: ago(15), companion: serverNpc },
        notStalled: { holderSeen: ago(1), activity: ago(15) },
      };
      const rows = [];
      sessions = Object.entries(cases).map(([name, c]) => {
        const id = randomUUID(),
          holder = randomUUID(),
          companion = c.companion ?? randomUUID(),
          holderUser = randomUUID(),
          companionUser = randomUUID();
        c.id = id;
        const receiving = c.deadline && {
          id: application,
          deadline: c.deadline,
        };
        const data = {
          turn: holder,
          number: 3,
          turnActivityAt: c.activity,
          members: [
            { actorId: holder, userId: holderUser },
            { actorId: companion, userId: companionUser },
          ],
          ...(receiving && { receiving }),
        };
        rows.push(
          `INSERT INTO bot_session VALUES ('${id}','${worldId}','${JSON.stringify(data)}');`,
          `INSERT INTO bot_npc VALUES ('${worldId}','${holder}','bot');`,
          `INSERT INTO bot_scene VALUES ('${id}','${companion}',false);`,
          `INSERT INTO player_waiting VALUES ('${worldId}','${holder}','${holderUser}',${c.holderActive ?? true},'${c.holderSeen}');`,
          `INSERT INTO player_waiting VALUES ('${worldId}','${companion}','${companionUser}',true,'${ago(1)}');`,
        );
        if (name === "notStalled") notStalled.add(id);
        return {
          sessionId: id,
          turn: 3,
          holder: {
            actorId: holder,
            controller: "bot",
            connected: c.holderActive ?? true,
          },
          receiving: receiving && {
            applicationId: application,
            deadline: c.deadline,
          },
          awayUntil: null,
          parked: false,
          progressedAt: c.activity,
        };
      });
      execFileSync(
        "docker",
        [
          "exec",
          "-i",
          container,
          "psql",
          "-U",
          "monitor",
          "-d",
          "monitor",
          "-v",
          "ON_ERROR_STOP=1",
        ],
        {
          input: `
        CREATE TABLE bot_session (id uuid, world_id uuid, data jsonb);
        CREATE TABLE bot_npc (world_id uuid, actor_id uuid, controller text, work_claim uuid, work_due timestamptz);
        CREATE TABLE bot_scene (session_id uuid, actor_id uuid, closed boolean);
        CREATE TABLE player_waiting (world_id uuid, actor_id uuid, user_id uuid, active boolean, last_seen timestamptz);
        INSERT INTO bot_npc VALUES ('${worldId}','${serverNpc}','server');
        ${rows.join("\n")}
      `,
        },
      );
      const before = notifications.length;
      await scan("bot");
      assert.deepEqual(
        advances.sort(),
        [
          cases.idle.id,
          cases.absence.id,
          cases.receiving.id,
          cases.notStalled.id,
        ].sort(),
      );
      const stalls = notifications
        .slice(before)
        .filter((n) => n.kind === "stall");
      assert.deepEqual(
        stalls.map((n) => [
          n.summary,
          n.details.check,
          n.details.waitingPlayers,
        ]),
        [
          [
            "外部botの手番を同席者が待っています。保存状態から進められませんでした(idle)。",
            "idle",
            1,
          ],
        ],
      );
      sessions = [];
    },
  );

  await t.test(
    "サーバー担当NPCの受領は期限で判定し、ワーカーが扱っている手番は遅延として通知する",
    async () => {
      const ago = (minutes) =>
        new Date(Date.now() - minutes * 60000).toISOString();
      const ahead = new Date(Date.now() + 60000).toISOString();
      // どれも直前の手番遷移から15分たち、プレイヤーが同席している。
      const cases = {
        receiving: {
          receiving: { applicationId: randomUUID(), deadline: ahead },
        },
        processing: { work: `'${randomUUID()}',NULL` },
        stalled: { work: "NULL,NULL" },
      };
      const rows = [];
      sessions = Object.entries(cases).map(([name, c]) => {
        const id = randomUUID(),
          holder = randomUUID(),
          companion = randomUUID(),
          companionUser = randomUUID();
        c.id = id;
        const data = {
          turn: holder,
          members: [
            { actorId: holder },
            { actorId: companion, userId: companionUser },
          ],
        };
        rows.push(
          `INSERT INTO bot_session VALUES ('${id}','${worldId}','${JSON.stringify(data)}');`,
          `INSERT INTO bot_npc VALUES ('${worldId}','${holder}','server',${c.work ?? "NULL,NULL"});`,
          `INSERT INTO bot_scene VALUES ('${id}','${companion}',false);`,
        );
        if (name !== "receiving") notStalled.add(id);
        return {
          sessionId: id,
          turn: 4,
          holder: { actorId: holder, controller: "server", connected: true },
          ...(c.receiving && { receiving: c.receiving }),
          awayUntil: null,
          parked: false,
          progressedAt: ago(15),
        };
      });
      execFileSync(
        "docker",
        [
          "exec",
          "-i",
          container,
          "psql",
          "-U",
          "monitor",
          "-d",
          "monitor",
          "-v",
          "ON_ERROR_STOP=1",
        ],
        { input: rows.join("\n") },
      );
      const advanced = advances.length,
        before = notifications.length;
      await scan("server");
      assert.deepEqual(
        advances.slice(advanced).sort(),
        [cases.processing.id, cases.stalled.id].sort(),
      );
      assert.deepEqual(
        notifications
          .slice(before)
          .filter((n) => n.kind === "stall")
          .map((n) => [n.details.sessionId, n.details.npcWork, n.summary])
          .sort(),
        [
          [
            cases.processing.id,
            "processing",
            "プレイヤーが待たされている遅延: server担当のNPCが15分手番を持っています。ワーカーが判断中です。",
          ],
          [
            cases.stalled.id,
            null,
            "プレイヤーが待たされている停止: server担当のNPCが15分手番を持ったまま動かず、点検からは進められません。",
          ],
        ].sort(),
      );
      sessions = [];
    },
  );

  await t.test("費用通知に未精算の予約時刻範囲と経過時間を載せる", async () => {
    const detected = new Date();
    t.mock.timers.enable({ apis: ["Date"], now: detected });
    const minutesAgo = (minutes) =>
      new Date(detected.getTime() - minutes * 60000).toISOString();
    await json("state/hourly.json", { since: minutesAgo(60) });
    execFileSync(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-U",
        "monitor",
        "-d",
        "monitor",
        "-v",
        "ON_ERROR_STOP=1",
      ],
      {
        input: `
        TRUNCATE llm_call;
        INSERT INTO llm_call(created_at,state,delivery,request) VALUES
          ('${minutesAgo(120)}','pending','reserved','{"role":"world-creation-dice"}'),
          ('${minutesAgo(113)}','pending','reserved','{"role":"world-creation-dice"}'),
          ('${minutesAgo(60)}','pending','reserved','{"role":"world-creation-dice"}'),
          ('${minutesAgo(59)}','pending','reserved','{"role":"world-creation-dice"}'),
          ('${minutesAgo(90)}','complete','reserved','{"role":"world-creation-dice"}'),
          ('${minutesAgo(91)}','pending','reserved','{"role":"world-creation-repeat"}');
      `,
      },
    );
    process.argv = [process.execPath, script, "hourly"];
    await import(`${pathToFileURL(script).href}?scan=hourly`);
    const notice = notifications.find((n) => n.kind === "costs");
    assert.equal(notice.at, detected.toISOString());
    const [finding] = notice.details.findings;
    assert.equal(finding.condition, "D:精算されない呼び出し");
    assert.deepEqual(finding.reservationWindow, {
      after: minutesAgo(120),
      through: minutesAgo(60),
    });
    assert.deepEqual(
      finding.groups.map((group) => ({
        ...group,
        oldestReservedAt: new Date(group.oldestReservedAt).toISOString(),
        newestReservedAt: new Date(group.newestReservedAt).toISOString(),
      })),
      [
        {
          task: "world-creation-dice",
          delivery: "reserved",
          calls: 2,
          oldestReservedAt: minutesAgo(113),
          newestReservedAt: minutesAgo(60),
          minAgeMinutes: 60,
          maxAgeMinutes: 113,
        },
      ],
    );
  });
});
