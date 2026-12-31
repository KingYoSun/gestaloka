import type pg from "pg";
import type { z } from "zod";
import type {
  NpcBaseList,
  NpcBaseListCommand,
  NpcBaseListResult,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { visibleTo } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { WorldConflict, type WorldContext } from "../world/store.js";
import type { PlayCompanions } from "./play-companions.js";
import { playerMaterial } from "./player-material.js";
import { acquireWorldLock } from "./world-lock.js";

type Db = Pick<pg.Pool, "query">;
type Subject = [
  db: Db,
  world: string,
  context: WorldContext,
  actor: string,
  target: string,
];
type Dependencies = {
  context: (world: string, db: Db) => Promise<WorldContext>;
  companions: Pick<PlayCompanions, "of">;
  now: () => Date;
  canSee: (...subject: Subject) => Promise<boolean>;
  subjectAccessible: (
    ...args: [
      ...Subject,
      owner: boolean,
      canSee: boolean,
      observed?: () => boolean,
    ]
  ) => Promise<boolean>;
};

const latest = Number.MAX_SAFE_INTEGER;
function unavailable(): never {
  throw new AccessError(
    409,
    "NPC_BASE_LIST_UNAVAILABLE",
    "追加できるNPCを確認できません",
  );
}

export class NpcBaseLists {
  constructor(private readonly deps: Dependencies) {}

  async #npcBaseSubject(
    db: Db,
    world: string,
    context: WorldContext,
    actor: string,
    target: string,
    observed?: ReadonlySet<string>,
  ) {
    const companion = await this.deps.companions.of(db, world, target);
    const owner = companion?.actor_id === actor;
    const canSee = await this.deps.canSee(db, world, context, actor, target);
    if (
      !(await this.deps.subjectAccessible(
        db,
        world,
        context,
        actor,
        target,
        owner,
        canSee,
        observed && (() => observed.has(target)),
      ))
    )
      return;
    const node = await context.node(target);
    if (
      node?.kind !== "existence" ||
      !visibleTo(node, actor, true) ||
      !(await playerMaterial(context, { node }, [], actor, {
        id: target,
        kind: "subject",
      }))
    )
      return;
    return { name: node.text, owner, canSee };
  }

  async #npcBaseIds(
    context: WorldContext,
    actor: string,
    npc: string,
    owner: boolean,
  ) {
    const uses = (await context.relations(npc, "has", "out", latest))
      .filter((edge) => edge.role === "use")
      .map((edge) => edge.target);
    const nodes = await context.nodes(uses);
    const readable = uses.filter((id) => {
      const node = nodes.get(id);
      return (
        node?.kind === "existence" && (owner || visibleTo(node, actor, false))
      );
    });
    return context.registeredBasePlaces(readable);
  }

  async npcBaseList(
    db: Db,
    world: string,
    user: string,
    actor: string,
    after?: string,
  ): Promise<z.infer<typeof NpcBaseList>> {
    const context = await this.deps.context(world, db);
    const pageSize = 20;
    const { rows } = await db.query<{
      npc_id: string;
      registered: boolean;
    }>(
      `SELECT l.npc_id, n.actor_id IS NOT NULL AS registered FROM player_npc_base_list l
         LEFT JOIN bot_npc n ON n.world_id=l.world_id AND n.actor_id=l.npc_id
         WHERE l.user_id=$1 AND l.world_id=$2 AND l.actor_id=$3 AND ($4::uuid IS NULL OR l.npc_id>$4)
         ORDER BY l.npc_id LIMIT $5`,
      [user, world, actor, after ?? null, pageSize + 1],
    );
    const page = rows.slice(0, pageSize);
    const next = rows.length > pageSize ? page.at(-1)!.npc_id : null;
    const unconfirmed = (targetId: string, name: string | null = null) => ({
      targetId,
      name,
      location: null,
      message: "確認できません" as const,
    });
    try {
      const observed = await context.observedReferences(
        actor,
        page.filter((row) => row.registered).map((row) => row.npc_id),
      );
      const items: z.infer<typeof NpcBaseList>["items"] = [];
      for (const { npc_id: targetId, registered } of page) {
        const npc =
          registered &&
          (await this.#npcBaseSubject(
            db,
            world,
            context,
            actor,
            targetId,
            observed,
          ));
        const [placeId] =
          npc && npc.canSee ? await directPlaces(context, targetId) : [];
        const place = placeId ? await context.node(placeId) : undefined;
        const readablePlace =
          place?.kind === "existence" &&
          visibleTo(place, actor, true) &&
          !(
            await db.query(
              `SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2
             UNION ALL SELECT 1 FROM world_access WHERE construction_id=$1 AND actor_id=$2 LIMIT 1`,
              [world, placeId],
            )
          ).rowCount;
        if (!npc || !placeId || !readablePlace) {
          items.push(unconfirmed(targetId, npc ? npc.name : null));
          continue;
        }
        const bases = await this.#npcBaseIds(
          context,
          actor,
          targetId,
          npc.owner,
        );
        items.push({
          targetId,
          name: npc.name,
          location: {
            place: place.text,
            checkedAt: this.deps.now().toISOString(),
            ...(bases.has(placeId) ? { atBase: true } : {}),
          },
        });
      }
      await context.validate();
      return { items, next };
    } catch (error) {
      if (!(error instanceof WorldConflict)) throw error;
      return { items: page.map((row) => unconfirmed(row.npc_id)), next };
    }
  }

  async updateNpcBaseList(
    db: Db,
    world: string,
    user: string,
    actor: string,
    input: z.infer<typeof NpcBaseListCommand>,
  ): Promise<z.infer<typeof NpcBaseListResult>> {
    const { action, targetId } = input;
    if (action === "remove") {
      await db.query(
        "DELETE FROM player_npc_base_list WHERE user_id=$1 AND world_id=$2 AND actor_id=$3 AND npc_id=$4",
        [user, world, actor, targetId],
      );
      return { targetId, state: "removed" };
    }
    await acquireWorldLock(db, world, "read");
    const context = await this.deps.context(world, db);
    const registered = await db.query(
      `SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$3
       AND NOT EXISTS (SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2)`,
      [world, actor, targetId],
    );
    try {
      const npc =
        registered.rowCount &&
        (await this.#npcBaseSubject(db, world, context, actor, targetId));
      if (
        !npc ||
        !(await this.#npcBaseIds(context, actor, targetId, npc.owner)).size
      )
        unavailable();
      await context.validate();
    } catch (error) {
      if (!(error instanceof WorldConflict)) throw error;
      unavailable();
    }
    await db.query(
      "INSERT INTO player_npc_base_list(user_id,world_id,actor_id,npc_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [user, world, actor, targetId],
    );
    return { targetId, state: "added" };
  }
}
