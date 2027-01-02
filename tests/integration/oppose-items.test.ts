import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();

test.each([
  { name: "失敗のみ" },
  { name: "ファンブルと再送", fumble: true, replay: true },
  { name: "使った品に状態が残る", aid: true },
  { name: "ファンブルと同じ品の束", fumble: true, stack: true },
  { name: "隠密で失敗", stealth: true },
  { name: "成功", success: true },
] as const)("強奪の品の明細 $name", async (sample) => {
  const f = await botPlay.fixture(2);
  const [actor, other] = f.actors as [string, string];
  const success = "success" in sample;
  const stealth = "stealth" in sample;
  const fumbled = "fumble" in sample;
  const stacked = "stack" in sample;
  const label = "布の小袋";
  const actionText = "相手の布の小袋を取り上げようとする";
  const fumbleText = "手を滑らせて指が痛い。";
  const usedText = "つかみ紐の先がほつれた。";
  const { changes } = await f.apply([
    {
      type: "create",
      label,
      holder: other,
      ...(stacked && { count: 3 }),
      basis: "小袋を用意した",
    },
    ...("aid" in sample
      ? [
          {
            type: "create" as const,
            label: "つかみ紐",
            holder: actor,
            basis: "紐を用意した",
          },
        ]
      : []),
  ]);
  const item = changes.nodes.find((node) => node.text === label)!.id;
  const aid = changes.nodes.find((node) => node.text === "つかみ紐")?.id;
  const context = () => f.store.context(f.graph);
  if (stacked) {
    const split = await f.apply([
      {
        type: "move",
        item,
        from: other,
        to: actor,
        count: 1,
        basis: "小袋を分けた",
      },
    ]);
    const stack = split.changes.nodes.find((node) => node.text === label)!.id;
    expect(stack).not.toBe(item);
    expect(await context().holding(stack)).toMatchObject({ source: actor });
  }
  await f.send(1, { command: "contact", targetId: actor });
  await botPlay.giveTurn(f, 0);
  const original = await context().holding(item);
  expect(original).toMatchObject({ source: other });

  botPlay.mockCraft({ risk: 1, riskMinor: 0, riskSevere: 1 });
  const mainRoll = success ? 3 : 18;
  const secondRoll = fumbled || stealth ? 3 : 18;
  const dice = vi
    .mocked(diceRuntime.rollDice)
    .mockClear()
    .mockReturnValueOnce(mainRoll)
    .mockReturnValueOnce(secondRoll);
  const requestId = randomUUID();
  const request = {
    command: "apply",
    requestId,
    expectedSp: 1,
    dependencies: [],
    action: {
      type: "seize",
      text: actionText,
      ...(stealth ? { stealth: true } : { fumble: { text: fumbleText } }),
      ...(aid && { aids: [{ id: aid, when: "used", text: usedText }] }),
      operation: {
        type: "move",
        item,
        from: other,
        to: actor,
        ...(stacked && { count: 2 }),
        basis: "小袋を取る",
      },
    },
  };
  const reply = await f.send(0, request);
  expect(reply).toMatchObject({
    spentSp: 1,
    outcome: { success, roll: mainRoll },
  });
  if (!stealth && !success)
    expect(reply.outcome).toMatchObject({
      fumble: { roll: secondRoll, success: fumbled },
    });
  expect(await context().holding(item)).toMatchObject(
    success ? { source: actor } : { id: original!.id, source: other },
  );

  const receipt = await f.store.receipt(f.graph, requestId);
  const states = async (owner: string, text: string) => {
    const edges = await context().relations(
      owner,
      "status",
      "out",
      receipt?.at ?? 0,
      Number.MAX_SAFE_INTEGER,
    );
    const nodes = await Promise.all(
      edges
        .filter(({ role }) => role === "content")
        .map(({ target }) => context().node(target)),
    );
    return nodes.filter((node) => node?.text === text);
  };
  expect(await states(actor, fumbleText)).toHaveLength(fumbled ? 1 : 0);
  if (aid) expect(await states(aid, usedText)).toHaveLength(1);
  if ("replay" in sample) {
    const rolls = dice.mock.calls.length;
    expect(await f.send(0, request)).toEqual(reply);
    expect(dice).toHaveBeenCalledTimes(rolls);
    expect(await states(actor, fumbleText)).toHaveLength(1);
  }

  if ((await f.status(0)).actorId === actor)
    await f.send(0, { command: "end-turn" });
  const details = [
    {
      itemId: item,
      label,
      ...(stacked && { count: 2 }),
      ...(success && { holding: { fromId: other, toId: actor } }),
    },
  ];
  const runtime = botPlay.access.botPlay;
  for (const [i, viewer] of [actor, other].entries()) {
    const history = await runtime.historyForViewer(
      f.world,
      viewer,
      f.people[i]!.id,
      await runtime.history(f.world, viewer),
    );
    const entries = history.entries
      .flatMap(({ payload }) => payload.entries ?? [])
      .filter(
        (entry: { actorId: string; input: string }) =>
          entry.actorId === actor && entry.input === actionText,
      );
    // 相手が見る隠密の目撃は、本人の行動明細と別に記録される。
    if (stealth && viewer === other) {
      expect(entries).toHaveLength(0);
      continue;
    }
    expect(entries).toHaveLength(1);
    expect(entries[0].result.outcome).toMatchObject({
      success,
      roll: mainRoll,
    });
    expect
      .soft(entries[0].result.items, `履歴 ${i + 1} の品の明細`)
      .toEqual(details);
  }
  expect.soft(reply.items, "応答の品の明細").toEqual(details);
  expect.soft(reply.action, "応答の案内").toMatchObject({
    message: success
      ? "「布の小袋」を手元に置きました。"
      : "判定は失敗しました",
  });
});
