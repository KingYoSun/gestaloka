import { randomUUID } from "node:crypto";
import { beforeAll, expect, test, vi } from "vitest";
import type { PlaySelection } from "@gestaloka/contracts";
import type { WorldAccess } from "@gestaloka/server/access";
import { readBelongings } from "@gestaloka/server/belongings";
import { BotPlay } from "@gestaloka/server/play";
import { derivedId } from "@gestaloka/server/world";
import {
  craftScores,
  setupBotPlayFixture,
} from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const {
  isolated,
  fixture,
  chosen,
  mockCraft,
  cutReservation,
  endTurn,
  outcomes,
} = botPlay;
let runtime: typeof botPlay.runtime, access: typeof botPlay.access;
beforeAll(() => {
  ({ runtime, access } = botPlay);
});

// 選択式の二段階の習得（#1751）。人物0が申請し、人物1も要件の行動をして報酬を受け取れる。
const learned = "布の水気を適度に絞れる。";
const wiping = "湿らせた布で石の表面を拭き、付いた砂を落とせる。";
async function stagedSkill() {
  const f = await fixture(2);
  const db = isolated.databases.postgres;
  const [me, helper] = f.actors as [string, string];
  await f.apply([
    { type: "learn", person: me, text: learned, basis: "稽古" },
    { type: "create", label: "銀貨", holder: me, count: 10, basis: "稼ぎ" },
  ]);
  const context = () => f.store.context(f.graph);
  const held = await readBelongings(context(), me);
  const [old, coin] = [held.skills[0]!.id, held.items[0]!.id];
  // fits は、行動が予約の要件に当たるか。
  const say = { fits: 1 };
  const decide = mockCraft().mockImplementation(async () => ({
    ...craftScores,
    valid: 1,
    advance0: say.fits,
    overclaim: 0.5,
  }));
  const estimate = (
    i: number,
    template: PlaySelection["template"],
    picks: Record<string, string>,
  ) => chosen(f, i, { requestId: randomUUID(), template, picks, evidence: [] });
  const submit = (
    i: number,
    command: Parameters<WorldAccess["botCommand"]>[2],
  ) =>
    access.botCommand(f.people[i]!.id, f.world, command) as Promise<
      Record<string, unknown>
    >;
  // title を省くと、名前を付けない定型の習得になる。
  const learn = (
    plan: "stages" | "now",
    title?: string,
    property = wiping,
    more: Record<string, string> = {},
  ) =>
    estimate(0, "learn", {
      subject: f.place,
      ...(title && { design: "compose", title, property }),
      plan,
      ...more,
    });
  // 要件に当たる行動。段ごとに違う状態を選ぶ。
  const act = (i: number, effect: "rest" | "ready") =>
    estimate(i, "state", { target: f.actors[i]!, effect, plan: "now" });
  // 予約を進めずに、同じ予約とは別の申請をする。
  const aside = async (command: ReturnType<typeof estimate>) => {
    say.fits = 0;
    try {
      expect(await submit(0, await command)).toMatchObject({
        outcome: { success: true },
      });
    } finally {
      say.fits = 1;
    }
  };
  const rows = async () =>
    (
      await db.query<{
        id: string;
        learning: unknown;
        stages: unknown[];
        changes: { nodes: { text: string }[] };
      }>(
        "SELECT id,learning,stages,changes FROM bot_reservation WHERE world_id=$1 ORDER BY due,id",
        [f.world],
      )
    ).rows;
  const skills = async () => {
    const edges = await context().relations(
      me,
      "has",
      "out",
      Number.MAX_SAFE_INTEGER,
    );
    const nodes = await context().nodes(
      edges.filter((e) => e.role === "skill").map((e) => e.target),
    );
    return [...nodes.values()]
      .map((n) => ("name" in n && n.name ? `${n.name}／${n.text}` : n.text))
      .sort();
  };
  const ledger = async () => ({
    sp: await Promise.all(
      f.actors.map(
        async (a) => (await access.botPlay.dailySp(f.world, a)).remaining,
      ),
    ),
    coins: await Promise.all(
      f.actors.map(
        async (a) =>
          (await readBelongings(context(), a)).items.find(
            (item) => item.label === "銀貨",
          )?.count ?? 0,
      ),
    ),
    escrow: await context().reserved(coin),
    skills: await skills(),
    rows: (await rows()).length,
    notices: (
      await db.query<{ actor_id: string; text: string }>(
        "SELECT actor_id,text FROM player_notice WHERE world_id=$1 ORDER BY created_at,id",
        [f.world],
      )
    ).rows.map(
      ({ actor_id, text }) =>
        [(f.actors as string[]).indexOf(actor_id), text] as const,
    ),
  });
  const pendings = async () =>
    (await f.send(0, { command: "search", query: { kind: "self" } }))
      .pendingStates;
  const receipts = async (id: string) => {
    const found = await f.store.receiptIds(f.graph, [
      derivedId(id + ":arrival"),
      derivedId(id + ":release"),
    ]);
    return {
      arrival: found.includes(derivedId(id + ":arrival")),
      release: found.includes(derivedId(id + ":release")),
    };
  };
  // 予約の確定か取りやめを世界へ書く直前に、work を挟む。
  const beforeCommit = (id: string, work: (n: number) => Promise<unknown>) => {
    const { store } = access.botPlay;
    const commit = store.commit.bind(store);
    let n = 0;
    return vi.spyOn(store, "commit").mockImplementation(async (...args) => {
      if (args[2].commitId === id) await work(n++);
      return commit(...args);
    });
  };
  // 別の技能に置き換えて、text の技能を失う。
  const lose = async (text: string) => {
    const skill = (await readBelongings(context(), me)).skills.find(
      (s) => s.text === text,
    )!;
    await aside(
      learn("now", "石畳掃き", "石畳の目地に沿って砂を掃き出せる。", {
        consumeSkill: skill.id,
      }),
    );
  };
  return {
    f,
    db,
    me,
    helper,
    old,
    coin,
    say,
    decide,
    submit,
    learn,
    act,
    aside,
    rows,
    skills,
    ledger,
    pendings,
    receipts,
    beforeCommit,
    lose,
  };
}
type StagedSkill = Awaited<ReturnType<typeof stagedSkill>>;
const patrolStaged = (s: StagedSkill, offset = 0) =>
  new BotPlay(runtime, () => new Date(Date.now() + offset)).deliverReservations(
    s.f.world,
  );

