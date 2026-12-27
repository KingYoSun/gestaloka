import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { z } from "zod";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  type ReservationPatrolReport,
  RuntimeSettings,
} from "@gestaloka/contracts";
import { RuntimeControl } from "@gestaloka/server";
import { WorldAccess } from "@gestaloka/server/access";
import { BotPlay } from "@gestaloka/server/play";
import type { McpPrincipal } from "../../packages/server/src/http/mcp.js";
import { RuntimeMonitor } from "../../packages/server/src/runtime/monitor.js";
import { ReadSlots } from "../../packages/server/src/runtime/observation.js";
import {
  readReservationPatrol,
  recordReservationPatrol,
} from "../../packages/server/src/runtime/reservation-patrol.js";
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
const minute = 60000,
  day = 86400000;
// 巡回と照会の時刻を固定し、どちらも分の境目から数える。
const base = Math.floor(Date.now() / minute) * minute;
const at = (minutes: number) => new Date(base + minutes * minute);
const sql = (text: string, values: unknown[] = []) =>
  isolated.databases.postgres.query(text, values);

beforeEach(async () => {
  isolated = isolatedDatabases();
  await isolated.setup();
  scope = `patrol-${randomUUID()}`;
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
        prompt: "期限巡回の確認",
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
  const commit = async (
    commitId: string,
    nodes: object[] = [],
    edges: object[] = [],
  ) =>
    store.commit(await store.claim(graph, commitId), store.context(graph), {
      commitId,
      at: 0,
      changes: {
        nodes: nodes as never,
        edges: edges as never,
        revisions: [],
        endEdges: [],
      },
    });
  await commit(randomUUID(), [{ id: actor, kind: "existence", text: "旅人" }]);
  return { id, graph, actor, commit };
}
type World = Awaited<ReturnType<typeof world>>;
type Extra = Partial<{
  missing: number;
  requirements: object[];
  condition: object;
  quest_id: string;
  commission: boolean;
}>;
async function reserve(w: World, due: Date, extra: Extra = {}) {
  const id = randomUUID();
  await sql(
    "INSERT INTO bot_reservation(id,world_id,actor_id,due,text,operations,missing,requirements,condition,quest_id,reward) VALUES($1,$2,$3,$4,'秘密の包み',$5,$6,$7,$8,$9,$10)",
    [
      id,
      w.id,
      w.actor,
      due,
      extra.commission
        ? null
        : JSON.stringify([
            { type: "create", holder: w.actor, label: "秘密の包み" },
          ]),
      extra.missing ?? 0,
      extra.requirements ? JSON.stringify(extra.requirements) : null,
      extra.condition ?? null,
      extra.quest_id ?? null,
      extra.commission ? { label: "銅貨", count: 1, remaining: 1 } : null,
    ],
  );
  return id;
}
const commissions = (w: World, count: number, due: Date) =>
  sql(
    `INSERT INTO bot_reservation(id,world_id,actor_id,due,text,reward) SELECT gen_random_uuid(),$1,$2,$3,'依頼','{"label":"銅貨","count":1,"remaining":1}' FROM generate_series(1,$4::int)`,
    [w.id, w.actor, due, count],
  );
const mark = (w: World, id: string, time: Date) =>
  isolated.databases.graph.executeQuery(
    "CREATE (:WorldReservationReady {worldId:$worldId,id:$id,at:$at})",
    { worldId: w.graph, id, at: +time },
  );
const condition = { text: "雨が降る", expression: {} };
const patrol = (time: Date) =>
  new BotPlay(runtime, () => time).deliverReservations();
// 指定した予約の通知だけ保存できなくする。世界には確定し、予約の行が残る。
async function breakNotice(id: string) {
  await sql(
    `CREATE OR REPLACE FUNCTION refuse_notice() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF NEW.id='${derivedId(id + ":notice")}' THEN RAISE EXCEPTION '秘密の失敗'; END IF; RETURN NEW; END $f$`,
  );
  await sql(
    "CREATE TRIGGER refuse BEFORE INSERT ON player_notice FOR EACH ROW EXECUTE FUNCTION refuse_notice()",
  );
}
const repair = () => sql("DROP TRIGGER refuse ON player_notice");
// 期日から7日たち、取り置きを解いて取りやめる予約。取り置きが世界にないので、報酬の残りを決められず（#1747）、確定を断られ続ける。
const refusable = async (w: World, due: Date, count = 1) =>
  (
    await sql(
      `INSERT INTO bot_reservation(id,world_id,actor_id,due,text,changes,missing,requirements,reward)
       SELECT ('0'||substr(gen_random_uuid()::text,2))::uuid,$1,$2::uuid,$3,'焚き火',$4,1,'[{"label":"薪","count":1,"usage":"consume"}]',
         jsonb_build_object('label','銅貨','count',1,'remaining',2,'itemId',gen_random_uuid(),'heldBy',$2::uuid,'escrowId',gen_random_uuid())
       FROM generate_series(1,$5::int) RETURNING id`,
      [
        w.id,
        w.actor,
        due,
        { nodes: [], revisions: [], edges: [], endEdges: [] },
        count,
      ],
    )
  ).rows.map((row) => row.id as string);
// 食い違いの原因を直す。取り置きを世界に戻す。
const restoreEscrows = async (w: World) =>
  isolated.databases.graph.executeQuery(
    "UNWIND $held AS held CREATE (:WorldItemReservation {worldId:$worldId,id:held.escrow,itemId:held.item,quantity:2})",
    {
      worldId: w.graph,
      held: (
        await sql(
          "SELECT reward->>'escrowId' AS escrow,reward->>'itemId' AS item FROM bot_reservation WHERE world_id=$1 AND reward IS NOT NULL",
          [w.id],
        )
      ).rows,
    },
  );
const escrows = async (w: World) =>
  (
    await isolated.databases.graph.executeQuery(
      "MATCH (r:WorldItemReservation {worldId:$worldId}) RETURN r",
      { worldId: w.graph },
    )
  ).records.length;
// 世界に届いた品と、本人への通知の数。
const outcome = async (w: World) => ({
  items: (
    await isolated.databases.graph.executeQuery(
      "MATCH (n:WorldNode {worldId:$worldId,kind:'existence'}) WHERE n.data CONTAINS '秘密の包み' RETURN n",
      { worldId: w.graph },
    )
  ).records.length,
  notices: (await sql("SELECT 1 FROM player_notice WHERE world_id=$1", [w.id]))
    .rowCount,
});
type Report = z.infer<typeof ReservationPatrolReport>;
const read = async (
  w: { id: string; graph: string | null },
  now: Date,
  from = at(0),
  to = at(10),
): Promise<Report> =>
  new ReadSlots().run((within) =>
    readReservationPatrol(
      isolated.databases.postgres,
      runtime.agent.store,
      { observedAt: now.toISOString(), graph: w.graph, within },
      { worldId: w.id, from: from.toISOString(), to: to.toISOString() },
    ),
  );
// 予約の行を、重なりなくどれか1つの区分に数える。
const sorted = ({ waiting, applied, excluded, unknown }: Report) =>
  waiting.count +
  (applied ? applied.notWaiting.arrival + applied.notWaiting.releaseOnly : 0) +
  excluded.condition +
  excluded.requirements +
  excluded.blueprint +
  unknown;
const rows = async () =>
  (await sql("SELECT id FROM bot_reservation ORDER BY id")).rows.map(
    (row) => row.id as string,
  );

test.each(["停止", "処理", "対象なし"] as const)(
  "同じ失敗回数でも、後続の%sを記録で見分け、別の世界には失敗を伝えない",
  async (mode) => {
    const a = await world(),
      b = await world();
    const failing = await reserve(a, at(-30));
    const others = mode === "停止" ? at(-20) : at(-40);
    if (mode !== "対象なし")
      for (const w of [a, a, b, b]) await reserve(w, others);
    await breakNotice(failing);
    for (const i of [0, 1, 2])
      await expect(patrol(at(i))).rejects.toThrow("秘密の失敗");
    const [own, other] = [await read(a, at(3.5)), await read(b, at(3.5))];
    expect(own.period).toMatchObject({
      failures: 3,
      lastFailure: { at: at(2).toISOString(), code: "P0001" },
      minutesWithoutRecord: 0,
      uncertainPatrols: 0,
      cleared: mode === "処理" ? 2 : 0,
      failedCleared: mode === "処理" ? 2 : 0,
      interrupted: mode === "停止" ? 3 : 0,
      others: { 停止: "stopped", 処理: "cleared", 対象なし: "none" }[mode],
    });
    expect(own.lastListed).toMatchObject({
      failed: true,
      unreached: mode === "停止" ? 2 : 0,
    });
    // 失敗した予約は世界に確定済みで、巡回の対象としても残る。
    expect(own.waiting.count).toBe(mode === "停止" ? 3 : 1);
    expect(own.applied).toEqual({
      waiting: { arrival: 1, releaseOnly: 0 },
      notWaiting: { arrival: 0, releaseOnly: 0 },
    });
    expect(other.period).toMatchObject({
      failures: 0,
      lastFailure: null,
      patrols: { 停止: 3, 処理: 1, 対象なし: 0 }[mode],
      cleared: mode === "処理" ? 2 : 0,
      others: mode === "停止" ? "stopped" : "none",
    });
    expect(other.waiting.count).toBe(mode === "停止" ? 2 : 0);
    expect(other.lastPatrol).toMatchObject({
      startedAt: at(2).toISOString(),
      world: mode === "停止" ? "listed" : "absent",
    });
    const text = JSON.stringify(other);
    for (const hidden of [a.id, a.graph, failing, "秘密", "P0001"])
      expect(text).not.toContain(hidden);
    // 原因が解ければ残りも一覧から消え、過去の失敗はそのまま残る。
    await repair();
    await patrol(at(3));
    const later = await read(a, at(4.5));
    expect(later.waiting).toMatchObject({ count: 0, oldest: null });
    expect(later.lastListed).toMatchObject({ failed: false, unreached: 0 });
    expect(later.period).toMatchObject({
      failures: 3,
      cleared: { 停止: 3, 処理: 3, 対象なし: 1 }[mode],
      others: { 停止: "stopped-earlier", 処理: "cleared", 対象なし: "none" }[
        mode
      ],
    });
    expect((await read(b, at(4.5))).period.others).toBe(
      mode === "停止" ? "stopped-earlier" : "none",
    );
  },
);

test.each([
  ["失敗の前に終わった", "none", 1],
  ["失敗の前に終わった", "none", 1 / 6],
  ["失敗の間に手前で消えた", "cleared", 1],
  ["失敗の間に手前で消えた", "cleared", 1 / 6],
] as const)(
  "失敗回数と消えた件数が同じでも、%s予約を見分け、復旧した予約そのものを含めない（%s、%f分間隔）",
  async (_mode, others, step) => {
    const w = await world(),
      during = others === "cleared";
    const failing = await reserve(w, during ? at(-30) : at(step / 2));
    await breakNotice(failing);
    await reserve(w, at(-40));
    if (!during) {
      await reserve(w, at(-40));
      await patrol(at(0));
    }
    const first = during ? 0 : 1;
    for (const i of [0, 1, 2]) {
      if (during && i === 1) await reserve(w, at(-40));
      await expect(patrol(at((first + i) * step))).rejects.toThrow(
        "秘密の失敗",
      );
    }
    const last = (first + 2) * step;
    const report = await read(w, at(last + 0.5));
    expect(report.period).toMatchObject({
      failures: 3,
      cleared: 2,
      failedCleared: during ? 2 : 0,
      interrupted: 0,
      others,
    });
    expect(report.lastListed).toMatchObject({
      startedAt: at(last).toISOString(),
      failed: true,
      cleared: 0,
      unreached: 0,
    });
    await repair();
    await patrol(at(last + step));
    const later = await read(w, at(last + step + 0.5));
    expect(later.period).toMatchObject({
      failures: 3,
      cleared: 3,
      failedCleared: during ? 2 : 0,
      others,
    });
    expect(later.lastListed).toMatchObject({ failed: false, cleared: 1 });
  },
);

test.each([
  "同じ巡回",
  "前の巡回",
  "失敗の後、記録の前にCも消える",
  "ロック中で飛ばしたAが別の処理で消える",
] as const)(
  "手前のAが消えBで失敗してもCの未到達を隠さず、消えた件数を起きた巡回ごとに示す（%s）",
  async (mode) => {
    const w = await world(),
      names = new Map<string, string>(),
      // 巡回が予約ごとの処理を呼んだ順と、そのうち行のロックを取れて処理に入った順。
      called: string[] = [],
      entered: string[] = [];
    let failed: (() => Promise<unknown>) | undefined;
    const run = RuntimeControl.runWhenActive.bind(RuntimeControl);
    vi.spyOn(RuntimeControl, "runWhenActive").mockImplementation(
      async (pool, work) => {
        try {
          return await run(pool, async (db) => {
            const query = db.query.bind(db) as (
              ...args: unknown[]
            ) => Promise<{ rowCount: number }>;
            Object.assign(db, {
              query: async (...args: unknown[]) => {
                const result = await query(...args);
                if (
                  /FROM bot_reservation .*SKIP LOCKED/.test(String(args[0]))
                ) {
                  const name = names.get((args[1] as string[])[0]!)!;
                  called.push(name);
                  if (result.rowCount) entered.push(name);
                }
                return result;
              },
            });
            try {
              return await work(db);
            } finally {
              delete (db as { query?: unknown }).query;
            }
          });
        } catch (error) {
          await failed?.();
          throw error;
        }
      },
    );
    const add = async (name: string, due: Date) => {
      const id = await reserve(w, due);
      names.set(id, name);
      return id;
    };
    // 巡回の処理が確定した予約だけに、本人への通知が残る。
    const notified = async () => {
      const { rows } = await sql("SELECT id FROM player_notice");
      return [...names]
        .filter(([id]) =>
          rows.some((row) => row.id === derivedId(id + ":notice")),
        )
        .map(([, name]) => name);
    };
    const second = (seconds: number) => new Date(base + seconds * 1000);
    const a = await add("A", at(-3));
    if (mode === "前の巡回") await patrol(second(0));
    const b = await add("B", at(-2)),
      c = await add("C", at(-1));
    await breakNotice(b);
    const remove = "DELETE FROM bot_reservation WHERE id=$1",
      locked = mode === "ロック中で飛ばしたAが別の処理で消える",
      gone = mode === "失敗の後、記録の前にCも消える",
      other = await isolated.databases.postgres.connect();
    failed = async () => {
      if (locked) await other.query("COMMIT");
      if (gone) await sql(remove, [c]);
    };
    try {
      await other.query("BEGIN");
      if (locked) await other.query(remove, [a]);
      await expect(patrol(second(10))).rejects.toThrow("秘密の失敗");
    } finally {
      await other.query("ROLLBACK");
      other.release();
      failed = undefined;
    }
    // 飛ばしたAも呼び出しには入るので、消えた件数に数える。処理には入らず、通知も残らない。
    expect(called).toEqual(["A", "B"]);
    expect(entered).toEqual(locked ? ["B"] : ["A", "B"]);
    expect(await notified()).toEqual(locked ? [] : ["A"]);
    expect(await rows()).toEqual((gone ? [b] : [b, c]).sort());
    const report = await read(w, at(1)),
      same = mode !== "前の巡回";
    expect(report.lastListed).toMatchObject({
      failed: true,
      cleared: same ? 1 : 0,
      unreached: 1,
    });
    expect(report.period).toMatchObject({
      patrols: same ? 1 : 2,
      cleared: 1,
      failures: 1,
      failedCleared: same ? 1 : 0,
      interrupted: 1,
      others: "stopped",
    });
    // 後続が取り下げられ、Bが失敗し続けても、後続に届いたことにはしない。
    await sql("DELETE FROM bot_reservation WHERE id=$1", [c]);
    await expect(patrol(second(20))).rejects.toThrow("秘密の失敗");
    expect(called).toEqual(["A", "B", "B"]);
    const later = await read(w, at(1));
    expect(later.lastListed).toMatchObject({ cleared: 0, unreached: 0 });
    expect(later.period).toMatchObject({
      cleared: 1,
      failures: 2,
      failedCleared: same ? 1 : 0,
      interrupted: 1,
      others: "stopped-earlier",
    });
  },
);

test("確定を断られた1件は残して後続を同じ巡回で届け、重なる巡回でも品と通知を重ねず、原因が解ければ次の巡回で終える（#1746）", async () => {
  const a = await world(),
    b = await world();
  const [refused] = await refusable(a, at(-9 * 1440));
  for (const w of [a, a, b, b]) await reserve(w, at(-1));
  const reward = async () =>
    (await sql("SELECT due,missing,reward FROM bot_reservation")).rows;
  const before = (await reward())[0];
  await expect(patrol(at(0))).rejects.toThrow("予約1件の確定を断られました");
  expect(await rows()).toEqual([refused]);
  for (const w of [a, b])
    expect(await outcome(w)).toEqual({ items: 2, notices: 2 });
  // 失敗した当人、同じ巡回で消えた後続、届かなかった予約を分けて記録する。
  expect(await read(a, at(0.5))).toMatchObject({
    waiting: { count: 1 },
    applied: { waiting: { arrival: 0, releaseOnly: 0 } },
    lastListed: { failed: true, cleared: 2, unreached: 0, remaining: 0 },
    period: {
      failures: 1,
      failedCleared: 2,
      interrupted: 0,
      lastFailure: { code: "WORLD_CONFLICT" },
      others: "cleared",
    },
  });
  expect(await read(b, at(0.5))).toMatchObject({
    lastListed: { failed: false, cleared: 2, unreached: 0 },
    period: { failures: 0, lastFailure: null, others: "none" },
  });
  for (const w of [a, b]) await reserve(w, at(0));
  await Promise.allSettled([1, 1, 1].map((i) => patrol(at(i))));
  await expect(patrol(at(2))).rejects.toThrow("予約1件の確定を断られました");
  expect(await rows()).toEqual([refused]);
  expect(await reward()).toEqual([before]);
  for (const w of [a, b])
    expect(await outcome(w)).toEqual({ items: 3, notices: 3 });
  await restoreEscrows(a);
  await patrol(at(3));
  await patrol(at(4));
  expect(await rows()).toEqual([]);
  expect(await escrows(a)).toBe(0);
  expect(await outcome(a)).toEqual({ items: 3, notices: 4 });
});

test.each(["ない", "個数が合わない"] as const)(
  "取り置きが%sために残額を決められない予約だけを保留し、別の世界で断られた予約の後続にも同じ巡回で届き、重なる巡回でも繰り返さない（#1747）",
  async (cause) => {
    const [a, b, c] = [await world(), await world(), await world()];
    const { graph } = isolated.databases;
    const hold = (w: World, id: string, itemId: string, quantity: number) =>
      graph.executeQuery(
        "CREATE (:WorldItemReservation {worldId:$worldId,id:$id,itemId:$itemId,quantity:toInteger($quantity)})",
        { worldId: w.graph, id, itemId, quantity },
      );
    const [unsettled] = await refusable(a, at(-10 * 1440));
    const { escrowId, itemId } = (
      await sql("SELECT reward FROM bot_reservation WHERE id=$1", [unsettled])
    ).rows[0].reward as { escrowId: string; itemId: string };
    if (cause === "個数が合わない") await hold(a, escrowId, itemId, 3);
    // 報酬はなく、納めた品の取り置きが世界にない予約。残額とは関係なく、世界が確定を断る。
    const [refused] = await refusable(b, at(-9 * 1440));
    const [given, wood] = [randomUUID(), randomUUID()];
    await sql("UPDATE bot_reservation SET reward=NULL WHERE id=$1", [refused]);
    await sql(
      "INSERT INTO bot_reservation_contribution VALUES($1,$2::uuid,$3)",
      [
        given,
        refused,
        {
          id: given,
          actor: b.actor,
          heldBy: b.actor,
          itemId: wood,
          count: 1,
          requirement: 0,
        },
      ],
    );
    for (const w of [a, b, c]) await reserve(w, at(-1));
    const kept = async () => ({
      rows: (
        await sql(
          "SELECT to_jsonb(r)-'refused_at' AS row FROM bot_reservation r WHERE id=ANY($1::uuid[]) ORDER BY due",
          [[unsettled, refused]],
        )
      ).rows,
      given: (await sql("SELECT * FROM bot_reservation_contribution")).rows,
      holds: (
        await graph.executeQuery(
          "MATCH (r:WorldItemReservation) WHERE r.worldId IN $worlds RETURN properties(r) AS hold",
          { worlds: [a.graph, b.graph] },
        )
      ).records.map((record) => record.toObject()),
      ended: await Promise.all(
        [a, b].map((w) =>
          runtime.agent.store.receiptIds(
            w.graph,
            [unsettled, refused].flatMap((id) =>
              [":arrival", ":release"].map((end) => derivedId(id + end)),
            ),
          ),
        ),
      ),
    });
    const before = await kept();
    expect(before.rows).toHaveLength(2);
    await expect(patrol(at(0))).rejects.toMatchObject({
      message: expect.stringContaining(
        "予約2件の確定を断られました",
      ) as unknown,
      cause: {
        message: expect.stringContaining(
          "報酬の残りを確かめられない",
        ) as unknown,
      },
    });
    expect(await rows()).toEqual([unsettled, refused].sort());
    expect(await kept()).toEqual(before);
    const once = { items: 1, notices: 1 };
    for (const w of [a, b, c]) expect(await outcome(w)).toEqual(once);
    for (const w of [a, b])
      expect(await read(w, at(0.5))).toMatchObject({
        waiting: { count: 1 },
        lastListed: { failed: true, cleared: 1, unreached: 0, remaining: 0 },
        period: { failures: 1, lastFailure: { code: "WORLD_CONFLICT" } },
      });
    expect((await read(c, at(0.5))).period).toMatchObject({ failures: 0 });

    await Promise.allSettled([1, 1, 1].map((i) => patrol(at(i))));
    await expect(patrol(at(2))).rejects.toThrow("予約2件の確定を断られました");
    expect(await kept()).toEqual(before);
    for (const w of [a, b, c]) expect(await outcome(w)).toEqual(once);

    // 照合を終えて取り置きがそろえば、それぞれ1度だけ取りやめて知らせる。
    if (cause === "個数が合わない")
      await graph.executeQuery(
        "MATCH (r:WorldItemReservation {worldId:$worldId}) SET r.quantity=2",
        { worldId: a.graph },
      );
    else await restoreEscrows(a);
    await expect(patrol(at(3))).rejects.toMatchObject({
      message: expect.stringContaining(
        "予約1件の確定を断られました",
      ) as unknown,
      cause: { message: "取り置きはすでに解放されています" },
    });
    expect(await rows()).toEqual([refused]);
    await hold(b, given, wood, 1);
    await patrol(at(4));
    await Promise.all([5, 5].map((i) => patrol(at(i))));
    expect(await rows()).toEqual([]);
    for (const w of [a, b]) {
      expect(await escrows(w)).toBe(0);
      expect(await outcome(w)).toEqual({ items: 1, notices: 2 });
    }
    expect(await outcome(c)).toEqual(once);
  },
);

test("確定を断られる予約が一覧の上限を超え、巡回が途中で切れても、手前と奥の予約に届き、原因が解ければすべて終える（#1746）", async () => {
  const a = await world(),
    b = await world(),
    due = at(-2 * 1440),
    refused = 251;
  await refusable(a, at(-9 * 1440), refused);
  // 同じ時刻に対象になる予約のうち、最後に並ぶ予約。
  const last = async (w: World) =>
    sql(
      "UPDATE bot_reservation SET id=('f'||substr(id::text,2))::uuid WHERE id=$1",
      [await reserve(w, due)],
    );
  for (const w of [a, a, b, b]) await last(w);
  await expect(patrol(at(0))).rejects.toThrow("予約200件の確定を断られました");
  expect((await read(a, at(0.5))).lastListed).toMatchObject({
    complete: false,
    failed: true,
    unreached: 0,
  });
  // 期日の古い予約が後から対象になり、次の巡回は3件目で切れる。
  await reserve(b, at(-10 * 1440));
  const run = RuntimeControl.runWhenActive.bind(RuntimeControl);
  let calls = 0;
  const cut = vi
    .spyOn(RuntimeControl, "runWhenActive")
    .mockImplementation(async (...args) => {
      if (++calls === 3) throw new Error("接続断");
      return run(...args);
    });
  await expect(patrol(at(1))).rejects.toThrow("接続断");
  expect(await outcome(b)).toEqual({ items: 1, notices: 1 });
  // 巡回の途中で加わった予約は、次の巡回で届く。
  calls = 3;
  cut.mockImplementation(async (...args) => {
    if (++calls === 4) await reserve(b, at(1));
    return run(...args);
  });
  await expect(patrol(at(2))).rejects.toThrow("確定を断られました");
  expect(await outcome(a)).toEqual({ items: 2, notices: 2 });
  expect(await outcome(b)).toEqual({ items: 3, notices: 3 });
  await expect(patrol(at(3))).rejects.toThrow("確定を断られました");
  cut.mockRestore();
  expect(await outcome(b)).toEqual({ items: 4, notices: 4 });
  expect(await rows()).toHaveLength(refused);
  await restoreEscrows(a);
  await patrol(at(4));
  expect(await rows()).toHaveLength(refused - 200);
  await patrol(at(5));
  expect(await rows()).toEqual([]);
  expect(await escrows(a)).toBe(0);
  expect(await outcome(a)).toEqual({ items: 2, notices: 2 + refused });
}, 180000);

test("対象になる時刻が拒否の時刻と同じで一覧の上限を超えても、同じ時刻の巡回で後続に届き、時刻が進めば試し直す（#1746）", async () => {
  const a = await world(),
    b = await world(),
    now = at(0),
    refused = await refusable(a, at(-7 * 1440), 201),
    // refusable のIDは0で始まるので、同じ時刻ではその後ろに並ぶ。
    id = "f" + (await reserve(b, now)).slice(1);
  await sql("UPDATE bot_reservation SET id=$1 WHERE world_id=$2", [id, b.id]);
  await expect(patrol(now)).rejects.toThrow("予約200件の確定を断られました");
  expect(await rows()).toContain(id);
  await expect(patrol(now)).rejects.toThrow("予約1件の確定を断られました");
  expect(await rows()).toEqual([...refused].sort());
  expect(await outcome(b)).toEqual({ items: 1, notices: 1 });
  await patrol(now);
  await restoreEscrows(a);
  await patrol(now);
  expect(await rows()).toHaveLength(201);
  await patrol(new Date(+now + 1));
  await patrol(new Date(+now + 1));
  expect(await rows()).toEqual([]);
  expect(await outcome(a)).toEqual({ items: 0, notices: 201 });
}, 90000);

test("条件がそろったのに確定を断られる予約が印の上限を超えても、先に印の付いた後続に届く（#1746）", async () => {
  const a = await world(),
    b = await world(),
    due = at(-1440);
  const refused = await refusable(a, due, 201);
  // 前提が終わっているので、期日から7日を待たずに取りやめる。
  await sql(
    "UPDATE bot_reservation SET missing=0,requirements=NULL,condition=$1,premises=ARRAY[gen_random_uuid()]",
    [condition],
  );
  for (const id of refused) await mark(a, id, at(-1));
  const waiting = await reserve(b, due, { condition });
  await mark(b, waiting, at(-2));
  await expect(patrol(at(0))).rejects.toThrow("予約200件の確定を断られました");
  expect(await rows()).toContain(waiting);
  await expect(patrol(at(1))).rejects.toThrow("確定を断られました");
  expect(await rows()).toEqual([...refused].sort());
  expect(await outcome(b)).toEqual({ items: 1, notices: 1 });
}, 90000);

test.each([
  "一覧の取得",
  "通知の保存",
  "世界の保存",
  "断られた後の確定",
  "確定の終わりが不明",
] as const)(
  "%sの失敗は1件だけの失敗とみなさずに巡回を止め、復旧後に効果を重ねない（#1746）",
  async (mode) => {
    const w = await world();
    // 先に確定した分は、後の失敗で取り消さない。
    const early = await reserve(w, at(-10 * 1440));
    const target =
      mode === "断られた後の確定"
        ? (await refusable(w, at(-9 * 1440)))[0]!
        : await reserve(w, at(-9 * 1440));
    const later = await reserve(w, at(-1));
    const run = RuntimeControl.runWhenActive.bind(RuntimeControl);
    let calls = 0;
    if (mode === "一覧の取得")
      vi.spyOn(runtime.agent.store, "readyReservations").mockRejectedValue(
        new Error("障害"),
      );
    else if (mode === "通知の保存") await breakNotice(target);
    else
      vi.spyOn(RuntimeControl, "runWhenActive").mockImplementation(
        async (db, work) => {
          if (++calls < 2) return run(db, work);
          if (mode === "世界の保存")
            vi.spyOn(runtime.agent.store, "commit").mockRejectedValue(
              new Error("障害"),
            );
          if (mode !== "断られた後の確定") {
            const done = await run(db, work);
            // COMMIT は届いたが、応答を受け取れなかった。
            throw done && new Error("障害");
          }
          return run(db, async (client) => {
            await work(client);
            throw new Error("障害");
          });
        },
      );
    await expect(patrol(at(0))).rejects.toThrow(/障害|秘密の失敗/);
    vi.restoreAllMocks();
    const left = {
      一覧の取得: [early, target, later],
      確定の終わりが不明: [later],
    }[mode as string] ?? [target, later];
    expect(await rows()).toEqual(left.sort());
    expect(
      (await sql("SELECT 1 FROM bot_reservation WHERE refused_at IS NOT NULL"))
        .rowCount,
    ).toBe(0);
    if (mode !== "一覧の取得")
      expect((await read(w, at(0.5))).lastListed).toMatchObject({
        failed: true,
        cleared: 1,
        unreached: 1,
      });
    if (mode === "通知の保存") await repair();
    if (mode === "断られた後の確定") await restoreEscrows(w);

    for (const i of [1, 2]) await patrol(at(i));
    expect(await rows()).toEqual([]);
    expect(await outcome(w)).toEqual({
      items: mode === "断られた後の確定" ? 2 : 3,
      notices: 3,
    });
  },
);

test("失敗した巡回で残った予約を、失敗のない巡回で残った予約と分ける", async () => {
  const w = await world(),
    item = { id: await reserve(w, at(-1)), world_id: w.id };
  const record = (minutes: number, error?: Error) =>
    recordReservationPatrol(
      isolated.databases.postgres,
      {
        startedAt: at(minutes),
        complete: true,
        due: error ? [item, { ...item, id: randomUUID() }] : [item],
        reached: 1,
        held: [],
        refused: [],
        error,
      },
      at(minutes),
    );
  await record(0);
  expect((await read(w, at(1.5))).period.others).toBe("none");
  await record(1, new Error("x"));
  expect((await read(w, at(2.5))).period).toMatchObject({
    failedCleared: 0,
    failedRemaining: 1,
    others: "remaining",
  });
});

test("期日と7日の境界、印、材料、掲示板、設計図を巡回と同じ条件で分ける", async () => {
  const w = await world(),
    now = at(0),
    ms = (value: number) => new Date(+now + value);
  const listed = [
    await reserve(w, now),
    await reserve(w, ms(-7 * day), { missing: 1, requirements: [{}] }),
    await reserve(w, ms(-7 * day), { condition }),
    await reserve(w, ms(-5), { commission: true }),
  ];
  const marked = [
    await reserve(w, ms(-3 * day), { condition }),
    // 印と7日の経過の両方に当てはまる予約も、1回だけ処理する。
    await reserve(w, ms(-7 * day), { condition }),
  ];
  // 印があっても、期日前と材料待ちの予約は成立させない。
  const early = [
    await reserve(w, ms(1), { condition }),
    await reserve(w, ms(-1), { condition, missing: 1, requirements: [{}] }),
  ];
  for (const id of [...marked, ...early]) await mark(w, id, ms(-1000));
  const waits = [
    ...early,
    await reserve(w, ms(1)),
    await reserve(w, ms(-7 * day + 1), { missing: 1, requirements: [{}] }),
    await reserve(w, ms(-7 * day + 1), { condition }),
    await reserve(w, ms(-10 * day), { quest_id: randomUUID() }),
  ];
  const report = await read(w, now);
  expect(report).toMatchObject({
    completeness: "complete",
    observedAt: now.toISOString(),
    waiting: { count: 6, ready: 3, graceExpired: 2, commission: 1 },
    excluded: { condition: 1, requirements: 2, blueprint: 1 },
    unknown: 0,
    lastPatrol: null,
    lastListed: null,
  });
  // 7日経過した予約の予定時刻は、期日ではなく7日後。
  expect(report.waiting.oldest).toEqual({
    notBefore: ms(-1000).toISOString(),
    notAfter: ms(-1000).toISOString(),
  });
  expect(sorted(report)).toBe(10);
  const handled = vi.spyOn(RuntimeControl, "runWhenActive");
  await patrol(now);
  expect(handled).toHaveBeenCalledTimes(listed.length + marked.length);
  expect(await rows()).toEqual([...waits].sort());
  expect((await read(w, now)).waiting.count).toBe(0);
});

test("最古の予定時刻は、8日目の印でも7日後を超えず、要件のそろった時刻が不明なら範囲で返す", async () => {
  const w = await world(),
    now = at(0);
  const late = await reserve(w, new Date(+now - 9 * day), { condition });
  await mark(w, late, new Date(+now - day));
  expect((await read(w, now)).waiting.oldest).toEqual({
    notBefore: new Date(+now - 2 * day).toISOString(),
    notAfter: new Date(+now - 2 * day).toISOString(),
  });
  await reserve(w, new Date(+now - 3 * day), { requirements: [{}] });
  const report = await read(w, now);
  expect(report.waiting.oldest).toEqual({
    notBefore: new Date(+now - 3 * day).toISOString(),
    notAfter: new Date(+now - 2 * day).toISOString(),
  });
  expect(report.missing).toContainEqual({
    item: "waiting.oldest",
    reason: "not-recorded",
  });
});

test("世界への反映は巡回の対象かどうかと別に数え、控えがないことを異常にしない", async () => {
  const w = await world(),
    now = at(0),
    due = new Date(+now - day),
    old = new Date(+now - 8 * day);
  const states: [Date, Extra, boolean][] = [
    [due, {}, false],
    [due, { condition }, true],
    [due, { condition }, false],
    [due, { missing: 1, requirements: [{}] }, false],
    [old, { condition }, false],
    [old, { missing: 1, requirements: [{}] }, false],
  ];
  for (const suffix of [":arrival", ":release", undefined])
    for (const [time, extra, marked] of states) {
      const id = await reserve(w, time, extra);
      if (marked) await mark(w, id, due);
      if (suffix) await w.commit(derivedId(id + suffix));
    }
  const report = await read(w, now);
  expect(report).toMatchObject({
    completeness: "complete",
    waiting: { count: 12, ready: 6, graceExpired: 6 },
    applied: {
      waiting: { arrival: 4, releaseOnly: 4 },
      notWaiting: { arrival: 2, releaseOnly: 2 },
    },
    excluded: { condition: 1, requirements: 1 },
    unknown: 0,
  });
  expect(sorted(report)).toBe(18);
  // 確定記録か印を読めなければ、正当な待ちに数えない。巡回の対象は変わらない。
  const store = runtime.agent.store;
  const receipts = vi
    .spyOn(store, "receiptIds")
    .mockRejectedValue(new Error("ServiceUnavailable"));
  const blind = await read(w, now);
  expect(blind).toMatchObject({
    completeness: "partial",
    waiting: { count: 12 },
    applied: null,
    excluded: { condition: 0, requirements: 0 },
    unknown: 6,
  });
  expect(blind.missing).toContainEqual({
    item: "applied",
    reason: "read-failed",
  });
  receipts.mockRestore();
  // 照合する世界のグラフが分からないときも、控えなしとは扱わない。
  const { readAt, observedAt, ...same } = blind;
  expect(readAt.applied).toBeNull();
  expect(await read({ ...w, graph: null }, now)).toMatchObject({
    ...same,
    observedAt,
    readAt: { applied: null },
  });
  const marks = vi
    .spyOn(store, "readyReservationMarks")
    .mockRejectedValue(new Error("ServiceUnavailable"));
  const unmarked = await read(w, now);
  // 印のある予約は対象か分からなくなるが、7日経過は印がなくても対象と分かる。
  // 続く確定記録は読み始めないので、控えなしとせず、待ちでない予約はすべて不明にする。
  expect(unmarked).toMatchObject({
    completeness: "partial",
    waiting: { count: 9, ready: 3, graceExpired: 6 },
    applied: null,
    excluded: { condition: 0, requirements: 0 },
    unknown: 9,
    readAt: { conditions: null },
  });
  expect(sorted(unmarked)).toBe(18);
  for (const item of ["conditions", "applied"])
    expect(unmarked.missing).toContainEqual({ item, reason: "read-failed" });
  // 印がちょうど上限の200件なら、載らない印があり得る。
  marks.mockResolvedValue(
    Array.from({ length: 200 }, () => ({ id: randomUUID(), at: 0 })),
  );
  const full = await read(w, now);
  expect(full).toMatchObject({ completeness: "partial", unknown: 2 });
  expect(full.missing).toContainEqual({
    item: "conditions",
    reason: "truncated",
  });
});

test("照会の途中で完了した予約を、世界への反映だけが残った予約に数えない", async () => {
  const w = await world(),
    store = runtime.agent.store;
  const ids = [
    await reserve(w, at(-2)),
    await reserve(w, at(-1), { condition }),
  ];
  for (const id of ids) await w.commit(derivedId(id + ":arrival"));
  const original = store.receiptIds.bind(store);
  vi.spyOn(store, "receiptIds").mockImplementationOnce(async (...args) => {
    const found = await original(...args);
    await sql("DELETE FROM bot_reservation");
    return found;
  });
  const report = await read(w, at(0));
  expect(report).toMatchObject({
    waiting: { count: 1 },
    applied: { waiting: { arrival: 0 }, notWaiting: { arrival: 0 } },
    unknown: 1,
  });
  expect(report.missing).toContainEqual({
    item: "applied",
    reason: "changing",
  });
});

test.each([199, 200])(
  "前に%i件ある一覧に載らない世界を、上限に届いたときだけ不明とする",
  async (count) => {
    const a = await world(),
      b = await world();
    await commissions(a, count, at(-30));
    await patrol(at(0));
    const report = await read(b, at(1.5));
    const full = count === 200;
    expect(report.lastPatrol).toMatchObject({
      list: "read",
      world: full ? "unknown" : "absent",
    });
    expect(report.period).toMatchObject({
      patrols: 0,
      uncertainPatrols: full ? 1 : 0,
      others: full ? "unknown" : "none",
    });
    // 他の世界の件数は返さない。
    expect(JSON.stringify(report)).not.toMatch(/\b(199|200)\b/);
    expect((await read(a, at(1.5))).period).toMatchObject({
      patrols: 1,
      cleared: count,
      uncertainPatrols: 0,
    });
  },
);

test("成立の印が上限に届いた巡回では、載らなかった世界を対象なしとしない", async () => {
  const w = await world(),
    play = new BotPlay(runtime, () => at(0));
  vi.spyOn(play.store, "readyReservations").mockResolvedValueOnce(
    Array.from({ length: 200 }, () => randomUUID()),
  );
  await play.deliverReservations();
  expect(await read(w, at(1.5))).toMatchObject({
    lastPatrol: { list: "read", world: "unknown" },
    period: { uncertainPatrols: 1, others: "unknown" },
  });
});

test("一覧の取得失敗と記録のない分を、0件や正常にせず返す", async () => {
  const w = await world();
  await reserve(w, at(-1));
  const play = new BotPlay(runtime, () => at(0));
  vi.spyOn(play.store, "readyReservations").mockRejectedValueOnce(
    Object.assign(new Error("秘密の接続先"), { code: "ServiceUnavailable" }),
  );
  await expect(play.deliverReservations()).rejects.toThrow("秘密の接続先");
  const failed = await read(w, at(3.5));
  expect(failed.lastPatrol).toMatchObject({ list: "failed", world: "unknown" });
  expect(failed.period).toMatchObject({
    patrols: 0,
    failures: 0,
    uncertainPatrols: 1,
    minutesWithoutRecord: 2,
    others: "unknown",
  });
  expect(failed.waiting.count).toBe(1);
  expect(failed.missing).toEqual(
    expect.arrayContaining([
      { item: "period", reason: "not-recorded" },
      { item: "lastPatrol", reason: "not-recorded" },
    ]),
  );
  expect(JSON.stringify(failed)).not.toContain("秘密");
  // 予約の一覧を読めない照会は、0件を返さず失敗する。
  await sql("ALTER TABLE bot_reservation RENAME COLUMN due TO due_x");
  await expect(read(w, at(3.5))).rejects.toThrow();
  await sql("ALTER TABLE bot_reservation RENAME COLUMN due_x TO due");
});

test("同じ分の成功・失敗・上限と、開始が古い巡回の後着や同時刻の巡回を取り違えない", async () => {
  const w = await world(),
    pool = isolated.databases.postgres;
  const row = () => ({ id: randomUUID(), world_id: w.id });
  const record = (
    seconds: number,
    patch: Partial<Parameters<typeof recordReservationPatrol>[1]>,
  ) => {
    const startedAt = new Date(base + seconds * 1000);
    return recordReservationPatrol(
      pool,
      {
        startedAt,
        complete: true,
        reached: 0,
        held: [],
        refused: [],
        ...patch,
      },
      startedAt,
    );
  };
  const error = Object.assign(new Error("x"), { code: "OLD" });
  await record(1, { due: [row()], reached: 1 });
  await record(30, { due: [row(), row()], reached: 0, error });
  await record(40, { complete: false, error });
  await record(41, { due: [row()], reached: 1, complete: false });
  await record(42, { due: [], complete: false });
  // 開始が古い巡回が、後から書かれる。
  await record(20, { due: [row(), row(), row()], reached: 3 });
  const report = await read(w, at(1.5));
  expect(report.period).toEqual({
    patrols: 4,
    cleared: 5,
    failures: 1,
    failedCleared: 0,
    failedRemaining: 0,
    interrupted: 1,
    lastFailure: { at: new Date(base + 30000).toISOString(), code: "OLD" },
    // 届かない予約があった後、最後に載った一覧は上限に届いていて、なくなったと確かめられない。
    others: "unknown",
    uncertainPatrols: 2,
    minutesWithoutRecord: 0,
  });
  expect(report.lastPatrol).toMatchObject({
    startedAt: new Date(base + 42000).toISOString(),
    world: "unknown",
  });
  expect(report.lastListed).toMatchObject({
    startedAt: new Date(base + 41000).toISOString(),
    complete: false,
    unreached: 0,
  });
  // 同時刻の巡回は、全体と世界の行のどちらも同じ巡回を最後とする。
  for (let i = 0; i < 6; i++)
    await record(50, i % 2 ? { due: [row()], reached: 1 } : { due: [] });
  const last = (
    await sql(
      "SELECT (SELECT last_id FROM reservation_patrol WHERE world_id IS NULL) AS overall,(SELECT last_id FROM reservation_patrol WHERE world_id=$1) AS listed",
      [w.id],
    )
  ).rows[0];
  expect(last.overall >= last.listed).toBe(true);
  expect((await read(w, at(1.5))).lastPatrol!.world).toBe(
    last.overall === last.listed ? "listed" : "absent",
  );
});

test("長い巡回の途中と分かる分だけを、記録のない分から除く", async () => {
  const w = await world();
  await recordReservationPatrol(
    isolated.databases.postgres,
    {
      startedAt: at(2),
      complete: true,
      reached: 0,
      held: [],
      refused: [],
      due: [],
    },
    at(5.5),
  );
  expect((await read(w, at(8.5))).period.minutesWithoutRecord).toBe(4);
  expect(
    (await read(w, at(8.5), at(3), at(5))).period.minutesWithoutRecord,
  ).toBe(0);
  expect((await read(w, at(0.5))).period.minutesWithoutRecord).toBe(0);
});

test("空き待ちとロック中の予約を、処理済みにも失敗にも数えない", async () => {
  const w = await world(),
    pool = isolated.databases.postgres;
  // 手が満杯で、保管先も居場所もない人物には届けられない。
  const full = randomUUID();
  await w.commit(
    randomUUID(),
    [{ id: full, kind: "existence", text: "道具", count: 880 }],
    [
      {
        id: randomUUID(),
        kind: "has",
        source: w.actor,
        target: full,
        period: { from: 0 },
      },
    ],
  );
  await sql(
    "INSERT INTO world_controlled_actor(world_id,actor_id) VALUES($1,$2)",
    [w.graph, w.actor],
  );
  await runtime.agent.store.configureInventory(w.graph, true);
  const locked = await reserve(w, at(-2)),
    held = await reserve(w, at(-1));
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT 1 FROM bot_reservation WHERE id=$1 FOR UPDATE", [
      locked,
    ]);
    await patrol(at(0));
  } finally {
    await db.query("ROLLBACK");
    db.release();
  }
  const report = await read(w, at(1.5));
  expect(report.lastListed).toMatchObject({
    failed: false,
    unreached: 0,
    remaining: 2,
    held: 1,
  });
  expect(report.period).toMatchObject({
    cleared: 0,
    failures: 0,
    others: "none",
  });
  expect(report.waiting).toMatchObject({ count: 2, heldAtLastListing: 1 });
  expect(JSON.stringify(report)).not.toContain(held);
});

