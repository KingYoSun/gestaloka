import { isolatedDatabases } from "../support/isolated-db.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { defineSchema } from "@gestaloka/server";

const isolated = isolatedDatabases();
const pool = isolated.databases.postgres;
const definition = `ALTER TABLE scene ADD COLUMN IF NOT EXISTS closed boolean;
  ALTER TABLE request ADD COLUMN IF NOT EXISTS received_at timestamptz;`;
beforeAll(async () => {
  await isolated.setup();
  await pool.query("CREATE TABLE scene(id int); CREATE TABLE request(id int)");
});
afterAll(() => isolated.close());

/** 稼働中の取引が request を読んだ後に scene を読む間へ、起動時の定義が割り込む(#778)。 */
async function interleave(define: () => Promise<unknown>) {
  const running = await pool.connect();
  try {
    await running.query("BEGIN");
    await running.query("SELECT * FROM request");
    const defining = define().then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM pg_locks WHERE relation='request'::regclass AND NOT granted",
            )
          ).rows[0].n,
        { interval: 5 },
      )
      .toBe(1);
    const reading = await running.query("SELECT * FROM scene").then(
      () => undefined,
      (error: { code?: string }) => error.code,
    );
    await running.query("ROLLBACK");
    return { reading, defining: await defining };
  } finally {
    running.release();
  }
}

test("複数の文を1つの取引で流す定義は、稼働中の取引と逆順にロックを取って行き詰まる", async () => {
  const { reading, defining } = await interleave(() => pool.query(definition));
  // どちらの取引が取り消されるかは、PostgreSQLが行き詰まりを調べる時機で変わる。
  expect([reading, defining].filter(Boolean)).toEqual(["40P01"]);
});

test("起動時の定義はロック待ちを打ち切ってやり直し、稼働中の取引を先に通して確定する", async () => {
  expect(await interleave(() => defineSchema(pool, definition))).toEqual({
    reading: undefined,
    defining: undefined,
  });
  const { rows } = await pool.query(
    "SELECT attname FROM pg_attribute WHERE attrelid IN ('scene'::regclass,'request'::regclass) AND attname IN ('closed','received_at') ORDER BY attname",
  );
  expect(rows.map(({ attname }) => attname)).toEqual(["closed", "received_at"]);
});