test.each([
  ["名前を付けた", "石拭い", "石拭い（別名）"],
  ["名前を付けない", undefined, undefined],
] as const)(
  "%s二段階の習得は、本文を最後の段まで持ち、どちらの段でも同じ内容の申請を消費の前に断る（#1751）",
  async (_, title, other) => {
    const s = await stagedSkill();
    const start = await s.learn("stages", title);
    const answer = await s.submit(0, start);
    expect(answer).toMatchObject({ outcome: { success: true }, spentSp: 1 });
    const [first] = await s.rows();
    const learning = first!.learning as { name?: string; text: string };
    if (title) expect(learning).toEqual({ name: title, text: wiping });
    else expect(learning).toEqual({ text: expect.stringContaining("広場") });
    const shown = title ? `${title}：${wiping}` : learning.text;
    expect(first!.stages).toMatchObject([
      { outcome: { kind: "skill", text: shown } },
    ]);
    const refused = async () => {
      const before = await s.ledger();
      s.decide.mockClear();
      await expect(
        s.learn("stages", other, title && wiping.normalize("NFD")),
      ).rejects.toMatchObject({ code: "CHOICE_CONFLICT" });
      expect(s.decide).not.toHaveBeenCalled();
      expect(await s.ledger()).toEqual(before);
    };
    await refused();
    // 確定済みの申請の再送は、自分の予約を理由に断らない。
    expect((await s.submit(0, start)).commitId).toBe(answer.commitId);
    await s.submit(0, await s.act(0, "rest"));
    const [last] = await s.rows();
    expect(last).toMatchObject({ learning, stages: [] });
    expect(last!.changes.nodes).toMatchObject([learning]);
    const pending = await s.pendings();
    expect(pending).toMatchObject([
      { kind: "skill", text: shown, remainingStages: 0 },
    ]);
    // 内部の記録は、申請の応答にも照会にも出さない。
    expect(JSON.stringify([answer, pending])).not.toContain('"learning"');
    await refused();
    // 名前が同じでも本文が違えば、別の技能として受け付ける。
    if (title)
      expect(
        await s.submit(
          0,
          await s.learn("stages", title, "石の重さを手で量れる。"),
        ),
      ).toMatchObject({ outcome: { success: true } });
    const final = await s.act(0, "ready");
    const done = await s.submit(0, final);
    const named = title ? `${title}／${wiping}` : learning.text;
    expect(await s.skills()).toEqual([learned, named].sort());
    const after = await s.ledger();
    expect(after.notices).toContainEqual([
      0,
      expect.stringContaining(`「${shown}」が成立しました`),
    ]);
    // 成立した後の再送は、付いた技能を重複と見なさない。
    for (const [command, result] of [
      [final, done],
      [start, answer],
    ] as const)
      expect((await s.submit(0, command)).commitId).toBe(result.commitId);
    expect(await s.ledger()).toEqual(after);
    await expect(s.learn("stages", other)).rejects.toMatchObject({
      code: "CHOICE_CONFLICT",
    });
  },
  120000,
);

