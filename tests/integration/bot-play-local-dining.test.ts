import { randomUUID } from "node:crypto";
import { beforeAll, expect, test } from "vitest";
import type { Change } from "@gestaloka/contracts";
import {
  mark,
  mealScores,
  setupBotPlayFixture,
} from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { chosen, mockCraft, needFixture } = botPlay;
let access: typeof botPlay.access;
beforeAll(() => {
  access = botPlay.access;
});

test("飲食の候補は、申請の前に判定と同じ説明と未確認であることを伝え、見るだけでも断られてもSP・手番・在庫は変わらない", async () => {
  const { f, actor, needId, item, self } = await needFixture({ turns: 100 }, 2);
  const user = f.people[0]!.id;
  const changes: Change = { nodes: [], edges: [], revisions: [], endEdges: [] };
  // 候補に要約として出る12件より多い説明でも、判定で読む分をすべて見せる。
  for (let i = 0; i < 14; i++) mark(changes, f.place, `石畳の区画${i}がある。`);
  mark(changes, f.place, "奥に湧き水の小さな泉がある。");
  // 同じ文の記録は、判定と同じく1件にまとめる。
  mark(changes, f.place, "石畳の区画0がある。");
  await f.store.commit(
    await f.store.claim(f.graph, randomUUID()),
    f.store.context(f.graph),
    { commitId: randomUUID(), at: 0, changes },
  );
  const known = await item(
    "置かれた果実水",
    2,
    { satisfies: [needId], restore: { [needId]: 10 } },
    f.place,
  );
  const unknown = await item("置かれた包み", 1, undefined, f.place);
  const bread = await item("手持ちのパン", 1);
  const decide = mockCraft({ ...mealScores, absent: 1 });
  const look = (picks: Record<string, string>) =>
    access.botChoices(user, f.world, {
      template: "consume",
      requestId: randomUUID(),
      picks,
      evidence: [],
    });
  const snapshot = async () => {
    const [mine, sp, session, stock] = await Promise.all([
      self(),
      access.botPlay.dailySp(f.world, actor),
      access.botPlay.current(f.world, actor),
      f.store.context(f.graph).nodes([known, unknown, bread, f.place]),
    ]);
    return {
      needs: mine.needs,
      items: mine.belongings.items,
      sp,
      turn: [session?.data.turn, session?.data.number],
      stock: [...stock.values()],
    };
  };
  const before = await snapshot();
  const opened = await look({});
  expect(opened.ready).toBe(false);
  const options = opened.fields.find((x) => x.slot === "item")!.options;
  const detail = (id: string) => options.find((o) => o.id === id)?.detail;
  expect(detail(f.place)!.split("\n")).toHaveLength(15);
  expect(detail(f.place)).toContain("奥に湧き水の小さな泉がある。");
  expect(detail(known)).toContain(
    "残り2個から1個を使う。記録済みの効果: 「空腹」を＋10",
  );
  expect(detail(unknown)).toContain("効果は未定で、申請した後に判定する");
  const notes = opened.notes!.join("\n");
  for (const text of [
    "「広場」で水や食事などを使えるかは、まだ確かめていません",
    "現在地の候補に出しているのは、今の時点の場所の説明です。申請した時に、その時の説明と世界の設定をもとに判定します。",
    // 断る理由は、判定の設問（供給なし・制限・量）の主な例を示す。
    "たとえば、使える供給が見当たらない、選んだ量に足りない、代金や対価が要る、使うと減る、人が所持している、利用者が限られるなどと分かれば断ります",
    "断られたときも、SP・手番・在庫は減りません",
  ])
    expect(notes).toContain(text);
  // 品を選べば、場所の案内は出さない。
  expect((await look({ item: bread })).notes ?? []).toEqual([]);
  const picks = {
    item: f.place,
    source: "drink",
    need: needId,
    restore: "25",
  };
  const ready = await look(picks);
  expect(ready).toMatchObject({ ready: true, expectedSp: 0 });
  expect(ready.notes!.slice(0, 3)).toEqual(opened.notes);
  expect(decide).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
  // 送信した時だけ照合し、見せた説明と同じものを読む。
  const requestId = randomUUID();
  await expect(
    access.botCommand(
      user,
      f.world,
      await chosen(f, 0, {
        template: "consume",
        requestId,
        picks,
        evidence: [],
      }),
    ),
  ).rejects.toMatchObject({ code: "JUDGMENT_UNAVAILABLE" });
  expect(decide).toHaveBeenCalledTimes(1);
  expect(
    (decide.mock.calls[0]![2] as { item: { description: string } }).item
      .description,
  ).toBe(detail(f.place));
  expect(await snapshot()).toEqual(before);
  // 説明のない場所でも、使えないとは書かない。
  await f.move(0, f.far);
  const bare = await look({});
  const far = bare.fields
    .find((x) => x.slot === "item")!
    .options.find((o) => o.id === f.far);
  expect(far).toBeDefined();
  expect(far).not.toHaveProperty("detail");
  expect(bare.notes!.join()).toContain(
    "今、この場所には判定で読む説明がありません。申請した時に、場所の名前や世界の設定をもとに判定します。",
  );
  expect(bare.notes!.join()).not.toContain("その時の説明");
  expect(bare.notes!.join()).toContain("使える供給が見当たらない");
  expect(bare.notes!.join()).toContain(
    "はっきりしないときは、使えることがあります",
  );
});

