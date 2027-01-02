import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { AppointmentCommand, PlayCommand } from "@gestaloka/contracts";
import type { McpPrincipal } from "@gestaloka/server/mcp";
import { createApp } from "../../apps/api/src/app.js";
import { answer, setupBotPlayFixture } from "../support/bot-play-fixture.js";
import { playerCli } from "../support/player-cli.js";
import { withdrawals } from "../support/withdrawals.js";

const botPlay = setupBotPlayFixture();
const { isolated, fixture, giveTurn } = botPlay;
type Fixture = Awaited<ReturnType<typeof fixture>>;

const withWithdrawals = withdrawals(isolated);

test("退会で消すのは本人が参加した人物だけで、担当しただけの人物と後任の担当は変わらない", async () => {
  const f = await fixture(4);
  // 前の担当者、今の担当者、担当NPCになった人物の本人。0番は、担当がすべて終わった後まで残る無関係の人。
  const former = 1,
    current = 2,
    self = 3;
  const npc = f.actors[self]!,
    db = isolated.databases.postgres;
  const run = (input: Record<string, unknown>) =>
    botPlay.auth.operations.execute(
      f.admin.id,
      randomUUID(),
      { worldId: f.world, reason: "担当の試験", ...input } as Parameters<
        typeof botPlay.auth.operations.execute
      >[2],
      { players: botPlay.access.players },
    );
  for (const [i, person] of f.people.entries())
    await botPlay.access.appointment(
      person.id,
      f.world,
      AppointmentCommand.parse({
        action: "add",
        requestId: randomUUID(),
        at: new Date(Date.now() + 86400000).toISOString(),
        text: "先の予定",
      }),
      f.actors[i],
    );
  await run({ operation: "notices.send", text: "運営からのお知らせ" });
  for (const i of [former, current, self])
    await db.query(
      "INSERT INTO player_friend(id,world_id,proposer,recipient,accepted) VALUES($1,$2,$3,$4,true)",
      [randomUUID(), f.world, f.actors[0], f.actors[i]],
    );
  for (const i of [self, former, current])
    await run({
      operation: "npcs.put",
      actorId: npc,
      controller: "bot",
      userId: f.people[i]!.id,
    });

  const state = async (i: number) => ({
    name: (await f.store.context(f.graph).node(f.actors[i]!))?.text,
    ...(
      await db.query(
        `SELECT (SELECT count(*)::int FROM player_appointment WHERE actor_id=$1) AS appointments,
          (SELECT count(*)::int FROM player_notice WHERE actor_id=$1) AS notices,
          (SELECT count(*)::int FROM player_friend WHERE recipient=$1) AS friends`,
        [f.actors[i]],
      )
    ).rows[0],
  });
  const kept = (i: number) => ({
    name: `人物${i}`,
    appointments: 1,
    notices: 1,
    friends: i ? 1 : 0,
  });
  const erased = {
    name: "退会済み",
    appointments: 0,
    notices: 0,
    friends: 0,
  };
  // 使える参加と担当の数。退会した人のものだけがなくなる。
  const seats = async (i: number) =>
    (
      await db.query(
        `SELECT count(*)::int AS n FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         WHERE s.user_id=$1 AND s.active`,
        [f.people[i]!.id],
      )
    ).rows[0].n as number;
  const controller = async () =>
    (
      await db.query(
        "SELECT controller,user_id FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
        [f.world, npc],
      )
    ).rows[0];

  // 退会の確認画面も、消去する人物だけを挙げる。
  const app = await createApp(
    botPlay.access,
    botPlay.auth.identity,
    undefined,
    botPlay.auth.operations,
  );
  const listed = async (i: number) =>
    (
      await app.inject({
        url: "/auth/withdraw",
        headers: { cookie: f.people[i]!.cookie },
      })
    ).body.match(/人物\d(?=（)/g);
  try {
    for (const i of [former, current, self])
      expect(await listed(i)).toEqual([`人物${i}`]);
  } finally {
    await app.close();
  }

  await withWithdrawals(f, async (hide, erase) => {
    const running = { controller: "bot", user_id: f.people[current]!.id };

    // 担当を外れた人の退会。受付、削除、再実行のどれでも、後任の担当と元の人物は変わらない。
    for (const step of [hide, erase, erase]) {
      await step(former);
      expect(await state(self)).toEqual(kept(self));
      expect(await controller()).toEqual(running);
      expect(await seats(former)).toBe(0);
      // 今の担当者と元のプレイヤーは、自分の人物への参加と担当の登録を1つずつ持つ。
      expect(await seats(current)).toBe(2);
    }
    expect(await state(former)).toEqual(erased);

    // 担当中の人の退会。担当だけが外れる。
    await hide(current);
    await erase(current);
    expect(await state(self)).toEqual(kept(self));
    expect(await state(current)).toEqual(erased);
    expect(await controller()).toEqual({ controller: null, user_id: null });

    // 自分の人物の担当を兼ねたことがある本人の退会では、その人物を消す。
    await hide(self);
    await erase(self);
    expect(await state(self)).toEqual(erased);
    expect(await state(0)).toEqual(kept(0));

    // 退会した人物は、後のお知らせの宛先に入らない。
    expect(
      await run({ operation: "notices.send", text: "次のお知らせ" }),
    ).toEqual({ actorIds: [f.actors[0]] });
  });
}, 60000);

test("退会した人の申請は、相手が読む売買の品・代価・日時だけを残し、書いた文と利用者の記録を消す", async () => {
  const f = await fixture(5);
  const db = isolated.databases.postgres;
  // 0番が退会する。1番は同席の相手、2番は離れた相手、3番は0番が担当もする店主、4番は同席の第三者。
  const [leaver, near, away, keeper] = f.actors as [
    string,
    string,
    string,
    string,
  ];
  const secret = "ないしょの書き置き";
  const seriesId = randomUUID(),
    setup = randomUUID();
  const goods = [leaver, near, away].map(() => randomUUID());
  const coins = [near, away].map(() => randomUUID());
  // 0番は布と木の実、相手は銅貨の系列と青石を持つ。店は0番と3番にある。
  await f.store.commit(
    await f.store.claim(f.graph, setup),
    f.store.context(f.graph),
    {
      commitId: setup,
      at: 0,
      changes: {
        nodes: [
          ...goods.map((id, i) => ({
            id,
            kind: "existence" as const,
            text: `籠${i}`,
          })),
          ...coins.map((id) => ({
            id,
            kind: "existence" as const,
            text: "銅貨",
            count: 20,
            seriesId,
          })),
        ],
        edges: [
          ...goods.map((target) => [leaver, target]),
          [near, coins[0]!],
          [away, coins[1]!],
        ].map(([source, target]) => ({
          id: randomUUID(),
          kind: "has" as const,
          source: source!,
          target: target!,
          period: { from: 0 },
        })),
        revisions: [],
        endEdges: [],
      },
      management: {
        editorId: f.admin.id,
        reason: "交換用の所持品を用意",
        requestHash: "c".repeat(64),
      },
    },
  );
  const seed = await f.apply(
    (
      [
        [leaver, "布", 30],
        [leaver, "木の実", 9],
        [near, "青石", 40],
        [near, "木の実", 9],
        [away, "青石", 40],
        [leaver, "棚0", undefined],
        [keeper, "棚3", undefined],
      ] as const
    ).map(([holder, label, count]) => ({
      type: "create",
      holder,
      label,
      ...(count && { count }),
      basis: "初期設定",
    })),
  );
  const made = (label: string, nodes = seed.changes.nodes) =>
    nodes.filter((n) => n.text === label).map((n) => n.id);
  const nuts = made("木の実");
  const stock = await f.apply(
    [0, 3].flatMap((i) => {
      const [shelf] = made(`棚${i}`);
      return [
        {
          type: "locate",
          subjectId: shelf,
          text: "広場",
          aboutIds: [f.place],
        },
        {
          type: "create",
          label: `菓子${i}`,
          count: 20,
          holder: shelf,
          basis: "在庫",
        },
        { type: "grant", person: f.actors[i], storage: shelf, basis: "店" },
      ];
    }),
  );
  const as = (by: number, i: number, input: Record<string, unknown>) =>
    botPlay.access.botCommand(
      f.people[by]!.id,
      f.world,
      PlayCommand.parse({ requestId: randomUUID(), ...input }),
      f.actors[i],
    );
  const post = async (by: number, i: number) => {
    const requestId = randomUUID();
    await as(by, i, { command: "start" });
    await as(by, i, {
      command: "offer",
      requestId,
      storageId: made(`棚${i}`)[0],
      itemId: made(`菓子${i}`, stock.changes.nodes)[0],
      count: 1,
      paymentLabel: "木の実",
      paymentCount: 2,
      text: secret,
    });
    await as(by, i, { command: "finish" });
    return requestId;
  };
  const buy = async (i: number, offerId: string) => {
    const requestId = randomUUID();
    expect(
      await f.send(i, {
        command: "exchange",
        requestId,
        offerId,
        paymentItemId: nuts[i],
      }),
    ).toMatchObject({ state: "accepted" });
    return requestId;
  };

  // 公開の出品：売れたもの、売れていないもの、相手の店から買ったもの、担当として出したもの。
  const sold = await post(0, 0);
  const bought = await buy(1, sold);
  const unsold = await post(0, 0);
  const stall = await post(3, 3);
  await f.send(0, { command: "start" });
  const purchase = await buy(0, stall);
  for (const actorId of [leaver, keeper])
    await botPlay.auth.operations.execute(
      f.admin.id,
      randomUUID(),
      {
        operation: "npcs.put",
        worldId: f.world,
        actorId,
        controller: "bot",
        userId: f.people[0]!.id,
        reason: "試験用の担当",
      },
      { players: botPlay.access.players },
    );
  const operated = await post(0, 3);

  // 会話の売買と系列品の交換を、同席と時間差の両方で成立させる。
  const propose = async (input: Record<string, unknown>) =>
    (await f.send(0, input)).applicationId as string;
  const sell = (buyerId: string, count = 2) => ({
    command: "offer-exchange",
    buyerId,
    itemLabel: "布",
    count,
    paymentLabel: "青石",
    paymentCount: count * 3,
  });
  const swap = (i: number) => ({
    command: "apply",
    requestId: randomUUID(),
    expectedSp: 0,
    dependencies: [],
    action: {
      type: "direct",
      text: secret,
      operations: [
        {
          type: "move",
          item: goods[i],
          from: leaver,
          to: f.actors[i],
          basis: secret,
        },
      ],
      payment: {
        seriesId,
        label: "銅貨",
        from: f.actors[i],
        to: leaver,
        count: 5,
        basis: secret,
      },
    },
  });
  const accept = (i: number, applicationId: string) =>
    f.send(i, { command: "receive", applicationId, accept: true });
  await f.send(0, { command: "contact", targetId: near });
  await f.send(4, { command: "contact", targetId: near });
  const trades: [number, string][] = [
    [1, bought],
    [3, purchase],
  ];
  for (const i of [1, 2])
    for (const input of [sell(f.actors[i]!), swap(i)]) {
      await giveTurn(f, 0);
      const id = await propose(input);
      await accept(i, id);
      trades.push([i, id]);
    }
  // 相手の返事を待つ申請と、届いたメモは残さない。
  await giveTurn(f, 0);
  const pending = await propose(sell(away, 1));
  const memo = await propose({
    command: "memo",
    text: secret,
    participants: [away],
    dependencies: [],
  });
  // 出現個体を売り手とした購入など、要求の行だけに残る売買。
  const demand = randomUUID();
  await db.query(
    `INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command,result)
     VALUES($1,$2,$3,'架空',$4,'demand',$5)`,
    [
      demand,
      leaver,
      f.world,
      f.people[0]!.id,
      {
        state: "accepted",
        commitId: demand,
        message: secret,
        items: [
          {
            itemId: randomUUID(),
            label: "青石",
            holding: { fromId: leaver, toId: near },
          },
        ],
      },
    ],
  );

  const read = (i: number, id: string) =>
    botPlay.access.tradeReceipt(f.people[i]!.id, f.world, id, f.actors[i]);
  const views = () =>
    Promise.all(
      trades.map(async ([i, id]) => ({
        trade: (await read(i, id))?.trade,
        notice: (
          await botPlay.access.notices(f.people[i]!.id, f.world, f.actors[i])
        ).notices.find(({ text }) => text.includes(id))?.text,
      })),
    );
  const before = await views();
  for (const { trade, notice } of before) {
    expect(trade).toMatchObject({ counterpart: "人物0" });
    expect(notice).toContain("売買が成立しました");
  }
  const rows = async () =>
    (
      await db.query<{ id: string; request: object; application: object }>(
        `SELECT r.id,to_jsonb(r) AS request,to_jsonb(a) AS application FROM bot_request r
         LEFT JOIN play_application a ON a.id=r.id WHERE r.world_id=$1 AND (r.actor_id=$2 OR r.id=$3) ORDER BY r.id`,
        [f.world, leaver, operated],
      )
    ).rows;
  const written = (await rows()).length;

  await withWithdrawals(f, async (hide, erase) => {
    await hide(0);
    await erase(0);
    const kept = await rows();
    expect(written).toBeGreaterThan(kept.length);
    expect(kept.map(({ id }) => id)).toEqual(
      [
        sold,
        purchase,
        operated,
        demand,
        ...trades.slice(2).map(([, id]) => id),
      ].sort(),
    );
    for (const id of [unsold, pending, memo])
      expect(kept.map((row) => row.id)).not.toContain(id);
    const saved = JSON.stringify(kept.filter(({ id }) => id !== operated));
    for (const text of [secret, "人物0", f.people[0]!.id])
      expect(saved).not.toContain(text);
    expect(
      JSON.stringify(kept.find(({ id }) => id === operated)!.request),
    ).not.toContain(f.people[0]!.id);
    expect(
      (
        await db.query("SELECT 1 FROM exchange_notice WHERE actor_id=$1", [
          leaver,
        ])
      ).rowCount,
    ).toBe(0);

    // 復元後の再適用と同じく、もう一度流しても変わらない。
    await erase(0);
    expect(await rows()).toEqual(kept);
  });

  // 相手は、名前のほかは同じ明細と通知を読める。
  expect(await views()).toEqual(
    before.map(({ trade, notice }) => ({
      trade: { ...trade, counterpart: "記録なし" },
      notice,
    })),
  );
  // 第三者の履歴には、残した記録からも明細が出ない。
  const history = JSON.stringify(await f.status(4));
  for (const [i, id] of trades.slice(2))
    if (i === 1) expect(history).toContain(id);
  for (const label of ["青石", "銅貨"]) expect(history).not.toContain(label);
  // 退会した人の出品は並ばず、担当として出した店の出品は続く。
  const { exchangeOffers } = await botPlay.access.botPlay.screen(
    f.world,
    near,
    [],
  );
  expect(exchangeOffers.map(({ id }) => id).sort()).toEqual(
    [stall, operated].sort(),
  );
}, 120000);

