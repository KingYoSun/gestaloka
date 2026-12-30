import { randomUUID } from "node:crypto";
import { beforeAll, expect, test, vi } from "vitest";
import type { Change, ItemUse, WorldEdge } from "@gestaloka/contracts";
import { readBelongings } from "@gestaloka/server/belongings";
import { derivedId, WorldContext } from "@gestaloka/server/world";
import type { PoolClient } from "pg";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import {
  answer,
  craftScores,
  mark,
  setupBotPlayFixture,
} from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const {
  isolated,
  fixture,
  chosen,
  selfStateFixture,
  giveTurn,
  mockCraft,
  beforeQuery,
} = botPlay;
let access: typeof botPlay.access;
beforeAll(() => {
  access = botPlay.access;
});

test("選択式の手当て・終了で同席者・品・現在地の状態を選べ、相手の状態は承認の後に変わる", async () => {
  const { f, actor, peer, user, changes, commit, add, ctx } =
    await selfStateFixture();
  const wounds = Array.from(
    { length: 3 },
    () => add(peer, actor, "腕に切り傷があり、血がにじんでいる。").id,
  );
  const burn = add(peer, actor, "指先に火傷を負っている。").id;
  const bruise = add(peer, actor, "すねに青あざがある。").id;
  const cuts = ["膝を擦りむいている。", "肩を打って痛む。"].map(
    (text) => add(actor, peer, text).id,
  );
  const secret = add(peer, peer, "人に言えない約束を抱えている。");
  Object.assign(
    changes.nodes.find((n) => n.id === secret.target)!,
    {
      viewers: [peer],
    },
  );
  const dust = add(f.place, actor, "床一面に砂がまかれている。");
  const made = await f.apply([
    { type: "create", label: "木の椀", holder: actor, basis: "手作り" },
    { type: "learn", person: actor, text: "止血の手順", basis: "練習" },
  ]);
  const bowl = made.changes.nodes.find((n) => n.text === "木の椀")!.id;
  const skill = made.changes.edges.find((e) => e.role === "skill")!.target;
  const crack = add(bowl, actor, "縁が欠けている。");
  await commit(changes);
  await f.send(0, { command: "contact", targetId: peer });
  await giveTurn(f, 0);
  const decide = mockCraft();
  const send = async (template: string, picks: Record<string, string>) =>
    access.botCommand(
      user,
      f.world,
      await chosen(f, 0, {
        requestId: randomUUID(),
        template,
        picks,
        evidence: [skill],
      }),
    );
  // 候補に出すのは、申請者が読める状態だけ。同じ文の状態も1件ずつ選べる。
  const { fields } = await access.botChoices(user, f.world, {
    requestId: randomUUID(),
    template: "treat",
    picks: { target: peer },
    evidence: [],
  });
  const options = fields.find((x) => x.slot === "state")!.options;
  expect(options.map((o) => o.id).sort()).toEqual(
    [...wounds, burn, bruise].sort(),
  );
  const wound = wounds[0]!;
  const ended = async (id: string) =>
    (await ctx().edge(id))!.period.until !== undefined;
  const offer = await send("treat", {
    target: peer,
    state: wound,
    state2: burn,
  });
  expect(offer).toMatchObject({ state: "receiving", spentSp: 1 });
  expect(await ended(wound)).toBe(false);
  await f.send(1, {
    command: "receive",
    applicationId: offer.applicationId,
    accept: true,
  });
  // 残る状態を書かなければ、手当てした相手に新しい状態は付かない。
  expect(
    (await ctx().relations(peer, "status", "out", Date.now())).flatMap((e) =>
      e.stateOrigin?.actorId === actor ? [e.id] : [],
    ),
  ).toEqual([bruise]);
  // 続けて選んだ傷と、重なった同じ文の傷は1回の手当てで一緒に終わり、選ばなかった傷は残る。
  expect(await Promise.all([...wounds, burn, bruise].map(ended))).toEqual([
    true,
    true,
    true,
    true,
    false,
  ]);
  // 本人の文の違う傷も、残る状態を1件だけにして1回で終えられる。
  await giveTurn(f, 0);
  expect(
    await send("treat", {
      state: cuts[0]!,
      state2: cuts[1]!,
      design: "compose",
      property: "膝と肩に包帯が巻かれている。",
    }),
  ).toMatchObject({
    state: "accepted",
    outcome: { success: true },
    spentSp: 1,
  });
  expect(await Promise.all(cuts.map(ended))).toEqual([true, true]);
  expect(
    (await ctx().relations(actor, "status", "out", Date.now())).filter(
      (e) => e.stateOrigin?.actorId === actor,
    ),
  ).toHaveLength(1);
  for (const [template, target, state] of [
    ["end", f.place, dust.id],
    ["replace", bowl, crack.id],
  ] as const) {
    await giveTurn(f, 0);
    decide.mockClear();
    const result = await send(template, { target, state });
    expect(result).toMatchObject({
      state: "accepted",
      outcome: { success: true },
      spentSp: 1,
    });
    expect(await ended(state)).toBe(true);
    const asked = decide.mock.calls.map(([, , , qs]) => qs);
    // 自分の意思でやめられるかは、本人の状態だけに尋ねる。
    expect(asked.some((qs) => qs.waive)).toBe(false);
    expect(
      decide.mock.calls.find(([, , , qs]) => qs.stateConflict)![2],
    ).toMatchObject({ basis: [{ kind: "skill" }] });
  }
  const left = (await ctx().relations(bowl, "status", "out", Date.now()))
    .filter((e) => e.role === "content")
    .map((e) => e.id);
  expect(left).toHaveLength(1);
});

