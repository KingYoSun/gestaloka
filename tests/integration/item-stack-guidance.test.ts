import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import {
  directPlaces,
  linkRoute,
} from "../../packages/server/src/world/locations.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { fixture, giveTurn, registerStorage } = botPlay;
type Fixture = Awaited<ReturnType<typeof fixture>>;

const move = (item: string, from: string, to: string, count = 1) => ({
  type: "move",
  item,
  from,
  to,
  count,
  basis: "砂糖を移す",
});

async function sugar(
  f: Fixture,
  holder: string,
  count: number,
  basis = "粉屋で買った",
) {
  const { changes } = await f.apply([
    { type: "create", label: "砂糖", holder, count, basis },
  ]);
  return changes.nodes.find((n) => n.text === "砂糖")!.id;
}

async function split(
  f: Fixture,
  item: string,
  from: string,
  to: string,
  count: number,
) {
  const { changes } = await f.apply([move(item, from, to, count)]);
  return changes.nodes.find((n) => n.text === "砂糖")!.id;
}

async function transfer(
  f: Fixture,
  player: number,
  operations: ReturnType<typeof move>[],
  later = false,
) {
  await giveTurn(f, player);
  return f.send(player, {
    command: "update",
    text: "砂糖を移す",
    operations,
    dependencies: [],
    ...(later && {
      deferredUntil: new Date(Date.now() + 60_000).toISOString(),
    }),
  });
}

const approve = (f: Fixture, player: number, applicationId: unknown) =>
  f.send(player, { command: "receive", applicationId, accept: true });

const guidance = (id: string) => `同じ品の束にまとまりました。以後は品ID ${id}`;

test("#1872 自分の保管先へ置いた品は確定後のIDで渡せ、古いIDを断る文は原因で変わらない", async () => {
  const f = await fixture();
  const [a, b] = f.actors as [string, string];
  const context = () => f.store.context(f.graph);
  await registerStorage(f, a, f.place);
  await registerStorage(f, b, f.far);
  const batch = await sugar(f, b, 5);
  const shelf = await split(f, batch, b, f.place, 3);
  const source = await split(f, batch, b, a, 1);
  const hidden = await sugar(f, f.far, 1);
  const placed = await transfer(f, 0, [move(source, a, f.place)]);
  expect(placed.items).toEqual([
    {
      itemId: shelf,
      label: "砂糖",
      count: 1,
      holding: { fromId: a, toId: f.place },
    },
  ]);
  expect(await context().node(shelf)).toMatchObject({ count: 4 });
  expect(await context().holding(source)).toBeUndefined();
  expect
    .soft(placed.action)
    .toMatchObject({ message: expect.stringContaining(guidance(shelf)) });

  const subjectMessages = new Set<string>();
  for (const targetId of [source, randomUUID(), hidden]) {
    await giveTurn(f, 0);
    const rejected = f.send(0, {
      command: "search",
      query: { kind: "subject", targetId },
    });
    await expect(rejected).rejects.toMatchObject({
      code: "MATERIAL_NOT_AVAILABLE",
    });
    await rejected.catch((error: Error) => subjectMessages.add(error.message));
    await expect.soft(rejected).rejects.toMatchObject({
      message: expect.stringMatching(
        /可能性があります。確定時の結果の明細、本人検索.*周囲の検索.*登録した人だけ/,
      ),
    });
  }
  expect(subjectMessages.size).toBe(1);

  const consumed = await sugar(f, f.place, 1, "加熱用");
  await f.apply([{ type: "consume", id: consumed, count: 1 }]);
  const carried = await sugar(f, f.place, 1, "砂糖袋");
  await sugar(f, b, 3, "砂糖袋");
  await f.apply([move(carried, f.place, b)]);
  const moveMessages = new Set<string>();
  for (const item of [source, consumed, carried]) {
    expect(await context().holding(item)).toBeUndefined();
    const rejected = transfer(f, 0, [move(item, f.place, b)]);
    await expect(rejected).rejects.toMatchObject({ code: "HOLD_NOT_RECORDED" });
    await rejected.catch((error: Error) => moveMessages.add(error.message));
    await expect.soft(rejected).rejects.toMatchObject({
      message: expect.stringMatching(
        /可能性があります。確定時の結果の明細、本人検索.*周囲の検索.*登録した人だけ/,
      ),
    });
  }
  expect(moveMessages.size).toBe(1);

  await f.send(1, { command: "contact", targetId: a });
  expect(await transfer(f, 0, [move(shelf, f.place, b)])).toMatchObject({
    state: "receiving",
  });
});

