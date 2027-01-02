import { randomInt, randomUUID } from "node:crypto";
import type { Commission, WorldEdge } from "@gestaloka/contracts";
import type pg from "pg";
import type { WorldContext } from "../world/store.js";
import { commissionRow } from "./reservation-patrol.js";
import { latest } from "./state-lifetime.js";

type Db = Pick<pg.Pool, "query">;
const commissionLimit = 20;
export const commissionHours = 24;
const aboutText = (edge: WorldEdge, text: string) =>
  edge.kind === "status" && edge.role === "about" && edge.text === text;
// 掲示板に結んだ依頼の型から、開いていない型と行き先の組を無作為に選び、掲示板の上限（省くと20件）まで貼る（ADR-193）。
// 期日を過ぎた依頼は先に消す。読むのは掲示板の型と行き先、掲示板の開いている依頼だけである。
export async function postCommissions(
  db: Db,
  world: string,
  context: WorldContext,
  boards: string[],
  now: () => Date,
) {
  for (const board of boards) {
    const pairs: {
      pattern: string;
      text: string;
      commission: Commission;
      place: { id: string; text: string };
    }[] = [];
    // 型は、発生用ノードと同じく、掲示板から status/content で結ぶ。
    for (const edge of await context.relations(
      board,
      "status",
      "out",
      latest,
    )) {
      const node =
        edge.role === "content" ? await context.node(edge.target) : undefined;
      if (node?.kind !== "script" || !node.commission) continue;
      for (const at of await context.relations(
        node.id,
        "status",
        "out",
        latest,
      )) {
        const place = aboutText(at, "commission-at")
          ? await context.node(at.target)
          : undefined;
        if (place?.kind === "existence")
          pairs.push({
            pattern: node.id,
            text: node.text,
            commission: node.commission,
            place: { id: place.id, text: place.text },
          });
      }
    }
    if (!pairs.length) continue;
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,226))", [
      `${world}:${board}`,
    ]);
    await db.query(
      `DELETE FROM bot_reservation WHERE world_id=$1 AND place_id=$2 AND due<=$3 AND ${commissionRow}`,
      [world, board, now()],
    );
    const open = (
      await db.query<{ actor_id: string; target_ids: string[] }>(
        `SELECT actor_id,target_ids FROM bot_reservation WHERE world_id=$1 AND place_id=$2 AND ${commissionRow}`,
        [world, board],
      )
    ).rows.map((row) => `${row.actor_id}:${row.target_ids[0]}`);
    await db.query(
      "DELETE FROM commission_cooldown WHERE world_id=$1 AND place_id=$2 AND until_at<=$3",
      [world, board, now()],
    );
    const blocked = new Set(open);
    for (const row of (
      await db.query<{ pattern: string; destination: string }>(
        "SELECT pattern,destination FROM commission_cooldown WHERE world_id=$1 AND place_id=$2",
        [world, board],
      )
    ).rows)
      blocked.add(`${row.pattern}:${row.destination}`);
    const free = pairs.filter(
      (pair) => !blocked.has(`${pair.pattern}:${pair.place.id}`),
    );
    const place = await context.node(board);
    const limit =
      (place?.kind === "existence" && place.commissionLimit) || commissionLimit;
    for (let n = open.length; n < limit && free.length; n++) {
      const [{ pattern, text, commission, place }] = free.splice(
        randomInt(free.length),
        1,
      ) as [(typeof pairs)[number]];
      const { item, reward } = commission;
      await db.query(
        "INSERT INTO bot_reservation(id,world_id,actor_id,due,text,place_id,target_ids,requirements,missing,reward) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          randomUUID(),
          world,
          pattern,
          new Date(+now() + commissionHours * 3600000),
          `${text}（行き先：${place.text}）`,
          board,
          [place.id],
          JSON.stringify([
            {
              label: item.label,
              count: item.count,
              usage: "consume",
              provided: 0,
            },
          ]),
          item.count,
          JSON.stringify({
            ...reward,
            minted: true,
            remaining: reward.count * item.count,
          }),
        ],
      );
    }
  }
}
// 行き先の場所を行き先にした、開いている掲示板の依頼に結ばれた発生用ノード（ADR-193）。
export async function commissionSpawns(
  db: Db,
  world: string,
  context: WorldContext,
  places: string[],
  now: () => Date,
) {
  if (!places.length) return [];
  const { rows } = await db.query<{ actor_id: string }>(
    `SELECT DISTINCT actor_id FROM bot_reservation WHERE world_id=$1 AND target_ids && $2::uuid[] AND due>$3 AND ${commissionRow}`,
    [world, places, now()],
  );
  const rules: string[] = [];
  for (const { actor_id } of rows)
    for (const edge of await context.relations(
      actor_id,
      "status",
      "out",
      latest,
    ))
      if (aboutText(edge, "commission-spawn")) rules.push(edge.target);
  return rules;
}
