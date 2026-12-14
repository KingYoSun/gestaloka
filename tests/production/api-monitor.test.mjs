import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import worker, { check } from "../../infra/production/api-monitor/worker.mjs";

const HEALTH_URL = "https://api.example.test/api/health";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE monitor(name TEXT PRIMARY KEY, data TEXT NOT NULL)");
  t.after(() => db.close());
  const messages = [];
  const env = {
    REPORT_TOKEN: "private-test",
    DB: {
      prepare(sql) {
        const s = db.prepare(sql);
        return {
          all: () => ({ results: s.all() }),
          bind: (...args) => ({ run: () => s.run(...args) }),
        };
      },
    },
    EMAIL: {
      send: async (msg) => {
        messages.push(msg);
      },
    },
  };
  const report = async (lastAt, failedAt = null, token = env.REPORT_TOKEN) =>
    worker.fetch(
      new Request("https://example.test", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify({ lastAt, failedAt, raw: "do-not-send" }),
      }),
      env,
    );
  t.mock.method(console, "log", () => {});
  return { env, report, messages, db };
}

test("APIの連続失敗と主機の報告途絶を区別し、観測できた項目だけ回復する", async (t) => {
  const { env, report, messages, db } = fixture(t);
  const now = Date.now();
  assert.equal((await report(now, null, "bad")).status, 403);
  assert.equal((await report("bad")).status, 400);
  assert.equal((await report(now)).status, 204);
  assert.ok(
    !db.prepare("SELECT data FROM monitor").get().data.includes("do-not-send"),
  );
  const at = JSON.parse(db.prepare("SELECT data FROM monitor").get().data).at;
  for (const [i, ok] of [
    false,
    true,
    false,
    false,
    false,
    false,
    true,
  ].entries()) {
    await check(env, ok, at + i * 60000);
    if (i === 3) assert.equal(messages.length, 0);
  }
  assert.equal((await report(now)).status, 204);
  await check(env, true, Date.now());
  assert.deepEqual(
    messages.map((m) => m.subject),
    [
      "[GESTALOKA] 異常 api",
      "[GESTALOKA] 異常 host",
      "[GESTALOKA] 回復 api",
      "[GESTALOKA] 回復 host",
    ],
  );
  assert.doesNotMatch(JSON.stringify(messages), /do-not-send|private-test/);
});

test("初回報告がないまま5分経過すると通知し、送信失敗を再試行する", async (t) => {
  const { env, messages } = fixture(t);
  const now = Date.now();
  t.mock.method(console, "error", () => {});
  await check(env, true, now);
  t.mock.method(env.EMAIL, "send").mock.mockImplementationOnce(async () => {
    throw Error("secret");
  });
  await check(env, true, now + 300000);
  assert.equal(messages.length, 0);
  await check(env, true, now + 360000);
  assert.equal(messages[0].subject, "[GESTALOKA] 異常 host");
});

test("取得失敗や14時間経過を通知し、次の保管検証が成功するまで回復しない", async (t) => {
  const { env, messages, report } = fixture(t);
  const now = Date.now();
  const hour = 3600000;
  async function observe(lastAt, failedAt) {
    assert.equal((await report(lastAt, failedAt)).status, 204);
    await check(env, true, Date.now());
  }
  await observe(now - 13 * hour);
  assert.equal(messages.length, 0);
  await observe(now - 14 * hour);
  await observe(now - 15 * hour);
  await observe(now - 2 * hour);
  await observe(now - 2 * hour, now - hour);
  await observe(now - 2 * hour, now - hour);
  await observe(null, null);
  assert.equal(messages.length, 3);
  await observe(now, now - hour);
  assert.deepEqual(
    messages.map((m) => m.subject),
    [
      "[GESTALOKA] 異常 backup",
      "[GESTALOKA] 回復 backup",
      "[GESTALOKA] 異常 backup",
      "[GESTALOKA] 回復 backup",
    ],
  );
});

test("公開APIの障害と復旧を記録し、トンネルの切断と再接続の時刻を照合できる", async (t) => {
  const observed = t.mock.method(console, "log", () => {});
  const healthy = () => Response.json({ service: "gestaloka", status: "ok" });
  const fetch = t.mock.method(globalThis, "fetch", healthy);
  fetch.mock.mockImplementationOnce(
    () =>
      new Response("<!DOCTYPE html>", {
        status: 502,
        headers: { "cf-ray": "test-ray" },
      }),
    1,
  );
  const times = [
    "2030-01-02T00:00:00.000Z",
    "2030-01-02T00:01:00.000Z",
    "2030-01-02T00:02:00.000Z",
  ];
  t.mock.timers.enable({ apis: ["Date"] });
  for (const at of times) {
    t.mock.timers.setTime(Date.parse(at));
    await worker.scheduled({}, { HEALTH_URL });
  }

  assert.equal(fetch.mock.callCount(), 3);
  for (const {
    arguments: [url, options],
  } of fetch.mock.calls) {
    assert.equal(url, HEALTH_URL);
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "manual");
  }
  const records = observed.mock.calls.map(({ arguments: [record] }) => record);
  assert.deepEqual(records, [
    {
      event: "api_probe",
      at: times[0],
      ok: true,
      status: 200,
      cfRay: null,
      failure: null,
    },
    {
      event: "api_probe",
      at: times[1],
      ok: false,
      status: 502,
      cfRay: "test-ray",
      failure: "http_status",
    },
    {
      event: "api_probe",
      at: times[2],
      ok: true,
      status: 200,
      cfRay: null,
      failure: null,
    },
  ]);

  const disconnectedAt = "2030-01-02T00:00:40.000Z";
  const reconnectedAt = "2030-01-02T00:01:40.000Z";
  const [before, failed, recovered] = records;
  assert.ok(before.at < disconnectedAt && disconnectedAt < failed.at);
  assert.ok(failed.at < reconnectedAt && reconnectedAt < recovered.at);
});

test("HTTP 200 のHTMLとHTTP応答を得られない障害を記録する", async (t) => {
  const observed = t.mock.method(console, "log", () => {});
  const fetch = t.mock.method(globalThis, "fetch", () => {
    throw new TypeError("fetch failed");
  });
  fetch.mock.mockImplementationOnce(
    () =>
      new Response("<!DOCTYPE html>", { headers: { "cf-ray": "test-ray" } }),
    0,
  );

  await worker.scheduled({}, { HEALTH_URL });
  await worker.scheduled({}, { HEALTH_URL });

  assert.deepEqual(
    observed.mock.calls.map(
      ({ arguments: [{ ok, status, cfRay, failure }] }) => [
        ok,
        status,
        cfRay,
        failure,
      ],
    ),
    [
      [false, 200, "test-ray", "invalid_health"],
      [false, null, null, "fetch_error"],
    ],
  );
});
