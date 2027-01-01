import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { isolated, fixture, setNpc } = botPlay;

test.each([
  { accept: false, ended: "cancelled" },
  { accept: true, ended: "completed" },
])(
  "親のない先の用件が受領の結果で終わっても（$ended）、待つ用件は再開し、段取りは完了のときだけ続く（ADR-154、ADR-212）",
  async ({ accept, ended }) => {
    const { access, auth } = botPlay,
      f = await fixture(),
      db = isolated.databases.postgres,
      [actorId, , counterpartId] = f.actors as [string, string, string];
    await setNpc(f, 0, "bot");
    const operate = async (input: object) => {
      const id = randomUUID();
      await auth.operations.execute(
        f.admin.id,
        id,
        {
          worldId: f.world,
          actorId,
          reason: "隔離試験",
          ...input,
        } as never,
        { players: access.players },
      );
      return id;
    };
    const put = (command: object) =>
      operate({ operation: "npcs.tasks.put", command });
    const task = async (id: string) =>
      (
        await db.query(
          "SELECT state,version,evidence->>'taskState' AS ended,plan FROM npc_task WHERE id=$1",
          [id],
        )
      ).rows[0];
    const report = "木箱の件が済みました。";
    const content = {
      purpose: "木箱の件を伝える",
      completion: "相手に伝える",
      counterpartId,
    };
    const waiting = await put({
      action: "instruct",
      ...content,
      plan: [{ do: "tell", to: "人物2", text: report }],
    });
    const item = (
      await f.apply([
        { type: "create", label: "木箱", holder: actorId, basis: "持ち物" },
      ])
    ).changes.nodes.find((n) => n.text === "木箱")!.id;
    const { applicationId } = await f.send(0, {
      command: "update",
      text: "木箱を渡す",
      deferredUntil: new Date(Date.now() + 60_000).toISOString(),
      dependencies: [],
      operations: [
        { type: "move", item, from: actorId, to: counterpartId, basis: "渡す" },
      ],
    });
    const prior = await put({
      action: "restore",
      purpose: "木箱を渡す",
      completion: "木箱が渡る",
      proof: { kind: "item", toId: counterpartId, label: "木箱" },
      counterpartId,
      wait: { kind: "receipt", id: applicationId },
    });
    const { version: expectedVersion } = await task(waiting);
    await put({
      action: "restore",
      ...content,
      existing: { taskId: waiting, expectedVersion },
      wait: { kind: "task", id: prior },
    });
    expect((await task(waiting)).state).toBe("waiting");
    await f.send(2, { command: "receive", applicationId, accept });
    expect((await task(prior)).state).toBe(ended);
    expect(await task(waiting)).toMatchObject({
      state: "ready",
      ended,
      plan: accept ? { next: 0 } : null,
    });

    // 一人で起きても、取り消しの後は伝言も完了の通知も出さず、次の判断を待つ。
    await operate({ operation: "npcs.put", controller: "server" });
    f.calls.mockClear();
    for (let i = 0; i < 4; i++) {
      await db.query(
        "UPDATE bot_npc SET work_due=now()-interval '1 minute' WHERE world_id=$1 AND actor_id=$2",
        [f.world, actorId],
      );
      await access.botPlay.tickNpcs(f.world);
    }
    expect(f.calls).not.toHaveBeenCalled();
    expect((await task(waiting)).state).toBe(accept ? "completed" : "ready");
    const texts = (
      await db.query<{ text: string }>(
        "SELECT text FROM player_notice WHERE world_id=$1 AND actor_id=$2",
        [f.world, counterpartId],
      )
    ).rows.map(({ text }) => text);
    for (const sent of [report, "「木箱の件を伝える」が完了しました"])
      expect(texts.some((text) => text.includes(sent))).toBe(accept);
  },
);
