import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  ReservationOutcomesQuery,
  ReservationOutcomesReport,
} from "@gestaloka/contracts";
import { WorldAccess } from "@gestaloka/server/access";
import { BotPlay } from "@gestaloka/server/play";
import type { McpPrincipal } from "../../packages/server/src/http/mcp.js";
import { ReadSlots } from "../../packages/server/src/runtime/observation.js";
import { readReservationOutcomes } from "../../packages/server/src/runtime/reservation-outcomes.js";
import { derivedId } from "../../packages/server/src/world/model.js";
import { fixtureAuth } from "../support/auth.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { fixtureRuntime } from "../support/provider.js";

// 照会の範囲・上限・欠測・権限を確かめる。申請からの処理は bot-play.test.ts で確かめる。
let isolated: ReturnType<typeof isolatedDatabases>,
  runtime: Awaited<ReturnType<typeof fixtureRuntime>>["runtime"],
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  access: WorldAccess,
  admin: string,
  scope: string;
const hour = 3600000,
  day = 24 * hour;
const base = Date.now();
const at = (ms: number) => new Date(base + ms);
const sql = (text: string, values: unknown[] = []) =>
  isolated.databases.postgres.query(text, values);

beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  scope = `outcomes-${randomUUID()}`;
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
        prompt: "食い違いの確認",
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
async function reserve(
  w: World,
  due: Date,
  extra: Partial<{
    id: string;
    missing: number;
    condition: object;
    quest_id: string;
    commission: boolean;
  }> = {},
) {
  const id = extra.id ?? randomUUID();
  await sql(
    "INSERT INTO bot_reservation(id,world_id,actor_id,due,text,operations,missing,condition,quest_id,reward) VALUES($1,$2,$3,$4,'秘密の包み',$5,$6,$7,$8,$9)",
    [
      id,
      w.id,
      w.actor,
      due,
      extra.commission
        ? null
        : JSON.stringify([
            {
              type: "create",
              holder: w.actor,
              label: "秘密の包み",
              basis: "申請",
            },
          ]),
      extra.missing ?? 0,
      extra.condition ?? null,
      extra.quest_id ?? null,
      extra.commission ? { label: "銅貨", count: 1, remaining: 1 } : null,
    ],
  );
  return id;
}
async function request(
  w: World,
  received: Date | null,
  result: object | null,
  command: string | null = "update",
) {
  const id = randomUUID();
  await sql(
    "INSERT INTO bot_request(id,actor_id,world_id,hash,received_at,result,command) VALUES($1,$2,$3,'試験',$4,$5,$6)",
    [id, w.actor, w.id, received, result, command],
  );
  return id;
}
const reserved = (extra: object = {}) => ({
  state: "accepted",
  arrival: { dueAt: at(0).toISOString(), ...extra },
});
const patrol = (time: Date) =>
  new BotPlay(runtime, () => time).deliverReservations();
type Report = z.infer<typeof ReservationOutcomesReport>;
type Query = z.infer<typeof ReservationOutcomesQuery>;
const read = (w: World, now: Date, query: object = { scope: "open" }) =>
  new ReadSlots().run((within) =>
    readReservationOutcomes(
      isolated.databases.postgres,
      runtime.agent.store,
      { observedAt: now.toISOString(), graph: w.graph, within },
      { worldId: w.id, ...query } as Query,
    ),
  );
const received = (from: Date, to: Date) => ({
  scope: "received",
  from: from.toISOString(),
  to: to.toISOString(),
});
const started = (from: Date, to: Date) => ({
  ...received(from, to),
  scope: "started",
});
const unproven = { item: "planStartedAt", reason: "not-recorded" };
async function npc(w: World) {
  const id = randomUUID();
  await sql(
    "INSERT INTO bot_npc(world_id,actor_id,assignment_id,controller) VALUES($1,$2,$3,'server')",
    [w.id, id, randomUUID()],
  );
  return id;
}
async function start(w: World, actor: string, time: Date) {
  const id = randomUUID();
  await sql(
    `INSERT INTO npc_task_step(id,world_id,actor_id,outcome,at) VALUES($1,$2,$3,'{"command":"plan"}',$4)`,
    [id, w.id, actor, time],
  );
  return id;
}
const none = { notDue: 0, waiting: 0, due: 0, unknown: 0 };
const breakNotice = async () => {
  await sql(
    "CREATE OR REPLACE FUNCTION refuse_notice() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION '秘密の失敗'; END $f$",
  );
  await sql(
    "CREATE TRIGGER refuse BEFORE INSERT ON player_notice FOR EACH ROW EXECUTE FUNCTION refuse_notice()",
  );
};
const repair = () => sql("DROP TRIGGER refuse ON player_notice");

