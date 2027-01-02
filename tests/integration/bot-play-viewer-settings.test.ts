import { randomUUID } from "node:crypto";
import { beforeAll, expect, test } from "vitest";
import { readBelongings } from "@gestaloka/server/belongings";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { fixture } = botPlay;
let access: typeof botPlay.access;
beforeAll(() => {
  ({ access } = botPlay);
});

test("本人が決めた閲覧範囲に従って、ほかの参加者が読める物・保管先・技能・状態が変わる", async () => {
  const f = await fixture(),
    [chest, state] = [randomUUID(), randomUUID()];
  await f.store.commit(
    await f.store.claim(f.graph, randomUUID()),
    f.store.context(f.graph),
    {
      commitId: randomUUID(),
      at: 0,
      changes: {
        nodes: [
          { id: chest, kind: "existence", text: "木箱" },
          { id: state, kind: "script", text: "背中に古い傷がある" },
        ],
        edges: [
          {
            id: randomUUID(),
            kind: "status",
            role: "content",
            source: f.actors[1]!,
            target: state,
            period: { from: 0 },
          },
        ],
        revisions: [],
        endEdges: [],
      },
    },
  );
  await f.apply([
    { type: "create", label: "古い鍵", holder: f.actors[1], basis: "検証" },
    { type: "grant", person: f.actors[1], storage: chest, basis: "検証" },
    { type: "create", label: "銀貨", count: 3, holder: chest, basis: "検証" },
    { type: "learn", person: f.actors[1], text: "鍵開け", basis: "検証" },
  ]);
  const own = await readBelongings(f.store.context(f.graph), f.actors[1]!),
    key = own.items[0]!.id,
    skill = own.skills[0]!.id;
  // 人物iから見た人物1。手にしている物は周囲の検索、状態・保管先・技能は人物の検索に出る。
  const seen = async (i: number) => {
    const { subjects } = (
      await f.send(i, { command: "search", query: { kind: "surroundings" } })
    ).material as { subjects: { id: string; held: { id: string }[] }[] };
    const subject = (
      await f.send(i, {
        command: "search",
        query: { kind: "subject", targetId: f.actors[1] },
      })
    ).material as {
      states: { node: { id: string } }[];
      belongings?: {
        storages: { id: string; items: unknown[] }[];
        skills: unknown[];
      };
    };
    return {
      held: subjects.find((s) => s.id === f.actors[1])!.held.map((h) => h.id),
      states: subject.states.map((s) => s.node.id).includes(state),
      belongings: subject.belongings,
    };
  };
  // 設定しない間は、手にしている物と状態だけが読める。
  expect(await seen(0)).toEqual({ held: [key], states: true });
  // 他人の物には設定できない。
  await expect(f.view(0, key, [])).rejects.toMatchObject({
    code: "VIEW_TARGET_REQUIRED",
  });
  await f.view(1, key, []);
  await f.view(1, state, []);
  await f.view(1, chest, [f.actors[0]!]);
  expect(await f.view(1, skill, "all")).toEqual({
    targetId: skill,
    viewers: "all",
  });
  await f.move(2, f.place);
  const items = [{ id: expect.any(String), label: "銀貨", count: 3 }],
    skills = [{ id: skill, text: "鍵開け" }];
  // 指定された人物0は保管先の中身まで、指定されていない人物2は全員向けの技能だけを読める。
  expect(await seen(0)).toEqual({
    held: [],
    states: false,
    belongings: { storages: [{ id: chest, label: "木箱", items }], skills },
  });
  expect(await seen(2)).toEqual({
    held: [],
    states: false,
    belongings: { storages: [], skills },
  });
  // 本人は全部を読め、設定した範囲も確かめられる。
  const self = (await f.send(1, { command: "search", query: { kind: "self" } }))
    .material as {
    states: { node: { id: string } }[];
    belongings: {
      items: unknown[];
      storages: unknown[];
      skills: unknown[];
    };
  };
  expect(self.states.map((s) => s.node.id)).toContain(state);
  expect(self.belongings).toMatchObject({
    items: [{ id: key, viewers: [] }],
    storages: [{ id: chest, viewers: [f.actors[0]], items }],
    skills: [{ id: skill, viewers: "all" }],
  });
});

test("技能の一覧は本人が決めた順で、種類ごとにまとめて画面とselfに出る", async () => {
  const f = await fixture();
  await f.apply(
    ["火を起こす", "水を探す", "星を読む"].map((text) => ({
      type: "learn",
      person: f.actors[0],
      text,
      basis: "検証",
    })),
  );
  const [fire, water, star] = (
    await readBelongings(f.store.context(f.graph), f.actors[0]!)
  ).skills.map(({ id }) => id);
  const arrange = (input: Record<string, unknown>, i = 0) =>
    access.setViewers(
      f.people[i]!.id,
      f.world,
      { requestId: randomUUID(), ...input },
      f.actors[i],
    );
  // 画面とselfは同じ並びを返す。
  const skills = (belongings: unknown) =>
    (belongings as { skills: { id: string; group?: string }[] }).skills.map(
      ({ id, group }) => ({ id, group }),
    );
  const listed = async () => {
    const own = skills(
      (
        (await f.send(0, { command: "search", query: { kind: "self" } }))
          .material as { belongings: unknown }
      ).belongings,
    );
    expect(
      skills(
        (await access.botPlay.screen(f.world, f.actors[0]!, [])).belongings,
      ),
    ).toEqual(own);
    return own;
  };
  // 保存するまでは習得した順に並ぶ。書かなかった技能は後ろに続く。
  expect(await listed()).toEqual([{ id: fire }, { id: water }, { id: star }]);
  expect(await arrange({ order: [star, fire] })).toEqual({
    order: [star, fire],
  });
  expect(await listed()).toEqual([{ id: star }, { id: fire }, { id: water }]);
  // 種類を付けた技能は、その種類が最初に現れた位置にまとまる。
  await arrange({ targetId: water, group: "旅" });
  await arrange({ targetId: star, group: "旅" });
  expect(await listed()).toEqual([
    { id: star, group: "旅" },
    { id: water, group: "旅" },
    { id: fire },
  ]);
  // 新しく習得した技能は後ろに加わり、保存した順と種類は保たれる。
  await f.apply([
    { type: "learn", person: f.actors[0], text: "縄を結ぶ", basis: "検証" },
  ]);
  const rope = (await listed()).at(-1)!.id;
  expect(await listed()).toEqual([
    { id: star, group: "旅" },
    { id: water, group: "旅" },
    { id: fire },
    { id: rope },
  ]);
  // 空の種類で外すと、種類のない技能のまとまりに移る。
  await arrange({ targetId: star, group: "" });
  expect(await listed()).toEqual([
    { id: star },
    { id: fire },
    { id: rope },
    { id: water, group: "旅" },
  ]);
  // 並びと種類は、他人の技能や重複には付けられない。
  await expect(arrange({ order: [fire, fire] })).rejects.toMatchObject({
    code: "SKILL_REQUIRED",
  });
  await expect(arrange({ order: [fire] }, 1)).rejects.toMatchObject({
    code: "SKILL_REQUIRED",
  });
  await expect(
    arrange({ order: [fire], targetId: fire, viewers: "all" }),
  ).rejects.toMatchObject({ code: "VIEWERS_SETTING_REQUIRED" });
});