test("手当てに使う品は成功したときだけ減り、状態の照合には使用効果を除いた記録を渡す", async () => {
  const { f, actor, peer, user, changes, commit, add, ctx } =
    await selfStateFixture();
  const wound = add(actor, peer, "腕に切り傷がある。");
  const burn = add(actor, peer, "指に軽い火傷がある。");
  await commit(changes);
  const effect = "肌がしっとりしている。";
  const salve = (
    await f.apply([
      {
        type: "create",
        label: "軟膏",
        count: 3,
        holder: actor,
        basis: "手作り",
        use: {
          satisfies: [],
          restore: {},
          buff: { text: effect, turns: 3 },
          leaves: "空の小瓶",
        },
      },
    ])
  ).changes.nodes.find((n) => n.text === "軟膏")!.id;
  const decide = mockCraft();
  const dice = vi.mocked(diceRuntime.rollDice);
  const property = "傷口がふさがりかけている。";
  const method = "傷口に塗って布で巻く";
  const send = async (rolled: number, state: string, quantity: string) => {
    dice.mockReturnValue(rolled);
    const request = await chosen(f, 0, {
      requestId: randomUUID(),
      template: "treat",
      picks: {
        state,
        design: "compose",
        property,
        method,
        material: salve,
        quantity,
      },
      evidence: [],
    });
    const result = await access.botCommand(user, f.world, request);
    // 再送しても、もう一度減らない。
    expect((await access.botCommand(user, f.world, request)).outcome).toEqual(
      result.outcome,
    );
    return result;
  };
  const done = await send(3, wound.id, "2");
  expect(done).toMatchObject({ outcome: { success: true }, spentSp: 1 });
  expect(await ctx().node(salve)).toMatchObject({ count: 1 });
  expect((await ctx().edge(wound.id))!.period.until).toBeDefined();
  // 減った品と残った品を、行動の応答で本人に知らせる。
  expect(done.action).toMatchObject({
    message: expect.stringContaining(
      "「軟膏」を2個使いました。残りは1個です。「空の小瓶」が残りました。",
    ),
  });
  const texts = await ctx().nodes(
    (await ctx().relations(actor, "status", "out", Date.now())).map(
      (e) => e.target,
    ),
  );
  const states = [...texts.values()].map((n) => n.text);
  expect(states).toContain(property);
  expect(states.some((text) => text.includes(method))).toBe(false);
  const asked = decide.mock.calls.find(([, , , qs]) => qs.stateConflict)![2];
  expect(asked).toMatchObject({
    text: expect.stringContaining(
      `「${method}」という方法を試す。「軟膏」を2個使い切る。`,
    ),
    effects: [{ states: [{ text: property }], endStateIds: [wound.id] }],
    declaredMaterials: [{ id: salve, count: 2, label: "軟膏" }],
  });
  const { basis } = asked as { basis: { text: string }[] };
  expect(basis).toHaveLength(1);
  expect(basis[0]!.text).toContain("軟膏");
  expect(basis[0]!.text).not.toContain(effect);
  // 加点の照合では、使用効果も読む。
  expect(
    decide.mock.calls.some(
      ([, , state, qs]) =>
        !qs.stateConflict && JSON.stringify(state).includes(effect),
    ),
  ).toBe(true);
  expect(await send(18, burn.id, "1")).toMatchObject({
    outcome: { success: false },
  });
  expect(await ctx().node(salve)).toMatchObject({ count: 1 });
});

