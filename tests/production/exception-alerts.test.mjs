import childProcess from "node:child_process";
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
import { pathToFileURL } from "node:url";
import { readExceptionBatch } from "../../infra/production/monitor/exception-log-reader.mjs";

import assert from "node:assert/strict";
import { test } from "node:test";
import { pollExceptionAlerts } from "../../infra/production/monitor/exception-alerts.mjs";

const minute = 60_000;
const epoch = Date.parse("2040-01-01T10:00:00Z");
const at = (minutes) => epoch + minutes * minute;
const worlds = [
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
];
const event = (minutes, extra = {}) => ({
  world: worlds[0],
  service: "api",
  category: "internal_error",
  at: at(minutes),
  ...extra,
});
const life = (minutes, kind, generation = 1, slot = "worker") => ({
  at: at(minutes),
  kind,
  generation,
  slot,
});
const maintenance = (start, end, expectedEnd = 30, slots = ["worker"]) => ({
  start: at(start),
  end: end === null ? null : at(end),
  expectedEnd: at(expectedEnd),
  slots,
});

function monitor() {
  const sent = [];
  let saved = {},
    cursor = 0;
  return {
    sent,
    get state() {
      return saved;
    },
    async tick(
      minutes,
      inputs = {},
      deliver = async (body) => sent.push(body),
    ) {
      await pollExceptionAlerts({
        state: structuredClone(saved),
        now: at(minutes),
        batch: inputs && {
          events: [],
          lifecycle: [],
          plans: [],
          gaps: [],
          cursor: ++cursor,
          ...inputs,
        },
        save: async (state) => {
          saved = structuredClone(state);
        },
        deliver,
      });
    },
  };
}

test("A1、A2、A22　集約を60分ごとに送り、途切れた後の新着で初報を作る", async () => {
  const m = monitor();
  for (let i = 0; i <= 240; i++)
    await m.tick(i, { events: i < 150 ? [event(i)] : [] });
  assert.deepEqual(
    m.sent.map(({ at: created, details: d }) => [
      (Date.parse(created) - epoch) / minute,
      d.count,
    ]),
    [
      [0, 1],
      [60, 60],
      [120, 60],
      [180, 29],
    ],
  );
  const restarted = monitor();
  for (let i = 0; i <= 80; i++)
    await restarted.tick(i, {
      events: [0, 10, 80].includes(i) ? [event(i)] : [],
    });
  assert.deepEqual(
    restarted.sent.map(({ at: created, details: d }) => [
      (Date.parse(created) - epoch) / minute,
      d.count,
    ]),
    [
      [0, 1],
      [60, 1],
      [80, 1],
    ],
  );
});

test("A3、A6、A7　世界・サービス・分類を分け、読取失敗200と503の記録をまとめる", async () => {
  const m = monitor();
  await m.tick(0, {
    events: worlds.flatMap((world) =>
      ["api", "worker"].map((service) => event(0, { world, service })),
    ),
  });
  assert.deepEqual(
    m.sent.map(({ details: d }) => [d.world, d.service, d.count]),
    worlds.flatMap((world) =>
      ["api", "worker"].map((service) => [world, service, 1]),
    ),
  );
  const choices = monitor();
  await choices.tick(1, {
    events: [
      event(0, { category: "input-rejection" }),
      event(0, { category: "dependency_read_failed", status: 503 }),
      event(1, { category: "dependency_read_failed", status: 200 }),
    ],
  });
  assert.deepEqual(
    choices.sent.map(({ details: d }) => [d.category, d.count]),
    [["dependency_read_failed", 2]],
  );
});

test("A4、A5　原因未確認の3件を時計の区切りに関係なく5分で数える", async () => {
  const m = monitor();
  const unknown = (i) => event(i, { category: "unknown_format_error" });
  await m.tick(3, { events: [unknown(3)] });
  await m.tick(4, { events: [unknown(4)] });
  assert.deepEqual(m.sent, []);
  await m.tick(6, { events: [unknown(6)] });
  assert.deepEqual(
    m.sent.map(({ at: created, details: d }) => [created, d.count, d.period]),
    [
      [
        new Date(at(6)).toISOString(),
        3,
        {
          from: new Date(at(3)).toISOString(),
          to: new Date(at(6)).toISOString(),
        },
      ],
    ],
  );
});

