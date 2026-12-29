import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { derivedId } from "@gestaloka/server/world";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { fixture, mockCraft } = botPlay;

test("その場の個体への作用も、本人が読める確定記録があれば実演の候補になる（ADR-246）", async () => {
  const { access } = botPlay;
  const f = await fixture(),
    user = f.people[0]!.id,
    source = randomUUID(),
    bear = derivedId(source + ":manual:0");
  await f.send(1, { command: "contact", targetId: f.actors[0] });
  mockCraft();
  await f.send(0, {
    command: "say",
    requestId: source,
    text: "クマが現れる",
    instantNpcs: ["クマ"],
  });
  const requestId = randomUUID();
  const hit = await f.send(0, {
    command: "oppose",
    requestId,
    text: "クマの前脚を打つ",
    performed: "人物0はクマの前脚を打った。",
    dependencies: [],
    effect: {
      targetId: bear,
      state: "前脚に傷が残る",
      effects: [{ targetId: bear, states: [{ text: "前脚に傷がある。" }] }],
    },
  });
  expect(hit.outcome).toMatchObject({ success: true });
  const event = derivedId(requestId + ":action");
  const { items } = await access.book(user, f.world, {});
  const demos = items.filter((e) => e.kind === "experience");
  expect(demos).toMatchObject([
    { id: event, detail: expect.stringContaining("クマの前脚を打った") },
  ]);
  // 同席者には目撃として残り、本人の実演にはならない。
  const seen = (await access.book(f.people[1]!.id, f.world, {})).items;
  expect(seen.some((e) => e.kind === "experience")).toBe(false);
});