const multipleTreatmentNote = "対象を増やすほど成功しにくくなります";
const washUse = { satisfies: [], leaves: "空の小瓶" } satisfies ItemUse;

test.each([
  { name: "材料なし", materials: false },
  { name: "材料あり", materials: true },
])("出現個体1体の手当て・置き換え・終了 ($name)", async ({ materials }) => {
  const f = await fixture(1);
  const actor = f.actors[0]!;
  const ctx = () => f.store.context(f.graph);
  const source = randomUUID();
  const guest = derivedId(source + ":manual:0");
  mockCraft();
  await f.send(0, {
    command: "say",
    requestId: source,
    text: "獣が岩陰から出てくる。",
    instantNpcs: ["獣"],
  });
  const create = { type: "create" as const, holder: actor, basis: "試験用" };
  const stocked = materials
    ? (
        await f.apply([
          { ...create, label: "洗い薬", count: 3, use: washUse },
          { ...create, label: "空の小瓶", count: 2 },
          { ...create, label: "湿布", count: 1 },
          {
            ...create,
            label: "塗り薬",
            use: { satisfies: [], leaves: "空の容器" } satisfies ItemUse,
          },
        ])
      ).changes.nodes
    : [];
  const stock = (label: string) => stocked.find((n) => n.text === label)!.id;
  const inventory = async () => {
    const counts: Record<string, number> = {};
    for (const { label, count } of (await readBelongings(ctx(), actor)).items)
      counts[label] = (counts[label] ?? 0) + (count ?? 1);
    return counts;
  };
  const attempt = async (
    template: string,
    picks: Record<string, string>,
    property?: string,
  ) => {
    await giveTurn(f, 0);
    const request = await chosen(f, 0, {
      requestId: randomUUID(),
      template,
      picks: {
        target: guest,
        ...picks,
        ...(property && { design: "compose", property }),
      },
      evidence: [],
    });
    const send = () => access.botCommand(f.people[0]!.id, f.world, request);
    const result = await send();
    if (picks.material) expect(await send()).toEqual(result);
    return result;
  };
  const success = { outcome: { success: true }, spentSp: 1 };
  const bite = "肩に噛み傷がある。";
  await expect(attempt("state", {}, bite)).resolves.toMatchObject(success);
  const texts = [bite, "足を引きずっている。", "毛を逆立てている。"];
  const marked: Change = { nodes: [], edges: [], revisions: [], endEdges: [] };
  for (const text of texts) mark(marked, guest, text);
  for (const edge of marked.edges) delete edge.text;
  const setup = randomUUID();
  await f.store.commit(
    await f.store.claim(f.graph, setup),
    f.store.context(f.graph),
    { commitId: setup, at: 0, changes: marked },
  );
  const [, limp, bristle] = marked.edges.map(({ id }) => id) as [
    string,
    string,
    string,
  ];
  const current = async () => {
    const context = ctx();
    const edges = await context.relations(guest, "status", "out", Date.now());
    const rows = await Promise.all(
      edges
        .filter((e) => e.role === "content" && !e.text?.startsWith("location"))
        .map(
          async (e) => [e.id, (await context.node(e.target))!.text] as const,
        ),
    );
    return new Map(rows);
  };
  await giveTurn(f, 0);
  const listed = await access.botChoices(f.people[0]!.id, f.world, {
    requestId: randomUUID(),
    template: "treat",
    picks: { target: guest },
    evidence: [],
  });
  const { options } = listed.fields.find(({ slot }) => slot === "state")!;
  // 重なった同じ文の傷も、1件ずつ候補に出る。
  expect(options.map(({ label }) => label).toSorted()).toEqual(
    [bite, ...texts].toSorted(),
  );
  const wound = options.find(({ label }) => label === bite)!.id;
  const single = await access.botChoices(f.people[0]!.id, f.world, {
    requestId: randomUUID(),
    template: "treat",
    picks: { target: guest, state: wound },
    evidence: [],
  });
  expect(single.ready).toBe(true);
  expect(single.notes).not.toContain(multipleTreatmentNote);

  const initial = materials ? await inventory() : undefined;
  if (initial)
    expect(initial).toEqual({ 洗い薬: 3, 空の小瓶: 2, 湿布: 1, 塗り薬: 1 });
  const treatment = {
    state: wound,
    ...(materials && { material: stock("洗い薬"), quantity: "2" }),
  };
  // 失敗したら、どの状態も残り、品も変わらない。
  vi.mocked(diceRuntime.rollDice).mockReturnValueOnce(20);
  await expect(attempt("treat", treatment)).resolves.toMatchObject({
    outcome: { success: false },
  });
  expect((await current()).size).toBe(4);
  if (initial) expect(await inventory()).toEqual(initial);

  // 重なった同じ文の傷は、1回の手当てで一緒に終わる。
  await expect(attempt("treat", treatment)).resolves.toMatchObject({
    ...success,
    ...(materials && {
      action: {
        message: expect.stringContaining("「空の小瓶」が残りました。"),
      },
    }),
  });
  if (initial)
    expect(await inventory()).toEqual({ ...initial, 洗い薬: 1, 空の小瓶: 4 });
  const treated = await current();
  expect([...treated.keys()].toSorted()).toEqual([limp, bristle].toSorted());

  const splint = "足に添え木が当てられている。";
  await expect(
    attempt(
      "replace",
      {
        state: limp,
        ...(materials && {
          material: stock("洗い薬"),
          quantity: "1",
          material2: stock("湿布"),
          quantity2: "1",
          material3: stock("塗り薬"),
          quantity3: "1",
        }),
      },
      splint,
    ),
  ).resolves.toMatchObject(success);
  if (materials) {
    expect(await inventory()).toEqual({ 空の小瓶: 5, 空の容器: 1 });
    expect(await ctx().node(stock("空の小瓶"))).toMatchObject({ count: 5 });
    expect(await ctx().node(stock("塗り薬"))).toMatchObject({
      text: "空の容器",
    });
  }
  const replaced = await current();
  expect(replaced.has(limp)).toBe(false);
  expect([...replaced.values()]).toContain(splint);

  await expect(attempt("end", { state: bristle })).resolves.toMatchObject(
    success,
  );
  expect([...(await current()).values()]).toEqual([splint]);
});