test.each(["再送", "手番の精算"] as const)(
  "確定して予約の保存を待つ二段階の習得があれば、別のIDの同じ内容は断り、元の申請は%sで1件だけ予約になる（#1751）",
  async (next) => {
    const s = await stagedSkill();
    // 保存待ちになる前に見積もった、別の申請も用意する。
    const late = await s.learn("stages", "砂落とし");
    const start = await s.learn("stages", "石拭い");
    await cutReservation(s.f, "結果の保存の前", start.requestId, () =>
      s.submit(0, start),
    );
    expect(await s.rows()).toEqual([]);
    const before = await s.ledger();
    s.decide.mockClear();
    await expect(s.learn("stages", "砂落とし")).rejects.toMatchObject({
      code: "CHOICE_CONFLICT",
    });
    await expect(s.submit(0, late)).rejects.toMatchObject({
      code: "CHOICE_CONFLICT",
    });
    expect(s.decide).not.toHaveBeenCalled();
    expect(await s.ledger()).toEqual(before);
    if (next === "再送")
      expect(await s.submit(0, start)).toMatchObject({
        spentSp: 1,
        arrival: { reservationId: start.requestId },
      });
    else await endTurn(s.f);
    const made = await s.ledger();
    expect(made).toMatchObject({ rows: 1, sp: before.sp });
    expect(await s.rows()).toMatchObject([
      { id: start.requestId, learning: { name: "石拭い", text: wiping } },
    ]);
    await s.submit(0, start);
    expect(await s.ledger()).toEqual(made);
  },
  120000,
);

test("世界で確定する前に止まった二段階の習得は、別の申請の同じ内容を止めず、再送を断り、精算でSPを戻す（#1751）", async () => {
  const s = await stagedSkill();
  const before = await s.ledger();
  const stopped = await s.learn("stages", "石拭い");
  await cutReservation(s.f, "世界の確定の前", stopped.requestId, () =>
    s.submit(0, stopped),
  );
  const other = await s.learn("stages", "砂落とし");
  expect(await s.submit(0, other)).toMatchObject({
    arrival: { reservationId: other.requestId },
  });
  await expect(s.submit(0, stopped)).rejects.toMatchObject({
    code: "CHOICE_CONFLICT",
  });
  await endTurn(s.f);
  expect(await s.rows()).toMatchObject([{ id: other.requestId }]);
  expect((await s.ledger()).sp[0]).toBe(before.sp[0]! - 1);
}, 120000);

