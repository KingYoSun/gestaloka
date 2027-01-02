import { randomUUID } from "node:crypto";
import { InventoryBundleCommand, type WorldNode } from "@gestaloka/contracts";
import { WorldContext } from "@gestaloka/server/world";
import { describe, expect, test, vi } from "vitest";
import { createApp } from "../../apps/api/src/app.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
type Item = Omit<Extract<WorldNode, { kind: "existence" }>, "id" | "kind">;
type Move = [
  item: string,
  from: string,
  to: string,
  count?: number | undefined,
];
type Payment = { seriesId: string; label: string; count: number };
const ways = ["同席", "後から"] as const;
type Way = (typeof ways)[number];

// 0番が申請し、1番が受け取る。枠の制限は有効で、上限は手持ち30枠、標準は30個で1枠。
async function stage(way: Way, players = 2, enabled = true) {
  const { access, auth, isolated } = botPlay;
  const f = await botPlay.fixture(players);
  await f.store.configureInventory(f.graph, enabled);
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const [sender, viewer] = f.actors as [string, string];
  const commit = async (
    holder: string,
    items: Item[],
    attached = false,
  ): Promise<string[]> => {
    const commitId = randomUUID(),
      nodes = items.map((item) => ({
        ...item,
        id: randomUUID(),
        kind: "existence" as const,
      })),
      states = attached ? nodes.map(() => randomUUID()) : [];
    await f.store.commit(
      await f.store.claim(f.graph, commitId),
      f.store.context(f.graph),
      {
        commitId,
        at: 0,
        changes: {
          nodes: [
            ...nodes,
            ...states.map((id) => ({
              id,
              kind: "script" as const,
              text: "身に付けている",
            })),
          ],
          edges: [
            ...nodes.map(({ id }) => ({
              id: randomUUID(),
              kind: "has" as const,
              source: holder,
              target: id,
              period: { from: 0 },
            })),
            ...states.map((id, i) => ({
              id: randomUUID(),
              kind: "status" as const,
              role: "content" as const,
              source: holder,
              target: id,
              period: { from: 0 },
              stateOrigin: {
                requestId: randomUUID(),
                actorId: holder,
                attachedItemId: nodes[i]!.id,
              },
            })),
          ],
          revisions: [],
          endEdges: [],
        },
        management: {
          editorId: f.admin.id,
          reason: "持ち物を用意",
          requestHash: "c".repeat(64),
        },
      },
    );
    return nodes.map(({ id }) => id);
  };
  const fill = (count: number, holder = viewer) =>
    commit(
      holder,
      Array.from({ length: count }, (_, i) => ({ text: `小石${i}` })),
    );
  if (way === "同席")
    for (const i of f.actors.keys())
      if (i) {
        await f.move(i, f.place, i);
        await f.send(i, { command: "contact", targetId: sender });
      }
  const request = async (input: Record<string, unknown>, by = 0) => {
    if (way === "同席") await botPlay.giveTurn(f, by);
    const reply = await f.send(by, input);
    expect(reply).toMatchObject({
      state: way === "同席" ? "receiving" : "pending",
    });
    return reply.applicationId as string;
  };
  return {
    ...f,
    app,
    db: isolated.databases.postgres,
    sender,
    viewer,
    commit,
    fill,
    request,
    give: (...moves: Move[]) =>
      request({
        command: "update",
        text: "品を渡す",
        operations: moves.map(([item, from, to, count]) => ({
          type: "move",
          item,
          from,
          to,
          ...(count && { count }),
          basis: "手渡す",
        })),
        dependencies: [],
      }),
    // 系列品を代価にした交換。
    exchange: ([item, from, to, count]: Move, payment: Payment) =>
      request({
        command: "apply",
        expectedSp: 0,
        dependencies: [],
        action: {
          type: "direct",
          text: "品を交換したい",
          operations: [
            {
              type: "move",
              item,
              from,
              to,
              ...(count && { count }),
              basis: "渡す品",
            },
          ],
          payment: { ...payment, from: to, to: from, basis: "代価" },
        },
      }),
    // 払う側から申請し、品を渡す本人が受領を判断する（ADR-157）。
    sell: async (item: string, from = viewer) => {
      const seriesId = randomUUID();
      await commit(sender, [{ text: "記念の貨幣", count: 5, seriesId }]);
      return request({
        command: "apply",
        expectedSp: 0,
        dependencies: [],
        action: {
          type: "direct",
          text: "代価を払って品を受け取りたい",
          operations: [
            { type: "move", item, from, to: sender, basis: "受け取る品" },
          ],
          payment: {
            seriesId,
            label: "記念の貨幣",
            count: 1,
            from: sender,
            to: viewer,
            basis: "代価",
          },
        },
      });
    },
    drop: (...items: string[]) =>
      f.apply(items.map((id) => ({ type: "consume", id }))),
    read: async (application: string, i = 1, actor: string = f.actors[i]!) => {
      const response = await app.inject({
        method: "GET",
        url: `/api/worlds/${f.world}/receiving-slots?actorId=${actor}&applicationId=${application}`,
        headers: { cookie: f.people[i]!.cookie },
      });
      return { http: response.statusCode, ...response.json<object>() };
    },
    accept: async (applicationId: string, i = 1) => {
      const reply = JSON.stringify(
        await f
          .send(i, { command: "receive", applicationId, accept: true })
          .catch((error: Error) => ({ ...error, message: error.message })),
      );
      return /"(state|outcome)":"accepted"/.test(reply)
        ? "成立"
        : /持てます|INVENTORY_CAPACITY_EXCEEDED/.test(reply)
          ? "枠不足"
          : /"(state|outcome)":"(pending|waiting)"/.test(reply)
            ? "ほかの人を待つ"
            : `不成立: ${reply}`;
    },
  };
}
type Stage = Awaited<ReturnType<typeof stage>>;
const shown = (
  free: number | null,
  needed: number | null,
  storage?: string,
) => ({ http: 200, slots: [{ ...(storage && { storage }), free, needed }] });
const nothing = { http: 200, slots: [] };
const herb = (count: number, item: Partial<Item> = {}): Item => ({
  text: "薬草",
  count,
  ...item,
});

