import type { TradeReceipt } from "@gestaloka/contracts";
import { afterEach, expect, test, vi } from "vitest";
import type { z } from "zod";
import { BotPlay } from "../../packages/server/src/runtime/bot-play.js";
import {
  exchangeParties,
  instantPurchaseNoticeId,
  noticeInstantPurchase,
  noticeTrade,
  receiptParties,
  settledBeforeNotices,
  tradeMessage,
  tradeNoticeId,
} from "../../packages/server/src/runtime/exchange-notice.js";
import {
  tradeApprovals,
  tradeAssignmentSubject,
  tradeStandingFor,
} from "../../packages/server/src/runtime/trade-party.js";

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
type Npc = {
  controller: string;
  user: string;
  replaced?: boolean;
  firstAssignment?: boolean;
};
type Access = Record<
  string,
  { user: string; joined: boolean; active?: boolean; subject?: string }[]
>;
type PreviousSale = {
  source?: string;
  offer: string;
  world: string;
  actor: string;
  request: string;
};
function fakeDb(
  users: Record<string, string>,
  npcs: Record<string, Npc> = {},
  access: Access = {},
  previous?: PreviousSale,
  verified?: string,
  automatic?: string,
) {
  const inserted: unknown[][] = [];
  const query = async (sql: string, values: unknown[] = []) => {
    const [first, , third] = values as string[];
    let rows: unknown[] = [];
    if (sql.includes("trade_notice_start"))
      rows = Date.parse(started) > Date.parse(first!) ? [{}] : [];
    else if (
      sql.includes("JOIN operation_audit a ON a.request_id=n.assignment_id")
    )
      rows = npcs[String(values[1])]?.firstAssignment ? [{}] : [];
    else if (sql.includes("conversation_applicant_verified")) {
      const owner = users[`${first}:${third}`];
      const npc = npcs[third!];
      const active = (access[third!] ?? [{ user: owner }]).filter(
        (a) => !("active" in a) || a.active !== false,
      );
      if (
        first === verified &&
        values[3] === owner &&
        (npc
          ? npc.controller === "bot" &&
            npc.user === owner &&
            first !== automatic &&
            active.some(
              (a) =>
                a.user === owner && "subject" in a && a.subject === values[4],
            )
          : active.length > 0 && active.every((a) => a.user === owner))
      )
        rows = [{}];
    } else if (sql.includes("FROM bot_request")) {
      const owner = users[`${first}:${third}`];
      const npc = npcs[third!];
      const grants = access[third!] ?? [{ user: owner, joined: true }];
      const current = !npc || (npc.controller === "bot" && npc.user === owner);
      const exclusiveGrant =
        grants.length > 0 &&
        grants.every((a) => a.user === owner && (!!npc || a.joined));
      if (owner && (first !== automatic || !sql.includes("FROM npc_task_step")))
        rows = [
          {
            userId: owner,
            assigned: !!npc,
            current,
            exclusiveGrant,
            proven: current && exclusiveGrant && !npc?.replaced,
          },
        ];
    } else if (sql.includes("FROM exchange_notice")) {
      if (
        previous &&
        previous.source === first &&
        previous.offer === first &&
        previous.world === values[1] &&
        previous.actor === third &&
        previous.request !== values[3]
      )
        rows = [{}];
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
    `売買が成立しました。明細は、この通知では確かめられません（申請ID: ${request}）`,
  );
});

test("自動手番の申請は、その受付者が今の担当でも本人宛ての成立通知の根拠にしない", async () => {
  const users = { [`${request}:${seller}`]: "s", [`${reply}:${buyer}`]: "b" };
  const npcs = { [seller]: bot("s"), [buyer]: bot("b") };
  const r = {
    id: request,
    sender: seller,
    trade: { terms: { paymentLabel: "青石" } },
  };
  const approval = { actorId: buyer, source: reply, user: "b" };
  expect(
    await receiptParties(
      fakeDb(users, npcs, {}, undefined, undefined, request).db,
      world,
      r,
      approval,
      undefined,
    ),
  ).toEqual([approval]);
  expect(
    await receiptParties(
      fakeDb(users, npcs, {}, undefined, undefined, reply).db,
      world,
      r,
      approval,
      undefined,
    ),
  ).toEqual([{ actorId: seller, source: request }]);
});

