import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { WorldAccess } from "@gestaloka/server/access";
import type { PlayOutcomesReport } from "@gestaloka/contracts";
import type { z } from "zod";
import { readPlayOutcomes } from "../../packages/server/src/runtime/play-outcomes.js";
import { ReadSlots } from "../../packages/server/src/runtime/observation.js";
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
  actor?: string;
};
// 世界に参加したプレイヤー。NPCの担当と違い、本人のIDで参加の記録が残る。
const join = async (world: string, n: number) => {
  const people = Array.from({ length: n }, () => ({
    user: randomUUID(),
    actor: randomUUID(),
  }));
  await db.query(
    `WITH s AS (INSERT INTO world_subject(id) SELECT (p->>'user')::uuid FROM jsonb_array_elements($2) p RETURNING id)
     INSERT INTO world_access(subject_id,construction_id,role,actor_id)
     SELECT (p->>'user')::uuid,$1,'player',(p->>'actor')::uuid FROM jsonb_array_elements($2) p`,
    [world, JSON.stringify(people)],
  );
  return people;
};
// 退会処理（infra/production/withdrawal.mjs）のうち、この集計が読む行の削除。
const withdraw = async (user: string) => {
  await db.query("DELETE FROM world_access WHERE subject_id=$1", [user]);
  await db.query("DELETE FROM bot_request WHERE user_id=$1", [user]);
};
const add = async (world: string, f: Fixture) => {
  const id = randomUUID(),
    user = f.user === undefined ? randomUUID() : f.user;
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,received_at,result,outcome,creation_rolls,sp_user,sp_reset,sp_amount,reservation)
     VALUES($1,$2,$3,'架空',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      id,
      f.actor ?? randomUUID(),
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
    pool = db,
    observedAt = source.observedAt,
    ...options
  }: {
    query?: object;
    receipts?: ReturnType<typeof store>;
    pool?: Parameters<typeof readPlayOutcomes>[0];
    observedAt?: string;
    limit?: number;
    oldLimit?: number;
    timeoutMs?: number;
  } = {},
) =>
  new ReadSlots().run((within) =>
    readPlayOutcomes(
      pool,
      receipts,
      { worldId, ...week, ...query },
      { ...source, observedAt, within },
      options,
    ),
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
  // 4 対象の記録がない旧記録。 5 候補の記録だけがない申請も、旧記録と同じに数える。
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
  await u({
    sp: 1,
    result: saved(won),
    trace: { candidates: [], end: "no_match" },
  });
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
  // 再送を待つ間は判定の計画が残り、候補はその中の記録から読む。
  await db.query("INSERT INTO bot_plan(id,plan) VALUES($1,$2)", [
    committed,
    { trace: { ...one(true), chosen: 1 } },
  ]);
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
  // 30 照合が「該当なし」なのに加算。 31 候補0件なのに加算。どちらも比べる対象がない。
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a) }),
    trace: { ...one(false), chosen: null, end: "counted" },
  });
  await u({
    sp: 1,
    result: saved({ ...won, ...to(a) }),
    trace: { candidates: [], end: "counted" },
  });
  // 32 判定後に予約が空になり、記帳したSPが戻った。 33 同じく空になったが、出目の記録がない。
  const emptied = { success: false, reason: "RESERVATION_EMPTY" };
  await u({
    rolls: [{ roll: 9, success: true }],
    result: saved({ outcome: emptied }),
    trace: { create: {}, end: "refused" },
  });
  await u({
    result: saved({ outcome: { success: false } }),
    outcome: emptied,
    trace: { create: {}, end: "refused" },
  });
  // 34 判定に入る前に断られ、結果も計画もない。 35 結果があるのに終わり方の記録がなく、残った候補は根拠にならない。
  await u({ trace: one() });
  await u({ sp: 1, result: saved(won), trace: { ...one(true), chosen: 1 } });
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
    uncounted: null,
    dateOnly: 1,
    unplaced: { timeOfDay: 1, undated: 1 },
    missing: ["judgment", "sp", "reservation", "target", "receivedAt"].map(
      (item) => ({ item, reason: "not-recorded" }),
    ),
  });
  expect(counted(report.totals)).toEqual({
    requests: 35,
    command: {
      update: 28,
      "create-batch": 2,
      say: 2,
      draw: 1,
      oppose: 1,
      unknown: 1,
    },
    result: { saved: 31, committed: 1, processing: 1, unsaved: 2 },
    cancelled: { yes: 3, no: 28, undecided: 4 },
    judgment: {
      succeeded: 20,
      partial: 1,
      failed: 3,
      unknown: 8,
      notApplicable: 3,
    },
    sp: {
      spent: 22,
      none: 5,
      returned: 2,
      unknown: 4,
      unsettled: 1,
      reserved: 1,
    },
    candidates: {
      present: 15,
      none: 2,
      notApplicable: 10,
      noRecord: 8,
    },
    fit: {
      match: 8,
      notAsked: 4,
      mismatch: 2,
      undecided: 1,
      notApplicable: 12,
      unknown: 8,
    },
    chosen: { chosen: 8, none: 3, notAsked: 4, notApplicable: 12, unknown: 8 },
    count: {
      counted: 8,
      turnEnded: 1,
      failed: 1,
      noMatch: 2,
      closed: 1,
      cancelled: 3,
      pending: 2,
      discarded: 1,
      notApplicable: 11,
      unknown: 5,
    },
    // 比較できる母数は4件で、不一致は2件。加算を確認できたが対象が不明な2件と、対象を選んでいない2件は別に数える。
    target: {
      same: 2,
      different: 2,
      noSelection: 2,
      targetUnknown: 2,
      notCounted: 9,
      countUnknown: 7,
      notApplicable: 11,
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
  ).toEqual([23, 1, 2, 0, 0, 0]);
  // 成否不明の8件について、取消・SP・記録不足の重なりを確かめる。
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
      "update,unsaved,undecided,unknown,1",
      ",saved,no,none,1",
    ].sort(),
  );
  // #424 の集計は変えていない。母数は抽選かSP消費があった申請と生成系だけの26件で、取消も完了に入る。
  const usage = await readPlayUsage(db, store(), { worldId: world, ...week });
  const all = (key: "requests" | "completed" | "spentSp") =>
    usage.rows.reduce((n, row) => n + row[key], 0);
  expect([all("requests"), all("completed"), all("spentSp")]).toEqual([
    26, 25, 24,
  ]);
  expect(usage.missing).toEqual({ timeOfDay: 1 });
});