test("品の付与を、通知の保存の失敗と復旧の前後で一度だけ数える", async () => {
  const w = await world(),
    now = at(day);
  const make = async () => {
    const id = await request(w, at(-hour), reserved());
    return reserve(w, at(-1000), { id });
  };
  const direct = await make();
  await patrol(at(0));
  const retried = await make();
  await breakNotice();
  for (let i = 0; i < 2; i++)
    await expect(patrol(at(0))).rejects.toThrow("秘密の失敗");
  const period = received(at(-day), at(0));
  const broken = await read(w, now, period);
  expect(broken.effects.item).toMatchObject({
    before: none,
    unrecorded: { count: 1, notDue: 0, oldestAt: expect.any(String) },
    settled: { direct: 1, retried: 0, notRecorded: 0 },
  });
  expect((await read(w, now)).effects.item.unrecorded.count).toBe(1);
  await repair();
  await patrol(at(0));
  await patrol(at(0));
  const done = await read(w, now, period);
  expect(done).toMatchObject({
    completeness: "complete",
    missing: [],
    scanned: 2,
    untraced: { notCreated: 0, undetermined: 0, unread: 0 },
    next: null,
  });
  expect(done.effects.item).toMatchObject({
    unrecorded: { count: 0, oldestAt: null },
    settled: { direct: 1, retried: 1, notRecorded: 0 },
    unknown: {},
  });
  expect((await read(w, now)).scanned).toBe(0);
  // 記録を始める前の完了は、経緯を推定しない。通知が消えていれば未付与とも一致ともしない。
  await sql("UPDATE player_notice SET delivery=NULL");
  expect((await read(w, now, period)).effects.item.settled).toEqual({
    direct: 0,
    retried: 0,
    notRecorded: 2,
  });
  await sql("DELETE FROM player_notice WHERE id=$1", [
    derivedId(direct + ":notice"),
  ]);
  await sql("UPDATE player_notice SET text='読めない形' WHERE id=$1", [
    derivedId(retried + ":notice"),
  ]);
  expect((await read(w, now, period)).effects.item).toMatchObject({
    settled: { notRecorded: 0 },
    unknown: { removed: 1, "not-recorded": 1 },
  });
  // 確定記録もなければ、作ったはずの予約が跡形もない。
  await isolated.databases.graph.executeQuery(
    "MATCH (r:WorldReceipt {commitId:$id}) DELETE r",
    { id: derivedId(direct + ":arrival") },
  );
  expect((await read(w, now, period)).effects.unidentified.unknown).toEqual({
    removed: 1,
  });
});

test("残る予約を、期日と7日の境界、印、材料で分け、どの待ちでも確定記録を照合する", async () => {
  const w = await world(),
    now = at(0),
    condition = { text: "雨が降る", expression: {} };
  const kinds: [string, number, object][] = [
    ["due", 0, {}],
    ["notDue", 1, {}],
    ["waiting", -7 * day + 1, { condition }],
    ["due", -7 * day, { condition }],
    ["waiting", -7 * day + 1, { missing: 1 }],
    ["due", -7 * day, { missing: 1 }],
    ["due", -3 * day, { condition }],
  ];
  for (const suffix of [undefined, ":arrival", ":release"])
    for (const [i, [, due, extra]] of kinds.entries()) {
      const id = await reserve(w, at(due), extra);
      if (i === 6)
        await isolated.databases.graph.executeQuery(
          "CREATE (:WorldReservationReady {worldId:$worldId,id:$id,at:0})",
          { worldId: w.graph, id },
        );
      if (suffix) await w.commit(derivedId(id + suffix));
    }
  await reserve(w, at(-day), { quest_id: randomUUID() });
  await reserve(w, at(-day), { commission: true });
  const report = await read(w, now);
  expect(report).toMatchObject({
    completeness: "complete",
    unconfirmed: { notDue: 0, due: 0, unknown: 0 },
    scanned: 23,
    excluded: { commission: 1, blueprint: 1 },
  });
  expect(report.effects.item).toMatchObject({
    before: { notDue: 1, waiting: 2, due: 4, unknown: 0 },
    unrecorded: {
      count: 7,
      notDue: 1,
      oldestAt: expect.any(String),
    },
    releaseOnly: { count: 7, notDue: 1 },
    changing: 0,
  });
  // 確定からの経過時間では、件数を変えない。
  const committed = Date.parse(report.effects.item.unrecorded.oldestAt!);
  for (const seconds of [1, 59, 61, 3600]) {
    const { effects } = await read(w, new Date(committed + seconds * 1000));
    expect(effects.item).toMatchObject({
      unrecorded: { count: 7 },
      releaseOnly: { count: 7 },
      changing: 0,
    });
  }
  // 印を読めなければ続くグラフも読まず、すべて不明とする。上限に届いた印では、条件を待つ予約だけを待ちか不明とする。
  vi.spyOn(console, "error").mockImplementation(() => {});
  const marks = vi
    .spyOn(runtime.agent.store, "readyReservations")
    .mockRejectedValue(new Error("ServiceUnavailable"));
  const unmarked = await read(w, now);
  expect(unmarked).toMatchObject({
    completeness: "partial",
    missing: [
      { item: "before.unknown", reason: "read-failed" },
      { item: "world", reason: "read-failed" },
    ],
  });
  expect(unmarked.effects.item).toMatchObject({
    before: none,
    unrecorded: { count: 0 },
    unknown: { "read-failed": 21 },
  });
  // 付与を確かめられなくても、期日前と、条件・材料を待たない予約と、7日経過は分かる。残りは待ちとしない。
  expect(unmarked.unconfirmed).toEqual({ notDue: 3, due: 9, unknown: 9 });
  marks.mockRestore();
  // 控えだけを読めなければ、印で条件の成立が分かる予約も巡回の対象に入る。報酬の取り置きは重ねて数えない。
  const receipts = vi
    .spyOn(runtime.agent.store, "receipts")
    .mockRejectedValue(new Error("ServiceUnavailable"));
  const rewarded = await reserve(w, at(-day));
  await sql("UPDATE bot_reservation SET reward=$2 WHERE id=$1", [
    rewarded,
    { label: "銅貨", count: 1, remaining: 1, escrowId: randomUUID() },
  ]);
  const unread = await read(w, now);
  expect(unread.missing).toEqual([{ item: "world", reason: "read-failed" }]);
  expect(unread.unconfirmed).toEqual({ notDue: 3, due: 13, unknown: 6 });
  expect(unread.effects.item.unknown).toEqual({ "read-failed": 22 });
  expect(unread.effects.rewardRelease.unknown).toEqual({ "read-failed": 1 });
  await sql("DELETE FROM bot_reservation WHERE id=$1", [rewarded]);
  receipts.mockRestore();
  vi.spyOn(runtime.agent.store, "readyReservations").mockResolvedValue(
    Array.from({ length: 200 }, () => randomUUID()),
  );
  const full = await read(w, now);
  expect(full).toMatchObject({
    completeness: "partial",
    missing: [{ item: "before.unknown", reason: "truncated" }],
  });
  expect(full.effects.item).toMatchObject({
    before: { notDue: 1, waiting: 1, due: 3, unknown: 2 },
    unrecorded: { count: 7 },
  });
});