// 申請の時点でも枠を検査するので、足りない例は申請の後で持ち物を増やす。
type Case = {
  before: number;
  after?: number;
  held?: Item[];
  arrive: [Item, number?][];
  show: [number, number | null];
  result: "成立" | "枠不足";
};
const cases: [string, Case][] = [
  [
    "1: 空きのある人へ一点物",
    {
      before: 28,
      arrive: [[{ text: "銀の鍵" }]],
      show: [2, 1],
      result: "成立",
    },
  ],
  [
    "2: 満杯の人へ一点物",
    {
      before: 29,
      after: 1,
      arrive: [[{ text: "銀の鍵" }]],
      show: [0, 1],
      result: "枠不足",
    },
  ],
  [
    "3: 同じ名前の品がない人へ1個",
    { before: 28, arrive: [[herb(1), 1]], show: [2, 1], result: "成立" },
  ],
  [
    "3: 同じ名前の一点物を持つ人へ1個",
    {
      before: 27,
      held: [{ text: "薬草" }],
      arrive: [[herb(1), 1]],
      show: [2, 1],
      result: "成立",
    },
  ],
  [
    "4: 31個（30個で1枠）",
    { before: 28, arrive: [[herb(31), 31]], show: [2, null], result: "成立" },
  ],
  [
    "4: 31個（上限なし）",
    {
      before: 28,
      arrive: [[herb(31, { unitsPerSlot: "unlimited" }), 31]],
      show: [2, null],
      result: "成立",
    },
  ],
  [
    "5: 手持ちと同じ薬草",
    {
      before: 28,
      after: 1,
      held: [herb(20)],
      arrive: [[herb(10), 10]],
      show: [0, null],
      result: "成立",
    },
  ],
  [
    "5: 手持ちと同じ薬草を1個",
    {
      before: 28,
      after: 1,
      held: [herb(20)],
      arrive: [[herb(1), 1]],
      show: [0, null],
      result: "成立",
    },
  ],
  [
    "5: 手持ちと系列の違う薬草",
    {
      before: 28,
      after: 1,
      held: [herb(20)],
      arrive: [[herb(10, { seriesId: randomUUID() }), 10]],
      show: [0, null],
      result: "枠不足",
    },
  ],
  [
    "6: 系列の違う薬草を1個ずつ",
    {
      before: 28,
      arrive: [
        [herb(1, { seriesId: randomUUID() }), 1],
        [herb(1, { seriesId: randomUUID() }), 1],
      ],
      show: [2, null],
      result: "成立",
    },
  ],
  [
    "9: 超過中の人へ一点物",
    {
      before: 29,
      after: 2,
      arrive: [[{ text: "銀の鍵" }]],
      show: [0, 1],
      result: "枠不足",
    },
  ],
];