test("A8、A9　正常停止のない再起動1回を知らせ、続く再起動の残数を送る", async () => {
  const m = monitor();
  await m.tick(0, { lifecycle: [life(0, "start")] });
  for (let i = 1; i <= 62; i++)
    await m.tick(i, {
      lifecycle:
        i <= 10 ? [life(i, "start", i + 1)] : [life(i, "heartbeat", 11)],
    });
  assert.deepEqual(
    m.sent.map(({ details: d }) => [d.category, d.count]),
    [
      ["unexpected-restart", 1],
      ["unexpected-restart", 9],
    ],
  );
});

test("A10　途絶と復旧を繰り返し、同じ起動を異常再起動に重ねない", async () => {
  const m = monitor();
  await m.tick(0, { lifecycle: [life(0, "start")] });
  await m.tick(3);
  await m.tick(10, { lifecycle: [life(10, "start", 2)] });
  await m.tick(40, { lifecycle: [life(40, "heartbeat", 2)] });
  await m.tick(43);
  await m.tick(50, { lifecycle: [life(50, "start", 3)] });
  assert.deepEqual(
    m.sent.map(({ details: d }) => d.category),
    [
      "interruption",
      "interruption-recovered",
      "interruption",
      "interruption-recovered",
    ],
  );
});

test("A11〜A13　配備・バックアップの控えを後から読み、予定超過も検知する", async () => {
  const m = monitor();
  await m.tick(11, {
    lifecycle: [
      life(-1, "start"),
      life(1, "stop"),
      life(10, "start", 2),
      life(11, "heartbeat", 2),
    ],
    plans: [maintenance(0, 10)],
    events: [event(4)],
  });
  assert.deepEqual(
    m.sent.map(({ details: d }) => d.category),
    ["internal_error"],
  );
  for (const [deadline, plan] of [
    [10, maintenance(0, 10)],
    [30, maintenance(0, null)],
  ]) {
    const absent = monitor();
    await absent.tick(2, {
      plans: [plan],
      lifecycle: [life(-1, "start"), life(1, "stop")],
    });
    await absent.tick(deadline + 2, { plans: [plan] });
    assert.deepEqual(absent.sent, []);
    await absent.tick(deadline + 3, { plans: [plan] });
    assert.deepEqual(
      absent.sent.map(({ details: d }) => d.category),
      ["interruption"],
    );
  }
});

test("A15〜A17　中断明けの記録を1回だけ数え、欠測は正常ゼロと区別する", async () => {
  const m = monitor();
  const events = [event(1), event(3), event(9)];
  await m.tick(10, { events, cursor: { segment: 1, offset: 30 } });
  assert.deepEqual(m.state.cursor, { segment: 1, offset: 30 });
  await m.tick(11, { events: [], cursor: m.state.cursor });
  assert.deepEqual(
    m.sent.map(({ details: d }) => d.count),
    [3],
  );
  const missing = monitor();
  for (let i = 0; i <= 60; i++)
    await missing.tick(i, { lifecycle: [life(i, "heartbeat")] });
  assert.deepEqual(missing.sent, []);
  await missing.tick(70, {
    gaps: [event(61)],
    lifecycle: [life(70, "heartbeat")],
  });
  await missing.tick(71, { lifecycle: [life(71, "heartbeat")] });
  assert.deepEqual(
    missing.sent.map(({ details: d }) => d.category),
    ["monitor-gap", "monitor-gap-recovered"],
  );
});

test("A18、A19　3時間の失敗でも同じ識別子・内容を再送し、新着は失わない", async () => {
  const m = monitor();
  const failed = [];
  const fail = async (body) => {
    failed.push(body);
    throw Error("synthetic transport failure");
  };
  for (let i = 0; i <= 180; i++) await m.tick(i, { events: [event(i)] }, fail);
  assert(
    failed.every((body) => JSON.stringify(body) === JSON.stringify(failed[0])),
  );
  assert.equal(Object.values(m.state.groups)[0].total.count, 180);
  await m.tick(181);
  await m.tick(182);
  assert.deepEqual(m.sent[0], failed[0]);
  assert.deepEqual(
    m.sent.map(({ details: d }) => d.count),
    [1, 180],
  );
});

