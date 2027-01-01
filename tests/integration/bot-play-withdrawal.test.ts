import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { AppointmentCommand, PlayCommand } from "@gestaloka/contracts";
import { createApp } from "../../apps/api/src/app.js";
import { answer, setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { isolated, fixture, giveTurn } = botPlay;
type Fixture = Awaited<ReturnType<typeof fixture>>;

// 認証の保存先とグラフの接続だけを差し替え、受付と削除処理の実物を動かす。
async function withWithdrawals(
  f: Fixture,
  run: (
    hide: (i: number) => Promise<void>,
    erase: (i: number) => Promise<void>,
    accept: (i: number) => Promise<void>,
  ) => Promise<void>,
) {
  const db = isolated.databases.postgres;
  // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
  const { Withdrawals } = await import("../../infra/production/withdrawal.mjs");
  const neo4j = createRequire(resolve("packages/server/package.json"))(
    "neo4j-driver",
  ) as { driver: () => unknown };
  vi.spyOn(neo4j, "driver").mockReturnValue({
    session: () => f.store.driver.session(),
    close: async () => {},
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 404 }),
  );
  const target = Object.assign(Object.create(Withdrawals.prototype), {
    engine: { pool: db, env: {}, settings: async () => ({}) },
    images: () => ({}),
    authority: async () => randomUUID(),
    query: async () => [{ keep: [] }],
  });
  const missing = (
    await db.query(
      "SELECT t FROM unnest($1::text[]) t WHERE to_regclass(t) IS NULL",
      [["checkpoint_writes", "checkpoint_blobs", "checkpoints"]],
    )
  ).rows.map(({ t }) => t as string);
  for (const table of missing)
    await db.query(`CREATE TABLE ${table}(thread_id text)`);
  try {
    await run(
      (i) => target.hide(db, f.people[i]!.id, []),
      // 復元後の再適用と同じ経路で消す。
      (i) =>
        target.erase(
          {
            user_id: f.people[i]!.id,
            identity_id: randomUUID(),
            keep: [],
            rules: [],
          },
          true,
        ),
      async (i) => {
        const user = f.people[i]!.id;
        const { rows } = await db.query(
          "SELECT ory_id FROM app_identity WHERE id=$1",
          [user],
        );
        await target.accept({ user, identity: rows[0].ory_id, keep: [] });
      },
    );
  } finally {
    for (const table of missing) await db.query(`DROP TABLE ${table}`);
  }
}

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
          await f.send(by, input).catch(() => undefined);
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

test("この変更より前に店主が退会していた計画も次の操作から断り、発案者への通知は作らない（#1848）", async () => {
  const f = await fixture(4);
  const s = await shops(f);
  const draft = await s.plan(1),
    building = await s.plan(3),
    opening = await s.plan(5);
  const before = await s.state();
  await withWithdrawals(f, async (hide, erase) => {
    // 受付の印を外し、受付だけ済んだ状態と、削除処理まで済んだ状態を作る。最後の削除処理は新しい版で行う。
    for (const [step, old] of [
      [hide, true],
      [erase, true],
      [erase, false],
    ] as const) {
      await step(1);
      if (old)
        await isolated.databases.postgres.query(
          "UPDATE blueprint_quest SET data=data-'keeperLeft' WHERE world=$1",
          [f.world],
        );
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
}, 120000);