test("加算の記載がない申請を、加算しなかった申請と分け、残った古い候補を根拠にしない", async () => {
  const world = await newWorld(),
    id = randomUUID(),
    stale = { candidates: [{ id, index: 0 }], fits: [true], chosen: 1 },
    advanced = { counted: false, reservationId: id, requirement: 0 };
  const rows = async () =>
    (await read(world))
      .rows!.flatMap((r) =>
        Array<string>(r.requests).fill(
          [r.candidates, r.fit, r.chosen, r.count, r.target].join(),
        ),
      )
      .sort();
  const unknown = "noRecord,unknown,unknown,unknown,countUnknown";
  // 記録を知らない版が、判定して手番の終了で精算した申請と、新版が候補0件を残して中断した後に精算した申請。
  await add(world, { sp: 1, result: saved(won) });
  await add(world, { sp: 1, result: saved(won), trace: { candidates: [] } });
  // 応答に、加算しなかったと書かれている申請。
  await add(world, { sp: 1, result: saved({ ...won, advanced }) });
  expect(await rows()).toEqual([
    "noRecord,unknown,unknown,notCounted,notCounted",
    unknown,
    unknown,
  ]);
  // 前の候補が残っていても、加算だけを数え、対象が同じか違うかは決めない。
  await add(world, {
    sp: 1,
    result: saved({ ...won, advanced: { ...advanced, counted: true } }),
    trace: stale,
  });
  // 計画に記録がない途中の申請も、受け付けたときの候補を選んだとは示さない。
  const waiting = await add(world, { trace: stale });
  await db.query("INSERT INTO bot_plan(id) VALUES($1)", [waiting]);
  expect(await rows()).toEqual(
    [
      "noRecord,unknown,unknown,counted,targetUnknown",
      "noRecord,unknown,unknown,notCounted,notCounted",
      unknown,
      unknown,
      unknown,
    ].sort(),
  );
});