// 本人の申請は1件ずつ処理するので、受付の後に増えた記録は、試験用の操作で判定の間に置く。
test.each(["予約", "技能"] as const)(
  "二段階の習得を受け付けた後に同じ内容の%sが増えれば、確定の直前で断り、SPを使わない（#1751）",
  async (added) => {
    const s = await stagedSkill();
    if (added === "予約") {
      await s.submit(0, await s.learn("stages", "石拭い"));
      await s.db.query(
        "UPDATE bot_reservation SET learning=NULL WHERE world_id=$1",
        [s.f.world],
      );
    }
    const late = await s.learn("stages", "砂落とし");
    const before = await s.ledger();
    let ran = false;
    s.decide.mockImplementation(async () => {
      // 見積もり直しではなく、受け付けた後の判定の間に挟む。
      const { rowCount } = await s.db.query(
        "SELECT 1 FROM bot_request WHERE id=$1",
        [late.requestId],
      );
      if (rowCount && !ran) {
        ran = true;
        if (added === "予約")
          await s.db.query(
            "UPDATE bot_reservation SET learning=$2 WHERE world_id=$1",
            [s.f.world, { text: wiping }],
          );
        else
          await s.f.apply([
            { type: "learn", person: s.me, text: wiping, basis: "稽古" },
          ]);
      }
      return { ...craftScores, valid: 1, overclaim: 0.5 };
    });
    await expect(s.submit(0, late)).rejects.toMatchObject({
      code: "CHOICE_CONFLICT",
    });
    expect(ran).toBe(true);
    const after = await s.ledger();
    expect(after).toMatchObject({ sp: before.sp, rows: before.rows });
    expect(await s.f.store.receiptIds(s.f.graph, [late.requestId])).toEqual([]);
  },
  120000,
);

test.each([
  ["報酬なし", 1],
  ["報酬なし", 2],
  ["未払いあり", 1],
  ["未払いあり", 2],
  ["全額支払済み", 2],
] as const)(
  "%sの習得の%i段目で同じ内容を今すぐ習得すると成立せず、通知の保存に失敗して重複が消えた後の再送でも、元の技能を残す（#1751）",
  async (reward, stage) => {
    const s = await stagedSkill();
    const start = await s.learn("stages", "石拭い", wiping, {
      consumeSkill: s.old,
      ...(reward !== "報酬なし" && { reward: s.coin, rewardCount: "2" }),
    });
    expect(await s.submit(0, start)).toMatchObject({
      outcome: { success: true },
    });
    const id =
      stage === 1 ? start.requestId : derivedId(start.requestId + ":next");
    // 報酬は人物1の行動にだけ払う。
    const paid = reward === "報酬なし" ? 0 : stage - 1;
    if (stage === 2)
      await s.submit(paid ? 1 : 0, await s.act(paid ? 1 : 0, "rest"));
    // 予約中を理由に止めず、すぐに身に付く。
    await s.aside(s.learn("now", "手早い石拭い"));
    const doer = reward === "全額支払済み" ? 1 : 0;
    const action = await s.act(doer, stage === 1 ? "rest" : "ready");
    const { applications } = access.botPlay as unknown as {
      applications: { notice: (...args: unknown[]) => Promise<unknown> };
    };
    const notice = vi
      .spyOn(applications, "notice")
      .mockRejectedValueOnce(new Error("保存できない"));
    await expect(s.submit(doer, action)).rejects.toThrow();
    notice.mockRestore();
    // 取り置きがなくても、取りやめだけを世界で確定する。
    expect(await s.receipts(id)).toEqual({ arrival: false, release: true });
    expect((await outcomes(s.f, "open")).effects).toMatchObject({
      state: { releaseOnly: { count: 1 } },
    });
    await s.lose(wiping);
    const broken = await s.ledger();
    const again = await s.submit(doer, action);
    const settled = await s.ledger();
    expect(settled).toMatchObject({
      sp: broken.sp,
      escrow: 0,
      rows: 0,
      coins: {
        報酬なし: [10, 0],
        未払いあり: stage === 1 ? [10, 0] : [8, 2],
        全額支払済み: [6, 4],
      }[reward],
      skills: [learned, "石畳掃き／石畳の目地に沿って砂を掃き出せる。"].sort(),
    });
    expect(
      settled.notices.filter(([, text]) =>
        String(text).includes("成立しませんでした"),
      ),
    ).toHaveLength(1);
    // 再々送、巡回、元の申請の再送でも、記録は1つも動かない。
    expect((await s.submit(doer, action)).commitId).toBe(again.commitId);
    await patrolStaged(s, 8 * 86400000);
    await s.submit(0, start);
    expect(await s.ledger()).toEqual(settled);
    expect(await s.receipts(id)).toEqual({ arrival: false, release: true });
  },
  120000,
);

