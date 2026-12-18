import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { Blueprints } from "../../packages/server/src/runtime/blueprints.js";
import { derivedId } from "../../packages/server/src/world/model.js";

type Args = ConstructorParameters<typeof Blueprints>;
const world = randomUUID(),
  actor = randomUUID(),
  place = randomUUID(),
  destination = randomUUID();
const order = {
  id: randomUUID(),
  graph: randomUUID(),
  place_id: place,
  destination,
  text: "紙と糸で帳面を綴じてほしい（行き先：工房）",
  due: new Date(10000),
  requirements: [
    { label: "見回り", usage: "action", count: 1, provided: 0 },
    {
      label: "原本",
      itemId: randomUUID(),
      usage: "tool",
      count: 1,
      provided: 0,
    },
    { label: "紙", usage: "consume", count: 2, provided: 2 },
    { label: "帳面", usage: "consume", count: 3, provided: 1 },
  ],
};
const db = (rows: object[]) =>
  ({ query: vi.fn(async () => ({ rows })) }) as unknown as Args[0];
const build = (pool: Args[0], context: object, decide: Args[4] = vi.fn()) =>
  new Blueprints(
    pool,
    { context: () => context } as unknown as Args[1],
    {} as Args[2],
    () => new Date(5000),
    decide,
  );

test("受注中の未納品だけを元の要件番号で選び、確定時に同じ依頼と残数を再確認する", async () => {
  const pool = db([order]);
  const b = build(pool, {
    nodes: async () =>
      new Map([
        [place, { text: "集会所" }],
        [destination, { text: "工房" }],
      ]),
  });
  const goals = await b.craftGoals(world, actor);
  expect(goals).toHaveLength(1);
  const goal = goals[0]!;
  expect(goal).toMatchObject({
    id: derivedId(`craft-goal:${order.id}:3`),
    label: "帳面",
    remaining: 2,
    instruction: order.text,
    placeId: place,
    destinationId: destination,
    destinationName: "工房",
    detail: expect.stringContaining("集会所"),
  });
  expect(pool.query).toHaveBeenCalledWith(
    expect.stringContaining("r.claimant=$2 AND r.due>$3"),
    [world, actor, new Date(5000)],
  );
  expect(await b.craftGoals(world, actor, goal.id)).toEqual([goal]);
  expect(
    await b.craftGoals(world, actor, derivedId(`craft-goal:${order.id}:1`)),
  ).toEqual([]);
  await b.recheckCraftGoal(db([order]), world, actor, goal);
  for (const rows of [
    [],
    [{ ...order, text: "別の工程" }],
    [
      {
        ...order,
        requirements: order.requirements.map((v) => ({ ...v, provided: 2 })),
      },
    ],
  ]) {
    await expect(
      b.recheckCraftGoal(db(rows), world, actor, goal),
    ).rejects.toMatchObject({
      code: "CHOICE_CHANGED",
    });
  }
});

test("掲示板への納品は名称だけなら従来どおり、仕様つき・別名なら提供する現物の由来と定義を照合する", async () => {
  const need = { label: "帳面", count: 3, provided: 1, usage: "consume" };
  const row = { ...order, requirements: [need], claimant: actor, bare: true };
  const pool = db([row]);
  const w = { id: order.graph, at: 0 };
  const item = {
    id: randomUUID(),
    kind: "existence",
    text: "帳面：紙を綴じた品",
    count: 4,
  };
  const input = {
    command: "provide" as const,
    requestId: randomUUID(),
    reservationId: order.id,
    requirement: 0,
    itemId: item.id,
    count: 1,
  };
  const origin = "製作記録。紙を綴じて表紙をかけた。";
  const definition = { kind: "script", text: "糸で綴じた帳面" };
  const ctx = {
    locationsOf: async () =>
      new Map([
        [
          actor,
          { latest: 1, active: [{ period: { from: 1 }, target: "location" }] },
        ],
      ]),
    outgoingRelations: async () =>
      new Map([
        ["location", [{ role: "about", text: "direct-place", target: place }]],
      ]),
    relations: async (_: string, kind: string) =>
      kind === "has" ? [{ source: actor }] : [],
    holding: async (_: string, first: boolean) => ({
      text: first ? origin : "今回の受け渡しで付けた説明",
    }),
    node: async (id: string) => (id === item.id ? item : definition),
    reserved: async () => 1,
    validate: async () => {},
  };
  const decide = vi.fn<Args[4]>().mockResolvedValue(0.8);
  const b = build(pool, ctx, decide);
  const fit = () => b.fit(world, w, actor, input);
  const quote = (record?: Awaited<ReturnType<typeof fit>>) =>
    b.quote(pool, world, w, actor, input, record);
  expect(await quote(await fit())).toMatchObject({ maxCount: 2 });
  expect(decide).not.toHaveBeenCalled();
  need.label = item.text;
  decide.mockResolvedValueOnce(0.79);
  expect(await quote(await fit())).toMatchObject({
    maxCount: 0,
    reason: { code: "ITEM_MISMATCH" },
  });
  expect(decide).toHaveBeenCalledWith(input.requestId, {
    requirement: need.label,
    item: item.text,
    records: {
      specification: "紙を綴じた品",
      definition: definition.text,
      origin,
    },
  });
  item.text = "手製の冊子";
  const accepted = await fit();
  expect(await quote(accepted)).toMatchObject({
    maxCount: 2,
    remaining: 2,
    reservedCount: 1,
  });
  definition.text = "綴じていない紙の束";
  expect(await quote(accepted)).toMatchObject({
    maxCount: 0,
    reason: { code: "ITEM_MISMATCH" },
  });
  row.due = new Date(5000);
  expect(await quote(await fit())).toMatchObject({
    maxCount: 0,
    reason: { code: "COMMISSION_REQUIRED" },
  });
  expect(decide).toHaveBeenCalledTimes(2);
});
