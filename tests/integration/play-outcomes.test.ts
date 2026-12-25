import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { WorldAccess } from "@gestaloka/server/access";
import type { PlayOutcomesReport } from "@gestaloka/contracts";
import type { z } from "zod";
import { readPlayOutcomes } from "../../packages/server/src/runtime/play-outcomes.js";
import { readPlayUsage } from "../../packages/server/src/runtime/play-usage.js";
import { fixtureAuth } from "../support/auth.js";
import { fixtureRuntime } from "../support/provider.js";
import { isolatedDatabases } from "../support/isolated-db.js";

const isolated = isolatedDatabases(),
  scope = `outcomes-${randomUUID()}`,
  db = isolated.databases.postgres;
// 日本時間の月曜0時から1週間。
const week = {
  from: "2026-01-05T00:00:00+09:00",
  to: "2026-01-12T00:00:00+09:00",
};
const inWeek = "2026-01-06T12:00:00+09:00";
let admin: string,
  access: WorldAccess,
  auth: Awaited<ReturnType<typeof fixtureAuth>>;
beforeAll(async () => {
  await isolated.setup();
  const { runtime } = await fixtureRuntime(scope, (c) => c, isolated.databases);
  auth = await fixtureAuth(db);
  admin = (await auth.person()).id;
  access = new WorldAccess(runtime);
  await access.setup();
}, 60000);
afterAll(async () => {
  for (const suffix of [
    "",
    "-play",
    "-scenes",
    "-joins",
    "-shared-scenes",
    "-scene-deadlines",
  ])
    await isolated.databases.queue.deleteQueue(`e2e-${scope}${suffix}`);
  await isolated.databases.queue.stop();
  await isolated.close();
}, 60000);

const newWorld = async () => {
  const { id } = await access.create(admin, {
    requestId: randomUUID(),
    prompt: "集計の検証",
    budgetUsd: 10,
  });
  // 世界の確定記録は置き換えた読み取りで返すので、実際のグラフは作らない。
  await db.query("UPDATE world_construction SET world_id=$2 WHERE id=$1", [
    id,
    randomUUID(),
  ]);
  return id;
};
type Saved = Record<string, unknown>;
type Fixture = {
  command?: string | null;
  at?: string | null;
  result?: Saved;
  outcome?: Saved;
  rolls?: Saved[];
  sp?: number;
  spReset?: string;
  trace?: Saved;
  user?: string | null;
};
const add = async (world: string, f: Fixture) => {
  const id = randomUUID(),
    user = f.user === undefined ? randomUUID() : f.user;
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,received_at,result,outcome,creation_rolls,sp_user,sp_reset,sp_amount,reservation)
     VALUES($1,$2,$3,'架空',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      randomUUID(),
      world,
      user,
      f.command === undefined ? "update" : f.command,
      f.at === undefined ? inWeek : f.at,
      f.result,
      f.outcome,
      f.rolls && JSON.stringify(f.rolls),
      f.sp ? (user ?? randomUUID()) : null,
      f.spReset ?? null,
      f.sp ?? 1,
      f.trace,
    ],
  );
  return id;
};
const saved = (more: Saved = {}): Saved => ({ state: "accepted", ...more });
const won = { outcome: { success: true } },
  lost = { outcome: { success: false } };
const committing = (...ids: string[]) => ({
  receipts: async (_: string, wanted: string[]) =>
    ids
      .filter((id) => wanted.includes(id))
      .map((commitId) => ({ commitId, changes: { nodes: [], edges: [] } })),
});
const store = (...ids: string[]) =>
  committing(...ids) as unknown as Parameters<typeof readPlayOutcomes>[1];
type Report = z.infer<typeof PlayOutcomesReport>;
const source = { observedAt: "2026-01-20T00:00:00.000Z", graph: randomUUID() };
const read = (
  worldId: string,
  {
    query = {},
    receipts = store(),
    observedAt = source.observedAt,
    ...options
  }: {
    query?: object;
    receipts?: ReturnType<typeof store>;
    observedAt?: string;
    limit?: number;
    timeoutMs?: number;
  } = {},
) =>
  readPlayOutcomes(
    db,
    receipts,
    { worldId, ...week, ...query },
    { ...source, observedAt },
    options,
  );
