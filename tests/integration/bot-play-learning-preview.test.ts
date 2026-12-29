import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { readBelongings } from "@gestaloka/server/belongings";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import {
  craftScores,
  setupBotPlayFixture,
} from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { chosen, mockCraft, needFixture } = botPlay;

test.each([
  ["既定の説明", 1],
  ["自分で書いた説明", 0.79],
] as const)(
  "選択式の習得は、成果の範囲や禁止への抵触をはっきり認めなければ抽選に進む（%s）",
  async (kind, overclaim) => {
    const { access } = botPlay;
    const { f, actor, item } = await needFixture();
    const subject = await item("麻ひも", 1);
    const decide = mockCraft({
      blocked: 0,
      valid: 1,
      overclaim,
      forbidden: 0.79,
    });
    const property = "結び目で荷を見分け、見た人の目を引きつける。";
    const proposed = kind === "自分で書いた説明";
    const cmd = await chosen(f, 0, {
      requestId: randomUUID(),
      template: "learn",
      picks: {
        subject,
        plan: "now",
        ...(proposed && { design: "compose", title: "荷印の結び方", property }),
      },
      evidence: [],
    });
    expect(
      await access.botCommand(f.people[0]!.id, f.world, cmd),
    ).toMatchObject({ outcome: { success: true }, spentSp: 1 });
    expect(
      decide.mock.calls.some(([, , , questions]) => questions.overclaim),
    ).toBe(proposed);
    const { skills } = await readBelongings(f.store.context(f.graph), actor);
    expect(skills).toContainEqual(
      expect.objectContaining({
        text: proposed ? property : expect.stringContaining("麻ひもの扱い方"),
      }),
    );
  },
);

test("選択式の技能発展は、名前か使用条件が通らなければ直す欄を返し、成立したときだけ選んだ元技能を一度入れ替える", async () => {
  const { access } = botPlay;
  const { f, actor, item } = await needFixture();
  const user = f.people[0]!.id;
  const tool = await item("麻縄", 1);
  const seed = await f.apply([
    { type: "learn", person: actor, text: "縄を固く結ぶ", basis: "港で習った" },
  ]);
  const old = seed.changes.edges.find((e) => e.role === "skill")!.target;
  const now = async () => ({
    skills: (await readBelongings(f.store.context(f.graph), actor)).skills.map(
      (s) => s.name ?? s.id,
    ),
    tool: (await f.store.context(f.graph).holding(tool))?.source,
    sp: (await access.botPlay.dailySp(f.world, actor)).remaining,
  });
  const before = await now();
  expect(before).toMatchObject({ skills: [old], tool: actor });
  let valid = 0.2,
    forbidden = 0.8;
  // 題材の道具と失う元技能はサーバーが確かめるので、この2つの答えでは止まらない。
  const decide = mockCraft().mockImplementation(async (_, __, ___, qs) =>
    qs.valid
      ? { valid }
      : qs.skillConflict
        ? { ...craftScores, skillConflict: 1, materialConflict: 0.5 }
        : { ...craftScores, forbidden },
  );
  const develop = (picks: Record<string, string> = { consumeSkill: old }) =>
    chosen(f, 0, {
      requestId: randomUUID(),
      template: "learn",
      picks: {
        design: "compose",
        title: "ほどける結び",
        property: "縄を固く結び、片手で引いてほどける",
        subject: tool,
        plan: "now",
        ...picks,
      },
      evidence: [],
    });
  await expect(
    access.botCommand(user, f.world, await develop()),
  ).rejects.toMatchObject({
    code: "SKILL_NAME_REJECTED",
    message: expect.stringMatching(/「ほどける結び」.*（title）/),
  });
  expect(decide).toHaveBeenCalledTimes(1);
  valid = 0.21;
  const refused = await access.botCommand(user, f.world, await develop());
  expect(refused).toMatchObject({
    spentSp: 0,
    outcome: {
      success: false,
      message: expect.stringMatching(
        /（subject）.*（consumeSkill）.*手段か対象を選び直してください/,
      ),
    },
  });
  expect(await now()).toEqual(before);
  // 禁止に当たるか決めきれない案は抽選に進む。
  forbidden = 0.79;
  const kept = "今までの技能は残っています。";
  const cmd = await develop();
  const result = await access.botCommand(user, f.world, cmd);
  expect(result).toMatchObject({
    spentSp: 1,
    outcome: { success: true },
    action: { message: expect.not.stringContaining(kept) },
  });
  const after = { ...before, skills: ["ほどける結び"], sp: before.sp - 1 };
  expect(await now()).toEqual(after);
  await expect(access.botCommand(user, f.world, cmd)).resolves.toMatchObject({
    commitId: cmd.requestId,
  });
  expect(await now()).toEqual(after);
  // 本文に失うと書いても、選んでいない元技能は残り、そのことを応答で伝える（#1671）。
  const unselected = await develop({
    title: "二重の結び",
    property: "縄を二重に結べる。ほどける結びを失い、新しい技能に置き換える",
  });
  await expect(
    access.botCommand(user, f.world, unselected),
  ).resolves.toMatchObject({
    outcome: { success: true },
    action: { message: expect.stringContaining(kept) },
  });
  expect((await now()).skills.toSorted()).toEqual(
    ["ほどける結び", "二重の結び"].toSorted(),
  );
});