test("A20、A21　内部控えと余分な入力を通知に出さず、切替中の片方の途絶を検知する", async () => {
  const m = monitor();
  const marker = "fake-secret-needle";
  await m.tick(0, {
    events: [
      event(0, { message: marker, id: marker, request: { text: marker } }),
    ],
    lifecycle: [life(0, "start", 1, "api"), life(0, "start", 1, "api-next")],
  });
  for (let i = 1; i <= 4; i++)
    await m.tick(i, {
      lifecycle: [life(i, "heartbeat", 1, "api")],
    });
  assert.deepEqual(
    m.sent.map(({ details: d }) => d.category),
    ["internal_error", "monitor-gap"],
  );
  assert.deepEqual(Object.keys(m.sent[1].details), [
    "world",
    "service",
    "period",
    "category",
    "count",
  ]);
  assert(!JSON.stringify(m.sent).includes("api-next"));
  assert(!JSON.stringify({ state: m.state, sent: m.sent }).includes(marker));
});

async function logFixture(t) {
  const root = await mkdtemp(join(tmpdir(), "gestaloka-exception-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const generation = randomUUID();
  await writeFile(join(root, "generation"), generation + "\n");
  async function stream(
    name,
    segments,
    lastSegment = segments.at(-1)?.id ?? 0,
  ) {
    const directory = join(root, name);
    await mkdir(directory, { recursive: true });
    const index = { lastSegment, segments: [] };
    for (const { id, entries, suffix = "", commitSuffix = false } of segments) {
      const value = entries
        .map(({ entry, savedAt }) => JSON.stringify({ savedAt, entry }) + "\n")
        .join("");
      await writeFile(join(directory, id + ".jsonl"), value + suffix);
      index.segments.push({
        id,
        bytes: Buffer.byteLength(value + (commitSuffix ? suffix : "")),
      });
    }
    await writeFile(join(directory, "index.json"), JSON.stringify(index));
  }
  const saved = (entry, time) => ({
    entry,
    savedAt: new Date(time).toISOString(),
  });
  const stored = (minutes, extras = {}) =>
    saved(
      {
        at: new Date(at(minutes)).toISOString(),
        world: worlds[0],
        service: "api",
        operation: "架空の処理",
        classification: "internal_error",
        revision: "unknown",
        code: null,
        ...extras,
      },
      at(minutes + 0.25),
    );
  const control = (kind, minutes, fields = {}, savedMinutes = minutes) =>
    saved(
      { kind, at: new Date(at(minutes)).toISOString(), ...fields },
      at(savedMinutes),
    );
  return { root, stream, control, stored };
}

test("共有形式　確定位置、UTF-8、読了済み削除と未読削除を区別する", async (t) => {
  const log = await logFixture(t);
  const stream = worlds[0] + "/api";
  await log.stream("monitor", []);
  const records = [log.stored(1), log.stored(2)];
  await log.stream(stream, [{ id: 1, entries: records, suffix: "{未完" }]);
  const first = readExceptionBatch(log.root, {}, at(2.5));
  const bytes = first.cursor.positions[stream].offset;
  assert.deepEqual(
    first.events.map(({ at }) => at),
    [at(1), at(2)],
  );
  assert.equal(
    bytes,
    Buffer.byteLength(
      records
        .map(
          (record) =>
            JSON.stringify({
              savedAt: record.savedAt,
              entry: record.entry,
            }) + "\n",
        )
        .join(""),
    ),
  );
  const state = { cursor: first.cursor };
  assert.deepEqual(readExceptionBatch(log.root, state, at(3)).events, []);
  await log.stream("monitor", [
    {
      id: 1,
      entries: [log.control("deleted", 3, { stream, segment: 1, bytes })],
    },
  ]);
  await log.stream(stream, [{ id: 2, entries: [log.stored(4)] }]);
  const afterDelete = readExceptionBatch(log.root, state, at(4.5));
  assert.deepEqual(afterDelete.gaps, []);
  assert.deepEqual(
    afterDelete.events.map(({ at }) => at),
    [at(4)],
  );

  await log.stream("monitor", [
    {
      id: 1,
      entries: [
        log.control("deleted", 3, { stream, segment: 1, bytes: bytes + 128 }),
      ],
    },
  ]);
  const missed = readExceptionBatch(log.root, state, at(4.5));
  assert.equal(missed.gaps.length, 1);
  assert.deepEqual(
    missed.events.map(({ at }) => at),
    [at(4)],
  );

  await log.stream(stream, [], 3);
  const missingTail = readExceptionBatch(
    log.root,
    { cursor: afterDelete.cursor },
    at(8),
  );
  assert.equal(missingTail.gaps.length, 1);
  assert.deepEqual(
    readExceptionBatch(log.root, { cursor: missingTail.cursor }, at(9)).gaps,
    [],
  );
});

test("A11　正常停止の控えがなくても最後の稼働が計画内なら終了直後の起動を通知しない", async (t) => {
  const log = await logFixture(t);
  const id = randomUUID();
  const source = { slot: "worker", generation: randomUUID() };
  await log.stream("monitor", [
    {
      id: 1,
      entries: [
        log.control("start", -1, { source }),
        log.control("planned_stop_start", 0, {
          id,
          reason: "backup",
          plannedUntil: new Date(at(30)).toISOString(),
          slots: ["worker"],
        }),
        log.control("heartbeat", 1, { source }),
        log.control("planned_stop_end", 4, { id }),
      ],
    },
  ]);
  const m = monitor();
  const first = readExceptionBatch(log.root, {}, at(4));
  await m.tick(4, first);
  await log.stream("monitor", [
    {
      id: 2,
      entries: [
        log.control("start", 4.1, {
          source: { slot: "worker", generation: randomUUID() },
        }),
      ],
    },
  ]);
  // The previous segment has rotated, but the stop interval in the monitor
  // state still determines the start that arrives in the next poll.
  const after = await readFile(join(log.root, "monitor", "1.jsonl"), "utf8");
  await writeFile(
    join(log.root, "monitor", "index.json"),
    JSON.stringify({
      lastSegment: 2,
      segments: [
        { id: 1, bytes: Buffer.byteLength(after) },
        {
          id: 2,
          bytes: (await readFile(join(log.root, "monitor", "2.jsonl"))).length,
        },
      ],
    }),
  );
  await m.tick(5, readExceptionBatch(log.root, m.state, at(5)));
  assert.deepEqual(m.sent, []);
});

test("A14　既存のDB照会が失敗しても毎分の入口で例外と再起動を通知する", async (t) => {
  const log = await logFixture(t);
  const actual = Date.now();
  await log.stream(worlds[0] + "/api", [
    {
      id: 1,
      entries: [
        log.stored(0, {
          at: new Date(actual - 30_000).toISOString(),
        }),
      ],
    },
  ]);
  await log.stream("monitor", [
    {
      id: 1,
      entries: [45_000, 10_000].map((ago) => ({
        savedAt: new Date(actual - ago).toISOString(),
        entry: {
          kind: "start",
          at: new Date(actual - ago).toISOString(),
          source: { slot: "worker", generation: randomUUID() },
        },
      })),
    },
  ]);
  await setupMonitor(log);
  await writeFile(
    join(log.root, "state", "outbox-critical.json"),
    JSON.stringify(
      Array.from({ length: 50 }, (_, i) => ({
        event: "earlier-notification",
        i,
      })),
    ),
  );
  const spawn = childProcess.spawn;
  let reports = "",
    dbReads = 0;
  t.mock.method(childProcess, "spawn", (program, args) => {
    assert.equal(program, "flock");
    const child = spawn(args[4], args.slice(5), {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => {
      reports += chunk;
    });
    return child;
  });
  t.mock.method(childProcess, "spawnSync", (program, args) => {
    if (program === "flock" || args[0] === "ps")
      return { status: 0, stdout: "" };
    assert.equal(args[0], "exec");
    dbReads++;
    return { status: 1, stderr: "synthetic DB stopped" };
  });
  t.mock.method(console, "log", () => {});
  syncBuiltinESMExports();
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  try {
    process.argv = [
      process.execPath,
      join(log.root, "monitor.mjs"),
      "critical",
      "--dry",
    ];
    await import(pathToFileURL(join(log.root, "monitor.mjs")).href);
    assert.equal(process.exitCode, 1);
  } finally {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.equal(dbReads, 1);
  assert.deepEqual(
    reports
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).details.category),
    ["internal_error", "unexpected-restart"],
  );
});

async function setupMonitor(log) {
  const monitorFiles = [
    "monitor.mjs",
    "exception-alerts.mjs",
    "exception-log-reader.mjs",
    "runtime-log-format.mjs",
  ];
  for (const file of monitorFiles)
    await copyFile(
      new URL("../../infra/production/monitor/" + file, import.meta.url),
      join(log.root, file),
    );
  await mkdir(join(log.root, "state"));
  await writeFile(join(log.root, "client-id"), "synthetic-client");
  await writeFile(
    join(log.root, "exception-alerts.json"),
    JSON.stringify({ enabled: true, root: log.root }),
  );
  return join(log.root, "monitor.mjs");
}

test("疎通　架空の例外1件を既存のWebhook経路で模擬受信する", async (t) => {
  const log = await logFixture(t);
  await log.stream("monitor", []);
  await log.stream(worlds[0] + "/api", [{ id: 1, entries: [log.stored(0)] }]);
  const fixture = await setupMonitor(log);
  await mkdir(join(log.root, "keys"));
  await writeFile(join(log.root, "keys", "webhook"), "synthetic-key");
  await writeFile(
    join(log.root, "config.json"),
    JSON.stringify({ url: "https://synthetic.example.test" }),
  );
  const received = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    received.push([
      url,
      options.headers["Idempotency-Key"],
      JSON.parse(options.body),
    ]);
    return new Response(null, { status: 204 });
  });
  const args = process.argv;
  try {
    process.argv = [process.execPath, fixture, "exception-alerts"];
    await import(pathToFileURL(fixture).href);
  } finally {
    process.argv = args;
  }
  assert.equal(received.length, 1);
  const [[url, key, body]] = received;
  assert.equal(url, "https://synthetic.example.test");
  assert.equal(key, body.caseKey);
  assert.deepEqual(body.details, {
    world: worlds[0],
    service: "api",
    period: {
      from: new Date(at(0)).toISOString(),
      to: new Date(at(0)).toISOString(),
    },
    category: "internal_error",
    count: 1,
  });
  const state = JSON.parse(
    await readFile(join(log.root, "state", "exception-alerts.json"), "utf8"),
  );
  assert.equal(Object.values(state.groups)[0].pending, undefined);
});