test("退会した人の人物設定と失敗した申請の文を消し、相手の履歴の写しでも名前を退会済みにする", async () => {
  const f = await fixture(2);
  const db = isolated.databases.postgres;
  const [leaver, near] = f.actors as [string, string];
  const [profile, other, injury] = [randomUUID(), randomUUID(), randomUUID()];
  const commitId = randomUUID();
  const described = [
    { source: leaver, target: profile, text: "海辺で育った人" },
    { source: near, target: other, text: "山で育った人" },
    // 呼び名のある状態は人物設定ではなく、世界で起きたことの記録なので残す。
    { source: leaver, target: injury, text: "足を痛めている", label: "けが" },
  ];
  await f.store.commit(
    await f.store.claim(f.graph, commitId),
    f.store.context(f.graph),
    {
      commitId,
      at: 0,
      changes: {
        nodes: described.map(({ target, text }) => ({
          id: target,
          kind: "script" as const,
          text,
        })),
        edges: described.map(({ source, target, label }) => ({
          id: randomUUID(),
          kind: "status" as const,
          role: "content" as const,
          source,
          target,
          ...(label && { text: label }),
          period: { from: 0 },
        })),
        revisions: [],
        endEdges: [],
      },
      management: {
        editorId: f.admin.id,
        reason: "人物設定を用意",
        requestHash: "d".repeat(64),
      },
    },
  );
  for (const actor of [leaver, near])
    await db.query(
      `INSERT INTO bot_creation_failure(world_id,actor_id,scope,text_key,text,facts,setting,roll)
       VALUES($1,$2,'架空','架空','流木で笛を作る','[]','{}',1)`,
      [f.world, actor],
    );
  await f.send(0, { command: "contact", targetId: near });
  await giveTurn(f, 1);
  await f.send(1, { command: "end-turn", to: leaver });
  await f.send(0, { command: "say", text: "また明日" });
  await giveTurn(f, 1);
  const requestId = randomUUID();
  const finish = { command: "finish", requestId };
  const sceneId = (await f.send(1, finish)).sceneId as string;
  const copies = async () => [
    (await botPlay.access.botPlay.history(f.world, near, sceneId)).result,
    (await f.send(1, finish)).result,
  ];
  const before = await copies();
  for (const copy of before)
    for (const text of ['"label":"人物0"', '"name":"人物0"', "人物0に手番を"])
      expect(JSON.stringify(copy)).toContain(text);

  await withWithdrawals(f, async (hide, erase) => {
    await hide(0);
    // 復元後の再適用と同じく、もう一度流しても変わらない。
    for (const step of [erase, erase]) await step(0);
  });

  // 発言者の表示も入退場と手番の知らせも名前だけが変わり、発言と相手の名前は残る。
  expect(await copies()).toEqual(
    JSON.parse(JSON.stringify(before).replaceAll("人物0", "退会済み")),
  );
  const context = f.store.context(f.graph);
  expect(
    await Promise.all(
      [profile, other, injury].map(
        async (id) => (await context.node(id))?.text,
      ),
    ),
  ).toEqual(["退会済み", "山で育った人", "足を痛めている"]);
  expect(
    (
      await db.query(
        "SELECT actor_id FROM bot_creation_failure WHERE world_id=$1",
        [f.world],
      )
    ).rows,
  ).toEqual([{ actor_id: near }]);
}, 60000);

const rename = async (f: Fixture, id: string, text: string) =>
  f.store.commit(
    await f.store.claim(f.graph, randomUUID()),
    f.store.context(f.graph),
    {
      commitId: randomUUID(),
      at: 0,
      changes: {
        nodes: [],
        edges: [],
        endEdges: [],
        revisions: [{ id, kind: "existence", text }],
      },
    },
  );

// 担当NPC（1番）が、退会する人（0番）と、同じ名前の別人（2番）の用件を持つ場面。
async function npcTasks(f: Fixture) {
  const db = isolated.databases.postgres;
  const [leaver, npc] = f.actors as [string, string];
  const run = (input: Record<string, unknown>) =>
    botPlay.auth.operations.execute(
      f.admin.id,
      randomUUID(),
      {
        worldId: f.world,
        actorId: npc,
        reason: "用件の試験",
        ...input,
      } as Parameters<typeof botPlay.auth.operations.execute>[2],
      { players: botPlay.access.players },
    );
  const tick = async () => {
    for (let i = 0; i < 4; i++) await botPlay.access.botPlay.tickNpcs(f.world);
  };
  for (const i of [0, 1, 2]) await f.send(i, { command: "finish" });
  await run({ operation: "npcs.put", controller: "server" });
  return {
    tick,
    instruct: async (counterpartId: string, more: object = {}) =>
      (
        (await run({
          operation: "npcs.tasks.put",
          command: {
            action: "instruct",
            purpose: "人物0との約束を果たす",
            completion: "約束が済む",
            counterpartId,
            ...more,
          },
        })) as { taskId: string }
      ).taskId,
    finishTask: (taskId: string, expectedVersion: number) =>
      run({
        operation: "npcs.tasks.put",
        command: {
          action: "progress",
          taskId,
          expectedVersion,
          note: "人物0に渡した",
          state: "completed",
        },
      }),
    tasks: async () =>
      (
        await db.query(
          "SELECT * FROM npc_task WHERE world_id=$1 AND NOT recovery ORDER BY id",
          [f.world],
        )
      ).rows,
    // 退会する人に届いたものと、NPCの操作・記憶帳。
    records: async () =>
      (
        await db.query(
          `SELECT (SELECT json_agg(n ORDER BY id) FROM player_notice n WHERE actor_id=$2) AS notices,
             (SELECT count(*)::int FROM play_application WHERE world_id=$1) AS applications,
             (SELECT count(*)::int FROM npc_task_step WHERE world_id=$1) AS steps,
             (SELECT json_agg(m ORDER BY id,version) FROM npc_memory m WHERE world_id=$1) AS memories`,
          [f.world, leaver],
        )
      ).rows[0],
    // 用件の時刻と申請の期限を過ぎさせ、NPCと期限の巡回を動かす。
    pass: async () => {
      await db.query(
        "UPDATE npc_task SET next_at=now()-interval '1 minute' WHERE counterpart_id=$1 AND next_at IS NOT NULL",
        [leaver],
      );
      await db.query(
        "UPDATE play_application SET deadline=now()-interval '1 minute' WHERE world_id=$1 AND result IS NULL",
        [f.world],
      );
      await db.query(
        "UPDATE bot_npc SET work_due=now()-interval '1 minute' WHERE world_id=$1 AND actor_id=$2",
        [f.world, npc],
      );
      await tick();
      await botPlay.access.botPlay.expire(f.world);
    },
  };
}

test("退会した人物を相手とするNPCの用件だけを、写しも通知も作らずに終え、時刻や期限が来ても再開しない（#1843）", async () => {
  const f = await fixture(3);
  const [leaver, npc, namesake] = f.actors as [string, string, string];
  const s = await npcTasks(f);
  await f.apply([
    { type: "create", holder: npc, label: "菓子", count: 3, basis: "手持ち" },
  ]);
  const wait = {
    kind: "time",
    at: new Date(Date.now() + 86400000).toISOString(),
  };
  const plan = [{ do: "tell", to: "人物0", text: "人物0さん、約束の件です。" }];
  const done = await s.instruct(leaver);
  await s.finishTask(done, 1);
  const given = await s.instruct(leaver, {
    plan: [
      {
        do: "give",
        to: "人物0",
        label: "菓子",
        count: 1,
        text: "約束の品です",
      },
    ],
  });
  await s.tick();
  const open = [
    given,
    await s.instruct(leaver),
    await s.instruct(leaver, { wait, plan }),
  ];
  await rename(f, namesake, "人物0");
  const other = await s.instruct(namesake, { wait });
  const before = await s.tasks();
  const row = (id: string, rows = before) => rows.find((t) => t.id === id)!;
  expect(row(given)).toMatchObject({
    state: "waiting",
    wait: { kind: "receipt" },
  });
  const written = await s.records();
  expect(written.applications).toBe(1);
  expect(written.memories).toEqual([
    expect.objectContaining({
      text: expect.stringContaining("人物0"),
      refs: expect.arrayContaining([leaver]),
    }),
  ]);
  const closed = (ids: string[], rows: typeof before) => {
    for (const id of ids)
      expect(row(id, rows)).toMatchObject({
        state: "cancelled",
        wait: null,
        next_at: null,
      });
    // 済んだ用件と、同じ名前の別人の用件は変わらない。
    for (const id of [done, other]) expect(row(id, rows)).toEqual(row(id));
  };

  await withWithdrawals(f, async (hide, erase) => {
    await hide(0);
    closed(open, await s.tasks());
    await s.pass();
    closed(open, await s.tasks());
    expect(await s.records()).toEqual(written);

    // 受付の後にできた用件も、消去の時に終える。
    open.push(await s.instruct(leaver, { wait }));
    const steps = (await s.records()).steps;
    await erase(0);
    const after = await s.tasks();
    closed(open, after);
    // もう一度流しても、時刻や期限が来ても変わらず、記憶帳の文と参照は残る。
    await erase(0);
    await s.pass();
    expect(await s.tasks()).toEqual(after);
    expect(await s.records()).toEqual({ ...written, notices: null, steps });
  });
}, 90000);