test.each([
  ["関係のない品を1回受け取る", 1, "成立"],
  ["関係のない品を受け取り続ける", Infinity, "持ち越し"],
  ["同じ内容を今すぐ習得する", 0, "不成立"],
] as const)(
  "習得済みかを確かめてから成立を確定するまでに、%s（%d回）と、予約は%sになる（#1751）",
  async (_, gifts, result) => {
    const s = await stagedSkill();
    const start = await s.learn("stages", "石拭い", wiping, {
      consumeSkill: s.old,
    });
    await s.submit(0, start);
    await s.submit(0, await s.act(0, "rest"));
    const id = derivedId(start.requestId + ":next");
    const action = await s.act(0, "ready");
    const spy = s.beforeCommit(derivedId(id + ":arrival"), async (n) => {
      if (n < gifts)
        await s.f.apply([
          { type: "create", label: `小石${n}`, holder: s.me, basis: "拾った" },
        ]);
      else if (!gifts && !n)
        await s.f.apply([
          { type: "learn", person: s.me, text: wiping, basis: "稽古" },
        ]);
    });
    // 行動は確定済みなので、予約がどうなっても結果とSPは残る。
    expect(await s.submit(0, action)).toMatchObject({
      outcome: { success: true },
      spentSp: 1,
    });
    spy.mockRestore();
    const named = `石拭い／${wiping}`;
    if (result === "持ち越し") {
      expect(await s.skills()).toEqual([learned]);
      expect(await s.rows()).toMatchObject([{ id }]);
      expect(await s.receipts(id)).toEqual({ arrival: false, release: false });
      await patrolStaged(s);
    }
    expect(await s.rows()).toEqual([]);
    expect(await s.skills()).toEqual(
      result === "不成立" ? [learned, wiping].sort() : [named],
    );
    expect(await s.receipts(id)).toEqual({
      arrival: result !== "不成立",
      release: result === "不成立",
    });
  },
  120000,
);

test.each(["消える", "残る"] as const)(
  "重複を見つけてから取りやめを確定するまでに所持が変わり、重複が%s場合も、今の技能で決める（#1751）",
  async (duplicate) => {
    const s = await stagedSkill();
    const start = await s.learn("stages", "石拭い");
    await s.submit(0, start);
    await s.aside(s.learn("now", "手早い石拭い"));
    const twin = (
      await readBelongings(s.f.store.context(s.f.graph), s.me)
    ).skills.find((skill) => skill.text === wiping)!.id;
    const id = start.requestId;
    const action = await s.act(0, "rest");
    const spy = s.beforeCommit(derivedId(id + ":release"), async (n) => {
      if (n) return;
      await s.f.apply([
        duplicate === "消える"
          ? {
              type: "learn",
              person: s.me,
              text: "石畳の掃き方。",
              basis: "稽古",
              consumeSkillIds: [twin],
            }
          : { type: "create", label: "小石", holder: s.me, basis: "拾った" },
      ]);
    });
    await s.submit(0, action);
    spy.mockRestore();
    expect(await s.receipts(id)).toEqual({
      arrival: duplicate === "消える",
      release: duplicate === "残る",
    });
    expect(await s.rows()).toMatchObject(
      duplicate === "消える"
        ? [{ learning: { text: wiping }, stages: [] }]
        : [],
    );
    expect(await s.skills()).toContain(learned);
  },
  120000,
);