const counted = (totals: Report["totals"]) =>
  Object.fromEntries(
    Object.entries(totals!).map(([name, value]) => [
      name,
      value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).filter(([, n]) => n !== 0))
        : value,
    ]),
  );

test("1週間の申請を手集計どおりに分類し、どの分類の合計も母数と合う", async () => {
  const world = await newWorld(),
    [a, b] = [randomUUID(), randomUUID()];
  const one = (fit?: boolean | null) => ({
    candidates: [{ id: a, index: 0 }],
    ...(fit !== undefined && { fits: [fit] }),
  });
  const to = (id: string, requirement = 0, done = true) => ({
    advanced: { counted: done, reservationId: id, requirement },
  });
  const u = (f: Fixture) => add(world, f);
  // 1 判定時の対象Aに加算。
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a) }),
    trace: { ...one(true), chosen: 1, end: "counted" },
  });
  // 2 Aで判定し、加算と支払いがどちらもB。支払い元と加算先が同じでも、対象は違う。
  await u({
    sp: 1,
    result: saved({ ...won, ...to(b) }),
    trace: {
      candidates: [
        { id: a, index: 0 },
        { id: b, index: 0 },
      ],
      fits: [true, false],
      chosen: 1,
      end: "counted",
      paid: "now",
    },
  });
  // 3 予約は同じで、要件が違う。
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a, 1) }),
    trace: { ...one(true), chosen: 1, end: "counted" },
  });
  // 4 対象の記録がない旧記録。 5 版をまたいだ部分記録。
  await u({ sp: 1, result: saved({ ...won, ...to(a) }) });
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a) }),
    trace: { end: "counted" },
  });
  // 6 手番終了の精算。判定に成功していても、加算の記録がないので加算と数えない。
  await u({
    sp: 1,
    result: saved(won),
    trace: { ...one(true), chosen: 1, end: "turn_ended", escrow: 2 },
  });
  // 7 判定に失敗。 8 一致なし。 9 判断できない。 10 予約が終わっていた。
  await u({
    sp: 1,
    result: saved({ ...lost, ...to(a, 0, false) }),
    trace: { ...one(true), chosen: 1, end: "failed" },
  });
  for (const fit of [false, null])
    await u({
      sp: 1,
      result: saved({ ...won, advanced: { counted: false } }),
      trace: { ...one(fit), chosen: null, end: "no_match" },
    });
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a, 0, false) }),
    trace: { ...one(true), chosen: 1, end: "closed" },
  });
  // 11 探して候補0件。 12 候補を探さない申請。 13 予約を作る申請。
  await u({ sp: 1, result: saved(won), trace: { candidates: [] } });
  await u({ result: saved(won), trace: { unsearched: true } });
  await u({
    sp: 1,
    result: saved({ ...won, arrival: {} }),
    trace: { create: { reward: 2 }, end: "reserved" },
  });
  // 14 取消で記帳したSPが戻った。 15 確保の記録がない取消。 16 取消なのにSPが残る。
  await u({
    rolls: [{ roll: 9, success: true }],
    result: { state: "cancelled" },
    trace: { ...one(true), chosen: 1, end: "cancelled" },
  });
  await u({ result: { state: "cancelled" } });
  await u({ sp: 1, result: { state: "cancelled" } });
  // 17 判定の記録がなく、SPだけが計上されている。
  await u({ sp: 1, result: saved() });
  // 18 部分成功。 19 前回の出目を使った失敗。
  await u({
    command: "create-batch",
    sp: 2,
    rolls: [
      { roll: 9, success: true },
      { roll: 12, success: false },
    ],
    result: saved(),
  });
  await u({
    command: "create-batch",
    rolls: [{ roll: 12, success: false, repeated: true }],
    result: saved(),
  });
  // 20 判定のない操作。 21 判定のない抽選。 22 対抗判定。
  await u({ command: "say", result: saved() });
  await u({
    command: "draw",
    sp: 1,
    result: saved(),
    outcome: { table: {} },
  });
  await u({ command: "oppose", sp: 1, result: saved(won) });
  // 23 世界に確定し、結果は未保存。 24 判定中でSPを確保。 25 却下で判定を破棄。
  const committed = await u({
    sp: 1,
    rolls: [{ roll: 9, success: true }],
    trace: { ...one(true), chosen: 1 },
  });
  const processing = await u({ trace: { ...one() } });
  await db.query(
    `INSERT INTO bot_adjudication(world_id,actor_id,request_id,owner,expires_at,sp_user,sp_amount)
     SELECT world_id,actor_id,id,$2,now()+interval '1 hour',user_id,2 FROM bot_request WHERE id=$1`,
    [processing, randomUUID()],
  );
  await u({ trace: { ...one(), end: "discarded" } });
  // 26 操作の記録がない古い行。 27 申請者が指定した予約。
  await u({ command: null, user: null, result: saved() });
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a) }),
    trace: { ...one(), explicit: true, end: "counted" },
  });
  // 28 受付時刻のない旧記録。SPの日が期間に収まる。
  await u({
    at: null,
    sp: 1,
    spReset: "2026-01-08T09:00:00+09:00",
    result: saved(won),
  });
  // 29 開始ちょうどは含む。終了ちょうど・開始の直前・別の世界は含まない。
  await u({ command: "say", at: week.from, result: saved() });
  await u({ command: "say", at: week.to, result: saved() });
  await u({
    command: "say",
    at: "2026-01-04T23:59:59.999+09:00",
    result: saved(),
  });
  await add(await newWorld(), { command: "say", result: saved() });
  // 期間に入るか決められない旧記録。日が開始をまたぐものと、日付もないもの。
  await u({
    at: null,
    sp: 1,
    spReset: "2026-01-05T09:00:00+09:00",
    result: saved(won),
  });
  await u({ at: null, result: saved() });

  const report = await read(world, { receipts: store(committed) });
  expect(report).toMatchObject({
    completeness: "complete",
    coveredTo: week.to,
    unplaced: { timeOfDay: 1, undated: 1 },
    missing: ["judgment", "sp", "reservation", "target", "receivedAt"].map(
      (item) => ({ item, reason: "not-recorded" }),
    ),
  });
  expect(counted(report.totals)).toEqual({
    requests: 29,
    command: {
      update: 22,
      "create-batch": 2,
      say: 2,
      draw: 1,
      oppose: 1,
      unknown: 1,
    },
    result: { saved: 26, committed: 1, processing: 1, unsaved: 1 },
    cancelled: { yes: 3, no: 23, undecided: 3 },
    judgment: {
      succeeded: 16,
      partial: 1,
      failed: 2,
      unknown: 7,
      notApplicable: 3,
    },
    sp: {
      spent: 19,
      none: 5,
      returned: 1,
      unknown: 2,
      unsettled: 1,
      reserved: 1,
    },
    candidates: {
      present: 13,
      none: 1,
      notApplicable: 8,
      partialRecord: 1,
      noRecord: 6,
    },
    fit: {
      match: 8,
      notAsked: 3,
      mismatch: 1,
      undecided: 1,
      notApplicable: 9,
      unknown: 7,
    },
    chosen: { chosen: 8, none: 2, notAsked: 3, notApplicable: 9, unknown: 7 },
    count: {
      counted: 6,
      turnEnded: 1,
      failed: 1,
      noMatch: 2,
      closed: 1,
      cancelled: 3,
      pending: 2,
      discarded: 1,
      notApplicable: 9,
      unknown: 3,
    },
    // 比較できる母数は4件で、不一致は2件。加算を確認できたが対象が不明な2件は別に数える。
    target: {
      same: 2,
      different: 2,
      targetUnknown: 2,
      notCounted: 9,
      countUnknown: 5,
      notApplicable: 9,
    },
  });
  // 分類ごとの合計と、重なりの表の合計は、どれも母数に一致する。
  const { requests, ...dimensions } = report.totals!;
  for (const values of Object.values(dimensions))
    expect(
      Object.values(values).reduce<number>((sum, n) => sum + (n ?? 0), 0),
    ).toBe(requests);
  const sum = (rows: Report["rows"], key: "requests" | "spAmount") =>
    rows!.reduce((n, row) => n + row[key], 0);
  expect(sum(report.rows, "requests")).toBe(requests);
  const spent = (state: string) =>
    sum(
      report.rows!.filter((row) => row.sp === state),
      "spAmount",
    );
  expect(
    ["spent", "unsettled", "reserved", "returned", "none", "unknown"].map(
      spent,
    ),
  ).toEqual([20, 1, 2, 0, 0, 0]);
  // 成否不明の7件について、取消・SP・記録不足の重なりを確かめる。
  expect(
    report
      .rows!.filter((row) => row.judgment === "unknown")
      .map((row) =>
        [row.command, row.result, row.cancelled, row.sp, row.requests].join(),
      )
      .sort(),
  ).toEqual(
    [
      "update,saved,yes,returned,1",
      "update,saved,yes,unknown,1",
      "update,saved,yes,spent,1",
      "update,saved,no,spent,1",
      "update,processing,undecided,reserved,1",
      "update,unsaved,undecided,unknown,1",
      ",saved,no,none,1",
    ].sort(),
  );
  // #424 の集計は変えていない。母数は抽選かSP消費があった申請と生成系だけの22件で、取消も完了に入る。
  const usage = await readPlayUsage(db, store(), { worldId: world, ...week });
  const all = (key: "requests" | "completed" | "spentSp") =>
    usage.rows.reduce((n, row) => n + row[key], 0);
  expect([all("requests"), all("completed"), all("spentSp")]).toEqual([
    22, 21, 21,
  ]);
  expect(usage.missing).toEqual({ timeOfDay: 1 });
});

