import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { PlayerPlayCommand } from "@gestaloka/contracts";
import { readBelongings } from "@gestaloka/server/belongings";
import { WorldConflict } from "@gestaloka/server/world";
import { createApp } from "../../apps/api/src/app.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { broken, setupBotPlayFixture } from "../support/bot-play-fixture.js";
import { playerCli } from "../support/player-cli.js";
import { withdrawals } from "../support/withdrawals.js";

const botPlay = setupBotPlayFixture();
const withWithdrawals = withdrawals(botPlay.isolated);
type Reply = Record<string, unknown>;
// 直接は、選択を通さず内容だけを送る（公開の窓口は受け付けない）。担当NPCも自動手番と同じく直接送り、1番が担当する。
type Form = "画面" | "CLI" | "直接" | "担当NPC";
// 品書きは品のない出品、別の呼び名は代価の品の名前が条件と違う出品。
type Goods = "在庫" | "品書き" | "別の呼び名";

// 0番が売り手、1番は売買に加わらない人、2番が買い手。同じ条件の出品を2つ並べる（品書きは別の品）。
async function shop(goods: Goods = "在庫") {
  const { access, auth, isolated } = botPlay;
  const f = await botPlay.fixture(3),
    db = isolated.databases.postgres;
  const [seller, other, buyer] = f.actors as [string, string, string];
  const context = () => f.store.context(f.graph);
  // 成立の通知は、参加した本人だと確かめられた人に届く。
  const joined = randomUUID();
  await db.query(
    "INSERT INTO world_operation(id,run_id,commit_id,request,system_prompt,state) VALUES($1,$1,$1,'{}','','complete')",
    [joined],
  );
  await db.query(
    `INSERT INTO world_join(id,subject_id,construction_id,operation_id,state,actor_id,at)
     SELECT id,subject_id,construction_id,$2,'ready',actor_id,0 FROM world_access WHERE construction_id=$1 AND role='player'`,
    [f.world, joined],
  );
  const offers: string[] = [randomUUID(), randomUUID()];
  let nuts: string = randomUUID(),
    shelf = seller,
    stock: string | undefined,
    asked = () => 0;
  const offer = async (requestId: string, count = 1) => {
    await f.send(0, {
      command: "offer",
      requestId,
      storageId: shelf,
      itemId: stock,
      count,
      paymentLabel: "木の実",
      paymentCount: 2,
      text: "木の実二つで",
    });
    return requestId;
  };
  if (goods === "品書き") {
    const commitId = randomUUID(),
      seriesId = randomUUID();
    await f.store.commit(await f.store.claim(f.graph, commitId), context(), {
      commitId,
      at: 0,
      changes: {
        nodes: [
          { id: nuts, kind: "existence", text: "木の実", count: 9, seriesId },
        ],
        edges: [
          {
            id: randomUUID(),
            kind: "has",
            source: buyer,
            target: nuts,
            period: { from: 0 },
          },
        ],
        revisions: [],
        endEdges: [],
      },
      management: {
        editorId: f.admin.id,
        reason: "代価の品を用意",
        requestHash: "c".repeat(64),
      },
    });
    for (const [i, id] of offers.entries()) {
      await db.query(
        "INSERT INTO bot_request(id,actor_id,world_id,hash,user_id,command) VALUES($1,$2,$3,$4,$5,'npc-menu')",
        [id, seller, f.world, "0".repeat(64), f.people[0]!.id],
      );
      await access.botPlay.applications.listMenu(db, f.world, context(), {
        id,
        sellerId: seller,
        storageId: seller,
        createsItem: true,
        itemLabel: i ? "茶" : "菓子",
        count: 1,
        paymentSeriesId: seriesId,
        paymentLabel: "木の実",
        paymentCount: 2,
        text: "木の実二つで",
      });
    }
  } else {
    const create = (holder: string, label: string, count?: number) => ({
      type: "create",
      holder,
      label,
      ...(count && { count }),
      basis: "初期設定",
    });
    const made = (receipt: Awaited<ReturnType<typeof f.apply>>, text: string) =>
      receipt.changes.nodes.find((n) => n.text === text)!.id;
    const payment = goods === "在庫" ? "木の実" : "団栗";
    const seed = await f.apply([
      create(seller, "棚"),
      create(buyer, payment, 9),
    ]);
    nuts = made(seed, payment);
    shelf = made(seed, "棚");
    const stocked = await f.apply([
      { type: "locate", subjectId: shelf, text: "広場", aboutIds: [f.place] },
      create(shelf, "菓子", 9),
      { type: "grant", person: seller, storage: shelf, basis: "店" },
    ]);
    stock = made(stocked, "菓子");
    for (const requestId of offers) await offer(requestId);
  }
  if (goods === "別の呼び名") {
    // 判断モデルは、どの代価も条件に合うと答える。
    const { model } = botPlay.runtime.agent;
    vi.spyOn(model, "decision", "get").mockReturnValue(
      decisionSettings({ LLM_DECISION_MODEL: "fixture/decide" }),
    );
    vi.spyOn(model, "apiKey").mockResolvedValue("unused");
    const transport = vi.spyOn(model, "transport");
    asked = () => transport.mock.calls.length;
    transport.mockImplementation((async (
      _url: unknown,
      { body }: { body: string },
    ) =>
      Response.json({
        id: "decision",
        model: (JSON.parse(body) as { model: string }).model,
        answers: { fits: { noul: 0.95 } },
        usage: { input_tokens: 1, output_tokens: 1, cost: 0.00001 },
      })) as never);
  }
  await f.move(2, f.place);

  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const post = async (url: string, payload: object, user = f.people[2]!) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/worlds/${f.world}/session${url}`,
      headers: { cookie: user.cookie, "x-gestaloka-request": "1" },
      payload,
    });
    return { http: response.statusCode, ...response.json<Reply>() };
  };
  const get = async (path: string, user: { cookie: string }) => {
    const response = await app.inject({
      url: `/api/worlds/${f.world}${path}`,
      headers: { cookie: user.cookie },
    });
    return { http: response.statusCode, body: response.json<unknown>() };
  };
  const cli = await playerCli(app),
    profile = join(cli.directory, "buyer.json");
  const held = async (holder: string) =>
    (await readBelongings(context(), holder)).items
      .map((n) => `${n.label}×${n.count ?? 1}`)
      .sort();
  const one = async (sql: string, values: unknown[]) =>
    (await db.query<Reply>(sql, values)).rows[0];
  const result = async (id: string) =>
    (await one("SELECT result FROM bot_request WHERE id=$1", [id]))?.result as
      Reply | null | undefined;
  const scene = () =>
    one(
      `SELECT s.id::text,(s.data->>'number')::int AS number,s.data->>'turn' AS turn
       FROM bot_scene p JOIN bot_session s ON s.id=p.session_id
       WHERE p.world_id=$1 AND p.actor_id=$2 AND NOT p.closed`,
      [f.world, buyer],
    );
  const notices = async () =>
    (
      await db.query<{ id: string }>(
        "SELECT request_id AS id FROM exchange_notice WHERE world_id=$1 ORDER BY created_at,actor_id",
        [f.world],
      )
    ).rows.map(({ id }) => id);
  // 再送で増えたり動いたりしてはいけないもの。
  const state = async () => ({
    buyer: await held(buyer),
    shelf: await held(shelf),
    scene: await scene(),
    history: await access.botPlay.history(f.world, buyer),
    spent: await one(
      "SELECT count(*)::int AS n FROM bot_request WHERE sp_user=$1",
      [f.people[2]!.id],
    ),
  });

  // 結果がまだない購入に置いた出品のID。列のない版でも読める。
  const placed = async (id: string) =>
    (
      await one(
        "SELECT to_jsonb(r)->>'exchange_offer_id' AS id FROM bot_request r WHERE id=$1",
        [id],
      )
    )?.id;
  // 画面・CLI・担当NPCが送る形の購入。CLIの要求IDは、送って初めて決まる。
  const purchase = async (form: Form, offerId = offers[0]!) => {
    const bought = { requestId: randomUUID() as string, offerId };
    const direct = {
      command: "exchange" as const,
      requestId: bought.requestId,
      offerId,
      paymentItemId: nuts,
    };
    if (form === "CLI")
      return Object.assign(bought, {
        body: {} as Reply,
        query: "",
        buy: () =>
          cli.run(
            profile,
            ...["exchange", "--offer", offerId, "--payment", nuts],
            "--full-ids",
          ),
        resend: () =>
          cli.run(
            profile,
            ...["recover", "--request", bought.requestId, "--full-ids"],
          ),
      });
    if (form === "直接" || form === "担当NPC") {
      const sender = f.people[form === "直接" ? 2 : 1]!.id;
      const send = () =>
        access
          .botCommand(sender, f.world, direct, buyer)
          .catch((error: { code?: string; message: string }) => ({
            code: error.code ?? error.message,
          })) as Promise<Reply>;
      return Object.assign(bought, {
        body: direct as Reply,
        query: "",
        buy: send,
        resend: send,
      });
    }
    const selection = {
      template: "direct",
      requestId: bought.requestId,
      evidence: [],
      picks: {},
      direct: PlayerPlayCommand.parse(direct),
    };
    const preview: Reply = await post(
      `/choices?actorId=${buyer}&experiences=partial`,
      selection,
    );
    expect(preview).toMatchObject({ http: 200, ready: true });
    const body: Reply = {
      ...selection,
      command: "choose",
      revision: preview.revision,
    };
    const query = `&expectedSp=${Number(preview.expectedSp ?? 0)}`;
    const send = () => post(`?actorId=${buyer}${query}`, body);
    return Object.assign(bought, { body, query, buy: send, resend: send });
  };
  type Purchase = Awaited<ReturnType<typeof purchase>>;
  // 世界で成立する直前か直後に止める。
  const cut = async (p: Purchase, settled = true) => {
    const commit = f.store.commit.bind(f.store);
    const stop = vi
      .spyOn(f.store, "commit")
      .mockImplementationOnce(async (...args) => {
        p.requestId = args[2].commitId;
        if (settled) await commit(...args);
        return broken();
      });
    const before = await state();
    await p.buy();
    expect(stop).toHaveBeenCalledTimes(1);
    stop.mockRestore();
    expect(!!(await f.store.receipt(f.graph, p.requestId))).toBe(settled);
    expect(await result(p.requestId)).toBeNull();
    const after = await state();
    if (settled) expect(after.buyer).not.toEqual(before.buyer);
    else expect(after).toEqual(before);
    return p;
  };
  const interrupted = async (
    form: Form = "画面",
    settled = true,
    offerId = offers[0]!,
  ) => cut(await purchase(form, offerId), settled);
  return {
    ...f,
    db,
    seller,
    other,
    buyer,
    offers,
    offer,
    asked,
    post,
    get,
    state,
    scene,
    result,
    notices,
    placed,
    purchase,
    cut,
    interrupted,
    connect: async () => {
      const linked = await cli.run(
        profile,
        ...["connect", "--server", cli.base, "--world", f.world],
      );
      const { statusCode } = await cli.approve(
        f.people[2]!.cookie,
        linked.userCode,
        `actor:${buyer}`,
      );
      expect(statusCode).toBe(302);
    },
    nextTurn: async () => {
      const from = (await scene())!;
      await f.send(2, { command: "end-turn" });
      await botPlay.giveTurn(f, 2);
      expect(await scene()).toEqual({
        ...from,
        number: Number(from.number) + 1,
      });
    },
    close: async () => {
      await cli.close();
      await app.close();
    },
  };
}
type Shop = Awaited<ReturnType<typeof shop>>;

async function withShop<T>(run: (s: Shop) => Promise<T>, goods?: Goods) {
  const s = await shop(goods);
  try {
    return await run(s);
  } finally {
    await s.close();
  }
}

// 要求IDと、返した時点の周囲の様子を除いて、返答を比べる。CLIは結果を result に入れて返す。
const same = (reply: Reply, requestId: string) => {
  const outcome = { ...((reply.result ?? reply) as Reply) };
  for (const key of ["noticeMessage", "unreadNotices", "sessionsHere"])
    delete outcome[key];
  return JSON.parse(
    JSON.stringify(outcome).replaceAll(requestId, "要求"),
  ) as Reply;
};

const leave = async (s: Shop) => {
  await s.send(2, { command: "finish" });
  expect(await s.scene()).toBeUndefined();
};
const changes: [
  name: string,
  change: (s: Shop, offerId: string) => Promise<unknown>,
  options?: { form?: Form; goods?: Goods; together?: boolean },
][] = [
  ["手番が進んだ後", (s) => s.nextTurn()],
  ["手番が進んだ後（CLI）", (s) => s.nextTurn(), { form: "CLI" }],
  ["手番が進んだ後（同時に2回）", (s) => s.nextTurn(), { together: true }],
  [
    "手番が進んだ後（品のない品書き）",
    (s) => s.nextTurn(),
    { goods: "品書き" },
  ],
  ["場面を抜けた後", leave],
  [
    "別の場面へ移った後",
    async (s) => {
      const from = await s.scene();
      await leave(s);
      await s.move(2, s.far);
      await s.send(2, { command: "start" });
      expect((await s.scene())!.id).not.toBe(from!.id);
    },
  ],
  [
    "手番が進み、出品が取り下げられた後",
    async (s, applicationId) => {
      await s.nextTurn();
      await s.send(0, { command: "withdraw", applicationId });
      const { rows } = await s.db.query(
        "SELECT result->>'state' AS state FROM play_application WHERE id=$1",
        [applicationId],
      );
      expect(rows).toEqual([{ state: "withdrawn" }]);
    },
  ],
];

test.each(changes)(
  "世界で成立した購入は、%sに再送しても、同じ手番での再送と同じ結果を一度だけ保存する（#1853、ADR-242）",
  async (_name, change, { form = "画面", goods, together } = {}) =>
    withShop(async (s) => {
      if (form === "CLI") await s.connect();
      // 比べる元。同じ手番のうちに再送する。
      const first = await s.interrupted(form);
      const expected = same(await first.resend(), first.requestId);
      expect(expected).toMatchObject({ state: "accepted", commitId: "要求" });

      const { requestId, offerId, resend } = await s.interrupted(form);
      await change(s, offerId);
      const before = await s.state(),
        known = await s.notices();
      const replies = together
        ? await Promise.all([resend(), resend()])
        : [await resend(), await resend()];
      for (const reply of replies)
        expect(same(reply, requestId)).toEqual(expected);
      expect(await s.result(requestId)).toMatchObject({ state: "accepted" });
      expect(await s.placed(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      // 売り手と買い手に1件ずつ。
      expect(await s.notices()).toEqual([...known, requestId, requestId]);
    }, goods),
  90000,
);

const both: Goods[] = ["在庫", "別の呼び名"];
test.each(both)(
  "成立して未保存の購入（%s）と同じ要求IDでも、出品・人物・利用者のどれかが違えば断り、何も保存せず、出品のIDも消さない（#1853、#1854、#1912）",
  async (goods) =>
    withShop(async (s) => {
      const { requestId, offerId, resend, body, query } = await s.interrupted();
      await s.nextTurn();
      // 買い手は別の人物も、別の利用者は買い手の人物も操作できるようにし、照合だけで断ることを確かめる。
      for (const [user, actor] of [
        [2, s.other],
        [1, s.buyer],
      ] as const)
        await s.db.query(
          "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
          [s.people[user]!.id, s.world, actor],
        );
      const before = await s.state(),
        known = await s.notices();
      const mine = `?actorId=${s.buyer}${query}`;
      for (const reply of [
        await s.post(mine, {
          ...body,
          direct: { ...(body.direct as Reply), offerId: s.offers[1] },
        }),
        await s.post(`?actorId=${s.other}${query}`, body),
        await s.post(mine, body, s.people[1]),
      ])
        expect(reply).toMatchObject({ http: 409, code: "REQUEST_CONFLICT" });
      expect(await s.result(requestId)).toBeNull();
      expect(await s.placed(requestId)).toBe(offerId);
      expect(await s.state()).toEqual(before);
      expect(await s.notices()).toEqual(known);
      expect(await resend()).toMatchObject({ state: "accepted" });
      expect(await s.placed(requestId)).toBeNull();

      // 成立していない購入でも、別の内容と別の利用者では消さない。
      const open = await s.interrupted("画面", false);
      const url = `?actorId=${s.buyer}${open.query}`;
      for (const reply of [
        await s.post(url, {
          ...open.body,
          direct: { ...(open.body.direct as Reply), offerId: s.offers[1] },
        }),
        await s.post(url, open.body, s.people[1]),
      ])
        expect(reply).toMatchObject({ http: 409, code: "REQUEST_CONFLICT" });
      expect(await s.placed(open.requestId)).toBe(open.offerId);
    }, goods),
  90000,
);

test(
  "世界で成立していない購入の再送は見積もり直し、手番が進めば断って出品のIDを消し、同じ手番なら一度だけ成立する（#1853、#1854）",
  async () =>
    withShop(async (s) => {
      const same = await s.interrupted("画面", false);
      expect(await same.resend()).toMatchObject({ state: "accepted" });
      const bought = await s.state();
      expect(bought.buyer).toEqual(["木の実×7", "菓子×1"]);
      expect(await same.resend()).toMatchObject({ state: "accepted" });
      expect(await s.state()).toEqual(bought);

      const later = await s.interrupted("画面", false);
      expect(await s.placed(later.requestId)).toBe(later.offerId);
      await s.nextTurn();
      const before = await s.state();
      expect(await later.resend()).toMatchObject({
        http: 409,
        code: "CHOICE_CHANGED",
      });
      expect(await s.result(later.requestId)).toBeNull();
      expect(await s.placed(later.requestId)).toBeNull();
      expect(await s.store.receipt(s.graph, later.requestId)).toBeUndefined();
      expect(await s.state()).toEqual(before);
    }),
  90000,
);

test.each(both)(
  "世界の記録を読めない間は、成立した購入（%s）の再送を断って何も変えず、読めるようになれば同じ再送で保存する（#1853、#1912）",
  async (goods) =>
    withShop(async (s) => {
      const { requestId, offerId, resend } = await s.interrupted();
      await s.nextTurn();
      const before = await s.state(),
        known = await s.notices();
      const unread = vi
        .spyOn(s.store.driver, "session")
        .mockImplementation(() => {
          throw new Error("世界の記録を読めない");
        });
      const commit = vi.spyOn(s.store, "commit");
      // 4xxで断ると、画面は控えた申請を消し、同じ再送を送れなくなる。
      expect(await resend()).toMatchObject({ http: 500 });
      expect(unread).toHaveBeenCalled();
      unread.mockRestore();
      expect(await s.result(requestId)).toBeNull();
      expect(await s.placed(requestId)).toBe(offerId);
      expect(await s.state()).toEqual(before);
      expect(await s.notices()).toEqual(known);
      expect(await resend()).toMatchObject({ state: "accepted" });
      expect(commit).not.toHaveBeenCalled();
      expect(await s.placed(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      expect(await s.notices()).toEqual([...known, requestId, requestId]);
    }, goods),
  90000,
);

// ここから、売り手の退会の消去と重なる購入（#1854、ADR-247）。
const offerRows = async (s: Shop) =>
  (
    await s.db.query<{ id: string; offer: Reply; share: unknown }>(
      "SELECT id,offer,share FROM play_application WHERE world_id=$1 AND offer IS NOT NULL ORDER BY id",
      [s.world],
    )
  ).rows;
// 退会の受付と消去。消去は続けて2回流し、2回目で何も変わらないことを確かめる。
type Erase = (i: number) => Promise<void>;
const withErasure = (s: Shop, run: (leave: Erase, erase: Erase) => unknown) =>
  withWithdrawals(s, async (hide, erase) => {
    await run(async (i) => {
      await hide(i);
      await erase(i);
      const rows = () =>
        s.db.query(
          `SELECT to_jsonb(r)-'user_id' AS request,to_jsonb(a) AS application FROM bot_request r
           LEFT JOIN play_application a ON a.id=r.id WHERE r.world_id=$1 ORDER BY r.id`,
          [s.world],
        );
      const first = (await rows()).rows;
      await erase(i);
      expect((await rows()).rows).toEqual(first);
    }, erase);
  });
// 人物を担当NPCにし、担当させる。何も渡さなければ、買い手を1番に任せる。
const appoint = (s: Shop, actorId = s.buyer, user = 1) =>
  botPlay.auth.operations.execute(
    s.admin.id,
    randomUUID(),
    {
      operation: "npcs.put",
      worldId: s.world,
      actorId,
      controller: "bot",
      userId: s.people[user]!.id,
      reason: "担当の試験",
    },
    { players: botPlay.access.players },
  );

test.each<
  [name: string, options: { form?: Form; goods?: Goods; later?: boolean }]
>([
  ["画面", {}],
  ["CLI", { form: "CLI" }],
  ["画面で手番が進んだ後", { later: true }],
  ["CLIで品のない品書き", { form: "CLI", goods: "品書き" }],
  ["担当NPC", { form: "担当NPC" }],
])(
  "世界で成立した購入は、売り手が消去された後も、%sの再送で一度だけ保存し、買った出品だけを残す（#1854）",
  async (_name, { form = "画面", goods, later }) =>
    withShop(async (s) => {
      if (form === "CLI") await s.connect();
      if (form === "担当NPC") await appoint(s);
      if (goods !== "品書き") await s.offer(randomUUID(), 2);
      expect(await offerRows(s)).toHaveLength(goods === "品書き" ? 2 : 3);
      // 比べる元。消去の前に、別の出品を買って2回再送する。通知は売り手の1件だけで、担当NPCには作らない。
      let usual: unknown;
      const sold: string[] = [];
      if (form === "担当NPC") {
        sold.push(randomUUID());
        await s.offer(sold[0]!, 2);
        const first = await s.interrupted(form, true, sold[0]);
        expect(await first.resend()).toMatchObject({ state: "accepted" });
        usual = same(await first.resend(), first.requestId);
        expect(await s.notices()).toEqual([first.requestId]);
      }
      const { requestId, offerId, resend } = await s.interrupted(form);
      if (later) await s.nextTurn();
      await withErasure(s, async (leave) => {
        await leave(0);
        const before = await s.state(),
          known = await s.notices();
        const replies = [await resend(), await resend()];
        for (const reply of form === "担当NPC" ? replies.slice(0, 1) : replies)
          expect(reply.result ?? reply).toMatchObject({
            state: "accepted",
            commitId: requestId,
            offerId,
          });
        // 担当NPCの保存済みの結果は、消去がない時も返さない。
        expect(same(replies[1]!, requestId)).toEqual(
          form === "担当NPC" ? usual : same(replies[0]!, requestId),
        );
        expect(await s.result(requestId)).toMatchObject({
          state: "accepted",
          offerId,
        });
        expect(await s.state()).toEqual(before);
        // 売り手には通知を作らない。
        expect(await s.notices()).toEqual(
          form === "担当NPC" ? known : [...known, requestId],
        );
        expect(await s.placed(requestId)).toBeNull();
        const rows = await offerRows(s);
        expect(rows.map(({ id }) => id)).toEqual([...sold, offerId].sort());
        expect(JSON.stringify(rows)).not.toContain("木の実二つで");
      });
    }, goods),
  90000,
);

test.each<Form>(["画面", "CLI", "担当NPC"])(
  "売り手の消去が未保存の購入と保存済みの購入を調べる間に、%sの再送が結果を保存しても、買った出品を残す（#1854）",
  async (form) =>
    withShop(async (s) => {
      if (form === "CLI") await s.connect();
      if (form === "担当NPC") await appoint(s);
      const { requestId, offerId, resend } = await s.interrupted(form);
      const saved: unknown[] = [];
      await withErasure(s, async (leave) => {
        let reads = 0;
        // 消去の2つの照会のうち、後に流れる方の直前に再送する。
        await botPlay.beforeQuery(
          ["SELECT r.id,r.hash,", "SELECT r.id FROM bot_request r LEFT JOIN"],
          async (sql) => {
            if (++reads !== 2) return saved.push(sql);
            const reply = await resend();
            expect(reply.result ?? reply).toMatchObject({
              state: "accepted",
              offerId,
            });
          },
          () => leave(0),
        );
        // 消去は2回流れる。
        expect(reads).toBe(4);
      });
      expect(new Set(saved).size).toBe(2);
      expect(await s.result(requestId)).toMatchObject({ state: "accepted" });
      expect((await offerRows(s)).map(({ id }) => id)).toEqual([offerId]);
      // 担当NPCには、消去がない時も購入の通知を作らない。
      const { body } = await s.get(`/notices?actorId=${s.buyer}`, s.people[2]!);
      expect((body as { notices: Reply[] }).notices).toEqual(
        form === "担当NPC"
          ? []
          : [
              expect.objectContaining({
                text: expect.stringMatching(
                  /^買った品の売買が成立しました。品目と数量：菓子×1。金額：「木の実」に合う品×2。/,
                ),
              }),
            ],
      );
    }),
  90000,
);

// ここから、代価の呼び名が条件と違い、判断モデルが合うと答えた購入（#1912）。
// 1人の利用者から見た、ある人物の通知と取引の照会。IDと時刻は、成立の時刻だと確かめてから伏せる。
const seen = async (
  s: Shop,
  requestId: string,
  user: number,
  actor: string,
) => {
  const person = s.people[user]!;
  const notices = await s.get(`/notices?actorId=${actor}`, person),
    trade = await s.get(
      `/session/requests/${requestId}?actorId=${actor}&trade=true`,
      person,
    );
  const listed = (
    (notices.body as { notices?: { text: string }[] }).notices ?? []
  )
    .map(({ text }) => text)
    .filter((text) => text.includes(requestId));
  const at = new Date((await s.store.receipt(s.graph, requestId))!.committedAt);
  const local = at.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  for (const text of listed) expect(text).toContain(`成立時刻：${local}（`);
  if (trade.http === 200)
    expect(trade.body).toMatchObject({ trade: { at: at.toISOString() } });
  return JSON.parse(
    JSON.stringify({ http: notices.http, listed, trade })
      .replaceAll(requestId, "要求")
      .replaceAll(local, "時刻")
      .replaceAll(at.toISOString(), "時刻"),
  ) as { listed: string[]; trade: { http: number } };
};

// 後から来た再送が成立の確認へ進む間に、先の再送が保存を終える。
const overtake = async (s: Shop, resend: () => Promise<Reply>) => {
  const query = s.db.query.bind(s.db);
  let first: Reply | undefined;
  const spy = vi.spyOn(s.db, "query").mockImplementation((async (
    ...args: Parameters<typeof query>
  ) => {
    if (!first && String(args[0]).startsWith("SELECT p.plan,p.checkpoint")) {
      first = {};
      first = await resend();
    }
    return query(...args);
  }) as never);
  const last = await resend();
  spy.mockRestore();
  return [first!, last];
};

// 買い手の担当が替わった後、前の担当と後任が順に同じ内容を送る。後任は2回送る。
const succeed = async (
  s: Shop,
  resend: () => Promise<Reply>,
  direct: Reply,
) => {
  const former = await resend();
  expect(former).toMatchObject({ code: expect.any(String) });
  expect(await s.result(direct.requestId as string)).toBeNull();
  const replies = [former];
  for (let i = 0; i < 2; i++)
    replies.push(
      (await botPlay.access
        .botCommand(s.people[2]!.id, s.world, direct as never, s.buyer)
        .catch(({ code }: { code: string }) => ({ code }))) as Reply,
    );
  return replies;
};

test.each<
  [
    name: string,
    // 成立の通知が届く人。
    told: string[],
    options?: {
      form?: Form;
      change?: (s: Shop) => Promise<unknown>;
      erased?: boolean;
      send?: (
        s: Shop,
        resend: () => Promise<Reply>,
        body: Reply,
      ) => Promise<Reply[]>;
    },
  ]
>([
  ["同じ手番で再送した時", ["買い手", "売り手"]],
  [
    "手番が進んだ後に再送した時",
    ["買い手", "売り手"],
    { change: (s) => s.nextTurn() },
  ],
  [
    "同時に2回再送した時",
    ["買い手", "売り手"],
    { send: (_s, resend) => Promise.all([resend(), resend()]) },
  ],
  [
    "再送の間に別の再送が保存を終えた時",
    ["買い手", "売り手"],
    { send: overtake },
  ],
  [
    "CLIで手番が進んだ後に再送した時",
    ["買い手", "売り手"],
    { form: "CLI", change: (s) => s.nextTurn() },
  ],
  ["直接送った時", ["買い手", "売り手"], { form: "直接" }],
  [
    "直接送って手番が進んだ時",
    ["買い手", "売り手"],
    { form: "直接", change: (s) => s.nextTurn() },
  ],
  [
    "場面を抜けて巡回が済んだ後に再送した時",
    ["買い手", "売り手"],
    {
      change: async (s) => {
        await leave(s);
        await botPlay.access.botPlay.expire(s.world);
      },
    },
  ],
  ["担当NPCが送った時", ["売り手"], { form: "担当NPC" }],
  [
    "買い手の担当が替わり、前の担当と後任が送った時",
    ["売り手"],
    { form: "担当NPC", change: (s) => appoint(s, s.buyer, 2), send: succeed },
  ],
  [
    "売り手の担当が替わった時",
    ["買い手"],
    { change: (s) => appoint(s, s.seller) },
  ],
  ["売り手が退会し、消去も済んだ時", ["買い手"], { erased: true }],
])(
  "世界で成立した後に止まった購入は、代価の呼び名が違っても、%s、一致する購入と同じ結果・通知・照会になる（#1912、ADR-067）",
  async (_name, told, { form = "画面", change, erased, send } = {}) => {
    const observe = async (s: Shop) => {
      if (form === "CLI") await s.connect();
      if (form === "担当NPC") await appoint(s);
      const { requestId, offerId, resend, body } = await s.interrupted(form);
      await change?.(s);
      let observed: unknown;
      const run = async () => {
        const before = await s.state(),
          known = await s.notices(),
          asked = s.asked();
        const replies = send
          ? await send(s, resend, body)
          : [await resend(), await resend()];
        expect(await s.state()).toEqual(before);
        expect(s.asked()).toBe(asked);
        expect(await s.placed(requestId)).toBeNull();
        const { rows } = await s.db.query(
          "SELECT 1 FROM bot_plan WHERE id=$1",
          [requestId],
        );
        expect(rows).toEqual([]);
        const result = (await s.result(requestId))!;
        expect(result).toMatchObject({
          state: "accepted",
          commitId: requestId,
          offerId,
        });
        expect(await s.notices()).toEqual([
          ...known,
          ...told.map(() => requestId),
        ]);
        const views = {
          買い手: await seen(s, requestId, 2, s.buyer),
          売り手: await seen(s, requestId, 0, s.seller),
          買い手の担当: await seen(s, requestId, 1, s.buyer),
          売り手の後任: await seen(s, requestId, 1, s.seller),
          第三者: await seen(s, requestId, 1, s.other),
        };
        for (const [name, { listed, trade }] of Object.entries(views)) {
          expect([name, listed.length]).toEqual([
            name,
            told.includes(name) ? 1 : 0,
          ]);
          if (told.includes(name)) expect(trade.http).toBe(200);
          else expect(trade.http).not.toBe(200);
        }
        observed = [
          ...replies.map((reply) => same(reply, requestId)),
          same(result, requestId),
          views,
        ].map((value) => {
          let text = JSON.stringify(value).replaceAll(offerId, "出品");
          for (const name of ["buyer", "seller", "other"] as const)
            text = text.replaceAll(s[name], name);
          return JSON.parse(text) as unknown;
        });
      };
      if (erased)
        await withErasure(s, async (leave) => {
          await leave(0);
          await run();
        });
      else await run();
      return observed;
    };
    const usual = await withShop(observe);
    expect(await withShop(observe, "別の呼び名")).toEqual(usual);
  },
  120000,
);

test(
  "代価の呼び名が違う購入は、止まった後の再送でも、止まらずに成立した時と同じ通知と明細が双方に届く（#1912）",
  async () =>
    withShop(async (s) => {
      const whole = await s.purchase("画面", s.offers[1]);
      expect(await whole.buy()).toMatchObject({ state: "accepted" });
      const cut = await s.interrupted();
      expect(await cut.resend()).toMatchObject({ state: "accepted" });
      for (const [user, actor] of [
        [2, s.buyer],
        [0, s.seller],
      ] as const) {
        const view = await seen(s, cut.requestId, user, actor);
        expect(view.listed).toHaveLength(1);
        expect(view).toEqual(await seen(s, whole.requestId, user, actor));
      }
    }, "別の呼び名"),
  90000,
);

test(
  "代価の呼び名が違う購入は、世界で成立していなければ今までどおり取り消し、前の版が保存した結果はそのまま返し、どちらも通知しない（#1854、#1912）",
  async () =>
    withShop(async (s) => {
      for (const later of [false, true]) {
        const open = await s.interrupted("画面", false);
        expect(await s.placed(open.requestId)).toBe(open.offerId);
        if (later) await s.nextTurn();
        const before = await s.state();
        expect(await open.resend()).toMatchObject({ state: "cancelled" });
        expect(await s.placed(open.requestId)).toBeNull();
        expect(await s.state()).toEqual(before);
      }
      const { requestId, resend } = await s.interrupted();
      const saved = {
        state: "accepted",
        commitId: requestId,
        outcome: null,
        spentSp: 0,
        dailySp: null,
        action: {
          command: "exchange",
          message: "保存済みの確定結果を回収しました",
        },
      };
      await s.db.query(
        "UPDATE bot_request SET result=$2,exchange_offer_id=NULL WHERE id=$1",
        [requestId, saved],
      );
      await s.db.query("DELETE FROM bot_plan WHERE id=$1", [requestId]);
      expect(await resend()).toMatchObject(saved);
      expect(await s.result(requestId)).toEqual(saved);
      expect(await s.notices()).toEqual([]);
    }, "別の呼び名"),
  90000,
);

test(
  "購入の申請には、結果がない間だけ出品のIDを置き、断れば消し、同じ要求で買い直せば置き直す（#1854）",
  async () =>
    withShop(async (s) => {
      const bought = await s.purchase("画面");
      let pending: unknown;
      const commit = s.store.commit.bind(s.store);
      const stop = vi.spyOn(s.store, "commit");
      stop.mockImplementationOnce(async (...args) => {
        pending = await s.placed(bought.requestId);
        return commit(...args);
      });
      expect(await bought.buy()).toMatchObject({ state: "accepted" });
      expect(pending).toBe(bought.offerId);
      expect(await s.placed(bought.requestId)).toBeNull();

      const again = await s.purchase("画面");
      const before = await s.state();
      stop.mockImplementationOnce(async () => {
        pending = await s.placed(again.requestId);
        throw new WorldConflict("在庫が変わった");
      });
      expect(await again.buy()).toMatchObject({
        http: 409,
        code: "EXCHANGE_CHANGED",
      });
      expect(pending).toBe(again.offerId);
      expect(await s.result(again.requestId)).toBeNull();
      expect(await s.placed(again.requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      stop.mockRestore();

      await s.cut(again);
      expect(await s.placed(again.requestId)).toBe(again.offerId);
      await withErasure(s, async (leave) => {
        await leave(0);
        expect(await again.resend()).toMatchObject({ state: "accepted" });
        expect(await s.placed(again.requestId)).toBeNull();
      });
    }),
  90000,
);

test(
  "処理中の購入、読めない世界の記録、運用の停止では、同じ購入の再送を断っても出品のIDを消さない（#1854）",
  async () =>
    withShop(async (s) => {
      // 世界で成立した購入の担当NPCの再送は、記録を読めなければ4xxで断る。
      await appoint(s);
      const npc = await s.interrupted("担当NPC");
      const unread = vi
        .spyOn(s.store, "receipts")
        .mockRejectedValue(new Error("世界の記録を読めない"));
      expect(await npc.resend()).toMatchObject({
        code: "TRADE_REQUEST_RESULT_REQUIRED",
      });
      unread.mockRestore();
      expect(await s.placed(npc.requestId)).toBe(npc.offerId);

      const open = await s.interrupted("担当NPC", false);
      const paused = (value: boolean) =>
        s.db.query(
          "UPDATE runtime_control SET configuration=jsonb_set(configuration,'{paused}',to_jsonb($1::boolean))",
          [value],
        );
      await paused(true);
      try {
        expect(await open.resend()).toMatchObject({ code: "MAINTENANCE" });
      } finally {
        await paused(false);
      }
      expect(await s.placed(open.requestId)).toBe(open.offerId);

      // 世界の確定の直前で待たせ、その間に同じ内容の別の送信を断る。
      const commit = s.store.commit.bind(s.store);
      let reached = () => {},
        go = () => {};
      const waiting = new Promise<void>((done) => (reached = done)),
        gate = new Promise<void>((done) => (go = done));
      vi.spyOn(s.store, "commit").mockImplementationOnce(async (...args) => {
        reached();
        await gate;
        await commit(...args);
        return broken();
      });
      const first = open.resend();
      await waiting;
      const refused = botPlay.access
        .botCommand(
          s.people[1]!.id,
          s.world,
          open.body as never,
          s.buyer,
          undefined,
          -1,
        )
        .catch((error: { code: string }) => error.code);
      // 断る側は、処理中の購入が終わるまで待つ。
      expect(
        await Promise.race([
          refused,
          new Promise((done) => setTimeout(() => done("待機"), 500)),
        ]),
      ).toBe("待機");
      go();
      expect(await first).toMatchObject({ code: "ここで切断" });
      expect(await refused).toBe("SP_QUOTE_CHANGED");
      expect(await s.placed(open.requestId)).toBe(open.offerId);
      expect(await open.resend()).toMatchObject({ state: "accepted" });
      expect(await s.placed(open.requestId)).toBeNull();
    }),
  90000,
);

test(
  "確定の直前に、同じ購入の別の再送が断られて出品のIDが消えていれば、成立させずにもう一度の再送を求める（#1854）",
  async () =>
    withShop(async (s) => {
      const p = await s.purchase("画面");
      const before = await s.state();
      const reply = await botPlay.beforeQuery(
        "SELECT result,exchange_offer_id",
        () =>
          s.db.query(
            "UPDATE bot_request SET exchange_offer_id=NULL WHERE id=$1",
            [p.requestId],
          ),
        p.buy,
      );
      expect(reply).toMatchObject({ http: 409, code: "REQUEST_IN_PROGRESS" });
      expect(await s.state()).toEqual(before);
      expect(await p.resend()).toMatchObject({ state: "accepted" });
    }),
  90000,
);

test(
  "買い手の消去では申請と出品のIDを消し、残した出品の項目は、双方が消去された成立済みの売買を超えない（#1854）",
  async () =>
    withShop(async (s) => {
      const settled = await s.purchase("画面", s.offers[1]);
      expect(await settled.buy()).toMatchObject({ state: "accepted" });
      const pending = await s.interrupted();
      expect(await s.placed(pending.requestId)).toBe(pending.offerId);
      await withErasure(s, async (leave) => {
        await leave(0);
        await leave(2);
      });
      expect(await s.result(pending.requestId)).toBeUndefined();
      expect(await s.result(settled.requestId)).toMatchObject({
        state: "accepted",
      });
      expect(await s.placed(settled.requestId)).toBeNull();
      const { rows } = await s.db.query<{ id: string; kept: Reply }>(
        `SELECT a.id,jsonb_build_object('application',to_jsonb(a),'request',to_jsonb(r)) AS kept
         FROM play_application a JOIN bot_request r ON r.id=a.id WHERE a.world_id=$1`,
        [s.world],
      );
      // 条件が同じ2つの出品なので、出品自身のIDと日時と、置き換えた利用者のIDのほかは全部同じになる。
      const kept = (id: string) => {
        const text = JSON.stringify(rows.find((row) => row.id === id)!.kept);
        for (const hidden of [
          "木の実二つで",
          "人物0",
          "人物2",
          s.people[0]!.id,
          s.people[2]!.id,
          '"exchange_offer_id":"',
        ])
          expect(text).not.toContain(hidden);
        const row = JSON.parse(text.replaceAll(id, "出品")) as {
          application: Reply;
          request: Reply;
        };
        for (const key of ["user_id", "received_at"]) {
          expect(row.request[key]).toEqual(expect.any(String));
          delete row.request[key];
        }
        for (const key of ["deadline", "at", "created_at"])
          if (key in row.application)
            row.application[key] = typeof row.application[key];
        return row;
      };
      expect(rows.map(({ id }) => id).sort()).toEqual([...s.offers].sort());
      expect(kept(pending.offerId)).toEqual(kept(settled.offerId));
      // 残った出品からは、だれも明細を読めない。
      for (const id of [pending.requestId, pending.offerId])
        for (const [user, actor] of [
          [1, s.other],
          [1, s.buyer],
          [1, s.seller],
        ] as const)
          expect(
            await botPlay.access
              .tradeReceipt(s.people[user]!.id, s.world, id, actor)
              .catch(() => undefined),
          ).toBeUndefined();
    }),
  90000,
);

test(
  "世界で成立していない購入は、売り手の消去で出品が消えれば出品のIDも消し、再送しても成立しない（#1854）",
  async () =>
    withShop(async (s) => {
      const p = await s.interrupted("画面", false);
      expect(await s.placed(p.requestId)).toBe(p.offerId);
      await withErasure(s, async (leave) => {
        await leave(0);
        expect(await offerRows(s)).toEqual([]);
        expect(await s.placed(p.requestId)).toBeNull();
        expect(await s.result(p.requestId)).toBeNull();
        const before = await s.state();
        expect(await p.resend()).toMatchObject({ http: 409 });
        expect(await s.state()).toEqual(before);
      });
    }),
  90000,
);

test(
  "途中で止まった購入に置いた出品のIDは、応答・照会・監査・ログのどれにも出さない（#1854）",
  async () =>
    withShop(async (s) => {
      const logged: string[] = [];
      for (const stream of [process.stdout, process.stderr]) {
        const write = stream.write.bind(stream);
        vi.spyOn(stream, "write").mockImplementation(((
          chunk: string | Uint8Array,
          ...rest: never[]
        ) => {
          logged.push(Buffer.from(chunk as string).toString());
          return write(chunk, ...rest);
        }) as never);
      }
      for (const level of ["log", "info", "warn", "error"] as const)
        vi.spyOn(console, level).mockImplementation((...args) => {
          logged.push(JSON.stringify(args));
        });
      const p = await s.interrupted();
      expect(await s.placed(p.requestId)).toBe(p.offerId);
      const at = Date.now();
      const query = {
        worldId: s.world,
        from: new Date(at - 82_800_000).toISOString(),
        to: new Date(at + 600_000).toISOString(),
      };
      const operate = (input: Reply) =>
        botPlay.auth.operations.execute(
          s.admin.id,
          randomUUID(),
          input as never,
          { players: botPlay.access.players, access: botPlay.access } as never,
        );
      const read = async () => {
        const replies: Record<string, unknown> = {};
        for (const [i, actor] of [
          [0, s.seller],
          [2, s.buyer],
        ] as const)
          for (const path of [
            "session",
            `session/requests/${p.requestId}`,
            `session/requests/${p.offerId}`,
            "play",
            "scene",
            "scene/records",
            "book",
            "notices",
            "belongings",
            "place/people",
          ])
            replies[`${i} ${path}`] = await s.get(
              `/${path}?actorId=${actor}`,
              s.people[i]!,
            );
        for (const id of [p.requestId, p.offerId])
          replies[`playRequests ${id}`] = await operate({
            operation: "playRequests.read",
            worldId: s.world,
            id,
          });
        for (const actorId of [s.seller, s.buyer])
          replies[`playActivity ${actorId}`] = await operate({
            operation: "playActivity.read",
            query: { ...query, actorId },
          });
        return replies;
      };
      // 出品のIDを置いた申請と、置かない旧版の形の申請で、応答が同じ。
      const shown = await read();
      const audit = JSON.stringify(await operate({ operation: "audit.list" }));
      await s.db.query(
        "UPDATE bot_request SET exchange_offer_id=NULL WHERE id=$1",
        [p.requestId],
      );
      const plain = await read();
      const steady = (replies: unknown) =>
        JSON.parse(
          JSON.stringify(replies, (key, value: unknown) =>
            /(^|[a-z])(at|At|now|remainingMs|expiresAt|lastSeen|requestId)$/.test(
              key,
            )
              ? undefined
              : value,
          ),
        ) as unknown;
      expect(steady(shown)).toEqual(steady(plain));
      expect(JSON.stringify(shown)).toContain(p.requestId);
      expect(logged.join("")).not.toBe("");
      for (const text of [JSON.stringify(shown), audit, logged.join("")])
        expect(text).not.toMatch(/exchange_?offer_?id"/i);
    }),
  90000,
);

test(
  "売り手の消去は処理中の購入の確定を待ち、消去の途中に始まった購入は出品がないと断って出品のIDを消す（#1854）",
  async () =>
    withShop(async (s) => {
      const commit = s.store.commit.bind(s.store);
      let reached = () => {},
        go = () => {};
      const arm = () => {
        const waiting = new Promise<void>((done) => (reached = done)),
          gate = new Promise<void>((done) => (go = done));
        return { waiting, gate };
      };
      const first = await s.purchase("画面"),
        late = await s.purchase("画面", s.offers[1]);
      const held = arm();
      vi.spyOn(s.store, "commit").mockImplementationOnce(async (...args) => {
        reached();
        await held.gate;
        return commit(...args);
      });
      await withWithdrawals(s, async (hide, erase) => {
        const buying = first.buy();
        await held.waiting;
        const erasing = hide(0).then(() => "消去");
        expect(
          await Promise.race([
            erasing,
            new Promise((done) => setTimeout(() => done("待機"), 500)),
          ]),
        ).toBe("待機");
        go();
        expect(await buying).toMatchObject({ state: "accepted" });
        await erasing;
        await erase(0);
        expect((await offerRows(s)).map(({ id }) => id)).toEqual([
          first.offerId,
        ]);
        expect(await s.placed(first.requestId)).toBeNull();
        expect(await late.buy()).toMatchObject({ http: 409 });
        expect(await s.placed(late.requestId)).toBeFalsy();
      });
    }),
  90000,
);

test(
  "消去が出品を閉じた後、確定する前に始まった購入は、消去と待ち合って止まらず、断って出品のIDを消す（#1854）",
  async () =>
    withShop(async (s) => {
      // 世界の記録を読む段で消去を止めるために、止まった購入を1つ用意する。
      const kept = await s.interrupted();
      const late = await s.purchase("画面", s.offers[1]);
      await withWithdrawals(s, async (_hide, erase) => {
        let reached = () => {},
          go = () => {};
        const waiting = new Promise<void>((done) => (reached = done)),
          gate = new Promise<void>((done) => (go = done));
        const session = s.store.driver.session.bind(s.store.driver);
        vi.spyOn(s.store.driver, "session").mockImplementationOnce(
          (...args) => {
            const opened = session(...args);
            const write = opened.executeWrite.bind(opened);
            opened.executeWrite = (async (...work: [never]) => {
              reached();
              await gate;
              return write(...work);
            }) as never;
            return opened;
          },
        );
        const erasing = erase(0);
        await waiting;
        const buying = late.buy();
        // 購入は申請の行を押さえ、消去が押さえた出品の行を待つ。
        await vi.waitFor(async () => {
          const { rows } = await s.db.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
             AND query LIKE 'SELECT * FROM play_application%'`,
          );
          expect(rows).toHaveLength(1);
        }, 10000);
        go();
        await erasing;
        expect(await buying).toMatchObject({ http: 409 });
        expect(await s.placed(late.requestId)).toBeNull();
        expect(await s.result(late.requestId)).toBeNull();
        expect((await offerRows(s)).map(({ id }) => id)).toEqual([
          kept.offerId,
        ]);
        expect(await kept.resend()).toMatchObject({ state: "accepted" });
      });
    }),
  90000,
);