test("退会で終えた用件を待つ用件は、段取りを外して再開し、判断なしでは進まない（#1843）", async () => {
  const f = await fixture(3);
  const [leaver, npc, other] = f.actors as [string, string, string];
  const s = await npcTasks(f);
  const first = await s.instruct(leaver);
  // 退会する人の用件も同じ用件を待つ。こちらは起こさずに終える。
  const [waiting, also] = [
    await s.instruct(other, {
      plan: [{ do: "tell", to: "人物2", text: "約束が済みました。" }],
      wait: {
        kind: "time",
        at: new Date(Date.now() + 86400000).toISOString(),
      },
    }),
    await s.instruct(leaver),
  ];
  const db = isolated.databases.postgres;
  await db.query(
    `UPDATE npc_task SET state='waiting',next_at=NULL,wait=jsonb_build_object('kind','task','id',$1::text)
     WHERE id=ANY($2::uuid[])`,
    [first, [waiting, also]],
  );
  const written = await s.records();
  const told = async () =>
    (await db.query("SELECT id FROM player_notice WHERE actor_id=$1", [other]))
      .rows;
  const notices = await told();
  await db.query("UPDATE bot_npc SET work_due=NULL WHERE actor_id=$1", [npc]);

  await withWithdrawals(f, async (hide, erase) => {
    await hide(0);
    const state = async () =>
      new Map((await s.tasks()).map((t) => [t.id as string, t]));
    const after = await state();
    for (const id of [first, also])
      expect(after.get(id)).toMatchObject({ state: "cancelled", wait: null });
    expect(after.get(waiting)).toMatchObject({
      state: "ready",
      wait: null,
      plan: null,
      evidence: { kind: "task", id: first, taskState: "cancelled" },
    });
    expect(
      (await db.query("SELECT work_due FROM bot_npc WHERE actor_id=$1", [npc]))
        .rows[0].work_due,
    ).not.toBeNull();
    await s.pass();
    await erase(0);
    await s.pass();
    expect(await state()).toEqual(after);
    expect(f.calls).not.toHaveBeenCalled();
    expect(await s.records()).toEqual(written);
    expect(await told()).toEqual(notices);
  });
}, 90000);

test.each([
  ["前", "用件を進める"],
  ["後", "用件を進める"],
  ["後", "別の用件を作る"],
])(
  "世界の確定の%sで止まった、%s操作は、退会の後に再試行しても用件を再開しない（#1843）",
  async (when, kind) => {
    const f = await fixture(3);
    const npc = f.actors[1]!;
    const s = await npcTasks(f);
    const made = await f.apply([
      { type: "create", holder: npc, label: "菓子", basis: "手持ち" },
    ]);
    const item = made.changes.nodes.find((n) => n.text === "菓子")!.id;
    await f.send(0, { command: "start" });
    await f.send(0, {
      command: "memo",
      text: "菓子を広場に置いてください",
      participants: [npc],
      dependencies: [],
    });
    await f.send(0, { command: "finish" });
    const [{ id: taskId, version: expectedVersion }] = await s.tasks();
    const pass = { operation: "pass_turn", args: {} };
    f.calls
      .mockImplementation(async (id) => answer(id, pass))
      .mockImplementationOnce(async (id) =>
        answer(id, {
          operation: "world_command",
          args: {
            action: {
              command: "apply",
              action: {
                type: "direct",
                text: "菓子を広場に置く",
                operations: [
                  {
                    type: "locate",
                    subjectId: item,
                    text: "広場",
                    aboutIds: [f.place],
                  },
                ],
              },
              dependencies: [],
              expectedSp: 0,
            },
            endOnSuccess: false,
          },
          work: {
            task:
              kind === "用件を進める"
                ? {
                    action: "progress",
                    taskId,
                    expectedVersion,
                    note: "菓子を置いた",
                    state: "ready",
                  }
                : {
                    action: "create",
                    kind: "work",
                    purpose: "広場を見回る",
                    completion: "広場を見た",
                    parentId: taskId,
                  },
          },
        }),
      );
    const { store } = botPlay.access.botPlay;
    const commit = store.commit.bind(store);
    const cut = vi
      .spyOn(store, "commit")
      .mockImplementationOnce(async (...args) => {
        if (when === "後") await commit(...args);
        throw new Error("ここで切断");
      });
    // 一人の場を開いてから、届いたメモへの対応を決める。
    await botPlay.access.botPlay.tickNpcs(f.world);
    await botPlay.access.botPlay.tickNpcs(f.world);
    expect(cut).toHaveBeenCalledTimes(1);
    await withWithdrawals(f, async (hide) => {
      await hide(0);
      const closed = (await s.tasks()).find((t) => t.id === taskId)!;
      expect(closed.state).toBe("cancelled");
      const written = await s.records();
      await s.pass();
      expect((await s.tasks()).find((t) => t.id === taskId)).toEqual(closed);
      const { notices, applications, memories } = await s.records();
      expect({ notices, applications, memories }).toEqual({
        notices: written.notices,
        applications: written.applications,
        memories: written.memories,
      });
      // 止まっていた操作は決着している。
      expect(
        (
          await isolated.databases.postgres.query(
            "SELECT 1 FROM npc_task_step WHERE world_id=$1 AND outcome IS NULL",
            [f.world],
          )
        ).rowCount,
      ).toBe(0);
    });
  },
  90000,
);

test.each([
  ["前", "withdrawn"],
  ["後", "accepted"],
])(
  "世界の確定の%sで承認が止まった担当NPCからの売買は、退会の後に%sになり、新しい通知を作らない（#1843）",
  async (when, state) => {
    const f = await fixture(3);
    const db = isolated.databases.postgres;
    const [leaver, npc] = f.actors as [string, string, string];
    const s = await npcTasks(f);
    await f.apply([
      { type: "create", holder: npc, label: "菓子", basis: "手持ち" },
      { type: "create", holder: leaver, label: "木の実", basis: "手持ち" },
    ]);
    await f.send(0, { command: "start" });
    await f.send(0, {
      command: "memo",
      text: "菓子を木の実と交換してください",
      participants: [npc],
      dependencies: [],
    });
    await f.send(0, { command: "finish" });
    const [{ id: taskId, version: expectedVersion }] = await s.tasks();
    f.calls.mockImplementationOnce(async (id) =>
      answer(id, {
        operation: "offer_exchange",
        args: {
          buyerId: leaver,
          itemLabel: "菓子",
          count: 1,
          paymentLabel: "木の実",
          paymentCount: 1,
        },
        work: {
          task: {
            action: "progress",
            taskId,
            expectedVersion,
            note: "交換を申し出た",
            state: "ready",
          },
        },
      }),
    );
    // 一人の場を開いてから、届いたメモへの対応を決める。
    await botPlay.access.botPlay.tickNpcs(f.world);
    await botPlay.access.botPlay.tickNpcs(f.world);
    const sent = async () =>
      (
        await db.query(
          "SELECT id,result FROM play_application WHERE world_id=$1 AND sender=$2",
          [f.world, npc],
        )
      ).rows;
    const [{ id: applicationId }] = await sent();
    const { store } = botPlay.access.botPlay;
    const commit = store.commit.bind(store);
    vi.spyOn(store, "commit").mockImplementationOnce(async (...args) => {
      if (when === "後") await commit(...args);
      throw new Error("ここで切断");
    });
    await expect(
      f.send(0, { command: "receive", applicationId, accept: true }),
    ).rejects.toThrow("ここで切断");
    expect(await sent()).toEqual([{ id: applicationId, result: null }]);
    await withWithdrawals(f, async (hide, erase) => {
      for (const step of [hide, erase, erase]) await step(0);
      // 期限の時刻は動かさない。
      await botPlay.access.botPlay.expire(f.world);
      const ended = await sent();
      expect(ended).toMatchObject([{ id: applicationId, result: { state } }]);
      expect((await s.records()).notices).toBeNull();
      await erase(0);
      await s.pass();
      expect(await sent()).toEqual(ended);
      expect((await s.records()).notices).toBeNull();
    });
  },
  90000,
);

test("世界で成立した直後に止まった購入は、退会の消去の後も再送で成立し、ほかの出品は残らない（#1843）", async () => {
  const f = await fixture(3);
  const db = isolated.databases.postgres;
  const [leaver, , buyer] = f.actors as [string, string, string];
  const seed = await f.apply([
    { type: "create", holder: leaver, label: "水辺の棚", basis: "店" },
    { type: "create", holder: buyer, label: "木の実", count: 9, basis: "代価" },
  ]);
  const made = (label: string, commit = seed) =>
    commit.changes.nodes.find(({ text }) => text === label)!.id;
  const storageId = made("水辺の棚");
  const stock = await f.apply([
    {
      type: "locate",
      subjectId: storageId,
      text: "広場",
      aboutIds: [f.place],
    },
    {
      type: "create",
      holder: storageId,
      label: "菓子",
      count: 9,
      basis: "在庫",
    },
    { type: "grant", person: leaver, storage: storageId, basis: "店" },
  ]);
  // 条件がまったく同じ3つの出品。1つ目は成立の後、2つ目は成立の前に止まり、3つ目は買われない。
  const offers = [randomUUID(), randomUUID(), randomUUID()].sort();
  for (const requestId of offers)
    await f.send(0, {
      command: "offer",
      requestId,
      storageId,
      itemId: made("菓子", stock),
      count: 1,
      paymentLabel: "木の実",
      paymentCount: 2,
      text: "木の実二つで",
    });
  await f.move(2, f.place);
  const exchange = (offerId: string | undefined) => ({
    command: "exchange",
    requestId: randomUUID(),
    offerId,
    paymentItemId: made("木の実"),
  });
  const bought = exchange(offers[0]);
  const failed = exchange(offers[1]);
  const commit = f.store.commit.bind(f.store);
  for (const input of [failed, bought]) {
    vi.spyOn(f.store, "commit").mockImplementationOnce(async (...args) => {
      if (input === bought) await commit(...args);
      throw new Error("ここで切断");
    });
    await expect(f.send(2, input)).rejects.toThrow("ここで切断");
  }
  await withWithdrawals(f, async (hide, erase) => {
    for (const step of [hide, erase, erase]) await step(0);
    for (let i = 0; i < 2; i++) {
      const { rows } = await db.query(
        "SELECT id,offer ? 'text' AS text FROM play_application WHERE world_id=$1",
        [f.world],
      );
      expect(rows).toEqual([{ id: bought.offerId, text: false }]);
      expect(await f.send(2, bought)).toMatchObject({
        state: "accepted",
        offerId: bought.offerId,
      });
      expect(
        await botPlay.access.tradeReceipt(
          f.people[2]!.id,
          f.world,
          bought.requestId,
          buyer,
        ),
      ).toMatchObject({ trade: { items: expect.any(Array) } });
      await erase(0);
    }
    await expect(f.send(2, failed)).rejects.toMatchObject({
      code: "EXCHANGE_NOT_AVAILABLE",
    });
    expect(
      (
        await db.query(
          "SELECT 1 FROM player_notice WHERE actor_id=$1 UNION ALL SELECT 1 FROM exchange_notice WHERE actor_id=$1",
          [leaver],
        )
      ).rows,
    ).toEqual([]);
  });
}, 90000);

