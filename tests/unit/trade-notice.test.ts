import type { TradeReceipt } from "@gestaloka/contracts";
import { afterEach, expect, test, vi } from "vitest";
import type { z } from "zod";
import { BotPlay } from "../../packages/server/src/runtime/bot-play.js";
import {
  noticeTrade,
  ownParties,
  receiptParties,
  settledBeforeNotices,
  tradeMessage,
} from "../../packages/server/src/runtime/exchange-notice.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [world, seller, buyer, offer, request, reply] = [1, 2, 3, 4, 5, 6].map(
  id,
) as [string, string, string, string, string, string];
const started = "2026-12-31T00:00:00.000Z";
const before = { committedAt: "2026-12-30T23:59:59.999Z" };
const after = { committedAt: "2026-12-31T00:00:00.000Z" };
const trade: z.infer<typeof TradeReceipt> = {
  at: "2026-12-31T03:04:05.000Z",
  role: "buyer",
  counterpart: "記録なし",
  items: [
    { label: "布", count: 3 },
    { label: "糸", count: "記録なし" },
  ],
  payment: [{ label: "青石", count: 9 }],
  unitPrice: "記録なし",
};

afterEach(() => vi.restoreAllMocks());

// 要求の利用者と、今の担当だけを持つ架空のDB。送られた行はそのまま残す。
function fakeDb(
  users: Record<string, string>,
  npcs: Record<string, { controller: string; user: string }> = {},
) {
  const inserted: unknown[][] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    const [first, second, third, fourth] = values as string[];
    let rows: unknown[] = [];
    if (sql.includes("trade_notice_start"))
      rows = Date.parse(started) > Date.parse(first!) ? [{}] : [];
    else if (sql.includes("FOR SHARE")) {
      const npc = npcs[second!];
      rows = npc?.controller === "bot" ? [{ user_id: npc.user }] : [];
    } else if (sql.includes("FROM bot_request")) {
      const [source, actor, user] = [first!, third!, fourth];
      const owner = users[`${source}:${actor}`];
      rows = owner && (owner === user || !npcs[actor]) ? [{}] : [];
    } else if (sql.includes("INSERT INTO exchange_notice"))
      inserted.push(values);
    return { rows, rowCount: rows.length };
  };
  return { db: { query } as never, inserted };
}

test("売買の明細は品目・数量・金額・成立時刻だけを載せ、照会できなければ申請IDだけにする", () => {
  expect(tradeMessage(request, trade)).toBe(
    `買った品の売買が成立しました。品目と数量：布×3、糸（個数は記録なし）。金額：青石×9。成立時刻：2026/12/31 12:04:05（日本時間）（申請ID: ${request}）`,
  );
  expect(tradeMessage(request, { ...trade, role: "seller" })).toMatch(
    /^売った品の/,
  );
  expect(tradeMessage(request, undefined)).toBe(
    `売買が成立しました。明細は、今は照会できません（申請ID: ${request}）`,
  );
});

test("承認で成立する売買は、成立時の本人だと確かめられた側だけに知らせる", async () => {
  const r = {
    id: request,
    sender: seller,
    trade: { terms: { paymentLabel: "青石" } },
  };
  const answer = { actor: buyer, request: reply };
  const users = { [`${request}:${seller}`]: "s", [`${reply}:${buyer}`]: "b" };
  const parties = {
    seller: { actorId: seller, source: request },
    buyer: { actorId: buyer, source: reply },
  };
  const bot = (user: string) => ({ controller: "bot", user });
  const find = (
    npcs: Parameters<typeof fakeDb>[1],
    settled?: typeof after,
    given: Parameters<typeof receiptParties>[2] = r,
    by: Parameters<typeof receiptParties>[3] = answer,
  ) => receiptParties(fakeDb(users, npcs).db, world, given, by, settled);
  expect(await find({})).toEqual([parties.seller, parties.buyer]);
  expect(await find({ [seller]: bot("s"), [buyer]: bot("b") })).toEqual([
    parties.seller,
    parties.buyer,
  ]);
  // 申請の後に担当が替わった側、サーバー担当、承認の要求が分からない側。
  expect(await find({ [seller]: bot("後任") })).toEqual([parties.buyer]);
  expect(await find({ [seller]: { controller: "server", user: "s" } })).toEqual(
    [parties.buyer],
  );
  expect(await find({}, undefined, r, { actor: buyer })).toEqual([
    parties.seller,
  ]);
  // 確定した後の再送では、今の担当が成立時の本人だったかを確かめられない。
  expect(await find({ [seller]: bot("s") }, after)).toEqual([parties.buyer]);
  // 代価のない受け渡しと、始める前に確定していた売買は、今までの通知に任せる。
  expect(await find({}, undefined, { ...r, trade: { terms: {} } })).toBe(
    undefined,
  );
  expect(await find({}, before)).toBe(undefined);
  expect(
    await find({}, undefined, {
      id: request,
      sender: seller,
      seriesExchange: {},
    }),
  ).toHaveLength(2);
});