test("上限で区切った続きを読むと、重複も漏れもなく全件になる", async () => {
  const world = await newWorld();
  for (const minute of [1, 2, 3, 3, 4, 5, 6])
    await add(world, {
      command: "say",
      at: `2026-01-06T12:0${minute}:00+09:00`,
      result: saved(),
    });
  const pages = [];
  let from = week.from;
  for (;;) {
    const page = await read(world, { query: { from }, limit: 3 });
    pages.push([page.completeness, page.totals!.requests]);
    if (page.coveredTo === week.to) break;
    expect(page.missing).toContainEqual({
      item: "requests",
      reason: "truncated",
    });
    from = page.coveredTo!;
  }
  // 同じ時刻の2件は、同じページに入る。
  expect(pages).toEqual([
    ["partial", 2],
    ["partial", 3],
    ["complete", 2],
  ]);
});

test("旧記録が上限を超えたら0件とせず、読めていないと示す", async () => {
  const world = await newWorld();
  for (let i = 0; i < 4; i++)
    await add(world, { at: null, result: saved(won) });
  expect(await read(world, { limit: 3 })).toMatchObject({
    completeness: "partial",
    missing: [{ item: "unplaced", reason: "truncated" }],
    unplaced: null,
  });
});

test("読み取りの失敗と時間切れを0件と区別する", async () => {
  const world = await newWorld();
  await add(world, {});
  for (const receipts of [
    () => Promise.reject(new Error("切断")),
    () => new Promise<never>(() => undefined),
  ])
    expect(
      await read(world, { receipts: { receipts }, timeoutMs: 300 }),
    ).toMatchObject({
      completeness: "partial",
      missing: expect.arrayContaining([
        { item: "result.committed", reason: "read-failed" },
      ]),
      totals: { requests: 1, result: { unsaved: 1, committed: 0 } },
    });
  const blocker = await db.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE bot_request IN ACCESS EXCLUSIVE MODE");
    const report = await read(world, { timeoutMs: 300 });
    expect(report).toMatchObject({
      completeness: "unavailable",
      missing: [{ item: "requests", reason: "read-failed" }],
      totals: null,
      coveredTo: null,
    });
    expect(report.rows).toBeUndefined();
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
});