// 人物1の最後の行動だけが残る、報酬付きの二段階の習得。
async function lastStage(s: StagedSkill, title?: string) {
  const start = await s.learn("stages", title, wiping, {
    reward: s.coin,
    rewardCount: "2",
  });
  await s.submit(0, start);
  await s.submit(1, await s.act(1, "rest"));
  const [row] = await s.rows();
  const { text } = row!.learning as { text: string };
  const last = await s.act(1, "ready");
  // この後に見積もる「今すぐ」の習得は、予約の要件に当てない。
  s.say.fits = 0;
  return {
    start,
    last,
    text,
    named: title ? `${title}／${text}` : text,
  };
}
// command を受け付けた後の判定の間に、work を1回だけ挟む。fits は、それぞれの行動が予約の要件に当たるか。
async function during<T>(
  s: StagedSkill,
  i: number,
  command: Awaited<ReturnType<StagedSkill["learn"]>>,
  fits: { command: number; work: number },
  work: () => Promise<T>,
) {
  let inner: T | undefined;
  let state: "前" | "途中" | "後" = "前";
  s.decide.mockImplementation(async () => {
    if (
      state === "前" &&
      (
        await s.db.query("SELECT 1 FROM bot_request WHERE id=$1", [
          command.requestId,
        ])
      ).rowCount
    ) {
      state = "途中";
      inner = await work();
      state = "後";
    }
    return {
      ...craftScores,
      valid: 1,
      advance0: state === "途中" ? fits.work : fits.command,
      overclaim: 0.5,
    };
  });
  const [outer] = await Promise.allSettled([s.submit(i, command)]);
  expect(state).toBe("後");
  return { outer, inner: inner! };
}

test.each([
  ["名前を付けた", "石拭い", true],
  ["名前を付けた", "石拭い", false],
  ["名前を付けない", undefined, true],
  ["名前を付けない", undefined, false],
] as const)(
  "%s予約（%s）が「今すぐ」の判定中に成立すれば、「今すぐ」は元の技能を失う指定（%s）でも、SPと技能を使わずに断る（#1751）",
  async (_, title, losing) => {
    const s = await stagedSkill();
    const { start, last, text, named } = await lastStage(s, title);
    const now = await s.learn(
      "now",
      "手早い石拭い",
      text,
      losing ? { consumeSkill: s.old } : {},
    );
    const before = await s.ledger();
    const { outer, inner } = await during(
      s,
      0,
      now,
      { command: 0, work: 1 },
      () => s.submit(1, last),
    );
    expect(outer).toMatchObject({
      status: "rejected",
      reason: { code: "CHOICE_CONFLICT" },
    });
    // 先に成立した予約と、人物1へ払った報酬はそのまま残る。
    const after = await s.ledger();
    expect(after).toMatchObject({
      sp: [before.sp[0], before.sp[1]! - 1],
      coins: [6, 4],
      escrow: 0,
      skills: [learned, named].sort(),
      rows: 0,
    });
    expect(await s.f.store.receiptIds(s.f.graph, [now.requestId])).toEqual([]);
    await expect(s.submit(0, now)).rejects.toMatchObject({
      code: "CHOICE_CONFLICT",
    });
    expect((await s.submit(1, last)).commitId).toBe(inner.commitId);
    await s.submit(0, start);
    expect(await s.ledger()).toEqual(after);
  },
  120000,
);

