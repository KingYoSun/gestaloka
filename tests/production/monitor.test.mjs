import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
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
      CREATE TABLE billing_setting (world_ids uuid[]);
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
        ('${callId}','${uncertain.id}','${uncertain.id}','${after}','pending','reserved',455225000,'{}',NULL),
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
    advances = [];
  let sessions = [];
  const notStalled = new Set(),
    raced = new Set();
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const message = JSON.parse(options.body);
    if (url === "https://monitor.invalid/webhook") {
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
        // 一覧を読んだ後に、製品が先に手番を進めた場合を表す。
        if (raced.has(args.sessionId))
          sessions.find((s) => s.sessionId === args.sessionId).turn++;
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
  // 精算されるまでは再開も通知もしない。
  assert.deepEqual(
    notifications.map((n) => [n.kind, n.details.jobId]),
    [
      ["job", fresh.id],
      ["job", format.id],
    ],
  );
  updateCall("state='complete'");
  await scan(4);
  assert.equal(resumes.at(-1), uncertain.id);
  assert.equal(notifications.length, 2);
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
    "手番は一覧の期限だけで判定し、過ぎた手番を進め、進められなければ通知する",
    async () => {
      const ago = (minutes) =>
        new Date(Date.now() - minutes * 60000).toISOString();
      const ahead = new Date(Date.now() + 60000).toISOString();
      const application = (deadline) => ({
        applicationId: randomUUID(),
        deadline,
      });
      // 一覧の上限時間の期限・待ち手・復帰期限・受領期限だけを変えた手番を並べる。
      const cases = {
        overdue: { deadline: ago(1), waiting: true },
        unwaited: { deadline: ago(1), waiting: false },
        fresh: { deadline: ahead, waiting: true },
        parked: { deadline: ago(1), waiting: true, parked: true },
        away: { deadline: ahead, waiting: false, awayUntil: ago(1) },
        receiving: {
          deadline: ago(1),
          waiting: true,
          receiving: application(ahead),
        },
        receivingDue: {
          deadline: ahead,
          waiting: false,
          receiving: application(ago(1)),
        },
        raced: { deadline: ago(1), waiting: true },
        stalled: { deadline: ago(1), waiting: true },
      };
      sessions = Object.entries(cases).map(([name, c]) => {
        c.id = randomUUID();
        if (name === "raced" || name === "stalled") notStalled.add(c.id);
        if (name === "raced") raced.add(c.id);
        return {
          sessionId: c.id,
          turn: 3,
          holder: {
            actorId: randomUUID(),
            controller: "server",
            connected: false,
          },
          receiving: c.receiving ?? null,
          awayUntil: c.awayUntil ?? null,
          parked: !!c.parked,
          progressedAt: ago(15),
          deadline: c.deadline,
          waiting: c.waiting,
        };
      });
      const advanced = advances.length,
        before = notifications.length;
      await scan("stall");
      assert.deepEqual(
        advances.slice(advanced).sort(),
        [
          cases.overdue.id,
          cases.away.id,
          cases.receivingDue.id,
          cases.raced.id,
          cases.stalled.id,
        ].sort(),
      );
      assert.deepEqual(
        notifications
          .slice(before)
          .filter((n) => n.kind === "stall")
          .map((n) => [n.details.sessionId, n.details.code, n.summary]),
        [
          [
            cases.stalled.id,
            "SESSION_NOT_STALLED",
            "期限を過ぎた手番を同席者が待っています。保存状態から進められませんでした。",
          ],
        ],
      );
      sessions = [];
    },
  );

  await t.test(
    "決済の異常は継続中に再通知せず、照合できない間は復旧扱いにしない",
    async (t) => {
      execFileSync("docker", [
        "exec",
        container,
        "psql",
        "-U",
        "monitor",
        "-d",
        "monitor",
        "-c",
        "INSERT INTO billing_setting VALUES(ARRAY[gen_random_uuid()])",
      ]);
      const { spawnSync } = childProcess;
      let result = { pending: true, mismatch: true };
      const mock = t.mock.method(
        childProcess,
        "spawnSync",
        (cmd, args, options) => {
          if (args[1] === "gestaloka-local2-caddy-1")
            return { status: 0, stdout: "api-next" };
          if (args[1] === "gestaloka-local2-api-next-1")
            return result
              ? { status: 0, stdout: JSON.stringify(result) }
              : { status: 1, stderr: "private" };
          return spawnSync(cmd, args, options);
        },
      );
      syncBuiltinESMExports();
      t.after(() => {
        mock.mock.restore();
        syncBuiltinESMExports();
      });
      const notices = () => notifications.filter((n) => n.kind === "billing");
      await scan("billing");
      await scan("billing-again");
      assert.equal(notices().length, 2);
      result = null;
      await scan("billing-down");
      assert.equal(notices().length, 3);
      assert.doesNotMatch(JSON.stringify(notices()), /private/);
      result = { pending: false, mismatch: false };
      await scan("billing-recovered");
      assert.equal(notices().length, 6);
      for (const notice of notices().slice(3))
        assert.match(notice.summary, /再確認できました/);
    },
  );

  await t.test("費用通知に未精算の予約時刻範囲と経過時間を載せる", async () => {
    const detected = new Date();
    t.mock.timers.enable({ apis: ["Date"], now: detected });
    const minutesAgo = (minutes) =>
      new Date(detected.getTime() - minutes * 60000).toISOString();
    await json("state/hourly.json", { since: minutesAgo(60) });
    await json("openclaw.json", { decisionCostUsd: 0.003 });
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
        INSERT INTO llm_call(created_at,state,request,response,charged_nano) VALUES
          ('${minutesAgo(30)}','complete','{"role":"world-creation-repeat"}','{"usage":{}}',2500000),
          ('${minutesAgo(30)}','complete','{"role":"world-creation-repeat"}','{"usage":{}}',3500000);
      `,
      },
    );
    process.argv = [process.execPath, script, "hourly"];
    await import(`${pathToFileURL(script).href}?scan=hourly`);
    const notice = notifications.find((n) => n.kind === "costs");
    assert.equal(notice.at, detected.toISOString());
    const [finding, decision] = notice.details.findings;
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
    // 判断モデルの費用は、運用AIの設定にある基準を超えた分だけを数える。
    assert.deepEqual(decision, {
      condition: "F:判断モデルの失敗・費用の変化",
      decisionCostUsd: 0.003,
      calls: 2,
      failed: 0,
      expensive: 1,
    });
  });
});