test.each(["相手の再送", "期限の巡回"])(
  "世界で成立した直後に止まった、退会した人からの交換だけを文を消して残し、%sで成立にする（#1843）",
  async (by) => {
    const f = await fixture(3);
    const db = isolated.databases.postgres;
    const [leaver, buyer] = f.actors as [string, string, string];
    const [proof, coins, seriesId] = [randomUUID(), randomUUID(), randomUUID()];
    await f.store.configureInventory(f.graph, true);
    await f.store.commit(
      await f.store.claim(f.graph, seriesId),
      f.store.context(f.graph),
      {
        commitId: seriesId,
        at: 0,
        changes: {
          nodes: [
            { id: proof, kind: "existence", text: "討伐の証", count: 3 },
            {
              id: coins,
              kind: "existence",
              text: "銅貨",
              count: 500,
              seriesId,
              unitsPerSlot: "unlimited",
            },
          ],
          edges: [
            [leaver, proof],
            [buyer, coins],
          ].map(([source, target]) => ({
            id: randomUUID(),
            kind: "has" as const,
            source: source!,
            target: target!,
            period: { from: 0 },
          })),
          revisions: [],
          endEdges: [],
        },
        management: {
          editorId: f.admin.id,
          reason: "交換用の所持品を用意",
          requestHash: "c".repeat(64),
        },
      },
    );
    const apply = async (paid: boolean) =>
      (
        await f.send(0, {
          command: "apply",
          requestId: randomUUID(),
          expectedSp: 0,
          dependencies: [],
          action: {
            type: "direct",
            text: "申し出の文",
            operations: [
              {
                type: "move",
                item: proof,
                from: leaver,
                to: buyer,
                count: 1,
                basis: "申し出の文",
              },
            ],
            ...(paid && {
              payment: {
                seriesId,
                label: "銅貨",
                from: buyer,
                to: leaver,
                count: 100,
                basis: "申し出の文",
              },
            }),
          },
        })
      ).applicationId as string;
    // 成立した交換、成立した贈り物、まだ受領されていない交換。
    const [sold, gift] = [await apply(true), await apply(false)];
    await apply(true);
    const receive = (applicationId: string) => ({
      command: "receive",
      requestId: randomUUID(),
      applicationId,
      accept: true,
    });
    const input = receive(sold);
    const commit = f.store.commit.bind(f.store);
    // 品の控えは、確定の後に同じ品が動くと復元できないので、交換を後にする。
    for (const approval of [receive(gift), input]) {
      vi.spyOn(f.store, "commit").mockImplementationOnce(async (...args) => {
        await commit(...args);
        throw new Error("ここで切断");
      });
      await expect(f.send(1, approval)).rejects.toThrow("ここで切断");
    }
    const rows = async () =>
      (
        await db.query(
          `SELECT a.id,a.result->>'state' AS state,a.result->'items' AS items,a::text||r::text AS stored
           FROM play_application a JOIN bot_request r ON r.id=a.id WHERE a.world_id=$1`,
          [f.world],
        )
      ).rows;
    expect(await rows()).toHaveLength(3);
    await withWithdrawals(f, async (hide, erase) => {
      for (const step of [hide, erase, erase]) await step(0);
      expect(await rows()).toEqual([
        {
          id: sold,
          state: null,
          items: null,
          stored: expect.not.stringContaining("申し出の文"),
        },
      ]);
      if (by === "期限の巡回") await botPlay.access.botPlay.expire(f.world);
      for (let i = 0; i < 2; i++) {
        if (by === "相手の再送")
          expect(await f.send(1, input)).toMatchObject({ state: "accepted" });
        // 承認が途中で止まった相手の単件照会は、退会がなくても読めない。控えの品と代価を見る。
        expect(await rows()).toMatchObject([
          {
            id: sold,
            state: "accepted",
            items: expect.arrayContaining([
              expect.objectContaining({ label: "討伐の証", count: 1 }),
              expect.objectContaining({ label: "銅貨", count: 100 }),
            ]),
          },
        ]);
        await erase(0);
      }
      expect(
        (
          await db.query(
            "SELECT 1 FROM player_notice WHERE actor_id=$1 UNION ALL SELECT 1 FROM exchange_notice WHERE actor_id=$1",
            [leaver],
          )
        ).rows,
      ).toEqual([]);
    });
  },
  90000,
);

// 退会の処理より後に残った出品を、運営の操作で閉じる試験（#1852）。0番が退会する人、1番が別の売り手、2番が買い手、3番が退会後も担当NPCとして続く人物。
async function leftovers() {
  const f = await fixture(4);
  const db = isolated.databases.postgres;
  const [leaver, keeper, buyer, npc] = f.actors as [
    string,
    string,
    string,
    string,
  ];
  const shelves = [leaver, keeper].map((holder, i) => ({
    holder,
    label: `棚${i}`,
  }));
  const seed = await f.apply([
    ...shelves.map((shelf) => ({ type: "create", ...shelf, basis: "店" })),
    {
      type: "create",
      holder: buyer,
      label: "木の実",
      count: 40,
      basis: "代価",
    },
  ]);
  const made = (label: string, commit = seed) =>
    commit.changes.nodes.find(({ text }) => text === label)!.id;
  const nuts = made("木の実");
  const offers: string[] = [];
  for (const [i, { holder, label }] of shelves.entries()) {
    const storageId = made(label);
    const stock = await f.apply([
      {
        type: "locate",
        subjectId: storageId,
        text: "広場",
        aboutIds: [f.place],
      },
      {
        type: "create",
        holder: storageId,
        label: "菓子",
        count: 20,
        basis: "在庫",
      },
      { type: "grant", person: holder, storage: storageId, basis: "店" },
    ]);
    // 退会する人は、条件がまったく同じ2件を出す。
    for (let n = i; n < 2; n++) {
      const requestId = randomUUID();
      await f.send(i, {
        command: "offer",
        requestId,
        storageId,
        itemId: made("菓子", stock),
        count: 1,
        paymentLabel: "木の実",
        paymentCount: 2,
        text: "木の実二つで",
      });
      offers.push(requestId);
    }
  }
  await f.move(2, f.place);
  const execute = (
    user: string,
    command: object,
    id: string = randomUUID(),
    mcp?: McpPrincipal,
  ) =>
    botPlay.auth.operations.execute(
      user,
      id,
      command as Parameters<typeof botPlay.auth.operations.execute>[2],
      { players: botPlay.access.players, ...(mcp && { mcp }) },
    );
  const assign = (on: boolean) =>
    execute(f.admin.id, {
      operation: "npcs.put",
      worldId: f.world,
      actorId: npc,
      controller: on ? "bot" : null,
      ...(on && { userId: f.people[1]!.id }),
      reason: "試験用の担当",
    });
  await assign(true);
  await db.query(
    `UPDATE bot_npc SET memory='{"note":"人物0の店で菓子を見た"}' WHERE actor_id=$1`,
    [npc],
  );
  const rows = (
    await db.query(
      "SELECT to_jsonb(a) AS row FROM play_application a WHERE id=ANY($1::uuid[])",
      [offers],
    )
  ).rows.map(({ row }) => row);
  // 開店時の出品と同じく利用者の記録がない出品を、受付中で置く。
  const open = async (id: string, sender?: string, terms: object = {}) => {
    const row = rows.find((r) => r.id === id) ?? { ...rows[0], id, sender };
    await db.query(
      "INSERT INTO bot_request(id,actor_id,world_id,hash) VALUES($1,$2,$3,'') ON CONFLICT DO NOTHING",
      [id, row.sender, f.world],
    );
    await db.query(
      `INSERT INTO play_application SELECT (jsonb_populate_record(NULL::play_application,$1)).*
       ON CONFLICT(id) DO UPDATE SET result=NULL`,
      [{ ...row, offer: { ...row.offer, id, sellerId: row.sender, ...terms } }],
    );
    return id;
  };
  const leave = (i: number, erased: boolean) =>
    withWithdrawals(f, async (hide, erase) => {
      await hide(i);
      if (erased) await erase(i);
    });
  const close = (input: object = {}, id?: string) =>
    execute(
      f.admin.id,
      {
        operation: "offers.close",
        worldId: f.world,
        offerId: offers[0],
        sellerId: leaver,
        reason: "inspection",
        ...input,
      },
      id,
    );
  const reopen = (closeRequestId: string, id?: string) =>
    execute(
      f.admin.id,
      {
        operation: "offers.reopen",
        worldId: f.world,
        closeRequestId,
        reason: "mistake",
      },
      id,
    );
  // 管理操作の記録を除く全部の表と、世界の記録。
  const state = async () => {
    const { rows: tables } = await db.query<{ name: string }>(
      `SELECT quote_ident(table_name) AS name FROM information_schema.tables
       WHERE table_schema=current_schema() AND table_type='BASE TABLE' AND table_name NOT LIKE 'operation\\_%' ORDER BY 1`,
    );
    const seen: Record<string, string> = {};
    for (const { name } of tables)
      seen[name] = (
        await db.query(
          `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]')::text AS rows FROM ${name} t`,
        )
      ).rows[0].rows;
    const { records } = await f.store.driver.executeQuery(
      `MATCH (n {worldId:$graph}) RETURN elementId(n) AS id,properties(n) AS data ORDER BY id
       UNION ALL MATCH ({worldId:$graph})-[r]->() RETURN elementId(r) AS id,properties(r) AS data ORDER BY id`,
      { graph: f.graph },
    );
    return { ...seen, 世界: JSON.stringify(records.map((r) => r.toObject())) };
  };
  const listed = async () =>
    (
      await botPlay.access.botPlay.screen(f.world, buyer, [])
    ).exchangeOffers.map(({ id }) => id);
  const exchange = (offerId = offers[0]) => ({
    command: "exchange",
    requestId: randomUUID(),
    offerId,
    paymentItemId: nuts,
  });
  // 世界で成立した直後に止まり、結果が保存されない購入。
  const cut = async () => {
    const commit = f.store.commit.bind(f.store);
    vi.spyOn(f.store, "commit").mockImplementationOnce(async (...args) => {
      await commit(...args);
      throw new Error("ここで切断");
    });
    const input = exchange();
    await expect(f.send(2, input)).rejects.toThrow("ここで切断");
    return input;
  };
  // 経験を残す前の版の確定記録にする。戻り値で元に戻す。
  const forget = async (id: string) => {
    const [receipt] = await f.store.receipts(f.graph, [id]);
    const { changes } = receipt!;
    const nodes = changes.nodes.filter(({ kind }) => kind !== "event");
    expect(nodes.length).toBeLessThan(changes.nodes.length);
    const write = (data: object) =>
      f.store.driver.executeQuery(
        "MATCH (r:WorldReceipt {worldId:$graph,commitId:$id}) SET r.data=$data",
        { graph: f.graph, id, data: JSON.stringify(data) },
      );
    await write({ ...receipt, changes: { ...changes, nodes } });
    return () => write(receipt!);
  };
  // 買い手が読む明細と、運営の照会。
  const details = async (id: string) => {
    const { observedAt, ...looked } = (await execute(f.admin.id, {
      operation: "playRequests.read",
      worldId: f.world,
      id,
      consumption: true,
      trade: true,
    })) as Record<string, unknown>;
    expect(observedAt).toBeTruthy();
    const bought = await settledAs(
      botPlay.access.tradeReceipt(f.people[2]!.id, f.world, id, buyer),
    );
    return { looked, bought };
  };
  return {
    ...f,
    db,
    cut,
    details,
    forget,
    leaver,
    keeper,
    buyer,
    npc,
    offers: offers as [string, string, string],
    execute,
    assign,
    open,
    leave,
    close,
    reopen,
    state,
    listed,
    exchange,
  };
}
const changedParts = (
  before: Record<string, string>,
  after: Record<string, string>,
) => Object.keys(after).filter((name) => before[name] !== after[name]);
const settledAs = (work: Promise<unknown>) =>
  work.then(
    (value) => value,
    ({ status, code, message }) => ({ status, code, message }),
  );
const noOffer = {
  status: 404,
  code: "OFFER_NOT_FOUND",
  message: "この世界の出品を確認できません",
};