test("最後の行動の判定中に「今すぐ」の習得が先に確定すれば、「今すぐ」が残り、予約は成立しない（#1751）", async () => {
  const s = await stagedSkill();
  const { start, last } = await lastStage(s, "石拭い");
  const now = await s.learn("now", "手早い石拭い", wiping, {
    consumeSkill: s.old,
  });
  const { outer, inner } = await during(
    s,
    1,
    last,
    { command: 1, work: 0 },
    () => s.submit(0, now),
  );
  expect(outer).toMatchObject({
    status: "fulfilled",
    value: { outcome: { success: true } },
  });
  expect(inner).toMatchObject({ outcome: { success: true }, spentSp: 1 });
  const after = await s.ledger();
  expect(after).toMatchObject({
    skills: [`手早い石拭い／${wiping}`],
    escrow: 0,
    rows: 0,
  });
  expect(await s.receipts(derivedId(start.requestId + ":next"))).toEqual({
    arrival: false,
    release: true,
  });
  expect((await s.submit(0, now)).commitId).toBe(inner.commitId);
  await s.submit(1, last);
  await s.submit(0, start);
  expect(await s.ledger()).toEqual(after);
}, 120000);

test("「今すぐ」の判定中に、名前が同じで本文の違う予約が成立しても、両方を習得する（#1751）", async () => {
  const s = await stagedSkill();
  const { last, named } = await lastStage(s, "石拭い");
  const other = "石の重さを手で量れる。";
  const now = await s.learn("now", "石拭い", other, { consumeSkill: s.old });
  const { outer } = await during(s, 0, now, { command: 0, work: 1 }, () =>
    s.submit(1, last),
  );
  expect(outer).toMatchObject({
    status: "fulfilled",
    value: { outcome: { success: true }, spentSp: 1 },
  });
  const after = await s.ledger();
  expect(after.skills).toEqual([named, `石拭い／${other}`].sort());
  await s.submit(0, now);
  expect(await s.ledger()).toEqual(after);
}, 120000);

// 「今すぐ」が習得済みの照合を通り、世界へ書く直前に、予約の側を動かす。
test("「今すぐ」が照合を通ってから確定するまでに巡回で予約が成立すれば、「今すぐ」は何も使わずに止まる（#1751）", async () => {
  const s = await stagedSkill();
  const { start, last, named } = await lastStage(s, "石拭い");
  const id = derivedId(start.requestId + ":next");
  // 巡回は世界のロックを取らない。確定のたびに所持を変え、最後の段の成立を巡回へ持ち越させる。
  const carried = s.beforeCommit(derivedId(id + ":arrival"), (n) =>
    s.f.apply([
      { type: "create", label: `小石${n}`, holder: s.me, basis: "拾った" },
    ]),
  );
  s.say.fits = 1;
  await s.submit(1, last);
  s.say.fits = 0;
  carried.mockRestore();
  expect(await s.rows()).toMatchObject([{ id }]);
  const now = await s.learn("now", "手早い石拭い", wiping, {
    consumeSkill: s.old,
  });
  const before = await s.ledger();
  let patrolled = false;
  const spy = s.beforeCommit(now.requestId, async () => {
    if (patrolled) return;
    patrolled = true;
    await patrolStaged(s);
    expect(await s.receipts(id)).toEqual({ arrival: true, release: false });
  });
  await expect(s.submit(0, now)).rejects.toMatchObject({
    code: "WORLD_CHANGED",
  });
  spy.mockRestore();
  expect(patrolled).toBe(true);
  expect(await s.f.store.receiptIds(s.f.graph, [now.requestId])).toEqual([]);
  const after = await s.ledger();
  expect(after).toMatchObject({
    sp: before.sp,
    coins: [6, 4],
    skills: [learned, named].sort(),
    rows: 0,
  });
  await expect(s.submit(0, now)).rejects.toMatchObject({
    code: "CHOICE_CONFLICT",
  });
  expect(await s.ledger()).toEqual(after);
}, 120000);