test("運用停止中と停止に切り替わった巡回は記録せず、現在の停止と過去の記録なしを分ける", async () => {
  const w = await world();
  for (const minutes of [-3, -2]) await reserve(w, at(minutes));
  await patrol(at(-5));
  const pause = async (paused: boolean) => {
    const old = await RuntimeControl.read(isolated.databases.postgres);
    await sql("UPDATE runtime_control SET configuration=$1 WHERE singleton", [
      RuntimeSettings.parse({ ...old.configuration, paused }),
    ]);
  };
  const run = RuntimeControl.runWhenActive.bind(RuntimeControl);
  let calls = 0;
  const spy = vi
    .spyOn(RuntimeControl, "runWhenActive")
    .mockImplementation(async (...args) => {
      if (++calls === 2) await pause(true);
      return run(...args);
    });
  const log = vi.spyOn(console, "error");
  await patrol(at(0));
  spy.mockRestore();
  await patrol(at(1));
  expect(log).not.toHaveBeenCalled();
  const stopped = await read(w, at(2.5));
  expect(stopped).toMatchObject({
    paused: true,
    waiting: { count: 1 },
    lastPatrol: { startedAt: at(-5).toISOString(), ageSeconds: 450 },
    period: { minutesWithoutRecord: 2, others: "unknown" },
  });
  await pause(false);
  expect(await read(w, at(2.5))).toMatchObject({
    paused: false,
    period: { minutesWithoutRecord: 2, others: "unknown" },
  });
});

