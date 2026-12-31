import type pg from "pg";
import { expect, test, vi } from "vitest";
import { PlayApplications } from "../../packages/server/src/runtime/play-applications.js";
import {
  tradeAlreadySettled,
  tradeResultRequired,
} from "../../packages/server/src/runtime/trade-party.js";
import type { WorldStore } from "../../packages/server/src/world/store.js";

const world = "world";
const graph = { id: "graph", at: 1 };
const actor = "buyer";
const committedAt = "2030-01-01T00:00:00.000Z";
const items = [
  {
    itemId: "cloth",
    label: "青布",
    count: 2,
    holding: { fromId: "seller", toId: actor },
  },
  {
    itemId: "coins",
    label: "銀貨",
    count: 4,
    holding: { fromId: actor, toId: "seller" },
  },
];
const completed = {
  applicationId: "sale",
  state: "accepted",
  items,
  message: "青布×2",
};

function setup({
  interrupted = false,
  paid = true,
  confirmed = true,
  pending = false,
  ordinary = false,
  assigned = false,
  legacyApprovers = [],
  registrations = ["original"],
}: {
  interrupted?: boolean;
  paid?: boolean;
  confirmed?: boolean;
  pending?: boolean;
  ordinary?: boolean;
  assigned?: boolean;
  legacyApprovers?: (string | null)[];
  registrations?: string[];
} = {}) {
  const row = {
    id: "sale",
    world_id: world,
    sender: "seller",
    recipients: [actor],
    share: {
      items,
      ...(paid && {
        trade: {
          terms: {
            buyerId: actor,
            itemLabel: "青布",
            count: 2,
            paymentLabel: "銀貨",
            paymentCount: 4,
          },
        },
      }),
      changes: { nodes: [], revisions: [] },
    },
    result: interrupted || pending ? null : completed,
  };
  const query = vi.fn(async (sql: string, args: unknown[] = []) => {
    let rows: unknown[] = [];
    if (sql.includes("SELECT * FROM play_application")) rows = [row];
    if (sql.includes("JOIN world_construction c"))
      rows = [{ graph: graph.id, share: row.share }];
    if (sql.includes("UPDATE play_application SET result"))
      row.result = args[1] as typeof completed;
    if (sql.includes('SELECT r.user_id AS "userId"') && args[2] === "seller")
      rows = [
        { userId: "seller-user", current: true, assigned: false, proven: true },
      ];
    if (
      sql.includes("WHERE buyer.proven AND NOT buyer.assigned") &&
      args[2] === "original" &&
      ordinary &&
      !assigned &&
      !(
        sql.includes("a.subject_id<>$3::uuid") &&
        registrations.some((subject) => subject !== args[2])
      ) &&
      !(sql.includes("user_id IS DISTINCT FROM $3::uuid")
        ? legacyApprovers.some((user) => user !== args[2])
        : legacyApprovers.length)
    )
      rows = [{}];
    if (
      sql.includes("FROM exchange_notice e") &&
      args[4] === "original" &&
      !interrupted
    )
      rows = [{}];
    return { rows, rowCount: rows.length };
  });
  const db = { query } as unknown as pg.Pool;
  const store = {
    receipt: vi.fn(async () => {
      if (!confirmed) throw Error("確定の照会に失敗");
      if (pending) return;
      return {
        commitId: row.id,
        committedAt,
        changes: {
          nodes: [],
          revisions: [],
          endEdges: ["old-hold", "old-coins"],
          edges: [
            { id: "new-hold", source: actor, target: "cloth", kind: "has" },
            { id: "new-coins", source: "seller", target: "coins", kind: "has" },
          ],
        },
        versions: {
          "source:cloth": { before: 1, after: 2 },
          "source:coins": { before: 1, after: 2 },
        },
      };
    }),
    context: () => ({
      node: async (id: string) => ({ text: id }),
      holdings: vi.fn(async () => new Map()),
    }),
    edges: vi.fn(
      async () =>
        new Map([
          ["old-hold", { source: "seller", target: "cloth", kind: "has" }],
          ["old-coins", { source: actor, target: "coins", kind: "has" }],
        ]),
    ),
    itemsBefore: vi.fn(
      async () =>
        new Map([
          ["cloth", { id: "cloth", kind: "existence", text: "青布", count: 2 }],
          ["coins", { id: "coins", kind: "existence", text: "銀貨", count: 4 }],
        ]),
    ),
    commit: vi.fn(),
  };
  const applications = new PlayApplications(
    db,
    store as unknown as WorldStore,
    () => new Date(committedAt),
  );
  const replan = vi.fn(async () => {
    throw Error("確定済みの再計画");
  });
  const receive = (source: string, user: string, accept: boolean) =>
    applications.receive(db, world, graph, actor, row.id, accept, replan, {
      source,
      user,
    });
  const replay = (user: string, side: "buyer" | "seller" = "buyer") =>
    applications.checkSavedReceipt(
      db,
      world,
      side === "seller" ? row.sender : actor,
      row.id,
      user,
      side,
    );
  const withdraw = (user: string) =>
    applications.withdraw(db, world, graph, row.sender, row.id, user);
  const statements = (part: string) =>
    query.mock.calls.filter(([sql]) => sql.includes(part));
  return { row, receive, withdraw, replay, replan, store, statements };
}