test("「今すぐ」が照合を通ってから確定するまでに届いた最後の行動は、世界のロックを待ち、予約は成立しない（#1751）", async () => {
  const s = await stagedSkill();
  const { start, last } = await lastStage(s, "石拭い");
  const now = await s.learn("now", "手早い石拭い", wiping, {
    consumeSkill: s.old,
  });
  let other: Promise<Record<string, unknown>> | undefined;
  const spy = s.beforeCommit(now.requestId, async () => {
    s.say.fits = 1;
    other = s.submit(1, last);
    await vi.waitFor(
      async () =>
        expect(
          (
            await s.db.query(
              "SELECT 1 FROM pg_locks,hashtextextended($1,225) AS key WHERE locktype='advisory' AND NOT granted AND classid::bigint=(key>>32)&4294967295 AND objid::bigint=key&4294967295",
              [s.f.world],
            )
          ).rowCount,
        ).toBeGreaterThan(0),
      { timeout: 20000, interval: 50 },
    );
  });
  expect(await s.submit(0, now)).toMatchObject({
    outcome: { success: true },
    spentSp: 1,
  });
  spy.mockRestore();
  expect(await other!).toMatchObject({ outcome: { success: true } });
  expect(await s.skills()).toEqual([`手早い石拭い／${wiping}`]);
  expect(await s.rows()).toEqual([]);
  expect(await s.receipts(derivedId(start.requestId + ":next"))).toEqual({
    arrival: false,
    release: true,
  });
}, 120000);

test("判定を終え、世界で確定する前に止まった「今すぐ」は、その間に予約が成立すれば再送を断り、精算でSPを戻す（#1751）", async () => {
  const s = await stagedSkill();
  const { last, named } = await lastStage(s, "石拭い");
  const now = await s.learn("now", "手早い石拭い", wiping, {
    consumeSkill: s.old,
  });
  const before = await s.ledger();
  await cutReservation(s.f, "世界の確定の前", now.requestId, () =>
    s.submit(0, now),
  );
  s.say.fits = 1;
  await s.submit(1, last);
  await expect(s.submit(0, now)).rejects.toMatchObject({
    code: "CHOICE_CONFLICT",
  });
  await endTurn(s.f);
  expect(await s.f.store.receiptIds(s.f.graph, [now.requestId])).toEqual([]);
  const after = await s.ledger();
  expect(after).toMatchObject({
    coins: [6, 4],
    skills: [learned, named].sort(),
    rows: 0,
  });
  expect(after.sp[0]).toBe(before.sp[0]);
}, 120000);

test("世界で確定した「今すぐ」の習得は、結果の保存に失敗しても、再送で断らずに同じ結果を返す（#1751）", async () => {
  const s = await stagedSkill();
  const now = await s.learn("now", "石拭い", wiping, { consumeSkill: s.old });
  const before = await s.ledger();
  await cutReservation(s.f, "結果の保存の前", now.requestId, () =>
    s.submit(0, now),
  );
  expect(await s.skills()).toEqual([`石拭い／${wiping}`]);
  const done = await s.submit(0, now);
  expect(done).toMatchObject({ outcome: { success: true }, spentSp: 1 });
  const after = await s.ledger();
  expect(after).toMatchObject({
    sp: [before.sp[0]! - 1, before.sp[1]],
    skills: [`石拭い／${wiping}`],
  });
  expect((await s.submit(0, now)).commitId).toBe(done.commitId);
  expect(await s.ledger()).toEqual(after);
}, 120000);

test("列を足す前に立てた二段階の習得は書き換えず、同じ本文の技能があっても、これまでどおり1文の技能で成立する（#1751）", async () => {
  const s = await stagedSkill();
  await s.submit(0, await s.learn("stages", "石拭い"));
  await s.db.query(
    "UPDATE bot_reservation SET learning=NULL WHERE world_id=$1",
    [s.f.world],
  );
  // 以前の予約は、同じ内容の申請を止める理由にしない。
  expect(await s.submit(0, await s.learn("now", "手早い石拭い"))).toMatchObject(
    {
      outcome: { success: true },
    },
  );
  await s.submit(0, await s.act(0, "ready"));
  expect(await s.rows()).toEqual([]);
  expect(await s.skills()).toEqual(
    [learned, `手早い石拭い／${wiping}`, `石拭い：${wiping}`].sort(),
  );
});