test.each([
  ["受付だけの人", false],
  ["消去まで済んだ人", true],
])(
  "%sに残った出品を1件だけ閉じ、閉じた操作のIDで元に戻せる（#1852）",
  async (_, erased) => {
    const t = await leftovers();
    const [target, same, other] = t.offers;
    await t.leave(0, erased);
    await t.open(target);
    await t.open(same);
    expect(await t.listed()).toEqual([target, same, other].sort());
    const before = await t.state();

    const first = randomUUID();
    const closed = await t.close({}, first);
    expect(closed).toMatchObject({
      offerId: target,
      sellerId: t.leaver,
      before: "open",
      after: "closed",
    });
    const after = await t.state();
    expect(changedParts(before, after)).toEqual(["play_application"]);
    const rows = (s: Record<string, string>) =>
      (JSON.parse(s.play_application!) as { id: string; result: unknown }[])
        .map((row) => (row.id === target ? { ...row, result: null } : row))
        .sort((a, b) => a.id.localeCompare(b.id));
    expect(rows(after)).toEqual(rows(before));
    expect(await t.listed()).toEqual([same, other].sort());

    // 再送、同じ要求IDの別内容、別の要求ID。
    expect(await t.close({}, first)).toEqual(closed);
    expect(await settledAs(t.close({ offerId: same }, first))).toMatchObject({
      status: 409,
      code: "REQUEST_CONFLICT",
    });
    expect(await settledAs(t.close())).toMatchObject({
      status: 409,
      code: "OFFER_CLOSED",
    });
    expect(await t.state()).toEqual(after);

    // 戻すと、閉じる前と全部同じになる。
    const back = randomUUID();
    const reopened = await t.reopen(first, back);
    expect(reopened).toMatchObject({
      offerId: target,
      before: "closed",
      after: "open",
    });
    expect(await t.reopen(first, back)).toEqual(reopened);
    expect(await settledAs(t.reopen(first))).toMatchObject({
      status: 409,
      code: "OFFER_CHANGED",
    });
    expect(await t.close({}, first)).toEqual(closed);
    expect(await t.state()).toEqual(before);
    expect(await t.listed()).toEqual([target, same, other].sort());

    // 別の操作で閉じた出品と、閉じた後に状態が変わった出品は戻さない。
    const second = randomUUID();
    await t.close({ reason: "report" }, second);
    const refuseReopen = async (id: string) => {
      const now = await t.state();
      expect(await settledAs(t.reopen(id))).toMatchObject({
        status: 409,
        code: "OFFER_CHANGED",
      });
      expect(await t.state()).toEqual(now);
    };
    await refuseReopen(first);
    const edit = (sql: string, ...values: unknown[]) =>
      t.db.query(`UPDATE play_application SET ${sql} WHERE id=$1`, [
        target,
        ...values,
      ]);
    await edit("place=$2", t.far);
    await refuseReopen(second);
    await edit("place=$2,result=result-'closedBy'", t.place);
    await refuseReopen(second);
    await expect(t.send(2, t.exchange())).rejects.toMatchObject({
      code: "EXCHANGE_NOT_AVAILABLE",
    });
    await expect(t.send(2, t.exchange(same))).resolves.toMatchObject({
      state: "accepted",
    });

    // 監査には、成功と拒否の両方で、人・時刻・対象・理由・前後の状態が残る。
    const { items } = (await t.execute(t.admin.id, {
      operation: "audit.list",
    })) as { items: Record<string, unknown>[] };
    const audited = items
      .filter(
        ({ operation, details }) =>
          String(operation).startsWith("offers.") &&
          (details as { worldId: string }).worldId === t.world,
      )
      .reverse();
    const target1 = {
        worldId: t.world,
        offerId: target,
        sellerId: t.leaver,
        reason: "inspection",
      },
      target2 = { worldId: t.world, closeRequestId: first, reason: "mistake" };
    expect(audited.slice(0, 7)).toMatchObject([
      {
        outcome: "accepted",
        details: { ...target1, before: "open", after: "closed" },
      },
      { outcome: "replayed", details: target1 },
      { outcome: "conflict", details: { ...target1, offerId: same } },
      {
        outcome: "denied",
        details: {
          ...target1,
          code: "OFFER_CLOSED",
          before: "closed",
          after: "closed",
        },
      },
      {
        outcome: "accepted",
        details: {
          ...target2,
          offerId: target,
          before: "closed",
          after: "open",
        },
      },
      { outcome: "replayed", details: target2 },
      {
        outcome: "denied",
        details: {
          ...target2,
          code: "OFFER_CHANGED",
          before: "open",
          after: "open",
        },
      },
    ]);
    for (const row of audited)
      expect(row).toMatchObject({
        actor_id: t.admin.id,
        created_at: expect.any(Date),
      });
    expect(JSON.stringify(audited)).not.toMatch(/人物|菓子|木の実|棚|退会済み/);
  },
  120000,
);

test("対象が一致しない出品と、退会済みだと確かめられない売り手の出品は、変更なしで断る（#1852）", async () => {
  const t = await leftovers();
  const elsewhere = await fixture(1);
  // 3番は本人が退会しても1番が担当するNPC。
  await t.leave(3, false);
  const stranger = (
    await t.apply([
      { type: "create", holder: t.place, label: "旅人", basis: "登場" },
    ])
  ).changes.nodes[0]!.id;
  const byNpc = await t.open(randomUUID(), t.npc),
    byStranger = await t.open(randomUUID(), stranger);
  const refuse = async (input: object, code: string) => {
    const before = await t.state();
    expect(await settledAs(t.close(input)), code).toMatchObject({ code });
    expect(await t.state()).toEqual(before);
  };
  const unknown = "OFFER_SELLER_NOT_WITHDRAWN";
  await refuse({}, unknown);
  await refuse({ offerId: byNpc, sellerId: t.npc }, unknown);
  await refuse({ offerId: byStranger, sellerId: stranger }, unknown);
  // 担当を外すと有効な参加はなくなるが、NPCとしての登録は残る。
  await t.assign(false);
  await refuse({ offerId: byNpc, sellerId: t.npc }, unknown);
  await t.assign(true);
  await t.leave(3, true);
  await t.open(byNpc, t.npc);
  await refuse({ offerId: byNpc, sellerId: t.npc }, unknown);
  // 1番は利用停止だけ。
  await t.execute(t.admin.id, {
    operation: "users.ban",
    userId: t.people[1]!.id,
    banned: true,
    reason: "試験",
  });
  await refuse({ offerId: t.offers[2], sellerId: t.keeper }, unknown);
  await t.leave(0, false);
  await t.open(t.offers[0]);
  await refuse({ worldId: elsewhere.world }, "OFFER_NOT_FOUND");
  await refuse({ sellerId: t.keeper }, "OFFER_SELLER_MISMATCH");
  await refuse({ offerId: randomUUID() }, "OFFER_NOT_FOUND");
}, 120000);

test("閉じる操作と購入は一方だけが成り立ち、結果が未保存の購入のある出品は変えない（#1852）", async () => {
  const t = await leftovers();
  const [target, same] = t.offers;
  await t.leave(0, true);
  await t.open(target);
  await t.open(same);
  const refuse = async (code: string) => {
    const before = await t.state();
    expect(await settledAs(t.close())).toMatchObject({ status: 409, code });
    expect(await t.state()).toEqual(before);
  };
  const held = <K extends "commit" | "receipts">(method: K) => {
    const real = (
      t.store[method] as (...args: unknown[]) => Promise<unknown>
    ).bind(t.store);
    let reach = () => {},
      release = () => {};
    const reached = new Promise<void>((done) => (reach = done)),
      gate = new Promise<void>((done) => (release = done));
    vi.spyOn(t.store, method as "commit").mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      reach();
      await gate;
      return real(...args);
    }) as never);
    return { reached, release };
  };

  // 閉じる操作が先。購入は出品の行を待ち、閉じた後に断られる。
  const closing = held("receipts");
  const id = randomUUID();
  const closed = t.close({}, id);
  await closing.reached;
  const late = settledAs(t.send(2, t.exchange()));
  await vi.waitFor(
    async () =>
      expect(
        (
          await t.db.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%play_application%FOR UPDATE%'",
          )
        ).rowCount,
      ).toBe(1),
    { timeout: 20000, interval: 50 },
  );
  closing.release();
  expect(await closed).toMatchObject({ after: "closed" });
  expect(await late).toMatchObject({ code: "EXCHANGE_NOT_AVAILABLE" });
  await t.reopen(id);

  // 別の要求IDで同時に2回。閉じるのも戻すのも1回だけ。
  const ids = [randomUUID(), randomUUID()];
  const twice = await Promise.all(ids.map((n) => settledAs(t.close({}, n))));
  const won = twice.findIndex((r) => (r as { after?: string }).after);
  expect(twice[won]).toMatchObject({ after: "closed" });
  expect(twice[1 - won]).toMatchObject({ code: "OFFER_CLOSED" });
  const undone = await Promise.all(
    [0, 1].map(() => settledAs(t.reopen(ids[won]!))),
  );
  expect(undone).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ after: "open" }),
      expect.objectContaining({ code: "OFFER_CHANGED" }),
    ]),
  );

  // 復元情報を保存できなければ、出品も変えない。
  await t.db
    .query(`CREATE FUNCTION refuse_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '保存できない'; END $$;
    CREATE TRIGGER refuse_save BEFORE UPDATE ON operation_request FOR EACH ROW WHEN (NEW.result->>'after'='closed') EXECUTE FUNCTION refuse_save()`);
  const before = await t.state();
  await expect(t.close()).rejects.toThrow("保存できない");
  expect(await t.state()).toEqual(before);
  await t.db.query("DROP FUNCTION refuse_save CASCADE");

  // 世界の確定記録を読めなければ、購入の有無を確かめられないので断る。
  vi.spyOn(t.store, "receipts").mockRejectedValueOnce(new Error("切断"));
  expect(await settledAs(t.close())).toMatchObject({
    status: 503,
    code: "OFFER_TRADES_UNREADABLE",
  });
  expect(await t.state()).toEqual(before);

  // 世界で成立した直後に止まった購入。
  const cut = await t.cut();
  await refuse("OFFER_TRADE_UNSAVED");
  expect(await t.send(2, cut)).toMatchObject({
    state: "accepted",
    offerId: target,
  });

  // 購入が先。確定を待つ間は、待たずに処理中として断る。
  const buying = held("commit");
  const bought = t.send(2, t.exchange(same));
  await buying.reached;
  const during = await t.state();
  expect(await settledAs(t.close({ offerId: same }))).toMatchObject({
    status: 409,
    code: "OFFER_TRADING",
  });
  expect(await t.state()).toEqual(during);
  buying.release();
  expect(await bought).toMatchObject({ state: "accepted", offerId: same });
}, 120000);