test("結果を保存した申請は、計画の行が後から残っても、処理中に戻さない", async () => {
  const id = randomUUID(),
    stale = { candidates: [{ id, index: 0 }] },
    full = { ...stale, fits: [true], chosen: 1 },
    advanced = { counted: true, reservationId: id, requirement: 0 };
  // 占有を失った処理が、別の版の完了後に自分の計画を書いた形と、加算の記載も理由もない形。
  for (const [f, expected] of [
    [
      { result: saved({ ...won, advanced }), trace: stale },
      "noRecord,unknown,unknown,counted,targetUnknown",
    ],
    [
      { result: saved({ ...won, advanced }) },
      "noRecord,unknown,unknown,counted,targetUnknown",
    ],
    [
      { result: saved(won), trace: { ...full, create: {}, end: "reserved" } },
      "present,match,chosen,unknown,countUnknown",
    ],
    // 結果がまだなければ、同じ計画の行でも処理中になる。
    [{ trace: full }, "present,match,chosen,pending,countUnknown"],
  ] as [Fixture, string][]) {
    const world = await newWorld(),
      request = await add(world, { sp: 1, ...f });
    await db.query("INSERT INTO bot_plan(id,plan) VALUES($1,$2)", [
      request,
      { trace: full },
    ]);
    const { rows } = await read(world);
    expect(
      rows!.map((r) =>
        [r.candidates, r.fit, r.chosen, r.count, r.target, r.requests].join(),
      ),
    ).toEqual([expected + ",1"]);
  }
});

test("予約を作りながら別の予約を進めた申請は、進めた側を候補の記録に従って数える", async () => {
  const world = await newWorld(),
    id = randomUUID(),
    advanced = { counted: true, reservationId: id, requirement: 0 },
    made = { create: {}, end: "reserved" },
    result = saved({ ...won, arrival: {} });
  const both = { ...made, candidates: [{ id, index: 0 }] };
  for (const [trace, more] of [
    [made, {}],
    [{ ...both, fits: [true], chosen: 1 }, { advanced }],
    [
      { ...both, fits: [false], chosen: null },
      { advanced: { counted: false } },
    ],
  ] as const)
    await add(world, { sp: 1, result: { ...result, ...more }, trace });
  const { rows } = await read(world);
  expect(
    rows!
      .map((r) => [r.candidates, r.fit, r.chosen, r.count, r.target].join())
      .sort(),
  ).toEqual([
    "notApplicable,notApplicable,notApplicable,notApplicable,notApplicable",
    "present,match,chosen,counted,same",
    "present,mismatch,none,notCounted,notCounted",
  ]);
});

// 続きをすべて読み、件数を足し合わせる。
const readAll = async (world: string, limit?: number) => {
  const pages: Report[] = [];
  for (let after: string | undefined; ;) {
    const page = await read(world, {
      query: after === undefined ? {} : { after },
      ...(limit && { limit }),
    });
    pages.push(page);
    if (!page.uncounted) break;
    expect(page).toMatchObject({
      completeness: "partial",
      missing: expect.arrayContaining([
        { item: "requests", reason: "truncated" },
      ]),
      uncounted: { to: week.to },
    });
    after = page.uncounted.after!;
  }
  const totals: Record<string, number> = {},
    rows: Record<string, [number, number]> = {};
  for (const page of pages) {
    for (const [name, value] of Object.entries(page.totals!))
      for (const [key, n] of Object.entries(
        typeof value === "number" ? { "": value } : value,
      ))
        if (n) totals[`${name}.${key}`] = (totals[`${name}.${key}`] ?? 0) + n;
    for (const { requests, spAmount, ...cell } of page.rows!) {
      const sum = (rows[JSON.stringify(cell)] ??= [0, 0]);
      sum[0] += requests;
      sum[1] += spAmount;
    }
  }
  return {
    sizes: pages.map((page) => page.totals!.requests),
    unplaced: pages.map((page) => page.unplaced),
    sum: {
      totals,
      rows,
      dateOnly: pages.reduce((n, page) => n + page.dateOnly, 0),
    },
  };
};

