import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { PlayerPlayCommand } from "@gestaloka/contracts";
import { readBelongings } from "@gestaloka/server/belongings";
import { createApp } from "../../apps/api/src/app.js";
import { broken, setupBotPlayFixture } from "../support/bot-play-fixture.js";
import { playerCli } from "../support/player-cli.js";

const botPlay = setupBotPlayFixture();
type Reply = Record<string, unknown>;
type Form = "画面" | "CLI";

// 0番が売り手、1番は売買に加わらない人、2番が買い手。出品は在庫か、品のない品書き。
async function shop(menu = false) {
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
    shelf = seller;
  if (menu) {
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
    const seed = await f.apply([
      create(seller, "棚"),
      create(buyer, "木の実", 9),
    ]);
    nuts = made(seed, "木の実");
    shelf = made(seed, "棚");
    const stock = await f.apply([
      { type: "locate", subjectId: shelf, text: "広場", aboutIds: [f.place] },
      create(shelf, "菓子", 9),
      { type: "grant", person: seller, storage: shelf, basis: "店" },
    ]);
    for (const requestId of offers)
      await f.send(0, {
        command: "offer",
        requestId,
        storageId: shelf,
        itemId: made(stock, "菓子"),
        count: 1,
        paymentLabel: "木の実",
        paymentCount: 2,
        text: "木の実二つで",
      });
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

  // 画面とCLIが送る形で買い、世界で成立する直前か直後に止める。
  const interrupted = async (
    form: Form = "画面",
    settled = true,
    offerId = offers[0]!,
  ) => {
    let requestId: string = randomUUID();
    let body: Reply = {},
      query = "";
    let buy: () => Promise<Reply>, resend: () => Promise<Reply>;
    if (form === "画面") {
      const selection = {
        template: "direct",
        requestId,
        evidence: [],
        picks: {},
        direct: PlayerPlayCommand.parse({
          command: "exchange",
          requestId,
          offerId,
          paymentItemId: nuts,
        }),
      };
      const preview: Reply = await post(
        `/choices?actorId=${buyer}&experiences=partial`,
        selection,
      );
      expect(preview).toMatchObject({ http: 200, ready: true });
      body = { ...selection, command: "choose", revision: preview.revision };
      query = `&expectedSp=${Number(preview.expectedSp ?? 0)}`;
      buy = resend = () => post(`?actorId=${buyer}${query}`, body);
    } else {
      buy = () =>
        cli.run(
          profile,
          ...["exchange", "--offer", offerId, "--payment", nuts, "--full-ids"],
        );
      resend = () =>
        cli.run(profile, "recover", "--request", requestId, "--full-ids");
    }
    const commit = f.store.commit.bind(f.store);
    const stop = vi
      .spyOn(f.store, "commit")
      .mockImplementationOnce(async (...args) => {
        requestId = args[2].commitId;
        if (settled) await commit(...args);
        return broken();
      });
    const before = await state();
    await buy();
    expect(stop).toHaveBeenCalledTimes(1);
    stop.mockRestore();
    expect(!!(await f.store.receipt(f.graph, requestId))).toBe(settled);
    expect(await result(requestId)).toBeNull();
    const after = await state();
    if (settled) expect(after.buyer).not.toEqual(before.buyer);
    else expect(after).toEqual(before);
    return { requestId, offerId, resend, body, query };
  };
  return {
    ...f,
    db,
    seller,
    other,
    buyer,
    offers,
    post,
    state,
    scene,
    result,
    notices,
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

async function withShop(run: (s: Shop) => Promise<void>, menu = false) {
  const s = await shop(menu);
  try {
    await run(s);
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
  options?: { form?: Form; menu?: boolean; together?: boolean },
][] = [
  ["手番が進んだ後", (s) => s.nextTurn()],
  ["手番が進んだ後（CLI）", (s) => s.nextTurn(), { form: "CLI" }],
  ["手番が進んだ後（同時に2回）", (s) => s.nextTurn(), { together: true }],
  ["手番が進んだ後（品のない品書き）", (s) => s.nextTurn(), { menu: true }],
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
  async (_name, change, { form = "画面", menu, together } = {}) =>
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
      expect(await s.state()).toEqual(before);
      // 売り手と買い手に1件ずつ。
      expect(await s.notices()).toEqual([...known, requestId, requestId]);
    }, menu),
  90000,
);

test(
  "成立して未保存の購入と同じ要求IDでも、出品・人物・利用者のどれかが違えば断り、何も保存しない（#1853）",
  async () =>
    withShop(async (s) => {
      const { requestId, resend, body, query } = await s.interrupted();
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
      expect(await s.state()).toEqual(before);
      expect(await s.notices()).toEqual(known);
      expect(await resend()).toMatchObject({ state: "accepted" });
    }),
  90000,
);

test(
  "世界で成立していない購入の再送は見積もり直し、手番が進めば断り、同じ手番なら一度だけ成立する（#1853）",
  async () =>
    withShop(async (s) => {
      const same = await s.interrupted("画面", false);
      expect(await same.resend()).toMatchObject({ state: "accepted" });
      const bought = await s.state();
      expect(bought.buyer).toEqual(["木の実×7", "菓子×1"]);
      expect(await same.resend()).toMatchObject({ state: "accepted" });
      expect(await s.state()).toEqual(bought);

      const later = await s.interrupted("画面", false);
      await s.nextTurn();
      const before = await s.state();
      expect(await later.resend()).toMatchObject({
        http: 409,
        code: "CHOICE_CHANGED",
      });
      expect(await s.result(later.requestId)).toBeNull();
      expect(await s.store.receipt(s.graph, later.requestId)).toBeUndefined();
      expect(await s.state()).toEqual(before);
    }),
  90000,
);

test(
  "世界の記録を読めない間は、成立した購入の再送を断って何も変えず、読めるようになれば同じ再送で保存する（#1853）",
  async () =>
    withShop(async (s) => {
      const { requestId, resend } = await s.interrupted();
      await s.nextTurn();
      const before = await s.state(),
        known = await s.notices();
      const unread = vi
        .spyOn(s.store, "receipts")
        .mockRejectedValue(new Error("世界の記録を読めない"));
      const commit = vi.spyOn(s.store, "commit");
      // 4xxで断ると、画面は控えた申請を消し、同じ再送を送れなくなる。
      expect(await resend()).toMatchObject({ http: 500 });
      expect(unread).toHaveBeenCalled();
      unread.mockRestore();
      expect(await s.result(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      expect(await s.notices()).toEqual(known);
      expect(await resend()).toMatchObject({ state: "accepted" });
      expect(commit).not.toHaveBeenCalled();
      expect(await s.state()).toEqual(before);
    }),
  90000,
);