test("受付の期間だけで選び、期間外の受付を除き、期間の後の完了と未完了を含める", async () => {
  const w = await world(),
    from = at(-40 * day),
    to = at(-35 * day),
    now = at(day);
  const make = async (time: Date | null, due = at(-1000)) => {
    const id = await request(w, time, reserved());
    return reserve(w, due, { id });
  };
  await make(from);
  await make(new Date(+to - 1));
  await make(new Date(+from - 1));
  await make(to);
  await make(null);
  // 期日がまだ来ない予約も、期間内の受付なら未完了として残る。
  await make(at(-36 * day), at(30 * day));
  await patrol(at(0));
  const report = await read(w, now, received(from, to));
  expect(report).toMatchObject({
    completeness: "complete",
    scanned: 3,
    missing: [{ item: "receivedAt", reason: "not-recorded" }],
  });
  expect(report.effects.item).toMatchObject({
    before: { ...none, notDue: 1 },
    settled: { direct: 2 },
  });
  // 残る予約は受付の時期と関係なく数える。
  const open = await read(w, now);
  expect(open).toMatchObject({ scanned: 1, missing: [] });
  expect(open.effects.item.before.notDue).toBe(1);
});

test("応答に予約の有無が残らない申請も控えで拾い、痕跡のない申請を分ける", async () => {
  const w = await world(),
    now = at(day),
    period = received(at(-day), at(0));
  const pending = { state: "receiving", applicationId: randomUUID() };
  // 承認で作られた予約。申請の応答は承認待ちのまま残る。
  const approved = await request(w, at(-hour), pending);
  await reserve(w, at(-1000), { id: approved });
  const [waiting, declined, plain] = [
    await request(w, at(-hour), pending),
    await request(w, at(-hour), pending),
    await request(w, at(-hour), pending),
  ];
  // 予約を作らない操作でも、予約の行か通知があれば数える。痕跡がなければ、承認されていても作られていない。
  const memo = await request(w, at(-hour), pending, "memo");
  const other = await request(w, at(-hour), pending, "memo");
  await reserve(w, at(-1000), { id: other });
  const unnamed = await request(w, at(-hour), pending, null);
  const unsaved = await request(w, at(-hour), null);
  await reserve(w, at(-1000), { id: unsaved });
  await request(w, at(-hour), null);
  await request(w, at(-hour), { state: "accepted" });
  const session = randomUUID();
  await sql(
    "ALTER TABLE bot_chat DROP CONSTRAINT IF EXISTS bot_chat_session_id_fkey",
  );
  for (const [applicationId, state] of [
    [approved, "accepted"],
    [declined, "rejected"],
    [plain, "accepted"],
    [memo, "accepted"],
    [other, "accepted"],
    [unnamed, "accepted"],
  ])
    await sql("INSERT INTO bot_chat(session_id,payload) VALUES($1,$2)", [
      session,
      { receiptResult: { applicationId, state } },
    ]);
  await patrol(at(0));
  const report = await read(w, now, period);
  expect(waiting).toBeTruthy();
  expect(report).toMatchObject({
    completeness: "complete",
    scanned: 10,
    // 承認待ち・却下・未保存・メモは作られていない。承認された申請は、予約を伴ったかを決められない。
    untraced: { notCreated: 4, undetermined: 2, unread: 0 },
  });
  expect(report.effects.item.settled.direct).toBe(3);
  expect(report.effects.unidentified.unknown).toEqual({});
  // 控えを読めなければ、痕跡のない申請を、作られていないとも承認で作られたとも決めない。
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(runtime.agent.store, "receipts").mockRejectedValue(
    new Error("ServiceUnavailable"),
  );
  const blind = await read(w, now, period);
  expect(blind).toMatchObject({
    completeness: "partial",
    missing: [{ item: "world", reason: "read-failed" }],
    untraced: { notCreated: 0, undetermined: 0, unread: 6 },
  });
  expect(blind.effects.item).toMatchObject({
    settled: { direct: 0 },
    unknown: { "read-failed": 3 },
  });
});