test("#1872 ほかの人の保管先へ置く時間差の受領では、双方に確定後のIDを案内する", async () => {
  const f = await fixture();
  const [a, b] = f.actors as [string, string];
  await registerStorage(f, b, f.place);
  const stock = await sugar(f, a, 4);
  const shelf = await split(f, stock, a, f.place, 3);
  const pending = await transfer(f, 0, [move(stock, a, f.place)], true);
  expect(pending).toMatchObject({ state: "pending" });
  const accepted = await approve(f, 1, pending.applicationId);
  expect(accepted).toMatchObject({
    state: "accepted",
    items: [{ itemId: shelf, holding: { fromId: a, toId: f.place } }],
  });
  expect
    .soft(accepted.action)
    .toMatchObject({ message: expect.stringContaining(guidance(shelf)) });
  const { notices } = await botPlay.access.notices(f.people[0]!.id, f.world, a);
  const settled = notices.find(({ text }) =>
    text.includes(String(pending.applicationId)),
  );
  expect(settled).toBeDefined();
  expect.soft(settled?.text).toContain(guidance(shelf));
});

test("#1872 同席者へ渡すときは、初めての品に案内を出さず、同じ束にまとまったときに案内する", async () => {
  const f = await fixture();
  const [a, b] = f.actors as [string, string];
  const stock = await sugar(f, a, 3);
  await f.send(0, { command: "contact", targetId: b });
  const give = async () => {
    const given = await transfer(f, 0, [move(stock, a, b)]);
    expect(given).toMatchObject({ state: "receiving" });
    return approve(f, 1, given.applicationId);
  };
  const first = await give();
  const [{ itemId }] = first.items as [{ itemId: string }];
  expect(itemId).not.toBe(stock);
  expect(first.action).toMatchObject({
    message: "「砂糖」を手元に置きました。",
  });

  const second = await give();
  expect(second.items).toMatchObject([
    { itemId, holding: { fromId: a, toId: b } },
  ]);
  expect(second.action).toMatchObject({
    message: expect.stringContaining(guidance(itemId)),
  });
});

test("#1872 同席の受領で一人の束だけにまとまり、第三者の伏せた履歴にはIDを出さない", async () => {
  const f = await fixture();
  const [a, b, c] = f.actors as [string, string, string];
  const stock = await sugar(f, a, 6);
  const bag = await split(f, stock, a, b, 1);
  const different = await sugar(f, c, 3, "市場で買った");
  await f.send(0, { command: "contact", targetId: b });
  await f.move(2, f.place);
  await f.send(2, { command: "contact", targetId: a });
  const given = await transfer(f, 0, [move(stock, a, b), move(stock, a, c)]);
  expect(given).toMatchObject({ state: "receiving" });
  await approve(f, 1, given.applicationId);
  const accepted = await approve(f, 2, given.applicationId);
  const items = accepted.items as {
    itemId: string;
    holding: { toId: string };
  }[];
  expect(items.find(({ holding }) => holding.toId === b)?.itemId).toBe(bag);
  const fresh = items.find(({ holding }) => holding.toId === c)!.itemId;
  expect(fresh).not.toBe(different);
  expect
    .soft(accepted.action)
    .toMatchObject({ message: expect.stringContaining(guidance(bag)) });
  expect(accepted.action).toMatchObject({
    message: expect.not.stringContaining(guidance(fresh)),
  });

  const other = await sugar(f, b, 2, "別の品袋");
  const returnTo = await split(f, other, b, a, 1);
  const exchange = await transfer(f, 0, [move(stock, a, b), move(other, b, a)]);
  expect(exchange).toMatchObject({ state: "receiving" });
  const result = await approve(f, 1, exchange.applicationId);
  expect(result.items).toMatchObject([{ itemId: bag }, { itemId: returnTo }]);
  expect
    .soft(result.action)
    .toMatchObject({ message: expect.stringContaining(guidance(returnTo)) });
  const runtime = botPlay.access.botPlay;
  const archive = await runtime.history(f.world, a);
  const receipts = (history: typeof archive) =>
    history.entries.find(
      ({ payload }) =>
        payload.receiptResult?.applicationId === exchange.applicationId,
    );
  expect
    .soft(receipts(archive)?.payload.receiptResult?.message)
    .toContain(guidance(returnTo));
  // 閲覧者ごとの明細の伏せ方は、同じ確定記録を使って確認する。
  const view = await runtime.historyForViewer(
    f.world,
    c,
    f.people[2]!.id,
    archive,
  );
  const receipt = receipts(view);
  expect(receipt?.payload.receiptResult?.outcome).toBe("accepted");
  expect(receipt?.payload.receiptResult?.message).not.toMatch(
    /まとまりました|品ID/,
  );
  expect(JSON.stringify(receipt)).not.toContain(returnTo);
});