test.each([true, false])(
  "買い手が替わった確定済み売買の応答を伏せる（承認 %s）",
  async (accept) => {
    const app = setup();
    expect(await app.receive("new", "successor", accept)).toEqual({
      state: "confirmed",
      ...tradeAlreadySettled,
    });
    await expect(app.replay("successor")).rejects.toMatchObject(
      tradeAlreadySettled,
    );
    await expect(app.replay("original")).resolves.toBe(true);
    expect(
      await app.receive("original-request", "original", accept),
    ).toMatchObject({
      state: "confirmed",
      items,
    });
    expect(app.statements("UPDATE play_application")).toHaveLength(0);
    expect(app.replan).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "途中で止まった決着だけを保存し、新旧の要求で品を伏せる（承認 %s）",
  async (accept) => {
    const app = setup({ interrupted: true });
    for (const request of ["new", "original-request"])
      expect(await app.receive(request, "successor", accept)).toEqual({
        state: "confirmed",
        ...tradeAlreadySettled,
      });
    expect(app.row.result).toMatchObject({ state: "accepted", items });
    expect(app.statements("UPDATE play_application SET result")).toHaveLength(
      1,
    );
    const notices = app.statements("INSERT INTO exchange_notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.[1]?.slice(2, 6)).toEqual([
      "seller",
      null,
      "sale",
      "sale",
    ]);
    expect(app.replan).not.toHaveBeenCalled();
    expect(app.store.commit).not.toHaveBeenCalled();
  },
);

test("世界の確定を確認できなければ再申請を促さず、贈り物は以前の結果を返す", async () => {
  const unknown = setup({ interrupted: true, confirmed: false });
  await expect(unknown.receive("new", "successor", true)).rejects.toMatchObject(
    tradeResultRequired,
  );
  expect(unknown.statements("UPDATE play_application")).toHaveLength(0);
  expect(unknown.replan).not.toHaveBeenCalled();
  const gift = setup({ paid: false });
  expect(await gift.receive("new", "successor", true)).toEqual(completed);
  await expect(gift.replay("successor")).resolves.toBeUndefined();
  expect(gift.store.receipt).not.toHaveBeenCalled();
});

test.each([false, true])(
  "確定後の取り下げを本人にだけ表示し、再送では再決済しない（中断 %s）",
  async (interrupted) => {
    const app = setup({ interrupted });
    expect(await app.withdraw("successor")).toEqual({
      state: "confirmed",
      ...tradeAlreadySettled,
    });
    expect(await app.withdraw("successor")).toEqual({
      state: "confirmed",
      ...tradeAlreadySettled,
    });
    await expect(app.replay("successor", "seller")).rejects.toMatchObject(
      tradeAlreadySettled,
    );
    expect(await app.withdraw("seller-user")).toMatchObject({
      state: "confirmed",
      items,
    });
    await expect(app.replay("seller-user", "seller")).resolves.toBe(true);
    expect(app.statements("UPDATE play_application SET result")).toHaveLength(
      interrupted ? 1 : 0,
    );
    expect(app.statements("INSERT INTO exchange_notice")).toHaveLength(
      interrupted ? 1 : 0,
    );
    expect(app.store.commit).not.toHaveBeenCalled();
  },
);