test("予約を作らない操作の申請でも、予約の行か通知があれば照合し、付与済みは控えだけで決める", async () => {
  const w = await world(),
    accepted = "「扉」が成立しました。search で確かめられます",
    cancelled = "取り下げられたため、「扉」は成立しませんでした。";
  for (const [text, arrived, released] of [
    [null, false],
    [null, true],
    [accepted, true],
    [accepted, false],
    [cancelled, false],
    [cancelled, true],
    [cancelled, true, true],
  ] as const) {
    const id = await request(
      w,
      at(-hour),
      text ? null : { state: "receiving", applicationId: randomUUID() },
      "memo",
    );
    if (arrived) await w.commit(derivedId(id + ":arrival"));
    if (released) await w.commit(derivedId(id + ":release"));
    if (text)
      await sql(
        "INSERT INTO player_notice(id,world_id,actor_id,created_at,text) VALUES($1,$2,$3,$4,$5)",
        [derivedId(id + ":notice"), w.id, w.actor, at(0), text],
      );
    else await reserve(w, at(0), { id });
  }
  const period = received(at(-day), at(0)),
    untraced = { notCreated: 0, undetermined: 0, unread: 0 };
  const { effects, ...report } = await read(w, at(day), period);
  expect(report).toMatchObject({ scanned: 7, untraced });
  expect(effects.item).toMatchObject({
    before: { ...none, due: 1 },
    unrecorded: { count: 1 },
    settled: { retried: 0, direct: 0, notRecorded: 0 },
  });
  expect(effects.state).toMatchObject({
    settled: { retried: 0, direct: 0, notRecorded: 1 },
    // 取りやめの通知と付与の控えがあれば、解除の控えの有無によらず矛盾とする。
    contradicted: 2,
  });
  expect(effects.unidentified).toMatchObject({
    cancelled: 1,
    unknown: { removed: 1 },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  // 取り置きだけを読めなければ、付与の判定も、痕跡のない申請の数も変えない。
  const traceless = await request(w, at(-hour), null);
  await sql("UPDATE bot_reservation SET reward=$2 WHERE world_id=$1", [
    w.id,
    { label: "銅貨", count: 1, remaining: 1, escrowId: randomUUID() },
  ]);
  const holds = vi
    .spyOn(runtime.agent.store, "holds")
    .mockRejectedValue(new Error("ServiceUnavailable"));
  const unheld = await read(w, at(day), period);
  expect(unheld).toMatchObject({
    completeness: "partial",
    missing: [{ item: "rewardRelease", reason: "read-failed" }],
    untraced: { ...untraced, notCreated: 1 },
  });
  const { rewardRelease, ...grants } = unheld.effects;
  expect({ ...grants, rewardRelease: effects.rewardRelease }).toEqual(effects);
  expect(rewardRelease.unknown).toEqual({ "read-failed": 2 });
  holds.mockRestore();
  await sql("DELETE FROM bot_request WHERE id=$1", [traceless]);
  await sql("UPDATE bot_reservation SET reward=NULL WHERE world_id=$1", [w.id]);
  // 控えを読めなくても、予約があった事実は残し、付与の判定だけを不明にする。
  vi.spyOn(runtime.agent.store, "receipts").mockRejectedValue(
    new Error("ServiceUnavailable"),
  );
  const blind = await read(w, at(day), period);
  expect(blind).toMatchObject({ scanned: 7, untraced });
  expect(blind.effects.item.unknown).toEqual({ "read-failed": 2 });
  expect(blind.effects.unidentified.unknown).toEqual({ "read-failed": 5 });
});

test("控えのない旧通知は、段ごとのIDと末尾の定型文だけで終わり方を決める", async () => {
  const w = await world(),
    quoted = "「「扉は成立しませんでした。」と書かれた札。」";
  const texts = [
    `${quoted}が届きました。search --kind self の belongings で確かめられます`,
    `${quoted}が成立しました。search で確かめられます`,
    "取り下げられたため、「扉が届きました。search で確かめられます」は成立しませんでした。",
    "条件がそろわなかったため、「扉」は成立しませんでした。取り置いた品は解かれました。",
    "到着予定の物品が申請時の内容と一致しないため、受け渡しを取りやめました。",
    `${quoted}`,
    "「扉」は成立しませんでした。のちに書き足した文",
  ];
  for (const [i, text] of texts.entries()) {
    const id = await request(w, at(-hour), reserved());
    if (i < 2) await w.commit(derivedId(id + ":arrival"));
    await sql(
      "INSERT INTO player_notice(id,world_id,actor_id,created_at,text) VALUES($1,$2,$3,$4,$5)",
      [derivedId(id + ":notice"), w.id, w.actor, at(0), text],
    );
  }
  const { effects } = await read(w, at(day), received(at(-day), at(0)));
  expect(effects.state.settled.notRecorded).toBe(2);
  expect(effects.unidentified).toMatchObject({
    cancelled: 3,
    unknown: { "not-recorded": 2 },
  });
});

test("多段の予約は段ごとに数え、途中で消えた段を未付与にしない", async () => {
  const w = await world(),
    now = at(day);
  const id = await request(
    w,
    at(-hour),
    reserved({ remainingStages: 2, reward: { itemId: randomUUID() } }),
  );
  await reserve(w, at(-1000), { id });
  await patrol(at(0));
  // 1段目が次の段を残さず終わった形。2段目以降があったかは記録から分からない。
  const report = await read(w, now, received(at(-day), at(0)));
  expect(report.effects).toMatchObject({
    item: { settled: { direct: 1 } },
    unidentified: { unknown: { removed: 1 } },
    rewardRelease: { unknown: { removed: 1 }, settled: { direct: 0 } },
  });
});

test("上限を超えた分は続きとして示し、ページを足すと重なりも漏れもない", async () => {
  const w = await world(),
    now = at(day);
  // 同じ期日と受付時刻が、ページの境目をまたぐ。
  await sql(
    `INSERT INTO bot_reservation(id,world_id,actor_id,due,text,operations) SELECT gen_random_uuid(),$1,$2,$3::timestamptz+(n/150)*interval '1 microsecond','包み','[]' FROM generate_series(1,401) n`,
    [w.id, w.actor, at(-hour)],
  );
  await sql(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,received_at,result)
     SELECT id,$2,$1,'試験',$3::timestamptz+((row_number() OVER (ORDER BY id))/400)*interval '1 microsecond',$4 FROM bot_reservation`,
    [w.id, w.actor, at(-hour), reserved()],
  );
  await sql(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,received_at,result) SELECT gen_random_uuid(),$2,$1,'試験',$3,'{"state":"accepted"}' FROM generate_series(1,200)`,
    [w.id, w.actor, at(-hour)],
  );
  // 段取りの開始も、同じ時刻がページの境目をまたぐ。
  const actor = await npc(w);
  await sql(
    `INSERT INTO npc_task_step(id,world_id,actor_id,outcome,at)
     SELECT gen_random_uuid(),$1,$2,'{"command":"plan"}',$3::timestamptz+(n/400)*interval '1 microsecond' FROM generate_series(1,1001) n`,
    [w.id, actor, at(-hour)],
  );
  const pages = async (query: object, always: object[] = []) => {
    const found: Report[] = [];
    let after: Report["next"] | undefined;
    do {
      const page = await read(w, now, { ...query, ...(after && { after }) });
      expect(page.completeness).toBe(
        page.next || always.length ? "partial" : "complete",
      );
      expect(page.missing).toEqual([
        ...always,
        ...(page.next ? [{ item: "next", reason: "truncated" }] : []),
      ]);
      found.push(page);
      after = page.next;
    } while (after);
    return [
      found.map((page) => page.scanned),
      found.reduce((n, page) => n + page.effects.item.before.due, 0),
    ];
  };
  expect(await pages({ scope: "open" })).toEqual([[200, 200, 1], 401]);
  expect(await pages(received(at(-day), at(0)))).toEqual([[500, 101], 401]);
  // 予約も通知も残っていない開始は、消えた記録として数える。
  const [scanned] = await pages(started(at(-day), at(0)), [unproven]);
  expect(scanned).toEqual([500, 500, 1]);
});

test("段取りの開始は期間の境目で分けて数え、記録がなくても、なかったとは示さない", async () => {
  const w = await world(),
    other = await world(),
    actor = await npc(w),
    now = at(day);
  const from = at(-hour),
    to = at(0);
  const inside = [await start(w, actor, from), await start(w, actor, at(-1))];
  await start(w, actor, at(-hour - 1));
  await start(w, actor, to);
  // 残る予約、完了を通知した予約の順。境目の外は、同じ状態でも数えない。
  await reserve(w, at(2 * day), { id: inside[0]! });
  await w.commit(derivedId(inside[1]! + ":arrival"));
  await sql(
    "INSERT INTO player_notice(id,world_id,actor_id,created_at,text,delivery) VALUES($1,$2,$3,$4,'届いた',$5)",
    [
      derivedId(inside[1]! + ":notice"),
      w.id,
      actor,
      at(0),
      {
        kind: "item",
        outcome: "accepted",
        reward: "none",
        before: { arrival: false, release: false },
      },
    ],
  );
  // 申請と、NPCのほかの操作の記録は入らない。
  await request(w, at(-1), reserved());
  await sql(
    `INSERT INTO npc_task_step(id,world_id,actor_id,input,outcome,at) VALUES($1,$2,$3,'{"command":"apply"}','{"command":"apply"}',$4)`,
    [randomUUID(), w.id, actor, at(-1)],
  );
  const found = await read(w, now, started(from, to));
  expect(found).toMatchObject({
    scope: "started",
    completeness: "partial",
    scanned: 2,
    next: null,
    untraced: { notCreated: 0, undetermined: 0, unread: 0 },
    effects: {
      item: {
        before: { ...none, notDue: 1 },
        settled: { retried: 0, direct: 1, notRecorded: 0 },
      },
    },
  });
  expect(found.missing).toEqual([unproven]);
  // まだ来ていない時刻の記録は、期間に含めても数えない。
  expect((await read(w, to, started(from, at(day)))).scanned).toBe(2);
  // 受付の照会は、段取りの開始があっても変わらない。
  const requests = await read(w, now, received(from, to));
  expect(requests).toMatchObject({ scanned: 1, completeness: "complete" });
  expect(requests.missing).toEqual([]);
  const empty = await read(other, now, started(from, to));
  expect(empty).toMatchObject({
    completeness: "partial",
    scanned: 0,
    next: null,
  });
  expect(empty.missing).toEqual([unproven]);
});

test("NPCと共に消えた開始は件数から減るだけで、別の世界の応答は変わらない", async () => {
  const [a, b] = [await world(), await world()],
    now = at(day),
    period = started(at(-hour), at(hour));
  const [gone, kept, away] = [await npc(a), await npc(a), await npc(b)];
  for (const [w, actor] of [
    [a, gone],
    [a, gone],
    [a, kept],
    [b, away],
  ] as const)
    await start(w, actor, at(0));
  const before = await read(b, now, period);
  expect(before.scanned).toBe(1);
  expect((await read(a, now, period)).scanned).toBe(3);
  await sql("DELETE FROM bot_npc WHERE world_id=$1 AND actor_id=$2", [
    a.id,
    gone,
  ]);
  const left = await read(a, now, period);
  expect(left).toMatchObject({ scanned: 1, completeness: "partial" });
  expect(left.missing).toEqual([unproven]);
  expect(await read(b, now, period)).toEqual(before);
});

test("読めなかった記録と、照会の途中で変わった予約を、食い違いにも正常にも数えない", async () => {
  const w = await world(),
    now = at(day),
    store = runtime.agent.store;
  const ids = [await reserve(w, at(-2)), await reserve(w, at(-1))];
  for (const id of ids) await w.commit(derivedId(id + ":arrival"));
  const original = store.receipts.bind(store);
  const receipts = vi.spyOn(store, "receipts");
  // 控えを読んだ後に、片方だけ完了する。
  receipts.mockImplementationOnce(async (...args) => {
    const found = await original(...args);
    await sql("DELETE FROM bot_reservation WHERE id=$1", [ids[0]]);
    return found;
  });
  expect((await read(w, now)).effects.item).toMatchObject({
    unrecorded: { count: 1 },
    changing: 1,
    settled: { direct: 0, retried: 0 },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  receipts.mockRejectedValueOnce(new Error("秘密の接続先"));
  const blind = await read(w, now);
  expect(blind).toMatchObject({
    completeness: "partial",
    missing: [{ item: "world", reason: "read-failed" }],
  });
  expect(blind.effects.item).toMatchObject({
    before: none,
    unrecorded: { count: 0 },
    unknown: { "read-failed": 1 },
  });
  expect(JSON.stringify(blind)).not.toContain("秘密");
  // 控えの読み取りが裏で続く間は枠を空けず、取り置きの読み取りも始めない。
  const slots = new ReadSlots(1),
    holds = vi.spyOn(store, "holds");
  await sql("UPDATE bot_reservation SET reward=$2 WHERE id=$1", [
    ids[1],
    { label: "銅貨", count: 1, remaining: 1, escrowId: randomUUID() },
  ]);
  const run = () =>
    slots.run((within) =>
      readReservationOutcomes(
        isolated.databases.postgres,
        store,
        {
          observedAt: now.toISOString(),
          graph: w.graph,
          within: (work, timeout) =>
            within(work, Math.min(timeout ?? 500, 500)),
        },
        { scope: "open", worldId: w.id },
      ),
    );
  let finish = () => {};
  receipts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([]);
      }),
  );
  expect((await run()).completeness).toBe("partial");
  await expect(run()).rejects.toMatchObject({ code: "READ_BUSY" });
  finish();
  // 裏の読み取りが終われば、枠を使い直せる。
  await vi.waitFor(() => slots.run(async () => {}));
  receipts.mockRejectedValueOnce(new Error("秘密の接続先"));
  expect((await run()).completeness).toBe("partial");
  expect(holds).not.toHaveBeenCalled();
  await vi.waitFor(() => slots.run(async () => {}));
  // 取り置きだけを読めなければ、控えで確かめた付与と解除は残し、取り置きの有無だけを不明にする。
  const released = await reserve(w, at(-1));
  await sql("UPDATE bot_reservation SET reward=$2 WHERE id=$1", [
    released,
    { label: "銅貨", count: 1, remaining: 1, escrowId: randomUUID() },
  ]);
  await w.commit(derivedId(released + ":release"));
  const bare = await reserve(w, at(-1));
  await sql("UPDATE bot_reservation SET reward=$2 WHERE id=$1", [
    bare,
    { label: "銅貨", count: 1, remaining: 1, escrowId: randomUUID() },
  ]);
  const unheld = async () => {
    const report = await read(w, now);
    expect(report).toMatchObject({
      completeness: "partial",
      missing: [{ item: "rewardRelease", reason: "read-failed" }],
      unconfirmed: { notDue: 0, due: 0, unknown: 0 },
      effects: {
        item: {
          before: { ...none, due: 1 },
          unrecorded: { count: 1 },
          releaseOnly: { count: 1 },
          changing: 0,
          unknown: {},
        },
        rewardRelease: {
          unrecorded: { count: 1 },
          holdMissing: 0,
          changing: 0,
          unknown: { "read-failed": 2 },
        },
      },
    });
  };
  holds.mockRejectedValueOnce(new Error("秘密の接続先"));
  await unheld();
  holds
    .mockImplementationOnce(async () => new Map())
    .mockRejectedValueOnce(new Error("秘密の接続先"));
  await unheld();
  // すべて読めれば、解いた記録も取り置きもない予約だけを holdMissing に入れる。
  expect((await read(w, now)).effects.rewardRelease).toMatchObject({
    unrecorded: { count: 1 },
    holdMissing: 1,
    unknown: { "not-recorded": 1 },
  });
  // 取り置きを読む直前に支払いが進めば、古い残額や古い取り置きとの不一致にしない。付与の判定は残す。
  const pay = (reward: object) =>
    sql("UPDATE bot_reservation SET reward=reward||$2::jsonb WHERE id=$1", [
      bare,
      reward,
    ]);
  const gone = async () => new Map<string, number>();
  for (const [reward, reread] of [
    [{ remaining: 0 }, "成功"],
    [{ remaining: 0 }, "失敗"],
    // 残額と取り置きのIDがともに変わり、新しい取り置きも次の再読までに減る。
    [{ remaining: 2, escrowId: randomUUID() }, "成功"],
    [{ remaining: 2, escrowId: randomUUID() }, "失敗"],
    [{ remaining: 1 }, "成功"],
  ] as const) {
    await pay({ remaining: 3, escrowId: randomUUID() });
    holds.mockImplementationOnce(async () => {
      await pay(reward);
      return gone();
    });
    if (reread === "成功") holds.mockImplementationOnce(gone);
    else holds.mockRejectedValueOnce(new Error("秘密の接続先"));
    const { effects } = await read(w, now);
    expect(effects.rewardRelease).toMatchObject({
      unrecorded: { count: 1 },
      holdMissing: 0,
      changing: 1,
    });
    expect(effects.item).toMatchObject({
      before: { ...none, due: 1 },
      unrecorded: { count: 1 },
      releaseOnly: { count: 1 },
      changing: 0,
      unknown: {},
    });
  }
  // 残額が0になれば取り置きは読まないので、使わなかった失敗を残さない。
  holds.mockReset().mockImplementation(gone);
  // 取り置きを読めなくても、控えと予約の再読は済ませ、変わったものを分ける。
  receipts.mockImplementationOnce(async (...args) => {
    const found = await original(...args);
    await sql("DELETE FROM bot_reservation WHERE id=$1", [released]);
    return found;
  });
  holds.mockRejectedValueOnce(new Error("秘密の接続先"));
  expect((await read(w, now)).effects.item).toMatchObject({
    unrecorded: { count: 1 },
    releaseOnly: { count: 0 },
    changing: 1,
  });
  await sql("UPDATE bot_reservation SET reward=NULL WHERE id=$1", [ids[1]]);
  await sql("DELETE FROM bot_reservation WHERE id=$1", [bare]);
  // 再確認だけを読めなかったときも、食い違いと決めない。
  receipts
    .mockImplementationOnce(original)
    .mockRejectedValueOnce(new Error("秘密の接続先"));
  expect(await read(w, now)).toMatchObject({
    unconfirmed: { notDue: 0, due: 1, unknown: 0 },
    effects: {
      item: { unrecorded: { count: 0 }, unknown: { "read-failed": 1 } },
    },
  });
  // 再確認が時間内に終わらなければ、件数を確かめたことにしない。
  receipts
    .mockImplementationOnce(original)
    .mockImplementationOnce(() => new Promise(() => {}));
  let reads = 0;
  const cut = await new ReadSlots().run((within) =>
    readReservationOutcomes(
      isolated.databases.postgres,
      store,
      {
        observedAt: now.toISOString(),
        graph: w.graph,
        within: (work, timeout) => within(work, ++reads === 3 ? 50 : timeout),
      },
      { scope: "open", worldId: w.id },
    ),
  );
  expect(reads).toBe(3);
  expect(cut).toMatchObject({
    completeness: "partial",
    missing: [{ item: "world", reason: "read-failed" }],
  });
  expect(cut.effects.item).toMatchObject({
    unrecorded: { count: 0 },
    unknown: { "read-failed": 1 },
  });
  // PostgreSQLの読み取りが時間の上限で打ち切られたら、0件とは返さず読めなかったことを示す。
  const lock = await isolated.databases.postgres.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE bot_reservation IN ACCESS EXCLUSIVE MODE");
    expect(await read(w, now)).toMatchObject({
      completeness: "unavailable",
      missing: [{ item: "reservations", reason: "read-failed" }],
      next: null,
    });
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
});

