import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker from "../../infra/production/withdrawal-d1/worker.mjs";
import { Withdrawals } from "../../infra/production/withdrawal.mjs";

test("D1台帳は復元中の変更と消去済み世代の再公開を拒む", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    await readFile(
      new URL(
        "../../infra/production/withdrawal-d1/schema.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const secret = randomUUID(),
    url = "https://ledger.test/",
    token = randomUUID();
  const binding = {
    prepare: (sql) => ({
      bind: (...values) => ({
        all: () => ({
          results: db
            .prepare(sql)
            .all(Object.fromEntries(values.map((v, i) => ["?" + (i + 1), v]))),
        }),
      }),
    }),
  };
  t.mock.method(globalThis, "fetch", (url, init) =>
    worker.fetch(new Request(url, init), { DB: binding, LEDGER_TOKEN: token }),
  );
  const engine = {
    env: { WITHDRAWAL_LEDGER_D1_URL: url, WITHDRAWAL_LEDGER_D1_TOKEN: token },
    project: "demo",
    root: "unused",
    load: async () => null,
    save: async () => {},
  };
  const a = new Withdrawals(engine),
    b = new Withdrawals(engine);
  assert.throws(
    () =>
      new Withdrawals({ ...engine, env: { WITHDRAWAL_LEDGER_D1_URL: url } }),
  );
  await assert.rejects(
    new Withdrawals({
      ...engine,
      env: { ...engine.env, WITHDRAWAL_LEDGER_D1_TOKEN: "bad" },
    }).authority(secret),
  );
  await assert.rejects(a.query("DROP TABLE withdrawal_authority"));
  const id = randomUUID(),
    legacy = randomUUID(),
    receipt = randomUUID(),
    user = randomUUID(),
    keep = [randomUUID()];
  await a.query("register", [
    createHash("sha256")
      .update("withdrawal-ledger:")
      .update(secret)
      .digest("hex"),
    id,
  ]);
  assert.equal(await b.authority(secret), id);
  await assert.rejects(b.authority(randomUUID()), /UNAVAILABLE/);
  await a.query("legacy", [id, legacy]);
  const insert = () =>
    a.query("accept", [
      id,
      randomUUID(),
      user,
      randomUUID(),
      keep,
      30,
      engine.project,
    ]);
  await a.query("accept", [
    id,
    receipt,
    user,
    randomUUID(),
    keep,
    30,
    engine.project,
  ]);
  assert.equal((await insert())[0].receipt, receipt);
  assert.deepEqual((await a.query("page", [id, false, null]))[0].keep, keep);
  assert.equal((await a.query("pending", [id, null])).length, 1);
  const before = "2001-01-01T00:00:00.000Z",
    after = "2099-01-01T00:00:00.000Z";
  const [deadline, none] = await a.deadlines(id, [before, after]);
  assert.equal(
    Date.parse(deadline) - Date.parse((await a.status(receipt)).confirmed_at),
    60 * 86400000,
  );
  assert.equal(none, null);
  await a.query("processed", [receipt]);
  const manifest = { at: before, withdrawalAuthority: id, id: legacy };
  const replay = new Withdrawals({ ...engine, load: async () => id });
  replay.erase = async () => {};
  await assert.rejects(replay.apply(id, true), /REVIEW_PENDING/);
  await a.query("reviewed", [receipt, JSON.stringify([{ field: "test" }])]);
  await a.query("processed", [receipt]);
  assert.deepEqual((await a.query("review", [id, receipt]))[0].rules, [
    { field: "test" },
  ]);
  const decide = (hold) =>
    a.query("storyDecision", [id, user + ":1", "確認", hold]);
  await decide(true);
  assert.equal((await a.query("storyHolds", [id, "", after])).length, 1);
  await decide(false);
  assert.equal((await a.query("storyHolds", [id, "", after])).length, 0);
  assert.equal((await a.query("storyHolds", [id, "", before])).length, 1);
  await a.checkRestore(secret, { at: before, id: legacy });
  await assert.rejects(
    a.checkRestore(secret, { at: before, id: randomUUID() }),
  );
  await assert.rejects(
    a.checkRestore(secret, { ...manifest, withdrawalAuthority: randomUUID() }),
  );
  await assert.rejects(
    a.checkRestore(secret, manifest, async () => {
      await assert.rejects(b.checkRestore(secret, manifest, async () => {}));
      await assert.rejects(insert());
      await assert.rejects(decide(true));
      await assert.rejects(b.finish(id, null));
      await replay.apply(id, true);
      throw Error("interrupted");
    }),
    /interrupted/,
  );
  await b.checkRestore(secret, manifest, async () => {});
  await b.finish(id, null);
  assert.ok((await a.status(receipt)).finished_at);
  assert.deepEqual(await a.query("page", [id, true, null]), []);
  await assert.rejects(a.checkRestore(secret, manifest));
  await a.checkRestore(secret, { ...manifest, at: after });
});