test.each([
  { name: "全終了と同時再送", applicable: [1, 1], rolled: 3, replay: true },
  {
    name: "材料ありで全終了と同時再送",
    applicable: [1, 1],
    rolled: 3,
    replay: true,
    materials: true,
  },
  { name: "一方だけ終了", applicable: [1, 0], rolled: 3 },
  { name: "失敗", applicable: [1, 1], rolled: 20 },
  { name: "本人への危険がある失敗", applicable: [1, 1], rolled: 20, risk: 1 },
  { name: "全件に効かない", applicable: [0, 0], stop: "OPPOSITION_REJECTED" },
  { name: "適用不明", applicable: [1, 0.5], stop: "TREATMENT_UNCONFIRMED" },
  {
    name: "到達不明",
    applicable: [1, 1],
    reach: 0.5,
    stop: "TREATMENT_UNCONFIRMED",
  },
  {
    name: "照会中に根拠だけ改訂",
    applicable: [1, 1],
    changed: true,
    stop: "CHOICE_CHANGED",
  },
  {
    name: "世界ロックの取得直前に根拠だけ改訂",
    applicable: [1, 1],
    changedBeforeLock: true,
    stop: "CHOICE_CHANGED",
  },
  {
    name: "傷の再読取後に同文の傷が期限に達する",
    applicable: [1, 1, 1],
    expiry: { during: "validation", offset: 0 },
    stop: "CHOICE_CHANGED",
  },
  {
    name: "同文の傷の期限の1ミリ秒前なら確定する",
    applicable: [1, 1, 1],
    expiry: { during: "validation", offset: -1 },
    rolled: 3,
  },
  {
    name: "本人のSPロック取得中に同文の傷が期限に達する",
    applicable: [1, 1, 1],
    expiry: { during: "actorLock", offset: 0 },
    stop: "CHOICE_CHANGED",
  },
])("複数の手当てで確定した傷を関係IDで返す ($name)", async (scenario) => {
  const f = await fixture(1);
  const user = f.people[0]!.id;
  const source = randomUUID();
  const names = ["小柄な旅人", "背の高い旅人"];
  const targets = names.map((_, i) => derivedId(`${source}:manual:${i}`));
  const judge = mockCraft();
  await f.send(0, {
    command: "say",
    requestId: source,
    text: "二人の旅人が広場に入ってくる。",
    instantNpcs: names,
  });
  await giveTurn(f, 0);
  const commit = async (changes: Change, at = Date.now()) => {
    const id = randomUUID();
    return f.store.commit(
      await f.store.claim(f.graph, id),
      f.store.context(f.graph),
      {
        commitId: id,
        at,
        changes,
      },
    );
  };
  const setup: Change = { nodes: [], edges: [], revisions: [], endEdges: [] };
  const wound = "手に切り傷がある。";
  for (const [i, id] of targets.entries()) {
    if (!(await f.store.context(f.graph).node(id)))
      setup.nodes.push({ id, kind: "existence", text: names[i]! });
    mark(setup, id, wound);
  }
  mark(
    setup,
    f.place,
    "この場に備えた霧で、集まった全員の切り傷を同時に洗い流せる。",
  );
  const setupAt = Date.now();
  const until = setupAt + 5_000;
  if (scenario.expiry) {
    mark(setup, targets[0]!, wound);
    setup.edges.at(-1)!.period.until = until;
    setup.edges[2]!.period.until = until + 1_000;
  }
  for (const edge of setup.edges) delete edge.text;
  const [a, b, prep, duplicate] = setup.edges as [
    WorldEdge,
    WorldEdge,
    WorldEdge,
    WorldEdge?,
  ];
  const selectedWounds = [b, a, ...(duplicate ? [duplicate] : [])];
  await commit(setup, setupAt);
  const wash = scenario.materials
    ? (
        await f.apply([
          {
            type: "create",
            label: "洗い薬",
            count: 3,
            holder: f.actors[0]!,
            basis: "試験用",
            use: washUse,
          },
        ])
      ).changes.nodes.find(({ text }) => text === "洗い薬")!.id
    : undefined;
  let at = setupAt;
  if (scenario.expiry)
    vi.spyOn(access.botPlay, "now").mockImplementation(() => new Date(at));
  const changeBasis = () =>
    commit({
      nodes: [],
      edges: [],
      endEdges: [],
      revisions: [
        {
          id: prep.target,
          kind: "script",
          text: "霧を出す準備が片付けられた。",
        },
      ],
    });
  const requestId = randomUUID();
  const wrap = "手に洗った布が巻かれている。";
  const selection = {
    requestId,
    template: "treat",
    picks: {
      target: targets[1]!,
      state: b.id,
      target2: targets[0]!,
      target2State: a.id,
      design: "compose",
      property: wrap,
      method: "二人の手にその場の霧を当てる",
      ...(wash && { material: wash, quantity: "2" }),
    },
    evidence: [prep.id],
  };
  const dice = vi.mocked(diceRuntime.rollDice).mockClear().mockReturnValue(3);
  if (scenario.rolled) dice.mockReturnValueOnce(scenario.rolled);
  judge
    .mockClear()
    .mockImplementation(async (_id, _role, _state, questions) => {
      if (!questions.treatmentReach) return { ...craftScores, s0Support: 1 };
      if (scenario.changed) await changeBasis();
      return {
        ...craftScores,
        treatmentReach: scenario.reach ?? 1,
        ...Object.fromEntries(
          scenario.applicable.flatMap((value, i) => [
            [`treatmentFits${i}`, value],
            [`treatmentBlocked${i}`, 1 - value],
          ]),
        ),
        risk: scenario.risk ?? 0,
        riskMinor: scenario.risk ?? 0,
      };
    });
  const sp = (await f.status(0)).dailySp.remaining;
  const preview = await access.botChoices(user, f.world, {
    ...selection,
    requestId: randomUUID(),
  });
  expect(preview).toMatchObject({ ready: true, expectedSp: 1 });
  expect(preview.summary).toContain(names[0]);
  expect(preview.summary).toContain(names[1]);
  expect(preview.evidence).toContainEqual(
    expect.objectContaining({ id: prep.id }),
  );
  expect(
    preview.notes?.filter((note) => note === multipleTreatmentNote),
  ).toEqual([multipleTreatmentNote]);
  if (scenario.replay) {
    const withoutEvidence = await access.botChoices(user, f.world, {
      ...selection,
      requestId: randomUUID(),
      evidence: [],
    });
    expect(withoutEvidence.ready).toBe(true);
    expect(
      withoutEvidence.notes?.filter((note) => note === multipleTreatmentNote),
    ).toEqual([multipleTreatmentNote]);
  }
  expect(judge).not.toHaveBeenCalled();
  const command = {
    ...selection,
    command: "choose" as const,
    revision: preview.revision!,
  };
  const send = () => access.botCommand(user, f.world, command);
  const db = isolated.databases.postgres;
  const sendUnderCheck = async () => {
    const client = await db.connect();
    const clientPrototype = Reflect.getPrototypeOf(client) as PoolClient;
    client.release();
    const query = db.query.bind(db) as (...args: unknown[]) => Promise<unknown>;
    let first: Awaited<ReturnType<typeof send>> | undefined;
    let afterFirstRead = false;
    let lockStart: number | undefined;
    let lockEnd: number | undefined;
    const monitor = vi.spyOn(db, "query").mockImplementation((async (
      ...args: unknown[]
    ) => {
      const result = await query(...args);
      if (
        scenario.replay &&
        !afterFirstRead &&
        String(args[0]).startsWith(
          "SELECT r.actor_id,r.world_id,r.user_id,r.hash",
        )
      ) {
        afterFirstRead = true;
        first = await send();
      }
      return result;
    }) as never);
    const lock =
      "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,225))";
    const actorLock = "SELECT pg_advisory_xact_lock(hashtextextended($1,309))";
    const validate = WorldContext.prototype.validate;
    const validation =
      scenario.expiry?.during === "validation"
        ? vi
            .spyOn(WorldContext.prototype, "validate")
            .mockImplementation(async function (this: WorldContext) {
              if (lockStart !== undefined && lockEnd === undefined)
                at = until + scenario.expiry!.offset;
              return validate.call(this);
            })
        : undefined;
    // トレースが query を包み直しても、Pgへの送出だけを数える。取引が戻っても呼び出しは残る。
    const dispatched = vi.spyOn(clientPrototype, "query");
    try {
      const result = await beforeQuery(
        [lock, actorLock, "COMMIT", "ROLLBACK"],
        async (sql) => {
          if (
            sql === lock &&
            lockStart === undefined &&
            judge.mock.calls.some(
              ([, , , questions]) => questions.treatmentReach,
            )
          ) {
            if (scenario.changedBeforeLock) await changeBasis();
            lockStart = monitor.mock.calls.length;
          } else if (
            sql === actorLock &&
            lockStart !== undefined &&
            lockEnd === undefined &&
            scenario.expiry?.during === "actorLock"
          ) {
            at = until + scenario.expiry.offset;
          } else if (
            (sql === "COMMIT" || sql === "ROLLBACK") &&
            lockStart !== undefined &&
            lockEnd === undefined
          ) {
            lockEnd = monitor.mock.calls.length;
          }
        },
        send,
      );
      if (scenario.replay) expect(result).toEqual(first);
      return result;
    } finally {
      const reserved = dispatched.mock.calls.flatMap(([sql, values]) =>
        typeof sql === "string" &&
        sql.startsWith(
          "UPDATE bot_adjudication SET sp_user=$3,sp_reset=$4,sp_amount=$6",
        ) &&
        Array.isArray(values) &&
        values[4] === requestId
          ? [values[5]]
          : [],
      );
      dispatched.mockRestore();
      monitor.mockRestore();
      validation?.mockRestore();
      if (scenario.expiry) expect(at).toBe(until + scenario.expiry.offset);
      if (!scenario.stop || scenario.changedBeforeLock || scenario.expiry) {
        expect(lockStart).toBeDefined();
        expect(lockEnd).toBe(lockStart);
      }
      expect(reserved).toEqual(scenario.stop ? [] : [1]);
    }
  };
  const receipt = () => f.store.receipt(f.graph, requestId);
  const judgedTreatment = () => {
    const main = judge.mock.calls.filter(([, , , qs]) => qs.treatmentReach);
    const bonuses = judge.mock.calls.flatMap(([, , state, qs]) =>
      qs.s0Support ? [(state as { evidence: { id: string } }).evidence.id] : [],
    );
    expect(main).toHaveLength(1);
    // 場の状況に加え、使う品を選んだ場合はその品も別に加点を照合する。
    expect(bonuses.toSorted()).toEqual(
      (wash ? [prep.id, wash] : [prep.id]).sort(),
    );
    return main[0]![2];
  };
  if (scenario.stop) {
    await expect(sendUnderCheck()).rejects.toMatchObject({
      code: scenario.stop,
    });
    judgedTreatment();
    expect(dice).not.toHaveBeenCalled();
    expect(await receipt()).toBeUndefined();
    expect((await f.status(0)).dailySp.remaining).toBe(sp);
    return;
  }
  const result = await sendUnderCheck();
  if (scenario.replay) {
    await expect(
      access.botPlay.choose(f.world, f.actors[0]!, randomUUID(), command),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    await expect(
      access.botCommand(user, f.world, { ...command, evidence: [] }),
    ).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
  }
  expect(judgedTreatment()).toMatchObject({
    treatmentBasis: [
      ...(wash ? [{ id: wash, kind: "item" }] : []),
      { id: prep.id, kind: "placeState" },
    ],
    treatmentWounds: expect.arrayContaining(
      selectedWounds.map(({ id, source }) => ({
        targetId: source,
        id,
        text: wound,
      })),
    ),
  });
  const success = scenario.rolled === 3;
  const applied = selectedWounds.filter(
    (_, i) => success && scenario.applicable[i],
  );
  const confirmed = (await receipt())!.changes;
  expect(confirmed.endEdges.toSorted()).toEqual(
    applied.map(({ id }) => id).toSorted(),
  );
  expect(
    confirmed.edges
      .filter(
        ({ kind, role, text, source }) =>
          kind === "status" &&
          role === "content" &&
          text === "judged" &&
          targets.includes(source),
      )
      .map(({ source }) => source)
      .toSorted(),
  ).toEqual([...new Set(applied.map(({ source }) => source))].toSorted());
  expect(result).toMatchObject({
    spentSp: 1,
    outcome: {
      success,
      ...(scenario.risk && { fumble: { roll: 3, success: true } }),
    },
  });
  const expectedTreatments = [b, a].map(({ source }) => {
    const wounds = selectedWounds.filter((edge) => edge.source === source);
    return {
      targetId: source,
      ended: wounds
        .filter((edge) => applied.includes(edge))
        .map(({ id }) => ({ id, text: wound })),
      remaining: wounds
        .filter((edge) => !applied.includes(edge))
        .map(({ id }) => ({ id, text: wound })),
    };
  });
  const sortWounds = (rows: typeof expectedTreatments) =>
    rows.map(({ targetId, ended, remaining }) => ({
      targetId,
      ended: ended.toSorted((a, b) => a.id.localeCompare(b.id)),
      remaining: remaining.toSorted((a, b) => a.id.localeCompare(b.id)),
    }));
  expect(sortWounds(result.treatments as typeof expectedTreatments)).toEqual(
    sortWounds(expectedTreatments),
  );
  const { rows } = await isolated.databases.postgres.query<{ basis: string }>(
    "SELECT setting->>'thresholdBasis' AS basis FROM bot_dice WHERE id=$1",
    [requestId],
  );
  expect(rows[0]?.basis).toContain("広場の状況");
  if (wash) expect(rows[0]?.basis).toContain("洗い薬");
  expect(await send()).toEqual(result);
  if (wash) {
    const { items } = await readBelongings(
      f.store.context(f.graph),
      f.actors[0]!,
    );
    expect(items).toHaveLength(2);
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: wash, label: "洗い薬", count: 1 }),
        expect.objectContaining({ label: "空の小瓶", count: 2 }),
      ]),
    );
  }
  expect(dice).toHaveBeenCalledTimes(scenario.risk ? 2 : 1);
  judgedTreatment();
  expect((await f.status(0)).dailySp.remaining).toBe(sp - 1);
  for (const responder of [targets[1], targets[0]]) {
    expect((await f.status(0)).actorId).toBe(responder);
    f.calls.mockImplementationOnce(async (id) =>
      answer(id, { command: "end-turn" }),
    );
    await access.botPlay.tickNpcs(f.world);
  }
});