// 公開の画面とCLIは、購入を選択の申請（choose）で送る。世界で成立した後に結果の保存だけが失敗する状態を、DBで作る。
test.each(["画面", "CLI"])(
  "%sからの購入の結果が未保存の出品は、閉じるのも戻すのも断り、同じ申請の再送で成立を残す（#1852）",
  async (client) => {
    const t = await leftovers();
    const { auth, access } = botPlay;
    await t.leave(0, true);
    const [stock, same] = t.offers;
    await t.open(stock);
    await t.open(same);
    const menu = await t.open(randomUUID(), t.leaver, {
      createsItem: true,
      itemId: undefined,
      itemLabel: "焼き菓子",
      storageId: t.leaver,
    });
    const dearer = await t.open(randomUUID(), t.leaver, { paymentCount: 3 });
    const app = await createApp(
      access,
      auth.identity,
      undefined,
      auth.operations,
    );
    const cli = await playerCli(app);
    const run = (...args: string[]) =>
      cli.run(join(cli.directory, "buyer.json"), ...args, "--full-ids");
    const { cookie } = t.people[2]!;
    const post = async (path: string, payload: object) =>
      (
        await app.inject({
          method: "POST",
          url: `/api/worlds/${t.world}/session${path}actorId=${t.buyer}`,
          headers: { cookie, "x-gestaloka-request": "1" },
          payload,
        })
      ).json();
    let sent: object;
    const buy = async (offerId: string) => {
      const direct = t.exchange(offerId);
      const { requestId, paymentItemId } = direct;
      if (client === "CLI")
        return (
          await run("exchange", "--offer", offerId, "--payment", paymentItemId)
        ).requestId as string;
      const selection = {
        template: "direct",
        requestId,
        evidence: [],
        picks: {},
        direct,
      };
      const { revision, expectedSp } = await post(
        "/choices?experiences=partial&",
        selection,
      );
      sent = { ...selection, command: "choose", revision };
      await post(`?expectedSp=${expectedSp}&`, sent);
      return requestId;
    };
    const resend = async () =>
      client === "CLI" ? (await run("recover")).result : post("?", sent);
    const refuse = async (work: () => Promise<unknown>, code: string) => {
      const before = await t.state();
      expect(await settledAs(work())).toMatchObject({ status: 409, code });
      expect(await t.state()).toEqual(before);
    };
    const settle = (offerId: string, result: object | null) =>
      t.db.query("UPDATE play_application SET result=$2 WHERE id=$1", [
        offerId,
        result,
      ]);
    try {
      if (client === "CLI") {
        const { userCode } = await run(
          "connect",
          "--server",
          cli.base,
          "--world",
          t.world,
        );
        await cli.approve(cookie, userCode, `actor:${t.buyer}`);
      }
      for (const offerId of [stock, menu]) {
        const closeId = randomUUID();
        await t.close({ offerId }, closeId);
        const closed = (
          await t.db.query("SELECT result FROM play_application WHERE id=$1", [
            offerId,
          ])
        ).rows[0].result;
        await t.reopen(closeId);

        await t.db
          .query(`CREATE FUNCTION lose_result() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '保存できない'; END $$;
          CREATE TRIGGER lose_result BEFORE UPDATE ON bot_request FOR EACH ROW WHEN (NEW.command='exchange' AND NEW.result IS NOT NULL) EXECUTE FUNCTION lose_result()`);
        const requestId = await buy(offerId);
        const saved = async () =>
          (
            await t.db.query("SELECT result FROM bot_request WHERE id=$1", [
              requestId,
            ])
          ).rows;
        expect(await saved()).toEqual([{ result: null }]);

        const unsaved = "OFFER_TRADE_UNSAVED";
        await refuse(() => t.close({ offerId }), unsaved);
        // 閉じた出品に残っていた場合。
        await settle(offerId, closed);
        await refuse(() => t.reopen(closeId), unsaved);
        await settle(offerId, null);
        // 条件が同じ出品はどちらが買われたか決めずに断る。代価か品が違う出品と、ほかの売り手の出品は巻き込まない。
        if (offerId === stock)
          await refuse(() => t.close({ offerId: same }), unsaved);
        for (const other of [dearer, offerId === stock ? menu : same]) {
          const id = randomUUID();
          await t.close({ offerId: other }, id);
          await t.reopen(id);
        }
        await refuse(
          () => t.close({ offerId: t.offers[2], sellerId: t.keeper }),
          "OFFER_SELLER_NOT_WITHDRAWN",
        );
        const restore = await t.forget(requestId);
        await refuse(() => t.close({ offerId }), unsaved);
        await restore();

        await t.db.query("DROP FUNCTION lose_result CASCADE");
        const before = await t.state();
        const accepted = { state: "accepted", offerId };
        expect(await resend()).toMatchObject(accepted);
        expect(await saved()).toMatchObject([{ result: accepted }]);
        expect((await t.state()).世界).toBe(before.世界);
        const id = randomUUID();
        expect(await t.close({ offerId }, id)).toMatchObject({
          after: "closed",
        });
        await t.reopen(id);
      }
    } finally {
      await t.db.query("DROP FUNCTION IF EXISTS lose_result CASCADE");
      await cli.close();
      await app.close();
    }
  },
  120000,
);

// 申請の種類（command）を記録する前の版の要求。種類も利用者も受付時刻もなく、確定記録には経験がない。
const outdate = async (
  t: Awaited<ReturnType<typeof leftovers>>,
  id: string,
) => {
  await t.forget(id);
  await t.db.query(
    "UPDATE bot_request SET command=NULL,user_id=NULL,received_at=NULL WHERE id=$1",
    [id],
  );
};
test.each([
  ["売れたことがある", false],
  ["申請の種類がない古い要求で売れたことがある", true],
])(
  "%s受付中の出品は閉じられ、戻せる。過去の取引・品・代価・明細は変わらない（#1852）",
  async (_, old) => {
    const t = await leftovers();
    const [target] = t.offers;
    const bought = t.exchange();
    const accepted = { state: "accepted", offerId: target };
    expect(await t.send(2, bought)).toMatchObject(accepted);
    if (old) await outdate(t, bought.requestId);
    await t.leave(0, true);
    await t.open(target);
    const before = await t.state();
    const details = await t.details(bought.requestId);
    if (!old)
      expect(details.bought).toMatchObject({
        trade: {
          items: [{ label: "菓子", count: 1 }],
          payment: [{ label: "「木の実」に合う品", count: 2 }],
        },
      });

    const closeId = randomUUID();
    expect(await t.close({}, closeId)).toMatchObject({ after: "closed" });
    expect(changedParts(before, await t.state())).toEqual(["play_application"]);
    expect(await t.details(bought.requestId)).toEqual(details);
    if (!old) expect(await t.send(2, bought)).toMatchObject(accepted);
    await t.reopen(closeId);
    expect(await t.state()).toEqual(before);
  },
  120000,
);

test("申請の種類がない古い要求で結果が未保存の購入のある出品は、閉じるのも戻すのも断る（#1852）", async () => {
  const t = await leftovers();
  const [target] = t.offers;
  await t.leave(0, true);
  await t.open(target);
  const closeId = randomUUID();
  await t.close({}, closeId);
  const closed = (
    await t.db.query("SELECT result FROM play_application WHERE id=$1", [
      target,
    ])
  ).rows[0].result;
  await t.reopen(closeId);

  await outdate(t, (await t.cut()).requestId);
  for (const [result, work] of [
    [null, () => t.close()],
    [closed, () => t.reopen(closeId)],
  ] as const) {
    await t.db.query("UPDATE play_application SET result=$2 WHERE id=$1", [
      target,
      result,
    ]);
    const before = await t.state();
    expect(await settledAs(work())).toMatchObject({
      status: 409,
      code: "OFFER_TRADE_UNSAVED",
    });
    expect(await t.state()).toEqual(before);
  }
}, 120000);

// 承認したホームの申請は、種類のない要求と同じIDで世界に確定し、店の場所を含むが、購入ではない。
test("NPCのホームの申請を承認した店の出品は、購入がなければ閉じられ、戻せる（#1852）", async () => {
  const t = await leftovers();
  const [target] = t.offers;
  const { storageId } = (
    await t.db.query("SELECT offer FROM play_application WHERE id=$1", [target])
  ).rows[0].offer;
  const source = randomUUID();
  botPlay.mockCraft();
  await t.send(2, {
    command: "say",
    requestId: source,
    text: "菓子を並べる人に声をかけた",
    instantNpcs: ["店番"],
  });
  const { promotionId } = await t.send(2, {
    command: "promote-npc",
    sourceRequestId: source,
    npcIndex: 0,
    description: "広場の店番",
  });
  await t.send(2, { command: "end-turn" });
  await t.execute(t.admin.id, {
    operation: "npcs.decidePromotion",
    worldId: t.world,
    promotionId: String(promotionId),
    approve: true,
    homeId: storageId,
    reason: "店で暮らす人物にする",
  });
  const { applications } = (await t.send(0, { command: "applications" })) as {
    applications: { id: string }[];
  };
  const [{ id }] = applications as [{ id: string }];
  expect(
    await t.send(0, { command: "receive", applicationId: id, accept: true }),
  ).toMatchObject({ state: "accepted" });
  const [receipt] = await t.store.receipts(t.graph, [id]);
  expect(JSON.stringify(receipt!.changes)).toContain(storageId);
  expect(
    (
      await t.db.query("SELECT command,result FROM bot_request WHERE id=$1", [
        id,
      ])
    ).rows,
  ).toEqual([{ command: null, result: null }]);

  await t.leave(0, true);
  await t.open(target);
  const closeId = randomUUID();
  expect(await t.close({}, closeId)).toMatchObject({ after: "closed" });
  expect(await t.reopen(closeId)).toMatchObject({ after: "open" });
}, 120000);

// 買った出品を示す申請が買い手の消去で残らないので、未保存の購入があったことは見分けられない。
test("結果が未保存の買い手も消去された出品は閉じられ、過去の取引・品・代価・明細は変わらない（#1852）", async () => {
  const t = await leftovers();
  const past = t.exchange();
  await t.send(2, past);
  await t.leave(0, true);
  await t.open(t.offers[0]);
  const cut = await t.cut();
  expect(await settledAs(t.close())).toMatchObject({
    code: "OFFER_TRADE_UNSAVED",
  });
  await t.leave(2, true);
  // 世界では成立したままで、未保存の申請だけがない。
  expect(await t.store.receipts(t.graph, [cut.requestId])).toHaveLength(1);
  expect(
    (
      await t.db.query("SELECT id FROM bot_request WHERE id=ANY($1::uuid[])", [
        [past.requestId, cut.requestId],
      ])
    ).rows,
  ).toEqual([{ id: past.requestId }]);
  const before = await t.state();
  const details = await t.details(past.requestId);
  expect(await t.close()).toMatchObject({ after: "closed" });
  expect(changedParts(before, await t.state())).toEqual(["play_application"]);
  expect(await t.details(past.requestId)).toEqual(details);
}, 120000);