test("選択式の現地飲食で本人の保管先だけを使い、取り置き・販売中・他人の所持品と遠隔地の品を除く", async () => {
  const { f, actor, needId, item } = await needFixture({ turns: 20 }, 2);
  const user = f.people[0]!.id,
    peer = f.actors[1]!;
  const stored = await item("蒸しパン", 1, undefined, f.place);
  const sale = await item("干し柿", 1, undefined, f.place);
  const held = await item("取り置いた林檎", 1, undefined, f.place);
  const other = await item("隣の人の梨", 1, undefined, peer);
  const distant = await item("遠くの食事", 1, undefined, f.far);
  await f.apply([
    { type: "grant", person: peer, storage: f.place, basis: "保管先" },
  ]);
  const available = async () => {
    const panel = await access.botChoices(user, f.world, {
      requestId: randomUUID(),
      template: "consume",
      picks: {},
      evidence: [],
    });
    return panel.fields
      .find((field) => field.slot === "item")!
      .options.map((x) => x.id);
  };
  // 登録者でなければ、保管先の品は出さず、場所に備わるものだけを出す。
  expect(await available()).toEqual([f.place]);
  await f.apply([
    { type: "grant", person: actor, storage: f.place, basis: "共同利用" },
  ]);
  const cmd = (id: string) =>
    chosen(f, 0, {
      requestId: randomUUID(),
      template: "consume",
      picks: { item: id, need: needId, restore: "1" },
      evidence: [],
    });
  const decide = mockCraft(mealScores);
  const stale = await cmd(sale);
  await f.send(0, {
    command: "offer",
    storageId: f.place,
    itemId: sale,
    count: 1,
    paymentLabel: "銅貨",
    paymentCount: 1,
    text: "干し柿を銅貨1枚で販売する",
  });
  const commitId = randomUUID();
  await f.store.commit(
    await f.store.claim(f.graph, commitId),
    f.store.context(f.graph),
    {
      commitId,
      at: Date.now(),
      changes: { nodes: [], edges: [], revisions: [], endEdges: [] },
    },
    false,
    { add: { id: randomUUID(), itemId: held, count: 1 }, release: [] },
  );
  const ids = await available();
  expect(ids).toContain(stored);
  for (const id of [held, sale, other, distant]) expect(ids).not.toContain(id);
  await expect(access.botCommand(user, f.world, stale)).rejects.toMatchObject({
    code: "CHOICE_CHANGED",
  });
  expect(decide).not.toHaveBeenCalled();
  await expect(
    access.botCommand(user, f.world, await cmd(stored)),
  ).resolves.toMatchObject({ spentSp: 0 });
  const ctx = f.store.context(f.graph);
  expect(await ctx.holding(stored)).toBeUndefined();
  for (const id of [held, sale])
    expect((await ctx.holding(id))?.source).toBe(f.place);
  expect(await ctx.reserved(held)).toBe(1);
});