test("管理者と許可された世界のMCPだけが読め、本文と識別子を返さず、読んでも記録を変えない", async () => {
  const a = await world(),
    b = await world();
  const ids: string[] = [];
  for (const w of [a, b]) {
    ids.push(await reserve(w, at(-1000)));
    const actor = await npc(w);
    ids.push(actor, await start(w, actor, at(-1000)));
  }
  const state = async () => [
    (await sql("SELECT * FROM bot_reservation ORDER BY id")).rows,
    (await sql("SELECT * FROM player_notice ORDER BY id")).rows,
    (
      await isolated.databases.graph.executeQuery(
        "MATCH (n) WHERE n.worldId IN $graphs RETURN count(n) AS nodes",
        { graphs: [a.graph, b.graph] },
      )
    ).records.map((row) => String(row.get("nodes"))),
  ];
  const before = await state();
  const execute = (
    user: string,
    worldId: string,
    mcp?: McpPrincipal,
    query: object = { scope: "open" },
  ) =>
    auth.operations.execute(
      user,
      randomUUID(),
      {
        operation: "reservationOutcomes.read",
        query: { worldId, ...query } as Query,
      },
      { players: access.players, access, ...(mcp && { mcp }) } as never,
    );
  expect(await execute(admin, a.id)).toMatchObject({
    worldId: a.id,
    scanned: 1,
    effects: { item: { before: { due: 1 } } },
  });
  await expect(
    execute((await auth.person("user")).id, a.id),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  await expect(execute(admin, randomUUID())).rejects.toMatchObject({
    status: 404,
    code: "WORLD_NOT_FOUND",
  });
  await expect(
    execute(admin, a.id, undefined, received(at(0), at(0))),
  ).rejects.toThrow();
  const clientId = randomUUID(),
    grantId = randomUUID(),
    scopes = ["mcp.connect", "reservationOutcomes.read"];
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.clients.put",
    clientId,
    configuration: {
      name: "食い違いの確認",
      enabled: true,
      redirectUris: ["http://127.0.0.1:18981/callback"],
      scopes: ["reservationOutcomes.read"],
      worldIds: [a.id],
    },
    expectedVersion: 0,
    reason: "試験",
  });
  await sql(
    "INSERT INTO mcp_grant(id,client_id,user_id,scopes,world_ids,consent_hash) VALUES($1,$2,$3,$4,$5,$6)",
    [grantId, clientId, admin, scopes, [a.id], randomUUID()],
  );
  const mcp: McpPrincipal = {
    grantId,
    clientId,
    userId: admin,
    scopes,
    worldIds: [a.id],
    scope: "mcp.connect",
  };
  for (const query of [
    { scope: "open" },
    received(at(-day), at(0)),
    started(at(-day), at(0)),
  ]) {
    const text = JSON.stringify(await execute(admin, a.id, mcp, query));
    for (const hidden of [b.id, a.graph, a.actor, ...ids, "秘密"])
      expect(text).not.toContain(hidden);
  }
  // 権限外の世界は、あってもなくても同じ答えになる。
  for (const id of [b.id, randomUUID()])
    for (const query of [undefined, started(at(-day), at(0))])
      await expect(execute(admin, id, mcp, query)).rejects.toMatchObject({
        code: "MCP_TARGET_DENIED",
      });
  await expect(
    execute(admin, a.id, undefined, started(at(0), at(0))),
  ).rejects.toThrow();
  expect(await state()).toEqual(before);
});