test("未確定の取り下げと贈り物の結果は維持する", async () => {
  const pending = setup({ pending: true });
  expect(await pending.withdraw("seller-user")).toMatchObject({
    state: "withdrawn",
  });
  expect(pending.statements("WHERE buyer.proven")).toHaveLength(0);
  const gift = setup({ paid: false });
  expect(await gift.withdraw("successor")).toEqual(completed);
  await expect(gift.replay("successor", "seller")).resolves.toBeUndefined();
  expect(gift.store.receipt).not.toHaveBeenCalled();
});

test.each([true, false])(
  "一般プレイヤー本人だけが、承認結果のない確定済み売買の応答を読める（承認 %s）",
  async (accept) => {
    const app = setup({ interrupted: true, ordinary: true });
    expect(await app.receive("new", "original", accept)).toMatchObject({
      state: "confirmed",
      items,
    });
    await expect(app.replay("original")).resolves.toBe(true);
    await expect(app.replay("successor")).rejects.toMatchObject(
      tradeAlreadySettled,
    );
    const evidence = app.statements(
      "WHERE buyer.proven AND NOT buyer.assigned",
    );
    expect(
      evidence.some(
        ([sql, args]) =>
          sql.includes("FROM (SELECT id,user_id FROM bot_request") &&
          sql.includes("candidate.user_id IS DISTINCT FROM $3::uuid") &&
          sql.includes(
            "s.id=candidate.id AND s.world_id=$1 AND s.actor_id=$2",
          ) &&
          args?.join(",") === "world,buyer,original,sale",
      ),
    ).toBe(true);
  },
);

test("確定後に残った本人だけの旧承認は、元の要求・別の要求・再送の応答を妨げない", async () => {
  const app = setup({
    interrupted: true,
    ordinary: true,
    legacyApprovers: ["original", "original"],
  });
  for (const source of ["original-request", "new"])
    expect(await app.receive(source, "original", true)).toMatchObject({
      state: "confirmed",
      items,
    });
  await expect(app.replay("original")).resolves.toBe(true);
  expect(
    app
      .statements("WHERE buyer.proven AND NOT buyer.assigned")
      .every(
        ([sql]) =>
          sql.includes("user_id IS DISTINCT FROM $3::uuid") &&
          !sql.includes("received_at"),
      ),
  ).toBe(true);
});

test.each([
  { assigned: true },
  { legacyApprovers: ["other"] },
  { legacyApprovers: [null] },
  { legacyApprovers: ["original", "other"] },
  { legacyApprovers: ["original", null] },
])(
  "担当や矛盾する承認があれば一般プレイヤーの裏付けは使わない（%j）",
  async (evidence) => {
    const app = setup({ interrupted: true, ordinary: true, ...evidence });
    expect(await app.receive("new", "original", true)).toEqual({
      state: "confirmed",
      ...tradeAlreadySettled,
    });
  },
);

test.each([
  { registrations: ["original"], interrupted: true, readable: true },
  { registrations: ["legacy"], interrupted: true, readable: false },
  { registrations: ["original", "legacy"], interrupted: true, readable: false },
  { registrations: ["legacy"], interrupted: false, readable: true },
])(
  "受領応答の直接登録判定（%j）",
  async ({ registrations, interrupted, readable }) => {
    const app = setup({ ordinary: true, registrations, interrupted });
    const result = await app.receive("new", "original", true);
    if (readable) {
      expect(result).toMatchObject({ state: "confirmed", items });
      await expect(app.replay("original")).resolves.toBe(true);
    } else {
      expect(result).toEqual({ state: "confirmed", ...tradeAlreadySettled });
      await expect(app.replay("original")).rejects.toMatchObject(
        tradeAlreadySettled,
      );
    }
    const fallback = app.statements(
      "WHERE buyer.proven AND NOT buyer.assigned",
    );
    if (!interrupted) expect(fallback).toHaveLength(0);
    else {
      expect(fallback).toHaveLength(2);
      for (const [sql, params] of fallback) {
        expect(sql.replace(/\s+/g, " ")).toContain(
          "WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player' AND a.subject_id<>$3::uuid",
        );
        expect(params).toEqual([world, actor, "original", "sale"]);
      }
    }
  },
);
