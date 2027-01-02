import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { vi } from "vitest";
import type { setupBotPlayFixture } from "./bot-play-fixture.js";

type Botplay = ReturnType<typeof setupBotPlayFixture>;

// 認証の保存先とグラフの接続だけを差し替え、受付と削除処理の実物を動かす。
export const withdrawals =
  (isolated: Botplay["isolated"]) =>
  async (
    f: Awaited<ReturnType<Botplay["fixture"]>>,
    run: (
      hide: (i: number) => Promise<void>,
      erase: (i: number) => Promise<void>,
      accept: (i: number) => Promise<void>,
    ) => Promise<void>,
  ) => {
    const db = isolated.databases.postgres;
    const { Withdrawals } = await import(
      // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
      "../../infra/production/withdrawal.mjs"
    );
    const neo4j = createRequire(resolve("packages/server/package.json"))(
      "neo4j-driver",
    ) as { driver: () => unknown };
    vi.spyOn(neo4j, "driver").mockReturnValue({
      session: () => f.store.driver.session(),
      close: async () => {},
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 404 }),
    );
    const target = Object.assign(Object.create(Withdrawals.prototype), {
      engine: { pool: db, env: {}, settings: async () => ({}) },
      images: () => ({}),
      authority: async () => randomUUID(),
      query: async () => [{ keep: [] }],
    });
    const missing = (
      await db.query(
        "SELECT t FROM unnest($1::text[]) t WHERE to_regclass(t) IS NULL",
        [["checkpoint_writes", "checkpoint_blobs", "checkpoints"]],
      )
    ).rows.map(({ t }) => t as string);
    for (const table of missing)
      await db.query(`CREATE TABLE ${table}(thread_id text)`);
    try {
      await run(
        (i) => target.hide(db, f.people[i]!.id, []),
        // 復元後の再適用と同じ経路で消す。
        (i) =>
          target.erase(
            {
              user_id: f.people[i]!.id,
              identity_id: randomUUID(),
              keep: [],
              rules: [],
            },
            true,
          ),
        async (i) => {
          const user = f.people[i]!.id;
          const { rows } = await db.query(
            "SELECT ory_id FROM app_identity WHERE id=$1",
            [user],
          );
          await target.accept({ user, identity: rows[0].ory_id, keep: [] });
        },
      );
    } finally {
      for (const table of missing) await db.query(`DROP TABLE ${table}`);
    }
  };
