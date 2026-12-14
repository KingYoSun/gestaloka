import { z } from "zod";

async function setHold(db, id, episode, suspended) {
  const target = episode
    ? "player_story_episode SET suspended=$2 WHERE story_id=$1 AND number=$3"
    : "player_story SET suspended=$2 WHERE id=$1";
  const result = await db.query(
    `UPDATE ${target}`,
    episode ? [id, suspended, episode] : [id, suspended],
  );
  if (!result.rowCount) return false;
  if (suspended)
    await db.query(
      "UPDATE player_story SET last_hold_at=clock_timestamp() WHERE id=$1",
      [id],
    );
  return true;
}

export async function reviewStory(engine, input) {
  const { storyId, episode, decision } = z
    .strictObject({
      action: z.literal("story-review"),
      reason: z.string().optional(),
      storyId: z.uuid().toLowerCase(),
      episode: z.number().int().positive().optional(),
      decision: z.enum(["inspect", "hold", "release"]),
    })
    .parse(input);
  const ledger = engine.withdrawals;
  const authority = await ledger.authority(
    engine.env.OPERATIONS_TOKEN_SECRET,
    true,
  );
  const target = storyId + ":" + (episode ?? 0);
  if (decision === "inspect") {
    const {
      rows: [story],
    } = await engine.pool.query(
      `SELECT s.title,s.author,s.public,s.suspended,s.deleted_at,e.number,e.title AS episode_title,
       e.suspended AS episode_suspended,e.deleted_at AS episode_deleted_at,e.body,e.image_key,e.thumbnail_key
       FROM player_story s LEFT JOIN player_story_episode e ON s.id=e.story_id AND e.number=$2
       WHERE s.id=$1 AND ($2::int IS NULL OR e.number IS NOT NULL)`,
      [storyId, episode ?? null],
    );
    if (!story) throw Error("STORY_NOT_FOUND");
    const [latest] = await ledger.query("storyStatus", [authority, target]);
    if (story.image_key)
      story.image = (await ledger.images().get(story.image_key))?.toString(
        "base64",
      );
    return { story, latest };
  }
  const reason = z.string().trim().min(1).parse(input.reason);
  const db = await engine.pool.connect();
  try {
    await db.query("BEGIN");
    const hold = decision === "hold";
    if (!(await setHold(db, storyId, episode, hold)))
      throw Error("STORY_NOT_FOUND");
    const [result] = await ledger.query("storyDecision", [
      authority,
      target,
      reason,
      hold,
    ]);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

// 解除時より古い本文には解除の判断を適用できない。復元時は停止だけを再適用する。
export async function restoreStoryHolds(engine, authority, at) {
  let after = "";
  for (;;) {
    const rows = await engine.withdrawals.query("storyHolds", [
      authority,
      after,
      at,
    ]);
    for (const { target } of rows) {
      const [id, episode] = target.split(":");
      await setHold(engine.pool, id, Number(episode), true);
      after = target;
    }
    if (rows.length < 50) return;
  }
}