test("出品を閉じる・戻す操作は、権限がない相手に出品の有無を示さず、ほかの接続に足されない（#1852）", async () => {
  const t = await leftovers();
  const { auth, access } = botPlay;
  await t.leave(0, false);
  await t.open(t.offers[0]);
  const closed = randomUUID();
  await t.close({}, closed);
  const commands = (offerId: string, closeRequestId: string) => [
    {
      operation: "offers.close",
      worldId: t.world,
      offerId,
      sellerId: t.leaver,
      reason: "inspection",
    },
    {
      operation: "offers.reopen",
      worldId: t.world,
      closeRequestId,
      reason: "mistake",
    },
  ];
  const asked = [
    ...commands(t.offers[0], closed),
    ...commands(randomUUID(), randomUUID()),
  ];
  const connect = async (scopes: string[], worldIds: string[]) => {
    const clientId = randomUUID(),
      grantId = randomUUID(),
      granted = ["mcp.connect", ...scopes];
    await t.execute(t.admin.id, {
      operation: "mcp.clients.put",
      clientId,
      configuration: {
        name: "試験の接続",
        enabled: true,
        redirectUris: ["http://127.0.0.1:18981/callback"],
        scopes,
        worldIds,
      },
      expectedVersion: 0,
      reason: "試験",
    });
    await t.db.query(
      "INSERT INTO mcp_grant(id,client_id,user_id,scopes,world_ids,consent_hash) VALUES($1,$2,$3,$4,$5,$6)",
      [grantId, clientId, t.admin.id, granted, worldIds, randomUUID()],
    );
    return {
      grantId,
      clientId,
      userId: t.admin.id,
      scopes: granted,
      worldIds,
      scope: "mcp.connect",
    } satisfies McpPrincipal;
  };
  vi.spyOn(auth.operations.mcp, "hydra").mockResolvedValue({});
  const narrow = await connect(
      ["offers.close", "offers.reopen"],
      [randomUUID()],
    ),
    usual = await connect(["boards.remove"], [t.world]);
  const before = await t.state();
  // 権限のある管理者が、存在しない出品を指定した時の返答。
  for (const command of asked.slice(2))
    expect(await settledAs(t.execute(t.admin.id, command))).toEqual(noOffer);
  for (const command of asked) {
    expect(await settledAs(t.execute(t.people[1]!.id, command))).toEqual(
      noOffer,
    );
    expect(
      await settledAs(t.execute(t.admin.id, command, undefined, narrow)),
    ).toEqual(noOffer);
  }
  const codes = (
    await t.db.query(
      "SELECT DISTINCT details->>'code' AS code FROM operation_audit WHERE operation LIKE 'offers.%' AND outcome='denied' AND details->>'worldId'=$1 ORDER BY 1",
      [t.world],
    )
  ).rows.map(({ code }) => code);
  expect(codes).toEqual([
    "ADMIN_REQUIRED",
    "MCP_TARGET_DENIED",
    "OFFER_NOT_FOUND",
  ]);

  // この操作の許可がない接続は、出品の有無によらず同じ認可の返答になる。
  const { resource } = auth.operations.mcp;
  vi.spyOn(auth.operations.mcp, "hydra").mockResolvedValue({
    active: true,
    client_id: usual.clientId,
    sub: usual.userId,
    aud: [resource],
    scope: usual.scopes.join(" "),
    exp: Math.ceil(Date.now() / 1000) + 3600,
    ext: { gestaloka_grant: usual.grantId },
  });
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const replies = [];
  for (const { operation, ...args } of asked) {
    const { statusCode, body, headers } = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        host: new URL(resource).host,
        authorization: "Bearer test",
        accept: "application/json, text/event-stream",
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: operation.replace(".", "_"),
          arguments: { ...args, requestId: randomUUID() },
        },
      },
    });
    replies.push([statusCode, body, headers["www-authenticate"]]);
  }
  await app.close();
  expect(replies[0]).toMatchObject([
    403,
    expect.stringContaining("MCP_SCOPE_DENIED"),
    expect.any(String),
  ]);
  expect(replies.slice(2)).toEqual(replies.slice(0, 2));
  // 接続と許可の記録は、試験で足したもの以外変わらない。運営AIの接続の一覧にも足さない。
  expect(await t.state()).toEqual(before);
  expect(
    (
      await t.db.query("SELECT scopes FROM mcp_grant WHERE id=$1", [
        usual.grantId,
      ])
    ).rows,
  ).toEqual([{ scopes: ["mcp.connect", "boards.remove"] }]);
  expect(
    await readFile("infra/production/openclaw/operations.mjs", "utf8"),
  ).not.toContain("offers.");
}, 120000);

test("世界で確定した直後に止まった伝言は、退会の消去の後に再試行しても、退会した人にだけ通知を作らない（#1843）", async () => {
  const f = await fixture(3);
  const db = isolated.databases.postgres;
  const [leaver, npc] = f.actors as [string, string];
  const s = await npcTasks(f);
  const text = "約束の件を確かめたいです。";
  await s.instruct(leaver, { plan: [{ do: "tell", to: "人物0", text }] });
  const memo = {
    command: "memo",
    requestId: randomUUID(),
    text: "二人に伝えます",
    participants: [leaver, npc],
    dependencies: [],
  };
  const commit = f.store.commit.bind(f.store);
  const cut = new Set<string>();
  const held = vi
    .spyOn(f.store, "commit")
    .mockImplementation(async (...args) => {
      const done = await commit(...args);
      const sent = [text, memo.text].find(
        (words) => !cut.has(words) && JSON.stringify(args[2]).includes(words),
      );
      if (!sent) return done;
      cut.add(sent);
      throw new Error("ここで切断");
    });
  // 切断した手番で止め、再試行は退会の後まで待たせる。
  for (let i = 0; i < 4 && !cut.size; i++)
    await botPlay.access.botPlay.tickNpcs(f.world);
  await f.send(2, { command: "start" });
  await expect(f.send(2, memo)).rejects.toThrow("ここで切断");
  held.mockRestore();
  expect(cut.size).toBe(2);
  const notices = async () =>
    (
      await db.query(
        "SELECT actor_id,text FROM player_notice WHERE world_id=$1 AND text LIKE '%メモが届きました%'",
        [f.world],
      )
    ).rows;
  expect(await notices()).toEqual([]);
  await withWithdrawals(f, async (hide, erase) => {
    for (const step of [hide, erase]) await step(0);
    await s.pass();
    expect(
      (
        await db.query(
          "SELECT result->>'state' AS state FROM play_application WHERE world_id=$1 AND sender=$2",
          [f.world, npc],
        )
      ).rows,
    ).toEqual([{ state: "accepted" }]);
    await f.send(2, memo);
    expect(await notices()).toEqual([
      { actor_id: npc, text: expect.stringContaining(memo.text) },
    ]);
    expect((await s.records()).notices).toBeNull();
  });
}, 90000);

test("退会した人物の未成立の出品は、利用者の記録がない開店時のものも閉じ、成立済みの売買と同じ名前の別人の出品は残す（#1843）", async () => {
  const f = await fixture(3);
  const db = isolated.databases.postgres;
  const [leaver, namesake, buyer] = f.actors as [string, string, string];
  const shelf = "水辺の棚";
  const seed = await f.apply([
    { type: "create", holder: leaver, label: "板", basis: "手持ち" },
    ...[leaver, namesake].map((holder) => ({
      type: "create",
      holder,
      label: "菓子",
      count: 9,
      basis: "手持ち",
    })),
    { type: "create", holder: buyer, label: "木の実", count: 9, basis: "代価" },
    { type: "create", holder: namesake, label: shelf, basis: "店" },
  ]);
  const made = (label: string, nodes = seed.changes.nodes) =>
    nodes.filter((n) => n.text === label).map((n) => n.id);
  const [board] = made("板"),
    [goods] = made("菓子"),
    [nuts] = made("木の実"),
    [stall] = made(shelf);
  const sale = { count: 1, paymentLabel: "木の実", paymentCount: 2 };

  // 退会する人の店を、設計図の着工から開店まで実際の申請で進める。
  botPlay.mockCraft({ valid: 0.8 });
  const template = (await botPlay.auth.operations.execute(
    f.admin.id,
    randomUUID(),
    {
      operation: "blueprints.create",
      worldId: f.world,
      reason: "出品の試験",
      template: {
        mode: "build-and-open",
        name: "水辺の店",
        version: 1,
        authorId: leaver,
        instructions: "板で売店を建てる。",
        materials: [{ label: "板", count: 1, usage: "consume" }],
        testerIds: [leaver],
      },
    },
    { players: botPlay.access.players },
  )) as { id: string };
  const questId = randomUUID();
  await f.send(0, {
    command: "blueprint-propose",
    requestId: questId,
    plan: {
      templateId: template.id,
      placeId: f.place,
      keeperId: leaver,
      description: "小さな店を組み、菓子を売る",
      storageLimitSlots: 90,
      building: { label: shelf },
      shop: {
        stock: [
          { itemId: goods, stockCount: 9, ...sale, text: "木の実二つで" },
        ],
      },
    },
  });
  await f.send(0, { command: "blueprint-start", questId });
  const provide = (itemId: string, count: number) =>
    f.send(0, {
      command: "provide",
      reservationId: questId,
      requirement: 0,
      itemId,
      count,
    });
  await provide(board!, 1);
  expect(await provide(goods!, 9)).toMatchObject({ quest: { phase: "done" } });
  const opened = (
    await db.query(
      `SELECT a.id,a.place,r.user_id FROM play_application a JOIN bot_request r ON r.id=a.id
       WHERE a.sender=$1 AND a.offer IS NOT NULL`,
      [leaver],
    )
  ).rows;
  expect(opened).toMatchObject([{ user_id: null }]);
  const [{ id: offerId, place: shop }] = opened;

  // 同じ名前の別人は、同じ呼び名の棚と品を広場に出す。
  const stock = await f.apply([
    { type: "locate", subjectId: stall, text: "広場", aboutIds: [f.place] },
    {
      type: "create",
      label: "菓子",
      count: 9,
      holder: stall,
      basis: "在庫",
    },
    { type: "grant", person: namesake, storage: stall, basis: "店" },
  ]);
  await rename(f, namesake, "人物0");
  const kept = randomUUID();
  await f.send(1, {
    command: "offer",
    requestId: kept,
    storageId: stall,
    itemId: made("菓子", stock.changes.nodes)[0],
    ...sale,
    text: "木の実二つで",
  });

  const buy = async (id: string) => {
    const requestId = randomUUID();
    const result = await f.send(2, {
      command: "exchange",
      requestId,
      offerId: id,
      paymentItemId: nuts,
    });
    expect(result).toMatchObject({ state: "accepted" });
    return requestId;
  };
  const listed = async () =>
    (
      await botPlay.access.botPlay.screen(f.world, buyer, [])
    ).exchangeOffers.map(({ id }) => id);
  await f.move(2, shop);
  const bought = await buy(offerId);
  const receipt = async () =>
    (await botPlay.access.tradeReceipt(f.people[2]!.id, f.world, bought, buyer))
      ?.trade;
  const trade = await receipt();
  expect(trade).toMatchObject({ counterpart: "人物0" });
  expect(await listed()).toEqual([offerId]);

  await withWithdrawals(f, async (hide, erase) => {
    for (const step of [hide, erase, erase]) {
      await step(0);
      expect(await listed()).toEqual([]);
      await expect(buy(offerId)).rejects.toMatchObject({
        code: "EXCHANGE_NOT_AVAILABLE",
      });
    }
  });
  expect(await receipt()).toEqual({ ...trade, counterpart: "記録なし" });
  await f.move(2, f.place);
  expect(await listed()).toEqual([kept]);
  await buy(kept);
}, 120000);

// 0番か3番が発案し、1番が店主になる店。2番が板を2枚出して建て、発案者が菓子を2個置いて開く。
async function shops(f: Fixture) {
  const db = isolated.databases.postgres;
  const decide = botPlay.mockCraft({ valid: 1 });
  await f.move(2, f.place);
  const seed = await f.apply(
    [0, 2, 3].map((i) => ({
      type: "create",
      holder: f.actors[i],
      label: i === 2 ? "板" : "菓子",
      count: 50,
      basis: "手持ち",
    })),
  );
  const made = (label: string) =>
    seed.changes.nodes.filter((n) => n.text === label).map((n) => n.id);
  const [mine, theirs] = made("菓子");
  const items = { 0: mine!, 2: made("板")[0]!, 3: theirs! };
  const template = (await botPlay.auth.operations.execute(
    f.admin.id,
    randomUUID(),
    {
      operation: "blueprints.publish",
      worldId: f.world,
      reason: "店主の退会の試験",
      template: {
        mode: "build-and-open",
        name: "菓子の店",
        version: 1,
        authorId: f.actors[0]!,
      },
    },
    { players: botPlay.access.players },
  )) as { id: string };
  const provide = (questId: string, by: 0 | 2 | 3) => ({
    command: "provide",
    requestId: randomUUID(),
    reservationId: questId,
    requirement: 0,
    itemId: items[by],
    count: 1,
  });
  // 記入の後の手順。同意、着工、板2枚、菓子2個の順に進む。
  const steps = (questId: string, author: 0 | 3) =>
    [
      [1, { command: "blueprint-consent", questId }],
      [author, { command: "blueprint-start", questId }],
      [2, provide(questId, 2)],
      [2, provide(questId, 2)],
      [author, provide(questId, author)],
      [author, provide(questId, author)],
    ] as const;
  const go = async (
    questId: string,
    from: number,
    to: number,
    author: 0 | 3 = 0,
  ) => {
    for (const [by, input] of steps(questId, author).slice(from, to))
      await f.send(by, input);
  };
  const plan = async (to: number, author: 0 | 3 = 0) => {
    const questId = randomUUID();
    await f.send(author, {
      command: "blueprint-propose",
      requestId: questId,
      plan: {
        templateId: template.id,
        placeId: f.place,
        keeperId: f.actors[1],
        description: "板で店を建て、菓子を売る",
        storageLimitSlots: 90,
        building: {
          label: `店${questId}`,
          materials: [{ label: "板", count: 2, usage: "consume" }],
        },
        shop: {
          stock: [
            {
              itemId: items[author],
              stockCount: 2,
              count: 1,
              paymentLabel: "木の実",
              paymentCount: 2,
              text: "木の実二つで",
            },
          ],
        },
      },
    });
    await go(questId, 0, to, author);
    return questId;
  };
  return {
    decide,
    provide,
    plan,
    go,
    // 計画の段階と集まり具合、品の総数と取り置き。
    state: async () => {
      const context = f.store.context(f.graph);
      const { rows } = await db.query(
        `SELECT q.id,q.data->>'phase' AS phase,r.missing,
           (SELECT count(*)::int FROM bot_reservation_contribution WHERE reservation=q.id) AS kept
         FROM blueprint_quest q LEFT JOIN bot_reservation r ON r.id=q.id WHERE q.world=$1`,
        [f.world],
      );
      const stock = async (id: string) => {
        const node = await context.node(id);
        return [
          node?.kind === "existence" && node.count,
          await context.reserved(id),
        ];
      };
      return {
        plans: Object.fromEntries(
          rows.map(({ id, phase, missing, kept }) => [
            id,
            [phase, missing, kept],
          ]),
        ) as Record<string, unknown[]>,
        candy: await stock(items[0]),
        boards: await stock(items[2]),
      };
    },
    offers: async () =>
      (
        await db.query(
          "SELECT offer->>'storageId' AS shop FROM play_application WHERE world_id=$1 AND sender=$2 AND offer IS NOT NULL AND result IS NULL",
          [f.world, f.actors[1]],
        )
      ).rows.map(({ shop }) => shop as string),
    told: async () =>
      (
        await db.query(
          "SELECT actor_id AS actor,text FROM player_notice WHERE world_id=$1 AND text LIKE '店主が退会%' ORDER BY text",
          [f.world],
        )
      ).rows as { actor: string; text: string }[],
  };
}
const unstarted = "着工できません。手続きは不要です";
const cancellable = "blueprint-cancel で中止すると";