test("#1872 確定前に止まった申請を再送すると、保存した計画から確定後のIDを案内する", async () => {
  const f = await fixture();
  const a = f.actors[0]!;
  await registerStorage(f, a, f.place);
  const source = await sugar(f, a, 4);
  const shelf = await split(f, source, a, f.place, 3);
  await giveTurn(f, 0);
  const requestId = randomUUID();
  const put = () =>
    f.send(0, {
      command: "update",
      requestId,
      text: "棚へ砂糖を置く",
      dependencies: [],
      operations: [move(source, a, f.place)],
    });
  const write = vi
    .spyOn(f.store, "commit")
    .mockRejectedValueOnce(new Error("確定前に接続が切れた"));
  await expect(put()).rejects.toThrow("確定前に接続が切れた");
  expect(write).toHaveBeenCalledOnce();
  write.mockRestore();
  expect(await f.store.receipt(f.graph, requestId)).toBeUndefined();
  const { rows } = await botPlay.isolated.databases.postgres.query<{
    plan: unknown;
  }>("SELECT plan->'plan' AS plan FROM bot_plan WHERE id=$1", [requestId]);
  expect(rows[0]?.plan).toMatchObject({ items: [{ itemId: shelf }] });

  const accepted = await put();
  expect(accepted).toMatchObject({
    state: "accepted",
    items: [{ itemId: shelf }],
  });
  expect(await f.store.context(f.graph).node(shelf)).toMatchObject({
    count: 4,
  });
  expect(accepted.action).toMatchObject({
    message: expect.stringContaining(guidance(shelf)),
  });
});

test("#1872 場所の移動とmoveを一緒に確定すると、まとまった品のIDを案内する", async () => {
  const f = await fixture();
  const a = f.actors[0]!;
  const context = () => f.store.context(f.graph);
  const changes = { nodes: [], revisions: [], edges: [], endEdges: [] };
  const commitId = randomUUID();
  linkRoute(
    changes,
    randomUUID(),
    0,
    [
      { id: f.place, text: "広場" },
      { id: f.far, text: "離れた場所" },
    ],
    "広場から離れた場所へ続く道",
  );
  await f.store.commit(await f.store.claim(f.graph, commitId), context(), {
    commitId,
    at: 0,
    changes,
  });
  await registerStorage(f, a, f.place);
  const source = await sugar(f, a, 4);
  const shelf = await split(f, source, a, f.place, 3);
  await giveTurn(f, 0);
  const accepted = await f.send(0, {
    command: "update",
    text: "棚へ砂糖を置いて、離れた場所へ行く",
    dependencies: [],
    operations: [
      move(source, a, f.place),
      { type: "locate", subjectId: a, text: "離れた場所", aboutIds: [f.far] },
    ],
  });
  expect(accepted).toMatchObject({
    state: "accepted",
    items: [{ itemId: shelf }],
  });
  expect(await directPlaces(context(), a)).toEqual([f.far]);
  expect(await context().node(shelf)).toMatchObject({ count: 4 });
  expect(accepted.action).toMatchObject({
    message: expect.stringContaining(guidance(shelf)),
  });
});
