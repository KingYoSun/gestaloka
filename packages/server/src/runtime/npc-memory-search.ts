import type pg from "pg";
import {
  embed,
  judgmentQueryVectors,
  semanticConfig,
  signature,
} from "../world/judgment-semantic.js";
import type { NpcScope } from "./npc-orchestrator.js";

const bands = Array.from({ length: 12 }, (_, i) => i + 1);
export const memorySearchSchema = `
  ALTER TABLE npc_memory ADD COLUMN IF NOT EXISTS encoder text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS embedding real[], ADD COLUMN IF NOT EXISTS bands text[];
  CREATE INDEX IF NOT EXISTS npc_memory_encoder ON npc_memory(encoder,id) WHERE current;
  ${bands
    .map(
      (i) => `CREATE INDEX IF NOT EXISTS npc_memory_band_${i}
    ON npc_memory(world_id,actor_id,encoder,(bands[${i}])) WHERE current;`,
    )
    .join("\n")}`;

// An immutable memory version is indexed outside the game transaction. Superseded versions stay hidden.
export async function indexNpcMemory(db: pg.Pool) {
  const config = semanticConfig();
  if (!config) return;
  const { rows } = await db.query(
    `(SELECT world_id,actor_id,id,version,label,text FROM npc_memory WHERE current AND encoder<$1 ORDER BY encoder,id LIMIT 8)
     UNION ALL
     (SELECT world_id,actor_id,id,version,label,text FROM npc_memory WHERE current AND encoder>$1 ORDER BY encoder,id LIMIT 8)
     LIMIT 8`,
    [config.revision],
  );
  if (!rows.length) return;
  const vectors = await embed(
    config,
    rows.map((r) => "passage: " + r.label + " " + r.text),
  );
  await Promise.all(
    rows.map((row, i) =>
      db.query(
        `UPDATE npc_memory SET encoder=$5,embedding=$6,bands=$7
     WHERE world_id=$1 AND actor_id=$2 AND id=$3 AND version=$4 AND current AND encoder<>$5`,
        [
          row.world_id,
          row.actor_id,
          row.id,
          row.version,
          config.revision,
          vectors[i],
          signature(vectors[i]!).map(
            (code) => code + row.id.replaceAll("-", "").slice(0, 12),
          ),
        ],
      ),
    ),
  );
}

export async function recallNpcMemory(
  db: pg.Pool,
  scope: NpcScope,
  topics: string[],
) {
  const config = semanticConfig();
  if (!config || !topics.length) return [];
  const queries = await judgmentQueryVectors(config, topics);
  if (!queries?.length) return [];
  // Neighbours on either side of each projection use the owner-scoped btree, even on an empty partition.
  const probes = bands.flatMap((i) =>
    [true, false].map(
      (after) =>
        `(SELECT id FROM npc_memory WHERE world_id=$1 AND actor_id=$2 AND current AND encoder=$3
      AND bands[${i}] ${after ? ">=" : "<"} q.codes[${i}]
      ORDER BY bands[${i}] ${after ? "ASC" : "DESC"} LIMIT 8)`,
    ),
  );
  const { rows } = await db.query(
    `WITH probes AS (
       SELECT DISTINCT p.id FROM (VALUES ${queries.map((_, i) => `($${4 + i}::text[])`).join(",")}) q(codes)
       CROSS JOIN LATERAL (${probes.join(" UNION ALL ")}) p)
     SELECT m.id,m.version,m.book,m.label,m.text,m.fields,m.refs AS "references",m.links,m.source,m.at,m.embedding
     FROM probes p JOIN npc_memory m ON m.world_id=$1 AND m.actor_id=$2 AND m.id=p.id AND m.current AND m.encoder=$3`,
    [
      scope.world_id,
      scope.actor_id,
      config.revision,
      ...queries.map((q) => q.codes),
    ],
  );
  return rows
    .map(({ embedding, ...entry }) => ({
      entry,
      score: Math.max(
        ...queries.map((q) =>
          q.vec.reduce((sum, value, i) => sum + value * embedding[i], 0),
        ),
      ),
    }))
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
    .slice(0, 2)
    .map((r) => r.entry);
}