test("A16　破棄の控えを既読位置と同時に保存し、復帰後に同じ欠測を数えない", async (t) => {
  const log = await logFixture(t);
  await log.stream("monitor", [
    {
      id: 1,
      entries: [
        log.control("dropped", 2, {
          from: new Date(at(0)).toISOString(),
          until: new Date(at(2)).toISOString(),
          world: worlds[1],
          service: "worker",
          count: 6,
        }),
      ],
    },
  ]);
  const m = monitor();
  for (let i = 2; i <= 4; i++)
    await m.tick(i, readExceptionBatch(log.root, m.state, at(i)));
  assert.deepEqual(
    m.sent.map(({ details: d }) => [d.world, d.service, d.category, d.count]),
    [
      [worlds[1], "worker", "monitor-gap", 1],
      [worlds[1], "worker", "monitor-gap-recovered", 1],
    ],
  );
});

test("A11　最後の控えが計画停止の開始直前でも、終了直後の起動は発報しない", async () => {
  const plans = [maintenance(0, 4)];
  const beforeStop = [life(-1.5, "start"), life(-0.5, "heartbeat")];
  const restart = life(4.1, "start", 2);
  const during = monitor();
  await during.tick(-0.5, { lifecycle: beforeStop });
  await during.tick(3, { plans });
  await during.tick(5, { plans, lifecycle: [restart] });
  assert.deepEqual(during.sent, [], "監視が計画停止の前後に動いていた場合");

  const replay = monitor();
  await replay.tick(5, { plans, lifecycle: [...beforeStop, restart] });
  assert.deepEqual(replay.sent, [], "計画停止の後に控えを初めて読む場合");
});

