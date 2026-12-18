import type { ConditionExpression, WorldEdge } from "@gestaloka/contracts";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { orderProductionStatus } from "../../packages/server/src/runtime/npc-task-result.js";
import { stateLifetimes } from "../../packages/server/src/runtime/state-lifetime.js";
import { endingStates } from "../../packages/server/src/runtime/status-changes.js";
import type { WorldContext } from "../../packages/server/src/world/store.js";

const [viewer, foe, place, script, event, condition, stateId] = Array.from(
  { length: 7 },
  () => randomUUID(),
) as [string, string, string, string, string, string, string];

const read = async (
  edge: Partial<WorldEdge>,
  expression?: ConditionExpression,
  witnessed = true,
) => {
  const nodes = new Map(
    Object.entries({
      [viewer]: { text: "ミオ" },
      [foe]: { text: "レン" },
      [place]: { text: "蔵" },
      [condition]: { kind: "condition", stateId, expression },
    }),
  );
  const context = {
    outgoingRelations: async () =>
      new Map([[script, expression ? [{ target: condition }] : []]]),
    nodes: async (ids: string[]) =>
      new Map(ids.map((id) => [id, nodes.get(id)])),
    node: async (id: string) => nodes.get(id),
    edge: async () => undefined,
    relations: async (_id: string, kind: string) =>
      kind === "status"
        ? [{ role: "about", target: event }]
        : [{ source: witnessed ? viewer : foe }],
  } as unknown as WorldContext;
  const state = {
    id: stateId,
    kind: "status",
    role: "content",
    source: viewer,
    target: script,
    period: { from: 0 },
    ...edge,
  } as WorldEdge;
  return (await stateLifetimes(context, [state], viewer, new Map(), 0)).get(
    stateId,
  );
};

test("期限は日本時間で書き、自動で終わらない状態には説明を付けない", async () => {
  expect(await read({})).toBe("");
  expect(
    await read({ period: { from: 0, until: Date.UTC(2026, 11, 4, 3) } }),
  ).toBe("2026/12/4 12:00:00（日本時間）まで続く");
});

test("注文の到着予約も日本時間と明記して担当NPCに渡す", () => {
  expect(
    orderProductionStatus("薬", { outcome: "pending" } as never, {
      dueAt: "2026-12-09T14:30:00.000Z",
    }),
  ).toBe(
    "「薬」は手配済みで、到着を待っています。到着予約は2026/12/9 23:30:00（日本時間）です。",
  );
});

test("継続条件の人物名は、状態を起こした出来事を見た人にだけ出す", async () => {
  const expression: ConditionExpression = {
    any: [
      { eq: [`${foe}.directPlaceId`, `${viewer}.directPlaceId`] },
      { eq: [`${viewer}.directPlaceId`, place] },
    ],
  };
  expect(await read({}, expression)).toBe(
    "レンとミオが同じ場所にいる、またはミオが蔵にいる間だけ続く",
  );
  expect(await read({}, expression, false)).toBe(
    "相手とミオが同じ場所にいる、またはミオが蔵にいる間だけ続く",
  );
});

test("同じ本文の終了対象は関係ごとに付与者と制約を復元し、見えない相手のIDを渡さない", async () => {
  const first: WorldEdge = {
    id: stateId,
    kind: "status",
    role: "content",
    source: viewer,
    target: script,
    period: { from: 10 },
    stateOrigin: { actorId: viewer, requestId: randomUUID() },
  };
  const second: WorldEdge = {
    ...first,
    id: randomUUID(),
    target: randomUUID(),
    period: { from: 5, until: 25 },
    stateOrigin: {
      actorId: foe,
      requestId: randomUUID(),
      affectsMovement: true,
    },
    commandRestrictions: ["move"],
    release: "見張りの交代後に解かれる。",
  };
  const picks = { state: second.id, state2: first.id };
  const changes = {
    nodes: [],
    edges: [],
    revisions: [],
    endEdges: [second.id, first.id],
  };
  const nodes = [first, second].map((e) => ({
    id: e.target,
    kind: "script" as const,
    text: "門の前で待機している。",
  }));
  const lifetime = await read(
    {},
    { eq: [`${foe}.directPlaceId`, `${viewer}.directPlaceId`] },
    false,
  );
  const facts = (edge = second, at = 10) =>
    endingStates(
      { actor: viewer, picks },
      changes,
      new Map([
        [first.id, first],
        [edge.id, edge],
      ]),
      new Map(nodes.map((n) => [n.id, n])),
      new Map([
        [first.id, ""],
        [second.id, lifetime!],
      ]),
      at,
    );
  const result = facts();
  expect(result).toMatchObject([
    {
      id: second.id,
      creator: "other",
      since: 5,
      until: 25,
      lifetime: "相手とミオが同じ場所にいる間だけ続く",
      commandRestrictions: ["move"],
      affectsMovement: true,
      release: second.release,
    },
    { id: first.id, creator: "self", since: 10, attached: false },
  ]);
  expect(JSON.stringify(result)).not.toContain(foe);
  expect(facts({ ...second, stateOrigin: undefined })?.[0]?.creator).toBe(
    "unknown",
  );
  expect(facts({ ...second, source: foe })).toBeUndefined();
  expect(facts({ ...second, text: "system:strict-review" })).toBeUndefined();
  expect(facts(second, 25)).toBeUndefined();
  changes.endEdges.reverse();
  expect(facts()).toBeUndefined();
});
