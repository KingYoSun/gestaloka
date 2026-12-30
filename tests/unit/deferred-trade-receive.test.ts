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
  { label: "青布", count: 2, holding: { fromId: "seller", toId: actor } },
];
const completed = {
  applicationId: "sale",
  state: "accepted",
  items,
  message: "青布×2",
};

function setup({ interrupted = false, paid = true, confirmed = true } = {}) {
  const row = {
    id: "sale",
    world_id: world,
    sender: "seller",
    recipients: [actor],
    share: {
      items,
      ...(paid && { seriesExchange: {} }),
      changes: { nodes: [], revisions: [] },
    },
    result: interrupted ? null : completed,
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
      return { commitId: row.id, committedAt };
    }),
    context: () => ({ node: async (id: string) => ({ text: id }) }),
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
  const replay = (user: string) =>
    applications.checkSavedReceipt(db, world, actor, row.id, user);
  const statements = (part: string) =>
    query.mock.calls.filter(([sql]) => sql.includes(part));
  return { row, receive, replay, replan, store, statements };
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
    await expect(app.replay("original")).resolves.toBeUndefined();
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
    expect(notices[0]?.[1].slice(2, 6)).toEqual([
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
