import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { NpcTaskChoice } from "../../packages/contracts/src/index.js";
import { NpcOrchestrator } from "../../packages/server/src/runtime/npc-orchestrator.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { isolated, fixture, setNpc } = botPlay;
const day = 86_400_000;

async function scene() {
  const { access, auth } = botPlay,
    f = await fixture(2),
    db = isolated.databases.postgres,
    work = access.botPlay.npcWork,
    [peer, npc] = f.actors as [string, string],
    scope = { world_id: f.world, actor_id: npc };
  await setNpc(f, 1, "server");
  const claim = (await work.claim(scope))!;
  const contents = {
    purpose: "蔵の様子を見る",
    terms: "鍵は預かったものを使う",
    completion: "蔵を確かめる",
    counterpartId: peer,
  };
  const put = (command: object, id = randomUUID()) =>
    auth.operations.execute(
      f.admin.id,
      id,
      {
        operation: "npcs.tasks.put",
        worldId: f.world,
        actorId: npc,
        reason: "隔離試験",
        command,
      } as never,
      { players: access.players },
    ) as Promise<{ taskId: string; state: string; version: number }>;
  const row = async (id: string) =>
    (await db.query("SELECT * FROM npc_task WHERE id=$1", [id])).rows[0];
  // 担当NPCが手番を終えながら記帳した用件を、確定の処理まで通す。
  const record = async (task: unknown, order = false) => {
    const id = randomUUID(),
      change = NpcTaskChoice.parse(task),
      choice = {
        claim,
        solo: false,
        ...(change.action === "progress" && { task: await row(change.taskId) }),
        ...(order && change.action === "progress"
          ? { orderProgress: change }
          : { updates: { task: change } }),
      };
    await work.validate(db, choice);
    await work.prepare(choice, id, { command: "end-turn" }, { turnKey: id });
    await work.complete(db, choice, id, "end-turn", {}, true);
    return (
      await db.query("SELECT task_id,outcome FROM npc_task_step WHERE id=$1", [
        id,
      ])
    ).rows[0];
  };
  const due = async (id: string) => {
    await db.query(
      "UPDATE npc_task SET next_at=now()-interval '1 minute' WHERE id=$1",
      [id],
    );
    for (let i = 0; i < 2; i++) await work.ready(scope, false);
  };
  return { f, db, work, scope, peer, npc, contents, put, row, record, due };
}

test.each([{ scheduled: true }, { scheduled: false }, {}])(
  "運営の時刻待ちは起動条件（$scheduled）のとおり同席・受領で起き、項目が付くのは期日まで待つときだけ（#1882）",
  async (start) => {
    const s = await scene(),
      at = new Date(Date.now() + day).toISOString(),
      wait = { kind: "time", at, ...start },
      held = start.scheduled === true,
      saved = { kind: "time", at, ...(held && { scheduled: true }) };
    const events = {
      contact: () => s.work.met(s.db, s.f.world, randomUUID(), [s.peer, s.npc]),
      receipt: () =>
        NpcOrchestrator.event(
          s.db,
          s.f.world,
          "receipt",
          randomUUID(),
          { outcome: "accepted" },
          [s.peer, s.npc],
        ),
    };
    for (const event of Object.values(events)) {
      const request = randomUUID(),
        command = { action: "instruct", ...s.contents, wait },
        first = await s.put(command, request);
      expect((await s.row(request)).wait).toEqual(saved);
      // 済んだ要求は、同じIDと本文で保存済みの結果を返す。
      expect(await s.put(command, request)).toEqual(first);
      const progress = {
        action: "progress",
        taskId: request,
        expectedVersion: 1,
        state: "waiting",
        note: "次の期日を待つ",
        wait,
      };
      await s.put(progress);
      const before = await s.row(request);
      expect(before).toMatchObject({ version: 2, purpose: s.contents.purpose });
      expect(before.wait).toEqual(saved);
      await event();
      const after = await s.row(request);
      if (!held) {
        expect(after).toMatchObject({ state: "ready", wait: null, version: 3 });
        continue;
      }
      expect(after).toEqual(before);
      await s.due(request);
      expect(await s.row(request)).toMatchObject({
        state: "ready",
        wait: null,
        version: 3,
        terms: s.contents.terms,
      });
    }
  },
);

test("担当NPCの登録・更新・注文の進捗も起動条件のとおり待ち、履歴の項目は省略と明示で変わらない（#1882）", async () => {
  const s = await scene(),
    at = new Date(Date.now() + day).toISOString(),
    { purpose, completion } = s.contents;
  const seen = [];
  for (const start of [{ scheduled: true }, { scheduled: false }, {}]) {
    const wait = { kind: "time", at, ...start },
      saved = { kind: "time", at, ...(start.scheduled && start) };
    const created = await s.record({
      action: "create",
      kind: "work",
      purpose,
      completion,
      wait,
    });
    const { rows } = await s.db.query(
      "SELECT wait FROM npc_task WHERE actor_id=$1 AND kind='work' AND NOT recovery ORDER BY ctid DESC LIMIT 1",
      [s.npc],
    );
    expect(rows[0].wait).toEqual(saved);
    const outcomes = [created.outcome];
    for (const order of [false, true]) {
      const { taskId } = await s.put({ action: "instruct", ...s.contents });
      if (order)
        await s.db.query("UPDATE npc_task SET order_record=$2 WHERE id=$1", [
          taskId,
          {
            acceptedAt: at,
            request: { ref: "1.1", customerId: s.peer, text: "頼む" },
          },
        ]);
      const step = await s.record(
        {
          action: "progress",
          taskId,
          expectedVersion: 1,
          note: "期日を待つ",
          state: "waiting",
          wait,
        },
        order,
      );
      expect((await s.row(taskId)).wait).toEqual(saved);
      expect(step.outcome.scheduled).toBe(
        start.scheduled && !order ? at : undefined,
      );
      await s.work.met(s.db, s.f.world, randomUUID(), [s.peer, s.npc]);
      expect((await s.row(taskId)).state).toBe(
        start.scheduled ? "waiting" : "ready",
      );
      outcomes.push(step.outcome);
    }
    seen.push(outcomes.map((outcome) => Object.keys(outcome).sort()));
  }
  expect(seen[1]).toEqual(seen[2]);
});

test.each([{ scheduled: false }, {}])(
  "早く起きてよい時刻待ち（$scheduled）は、進展のない手番が3回続くと取り消される（#1882）",
  async (start) => {
    const s = await scene(),
      { taskId } = await s.put({ action: "instruct", ...s.contents });
    for (let turn = 1; turn <= 3; turn++) {
      const { state, version } = await s.row(taskId);
      expect(state).toBe(turn === 1 ? "ready" : "waiting");
      await s.record({
        action: "progress",
        taskId,
        expectedVersion: version,
        note: "まだ始めない",
        state: "waiting",
        wait: {
          kind: "time",
          at: new Date(Date.now() + day).toISOString(),
          ...start,
        },
      });
    }
    expect((await s.row(taskId)).state).toBe("cancelled");
  },
);
