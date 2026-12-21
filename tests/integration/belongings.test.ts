import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { connectDatabases } from "@gestaloka/server";
import {
  type Change,
  WorldStore,
  type WorldNode,
} from "@gestaloka/server/world";
import {
  addItemDefinition,
  changeBelongings,
  readBelongings,
  readItemDescription,
  readJudgmentScope,
  type BelongingOp,
} from "@gestaloka/server/belongings";
import { attachedItems } from "../../packages/server/src/world/inventory.js";
import { summaryId } from "../../packages/server/src/world/model.js";
import { locationRecords } from "../../packages/server/src/world/locations.js";

const databases = connectDatabases();
const store = new WorldStore(databases.graph);
const worlds: string[] = [];

// 人物と保管先だけがある世界を作る。物品・技能は内部関数で成立させる。
async function world(...labels: string[]) {
  const worldId = randomUUID();
  worlds.push(worldId);
  const nodes = labels.map((text): WorldNode => ({
    id: randomUUID(),
    kind: "existence",
    text,
  }));
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 0,
      changes: { nodes, revisions: [], edges: [], endEdges: [] },
    },
  );
  const apply = async (
    at: number,
    ops: BelongingOp[],
    commitId: string = randomUUID(),
  ) =>
    changeBelongings(store, await store.claim(worldId, randomUUID()), {
      commitId,
      at,
      ops,
    });
  return {
    worldId,
    ids: nodes.map((node) => node.id),
    apply,
    read: (subject: string, at?: number) =>
      readBelongings(store.context(worldId), subject, at),
  };
}
const summaries = async (worldId: string) =>
  (
    await databases.graph.executeQuery(
      `MATCH(s:WorldNode {worldId:$worldId})-[r:has {role:'summary'}]->(n:WorldNode)
       RETURN s.id AS subject,n.data AS data`,
      { worldId },
    )
  ).records
    .map((row) => ({
      subject: row.get("subject") as string,
      text: (JSON.parse(row.get("data")) as WorldNode).text,
    }))
    .sort((a, b) => (a.text < b.text ? -1 : 1));