test("共有用は少数の内訳を伏せ、重なる期間・途中までの期間・識別子を出さない", async () => {
  const world = await newWorld(),
    people = Array.from({ length: 12 }, () => randomUUID());
  const many = async (n: number, f: Fixture, who = people.length) => {
    for (let i = 0; i < n; i++)
      await add(world, { user: people[i % who]!, ...f });
  };
  await many(21, { sp: 1, result: saved(won) });
  await many(8, { sp: 1, result: saved(lost) });
  await many(2, { result: { state: "cancelled" } });
  // 件数が多くても、2人だけの操作は伏せる。
  await many(9, { command: "say", result: saved() }, 2);
  await many(7, { command: "memo", result: saved() });
  const shared = (query: object = {}, options: object = {}) =>
    read(world, { query: { view: "shared", ...query }, ...options });
  const report = await shared();
  expect(report.totals!.requests).toBeNull();
  // 2人だけのsayを伏せ、1つだけでは引き算で分かるので、次に人数の少ないmemoも伏せる。
  expect(report.totals!.command).toEqual({ update: 30 });
  // 取消は2人だけなので、残りの区分も伏せる。
  expect(report.totals!.cancelled).toEqual({
    yes: null,
    no: null,
    undecided: null,
  });
  expect(report.totals!.judgment).toEqual({
    succeeded: 20,
    partial: null,
    failed: 10,
    unknown: null,
    notApplicable: null,
  });
  // 判定とSPが不明な2件があることは、欠測理由にも出さない。
  expect(report.missing).toEqual([
    { item: "reservation", reason: "not-recorded" },
  ]);
  expect(report).not.toHaveProperty("rows");
  expect(report.unplaced).toBeNull();
  expect(JSON.stringify(report)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  // 1日ずらした期間や、長さの違う期間は受け付けない。
  for (const query of [
    { to: "2026-01-11T00:00:00+09:00" },
    { from: "2026-01-06T00:00:00+09:00", to: "2026-01-13T00:00:00+09:00" },
  ])
    await expect(shared(query)).rejects.toThrow("共有用の期間");
  // 途中の集計は、後の集計との差から少数の申請が分かるので返さない。
  await expect(
    shared({}, { observedAt: "2026-01-11T14:59:59.999Z" }),
  ).rejects.toMatchObject({ code: "SHARED_PERIOD_OPEN" });
  expect(await shared({}, { limit: 40 })).toMatchObject({
    completeness: "partial",
    coveredTo: null,
    totals: null,
  });
});

test("操作として読んでも応答を残さず、管理者だけが対象の世界を読める", async () => {
  const world = await newWorld(),
    user = randomUUID(),
    id = randomUUID();
  await add(world, { user, command: "say", result: saved() });
  const run = (actor: string, requestId: string, worldId = world) =>
    auth.operations.execute(
      actor,
      requestId,
      {
        operation: "playOutcomes.read",
        query: { worldId, ...week, view: "admin" },
      },
      { players: access.players },
    );
  const report = await run(admin, id);
  expect(report).toMatchObject({
    completeness: "complete",
    totals: { requests: 1, command: { say: 1 } },
  });
  // 管理者向けでも、利用者と申請のIDは返さない。
  expect(JSON.stringify(report)).not.toContain(user);
  await add(world, { command: "say", result: saved() });
  expect(await run(admin, id)).toMatchObject({ totals: { requests: 2 } });
  expect(
    (await db.query("SELECT result FROM operation_request WHERE id=$1", [id]))
      .rows,
  ).toEqual([{ result: {} }]);
  await expect(
    run((await auth.person("user")).id, randomUUID()),
  ).rejects.toMatchObject({ status: 403 });
  await expect(run(admin, randomUUID(), randomUUID())).rejects.toMatchObject({
    code: "WORLD_NOT_FOUND",
  });
});
