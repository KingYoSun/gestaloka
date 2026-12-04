// 確定済みの「欲求を満たした」記録から、欲求を満たした場所の索引を作る（ADR-132）。
// 既定は件数だけを表示し、--apply を付けたときだけ書き込む。
import { parseArgs } from "node:util";
import { z } from "zod";
import { connectDatabases } from "@gestaloka/server";
import { WorldStore } from "@gestaloka/server/world";
import { backfillNeedPlaces } from "../packages/server/dist/runtime/needs.js";

const { values } = parseArgs({
  options: { world: { type: "string" }, apply: { type: "boolean" } },
});
const world = z.uuid().parse(values.world);
const db = connectDatabases();
const client = await db.postgres.connect();
try {
  await client.query("BEGIN");
  const graph = (
    await client.query<{ world_id: string }>(
      "SELECT world_id FROM world_construction WHERE id=$1 AND world_id IS NOT NULL",
      [world],
    )
  ).rows[0]?.world_id;
  if (!graph) throw new Error("構築済みの世界IDを指定してください");
  const satisfied = await backfillNeedPlaces(
    client,
    db.graph,
    new WorldStore(db.graph),
    world,
    graph,
  );
  const { rows } = await client.query(
    "SELECT need_id,count(DISTINCT place_id)::int AS places,count(*)::int AS rows FROM need_place WHERE world_id=$1 GROUP BY need_id",
    [world],
  );
  await client.query(values.apply ? "COMMIT" : "ROLLBACK");
  console.log(
    JSON.stringify({ world, satisfied, applied: !!values.apply, needs: rows }),
  );
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
  await db.close();
}