beforeAll(async () => {
  await databases.verify();
  await store.setup();
});
test("取り分けた束は元の品の説明を引き継ぎ、見える文が違う同名の品は移しても別の束のまま残る", async () => {
  const { worldId, ids, apply, read } = await world("作り手", "買い手", "友人");
  const [maker, buyer, friend] = ids as [string, string, string];
  await apply(1, [
    {
      type: "create",
      holder: maker,
      label: "栞",
      count: 5,
      basis: "庭の葉を押して作った",
    },
  ]);
  const original = (await read(maker)).items[0]!.id;
  const state = randomUUID();
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 2,
      changes: {
        nodes: [{ id: state, kind: "script", text: "銀の葉脈が透けて見える" }],
        edges: [
          {
            id: randomUUID(),
            kind: "status",
            role: "content",
            source: original,
            target: state,
            period: { from: 2 },
          },
        ],
        revisions: [],
        endEdges: [],
      },
    },
  );
  const move = (
    at: number,
    item: string,
    from: string,
    to: string,
    count: number,
  ) =>
    apply(at, [{ type: "move", item, from, to, count, basis: "おすそ分け" }]);
  const describe = async (actor: string, at: number) =>
    readItemDescription(
      store.context(worldId),
      actor,
      (await read(actor)).items[0]!.id,
      at,
    );
  await move(3, original, maker, buyer, 3);
  const split = (await read(buyer)).items[0]!.id;
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 4,
      changes: {
        nodes: [],
        edges: [],
        endEdges: [],
        revisions: [{ id: state, kind: "script", text: "葉脈に金を塗った" }],
      },
    },
  );
  await move(4, split, buyer, friend, 1);
  const expected = {
    origin: "庭の葉を押して作った",
    states: [],
    inherited: ["銀の葉脈が透けて見える"],
    next: undefined,
  };
  expect(await describe(friend, 4)).toEqual(expected);
  await apply(5, [
    {
      type: "create",
      holder: maker,
      label: "栞",
      count: 2,
      basis: "和紙を切って作った",
    },
  ]);
  const paper = (await read(maker)).items.find(
    (item) => item.id !== original,
  )!.id;
  // 由来の違う同名の品は、受け取った先でも往復しても別の束のまま残る（ADR-236）。
  const texts = async (actor: string) =>
    (
      await Promise.all(
        (await read(actor)).items.map(async ({ id, count }) => {
          const it = (await readItemDescription(
            store.context(worldId),
            actor,
            id,
            20,
          ))!;
          return { text: it.definition ?? it.origin, count, id };
        }),
      )
    ).sort((a, b) => (a.text! < b.text! ? -1 : 1));
  const leaf = (count: number) => ({ text: "庭の葉を押して作った", count });
  const washi = (count: number) => ({ text: "和紙を切って作った", count });
  await move(7, paper, maker, friend, 1);
  expect(await texts(friend)).toMatchObject([washi(1), leaf(1)]);
  // 同じ束から分けた品は、分けた経路によらず元の1つの束に戻る。
  for (const { id } of await texts(friend)) await move(8, id, friend, buyer, 1);
  expect(await texts(buyer)).toMatchObject([washi(1), leaf(3)]);
  await move(9, paper, maker, buyer, 1);
  expect(await texts(buyer)).toMatchObject([washi(2), leaf(3)]);
  // 1回の確定で分けて渡した品どうしにも、同じ条件を使う。
  await apply(
    10,
    (await texts(buyer)).map(({ id }) => ({
      type: "move",
      item: id,
      from: buyer,
      to: friend,
      count: 1,
      basis: "まとめて渡した",
    })),
  );
  expect(await texts(friend)).toMatchObject([washi(1), leaf(1)]);
  // 説明を改訂した品は、改訂後の文で比べる。
  const framed = (await texts(friend))[1]!.id;
  const changes: Change = {
    nodes: [],
    edges: [],
    revisions: [],
    endEdges: [],
  };
  addItemDefinition(changes, framed, "額に入れて飾った", 11);
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    { commitId: randomUUID(), at: 11, changes },
  );
  await move(12, framed, friend, buyer, 1);
  expect(await texts(buyer)).toMatchObject([
    washi(1),
    leaf(2),
    { text: "額に入れて飾った", count: 1 },
  ]);
});
test("所在地は古いシーン時刻を補正し、旧所在地と参照を閉じて再送でも増やさない", async () => {
  const { worldId, ids, apply } = await world("人物", "室内", "門前"),
    [person, inside, gate] = ids as [string, string, string];
  await apply(100, [
    { type: "locate", subjectId: person, text: "室内", aboutIds: [inside] },
  ]);
  const commit = randomUUID(),
    moved = await apply(
      10,
      [{ type: "locate", subjectId: person, text: "門前", aboutIds: [gate] }],
      commit,
    );
  expect(moved.at).toBe(100);
  expect(
    (await locationRecords(store.context(worldId), person)).map((r) => r.text),
  ).toEqual(["門前"]);
  // 終わった所在記録は集計にだけ使い、有効な記録だけを読み出す。
  expect(await store.context(worldId).locations(person)).toMatchObject({
    latest: 100,
    last: 100,
    active: [{ target: expect.any(String), period: { from: 100 } }],
  });
  expect(
    await apply(
      10,
      [{ type: "locate", subjectId: person, text: "門前", aboutIds: [gate] }],
      commit,
    ),
  ).toEqual(moved);
  const history = (
    await store
      .context(worldId)
      .history(person, "status", "out", Number.MAX_SAFE_INTEGER)
  ).filter((e) => e.text === "location");
  expect(history).toHaveLength(2);
  const old = history.find((e) => e.period.until !== undefined)!;
  expect(
    (
      await store
        .context(worldId)
        .history(old.target, "status", "out", Number.MAX_SAFE_INTEGER)
    ).every((e) => e.period.until === 100),
  ).toBe(true);
  expect(await locationRecords(store.context(worldId), person)).toMatchObject([
    { text: "門前", at: 100, aboutIds: [gate] },
  ]);
});
test("同じ所在地の版からの同時更新は一方だけを確定する", async () => {
  // 所在の本文は滞在先の呼び名になるので、別々の場所への移動で競合させる。
  const { worldId, ids, apply } = await world("人物", "場所", "窓際", "奥"),
    [person, place, ...targets] = ids as [string, string, string, string];
  await apply(100, [
    { type: "locate", subjectId: person, text: "入口", aboutIds: [place] },
  ]);
  const context = store.context(worldId);
  await locationRecords(context, person);
  const results = await Promise.allSettled(
    targets.map(async (target) =>
      changeBelongings(store, await store.claim(worldId, randomUUID()), {
        commitId: randomUUID(),
        at: 20,
        dependencies: context.dependencies,
        ops: [
          {
            type: "locate",
            subjectId: person,
            text: "移動する",
            aboutIds: [target],
          },
        ],
      }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(await locationRecords(store.context(worldId), person)).toHaveLength(1);
});
afterAll(async () => {
  for (const worldId of worlds)
    await databases.graph.executeQuery(
      "MATCH (n) WHERE n.worldId = $worldId DETACH DELETE n",
      { worldId },
    );
  await databases.close();
});

test("工具を倉庫へ預けると倉庫が持ち、携行と保管に二重計上しない", async () => {
  const { worldId, ids, apply, read } = await world("A", "B", "共同倉庫");
  const [a, b, storage] = ids as [string, string, string];
  const created = await apply(1, [
    { type: "create", label: "工具", holder: a, basis: "初期設定" },
    { type: "grant", person: a, storage, basis: "村の取り決め" },
    { type: "grant", person: b, storage, basis: "村の取り決め" },
  ]);
  const tool = created.changes.nodes[0]!.id;
  await apply(2, [
    { type: "move", item: tool, from: a, to: b, basis: "AがBに貸した" },
  ]);
  await apply(3, [
    { type: "move", item: tool, from: b, to: storage, basis: "Bが預けた" },
  ]);

  const stock = [{ id: tool, label: "工具" }];
  expect((await read(a)).items).toEqual([]);
  expect((await read(b)).items).toEqual([]);
  // 利用者はそれぞれの要約に在庫を写さず、倉庫の同じ確定在庫を読む。
  expect((await read(a)).storages).toMatchObject([
    { id: storage, items: stock },
  ]);
  expect((await read(b)).storages).toMatchObject([
    { id: storage, items: stock },
  ]);
  expect((await read(b, 2)).items).toMatchObject(stock);
  const texts = await summaries(worldId);
  expect(texts.filter((s) => s.text.includes(tool))).toMatchObject([
    { subject: storage },
  ]);
  expect(texts.filter((s) => s.subject === b)).toMatchObject([
    { text: "保持している物品\n(なし)" },
    { text: `利用できる保管先\n- 共同倉庫〔${storage}〕` },
  ]);

  // 所在は一つだけ。古い所在を指定した移動も、別経路の二重登録も成立しない。
  await expect(
    apply(4, [{ type: "move", item: tool, from: a, to: b, basis: "古い前提" }]),
  ).rejects.toThrow("現在の所在");
  await expect(
    store.commit(
      await store.claim(worldId, randomUUID()),
      store.context(worldId),
      {
        commitId: randomUUID(),
        at: 4,
        changes: {
          nodes: [],
          revisions: [],
          edges: [
            {
              id: randomUUID(),
              kind: "has",
              source: a,
              target: tool,
              period: { from: 4 },
            },
          ],
          endEdges: [],
        },
      },
    ),
  ).rejects.toThrow("所在を同時に複数");
  expect((await read(a)).items).toEqual([]);
});

test("倉庫の最後の一品の同時取り出しは一回だけ成立し、再送と再起動でも在庫が一致する", async () => {
  const { worldId, ids, apply, read } = await world("A", "B", "共同倉庫");
  const [a, b, storage] = ids as [string, string, string];
  const created = await apply(1, [
    { type: "create", label: "縄", holder: storage, basis: "備え付け" },
    { type: "grant", person: a, storage, basis: "村の取り決め" },
    { type: "grant", person: b, storage, basis: "村の取り決め" },
  ]);
  const rope = created.changes.nodes[0]!.id;
  const take = (to: string): BelongingOp[] => [
    { type: "move", item: rope, from: storage, to, basis: "持ち出した" },
  ];
  const commits = [randomUUID(), randomUUID()];
  const results = await Promise.allSettled([
    apply(2, take(a), commits[0]),
    apply(2, take(b), commits[1]),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  const won = results.findIndex((r) => r.status === "fulfilled"),
    winner = [a, b][won]!,
    loser = [a, b][1 - won]!;
  const receipt = (results[won] as PromiseFulfilledResult<unknown>).value;

  // 応答を失った再送も、別プロセスからの再開も、保存済みの結果を返して再適用しない。
  expect(await apply(2, take(winner), commits[won])).toEqual(receipt);
  const restarted = new WorldStore(databases.graph);
  expect(
    await changeBelongings(
      restarted,
      await restarted.claim(worldId, randomUUID()),
      { commitId: commits[won]!, at: 2, ops: take(winner) },
    ),
  ).toEqual(receipt);

  expect((await read(winner)).items).toMatchObject([{ id: rope }]);
  expect((await read(loser)).items).toEqual([]);
  // 遠隔の利用者も、閲覧回数によらず同じ空の在庫を読む。
  for (const person of [a, b, a])
    expect((await read(person)).storages).toMatchObject([
      { id: storage, items: [] },
    ]);
  expect(
    (await summaries(worldId)).filter((s) => s.text.includes(rope)),
  ).toMatchObject([{ subject: winner }]);
});

test("技能枠は管理編集・同時取得にも適用し、超過中の発展・統合、履歴と再送を保つ", async () => {
  const { worldId, ids, apply, read } = await world("船乗り", "同行者");
  const [person, other] = ids as [string, string];
  const learn = (text: string, consumeSkillIds?: string[]): BelongingOp => ({
    type: "learn",
    person,
    text,
    basis: "航行の実習",
    ...(consumeSkillIds ? { consumeSkillIds } : {}),
  });
  await apply(
    1,
    Array.from({ length: 49 }, (_, i) => learn(`実習${i}`)),
  );
  const compete = (ops: BelongingOp[][], at: number) =>
    Promise.allSettled(ops.map((list) => apply(at, list)));
  const last = await compete([[learn("星を読む")], [learn("雲を読む")]], 2);
  expect(last.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const full = await read(person);
  expect(full.skillCapacity).toEqual({ usedSlots: 50, limitSlots: 50 });
  await expect(apply(3, [learn("波を読む")])).rejects.toMatchObject({
    code: "SKILL_CAPACITY_EXCEEDED",
  });
  const target = randomUUID();
  await expect(
    store.commit(
      await store.claim(worldId, randomUUID()),
      store.context(worldId),
      {
        commitId: randomUUID(),
        at: 3,
        management: {
          editorId: randomUUID(),
          reason: "検証",
          requestHash: "0".repeat(64),
        },
        changes: {
          nodes: [{ id: target, kind: "script", text: "潮を読む" }],
          revisions: [],
          edges: [
            {
              id: randomUUID(),
              kind: "has",
              role: "skill",
              source: person,
              target,
              period: { from: 3 },
            },
          ],
          endEdges: [],
        },
      },
    ),
  ).rejects.toMatchObject({ code: "SKILL_CAPACITY_EXCEEDED" });
  const [first, second] = full.skills.map((s) => s.id) as [string, string];
  await store.configureInventory(worldId, false, { skillSlots: 48 });
  await expect(apply(3, [learn("波を読む")])).rejects.toMatchObject({
    capacity: { usedSlots: 50, limitSlots: 48 },
  });
  // 同じ記述を別の人物が習得している場合も、その人物の関係は保持する。
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 3,
      management: {
        editorId: randomUUID(),
        reason: "指導",
        requestHash: "1".repeat(64),
      },
      changes: {
        nodes: [],
        revisions: [],
        endEdges: [],
        edges: [
          {
            id: randomUUID(),
            kind: "has",
            role: "skill",
            source: other,
            target: first,
            period: { from: 3 },
          },
        ],
      },
    },
  );
  const evolved = await compete(
    [[learn("星の動きを読む", [first])], [learn("星座を読む", [first])]],
    4,
  );
  expect(evolved.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const current = await read(person);
  expect(current.skillCapacity).toEqual({ usedSlots: 50, limitSlots: 48 });
  expect((await read(other)).skills.map((s) => s.id)).toEqual([first]);
  await expect(apply(5, [learn("重なる発展", [first])])).rejects.toThrow(
    "本人が現在",
  );
  const combine = [
    learn("星と潮から夜の進路を選ぶ", [current.skills.at(-1)!.id, second]),
  ];
  const request = randomUUID(),
    done = await apply(5, combine, request);
  expect(await apply(5, combine, request)).toEqual(done);
  expect((await read(person)).skillCapacity).toEqual({
    usedSlots: 49,
    limitSlots: 48,
  });
  expect((await read(person, 3)).skills.map((s) => s.id)).toContain(first);
}, 90000);

test("技能の習得・範囲変更・除去の前後で、当時の一覧と根拠を参照できる", async () => {
  const { worldId, ids, apply, read } = await world("A");
  const [a] = ids as [string];
  const learned = await apply(10, [
    { type: "learn", person: a, text: "刃物を研げる", basis: "初期設定" },
  ]);
  const skill = learned.changes.nodes[0]!.id;
  // 習得済みと同じ本文の習得は、技能を増やさず既存の技能として扱う。
  await apply(15, [
    { type: "learn", person: a, text: "刃物を研げる", basis: "再び研いだ" },
  ]);
  expect((await read(a)).skills).toMatchObject([
    { id: skill, basis: "初期設定" },
  ]);
  await apply(20, [
    {
      type: "update",
      id: skill,
      text: "刃物を研ぎ、欠けた刃を打ち直せる",
      basis: "鍛冶場で打ち直しを仕上げた",
    },
  ]);
  expect(await read(a)).toMatchObject({
    skills: [
      {
        id: skill,
        text: "刃物を研ぎ、欠けた刃を打ち直せる",
        basis: "鍛冶場で打ち直しを仕上げた",
      },
    ],
  });
  await apply(30, [{ type: "consume", id: skill }]);

  expect((await read(a)).skills).toEqual([]);
  expect((await read(a, 25)).skills).toMatchObject([
    { text: "刃物を研ぎ、欠けた刃を打ち直せる", since: 20 },
  ]);
  expect((await read(a, 15)).skills).toMatchObject([
    { id: skill, text: "刃物を研げる", basis: "初期設定", since: 10 },
  ]);
  // 除去後も記述と過去の関係は残り、過去の出来事から参照できる。
  expect((await store.context(worldId).node(skill))?.text).toBe(
    "刃物を研ぎ、欠けた刃を打ち直せる",
  );
  expect(
    (
      await store
        .context(worldId)
        .history(a, "has", "out", Number.MAX_SAFE_INTEGER)
    )
      .filter((edge) => edge.role === "skill")
      .map((edge) => [edge.text, edge.period]),
  ).toEqual([
    ["初期設定", { from: 10, until: 20 }],
    ["鍛冶場で打ち直しを仕上げた", { from: 20, until: 30 }],
  ]);
  expect(await summaries(worldId)).toEqual([]);
});

test("旧技能要約を履歴に残し、長い技能の発展は個別技能だけで確定する", async () => {
  const { worldId, ids, apply, read } = await world("A");
  const person = ids[0]!;
  const skillText = "長い稽古の内容。".repeat(240);
  const learn = (text: string, consumeSkillIds?: string[]): BelongingOp => ({
    type: "learn",
    person,
    text,
    basis: "稽古",
    consumeSkillIds,
  });
  const initial = await apply(
    10,
    Array.from({ length: 9 }, (_, i) => learn(i + skillText)),
  );
  const summary = summaryId(person, "skill");
  const edge = randomUUID();
  const text = initial.changes.nodes
    .map(({ text }) => text)
    .slice(0, 5)
    .join("\n");
  const commitId = randomUUID();
  const old = await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId,
      at: 15,
      changes: {
        nodes: [{ id: summary, kind: "script", text }],
        edges: [
          {
            id: edge,
            kind: "has",
            role: "summary",
            source: person,
            target: summary,
            period: { from: 15 },
          },
        ],
        revisions: [],
        endEdges: [],
      },
    },
  );
  const rebuilt = {
    id: summary,
    kind: "script",
    text: initial.changes.nodes.map(({ text }) => text).join("\n"),
  };
  await expect(
    databases.graph.executeQuery(
      "MATCH (n:WorldNode {worldId:$worldId,id:$summary}) SET n.data=$data",
      { worldId, summary, data: JSON.stringify(rebuilt) },
    ),
  ).rejects.toThrow("Property value is too large to index");
  // 旧版には件数をまだ保存していない要約がある。
  await databases.graph.executeQuery(
    "MATCH (n:WorldNode {worldId:$worldId,id:$person}) REMOVE n.skillSlots",
    { worldId, person },
  );
  await store.setup();
  await store.setup();
  const context = store.context(worldId);
  expect(await context.usedSkillSlots(person)).toBe(9);
  expect(await context.node(summary)).toBeUndefined();
  expect((await context.node(summary, 15))?.text).toBe(text);
  expect(
    (await context.relations(person, "has", "out", 15)).map(({ id }) => id),
  ).toContain(edge);
  expect(
    (
      await context.relations(person, "has", "out", Number.MAX_SAFE_INTEGER)
    ).map(({ id }) => id),
  ).not.toContain(edge);
  expect(await store.receipt(worldId, commitId)).toEqual(old);

  const request = randomUUID();
  const first = initial.changes.nodes[0]!.id;
  const ops = [learn("発展" + skillText, [first])];
  const at = Date.now();
  const result = await apply(at, ops, request);
  expect(result.changes.nodes.map(({ text }) => text)).toEqual([
    "発展" + skillText,
  ]);
  expect(result.changes.revisions).toEqual([]);
  expect(result.changes.endEdges).toHaveLength(1);
  expect(await apply(at, ops, request)).toEqual(result);
  expect(await store.context(worldId).usedSkillSlots(person)).toBe(9);
  expect((await read(person)).skills).toHaveLength(9);
  expect(await store.receipt(worldId, commitId)).toEqual(old);
});

test("保管先から取り出した品の判定資料には成立時の経緯を添え、動かしていない品には添えない", async () => {
  const { worldId, ids, apply } = await world("A", "工房", "戸棚");
  const [actor, place, storage] = ids as [string, string, string];
  const made = await apply(1, [
    { type: "grant", person: actor, storage, basis: "本人の戸棚" },
    { type: "create", holder: actor, label: "角笛", basis: "魔獣を呼ぶ角笛。" },
    { type: "create", holder: actor, label: "木槌", basis: "釘を打つ槌。" },
  ]);
  const horn = made.changes.nodes.find((node) => node.text === "角笛")!.id;
  await apply(2, [
    { type: "move", item: horn, from: actor, to: storage, basis: "しまう" },
  ]);
  await apply(3, [
    { type: "move", item: horn, from: storage, to: actor, basis: "手に取る" },
  ]);
  const read = (preview: boolean) =>
    readJudgmentScope(
      store.context(worldId),
      [actor],
      [place],
      [actor],
      [],
      preview,
    ).then((facts) =>
      Object.fromEntries(
        facts.get(actor)!.items.map((item) => [item.label, item]),
      ),
    );
  const items = await read(true);
  expect(items["角笛"]).toMatchObject({
    basis: "手に取る",
    since: 3,
    origin: { basis: "魔獣を呼ぶ角笛。", since: 1 },
  });
  expect(items["木槌"]).not.toHaveProperty("origin");
  expect((await read(false))["角笛"]).not.toHaveProperty("origin");
});

test("判定の範囲には双方の技能と、指定範囲の物品・保管品を含める", async () => {
  const { worldId, ids, apply } = await world("A", "B", "工房", "倉庫", "戸棚");
  const [actor, target, place, storage, other] = ids as [
    string,
    string,
    string,
    string,
    string,
  ];
  const longText = `${"水".repeat(399)}"深さに条件がある"\\潜水`;
  const longBasis = `${'"引用", \\記録\n'}${"水".repeat(500)}最後の根拠`;
  await apply(1, [
    { type: "grant", person: actor, storage, basis: "工房から使える倉庫" },
    { type: "grant", person: target, storage: other, basis: "本人の戸棚" },
    {
      type: "create",
      holder: storage,
      label: "古い部品",
      count: 3,
      basis: "予備",
    },
    { type: "create", holder: other, label: "糸", basis: "私物" },
    { type: "create", holder: actor, label: "木槌", basis: longBasis },
  ]);
  const learned = await apply(2, [
    { type: "learn", person: target, text: "熱を避けられる", basis: "訓練" },
    { type: "learn", person: target, text: longText, basis: longBasis },
  ]);
  const [expired, active] = learned.changes.nodes;
  await apply(3, [{ type: "consume", id: expired!.id }]);
  const groundState = randomUUID();
  const groundItem = randomUUID();
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 3,
      changes: {
        nodes: [
          { id: groundState, kind: "script", text: "工房に工具がある" },
          { id: groundItem, kind: "existence", text: "鉄棒" },
        ],
        edges: [
          {
            id: randomUUID(),
            kind: "status",
            role: "content",
            text: "ground",
            source: place,
            target: groundState,
            period: { from: 3 },
          },
          {
            id: randomUUID(),
            kind: "status",
            role: "about",
            text: "ground-item",
            source: groundState,
            target: groundItem,
            period: { from: 3 },
          },
        ],
        revisions: [],
        endEdges: [],
      },
    },
  );
  const context = store.context(worldId);
  const facts = await readJudgmentScope(
    context,
    [actor, target],
    [place],
    [actor],
  );
  expect(facts.get(actor)).toMatchObject({
    items: [{ label: "木槌" }],
    storages: [{ id: storage, items: [{ label: "古い部品", count: 3 }] }],
  });
  expect(facts.get(target)).toMatchObject({
    skills: [{ id: active!.id, text: longText, basis: longBasis }],
    storages: [],
  });
  expect(facts.get(place)?.items).toMatchObject([
    { id: groundItem, label: "鉄棒", ground: true },
  ]);
  const preview = await readJudgmentScope(
    context,
    [actor, target],
    [place],
    [actor],
    [],
    true,
  );
  const skill = preview.get(target)!.skills[0]!;
  expect(skill).toMatchObject({
    judgmentNodeId: active!.id,
    judgmentTruncated: true,
    text: `${"水".repeat(399)}"`,
  });
  expect(skill.basis?.startsWith('"引用", \\記録\n')).toBe(true);
  expect(skill.basis).not.toContain("最後の根拠");
  const [nodes, edges, holding] = await Promise.all([
    context.nodes([skill.judgmentNodeId!]),
    context.edges([skill.judgmentEdgeId!]),
    context.holding(facts.get(actor)!.items[0]!.id, false, true),
  ]);
  expect(nodes.get(skill.judgmentNodeId!)?.text).toBe(longText);
  expect(edges.get(skill.judgmentEdgeId!)?.text).toBe(longBasis);
  expect(holding).toMatchObject({ judgmentTruncated: true });
  expect(holding?.text).not.toContain("最後の根拠");
  await apply(4, [
    {
      type: "update",
      id: active!.id,
      text: "深い水を避けられる",
      basis: "訓練",
    },
  ]);
  await expect(context.validate()).rejects.toThrow(
    "保存済みの文脈が変わりました",
  );
});

test("判定候補は旧版の抜粋に左右されず、正本の先頭400文字を使う", async () => {
  const { worldId, ids, apply, read } = await world("作り手");
  const [actor] = ids as [string];
  const text = "😀".repeat(400) + "末尾",
    basis = "試".repeat(400) + "末尾",
    short = '"'.repeat(399);
  await apply(1, [
    { type: "learn", person: actor, text, basis: "教本" },
    { type: "create", holder: actor, label: short, basis },
  ]);
  const rows = await read(actor);
  const skill = rows.skills[0]!.id,
    item = rows.items[0]!.id;
  const preview = () => {
    const context = store.context(worldId);
    return Promise.all([
      context.nodes([item, skill], true),
      context.holding(item, false, true),
    ]);
  };
  const [nodes, holding] = await preview();
  expect(nodes.get(item)).toMatchObject({ text: short });
  expect(nodes.get(skill)).toMatchObject({
    text: "😀".repeat(400),
    judgmentTruncated: true,
  });
  expect(holding).toMatchObject({
    text: "試".repeat(400),
    judgmentTruncated: true,
  });
  await databases.graph.executeQuery(
    `MATCH (s:WorldNode {worldId:$worldId,id:$skill}),
      ()-[r:has]->(:WorldNode {worldId:$worldId,id:$item})
     WHERE r.role IS NULL
     SET s.judgmentLong=true,s.judgmentExcerpt='旧技能の抜粋',
         r.judgmentLong=true,r.judgmentExcerpt='旧取得条件の抜粋'`,
    { worldId, skill, item },
  );
  expect(await preview()).toEqual([nodes, holding]);
  expect((await store.context(worldId).holding(item))?.text).toBe(basis);
});

test("旧版が役割holdで記録した関係を、起動時に役割なしのhasへ書き換える", async () => {
  const { worldId, ids, read } = await world("A", "Aの古い帽子");
  const [a, hat] = ids as [string, string];
  const id = randomUUID();
  const legacy = {
    id,
    kind: "has",
    source: a,
    target: hat,
    role: "hold",
    period: { from: 1 },
  };
  await databases.graph.executeQuery(
    `MATCH (s:WorldNode {worldId:$worldId,id:$a}),(t:WorldNode {worldId:$worldId,id:$hat})
     CREATE (s)-[:has {worldId:$worldId,id:$id,data:$data,validFrom:1,role:'hold'}]->(t)`,
    { worldId, a, hat, id, data: JSON.stringify(legacy) },
  );
  await store.setup();
  const { role, ...current } = legacy;
  expect(role).toBe("hold");
  expect(await store.context(worldId).edge(id)).toEqual(current);
  expect((await read(a)).items).toMatchObject([{ id: hat }]);
});

test("事実を追加登録し直しても、事実と要約が重複しない", async () => {
  const { worldId, ids, read } = await world("A", "Aの家", "Aの写真機");
  const [a, home, camera] = ids as [string, string, string];
  const has = (source: string, target: string, role?: "use") => ({
    id: randomUUID(),
    kind: "has" as const,
    source,
    target,
    ...(role ? { role } : {}),
    text: "既存の確定記述から",
    period: { from: 5 },
  });
  // 管理編集と同じく、要求IDを実行と確定の識別に使う。
  const commit = async (commitId: string, edges: ReturnType<typeof has>[]) =>
    store.commit(await store.claim(worldId, commitId), store.context(worldId), {
      commitId,
      at: 5,
      changes: { nodes: [], revisions: [], edges, endEdges: [] },
    });
  const takeover = { id: randomUUID(), edges: [has(a, camera)] };
  const receipt = await commit(takeover.id, takeover.edges);
  expect(await commit(takeover.id, takeover.edges)).toEqual(receipt);
  await commit(randomUUID(), [has(a, home, "use")]);

  expect(await read(a)).toMatchObject({
    items: [{ id: camera }],
    storages: [{ id: home, items: [] }],
  });
  expect(await summaries(worldId)).toEqual([
    { subject: a, text: `保持している物品\n- Aの写真機〔${camera}〕` },
    { subject: a, text: `利用できる保管先\n- Aの家〔${home}〕` },
  ]);
  expect(
    await store
      .context(worldId)
      .history(a, "has", "out", Number.MAX_SAFE_INTEGER),
  ).toHaveLength(4);

  // 物品の呼称が変わると、保持者の要約も同じ確定で追従する。
  const context = store.context(worldId);
  const node = (await context.node(camera))!;
  await store.commit(await store.claim(worldId, randomUUID()), context, {
    commitId: randomUUID(),
    at: 6,
    changes: {
      nodes: [],
      revisions: [{ ...node, text: "折り畳み脚つきの写真機" }],
      edges: [],
      endEdges: [],
    },
  });
  expect(
    (await summaries(worldId)).filter((s) => s.text.includes(camera)),
  ).toEqual([
    {
      subject: a,
      text: `保持している物品\n- 折り畳み脚つきの写真機〔${camera}〕`,
    },
  ]);
});

test("身に付けた品は、ほかの存在の数によらず持ち主の品だけを読んで調べる", async () => {
  const { worldId, ids, apply } = await world("A");
  const [a] = ids as [string];
  const { changes } = await apply(0, [
    { type: "create", label: "背負い袋", holder: a, basis: "初期設定" },
    { type: "create", label: "水袋", holder: a, basis: "初期設定" },
  ]);
  const bag = changes.nodes.find(({ text }) => text === "背負い袋")!.id;
  const worn = randomUUID();
  await store.commit(
    await store.claim(worldId, randomUUID()),
    store.context(worldId),
    {
      commitId: randomUUID(),
      at: 1,
      changes: {
        nodes: [{ id: worn, kind: "script", text: "背負い袋を身に付けている" }],
        revisions: [],
        edges: [
          {
            id: randomUUID(),
            kind: "status",
            role: "content",
            source: a,
            target: worn,
            period: { from: 1 },
            stateOrigin: {
              requestId: randomUUID(),
              actorId: a,
              attachedItemId: bag,
            },
          },
        ],
        endEdges: [],
      },
    },
  );
  const operators: string[] = [];
  const session = databases.graph.session();
  try {
    const items = await session.executeRead((tx) =>
      attachedItems(
        {
          run: async (query: string, parameters: object) => {
            const result = await tx.run("PROFILE " + query, parameters);
            const plans = [result.summary.profile];
            for (const plan of plans) {
              if (!plan) continue;
              operators.push(plan.operatorType);
              plans.push(...plan.children);
            }
            return result;
          },
        } as unknown as typeof tx,
        worldId,
        a,
      ),
    );
    expect(items.map(({ id }) => id)).toEqual([bag]);
  } finally {
    await session.close();
  }
  expect(operators.join()).toContain("NodeIndexSeek");
  expect(operators.join()).not.toContain("LabelScan");
});

test("個数つきの物品は一部を渡すと分かれ、渡した先の同じ物品へ足され、使い切ると持ち物から消える", async () => {
  const { worldId, ids, apply, read } = await world("A", "B");
  const [a, b] = ids as [string, string];
  const created = await apply(0, [
    { type: "create", label: "矢", count: 10, holder: a, basis: "初期設定" },
  ]);
  // 同じ時点の物品は並びが決まらないので、成立の時点を分ける。
  const arrows = created.changes.nodes[0]!.id,
    bag = (
      await apply(1, [
        { type: "create", label: "水袋", holder: a, basis: "初期設定" },
      ])
    ).changes.nodes[0]!.id;
  const give = (at: number, count?: number) =>
    apply(at, [
      {
        type: "move",
        item: arrows,
        from: a,
        to: b,
        ...(count ? { count } : {}),
        basis: "渡した",
      },
    ]);
  // 渡した3本はBのもとで別の物品になる。
  await give(2, 3);
  expect((await read(a)).items).toMatchObject([
    { id: arrows, label: "矢", count: 7 },
    { id: bag, label: "水袋" },
  ]);
  const given = (await read(b)).items[0]!;
  expect(given).toMatchObject({ label: "矢", count: 3 });
  expect(given.id).not.toBe(arrows);
  // 呼称が同じ物品へは足して、物品を増やさない。全部を渡すと元の物品は持ち物から消える。
  await give(3, 2);
  expect((await read(a)).items[0]).toMatchObject({ id: arrows, count: 5 });
  expect((await read(b)).items).toMatchObject([{ id: given.id, count: 5 }]);
  // 個数を省くと、一部のつもりでも束ごと移るので断る。全部なら今の個数を書く。
  await expect(give(4)).rejects.toThrow("全部なら5です");
  await give(4, 5);
  expect((await read(a)).items).toMatchObject([{ id: bag }]);
  expect((await read(b)).items).toMatchObject([{ id: given.id, count: 10 }]);
  expect(
    (await summaries(worldId)).find((s) => s.subject === b)?.text,
  ).toContain(`- 矢 ×10〔${given.id}〕`);
  // 持っている数を超える個数は拒否する。個数のない物品は1個とみなす。
  await expect(
    apply(5, [{ type: "consume", id: bag, count: 2 }]),
  ).rejects.toThrow("個数");
  await expect(
    apply(5, [
      {
        type: "move",
        item: given.id,
        from: b,
        to: a,
        count: 11,
        basis: "返す",
      },
    ]),
  ).rejects.toThrow("個数");
  // 個数を指定した消費は個数を減らし、0になれば持ち物から消える。
  await apply(6, [{ type: "consume", id: given.id, count: 9 }]);
  expect((await read(b)).items).toMatchObject([{ id: given.id, count: 1 }]);
  await apply(7, [{ type: "consume", id: given.id, count: 1 }]);
  expect((await read(b)).items).toEqual([]);
  // 個数のない物品を1個渡すと、分けずに元の物品が移る。
  for (const [at, from, to] of [
    [8, a, b],
    [9, b, a],
  ] as const) {
    await apply(at, [
      { type: "move", item: bag, from, to, count: 1, basis: "渡した" },
    ]);
    expect((await read(to)).items).toMatchObject([{ id: bag }]);
    expect((await read(from)).items).toEqual([]);
  }
  await apply(10, [{ type: "update", id: bag, count: 2 }]);
  expect((await read(a)).items).toMatchObject([
    { id: bag, label: "水袋", count: 2 },
  ]);
});