test("承認の実行元は同じ世界と人物で候補全体を照合し、割当の根拠は従前の来歴も見る", () => {
  const approval = tradeApprovals("$1", "$2", "$3", "$4");
  expect(approval).toMatch(
    /NOT EXISTS \(SELECT 1 FROM \(SELECT id,user_id FROM bot_request[\s\S]+\) candidate/,
  );
  expect(approval).toContain(
    "s.id=candidate.id AND s.world_id=$2 AND s.actor_id=$3",
  );
  const standing = tradeStandingFor("$1", "$2", "$3");
  expect(standing).toContain("NOT COALESCE(n.summoned,false)");
  expect(standing).toContain(
    "count(*)=1 AND bool_and(decided_by IS NOT NULL AND decided_by<>$3)",
  );
  expect(standing).toContain("j.actor_id=$2 AND j.state='ready'");
});

const bot = (user: string, replaced = false) => ({
  controller: "bot",
  user,
  replaced,
});
const joined = (...users: string[]) =>
  users.map((user) => ({ user, joined: true }));

test("会話売買の印と現担当用の登録があるNPC担当者は旧プレイヤーの登録があっても通知を受け取れる", async () => {
  const r = {
    id: request,
    sender: seller,
    trade: { terms: { paymentLabel: "青石" } },
  };
  const assigned = {
    user: "本人",
    joined: false,
    subject: tradeAssignmentSubject(world, seller, "本人"),
  };
  const other = { user: "元のプレイヤー", joined: true };
  const find = ({
    verified,
    current = bot("本人", true),
    access = [assigned, other],
    automatic,
  }: {
    verified?: string;
    current?: Npc | null;
    access?: Access[string];
    automatic?: string;
  } = {}) =>
    receiptParties(
      fakeDb(
        { [request + ":" + seller]: "本人" },
        current ? { [seller]: current } : {},
        { [seller]: access },
        undefined,
        verified,
        automatic,
      ).db,
      world,
      r,
      undefined,
      undefined,
    );
  expect(await find({ verified: request })).toEqual([
    { actorId: seller, source: request },
  ]);
  expect(await find()).toEqual([]);
  expect(await find({ verified: request, current: bot("別人", true) })).toEqual(
    [],
  );
  expect(
    await find({
      verified: request,
      current: { controller: "server", user: "本人" },
    }),
  ).toEqual([]);
  expect(
    await find({
      verified: request,
      current: { controller: "unknown", user: "本人" },
    }),
  ).toEqual([]);
  expect(await find({ verified: request, automatic: request })).toEqual([]);
  const joinedAccount = { user: "本人", joined: true };
  expect(
    await find({ verified: request, access: [joinedAccount, other] }),
  ).toEqual([]);
  expect(
    await find({
      verified: request,
      access: [{ ...assigned, active: false }, joinedAccount, other],
    }),
  ).toEqual([]);
  expect(
    await find({
      verified: request,
      current: null,
      access: [joinedAccount, other],
    }),
  ).toEqual([]);
});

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
  const firstAssignment = { ...bot("s", true), firstAssignment: true };
  expect(await find({ [seller]: firstAssignment })).toEqual([from, to]);
  expect(await find({ [seller]: firstAssignment }, after)).toEqual([]);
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

test("公開交換は、成立時の本人を確認できた側に知らせる", async () => {
  const users = { [`${offer}:${seller}`]: "s", [`${request}:${buyer}`]: "b" };
  const from = { actorId: seller, source: offer };
  const to = { actorId: buyer, source: request };
  const find = async (
    npcs: Record<string, Npc>,
    {
      user,
      settled,
      access,
      previous,
    }: {
      user?: string;
      settled?: typeof after;
      access?: Access;
      previous?: PreviousSale;
    },
  ) =>
    (
      await exchangeParties(
        fakeDb(users, npcs, access, previous).db,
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
  const previous = {
    source: offer,
    offer,
    world,
    actor: seller,
    request: reply,
  };
  const returned = { [seller]: bot("s", true) };
  expect(await find(returned, { user: "b", previous })).toEqual([
    [seller, false],
    [buyer, false],
  ]);
  for (const sale of [
    { offer, world, actor: seller, request: reply },
    { ...previous, offer: reply },
    { ...previous, world: id(10) },
    { ...previous, actor: buyer },
    { ...previous, request },
  ])
    expect(await find(returned, { user: "b", previous: sale })).toEqual([
      [buyer, false],
    ]);
  expect(
    await find({ [seller]: bot("後任") }, { user: "b", previous }),
  ).toEqual([[buyer, false]]);
  expect(await find(returned, { settled: after, previous })).toEqual([
    [buyer, false],
  ]);
  for (const [npcs, how, expected] of [
    [
      {},
      { user: "b" },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    [{}, { user: "b", access: shared }, [[buyer, false]]],
    [{}, { user: "別人", access: shared }, []],
    [{ [seller]: bot("s", true) }, { user: "b" }, [[buyer, false]]],
    [{ [seller]: bot("後任") }, { user: "b" }, [[buyer, false]]],
    [
      { [seller]: { ...bot("s", true), firstAssignment: true } },
      { user: "b" },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    // 確定した後の再送。
    [
      {},
      { settled: after },
      [
        [seller, false],
        [buyer, false],
      ],
    ],
    [{}, { settled: after, access: shared }, []],
    [{}, { settled: after, access: unjoined }, []],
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
  const late = tradeNoticeId(id(30), buyer, true);
  const instant = instantPurchaseNoticeId(id(34), buyer);
  expect(late).not.toBe(tradeNoticeId(id(30), buyer));
  const rows = [
    row(20, { request: id(30) }),
    row(21, { request: id(31) }),
    row(22, { request: id(32) }),
    row(23, { request: id(33), offer: terms }),
    // 別の表に同じIDがある。
    row(20, { text: "人物あての知らせ" }),
    row(24, { text: "既読の知らせ", unread: false }),
    // 確定の後に止まり、後から決着した売買。単件照会で読めても、申請時の品は載せない。
    { ...row(25, { request: id(30) }), id: late },
    { ...row(26, { request: id(34) }), id: instant },
  ];
  const updates: [string, unknown][] = [];
  const reads: [string, unknown[]][] = [];
  const looked: unknown[][] = [];
  const page = await BotPlay.prototype.notices.call(
    {
      pool: {
        query: async (sql: string, values: unknown[]) => {
          const table = /^\s*UPDATE (\w+)/m.exec(sql)?.[1];
          if (table) updates.push([table, values]);
          if (!table || table === "player_notice") reads.push([sql, values]);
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
    tradeMessage(id(30), undefined),
    `売買が成立しました（申請ID: ${id(34)}）`,
  ]);
  expect(looked).toEqual([30, 31, 32].map((n) => [world, buyer, "b", id(n)]));
  const subject = tradeAssignmentSubject(world, buyer, "b");
  expect(updates).toEqual([
    ["player_notice", [world, buyer, "b", [id(20)], subject]],
    [
      "exchange_notice",
      [world, buyer, "b", [...[20, 21, 22, 23].map(id), late, instant]],
    ],
  ]);
  expect(reads[0]?.[1]).toEqual([world, buyer, "b", subject]);
  expect(reads).toHaveLength(2);
  for (const [sql] of reads) {
    expect(sql).toContain("WITH first_trade_assignment AS MATERIALIZED");
    expect(sql).toContain("proven_trade_viewer AS MATERIALIZED");
    expect(sql).toContain(
      "SELECT user_id,true AS purchase,id AS source FROM bot_request",
    );
    expect(sql).toContain(
      "s.id=trade.source AND s.world_id=p.world_id AND s.actor_id=p.actor_id",
    );
    expect(sql).toContain("trade.purchase AND EXISTS");
  }
});

test("出現個体の購入通知は本人の要求を参照し、明細や利用者を通知行へ保存しない", async () => {
  const query = vi.fn();
  const at = new Date(started);
  await noticeInstantPurchase({ query }, world, buyer, request, "本人", at);
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("SELECT $5,r.world_id,r.actor_id,r.id,r.id,$6"),
    [
      request,
      world,
      buyer,
      "本人",
      instantPurchaseNoticeId(request, buyer),
      at,
    ],
  );
  const sql = String(query.mock.calls[0]?.[0]);
  for (const condition of [
    "r.user_id=$4",
    "r.command='exchange'",
    "r.result IS NULL",
    "n.controller='bot'",
    "s.active AND s.user_id=r.user_id",
    "ON CONFLICT DO NOTHING",
  ])
    expect(sql).toContain(condition);
});
