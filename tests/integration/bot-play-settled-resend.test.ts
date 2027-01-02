import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { PlayerPlayCommand } from "@gestaloka/contracts";
import { readBelongings } from "@gestaloka/server/belongings";
import { createApp } from "../../apps/api/src/app.js";
import { broken, setupBotPlayFixture } from "../support/bot-play-fixture.js";
import { playerCli } from "../support/player-cli.js";

const botPlay = setupBotPlayFixture();
type Reply = Record<string, unknown>;
type Cut = "成立の後" | "成立の前" | "確定を試みる前" | "内容の保存の前";

const places = /店の裏|倉の前/g;
const uuid = /[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g;
// IDと予約の場所の名前と、返した時点の周囲の様子を除いて、返答を比べる。CLIは結果を result に入れて返す。
const same = (reply: Reply) => {
  const outcome = { ...((reply.result ?? reply) as Reply) };
  for (const key of ["noticeMessage", "unreadNotices", "sessionsHere"])
    delete outcome[key];
  return JSON.parse(
    JSON.stringify(outcome).replaceAll(uuid, "ID").replaceAll(places, "場所"),
  ) as Reply;
};

// 0番は予約を立てる人か、売買に加わらない人。1番と2番は離れている。
async function stage(cli: boolean) {
  const { access, auth, isolated } = botPlay;
  const f = await botPlay.fixture(3),
    db = isolated.databases.postgres;
  // 売買の成立の通知は、参加した本人だと確かめられた人に届く。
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
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const terminal = cli ? await playerCli(app) : undefined;
  const profile = terminal ? join(terminal.directory, "本人.json") : "";
  const post = async (url: string, payload: object, i: number) => {
    const response = await app.inject({
      method: "POST",
      url: `/api/worlds/${f.world}/session${url}`,
      headers: { cookie: f.people[i]!.cookie, "x-gestaloka-request": "1" },
      payload,
    });
    return { http: response.statusCode, ...response.json<Reply>() } as Reply;
  };
  const rows = async (sql: string, values: unknown[]) =>
    (await db.query<Reply>(sql, values)).rows;
  const result = async (id: string) =>
    (await rows("SELECT result FROM bot_request WHERE id=$1", [id]))[0]!
      .result as Reply | null;
  const scene = async (i: number) =>
    (
      await rows(
        `SELECT s.id::text,(s.data->>'number')::int AS number,s.data->>'turn' AS turn
         FROM bot_scene p JOIN bot_session s ON s.id=p.session_id
         WHERE p.world_id=$1 AND p.actor_id=$2 AND NOT p.closed`,
        [f.world, f.actors[i]],
      )
    )[0];
  const notices = async () =>
    (
      await Promise.all(
        f.actors.map(async (actor, i) =>
          (await access.notices(f.people[i]!.id, f.world, actor)).notices.map(
            ({ text }) =>
              `${i}: ${text.replaceAll(uuid, "").replaceAll(/\d/g, "").replaceAll(places, "場所")}`,
          ),
        ),
      )
    )
      .flat()
      .sort();
  // 再送で増えたり動いたりしてはいけないもの。
  const state = async () => ({
    held: await Promise.all(
      [...f.actors, f.place].map(async (holder) =>
        (await readBelongings(f.store.context(f.graph), holder)).items
          .map((n) => `${n.label}×${n.count ?? 1}`)
          .sort(),
      ),
    ),
    scenes: await Promise.all(f.actors.map((_, i) => scene(i))),
    history: await Promise.all(
      f.actors.map((actor) => access.botPlay.history(f.world, actor)),
    ),
    spent: await rows(
      "SELECT count(*)::int AS n FROM bot_request WHERE world_id=$1 AND sp_user IS NOT NULL",
      [f.world],
    ),
    reservations: await rows(
      "SELECT id,text,requirements,missing,reward FROM bot_reservation WHERE world_id=$1 ORDER BY id",
      [f.world],
    ),
    contributions: await rows(
      "SELECT c.id FROM bot_reservation_contribution c JOIN bot_request r ON r.id=c.id WHERE r.world_id=$1 ORDER BY c.id",
      [f.world],
    ),
    placeStates: (
      await f.store
        .context(f.graph)
        .relations(f.place, "status", "out", Number.MAX_SAFE_INTEGER)
    ).length,
    quests: await rows(
      "SELECT id,data->>'phase' AS phase FROM blueprint_quest WHERE world=$1 ORDER BY id",
      [f.world],
    ),
    applications: await rows(
      "SELECT id,result->>'state' AS state FROM play_application WHERE world_id=$1 ORDER BY id",
      [f.world],
    ),
    notices: await notices(),
  });

  // 画面かCLIが送る形で申請する。最初の送信を指定の所で止め、同じ内容の再送を返す。
  const interrupted = async (
    i: number,
    direct: Reply & { command: "provide" | "receive" },
    cut: Cut = "成立の後",
  ) => {
    let requestId: string = randomUUID(),
      body: Reply = {},
      query = "";
    let first: () => Promise<Reply>, resend: () => Promise<Reply>;
    if (terminal) {
      const file = join(terminal.directory, `${requestId}.json`);
      await writeFile(file, JSON.stringify(direct));
      first = () =>
        terminal.run(
          profile,
          ...(direct.command === "provide"
            ? ["play", "--file", file]
            : [
                "receive",
                "--application",
                String(direct.applicationId),
                "--accept",
              ]),
          "--full-ids",
        );
      resend = () => terminal.run(profile, "recover", "--full-ids");
    } else {
      const selection = {
        template: "direct",
        requestId,
        evidence: [],
        picks: {},
        direct: PlayerPlayCommand.parse({ requestId, ...direct }),
      };
      const preview = await post(
        `/choices?actorId=${f.actors[i]}&experiences=partial`,
        selection,
        i,
      );
      expect(preview).toMatchObject({ http: 200, ready: true });
      body = { ...selection, command: "choose", revision: preview.revision };
      query = `&expectedSp=${Number(preview.expectedSp ?? 0)}`;
      first = resend = () => post(`?actorId=${f.actors[i]}${query}`, body, i);
    }
    let reached = "";
    if (cut === "内容の保存の前")
      await botPlay.beforeQuery(
        direct.command === "provide"
          ? "INSERT INTO reservation_mutation"
          : "UPDATE play_application SET result=$2",
        () => {
          reached = cut;
          broken();
        },
        first,
      );
    else {
      const commit = f.store.commit.bind(f.store);
      const stop =
        cut === "確定を試みる前"
          ? vi
              .spyOn(f.store, "claim")
              .mockImplementationOnce(async (_world, id) => {
                reached = id;
                return broken();
              })
          : vi
              .spyOn(f.store, "commit")
              .mockImplementationOnce(async (...args) => {
                reached = args[2].commitId;
                if (cut === "成立の後") await commit(...args);
                return broken();
              });
      await first();
      stop.mockRestore();
      expect(!!(await f.store.receipt(f.graph, reached))).toBe(
        cut === "成立の後",
      );
    }
    expect(reached).not.toBe("");
    const [row, ...others] = await rows(
      "SELECT id,result FROM bot_request WHERE world_id=$1 AND actor_id=$2 AND command=$3 AND result IS NULL ORDER BY id",
      [f.world, f.actors[i], direct.command],
    );
    expect(others).toEqual([]);
    requestId = row!.id as string;
    const settled = async () =>
      !!(
        await rows(
          "SELECT 1 FROM reservation_mutation WHERE request=$1 AND result IS NOT NULL",
          [requestId],
        )
      ).length;
    return { i, requestId, commitId: reached, body, query, resend, settled };
  };
  return {
    ...f,
    access,
    db,
    post,
    rows,
    result,
    scene,
    state,
    notices,
    interrupted,
    made: async (label: string, holder: number, count: number) =>
      (
        await f.apply([
          {
            type: "create",
            label,
            holder: f.actors[holder],
            count,
            basis: "初期設定",
          },
        ])
      ).changes.nodes.find((n) => n.text === label)!.id,
    connect: async (i: number) => {
      const linked = await terminal!.run(
        profile,
        ...["connect", "--server", terminal!.base, "--world", f.world],
      );
      const { statusCode } = await terminal!.approve(
        f.people[i]!.cookie,
        linked.userCode,
        `actor:${f.actors[i]}`,
      );
      expect(statusCode).toBe(302);
    },
    nextTurn: async (i: number) => {
      const from = (await scene(i))!;
      await f.send(i, { command: "end-turn" });
      await botPlay.giveTurn(f, i);
      expect(await scene(i)).toEqual({
        ...from,
        number: Number(from.number) + 1,
      });
    },
    leave: async (i: number) => {
      await f.send(i, { command: "finish" });
      expect(await scene(i)).toBeUndefined();
    },
    recover: () => access.botPlay.expire(f.world),
    close: async () => {
      await terminal?.close();
      await app.close();
    },
  };
}
type Stage = Awaited<ReturnType<typeof stage>>;
type Stopped = Awaited<ReturnType<Stage["interrupted"]>>;
type Direct = Reply & { command: "provide" | "receive" };

// 0番が立てた予約へ、1番が「薪」を出す。呼ぶたびに別の予約になる。
async function provisions(
  s: Stage,
  {
    label = "薪",
    need = 4,
    count = 2,
    reward = false,
  }: { label?: string; need?: number; count?: number; reward?: boolean } = {},
) {
  botPlay.mockCraft({ fits: 1 });
  const wood = await s.made("薪", 1, 9);
  const coin = reward ? await s.made("銀貨", 0, 90) : undefined;
  const open = async (name: string): Promise<Direct> => {
    const reservationId = randomUUID();
    await botPlay.giveTurn(s, 0);
    await s.send(0, {
      command: "apply",
      requestId: reservationId,
      expectedSp: 1,
      dependencies: [],
      action: {
        type: "state",
        targetId: s.place,
        text: `${name}へ薪を積む手伝いを頼む`,
        description: `${name}に薪が積まれている。`,
        ...(reward
          ? {
              growth: true,
              reward: { itemId: coin, count: 2 },
              // 次の段の要件は、出した品と呼び名が違う。
              stages: [
                {
                  outcome: { kind: "state", text: `${name}に薪が少しある。` },
                  needs: [{ label, count: need }],
                },
                {
                  outcome: {
                    kind: "state",
                    text: `${name}に薪が積まれている。`,
                  },
                  needs: [{ label: "縄", count: 3 }],
                },
              ],
            }
          : {
              minutes: 30,
              performed: "薪を積む場所を片付けた。",
              requirements: [{ label, count: need }],
            }),
      },
    });
    return {
      command: "provide",
      reservationId,
      requirement: 0,
      itemId: wood,
      count,
    };
  };
  const directs = [await open("店の裏"), await open("倉の前")];
  await botPlay.giveTurn(s, 1);
  return directs;
}
// 0番が着工した設計図の段階を、1番の提供で完成させる。
async function blueprints(s: Stage, label = "薪") {
  const wood = await s.made("薪", 1, 9);
  const template = await botPlay.auth.operations.execute(
    (await botPlay.auth.person()).id,
    randomUUID(),
    {
      operation: "blueprints.create",
      worldId: s.world,
      reason: "隔離試遊",
      template: {
        mode: "craft",
        name: "棚の製作",
        version: 1,
        authorId: s.actors[0]!,
        instructions: "薪から棚を作る",
        materials: [{ label, count: 2, usage: "consume" }],
        testerIds: [s.actors[1]!],
      },
    },
    { players: s.access.players },
  );
  botPlay.mockCraft({ valid: 1, fits: 1 });
  const directs: Direct[] = [];
  for (let n = 0; n < 2; n++) {
    await botPlay.giveTurn(s, 0);
    const { quest } = (await s.send(0, {
      command: "blueprint-propose",
      plan: {
        templateId: template.id,
        placeId: s.place,
        keeperId: s.actors[0],
        description: "薪から棚を作る",
        product: { label: "棚" },
      },
    })) as unknown as { quest: { id: string } };
    await s.send(0, { command: "blueprint-start", questId: quest.id });
    directs.push({
      command: "provide",
      reservationId: quest.id,
      requirement: 0,
      itemId: wood,
      count: 2,
    });
  }
  await botPlay.giveTurn(s, 1);
  return directs;
}
// 担当NPCの1番が、同席していない2番（buyer が0なら同席の0番）へ売買を申し出る。
async function trades(s: Stage, buyer = 2, count = 2) {
  await s.made("布", 1, 9);
  await s.made("青石", buyer, 9);
  await botPlay.setNpc(s, 1, "bot");
  const directs: Direct[] = [];
  for (let n = 0; n < count; n++) {
    await botPlay.giveTurn(s, 1);
    const { applicationId } = await s.send(1, {
      command: "offer-exchange",
      buyerId: s.actors[buyer],
      itemLabel: "布",
      count: 1,
      paymentLabel: "青石",
      paymentCount: 3,
    });
    expect(applicationId).toEqual(expect.any(String));
    directs.push({ command: "receive", applicationId, accept: true });
  }
  if (buyer === 2) await botPlay.giveTurn(s, 2);
  return directs;
}
// 1番が、同席していない2番へ品を渡す。
async function handoffs(s: Stage) {
  const cloth = await s.made("布", 1, 9);
  const directs: Direct[] = [];
  for (let n = 0; n < 2; n++) {
    await botPlay.giveTurn(s, 1);
    const reply = await s.send(1, {
      command: "apply",
      expectedSp: 0,
      dependencies: [],
      action: {
        type: "direct",
        text: "布を渡す",
        operations: [
          {
            type: "move",
            item: cloth,
            from: s.actors[1],
            to: s.actors[2],
            count: 1,
            basis: "贈り物",
          },
        ],
      },
    });
    directs.push({
      command: "receive",
      applicationId: reply.applicationId ?? reply.requestId,
      accept: true,
    });
  }
  return directs;
}

async function withStage(run: (s: Stage) => Promise<void>, cli = false) {
  const s = await stage(cli);
  try {
    await run(s);
  } finally {
    await s.close();
  }
}

const deadline = async (s: Stage, { commitId }: Stopped) => {
  await s.nextTurn(2);
  await s.db.query(
    "UPDATE play_application SET deadline='2000-01-01' WHERE id=$1",
    [commitId],
  );
  await s.recover();
  expect(
    await s.rows(
      "SELECT result->>'state' AS state FROM play_application WHERE id=$1",
      [commitId],
    ),
  ).toEqual([{ state: "accepted" }]);
};
type Case = {
  name: string;
  setup: (s: Stage) => Promise<Direct[]>;
  change?: (s: Stage, stopped: Stopped) => Promise<unknown>;
  cut?: Cut;
  cli?: boolean;
  together?: boolean;
  // 既存の回収を、再送が終わるまで止める。
  held?: boolean;
  // 既存の回収と巡回が、再送より先に予約を終わらせる。
  patrol?: boolean;
  provided?: number;
};
const cases: Case[] = [
  {
    name: "1c 同じ手番の提供",
    setup: provisions,
    change: async () => undefined,
    provided: 2,
  },
  {
    name: "1d 同じ手番の受領",
    setup: trades,
    change: async () => undefined,
  },
  { name: "1a 提供", setup: provisions, held: true, provided: 2 },
  { name: "1a 提供（CLI）", setup: provisions, cli: true, provided: 2 },
  { name: "1b 受領", setup: trades },
  { name: "1b 受領（CLI）", setup: trades, cli: true },
  { name: "1b 品の受け渡しの受領", setup: handoffs },
  {
    name: "2a 回収が要件の進みを反映した後の提供",
    setup: provisions,
    change: async (s, stopped) => {
      await s.recover();
      expect(await stopped.settled()).toBe(true);
      await s.nextTurn(1);
    },
    provided: 2,
  },
  {
    name: "2b 期限の後に回収が成立にした受領",
    setup: trades,
    change: deadline,
  },
  {
    name: "2c 場面を抜けた後の提供",
    setup: provisions,
    change: (s) => s.leave(1),
    provided: 2,
  },
  {
    name: "2d 場面を抜けた後の受領",
    setup: trades,
    change: (s) => s.leave(2),
  },
  {
    name: "2e 回収が成立させた提供",
    setup: provisions,
    cut: "成立の前",
    change: async (s, { commitId }) => {
      await s.nextTurn(1);
      expect(await s.store.receipt(s.graph, commitId)).toBeTruthy();
    },
    provided: 2,
  },
  {
    name: "3a 報酬つきの依頼の段を終える提供",
    setup: (s) => provisions(s, { need: 2, reward: true }),
    patrol: true,
  },
  {
    name: "3b 予約を終える最後の提供",
    setup: (s) => provisions(s, { need: 2 }),
    patrol: true,
  },
  {
    name: "3b 再送が予約を終える最後の提供",
    setup: (s) => provisions(s, { need: 2 }),
    held: true,
  },
  { name: "3c 設計図の段階を終える提供", setup: blueprints, held: true },
  {
    name: "3c 回収の後の、設計図の段階を終えた提供",
    setup: blueprints,
    change: async (s, stopped) => {
      await s.nextTurn(1);
      expect(stopped.commitId).not.toBe(stopped.requestId);
      expect(await stopped.settled()).toBe(true);
    },
  },
  {
    name: "3c・3d 判断モデルが合うと答えた、設計図の段階を終える提供",
    setup: (s) => blueprints(s, "焚き木"),
    held: true,
  },
  {
    name: "3c・3d 回収の後の、判断モデルが合うと答えた、設計図の段階を終えた提供",
    setup: (s) => blueprints(s, "焚き木"),
  },
  {
    name: "3d 判断モデルが合うと答えた提供",
    setup: (s) => provisions(s, { label: "焚き木" }),
    provided: 2,
  },
  { name: "4b 提供（同時に2回）", setup: provisions, together: true },
  { name: "4b 受領（同時に2回）", setup: trades, together: true },
];

test.each(cases)(
  "世界で成立した申請は、手番が進んだ後の再送でも、同じ手番での再送と同じ結果を一度だけ保存する: $name（#1859、ADR-242）",
  async ({ setup, change, cut, cli, together, held, patrol, provided }) =>
    withStage(async (s) => {
      const [one, two] = (await setup(s)) as [Direct, Direct];
      const member = one.command === "provide" ? 1 : 2;
      // 材料がそろった予約を、既存の回収と巡回が先に終わらせる。
      const finish = async () => {
        await s.recover();
        await s.access.botPlay.deliverReservations(s.world);
        expect(
          await s.rows(
            "SELECT 1 FROM bot_reservation WHERE world_id=$1 AND missing=0",
            [s.world],
          ),
        ).toEqual([]);
      };
      const added = async (work: () => Promise<unknown>) => {
        const known = await s.notices();
        await work();
        const rest = await s.notices();
        for (const text of known) rest.splice(rest.indexOf(text), 1);
        return rest;
      };
      if (cli) await s.connect(member);
      const resends = async ({ resend }: Stopped) =>
        (together
          ? await Promise.all([resend(), resend()])
          : [await resend(), await resend()]
        ).map(same);
      // 比べる元。同じ手番のうちに2回再送する（1c・1d）。
      let expected: Reply[] = [];
      const expectedNotices = await added(async () => {
        const stopped = await s.interrupted(member, one);
        if (patrol) await finish();
        expected = await resends(stopped);
        expect(await s.result(stopped.requestId)).toBeTruthy();
        await s.recover();
      });
      expect(expected[0]).not.toHaveProperty("code");
      expect(expected[0]!.state).not.toBe("cancelled");

      let stopped!: Stopped;
      const notices = await added(async () => {
        const recovery =
          held &&
          vi
            .spyOn(s.access.botPlay.blueprints, "recover")
            .mockResolvedValue(undefined);
        stopped = await s.interrupted(member, two, cut);
        await (change ?? ((at: Stage) => at.nextTurn(member)))(s, stopped);
        if (patrol) await finish();
        if (held) expect(await stopped.settled()).toBe(false);
        expect(await s.result(stopped.requestId)).toBeNull();
        // 判定を終えた申請なので、判断モデルには尋ね直さない。
        const model = botPlay.runtime.agent.model;
        const asked = vi
          .spyOn(model, "decide")
          .mockClear()
          .mockRejectedValue(new Error("判断モデルを使えない"));
        const before = await s.state(),
          done = await stopped.settled();
        const replies = await resends(stopped);
        if (together && member === 2)
          // どちらが先に保存するかは決まらないので、受領の state だけは順を問わない。
          for (const reply of replies) {
            expect(["accepted", "confirmed"]).toContain(reply.state);
            expect({ ...reply, state: "" }).toEqual({
              ...expected[0],
              state: "",
            });
          }
        // 受領は、1回目が accepted、2回目からは confirmed になる。順に比べる。
        else expect(replies).toEqual(expected);
        const after = await s.state();
        expect(asked).not.toHaveBeenCalled();
        await stopped.resend();
        expect(await s.state()).toEqual(after);
        // 手番・SP・所持品は動かない。後処理が済んでいれば、ほかの記録も動かない。
        expect([after.scenes, after.history, after.spent]).toEqual([
          before.scenes,
          before.history,
          before.spent,
        ]);
        if (done) expect(after).toEqual(before);
        if (member === 2) expect(after.held).toEqual(before.held);
        if (recovery) recovery.mockRestore();
        await s.recover();
        expect({ ...(await s.state()), notices: [] }).toEqual({
          ...after,
          notices: [],
        });
      });
      expect(await s.result(stopped.requestId)).toBeTruthy();
      expect(notices).toEqual(expectedNotices);
      if (provided)
        expect(
          await s.rows(
            `SELECT (r.requirements->0->>'provided')::int AS provided,
               (SELECT count(*)::int FROM bot_reservation_contribution WHERE reservation=r.id) AS contributions
             FROM bot_reservation r JOIN reservation_mutation m ON m.reservation=r.id WHERE m.request=$1`,
            [stopped.requestId],
          ),
        ).toEqual([{ provided, contributions: 1 }]);
      const state = await s.state();
      if (member === 2)
        expect(state.held[2]).toEqual(
          setup === handoffs ? ["布×2"] : ["布×2", "青石×3"],
        );
      if (state.quests.length)
        expect(state.held.flat().filter((text) => text === "棚×1").length).toBe(
          2,
        );
    }, cli),
  120000,
);

const kinds = [
  ["提供", provisions, 1],
  ["受領", trades, 2],
] as const;

test.each(kinds)(
  "成立して未保存の%sと同じ要求IDでも、内容・人物・利用者のどれかが違えば断り、何も保存しない（5a・5b・5c、#1859）",
  async (_name, setup, member) =>
    withStage(async (s) => {
      const [one, two] = (await setup(s)) as [Direct, Direct];
      const { requestId, resend, body, query } = await s.interrupted(
        member,
        one,
      );
      await s.nextTurn(member);
      // 本人は別の人物も、別の利用者は本人の人物も操作できるようにし、照合だけで断ることを確かめる。
      for (const [user, actor] of [
        [member, 0],
        [0, member],
      ] as const)
        await s.db.query(
          "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
          [s.people[user]!.id, s.world, s.actors[actor]],
        );
      const before = await s.state();
      const mine = `?actorId=${s.actors[member]}${query}`;
      for (const reply of [
        await s.post(
          mine,
          {
            ...body,
            direct: {
              ...(body.direct as Reply),
              ...(member === 1
                ? { count: 1 }
                : { applicationId: two.applicationId }),
            },
          },
          member,
        ),
        await s.post(`?actorId=${s.actors[0]}${query}`, body, member),
        await s.post(mine, body, 0),
      ])
        expect(reply).toMatchObject({ http: 409, code: "REQUEST_CONFLICT" });
      expect(await s.result(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      // 利用者が2人のままでは、売買の明細を読める本人だと確かめられない。
      await s.db.query(
        "DELETE FROM world_access WHERE construction_id=$1 AND subject_id=$2 AND actor_id=$3",
        [s.world, s.people[0]!.id, s.actors[member]],
      );
      expect(await resend()).toMatchObject({ http: 200 });
    }),
  120000,
);

const refused = async (s: Stage, { requestId, resend }: Stopped) => {
  const before = await s.state();
  expect(await resend()).toMatchObject({ http: 409, code: "CHOICE_CHANGED" });
  expect(await s.result(requestId)).toBeNull();
  expect(await s.state()).toEqual(before);
};

test(
  "世界で成立していない提供の再送は、手番が進めば断る（6a・6c、#1859）",
  async () =>
    withStage(async (s) => {
      const [one, two] = (await provisions(s)) as [Direct, Direct];
      const unsaved = await s.interrupted(1, one, "内容の保存の前");
      await s.nextTurn(1);
      await refused(s, unsaved);
      expect((await s.state()).held[1]).toEqual(["薪×9"]);

      // 内容を保存しただけの間は断り、既存の回収が成立させた後は保存する。
      const forget = async ({ requestId }: Stopped) => {
        await s.db.query("DELETE FROM bot_request WHERE id=$1", [requestId]);
      };
      await forget(unsaved);
      const recovery = vi
        .spyOn(s.access.botPlay.blueprints, "recover")
        .mockResolvedValue(undefined);
      const intended = await s.interrupted(1, one, "成立の前");
      await s.nextTurn(1);
      expect(await intended.settled()).toBe(false);
      await refused(s, intended);
      recovery.mockRestore();
      await s.recover();
      expect(await intended.resend()).toMatchObject({ http: 200, missing: 2 });

      // 内容を保存した後に品を手放し、既存の回収で不成立になる。
      const failed = await s.interrupted(1, two, "成立の前");
      await s.apply([{ type: "consume", id: two.itemId, count: 6 }]);
      await s.nextTurn(1);
      expect(
        await s.rows(
          "SELECT result->>'state' AS state FROM reservation_mutation WHERE request=$1",
          [failed.requestId],
        ),
      ).toEqual([{ state: "conflict" }]);
      await refused(s, failed);
    }),
  120000,
);

test(
  "世界で成立していない受領と、受領を断る申請の再送は、手番が進めば断る（6b・6d、#1859）",
  async () =>
    withStage(async (s) => {
      const [one, two] = (await trades(s)) as [Direct, Direct];
      const unsettled = await s.interrupted(2, one, "成立の前");
      await s.nextTurn(2);
      await refused(s, unsettled);
      expect((await s.state()).held[2]).toEqual(["青石×9"]);

      await s.db.query("DELETE FROM bot_request WHERE id=$1", [
        unsettled.requestId,
      ]);
      const rejecting = await s.interrupted(
        2,
        { ...two, accept: false },
        "内容の保存の前",
      );
      expect(await s.send(2, two)).toMatchObject({ state: "accepted" });
      expect((await s.state()).held[2]).toEqual(["布×1", "青石×6"]);
      await s.nextTurn(2);
      await refused(s, rejecting);
    }),
  120000,
);

test.each([...kinds, ["後処理の前の提供", provisions, 1]] as const)(
  "世界の記録を読めない間は、成立した%sの再送を断って何も変えず、読めるようになれば同じ再送で保存する（7、#1859）",
  async (name, setup, member) =>
    withStage(async (s) => {
      const [direct] = (await setup(s)) as [Direct];
      const recovery =
        name === "後処理の前の提供" &&
        vi
          .spyOn(s.access.botPlay.blueprints, "recover")
          .mockResolvedValue(undefined);
      const { requestId, resend, settled } = await s.interrupted(
        member,
        direct,
      );
      await s.nextTurn(member);
      if (recovery) expect(await settled()).toBe(false);
      const before = await s.state();
      const unread = vi.spyOn(s.store, "receipts"),
        error = new Error("世界の記録を読めない");
      // 後処理の前は、成立を確かめる最初の1回だけ読めなくても断る。
      if (recovery) unread.mockRejectedValueOnce(error);
      else unread.mockRejectedValue(error);
      const commit = vi.spyOn(s.store, "commit");
      // 4xxで断ると、画面は控えた申請を消し、同じ再送を送れなくなる。
      expect(await resend()).toMatchObject({ http: 500 });
      expect(unread).toHaveBeenCalled();
      unread.mockRestore();
      expect(await s.result(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
      expect(await resend()).toMatchObject({ http: 200 });
      expect(commit).not.toHaveBeenCalled();
      expect((await s.state()).held).toEqual(before.held);
    }),
  120000,
);

test(
  "受領者でない人の受領は、申し出が成立する前も後も、同じ断り方をする（8、#1859）",
  async () =>
    withStage(async (s) => {
      const [pending, settled] = (await trades(s)) as [Direct, Direct];
      const mine = await s.interrupted(2, settled);
      await botPlay.giveTurn(s, 0);
      // 申請を残して止まった後の再送も比べるため、要求の控えは残る。
      const attempts = [];
      for (const direct of [pending, settled]) {
        const requestId = randomUUID(),
          selection = {
            template: "direct",
            requestId,
            evidence: [],
            picks: {},
            direct: { requestId, ...direct },
          };
        const { revision } = await s.post(
          `/choices?actorId=${s.actors[0]}`,
          selection,
          0,
        );
        attempts.push(() =>
          s.post(
            `?actorId=${s.actors[0]}`,
            { ...selection, command: "choose", revision },
            0,
          ),
        );
      }
      const [before, after] = attempts as [
        () => Promise<Reply>,
        () => Promise<Reply>,
      ];
      const first = same(await before());
      expect(first).toMatchObject({ http: 409 });
      expect(same(await after())).toEqual(first);
      await s.nextTurn(0);
      const again = same(await before());
      expect(again).toMatchObject({ http: 409, code: "CHOICE_CHANGED" });
      expect(same(await after())).toEqual(again);
      expect(await mine.resend()).toMatchObject({ http: 200 });
      await s.nextTurn(0);
      expect(same(await after())).toEqual(again);
    }),
  120000,
);

test(
  "同席の相手からの受領は、回収の後の再送を断っても、品と代価を動かさない（#1859）",
  async () =>
    withStage(async (s) => {
      await s.send(0, { command: "contact", targetId: s.actors[1] });
      const [direct] = (await trades(s, 0, 1)) as [Direct];
      const { requestId, resend } = await s.interrupted(0, direct);
      await s.db.query(
        "UPDATE bot_session SET data=jsonb_set(data,'{receiving,deadline}','\"2000-01-01T00:00:00Z\"') WHERE data->'receiving'->>'id'=$1",
        [direct.applicationId],
      );
      await s.recover();
      await botPlay.giveTurn(s, 0);
      const before = await s.state();
      expect(before.held[0]).toEqual(["布×1", "青石×6"]);
      expect(await resend()).toMatchObject({ http: 409 });
      expect(await s.result(requestId)).toBeNull();
      expect(await s.state()).toEqual(before);
    }),
  120000,
);

// 設計図の段階を完成させる提供と、要件の途中までの提供。どちらも判断モデルが「合う」と答え、判定の計画が残る。
const staged = (s: Stage) => blueprints(s, "焚き木");
const partial = async (s: Stage) =>
  (await staged(s)).map((direct) => ({ ...direct, count: 1 }));
const reserved = (s: Stage) => provisions(s, { label: "焚き木" });
const withdraw = (s: Stage, { reservationId }: Direct) =>
  s.send(0, { command: "withdraw", reservationId });
const spend = (s: Stage, { itemId }: Direct) =>
  s.apply([{ type: "consume", id: itemId, count: 1 }]);
const conflict = { state: "conflict", reason: expect.any(String) as string };
const cancelled = { state: "cancelled" };
const done = { quest: { phase: "done" } };
type Actual = {
  name: string;
  setup: (s: Stage) => Promise<Direct[]>;
  cut: Cut;
  // 止まってから再送するまでの出来事。
  meanwhile?: (s: Stage, direct: Direct) => Promise<unknown>;
  recovered?: boolean;
  cli?: boolean;
  race?: "再送" | "回収";
  // 1回目の再送を、世界で成立した直後か、世界を読む所で止める。
  broken?: "成立の直後" | "読めない";
  expected: Reply;
  // 提供で減る薪、提供者の取り置き、できる棚。
  change?: [used: number, kept: number, made: number];
};
const completed: [number, number, number] = [2, 0, 1];
const actuals: Actual[] = [
  ...[false, true].map((cli) => ({
    name: `1a 段階を完成させる提供${cli ? "（CLI）" : ""}`,
    setup: staged,
    cut: "成立の前" as const,
    cli,
    expected: done,
    change: completed,
  })),
  {
    name: "1c 中止より先に完成した提供",
    setup: staged,
    cut: "成立の前",
    meanwhile: (s, { reservationId: questId }) =>
      expect(
        s.send(0, { command: "blueprint-cancel", questId }),
      ).rejects.toThrow("材料を集めている"),
    expected: done,
    change: completed,
  },
  ...[false, true].flatMap((recovered) => [
    {
      name: `1d 世界が競合した提供${recovered ? "（回収が先）" : ""}`,
      setup: staged,
      cut: "成立の前" as const,
      meanwhile: spend,
      recovered,
      expected: conflict,
    },
    {
      name: `1d 製作物の枠がない提供${recovered ? "（回収が先）" : ""}`,
      setup: staged,
      cut: "成立の前" as const,
      meanwhile: (s: Stage, { reservationId }: Direct) =>
        s.made("石" + String(reservationId), 0, 1),
      recovered,
      expected: { ...conflict, code: "INVENTORY_CAPACITY_EXCEEDED" },
    },
    {
      name: `${recovered ? "2b 回収の後" : "2a"} 予約が先に終わった提供`,
      setup: reserved,
      cut: "成立の後" as const,
      meanwhile: withdraw,
      recovered,
      expected: conflict,
    },
    {
      name: `3a 段階を完成させない提供${recovered ? "（回収が先に不成立）" : ""}`,
      setup: partial,
      cut: "成立の前" as const,
      ...(recovered && { meanwhile: spend }),
      recovered,
      expected: cancelled,
    },
    {
      name: `3a 予約への提供${recovered ? "（回収が先に不成立）" : ""}`,
      setup: reserved,
      cut: recovered ? ("確定を試みる前" as const) : ("成立の前" as const),
      ...(recovered && { meanwhile: withdraw }),
      recovered,
      expected: cancelled,
    },
  ]),
  {
    name: "2a 予約が先に終わった提供（CLI）",
    setup: reserved,
    cut: "成立の後",
    meanwhile: withdraw,
    cli: true,
    expected: conflict,
  },
  {
    name: "3b 予約が続いている提供",
    setup: reserved,
    cut: "成立の後",
    expected: { state: "accepted" },
    change: [0, 2, 0],
  },
  ...(["再送", "回収"] as const).flatMap((race) => [
    {
      name: `4 段階を完成させる提供（${race}と同時）`,
      setup: staged,
      cut: "成立の前" as const,
      race,
      expected: done,
      change: completed,
    },
    {
      name: `4 予約が先に終わった提供（${race}と同時）`,
      setup: reserved,
      cut: "成立の後" as const,
      meanwhile: withdraw,
      race,
      expected: conflict,
    },
  ]),
  {
    name: "5a 再送も成立の直後に止まった提供",
    setup: staged,
    cut: "成立の前",
    broken: "成立の直後",
    expected: done,
    change: completed,
  },
  {
    name: "5b 世界を読めない間の、段階を完成させる提供",
    setup: staged,
    cut: "成立の前",
    broken: "読めない",
    expected: done,
    change: completed,
  },
  {
    name: "5b 世界を読めない間の、予約が先に終わった提供",
    setup: reserved,
    cut: "成立の後",
    meanwhile: withdraw,
    broken: "読めない",
    expected: conflict,
  },
];

test.each(actuals)(
  "判定の計画が残る提供の再送は、同じ手番でも次の手番でも、品と予約の実際の結果を一度だけ保存する: $name（#1861、ADR-242）",
  async ({
    setup,
    cut,
    meanwhile,
    recovered,
    cli,
    race,
    broken: stop,
    expected,
    change = [0, 0, 0],
  }) =>
    withStage(async (s) => {
      const directs = await setup(s);
      if (cli) await s.connect(1);
      const counts = async ({ itemId }: Direct) => {
        const { held, notices } = await s.state();
        const count = (label: string) =>
          held
            .flat()
            .filter((text) => text.startsWith(label + "×"))
            .reduce((n, text) => n + Number(text.split("×")[1]), 0);
        const kept = await s.store.context(s.graph).reserved(itemId as string);
        return {
          values: [-count("薪"), kept, count("棚")],
          notices: notices.filter((text) => text.includes("製作が完了")).length,
        };
      };
      for (const [turn, direct] of directs.entries()) {
        botPlay.mockCraft({ valid: 1, fits: 1 });
        // 製作物を受け取る人の空きを、いつも1枠にする。
        await s.store.configureInventory(s.graph, true, {
          carrySlots: turn + 1,
        });
        const recovery = vi
          .spyOn(s.access.botPlay.blueprints, "recover")
          .mockResolvedValue(undefined);
        const before = await counts(direct);
        const { requestId, resend, settled } = await s.interrupted(
          1,
          direct,
          cut,
        );
        expect(
          await s.rows("SELECT id FROM bot_plan WHERE id=$1", [requestId]),
        ).toHaveLength(1);
        const spent = meanwhile === spend ? 1 : 0;
        await meanwhile?.(s, direct);
        if (turn) await s.nextTurn(1);
        if (recovered) {
          recovery.mockRestore();
          await s.recover();
          expect(await settled()).toBe(true);
        }
        expect(await s.result(requestId)).toBeNull();
        const asked = vi
          .spyOn(botPlay.runtime.agent.model, "decide")
          .mockClear()
          .mockRejectedValue(new Error("判断モデルを使えない"));
        const { scenes, history, spent: sp } = await s.state();
        if (stop) {
          const commit = s.store.commit.bind(s.store);
          const failing =
            stop === "読めない"
              ? vi
                  .spyOn(s.store, "receipts")
                  .mockRejectedValueOnce(new Error("世界の記録を読めない"))
              : vi
                  .spyOn(s.store, "commit")
                  .mockImplementationOnce(async (...args) => {
                    await commit(...args);
                    return broken();
                  });
          expect(await resend()).toMatchObject({ http: 500 });
          expect(failing).toHaveBeenCalled();
          failing.mockRestore();
          expect(await s.result(requestId)).toBeNull();
        }
        if (race === "回収") recovery.mockRestore();
        const [reply, other] = await Promise.all([
          resend(),
          race === "再送" ? resend() : race && s.recover(),
        ]);
        if (!cli) expect(reply).toMatchObject({ http: 200 });
        expect(same(reply)).toMatchObject(expected);
        if (race === "再送") expect(same(other!)).toEqual(same(reply));
        const saved = await s.result(requestId);
        expect(saved).toMatchObject(expected);
        // 後の回収と再送でも、結果・品・取り置き・通知は変わらない。
        recovery.mockRestore();
        await s.recover();
        expect(same(await resend())).toEqual(same(reply));
        expect(await s.result(requestId)).toEqual(saved);
        const after = await counts(direct);
        expect(after.values.map((n, i) => n - before.values[i]!)).toEqual([
          change[0] + spent,
          change[1],
          change[2],
        ]);
        expect(after.notices - before.notices).toBe(change[2] * 2);
        expect(await s.state()).toMatchObject({ scenes, history, spent: sp });
        expect(asked).not.toHaveBeenCalled();
      }
    }, cli),
  120000,
);