test("続きに分けて読んでも、日だけ分かる旧記録を含めて一括と内訳まで一致する", async () => {
  const world = await newWorld();
  // 1月8日の途中で区切れる6件と、同じ日と分かる旧記録2件。
  for (const [i, command] of [
    "say",
    "memo",
    "say",
    "say",
    "memo",
    "say",
  ].entries())
    await add(world, {
      command,
      // 後の3件は、ミリ秒まで同じでマイクロ秒だけが違う。
      at:
        i < 3
          ? `2026-01-08T1${i}:00:00+09:00`
          : `2026-01-08T13:00:00.00000${i}+09:00`,
      result: saved(i % 2 ? won : {}),
      sp: i,
    });
  const old = { at: null, sp: 1, result: saved(won) };
  for (let i = 0; i < 2; i++)
    await add(world, { ...old, spReset: "2026-01-09T00:00:00+09:00" });
  // 元の期間に日の一部だけが入る旧記録は、どの続きでも時刻不明のまま。
  for (const spReset of [
    "2026-01-05T09:00:00+09:00",
    "2026-01-12T09:00:00+09:00",
  ])
    await add(world, { ...old, spReset });
  const whole = await readAll(world);
  expect(whole).toMatchObject({
    sizes: [8],
    sum: { dateOnly: 2, totals: { "requests.": 8, "command.update": 2 } },
  });
  for (const [limit, sizes] of [
    [1, Array(8).fill(1)],
    [3, [3, 3, 2]],
    [4, [4, 4]],
    [8, [8]],
  ] as const) {
    const parts = await readAll(world, limit);
    expect(parts.sizes).toEqual(sizes);
    expect(parts.sum).toEqual(whole.sum);
    expect(parts.unplaced).toEqual(
      sizes.map(() => ({ timeOfDay: 2, undated: 0 })),
    );
  }
});