test("A11　計画停止後に稼働していたワーカーの異常な再起動は知らせる", async () => {
  const m = monitor();
  await m.tick(5, {
    plans: [maintenance(0, 4)],
    lifecycle: [
      life(-0.5, "start"),
      life(4.1, "heartbeat"),
      life(4.8, "start", 2),
    ],
  });
  assert.deepEqual(
    m.sent.map(({ details }) => [details.category, details.count]),
    [["unexpected-restart", 1]],
  );
});

async function restartFixture(t) {
  const log = await logFixture(t);
  const m = monitor();
  const entries = [];
  return {
    sent: m.sent,
    control(kind, seconds, fields, savedSeconds = seconds) {
      entries.push(log.control(kind, seconds / 60, fields, savedSeconds / 60));
    },
    start(seconds, savedSeconds = seconds) {
      this.control(
        "start",
        seconds,
        {
          source: { slot: "worker", generation: randomUUID() },
        },
        savedSeconds,
      );
    },
    async tick(seconds) {
      await log.stream("monitor", [{ id: 1, entries }]);
      const minutes = seconds / 60;
      await m.tick(minutes, readExceptionBatch(log.root, m.state, at(minutes)));
    },
  };
}

test("A11　起動の直後に確認しても、後から揃う計画停止の控えで再起動通知を抑える", async (t) => {
  for (const initialPoll of [10.1, 15.1]) {
    await t.test(
      `起動の保存後 ${(initialPoll - 10).toFixed(1)} 秒に確認`,
      async (t) => {
        const f = await restartFixture(t);
        f.start(0);
        await f.tick(0);
        f.start(9, 10);
        if (initialPoll < 11) {
          await f.tick(initialPoll);
          assert.deepEqual(f.sent, []);
        }
        const id = randomUUID();
        f.control(
          "planned_stop_start",
          1,
          {
            id,
            reason: "deploy",
            plannedUntil: new Date(at(0.5)).toISOString(),
            slots: ["worker"],
          },
          11,
        );
        f.control("planned_stop_end", 11, { id }, 11.1);
        await f.tick(initialPoll + (initialPoll < 11 ? 60 : 0));
        assert.deepEqual(f.sent, []);
      },
    );
  }
});