test("記録がロックや接続を待っても、巡回の結果と例外を変えず、待ちと接続を残さない", async () => {
  const w = await world(),
    pool = isolated.databases.postgres;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await reserve(w, at(-3));
  const lock = await pool.connect();
  await lock.query("BEGIN");
  await lock.query("LOCK TABLE reservation_patrol IN ACCESS EXCLUSIVE MODE");
  const started = Date.now();
  await patrol(at(0));
  expect(Date.now() - started).toBeLessThan(4000);
  expect(await rows()).toEqual([]);
  const failing = await reserve(w, at(-2)),
    after = await reserve(w, at(-1));
  await breakNotice(failing);
  await expect(patrol(at(0))).rejects.toThrow("秘密の失敗");
  expect(await rows()).toEqual([failing, after].sort());
  await lock.query("ROLLBACK");
  lock.release();
  expect(log).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(log.mock.calls)).not.toContain("秘密");
  // 打ち切った記録は、後からも書かれない。
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect((await sql("SELECT 1 FROM reservation_patrol")).rowCount).toBe(0);
  expect(pool.idleCount).toBe(pool.totalCount);

  // 接続がすべて使われていても、待つ記録は1つだけにする。
  const small = new (pool.constructor as typeof pg.Pool)({
      ...pool.options,
      max: 1,
    }),
    taken = await small.connect();
  const record = () =>
    recordReservationPatrol(
      small,
      {
        startedAt: at(1),
        complete: true,
        reached: 0,
        held: [],
        refused: [],
        due: [],
      },
      at(1),
    );
  try {
    const waited = Date.now();
    for (let i = 0; i < 6; i++) await record();
    expect(Date.now() - waited).toBeLessThan(2000);
    expect(small.waitingCount).toBe(1);
    taken.release();
    await vi.waitFor(() => expect(small.idleCount).toBe(1));
    expect(small.waitingCount).toBe(0);
    expect((await sql("SELECT 1 FROM reservation_patrol")).rowCount).toBe(0);
    await record();
    expect((await sql("SELECT 1 FROM reservation_patrol")).rowCount).toBe(1);
  } finally {
    await small.end();
  }
});