test("同じ時刻の5,001件でも先へ進み、全件を1度ずつ読む", async () => {
  const world = await newWorld();
  // 操作名を1件ずつ変え、重複と脱落を件数の相殺で見逃さないようにする。
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,received_at,result)
     SELECT gen_random_uuid(),gen_random_uuid(),$1,'架空',gen_random_uuid(),'c'||i,$2,'{"state":"accepted"}' FROM generate_series(1,5001) i`,
    [world, inWeek],
  );
  const { sizes, sum } = await readAll(world);
  expect(sizes).toEqual([5000, 1]);
  expect(Object.values(sum.rows)).toEqual(Array(5001).fill([1, 0]));
});

test("続きの位置は、同じ世界と期間の管理用の集計だけに使える", async () => {
  const world = await newWorld();
  for (let i = 0; i < 2; i++) await add(world, { result: saved() });
  const { after } = (await read(world, { limit: 1 })).uncounted!;
  const [at, id, scope] = after!.split("/");
  for (const [target, query] of [
    [await newWorld(), { after }],
    [world, { after, to: "2026-01-11T00:00:00+09:00" }],
    [world, { after, from: "2026-01-04T00:00:00+09:00" }],
    [world, { after: "" }],
    [world, { after: `${at}/${id}` }],
    [world, { after: `x/${id}/${scope}` }],
    [world, { after: `${at}/x/${scope}` }],
  ] as const)
    await expect(read(target, { query })).rejects.toMatchObject({
      status: 409,
      code: "POSITION_MISMATCH",
    });
  await expect(
    read(world, { query: { view: "shared", after } }),
  ).rejects.toThrow("共有用の集計は分けて読めません");
  // 時差の書き方だけが違う同じ期間では使える。
  expect(
    await read(world, {
      query: {
        after,
        from: "2026-01-04T15:00:00Z",
        to: "2026-01-11T15:00:00Z",
      },
    }),
  ).toMatchObject({ totals: { requests: 1 }, uncounted: null });
});

test("旧記録が上限を超えたら0件とせず、読めていないと示す", async () => {
  const world = await newWorld();
  for (let i = 0; i < 4; i++)
    await add(world, {
      at: null,
      sp: 1,
      spReset: "2026-01-09T00:00:00+09:00",
      result: saved(won),
    });
  expect(await read(world, { oldLimit: 3 })).toMatchObject({
    completeness: "partial",
    missing: [{ item: "unplaced", reason: "truncated" }],
    dateOnly: 0,
    unplaced: null,
    totals: { requests: 0 },
  });
});

test("旧記録は2万件まで読み切り、2万1件ではどの続きでも未集計と分かる", async () => {
  const world = await newWorld();
  // 期間に入る旧記録1万件、日の一部だけのもの4,000件、日付のないもの6,000件と、時刻のある2件。
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,command,received_at,sp_reset,result)
     SELECT gen_random_uuid(),gen_random_uuid(),$1,'架空','say',NULL,
       CASE WHEN i<=10000 THEN '2026-01-09T00:00:00+09:00' WHEN i<=14000 THEN '2026-01-05T09:00:00+09:00' END::timestamptz,
       '{"state":"accepted"}' FROM generate_series(1,20000) i`,
    [world],
  );
  for (let i = 0; i < 2; i++)
    await add(world, { command: "memo", result: saved() });
  const old = { timeOfDay: 4000, undated: 6000 };
  const all = await readAll(world);
  expect(all).toMatchObject({
    sizes: [5000, 5000, 2],
    unplaced: [old, old, old],
    sum: { dateOnly: 10000, totals: { "command.say": 10000 } },
  });
  await add(world, { at: null, result: saved() });
  // 続きは最後まで読めても、旧記録は未集計と示し、完了とは示さない。
  const first = await read(world, { limit: 1 });
  const last = await read(world, {
    query: { after: first.uncounted!.after! },
    limit: 1,
  });
  expect(last.uncounted).toBeNull();
  for (const page of [first, last]) {
    expect(page).toMatchObject({
      completeness: "partial",
      dateOnly: 0,
      unplaced: null,
      totals: { requests: 1, command: { memo: 1 } },
    });
    expect(page.missing).toContainEqual({
      item: "unplaced",
      reason: "truncated",
    });
  }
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
      // 読めなかった範囲は、渡した位置から終わりまで。
      uncounted: { ...week, after: null },
    });
    expect(report.rows).toBeUndefined();
    expect(
      await read(world, { query: { view: "shared" }, timeoutMs: 300 }),
    ).toMatchObject({ completeness: "unavailable", missing: [] });
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  // 1文ずつは制限内でも、取引全体が時間切れになった場合。
  const slow = {
    connect: async () => {
      const client = await db.connect(),
        query = client.query.bind(client);
      return Object.assign(Object.create(client) as typeof client, {
        query: async (text: string, values?: unknown[]) => {
          if (text.includes("bot_request"))
            await query("SELECT pg_sleep(0.25)");
          return query(text, values);
        },
      });
    },
  } as unknown as typeof db;
  expect(await read(world, { pool: slow, timeoutMs: 300 })).toMatchObject({
    completeness: "unavailable",
    missing: [{ item: "requests", reason: "read-failed" }],
    totals: null,
  });
});

const shared = (
  world: string,
  query: object = {},
  options: Parameters<typeof read>[1] = {},
) => read(world, { query: { view: "shared", ...query }, ...options });