test("A8　計画のない再起動は、保存から2分以内に1件知らせる", async (t) => {
  const f = await restartFixture(t);
  f.start(0);
  await f.tick(0);
  f.start(9, 10);
  await f.tick(10.1);
  assert.deepEqual(f.sent, []);
  await f.tick(70.1);
  await f.tick(130.1);
  assert.equal(f.sent.length, 1);
  const [{ at: createdAt, details }] = f.sent;
  assert.equal(details.category, "unexpected-restart");
  assert.equal(details.count, 1);
  assert.equal(details.period.from, new Date(at(9 / 60)).toISOString());
  assert(Date.parse(createdAt) - at(10 / 60) <= 120_000);
});

test("条件4　1回の途絶が後続の異常再起動を隠さない", async (t) => {
  const cases = [
    {
      name: "起動から別の起動",
      records: [life(10, "start", 2), life(10.5, "start", 3)],
      restarts: 1,
    },
    {
      name: "稼働から別の起動",
      records: [life(10, "heartbeat"), life(10.5, "start", 2)],
      restarts: 1,
    },
    {
      name: "起動から正常停止と起動",
      records: [
        life(10, "start", 2),
        life(10.25, "stop", 2),
        life(10.5, "start", 3),
      ],
      restarts: 0,
    },
    {
      name: "起動から計画停止中の起動",
      records: [life(10, "start", 2), life(10.5, "start", 3)],
      plans: [maintenance(10.25, 10.75)],
      restarts: 0,
    },
  ];
  for (const { name, records, plans = [], restarts } of cases) {
    for (const split of [false, true]) {
      await t.test(
        name + (split ? "を別々に読む" : "を一度に読む"),
        async () => {
          const m = monitor();
          await m.tick(0, { lifecycle: [life(0, "start")] });
          await m.tick(3);
          if (split) await m.tick(10, { lifecycle: records.slice(0, 1) });
          await m.tick(11, {
            lifecycle: split ? records.slice(1) : records,
            plans,
          });
          await m.tick(12, { plans });
          const categories = m.sent.map(({ details }) => details.category);
          assert.equal(
            categories.filter((x) => x === "interruption").length,
            1,
          );
          assert.equal(
            categories.filter((x) => x === "interruption-recovered").length,
            1,
          );
          assert.equal(
            categories.filter((x) => x === "unexpected-restart").length,
            restarts,
          );
        },
      );
    }
  }
});

