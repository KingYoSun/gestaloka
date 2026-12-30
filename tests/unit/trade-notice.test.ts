import type { TradeReceipt } from "@gestaloka/contracts";
import { afterEach, expect, test, vi } from "vitest";
import type { z } from "zod";
import { BotPlay } from "../../packages/server/src/runtime/bot-play.js";
import { WorldStore } from "../../packages/server/src/world/store.js";
import {
  exchangeMessage,
  exchangeParties,
  noticeTrade,
  receiptParties,
  settledBeforeNotices,
  tradeMessage,
  tradeNoticeId,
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

// 要求の利用者、今の担当、人物に参加した利用者だけを持つ架空のDB。送られた行はそのまま残す。
// replaced は、担当の割り当てが2回以上ある人物。access は人物への権限で、joined が偽なら参加の記録がない。
type Npc = { controller: string; user: string; replaced?: boolean };
type Access = Record<string, { user: string; joined: boolean }[]>;
function fakeDb(
  users: Record<string, string>,
  npcs: Record<string, Npc> = {},
  access: Access = {},
) {
  const inserted: unknown[][] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    const [first, , third, fourth] = values as string[];
    let rows: unknown[] = [];
    if (sql.includes("trade_notice_start"))
      rows = Date.parse(started) > Date.parse(first!) ? [{}] : [];
    else if (sql.includes("FROM bot_request")) {
      const owner = users[`${first}:${third}`];
      const npc = npcs[third!];
      const grants = access[third!] ?? [{ user: owner, joined: true }];
      if (owner)
        rows = [
          {
            assigned: !!npc,
            current: !npc || (npc.controller === "bot" && npc.user === owner),
            proven: fourth
              ? owner === fourth
              : grants.length > 0 &&
                grants.every((a) => a.user === owner && (!!npc || a.joined)) &&
                !npc?.replaced,
          },
        ];
    } else if (sql.includes("INSERT INTO exchange_notice"))
      inserted.push(values);
    return { rows, rowCount: rows.length };
  };
  return { db: { query } as never, inserted };
}

test("売買の明細は品目・数量・金額・成立時刻だけを載せ、確かめられなければ成立も申請IDも書かない", () => {
  expect(tradeMessage(request, trade)).toBe(
    `買った品の売買が成立しました。品目と数量：布×3、糸（個数は記録なし）。金額：青石×9。成立時刻：2026/12/31 12:04:05（日本時間）（申請ID: ${request}）`,
  );
  expect(tradeMessage(request, { ...trade, role: "seller" })).toMatch(
    /^売った品の/,
  );
  // 後から決着した売買。申し出直さない案内は、売り手だと分かるときだけにする。
  expect(tradeMessage(request, "sold")).toBe(
    `この売買は成立済みです。記録に『受領判断中です』と残っていても、申し出直さず、所持品を確かめてください（申請ID: ${request}）`,
  );
  expect(tradeMessage(request, "settled")).toBe(
    `売買が成立しました。明細は、この通知では確かめられません（申請ID: ${request}）`,
  );
  expect(tradeMessage(request, undefined)).toBe(
    "売買についての知らせですが、今は内容を確かめられません",
  );
});

const bot = (user: string, replaced = false) => ({
  controller: "bot",
  user,
  replaced,
});
const joined = (...users: string[]) =>
  users.map((user) => ({ user, joined: true }));