test("共有用の操作別の件数は互いに独立で、省いた操作は0件とも少数とも決まらない", async () => {
  const world = await newWorld(),
    monday = Date.parse("2024-01-01T00:00:00+09:00"),
    sizes = [0, 1, 4, 5, 6];
  // 週ごとに、2つの操作の人数と1人あたりの件数を変えた全ての組み合わせ。利用者不明の申請はない。
  const people = await join(world, 6);
  const cases = [1, 9].flatMap((each) =>
    sizes.flatMap((say) => sizes.map((memo) => ({ each, say, memo }))),
  );
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,received_at)
     SELECT gen_random_uuid(),(p->>'actor')::uuid,$1,'架空',(p->>'user')::uuid,command,$2::timestamptz+week*interval '7 days'
     FROM jsonb_to_recordset($3) AS c(week int,command text,people int,"each" int),
       jsonb_array_elements($4) WITH ORDINALITY AS person(p,i),generate_series(1,"each") n WHERE person.i<=people`,
    [
      world,
      new Date(monday).toISOString(),
      JSON.stringify(
        cases.flatMap(({ each, ...people }, week) =>
          Object.entries(people).map(([command, people]) => ({
            week,
            command,
            people,
            each,
          })),
        ),
      ),
      JSON.stringify(people),
    ],
  );
  const outputs = [];
  for (const [i] of cases.entries()) {
    const from = monday + i * 604800000;
    const { shared: commands, ...rest } = await shared(world, {
      from: new Date(from).toISOString(),
      to: new Date(from + 604800000).toISOString(),
    });
    // 省いた操作があることや全体の件数を、ほかの項目からも示さない。
    expect(rest).toMatchObject({
      completeness: "complete",
      missing: [],
      uncounted: null,
      dateOnly: 0,
      unplaced: null,
      totals: null,
    });
    expect(rest).not.toHaveProperty("rows");
    outputs.push(commands);
  }
  // 5人なら5件と45件、6人なら6件と54件を、5件きざみにする。もう一方の操作には左右されない。
  const visible = (command: string, people: number, each: number) =>
    people < 5 ? {} : { [command]: each === 1 ? 5 : people === 5 ? 45 : 55 };
  expect(outputs).toEqual(
    cases.map(({ each, say, memo }) => ({
      ...visible("say", say, each),
      ...visible("memo", memo, each),
    })),
  );
});

test("共有用は、後から結果や取消が保存された同じ週を読み直しても変わらない", async () => {
  const world = await newWorld();
  const ids = [];
  for (const [i, person] of (await join(world, 12)).entries())
    ids.push(
      await add(world, {
        sp: 1,
        command: i < 8 ? "update" : "say",
        ...person,
      }),
    );
  const before = await shared(world);
  expect(before.shared).toEqual({ update: 10 });
  await db.query(
    `UPDATE bot_request SET result='{"state":"cancelled","action":{"command":"say"}}',outcome='{"success":true}',
       sp_user=NULL,creation_rolls='[{"roll":1,"success":false}]',reservation='{"candidates":[]}' WHERE id=ANY($1::uuid[])`,
    [ids],
  );
  // 操作や受付時刻の記録がない申請も、後から内容が補われ得るので数えない。
  for (const f of [{ command: null }, { at: null }])
    for (const person of await join(world, 6))
      await add(world, {
        ...f,
        ...person,
        spReset: "2026-01-08T09:00:00+09:00",
        result: saved({ action: { command: "say" } }),
      });
  expect(await shared(world)).toEqual(before);

  // 1日ずらした期間や、長さの違う期間は受け付けない。
  for (const query of [
    { to: "2026-01-11T00:00:00+09:00" },
    { from: "2026-01-06T00:00:00+09:00", to: "2026-01-13T00:00:00+09:00" },
  ])
    await expect(shared(world, query)).rejects.toThrow("共有用の期間");
  await expect(
    shared(world, {}, { observedAt: "2026-01-11T15:59:59.999Z" }),
  ).rejects.toMatchObject({ code: "SHARED_PERIOD_OPEN" });
  expect(
    await shared(world, {}, { observedAt: "2026-01-11T16:00:00.000Z" }),
  ).toMatchObject({ completeness: "complete" });
  // 上限を超えたら、途中までの件数も続きの位置も返さない。
  const over = await shared(world, {}, { limit: 17 });
  expect(over).toMatchObject({
    completeness: "unavailable",
    missing: [],
    uncounted: null,
    totals: null,
  });
  expect(over).not.toHaveProperty("shared");
});

test("共有用の人数に、NPCの申請・同じ人の複数の申請・参加を確かめられない申請を入れない", async () => {
  const world = await newWorld(),
    people = await join(world, 5),
    [owner] = await join(world, 1),
    npc = randomUUID();
  const say = (f: Fixture) => add(world, { command: "say", ...f });
  // プレイヤー4人の8件と、管理者名義のNPC・参加の記録がない人・利用者の記録がない申請。
  for (const person of people.slice(0, 4))
    for (let i = 0; i < 2; i++) await say(person);
  await db.query(
    "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,'server',$3,gen_random_uuid())",
    [world, npc, owner!.user],
  );
  for (let i = 0; i < 6; i++) await say({ user: owner!.user, actor: npc });
  await say({});
  await say({ user: null, actor: people[4]!.actor });
  // 別の世界に参加している人も、この世界の人数にはしない。
  await say((await join(await newWorld(), 1))[0]!);
  expect((await shared(world)).shared).toEqual({});
  // 5人目が加わると、プレイヤーの9件だけを丸めて載せる。
  await say(people[4]!);
  const five = await shared(world);
  expect(five.shared).toEqual({ say: 10 });
  // 担当を解除しても、同じ週の結果は変わらない。
  await db.query(
    "UPDATE bot_npc SET controller=NULL,user_id=NULL WHERE actor_id=$1",
    [npc],
  );
  expect(await shared(world)).toEqual(five);
  // 管理用は、NPCを含む全申請を数える。
  expect((await read(world)).totals!.command).toEqual({ say: 18 });
});

const assign = (world: string, person: { actor: string; user: string }) =>
  db.query(
    "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,'server',$3,gen_random_uuid())",
    [world, person.actor, person.user],
  );
const release = (person: { actor: string }) =>
  db.query(
    "UPDATE bot_npc SET controller=NULL,user_id=NULL WHERE actor_id=$1",
    [person.actor],
  );

test("本人と代理を区別できない申請がある週は、共有用の表を丸ごと出さない", async () => {
  const world = await newWorld(),
    [self, ...rest] = await join(world, 6);
  // memo は代理と関係のない5人の5件。say はプレイヤー4人と、もとの本人の代理申請1件。
  for (const person of rest) await add(world, { command: "memo", ...person });
  for (const person of rest.slice(0, 4))
    await add(world, { command: "say", ...person });
  expect((await shared(world)).shared).toEqual({ memo: 5 });
  await assign(world, self!);
  // 担当が付いても、その週に申請がなければ変わらない。
  expect((await shared(world)).shared).toEqual({ memo: 5 });
  await add(world, { command: "say", ...self! });
  const hidden = await shared(world);
  expect(hidden).not.toHaveProperty("shared");
  await release(self!);
  expect(await shared(world)).toEqual(hidden);
  // 管理用は変わらず全件を数える。
  expect((await read(world)).totals!.command).toEqual({ memo: 5, say: 5 });
  // 代理をした本人が退会すると申請が消え、表が見えるようになる。
  await withdraw(self!.user);
  expect((await shared(world)).shared).toEqual({ memo: 5 });
});

test("締めた週の後で担当を付けると、件数を減らさずに表を丸ごと出さない", async () => {
  const world = await newWorld(),
    people = await join(world, 6);
  for (const person of people) await add(world, { command: "say", ...person });
  expect((await shared(world)).shared).toEqual({ say: 5 });
  await assign(world, people[0]!);
  const hidden = await shared(world);
  expect(hidden).not.toHaveProperty("shared");
  await release(people[0]!);
  expect(await shared(world)).toEqual(hidden);
});

test("共有用の表を出さないときは、代理・上限超過・時間切れのどれでも同じ応答になる", async () => {
  const world = await newWorld(),
    people = await join(world, 6);
  for (const person of people) await add(world, { command: "say", ...person });
  const over = await shared(world, {}, { limit: 5 });
  const blocker = await db.connect();
  let slow;
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE bot_request IN ACCESS EXCLUSIVE MODE");
    slow = await shared(world, {}, { timeoutMs: 300 });
  } finally {
    await blocker.query("ROLLBACK");
    blocker.release();
  }
  await assign(world, people[0]!);
  const proxied = await shared(world);
  expect(proxied).toEqual({
    observedAt: source.observedAt,
    completeness: "unavailable",
    missing: [],
    ...week,
    uncounted: null,
    dateOnly: 0,
    unplaced: null,
    totals: null,
  });
  expect([over, slow]).toEqual([proxied, proxied]);
});

test("共有用は、5,001件では利用なしと違う応答になり、退会で5,000件になると全操作が表に出る", async () => {
  const world = await newWorld(),
    people = await join(world, 6);
  // 退会者は say の1件だけ。memo は退会者以外の5人で4,995件、say は6人で6件。
  for (const person of people) await add(world, { command: "say", ...person });
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,received_at)
     SELECT gen_random_uuid(),(p->>'actor')::uuid,$1,'架空',(p->>'user')::uuid,'memo',$2
     FROM jsonb_array_elements($3) p,generate_series(1,999)`,
    [world, inWeek, JSON.stringify(people.slice(1))],
  );
  const over = await shared(world),
    empty = await shared(await newWorld());
  expect(over).toMatchObject({
    completeness: "unavailable",
    missing: [],
    totals: null,
  });
  expect(over).not.toHaveProperty("shared");
  // 表示できる操作がない週は、読み切ったうえで空の表を返す。
  expect(empty).toMatchObject({
    completeness: "complete",
    missing: [],
    shared: {},
  });
  await withdraw(people[0]!.user);
  // 退会者が使っていない memo も、この境界では見えるようになる。
  expect(await shared(world)).toMatchObject({
    completeness: "complete",
    missing: [],
    shared: { memo: 4995, say: 5 },
  });
});

