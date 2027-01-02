import { ReceiptResult } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import type { NpcRead } from "./npc-work.js";
import { historyLimit } from "./state-selection.js";

type Db = Pick<pg.Pool, "query">;
export async function receiptDecisions(
  db: Db,
  world: string,
  actor: string,
  applications: string[],
) {
  const { rows } = await db.query<{ result: z.infer<typeof ReceiptResult> }>(
    `SELECT c.payload->'receiptResult' AS result
       FROM bot_chat c JOIN bot_session s ON s.id=c.session_id
       WHERE s.world_id=$1 AND c.payload ? 'receiptResult'
         AND c.payload->'receiptResult'->>'applicationId'=ANY($3::text[])
         AND EXISTS (SELECT 1 FROM bot_record r JOIN bot_scene a ON a.id=r.scene_id AND a.actor_id=r.actor_id
                     WHERE r.chat_id=c.id AND r.actor_id=$2 AND a.world_id=$1)
       ORDER BY c.id`,
    [world, actor, applications],
  );
  return new Map(rows.map(({ result }) => [result.applicationId, result]));
}
export async function readReceiptEvidence(
  pool: Db,
  world: string,
  actor: string,
  read: NpcRead | undefined,
  peers: string[],
  references: string[],
  referencesOnly = false,
) {
  const parties = [
    actor,
    ...new Set([...(read ? [read.recipient] : []), ...peers]),
  ];
  if (parties.length < 2) return;
  const { rows } = await pool.query<{
    id: string;
    actor_id: string;
    received_at: Date;
    settled_items: unknown;
    receiving: {
      text: string;
      preview?: string[];
      recipients: string[];
      items?: unknown;
    };
  }>(
    `SELECT DISTINCT ON (candidate.id) candidate.id,candidate.actor_id,candidate.received_at,candidate.result->'receiving' AS receiving,step.result->'items' AS settled_items
       FROM (
         SELECT r.* FROM unnest(CASE WHEN $7::boolean THEN ARRAY[]::uuid[] ELSE $2::uuid[] END) sender(id) CROSS JOIN LATERAL (
           SELECT id,actor_id,received_at,result FROM bot_request
           WHERE world_id=$1 AND actor_id=sender.id AND result->>'state'='receiving'
           ORDER BY received_at DESC,id DESC LIMIT $4
         ) r
         UNION ALL
         SELECT id,actor_id,received_at,result FROM bot_request WHERE world_id=$1 AND id=ANY($3::uuid[])
           AND actor_id=ANY($2::uuid[]) AND result->>'state'='receiving'
       ) candidate LEFT JOIN npc_task_step step ON step.id=candidate.id
       WHERE CASE WHEN candidate.actor_id = $5
          THEN coalesce(candidate.result#>'{receiving,recipients}','[]'::jsonb) ?| $6::text[]
          ELSE coalesce(candidate.result#>'{receiving,recipients}','[]'::jsonb) ? $5::uuid::text END`,
    [
      world,
      parties,
      references,
      historyLimit + 1,
      actor,
      parties.slice(1),
      referencesOnly,
    ],
  );
  const perSender = new Map<string, number>();
  const referenced = new Set(references);
  const recent = rows.sort(
    (a, b) =>
      Number(referenced.has(b.id)) - Number(referenced.has(a.id)) ||
      +b.received_at - +a.received_at,
  );
  const eligible = recent.filter((row) => {
    const count = (perSender.get(row.actor_id) ?? 0) + 1;
    perSender.set(row.actor_id, count);
    return row.receiving && (count <= historyLimit || referenced.has(row.id));
  });
  const matches = eligible.slice(0, historyLimit);
  const more =
    eligible.length > matches.length ||
    [...perSender.values()].some((count) => count > historyLimit);
  const decisions = matches.length
    ? await receiptDecisions(
        pool,
        world,
        actor,
        matches.map((row) => row.id),
      )
    : new Map<string, z.infer<typeof ReceiptResult>>();
  const results: (Pick<
    z.infer<typeof ReceiptResult>,
    "applicationId" | "outcome"
  > & {
    senderId: string;
    text: string;
    items?: unknown;
    preview?: string[] | undefined;
  })[] = matches.flatMap(({ id, actor_id, receiving, settled_items }) => {
    const decision = decisions.get(id);
    return decision
      ? [
          {
            ...decision,
            senderId: actor_id,
            text: receiving.text?.slice(0, 800),
            preview: receiving.preview,
            ...(decision.outcome === "accepted" &&
              Array.isArray(settled_items ?? receiving.items) && {
                items: settled_items ?? receiving.items,
              }),
          },
        ]
      : [];
  });
  // A delayed receipt may no longer have a session record. Its saved decision is
  // visible only to the parties, and is only looked up by an existing reference.
  const missing = references.filter((id) => !decisions.has(id));
  if (missing.length) {
    const { rows: delayed } = await pool.query<{
      id: string;
      senderId: string;
      text: string;
      items: unknown;
      result: { state?: string };
    }>(
      `SELECT id,sender AS "senderId",left(share->>'text',800) AS text,share->'items' AS items,result
          FROM play_application WHERE world_id=$1 AND id=ANY($2::uuid[]) AND result IS NOT NULL
            AND ((sender=$3 AND recipients && $4::uuid[]) OR (sender=ANY($4::uuid[]) AND $3=ANY(recipients)))`,
      [world, missing, actor, parties.slice(1)],
    );
    for (const d of delayed) {
      const outcome = ReceiptResult.shape.outcome.safeParse(d.result.state);
      if (outcome.success)
        results.push({
          applicationId: d.id,
          outcome: outcome.data,
          senderId: d.senderId,
          text: d.text,
          ...(outcome.data === "accepted" && { items: d.items }),
        });
    }
  }
  if (referencesOnly)
    results.sort((a, b) =>
      (decisions.get(a.applicationId)?.at ?? "").localeCompare(
        decisions.get(b.applicationId)?.at ?? "",
      ),
    );
  if (results.length || more)
    return {
      ...(read && { sinceRequest: read.readId }),
      results,
      more,
      scope:
        "本人に届いた当事者間の最近の決着と、参照が示された決着。ここにない申請の成否は分かりません。",
    };
}
