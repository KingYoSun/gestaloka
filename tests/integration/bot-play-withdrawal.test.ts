import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { AppointmentCommand, PlayCommand } from "@gestaloka/contracts";
import { createApp } from "../../apps/api/src/app.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { isolated, fixture, giveTurn } = botPlay;
type Fixture = Awaited<ReturnType<typeof fixture>>;

// 認証の保存先とグラフの接続だけを差し替え、受付と削除処理の実物を動かす。
async function withWithdrawals(
  f: Fixture,
  run: (
    hide: (i: number) => Promise<void>,
    erase: (i: number) => Promise<void>,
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
    engine: { pool: db, env: {} },
    images: () => ({}),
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