test("締めた週の申請が退会で消えると、その人が使った操作だけが変わる", async () => {
  const world = await newWorld(),
    people = await join(world, 7);
  const send = async (command: string, who: typeof people, each: number) => {
    for (const person of who)
      for (let i = 0; i < each; i++) await add(world, { command, ...person });
  };
  // memo は6人で23件、うち退会者が3件。say は5人で5件、うち退会者が1件。search は退会者以外の6人で6件。
  const [leaver, ...rest] = people;
  await send("memo", rest.slice(0, 5), 4);
  await send("memo", [leaver!], 3);
  await send("say", [leaver!, ...rest.slice(0, 4)], 1);
  await send("search", rest, 1);
  expect((await shared(world)).shared).toEqual({ memo: 25, say: 5, search: 5 });
  await withdraw(leaver!.user);
  // 6人から5人の memo は差が出る。4人になった say は消え、search は変わらない。
  expect((await shared(world)).shared).toEqual({ memo: 20, search: 5 });
});

test("操作として読んでも応答を残さず、管理者だけが対象の世界を読める", async () => {
  const world = await newWorld(),
    user = randomUUID(),
    id = randomUUID();
  await add(world, { user, command: "say", result: saved() });
  const run = (
    actor: string,
    requestId: string,
    worldId = world,
    after?: string,
  ) =>
    auth.operations.execute(
      actor,
      requestId,
      {
        operation: "playOutcomes.read",
        query: { worldId, ...week, view: "admin", after },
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
  // 続きの位置を渡しても、権限と世界をページごとに確かめる。
  await expect(
    run((await auth.person("user")).id, randomUUID(), world, "x"),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    run(admin, randomUUID(), randomUUID(), "x"),
  ).rejects.toMatchObject({ code: "WORLD_NOT_FOUND" });
  await expect(
    run((await auth.person("user")).id, randomUUID()),
  ).rejects.toMatchObject({ status: 403 });
  await expect(run(admin, randomUUID(), randomUUID())).rejects.toMatchObject({
    code: "WORLD_NOT_FOUND",
  });
});