test("条件6　稼働元を交代後の世代で追い、起動が欠けた新しい世代を受け入れる", async (t) => {
  for (const slot of ["api", "worker"]) {
    for (const delivery of [
      "同じ巡回",
      "次の巡回",
      "旧世代の稼働継続",
      "新世代の起動欠測",
    ]) {
      await t.test(slot + " " + delivery, async () => {
        const m = monitor();
        const newKind = delivery === "新世代の起動欠測" ? "heartbeat" : "start";
        const next = life(1, newKind, 2, slot);
        const oldBeat = life(1.5, "heartbeat", 1, slot);
        const companion = (minutes) =>
          slot === "api" ? [life(minutes, "heartbeat", 1, "api-next")] : [];
        await m.tick(0, {
          lifecycle: [life(0, "start", 1, slot), ...companion(0)],
        });
        if (delivery === "同じ巡回") {
          await m.tick(2, { lifecycle: [next, oldBeat, ...companion(2)] });
        } else {
          await m.tick(1, { lifecycle: [next] });
          if (delivery !== "新世代の起動欠測")
            await m.tick(2, { lifecycle: [oldBeat, ...companion(2)] });
        }
        if (delivery === "旧世代の稼働継続")
          await m.tick(3, {
            lifecycle: [life(3, "heartbeat", 1, slot), ...companion(3)],
          });
        const category = slot === "api" ? "monitor-gap" : "interruption";
        const outages = () =>
          m.sent.filter(({ details }) => details.category === category);
        await m.tick(3.9, { lifecycle: companion(3.9) });
        assert.equal(outages().length, 0);
        await m.tick(4, { lifecycle: companion(4) });
        assert.equal(m.state.sources[slot].generation, 2);
        assert.equal(outages().length, 1);
        assert.equal(
          outages()[0].details.period.from,
          new Date(at(4)).toISOString(),
        );
      });
    }
  }
});

test("条件8　初回や状態消失後も削除を検知し、次回に1度だけ復旧する", async (t) => {
  for (const scenario of [
    "世界の記録",
    "監視用の控え",
    "削除なし",
    "監視状態を消失",
  ]) {
    await t.test(scenario, async (t) => {
      const log = await logFixture(t);
      const stream = worlds[0] + "/api";
      const removedWorld =
        scenario === "世界の記録" || scenario === "監視状態を消失";
      const removedMonitor = scenario === "監視用の控え";
      if (scenario === "監視状態を消失") {
        await log.stream("monitor", []);
        await log.stream(stream, [{ id: 1, entries: [log.stored(0)] }]);
        const previous = monitor();
        await previous.tick(0.5, readExceptionBatch(log.root, {}, at(0.5)));
        assert.deepEqual(
          previous.sent.map(({ details }) => details.category),
          ["internal_error"],
        );
      }
      await log.stream(
        "monitor",
        removedMonitor
          ? []
          : removedWorld
            ? [
                {
                  id: 1,
                  entries: [
                    log.control("deleted", 1, {
                      stream,
                      segment: 1,
                      bytes: 100,
                    }),
                  ],
                },
              ]
            : [],
        removedMonitor ? 2 : undefined,
      );
      await log.stream(
        stream,
        scenario === "削除なし"
          ? []
          : [
              {
                id: removedWorld ? 2 : 1,
                entries: [log.stored(1)],
              },
            ],
      );
      const m = monitor();
      const count = (category) =>
        m.sent.filter(({ details }) => details.category === category).length;
      const expected = removedMonitor ? 2 : Number(removedWorld);
      await m.tick(2, readExceptionBatch(log.root, {}, at(2)));
      assert.equal(count("monitor-gap"), expected);
      assert.equal(count("internal_error"), scenario === "削除なし" ? 0 : 1);
      await m.tick(3, readExceptionBatch(log.root, m.state, at(3)));
      await m.tick(4, readExceptionBatch(log.root, m.state, at(4)));
      assert.equal(count("monitor-gap"), expected);
      assert.equal(count("monitor-gap-recovered"), expected);
    });
  }
});

test("条件4　途絶前の遅着は復旧にせず、後の稼働で一度だけ復旧する", async (t) => {
  for (const recovered of [false, true]) {
    await t.test(
      recovered ? "遅着の後に新しい稼働が届く" : "遅着の後も停止",
      async () => {
        const m = monitor();
        const categories = () => m.sent.map(({ details }) => details.category);
        await m.tick(0, { lifecycle: [life(0, "start")] });
        await m.tick(3);
        assert.deepEqual(categories(), ["interruption"]);

        // Even if this older heartbeat is less than three minutes old when read,
        // it predates the outage already reported.
        await m.tick(recovered ? 3.25 : 3.5, {
          lifecycle: [life(0.5, "heartbeat")],
        });
        await m.tick(4);
        assert.deepEqual(categories(), ["interruption"]);

        if (recovered) await m.tick(5, { lifecycle: [life(4.5, "heartbeat")] });
        await m.tick(6);
        assert.deepEqual(
          categories(),
          recovered
            ? ["interruption", "interruption-recovered"]
            : ["interruption"],
        );
      },
    );
  }
});
