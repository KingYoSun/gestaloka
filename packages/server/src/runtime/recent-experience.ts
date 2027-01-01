import type pg from "pg";
import { derivedId } from "../world/model.js";
import type { Session } from "./bot-play.js";
import type { ChoiceOption } from "./choice-actions.js";
import { experienceTimeout } from "./evidence.js";
import { readSnapshot } from "./observation.js";
import { historyLimit } from "./state-selection.js";

type Db = Pick<pg.Pool, "query">;
type Entry = Session["data"]["entries"][number];

export const attemptAction = (text: string) =>
  text.length > 400 ? text.slice(0, 400) + "…" : text;

export const individualOutcomes = <T extends { proposals?: T[] }>(
  proposals: T[],
) => proposals.flatMap((p) => p.proposals ?? [p]);

type HistoryEntry = { actorId: string; input: string; result: unknown };
type Outcome = {
  text: string;
  success?: boolean;
  roll?: number;
  repeated?: boolean;
  proposals?: Outcome[];
};

export function recentExperienceCandidates(
  actor: string,
  entries: readonly HistoryEntry[],
) {
  const candidates = new Map<string, ChoiceOption>();
  // 過去の自称や他者の承認待ちを実演扱いしない。
  for (const entry of entries) {
    if (entry.actorId !== actor) continue;
    const { commitId, outcome, observation } =
      (entry.result as {
        commitId?: string;
        outcome?: Outcome;
        observation?: { id: string };
      } | null) ?? {};
    if (!commitId || !outcome) continue;
    let index = 0;
    for (const proposal of individualOutcomes(
      outcome.proposals ?? [{ ...outcome, text: entry.input }],
    )) {
      const position =
        outcome.proposals &&
        (proposal.roll !== undefined ||
          proposal.success === false ||
          "endEdges" in proposal)
          ? index++
          : undefined;
      if (!proposal.success || proposal.roll === undefined || proposal.repeated)
        continue;
      // その場の個体への作用は、出来事のIDの付け方が違う。どちらの記録かは照合で決まる。
      for (const id of observation
        ? [observation.id]
        : position === undefined
          ? [":experience", ":action"].map((suffix) =>
              derivedId(commitId + suffix),
            )
          : [derivedId(`${commitId}:proposal:${position}:experience`)])
        candidates.set(id, {
          id,
          label: "本人の実演",
          detail: attemptAction(proposal.text),
        });
    }
  }
  return candidates;
}

// 保存済みの履歴は db で読み、進行中のセッションの読み方は呼ぶ側が決める。
export async function recentWitnessedEntries(
  db: Db,
  world: string,
  actor: string,
  readSession: (db: Db) => Promise<Session | undefined>,
  from = 0,
) {
  const { rows } = await db.query<{ entries: Entry[] }>(
    `WITH scenes AS (
        (SELECT id FROM bot_scene WHERE world_id=$1 AND actor_id=$2 AND NOT closed)
        UNION ALL
        (SELECT id FROM bot_scene WHERE world_id=$1 AND actor_id=$2 AND closed ORDER BY created_at DESC,id DESC LIMIT 1)
      ) SELECT c.payload->'entries' AS entries FROM scenes s
        CROSS JOIN LATERAL (SELECT chat_id FROM bot_record WHERE scene_id=s.id AND actor_id=$2 ORDER BY chat_id DESC LIMIT $3) r
        JOIN bot_chat c ON c.id=r.chat_id WHERE c.recorded_at >= to_timestamp($4::double precision/1000)
        ORDER BY c.id DESC LIMIT $3`,
    [world, actor, historyLimit, from],
  );
  const session = await readSession(db);
  const member = session?.data.members.find((m) => m.actorId === actor);
  const pending =
    session?.data.entries
      .slice(member?.joinedAfterEntries ?? 0)
      .slice(-historyLimit) ?? [];
  return [
    ...pending.toReversed(),
    ...rows.flatMap((row) => (row.entries ?? []).toReversed()),
  ];
}

// 実演の候補は、読み取り専用の1つの接続だけで読む。発言の聞き手は復元しない。
export const readRecentExperiences = async (
  pool: pg.Pool,
  world: string,
  actor: string,
  readSession: (db: Db) => Promise<Session | undefined>,
) =>
  recentExperienceCandidates(
    actor,
    await readSnapshot(
      pool,
      (db) => recentWitnessedEntries(db, world, actor, readSession),
      experienceTimeout,
    ),
  );