test("処理待ちが1,000件を超えたら打ち切りを示し、保持期間を過ぎた記録を消す", async () => {
  const w = await world(),
    now = at(0);
  await commissions(w, 1001, at(-30));
  const report = await read(w, now, new Date(+now - 31 * day), now);
  expect(report).toMatchObject({
    completeness: "partial",
    waiting: { count: 1000 },
  });
  expect(report.missing).toEqual(
    expect.arrayContaining([
      { item: "reservations", reason: "truncated" },
      { item: "period", reason: "removed" },
    ]),
  );
  const pool = isolated.databases.postgres;
  for (const time of [new Date(Date.now() - 40 * day), new Date()])
    await recordReservationPatrol(
      pool,
      {
        startedAt: time,
        complete: true,
        reached: 0,
        held: [],
        refused: [],
        due: [],
      },
      time,
    );
  await new RuntimeMonitor(
    pool,
    isolated.databases.graph,
    "a".repeat(43),
  ).sample(true);
  expect((await sql("SELECT 1 FROM reservation_patrol")).rowCount).toBe(1);
});

test("管理者と許可された世界のMCPだけが読め、読んでも予約と記録を変えない", async () => {
  const a = await world(),
    b = await world();
  // aの1件が消え、次で失敗し、aとbの1件ずつに届かない。
  const before = (minutes: number) => new Date(Date.now() - minutes * minute);
  await reserve(a, before(9));
  await breakNotice(await reserve(a, before(8)));
  for (const w of [a, b]) await reserve(w, before(7));
  await expect(patrol(before(2))).rejects.toThrow("秘密の失敗");
  const command = (worldId: string) => ({
    operation: "reservationPatrol.read" as const,
    query: {
      worldId,
      from: at(-60).toISOString(),
      to: at(60).toISOString(),
    },
  });
  const state = async () => [
    (await sql("SELECT * FROM bot_reservation ORDER BY id")).rows,
    (await sql("SELECT * FROM reservation_patrol ORDER BY minute,world_id"))
      .rows,
    (await sql("SELECT id FROM player_notice")).rows,
  ];
  const unchanged = await state();
  const execute = (user: string, worldId: string, mcp?: McpPrincipal) =>
    auth.operations.execute(user, randomUUID(), command(worldId), {
      players: access.players,
      access,
      ...(mcp && { mcp }),
    } as never);
  const expected = {
    worldId: a.id,
    waiting: { count: 2 },
    lastListed: { failed: true, cleared: 1, unreached: 1 },
    period: {
      cleared: 1,
      failures: 1,
      failedCleared: 1,
      interrupted: 1,
      others: "stopped",
    },
  };
  expect(await execute(admin, a.id)).toMatchObject(expected);
  await expect(
    execute((await auth.person("user")).id, a.id),
  ).rejects.toMatchObject({ code: "ADMIN_REQUIRED" });
  await expect(execute(admin, randomUUID())).rejects.toMatchObject({
    status: 404,
    code: "WORLD_NOT_FOUND",
  });
  const clientId = randomUUID(),
    grantId = randomUUID(),
    scopes = ["mcp.connect", "reservationPatrol.read"];
  await auth.operations.execute(admin, randomUUID(), {
    operation: "mcp.clients.put",
    clientId,
    configuration: {
      name: "巡回の確認",
      enabled: true,
      redirectUris: ["http://127.0.0.1:18981/callback"],
      scopes: ["reservationPatrol.read"],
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
  const allowed = await execute(admin, a.id, mcp);
  expect(allowed).toMatchObject(expected);
  expect(JSON.stringify(allowed)).not.toContain(b.id);
  // 権限外の世界は、あってもなくても同じ答えになる。
  for (const id of [b.id, randomUUID()])
    await expect(execute(admin, id, mcp)).rejects.toMatchObject({
      code: "MCP_TARGET_DENIED",
    });
  expect(await state()).toEqual(unchanged);
});