test("店主の退会を受け付けた計画は、着工・提供・開店を断って品を動かさず、発案者に一度だけ知らせ、中止で未使用の材料を返す（#1848）", async () => {
  const f = await fixture(4);
  const s = await shops(f);
  const draft = await s.plan(1),
    building = await s.plan(3),
    opening = await s.plan(5),
    done = await s.plan(6),
    cancelled = await s.plan(3),
    theirs = await s.plan(3, 3);
  await f.send(0, { command: "blueprint-cancel", questId: cancelled });
  s.decide.mockResolvedValueOnce({ valid: 0.2 });
  const rejected = await s.plan(2);
  const before = await s.state();
  expect(before.plans).toEqual({
    [draft]: ["draft", null, 0],
    [building]: ["build", 1, 1],
    [opening]: ["open", 1, 1],
    [done]: ["done", null, 0],
    [cancelled]: ["cancelled", null, 0],
    [theirs]: ["build", 1, 1],
    [rejected]: ["rejected", null, 0],
  });
  expect(await s.offers()).toHaveLength(1);
  const blocked = [
    [0, { command: "blueprint-start", questId: draft }, unstarted],
    [2, s.provide(building, 2), cancellable],
    [0, s.provide(opening, 0), cancellable],
  ] as const;

  await withWithdrawals(f, async (_hide, erase, accept) => {
    // 発案者の3番が先に退会する。店主の受付は2回、削除処理も2回行う。
    await accept(3);
    for (const step of [accept, accept, erase, erase]) {
      await step(1);
      for (const [by, input, message] of [...blocked, ...blocked])
        await expect(f.send(by, input)).rejects.toThrow(message);
      for (const [questId, next, command, message] of [
        [draft, null, "blueprint-start", unstarted],
        [building, "blueprint-cancel", "provide", cancellable],
        [opening, "blueprint-cancel", "provide", cancellable],
      ] as const)
        expect(
          await f.send(0, { command: "blueprint-show", questId }),
        ).toMatchObject({
          next,
          actions: {
            [command]: {
              allowed: false,
              reason: {
                code: "KEEPER_LEFT",
                message: expect.stringContaining(message),
              },
            },
          },
        });
      expect(await s.state()).toEqual(before);
      expect(await s.offers()).toEqual([]);
      const told = await s.told();
      expect(told).toHaveLength(3);
      for (const [questId, message] of [
        [draft, unstarted],
        [building, cancellable],
        [opening, cancellable],
      ] as const)
        expect(told).toContainEqual({
          actor: f.actors[0],
          text: expect.stringMatching(`${questId}.*${message}`),
        });
    }
    await erase(3);
  });
  for (const questId of [building, opening])
    await f.send(0, { command: "blueprint-cancel", questId });
  // 取り置きだけが解け、使った板は戻らず、建屋は残る。3番の計画の板1枚は取り置いたまま。
  const after = await s.state();
  expect(after).toMatchObject({
    plans: {
      [building]: ["cancelled", null, 0],
      [opening]: ["cancelled", null, 0],
    },
    candy: [before.candy[0], 0],
    boards: [before.boards[0], 1],
  });
  const { quest } = (await f.send(0, {
    command: "blueprint-show",
    questId: opening,
  })) as unknown as { quest: { buildingId: string } };
  expect(await f.store.context(f.graph).node(quest.buildingId)).toMatchObject({
    text: `店${opening}`,
  });
  expect(await s.told()).toHaveLength(3);
}, 180000);

test.each(["前", "後"])(
  "提供と開店が世界の確定の%sに止まり、店主の退会の後に再開しても、出品は作らず品を二重に動かさない（#1848）",
  async (when) => {
    const f = await fixture(4);
    const s = await shops(f);
    const building = await s.plan(2),
      opening = await s.plan(5),
      leaving = await s.plan(3);
    const before = await s.state();
    const halted = [
      [2, s.provide(building, 2)],
      [0, s.provide(opening, 0)],
      [
        0,
        {
          command: "blueprint-cancel",
          requestId: randomUUID(),
          questId: leaving,
        },
      ],
    ] as const;
    for (const [by, input] of halted)
      await expect(
        botPlay.beforeQuery(
          when === "前"
            ? "SELECT id FROM bot_request WHERE id=$1 FOR UPDATE"
            : "UPDATE reservation_mutation SET mutation=NULL",
          () => {
            throw new Error("ここで切断");
          },
          () => f.send(by, input),
        ),
      ).rejects.toThrow("ここで切断");
    // 担当NPCの登録が残る人物は、受付の時に付けた印だけで見分ける。
    await isolated.databases.postgres.query(
      "INSERT INTO bot_npc(world_id,actor_id,assignment_id) VALUES($1,$2,$3)",
      [f.world, f.actors[1], randomUUID()],
    );
    await withWithdrawals(f, async (_hide, erase, accept) => {
      await accept(1);
      let settled: unknown;
      for (const step of [accept, erase, erase]) {
        await botPlay.access.botPlay.blueprints.recover(f.world);
        for (const [by, input] of halted)
          expect(await f.send(by, input)).toMatchObject(
            when === "前" && by === 2
              ? { state: "conflict", reason: expect.stringContaining("退会") }
              : {},
          );
        const state = await s.state();
        settled ??= state;
        expect(state).toEqual(settled);
        expect(await s.offers()).toEqual([]);
        await expect(f.send(2, s.provide(building, 2))).rejects.toThrow(
          cancellable,
        );
        await step(1);
      }
    });
    // 中止は、店主の退会の後も進む。中止になる計画と、世界で開店まで確定した計画は知らせない。
    const { plans, candy, boards } = await s.state();
    const cancelled = { [leaving]: ["cancelled", null, 0] };
    if (when === "前") {
      expect({ plans, candy, boards }).toEqual({
        ...before,
        plans: { ...before.plans, ...cancelled },
        boards: [48, 0],
      });
      expect(await s.told()).toHaveLength(2);
    } else {
      // 世界で確定した分は、提供の記録と開店の完了まで合わせる。
      expect(plans).toEqual({
        ...cancelled,
        [building]: ["build", 1, 1],
        [opening]: ["done", null, 0],
      });
      expect([candy, boards]).toEqual([
        [48, 0],
        [48, 1],
      ]);
      expect(await s.told()).toEqual([
        { actor: f.actors[0], text: expect.stringContaining(building) },
      ]);
    }
  },
  180000,
);

test("開店の確定と店主の退会の受付が重なっても、購入できる出品を残さない（#1848）", async () => {
  const f = await fixture(4);
  const s = await shops(f);
  const questId = await s.plan(5);
  await withWithdrawals(f, async (_hide, _erase, accept) => {
    let accepted: Promise<void> | undefined;
    await botPlay.beforeQuery(
      "INSERT INTO bot_request(id,actor_id,world_id,hash) VALUES",
      async () => {
        accepted = accept(1);
        await Promise.race([accepted, delay(1000)]);
      },
      () => f.send(0, s.provide(questId, 0)),
    );
    expect(accepted).toBeDefined();
    await accepted;
  });
  expect((await s.state()).plans).toEqual({ [questId]: ["done", null, 0] });
  expect(await s.offers()).toEqual([]);
  expect(await s.told()).toEqual([]);
}, 90000);

test("店主が利用停止になっただけの計画と、同じ名前の別人が退会した計画は、今までどおり開店する（#1848）", async () => {
  const f = await fixture(4);
  const s = await shops(f);
  const plans = [await s.plan(1), await s.plan(3), await s.plan(5)];
  await rename(f, f.actors[3]!, "人物1");
  await botPlay.auth.operations.execute(
    f.admin.id,
    randomUUID(),
    {
      operation: "users.ban",
      userId: f.people[1]!.id,
      banned: true,
      reason: "利用停止の試験",
    },
    { players: botPlay.access.players },
  );
  await withWithdrawals(f, async (_hide, erase, accept) => {
    await accept(3);
    await erase(3);
  });
  for (const [i, from] of [1, 3, 5].entries()) await s.go(plans[i]!, from, 6);
  expect((await s.state()).plans).toEqual(
    Object.fromEntries(plans.map((id) => [id, ["done", null, 0]])),
  );
  expect(await s.offers()).toHaveLength(3);
  expect(await s.told()).toEqual([]);
}, 120000);

// 受付の印を外し、導入前に受付だけ済んだ状態と、消去まで済んだ状態を作る。
// 担当NPCの登録がある店主は、導入後の消去で印が付いて止まる。
test.each(["なし", "あり"])(
  "この変更より前に退会した、担当NPCの登録が%sの店主の計画も断り、発案者への通知は作らない（#1848）",
  async (npc) => {
    const f = await fixture(4);
    const s = await shops(f);
    const draft = await s.plan(1),
      building = await s.plan(3),
      opening = await s.plan(5);
    const before = await s.state();
    await withWithdrawals(f, async (hide, erase) => {
      const db = isolated.databases.postgres;
      const older = async (step: typeof hide) => {
        await step(1);
        await db.query(
          "UPDATE blueprint_quest SET data=data-'keeperLeft' WHERE world=$1",
          [f.world],
        );
      };
      if (npc === "あり") {
        await older(hide);
        await db.query(
          "INSERT INTO bot_npc(world_id,actor_id,assignment_id) VALUES($1,$2,$3)",
          [f.world, f.actors[1], randomUUID()],
        );
      }
      for (const leave of npc === "あり"
        ? [() => erase(1)]
        : [() => older(hide), () => older(erase), () => erase(1)]) {
        await leave();
        await expect(
          f.send(0, { command: "blueprint-start", questId: draft }),
        ).rejects.toThrow(unstarted);
        await expect(f.send(2, s.provide(building, 2))).rejects.toThrow(
          cancellable,
        );
        await expect(f.send(0, s.provide(opening, 0))).rejects.toThrow(
          cancellable,
        );
        expect(await s.state()).toEqual(before);
        expect(await s.told()).toEqual([]);
      }
    });
  },
  120000,
);