test("承認で成立する売買は、成立時の本人だと確かめられた側だけに知らせる", async () => {
  const r = {
    id: request,
    sender: seller,
    trade: { terms: { paymentLabel: "青石" } },
  };
  const users = { [`${request}:${seller}`]: "s", [`${reply}:${buyer}`]: "b" };
  const from = { actorId: seller, source: request };
  const to = { actorId: buyer, source: reply, user: "b" };
  const find = (
    npcs: Record<string, Npc>,
    settled?: typeof after,
    given: Parameters<typeof receiptParties>[2] = r,
    by: typeof to | undefined = to,
    access?: Access,
  ) =>
    receiptParties(fakeDb(users, npcs, access).db, world, given, by, settled);
  expect(await find({})).toEqual([from, to]);
  expect(await find({ [seller]: bot("s"), [buyer]: bot("b") })).toEqual([
    from,
    to,
  ]);
  // 担当が替わった側、替わって戻った側、サーバー担当。
  for (const npc of [
    bot("後任"),
    bot("s", true),
    { controller: "server", user: "s" },
  ])
    expect(await find({ [seller]: npc })).toEqual([to]);
  // 承認を実行した人が、要求を最初に送った人と違う。
  expect(await find({}, undefined, r, { ...to, user: "別人" })).toEqual([from]);
  // 同じ人物を使える人がほかにいれば、申請した人は分からず、今承認した人だけが分かる。
  const shared = {
    [seller]: joined("s", "別人"),
    [buyer]: joined("b", "別人"),
  };
  expect(await find({}, undefined, r, to, shared)).toEqual([to]);
  // 今使える人が1人でも、参加の記録がないか権限の行がなければ、申請した人は分からない。
  for (const grants of [[{ user: "s", joined: false }], []])
    expect(await find({}, after, r, to, { [seller]: grants })).toEqual([]);
  // 確定した後は、承認した側を推定しない。申請した側は、担当の行があっても裏付けがあれば分かるが、明細は載せない。
  const restored = [{ ...from, restored: true }];
  expect(await find({}, after)).toEqual(restored);
  expect(await find({ [seller]: bot("s") }, after)).toEqual(restored);
  expect(await find({ [seller]: bot("s", true) }, after)).toEqual([]);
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

test("公開交換は、裏付けのない売り手には今までの通知だけを残し、裏付けのない買い手には知らせない", async () => {
  const users = { [`${offer}:${seller}`]: "s", [`${request}:${buyer}`]: "b" };
  const from = { actorId: seller, source: offer };
  const to = { actorId: buyer, source: request };
  const find = async (
    npcs: Record<string, Npc>,
    {
      user,
      settled,
      access,
    }: {
      user?: string;
      settled?: typeof after;
      access?: Access;
    },
  ) =>
    (
      await exchangeParties(
        fakeDb(users, npcs, access).db,
        world,
        from,
        { ...to, user },
        settled,
        settled === before,
      )
    ).map(({ actorId, plain }) => [actorId, !!plain]);
  const shared = {
    [seller]: joined("s", "別人"),
    [buyer]: joined("b", "別人"),
  };
  const unjoined = {
    [seller]: [{ user: "s", joined: false }],
    [buyer]: [{ user: "b", joined: false }],
  };
  for (const [npcs, how, expected] of [
    [
      {},
      { user: "b" },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    [
      {},
      { user: "b", access: shared },
      [
        [seller, true],
        [buyer, false],
      ],
    ],
    [{}, { user: "別人", access: shared }, [[seller, true]]],
    [
      { [seller]: bot("s", true) },
      { user: "b" },
      [
        [seller, true],
        [buyer, false],
      ],
    ],
    [{ [seller]: bot("後任") }, { user: "b" }, [[buyer, false]]],
    // 確定した後の再送。
    [
      {},
      { settled: after },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    [{}, { settled: after, access: shared }, [[seller, true]]],
    [{}, { settled: after, access: unjoined }, [[seller, true]]],
    [
      { [seller]: bot("s") },
      { settled: after },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    [{ [seller]: bot("s", true) }, { settled: after }, [[buyer, false]]],
    // 明細の通知を始める前に確定していた。
    [{}, { settled: before }, [[seller, true]]],
    [{ [seller]: bot("s") }, { settled: before }, []],
  ] as const)
    expect(await find(npcs, how as Parameters<typeof find>[1])).toEqual(
      expected,
    );

  const { db, inserted } = fakeDb({});
  const at = new Date(started);
  for (let n = 0; n < 2; n++)
    await noticeTrade(db, world, request, [from, to], at, offer);
  await noticeTrade(db, world, request, [{ ...from, plain: true }], at, offer);
  const rows = inserted.map(([key, , actor, ...row]) => ({ key, actor, row }));
  expect(rows.map(({ actor, row }) => [actor, ...row])).toEqual([
    // 本人の根拠になる出品は、売り手の行だけに残す。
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

test("通知の一覧は読むたびに明細をまとめて照会し、照会できない行も伏せて返し、後続と別の表を混ぜずに既読にする", async () => {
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
  const [late, unproven] = [34, 35].map((n) =>
    tradeNoticeId(id(n), buyer, true),
  );
  expect(late).not.toBe(tradeNoticeId(id(34), buyer));
  const rows = [
    row(20, { request: id(30) }),
    row(21, { request: id(31) }),
    row(22, { request: id(32) }),
    row(23, { request: id(33), offer: terms }),
    // 別の表に同じIDがある。
    row(20, { text: "人物あての知らせ" }),
    row(24, { text: "既読の知らせ", unread: false }),
    // 確定の後に止まり、後から決着した売買。
    { ...row(25, { request: id(34) }), id: late },
    { ...row(26, { request: id(35) }), id: unproven },
  ];
  const updates: [string, unknown][] = [];
  const looked: unknown[][] = [];
  const read = (found: Map<string, unknown> | Error) =>
    BotPlay.prototype.notices.call(
      {
        pool: {
          query: async (sql: string, values: unknown[]) => {
            const table = /^UPDATE (\w+)/.exec(sql)?.[1];
            if (table) updates.push([table, values[0]]);
            return { rows: table ? [] : rows };
          },
        },
        settledTrades: async (...scope: unknown[]) => {
          looked.push(scope);
          if (found instanceof Error) throw found;
          return found;
        },
      } as unknown as BotPlay,
      world,
      buyer,
      "b",
    );
  const texts = async (found: Parameters<typeof read>[0]) =>
    (await read(found)).notices.map(({ text }) => text);
  expect(
    await texts(
      new Map<string, unknown>([
        [id(30), trade],
        [id(34), "sold"],
      ]),
    ),
  ).toEqual([
    tradeMessage(id(30), trade),
    tradeMessage(id(31), undefined),
    tradeMessage(id(32), undefined),
    // 以前の行は、照会せずに今までの文で出す。
    `菓子×1と木の実×2の交換が成立しました（申請ID: ${id(33)}）`,
    "人物あての知らせ",
    "既読の知らせ",
    tradeMessage(id(34), "sold"),
    tradeMessage(id(35), undefined),
  ]);
  const lookup = [world, buyer, "b", [30, 31, 32].map(id), [34, 35].map(id)];
  const marked = [
    ["player_notice", [id(20)]],
    ["exchange_notice", [...[20, 21, 22, 23].map(id), late, unproven]],
  ];
  expect(looked).toEqual([lookup]);
  expect(updates).toEqual(marked);

  // 照会の全体が失敗しても、順序・既読・ほかの通知は変わらず、どの売買にも成立と申請IDを書かない。
  updates.length = 0;
  const failed = await texts(new Error("照会の失敗"));
  expect(failed).toEqual([
    ...[30, 31, 32].map((n) => tradeMessage(id(n), undefined)),
    `菓子×1と木の実×2の交換が成立しました（申請ID: ${id(33)}）`,
    "人物あての知らせ",
    "既読の知らせ",
    ...[34, 35].map((n) => tradeMessage(id(n), undefined)),
  ]);
  expect(updates).toEqual(marked);
  // 通常の売買に立場だけ、後から決着した売買に明細が返っても、取り違えて載せない。
  expect(
    await texts(
      new Map<string, unknown>([
        [id(30), "sold"],
        [id(34), trade],
      ]),
    ),
  ).toEqual(failed);
});

// 売り手が読む1ページ分の、取引の行・確定の控え・本人確認を返す架空のDB。結果は頼まれた順と逆に返す。
// own は本人の申し出、approved は相手の申請を本人が承認した売買、late は後から決着した本人の申し出、
// bought は後から決着した、本人が品を受け取る側の申請。shop は本人の出品を相手が買った売買。
type Kind = "own" | "approved" | "late" | "bought" | "shop";
const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/iu;
function noticePage(
  kinds: Kind[],
  {
    lost = [],
    others = [],
    broken = [],
    offers = {},
    data = {},
    down,
  }: {
    lost?: number[];
    others?: number[];
    broken?: number[];
    // 保存した生の値を、行ごとに壊す。購入の結果の出品ID・出品の本文のIDと、控えの本文。
    offers?: Record<number, { result?: string; offer?: string }>;
    data?: Record<number, (receipt: object) => string | null>;
    down?: "rows" | "receipts" | "parties";
  } = {},
) {
  const calls = { postgres: 0, neo4j: 0 };
  const at = (n: number) => new Date(Date.parse(started) + n * 1000);
  const move = (label: string, count: number, from: string, to: string) => ({
    itemId: `${label}の束`,
    label,
    count,
    holding: { fromId: from, toId: to },
  });
  const entries = kinds.map((kind, n) => ({
    kind,
    n,
    id: id(100 + n),
    goods: move(`品${n}`, n + 1, seller, buyer),
  }));
  const pick = (ids: unknown) =>
    entries.filter((e) => (ids as string[]).includes(e.id)).reverse();
  const marked: unknown[] = [];
  // 本物と同じく、まとめて渡した値が1つでも変換できなければ、文の全体が失敗する。
  const cast = (values: unknown, valid: (value: string) => boolean) => {
    if (!(values as string[]).every(valid)) throw new Error("22P02");
  };
  const pool = {
    query: async (sql: string, values: unknown[]) => {
      calls.postgres++;
      let rows: unknown[];
      if (sql.startsWith("UPDATE")) {
        marked.push(...(values[0] as string[]));
        rows = [];
      } else if (sql.includes(") page"))
        rows = entries.map((e) => ({
          id: tradeNoticeId(e.id, seller, ["late", "bought"].includes(e.kind)),
          at: at(e.n),
          text: null,
          unread: true,
          offer: null,
          request: e.id,
        }));
      else if (sql.includes("LEFT JOIN play_application")) {
        if (down === "rows") throw new Error("取引の行の照会の失敗");
        rows = pick(values[0]).map(({ kind, n, id, goods }) => {
          const trade = ["own", "late"].includes(kind);
          if (kind === "shop") {
            const offer = {
              id: id.replace(/^0/, "f"),
              sellerId: seller,
              itemLabel: goods.label,
              count: n + 1,
              paymentLabel: "青石",
              paymentCount: n + 2,
            };
            const { result: offerId = offer.id, offer: inner = offer.id } =
              offers[n] ?? {};
            const misdirected = !uuid.test(offerId);
            // 変換できるかを先に確かめない文なら、1件の不正な値で全体が失敗する。
            if (!sql.includes("pg_input_is_valid"))
              cast([offerId], (v) => uuid.test(v));
            return {
              id,
              command: "exchange",
              actor_id: buyer,
              result: { message: exchangeMessage(offer as never), offerId },
              share: null,
              settled: null,
              offer: misdirected ? null : { ...offer, id: inner },
              offer_id: misdirected ? null : offer.id,
              misdirected,
              message: null,
              received: null,
            };
          }
          return {
            id,
            command: trade ? "offer-exchange" : "update",
            actor_id: kind === "approved" ? buyer : seller,
            result: null,
            share: trade
              ? { trade: {} }
              : {
                  seriesExchange: {
                    payment: {
                      label: "青石",
                      count: n + 2,
                      from: kind === "bought" ? seller : buyer,
                      to: kind === "bought" ? buyer : seller,
                    },
                  },
                  items: [goods],
                },
            settled: broken.includes(n)
              ? [null]
              : [goods, move("青石", n + 2, buyer, seller)],
            offer: null,
            message: null,
            received: null,
          };
        });
      } else {
        if (down === "parties") throw new Error("本人の照会の失敗");
        if (sql.includes("$5::uuid[]")) cast(values[4], (v) => uuid.test(v));
        else cast(values[4], (v) => Date.parse(v) > 0);
        rows = pick(values[3]).map(({ id, n }) => ({
          id,
          mine: !others.includes(n),
        }));
      }
      return { rows };
    },
  };
  const driver = {
    executeQuery: async (_: string, { commitIds }: { commitIds: string[] }) => {
      calls.neo4j++;
      if (down === "receipts") throw new Error("確定の控えの照会の失敗");
      return {
        records: pick(commitIds)
          .filter(({ n }) => !lost.includes(n))
          .map(({ id, n }) => {
            const receipt = {
              commitId: id,
              at: n,
              committedAt: at(n).toISOString(),
            };
            const row: Record<string, unknown> = {
              commitId: id,
              data: data[n] ? data[n](receipt) : JSON.stringify(receipt),
            };
            return { get: (key: string) => row[key] };
          }),
      };
    },
  };
  const receipts = (
    ...given: Parameters<typeof WorldStore.prototype.receipts>
  ) => WorldStore.prototype.receipts.apply({ driver } as never, given);
  const read = async () =>
    (
      await BotPlay.prototype.notices.call(
        {
          pool,
          // 相手の名前を引けば、receipts 以外の呼び出しになって失敗する。
          store: { receipts },
          world: async () => {
            calls.postgres++;
            return { id: "graph" };
          },
          settledTrades: BotPlay.prototype.settledTrades,
        } as unknown as BotPlay,
        world,
        seller,
        "s",
      )
    ).notices.map(({ text }) => text);
  const text = (n: number) =>
    tradeMessage(
      id(100 + n),
      kinds[n] === "late"
        ? "sold"
        : kinds[n] === "bought"
          ? "settled"
          : {
              at: at(n).toISOString(),
              role: "seller",
              items: [{ label: `品${n}`, count: n + 1 }],
              payment: [
                {
                  label: kinds[n] === "shop" ? "「青石」に合う品" : "青石",
                  count: n + 2,
                },
              ],
            },
    );
  const hidden = (n: number) => tradeMessage(id(100 + n), undefined);
  const notices = entries.map((e) =>
    tradeNoticeId(e.id, seller, ["late", "bought"].includes(e.kind)),
  );
  return { calls, read, text, hidden, receipts, marked, notices };
}

test("通知の一覧の問い合わせは、PostgreSQLもNeo4jも売買の件数で増えない", async () => {
  for (const [mix, parties] of [
    [["own"], 1],
    [["approved"], 1],
    [["late"], 1],
    [["shop"], 1],
    [["own", "approved", "late", "bought", "shop"], 2],
  ] as [Kind[], number][])
    for (const size of [1, 5, 15, 20]) {
      const kinds = Array.from(
        { length: size },
        (_, n) => mix[n % mix.length]!,
      );
      const page = noticePage(kinds);
      // どの行にも、その行の申請の結果だけが元の順で載る。
      expect(await page.read()).toEqual(kinds.map((_, n) => page.text(n)));
      // 一覧・世界・取引の行・既読が各1回と、本人確認が申請した側と承認した側で各1回まで。
      expect(page.calls).toEqual({
        postgres: 4 + (size === 1 ? 1 : parties),
        neo4j: 1,
      });
    }
});

test("通知の一覧は、確かめられない売買だけを伏せ、照会の失敗では成立も申請IDも書かない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const kinds: Kind[] = [
    ...(["own", "approved", "late", "bought"] as const),
    ...(["own", "approved", "late", "bought"] as const),
    ...(["own", "late"] as const),
  ];
  const rows = kinds.map((_, n) => n);
  // 確定の控えがない行、本人だと確かめられない行、記録が壊れた行。
  const page = noticePage(kinds, {
    lost: [1, 2],
    others: [3, 4, 5, 6],
    broken: [8],
  });
  expect(await page.read()).toEqual(
    rows.map((n) => ([0, 7, 9].includes(n) ? page.text(n) : page.hidden(n))),
  );
  for (const down of ["rows", "receipts", "parties"] as const) {
    const failed = noticePage(kinds, { down });
    const texts = await failed.read();
    expect(texts).toEqual(rows.map(failed.hidden));
    expect(texts.join()).not.toMatch(/成立|申請ID|金額|\d|青石/);
    // 失敗した後に、1件ずつ照会し直さない。
    expect(failed.calls.neo4j).toBeLessThanOrEqual(1);
    expect(failed.calls.postgres).toBeLessThanOrEqual(6);
  }
});

test("通知の一覧は、保存した値が1件壊れていても、その行だけを伏せ、ほかの明細・順序・既読を変えない", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const kinds: Kind[] = [
    ...(["shop", "approved", "own", "late", "shop"] as const),
    ...(["approved", "own", "late"] as const),
  ];
  const put = (more: object) => (receipt: object) =>
    JSON.stringify({ ...receipt, ...more });
  const check = async (n: number, how: Parameters<typeof noticePage>[1]) => {
    errors.mockClear();
    const page = noticePage(kinds, how);
    expect(await page.read()).toEqual(
      kinds.map((_, k) => (k === n ? page.hidden(k) : page.text(k))),
    );
    expect(page.marked).toEqual(page.notices);
    expect(page.calls).toEqual({ postgres: 6, neo4j: 1 });
    // 壊れた売買だけを、1回だけ記録する。
    expect(errors.mock.calls.map(([, about]) => about)).toEqual([id(100 + n)]);
  };
  // 購入の結果に残る出品IDと、出品の本文のID。別の出品を指すIDも、本人の根拠にしない。
  for (const value of ["壊れたID", "", id(999)])
    await check(0, { offers: { 0: { offer: value } } });
  for (const value of ["壊れたID", ""])
    await check(4, { offers: { 4: { result: value } } });
  // 控えの本文。申請した側・承認した側・後から決着した売買のどれでも、隣の行に及ばない。
  for (const n of [0, 1, 2, 3])
    for (const broken of [
      () => "{壊れた控え",
      () => "null",
      () => null,
      // 別の申請の控えが、このキーに入っている。
      put({ commitId: id(100 + n + 1) }),
      put({ commitId: undefined }),
      put({ committedAt: "壊れた時刻" }),
      put({ committedAt: "2026-02-30T00:00:00.000Z" }),
      put({ committedAt: "0000-01-01T00:00:00.000Z" }),
      put({ committedAt: undefined }),
    ])
      await check(n, { data: { [n]: broken } });
});

test("確定の控えの読み取りは、頼まれた時だけ壊れた1件を除き、問い合わせの失敗は必ず投げる", async () => {
  const ids = [100, 101].map(id);
  const page = noticePage(["own", "own"], { data: { 0: () => "{壊れた控え" } });
  // 再送などのほかの用途は、今までどおり失敗する。
  await expect(page.receipts("graph", ids)).rejects.toThrow(SyntaxError);
  const failed: string[] = [];
  const found = await page.receipts("graph", ids, undefined, (commitId) =>
    failed.push(commitId),
  );
  expect(found.map(({ commitId }) => commitId)).toEqual([id(101)]);
  expect(failed).toEqual([id(100)]);
  const down = noticePage(["own"], { down: "receipts" });
  await expect(
    down.receipts("graph", ids, undefined, () => {}),
  ).rejects.toThrow("確定の控えの照会の失敗");
});
