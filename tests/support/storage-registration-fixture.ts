import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import type { Change } from "@gestaloka/contracts";
import { changeBelongings, readBelongings } from "@gestaloka/server/belongings";
import { LlmClient } from "@gestaloka/server/llm";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import {
  craftScores,
  mark,
  type setupBotPlayFixture,
} from "./bot-play-fixture.js";
import { fixtureBody, modelEnvironment } from "./model.js";

type BotPlayFixture = ReturnType<typeof setupBotPlayFixture>;
type FixtureWorld = Omit<
  Awaited<ReturnType<BotPlayFixture["fixture"]>>,
  "calls"
>;

// 選択式の初回登録。別の部屋で行った実演を根拠に選べる。照会は偽の応答を返す本物の経路を通し、送信内容を残す。
export async function registration(botPlay: BotPlayFixture) {
  const { access, chosen, fixture, isolated, mockCraft } = botPlay;
  const f: FixtureWorld = await fixture(1),
    actor = f.actors[0]!,
    user = f.people[0]!.id,
    db = isolated.databases.postgres;
  await db.query("UPDATE world_construction SET state='finished' WHERE id=$1", [
    f.world,
  ]);
  const hall = randomUUID(),
    room = randomUUID(),
    state = randomUUID();
  const revise = async (node: object) =>
    f.store.commit(
      await f.store.claim(f.graph, randomUUID()),
      f.store.context(f.graph),
      {
        commitId: randomUUID(),
        at: 0,
        changes: {
          nodes: [],
          edges: [],
          endEdges: [],
          revisions: [node as Change["revisions"][number]],
        },
      },
    );
  const at = async (id: string, text: string) =>
    changeBelongings(f.store, await f.store.claim(f.graph, randomUUID()), {
      commitId: randomUUID(),
      at: Date.now(),
      ops: [{ type: "locate", subjectId: actor, text, aboutIds: [id] }],
    });
  const setup: Change = {
    nodes: [
      { id: hall, kind: "existence", text: "架空の礼拝堂" },
      { id: room, kind: "existence", text: "架空の小部屋" },
    ],
    edges: [],
    revisions: [],
    endEdges: [],
  };
  mark(setup, hall, "祈祷台のある広間");
  setup.nodes.push({ id: state, kind: "script", text: "空の棚が並ぶ部屋" });
  const placeState = randomUUID();
  setup.edges.push({
    id: placeState,
    kind: "status",
    role: "content",
    source: room,
    target: state,
    period: { from: 0 },
  });
  await f.store.commit(
    await f.store.claim(f.graph, randomUUID()),
    f.store.context(f.graph),
    { commitId: randomUUID(), at: 0, changes: setup },
  );
  await at(hall, "架空の礼拝堂にいる");
  const dice = vi.mocked(diceRuntime.rollDice).mockReturnValue(3);
  mockCraft();
  for (const n of [1, 2])
    await f.send(0, {
      command: "apply",
      expectedSp: 1,
      dependencies: [],
      action: {
        type: "state",
        targetId: actor,
        text: `燭台を棚へ片付ける（${n}回目）`,
        description: `片付けを${n}回終えた`,
        performed: `燭台を棚へ片付けた（${n}回目）`,
        effects: [{ targetId: actor, states: [] }],
      },
    });
  await at(room, "架空の小部屋にいる");
  const scores: Record<string, number> = {};
  type Sent = {
    grants: { person: string; storage: string; limitSlots: number }[];
    evidence?: { type: string; place?: { id: string } }[];
    evidenceNote?: string;
  };
  const sent: { state: Sent; questions: string[] }[] = [];
  const hooks: { asked?: (() => Promise<unknown>) | undefined } = {};
  const model = new LlmClient(
    db,
    {
      ...modelEnvironment(randomUUID()),
      OPENROUTER_API_KEY: "fixture",
      LLM_DECISION_MODEL: "fixture/decision",
    },
    async (_url, options) => {
      const wire = fixtureBody(options);
      const questions = Object.keys(wire.questions);
      sent.push({ state: wire.state as Sent, questions });
      return Response.json({
        id: randomUUID(),
        model: wire.model,
        answers: Object.fromEntries(
          questions.map((k) => [
            k,
            { noul: { ...craftScores, ...scores }[k] ?? 0 },
          ]),
        ),
        usage: { input_tokens: 1, output_tokens: 1, cost: 0.000001 },
      });
    },
  );
  await model.ledger.setup();
  mockCraft().mockImplementation(async (...args) => {
    const answers = await model.decide(...args);
    if ("storageConflict" in args[3]) await hooks.asked?.();
    return answers;
  });
  dice.mockClear();
  const request = (evidence: string[]) => ({
    template: "craft" as const,
    requestId: randomUUID(),
    picks: { product: "grant", slots: "5" },
    evidence,
  });
  const send = async (evidence: string[]) =>
    access.botCommand(user, f.world, await chosen(f, 0, request(evidence)));
  const candidates = (await access.botChoices(user, f.world, request([])))
    .evidence;
  const demos = candidates
    .filter((e) => e.kind === "experience")
    .sort((a, b) => a.detail!.localeCompare(b.detail!))
    .map((e) => e.id);
  expect(demos).toHaveLength(2);
  const remaining = async () =>
    (await access.botPlay.dailySp(f.world, actor)).remaining;
  const registered = async () =>
    (await readBelongings(f.store.context(f.graph), actor)).storages.find(
      (s) => s.id === room,
    );
  const visibility = async (id: string) => {
    const node = (await f.store.context(f.graph).node(id))!;
    return {
      show: () => revise(node),
      hide: () => revise({ ...node, viewers: [] }),
    };
  };
  return {
    f,
    user,
    room,
    hall,
    placeState,
    demos,
    dice,
    scores,
    sent,
    hooks,
    request,
    send,
    remaining,
    registered,
    record: await visibility(state),
    past: await visibility(hall),
  };
}