test(
  "世界の記録を読めない間は売り手の消去が失敗して何も変えず、読めるようになれば完了する（#1854）",
  async () =>
    withShop(async (s) => {
      const p = await s.interrupted();
      await withWithdrawals(s, async (hide, erase) => {
        await hide(0);
        const rows = async () =>
          (
            await s.db.query(
              "SELECT to_jsonb(r) AS r,to_jsonb(a) AS a FROM bot_request r LEFT JOIN play_application a ON a.id=r.id WHERE r.world_id=$1 ORDER BY r.id",
              [s.world],
            )
          ).rows;
        const before = await rows();
        const unread = vi
          .spyOn(s.store.driver, "session")
          .mockImplementation(() => {
            throw new Error("世界の記録を読めない");
          });
        await expect(erase(0)).rejects.toThrow("世界の記録を読めない");
        unread.mockRestore();
        expect(await rows()).toEqual(before);
        expect(await s.placed(p.requestId)).toBe(p.offerId);
        await erase(0);
        expect((await offerRows(s)).map(({ id }) => id)).toEqual([p.offerId]);
        expect(await p.resend()).toMatchObject({ state: "accepted" });
      });
    }),
  90000,
);

test("出品のIDを置いていない旧版の購入があっても、列がない復元データでも、売り手の消去は完了する（#1854）", async () => {
  const forget = (s: Shop, id: string) =>
    s.db.query("UPDATE bot_request SET exchange_offer_id=NULL WHERE id=$1", [
      id,
    ]);
  // 担当NPCの購入は、要求のハッシュで今までどおり見分け、再送で保存する。
  await withShop(async (s) => {
    await appoint(s);
    const p = await s.interrupted("担当NPC");
    await forget(s, p.requestId);
    await withErasure(s, async (leave) => {
      await leave(0);
      expect((await offerRows(s)).map(({ id }) => id)).toEqual([p.offerId]);
      expect(await p.resend()).toMatchObject({
        state: "accepted",
        offerId: p.offerId,
      });
    });
  });
  await withShop(async (s) => {
    const p = await s.interrupted();
    await forget(s, p.requestId);
    await withErasure(s, (leave) => leave(0));
    expect(await s.result(p.requestId)).toBeNull();
  });
  await withShop(async (s) => {
    await s.interrupted();
    await s.db.query("ALTER TABLE bot_request DROP COLUMN exchange_offer_id");
    try {
      await withErasure(s, (leave) => leave(0));
    } finally {
      await s.db.query(
        `ALTER TABLE bot_request ADD COLUMN exchange_offer_id uuid;
           CREATE INDEX bot_request_exchange_offer ON bot_request(exchange_offer_id) WHERE exchange_offer_id IS NOT NULL`,
      );
    }
  });
}, 180000);