test("技能統合の見積もりは、失う指定だけでは加点の対象に入らないと一度だけ示し、題材や根拠にも選んだ元技能だけを加点の照合に渡す（#1739）", async () => {
  const { access } = botPlay;
  const { f, actor, item } = await needFixture();
  const user = f.people[0]!.id;
  const tool = await item("麻縄", 1);
  vi.mocked(diceRuntime.rollDice).mockReturnValue(3);
  for (const [chosenAs, limit] of [
    ["失う指定だけ", 10],
    ["題材", 12],
    ["根拠", 12],
  ] as const) {
    const seed = await f.apply(
      ["縄を固く結ぶ", "縄の傷みを見分ける"].map((text) => ({
        type: "learn" as const,
        person: actor,
        text: `${text}（${chosenAs}）`,
        basis: "港で習った",
      })),
    );
    const [old, other] = seed.changes.nodes.map((n) => n.id) as [
      string,
      string,
    ];
    const decide = mockCraft({ skill: 1, valid: 1 }).mockClear();
    const req = {
      requestId: randomUUID(),
      template: "learn" as const,
      picks: {
        design: "compose",
        title: "ほどける結び" + limit,
        property: `縄を固く結び、片手で引いてほどける（${chosenAs}）`,
        subject: chosenAs === "題材" ? old : tool,
        consumeSkill: old,
        consumeSkill2: other,
        plan: "now",
      },
      evidence: chosenAs === "根拠" ? [old] : [],
    };
    const { notes, revision } = await access.botChoices(user, f.world, req);
    expect(notes).toEqual([
      expect.stringContaining("照合は送信後"),
      expect.stringMatching(
        /^失う元技能に選んだだけでは、加点の対象に入りません。.*内容で照合します。$/,
      ),
    ]);
    expect(
      await access.botCommand(user, f.world, {
        ...req,
        command: "choose",
        revision: revision!,
      }),
    ).toMatchObject({
      spentSp: 1,
      outcome: { success: true, setting: { successThrough: limit } },
    });
    expect(
      decide.mock.calls.flatMap(([, , state, questions]) =>
        "skill" in questions
          ? [(state as { evidence: { id: string } }).evidence.id]
          : [],
      ),
    ).toEqual(limit === 12 ? [old] : []);
    const held = (await readBelongings(f.store.context(f.graph), actor)).skills;
    for (const id of [old, other])
      expect(held.map((s) => s.id)).not.toContain(id);
  }
});