test("始めた時刻より前に世界で確定した売買だけを、今までの通知に回す", async () => {
  const { db } = fakeDb({});
  expect(await settledBeforeNotices(db, undefined)).toBe(false);
  expect(await settledBeforeNotices(db, before)).toBe(true);
  expect(await settledBeforeNotices(db, after)).toBe(false);
});

test("公開交換は再送でも買い手の本人が分かり、本人の根拠になる出品は売り手の行だけに残す", async () => {
  const { db, inserted } = fakeDb(
    { [`${offer}:${seller}`]: "s", [`${request}:${buyer}`]: "b" },
    {
      [seller]: { controller: "bot", user: "s" },
      [buyer]: { controller: "bot", user: "b" },
    },
  );
  const parties = [
    { actorId: seller, source: offer },
    { actorId: buyer, source: request },
  ];
  expect(await ownParties(db, world, request, parties)).toEqual(parties);
  expect(await ownParties(db, world, request, parties, after)).toEqual([
    parties[1],
  ]);
  const at = new Date(started);
  await noticeTrade(db, world, request, parties, at, offer);
  await noticeTrade(db, world, request, parties, at, offer);
  await noticeTrade(db, world, request, [parties[0]!], at, offer, false);
  const rows = inserted.map(([key, , actor, ...row]) => ({ key, actor, row }));
  expect(rows.map(({ actor, row }) => [actor, ...row])).toEqual([
    [seller, offer, offer, request, at],
    [buyer, null, request, request, at],
    [seller, offer, offer, request, at],
    [buyer, null, request, request, at],
    // 明細を付ける前の通知と同じ行。
    [seller, offer, null, request, at],
  ]);
  // 同じ売買の同じ人物は同じID、別の人物は別のIDになり、再送で増えない。
  expect(new Set(rows.map(({ key }) => key)).size).toBe(2);
});

test("通知の一覧は読むたびに明細を照会し、照会できない行も伏せて返し、後続と別の表を混ぜずに既読にする", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const terms = {
    itemLabel: "菓子",
    count: 1,
    paymentLabel: "木の実",
    paymentCount: 2,
  };
  const row = (n: number, more: object) => ({
    id: id(n),
    at: new Date(started),
    text: null,
    unread: true,
    offer: null,
    request: null,
    ...more,
  });
  const rows = [
    row(20, { request: id(30) }),
    row(21, { request: id(31) }),
    row(22, { request: id(32) }),
    row(23, { request: id(33), offer: terms }),
    // 別の表に同じIDがある。
    row(20, { text: "人物あての知らせ" }),
    row(24, { text: "既読の知らせ", unread: false }),
  ];
  const updates: [string, unknown][] = [];
  const looked: unknown[][] = [];
  const page = await BotPlay.prototype.notices.call(
    {
      pool: {
        query: async (sql: string, values: unknown[]) => {
          const table = /^UPDATE (\w+)/.exec(sql)?.[1];
          if (table) updates.push([table, values[0]]);
          return { rows: table ? [] : rows };
        },
      },
      tradeReceipt: async (...scope: string[]) => {
        looked.push(scope);
        if (scope[3] === id(31)) throw new Error("照会の失敗");
        return scope[3] === id(30) ? { trade } : undefined;
      },
    } as unknown as BotPlay,
    world,
    buyer,
    "b",
  );
  expect(page.notices.map(({ text }) => text)).toEqual([
    tradeMessage(id(30), trade),
    tradeMessage(id(31), undefined),
    tradeMessage(id(32), undefined),
    // 以前の行は、照会せずに今までの文で出す。
    `菓子×1と木の実×2の交換が成立しました（申請ID: ${id(33)}）`,
    "人物あての知らせ",
    "既読の知らせ",
  ]);
  expect(looked).toEqual([30, 31, 32].map((n) => [world, buyer, "b", id(n)]));
  expect(updates).toEqual([
    ["player_notice", [id(20)]],
    ["exchange_notice", [20, 21, 22, 23].map(id)],
  ]);
});