// 表示を読んでから承認し、表示のとおりになるかを確かめる。
async function check(
  s: Stage,
  application: string,
  show: object,
  result: string,
) {
  expect(await s.read(application)).toEqual(show);
  expect(await s.accept(application)).toBe(result);
}

describe.each(ways)("%s", (way) => {
  test.each(cases)(
    "例%s",
    async (_, { before, after, held = [], arrive, show, result }) => {
      const s = await stage(way);
      await s.fill(before);
      await s.commit(s.viewer, held);
      const items = await s.commit(
        s.sender,
        arrive.map(([item]) => item),
      );
      const application = await s.give(
        ...items.map((id, i): Move => [id, s.sender, s.viewer, arrive[i]![1]]),
      );
      if (after) await s.fill(after);
      await check(s, application, shown(...show), result);
    },
  );

  // 同席では残り1個の束に個数が出ないので、一点物と見分けない。後からの受領では個数が出る。
  test.each<[string, Item[], [number | null, string], [number | null, string]]>(
    [
      ["手持ちと同じ薬草1個", [herb(1)], [null, "成立"], [null, "成立"]],
      [
        "手持ちと同じ名前の一点物",
        [{ text: "薬草" }],
        [null, "枠不足"],
        [1, "枠不足"],
      ],
      [
        "同じ名前の一点物を2つ",
        [{ text: "銀の鍵" }, { text: "銀の鍵" }],
        [null, "枠不足"],
        [2, "枠不足"],
      ],
    ],
  )("例25: 個数を書かずに%s", async (_, arrive, live, later) => {
    const s = await stage(way);
    await s.fill(27);
    await s.commit(s.viewer, [herb(20)]);
    const items = await s.commit(s.sender, arrive);
    const application = await s.give(
      ...items.map((id): Move => [id, s.sender, s.viewer]),
    );
    await s.fill(2);
    const [needed, result] = way === "同席" ? live : later;
    await check(s, application, shown(0, needed), result);
  });

  test.each([
    ["7: 一点物どうしの交換", 30, 0, "成立"],
    ["9: 超過中の人の一点物どうしの交換", 31, 0, "成立"],
  ])("例%s", async (_, used, needed, result) => {
    const s = await stage(way);
    const [own] = await s.fill(used);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give(
      [key!, s.sender, s.viewer],
      [own!, s.viewer, s.sender],
    );
    await check(s, application, shown(0, needed), result);
  });

  test.each([
    ["7: 満杯の人が一点物を渡す", 30],
    ["9: 超過中の人が一点物を渡す", 31],
  ])("例%s、払う側からの交換", async (_, used) => {
    const s = await stage(way);
    const [own] = await s.fill(used);
    await check(s, await s.sell(own!), shown(0, 0), "成立");
  });

  test("例7: 保管先の品を渡す、払う側からの交換では、手持ちの枠は空かない", async () => {
    const s = await stage(way);
    await s.fill(30);
    await s.apply([
      { type: "grant", storage: s.place, person: s.viewer, basis: "登録" },
    ]);
    const [stored] = await s.commit(s.place, [{ text: "銀の鍵" }]);
    const application = await s.sell(stored!, s.place);
    await check(s, application, shown(0, 1), "枠不足");
  });

  test("例7: 会話の売買でも、本人が払う一点物の枠を数える", async () => {
    const s = await stage(way);
    await s.fill(28);
    // 売買は束なら必ず個数を出すので、個数のない品は同じ名前の束があっても一点物。
    await s.commit(s.viewer, [
      { text: "古い地図" },
      { text: "銀の鍵", count: 5 },
    ]);
    await s.commit(s.sender, [{ text: "銀の鍵" }]);
    await botPlay.auth.operations.execute(
      s.admin.id,
      randomUUID(),
      {
        operation: "npcs.put",
        worldId: s.world,
        actorId: s.sender,
        controller: "bot",
        userId: s.people[0]!.id,
        reason: "架空の売り手を担当",
      },
      { players: botPlay.access.players },
    );
    const application = await s.request({
      command: "offer-exchange",
      buyerId: s.viewer,
      itemLabel: "銀の鍵",
      count: 1,
      paymentLabel: "古い地図",
      paymentCount: 1,
    });
    await check(s, application, shown(0, 0), "成立");
  });

  // 系列品の交換は、申請の時点では枠を検査しない。
  test.each([
    ["8: 上限なしの束の一部を払っても枠は空かない", 500, 29, 0, 1, "枠不足"],
    ["7: 代価の束を払い切ると枠が空く", 400, 29, 0, 0, "成立"],
    ["16: 代価が足りない", 399, 28, 1, null, "不成立"],
  ] as const)("例%s", async (_, coins, others, free, needed, result) => {
    const s = await stage(way);
    const seriesId = randomUUID();
    await s.fill(others);
    await s.commit(s.viewer, [
      { text: "銅貨", count: coins, seriesId, unitsPerSlot: "unlimited" },
    ]);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.exchange([key!, s.sender, s.viewer], {
      seriesId,
      label: "銅貨",
      count: 400,
    });
    expect(await s.read(application)).toEqual(shown(free, needed));
    expect(await s.accept(application)).toMatch(new RegExp("^" + result));
  });

  test("例10: 身に付けた袋を代価に渡すと、増えていた上限も減る", async () => {
    const s = await stage(way);
    await s.fill(34);
    const [bag] = await s.commit(
      s.viewer,
      [{ text: "背負い袋", carrySlots: 10 }],
      true,
    );
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give(
      [key!, s.sender, s.viewer],
      [bag!, s.viewer, s.sender],
    );
    await check(s, application, shown(0, 0), "成立");
  });

  test("例10: 身に付けた袋を渡す、払う側からの交換でも、増えていた上限が減る", async () => {
    const s = await stage(way);
    await s.fill(34);
    const [bag] = await s.commit(
      s.viewer,
      [{ text: "背負い袋", carrySlots: 10 }],
      true,
    );
    await check(s, await s.sell(bag!), shown(0, 0), "成立");
  });

  test.each([
    ["手持ちに空きがある", 27, 2, "成立"],
    ["手持ちが満杯", 28, 1, "枠不足"],
  ] as const)(
    "例11: 手に持つ箱を保管先に登録していれば、箱と手持ちの両方の枠を示す（%s）",
    async (_, stones, free, result) => {
      const s = await stage(way);
      const [box] = await s.commit(s.viewer, [{ text: "木箱" }]);
      // 管理操作ではなく、本人の行動で登録する。
      botPlay.mockCraft();
      if (way === "同席") await botPlay.giveTurn(s, 1);
      expect(
        await s.send(1, {
          command: "update",
          text: "持ち歩く木箱を保管先にする",
          operations: [
            {
              type: "grant",
              person: s.viewer,
              storage: box,
              limitSlots: 5,
              basis: "木箱を整理して使う",
            },
          ],
          dependencies: [],
        }),
      ).toMatchObject({ outcome: { success: true } });
      await s.fill(stones);
      const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
      const application = await s.give([key!, s.sender, box!]);
      await s.fill(1);
      await check(
        s,
        application,
        {
          http: 200,
          slots: [
            { storage: "木箱", free: 5, needed: 1 },
            { free: free - 1, needed: 1 },
          ],
        },
        result,
      );
    },
  );

  test("例11: 登録した保管先で受け取る時は、その保管先の枠を示す", async () => {
    const s = await stage(way);
    await s.fill(30);
    await s.apply([
      { type: "grant", storage: s.place, person: s.viewer, basis: "登録" },
    ]);
    await s.commit(s.place, [{ text: "資材", count: 148 * 30 }]);
    const itemIds = await s.fill(5, s.place);
    await botPlay.access.editInventoryBundle(
      s.people[1]!.id,
      s.world,
      InventoryBundleCommand.parse({
        requestId: randomUUID(),
        storageId: s.place,
        action: "create",
        label: "小石",
        itemIds,
      }),
      s.viewer,
    );
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give([key!, s.sender, s.place]);
    await check(s, application, shown(1, 1, "広場"), "成立");
  });

  test("受け取る先が2つある時は、先ごとに並べ、1つでも数えられなければどちらも不明とする", async () => {
    const s = await stage(way);
    await s.fill(28);
    await s.apply([
      { type: "grant", storage: s.place, person: s.viewer, basis: "登録" },
    ]);
    const [key, map, herbs] = await s.commit(s.sender, [
      { text: "銀の鍵" },
      { text: "古い地図" },
      herb(2),
    ]);
    const both = await s.give(
      [key!, s.sender, s.viewer],
      [map!, s.sender, s.place],
    );
    expect(await s.read(both)).toEqual({
      http: 200,
      slots: [
        { free: 2, needed: 1 },
        { storage: "広場", free: 150, needed: 1 },
      ],
    });
    expect(await s.accept(both)).toBe("成立");
    const [coin] = await s.commit(s.sender, [{ text: "記念の貨幣" }]);
    const unclear = await s.give(
      [coin!, s.sender, s.viewer],
      [herbs!, s.sender, s.place, 2],
    );
    expect(await s.read(unclear)).toEqual({
      http: 200,
      slots: [
        { free: 1, needed: null },
        { storage: "広場", free: 149, needed: null },
      ],
    });
  });

  test.each([
    ["中に3枠分が入った箱", 3, "枠不足"],
    ["空の箱", 0, "成立"],
  ])("例12: %s", async (_, contents, result) => {
    const s = await stage(way);
    await s.fill(20);
    const [box] = await s.commit(s.sender, [{ text: "木箱" }]);
    await s.fill(contents, box);
    const application = await s.give([box!, s.sender, s.viewer]);
    await s.fill(9);
    await check(s, application, shown(1, 1), result);
  });

  test("例13・20: 複数人の受領では本人の分だけを示し、ほかの人には申請がない時と同じ応答を返す", async () => {
    const s = await stage(way, 4);
    const other = s.actors[2]!;
    await s.fill(29);
    await s.fill(25, other);
    const [key, map] = await s.commit(s.sender, [
      { text: "銀の鍵" },
      { text: "古い地図" },
    ]);
    const application = await s.give(
      [key!, s.sender, s.viewer],
      [map!, s.sender, other],
    );
    await s.fill(1);
    expect(await s.read(application)).toEqual(shown(0, 1));
    expect(await s.read(application, 2)).toEqual(shown(5, 1));
    for (const i of [0, 3]) {
      expect(await s.read(application, i)).toEqual(nothing);
      expect(await s.read(randomUUID(), i)).toEqual(nothing);
      const borrowed = await s.read(application, i, s.viewer);
      expect(borrowed.http).toBe(404);
      expect(borrowed).toEqual(await s.read(randomUUID(), i, s.viewer));
    }
    expect(await s.accept(application, 2)).toBe("ほかの人を待つ");
    expect(await s.read(application, 2)).toEqual(nothing);
    await check(s, application, shown(0, 1), "枠不足");
  });

  test("例14: 申請の後で相手が品を手放しても、表示は変わらない", async () => {
    const s = await stage(way);
    await s.fill(28);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give([key!, s.sender, s.viewer]);
    expect(await s.read(application)).toEqual(shown(2, 1));
    await s.drop(key!);
    expect(await s.read(application)).toEqual(shown(2, 1));
    expect(await s.accept(application)).toMatch(/^不成立/);
  });

  test("例15: 代価を受け取る相手の枠不足は、本人の表示に出さない", async () => {
    const s = await stage(way);
    const seriesId = randomUUID();
    await s.fill(28);
    await s.commit(s.viewer, [{ text: "銅貨", count: 9, seriesId }]);
    await s.fill(29, s.sender);
    const [herbs] = await s.commit(s.sender, [herb(5)]);
    const application = await s.exchange([herbs!, s.sender, s.viewer, 1], {
      seriesId,
      label: "銅貨",
      count: 3,
    });
    await check(s, application, shown(1, 1), "枠不足");
  });

  test("例17: 読めない間は不明とし、次に読めた時に直る。品が入らない申請では、読めなくても出さない", async () => {
    const s = await stage(way);
    const [own] = await s.fill(28);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const receive = await s.give([key!, s.sender, s.viewer]);
    const broken = vi
      .spyOn(WorldContext.prototype, "checkInventory")
      .mockRejectedValue(new Error("世界を読めない"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await s.read(receive)).toEqual(shown(null, null));
    broken.mockRestore();
    await check(s, receive, shown(2, 1), "成立");
    const hand = await s.give([own!, s.viewer, s.sender]);
    expect(await s.read(hand)).toEqual(nothing);
    vi.spyOn(WorldContext.prototype, "inventorySettings").mockRejectedValue(
      new Error("世界を読めない"),
    );
    expect(await s.read(hand)).toEqual(nothing);
  });

  test("例19・21: 持ち物を手放すと表示が変わり、何度読んでも何も増えない", async () => {
    const s = await stage(way);
    await s.fill(29);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give([key!, s.sender, s.viewer]);
    const [extra] = await s.fill(1);
    const counts = async () => [
      (
        await s.db.query(
          `SELECT (SELECT count(*) FROM play_application) AS applications,
           (SELECT count(*) FROM player_notice) AS notices,
           (SELECT count(*) FROM bot_request) AS requests,
           (SELECT json_agg(data) FROM bot_session WHERE world_id=$1)::text AS sessions`,
          [s.world],
        )
      ).rows,
      (
        await botPlay.isolated.databases.graph.executeQuery(
          "MATCH (g:WorldGuard {worldId:$world}) RETURN g.key AS key,g.version AS version ORDER BY key",
          { world: s.graph },
        )
      ).records.map((row) => row.toObject()),
    ];
    const before = await counts();
    for (let i = 0; i < 10; i++)
      expect(await s.read(application)).toEqual(shown(0, 1));
    expect(await counts()).toEqual(before);
    expect(s.calls).not.toHaveBeenCalled();
    await s.drop(extra!);
    await check(s, application, shown(1, 1), "成立");
  });

  test("例23: 枠の制限が無効な世界では何も出さない", async () => {
    const s = await stage(way, 2, false);
    await s.fill(30);
    const [key] = await s.commit(s.sender, [{ text: "銀の鍵" }]);
    const application = await s.give([key!, s.sender, s.viewer]);
    await check(s, application, nothing, "成立");
  });
});

test("同席で作って渡す品は束なら必ず個数が出るので、個数がなければ一点物と数える", async () => {
  const s = await stage("同席");
  botPlay.mockCraft();
  await s.fill(28);
  await s.commit(s.viewer, [herb(20)]);
  const application = await s.request({
    command: "update",
    text: "薬草の標本を作って渡す",
    operations: [
      {
        type: "create",
        label: "薬草",
        holder: s.viewer,
        basis: "作って渡す",
      },
    ],
    dependencies: [],
  });
  await s.fill(1);
  await check(s, application, shown(0, 1), "枠不足");
});
