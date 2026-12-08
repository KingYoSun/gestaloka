import type { Change } from "@gestaloka/contracts";
import type pg from "pg";
import { directPlaces } from "../world/locations.js";
import { derivedId, respawnHome } from "../world/model.js";
import {
  WorldConflict,
  spUseProhibition,
  type Dependency,
  type WorldContext,
  type WorldStore,
} from "../world/store.js";
import {
  commitPlayChange,
  directChangeScope,
  type DirectChangeScope,
} from "./play-change-scope.js";

export const permanentDeath = "permanent-death";
export const respawned = "respawned";
const deathEdgeId = (actor: string) => derivedId(`${permanentDeath}:${actor}`);

export async function latestRespawns(
  context: WorldContext,
  actors: readonly string[],
) {
  return (
    await Promise.all(
      actors.map(async (id) => {
        const [edge] = await context.marked(id, "status", respawned);
        return edge ? [{ id, at: edge.period.from }] : [];
      }),
    )
  ).flat();
}

export async function recordRespawn(
  context: WorldContext,
  change: Change,
  request: string,
  actor: string,
  at: number,
) {
  const script = derivedId(`${request}:${respawned}:${actor}`);
  for (const edge of await context.marked(actor, "status", respawned))
    change.endEdges.push(edge.id);
  change.nodes.push({
    id: script,
    kind: "script",
    text: "死亡後に復帰した。",
    viewers: [],
  });
  change.edges.push({
    id: derivedId(`${script}:content`),
    kind: "status",
    role: "content",
    source: actor,
    target: script,
    text: respawned,
    period: { from: at },
  });
}

// pending は、登録者の承認を待つ受領依頼の申請ID。
export type RespawnHome = { placeId: string; name: string; pending?: string };

export async function homeRecords(context: WorldContext, actor: string) {
  return Promise.all(
    (await context.marked(actor, "status", respawnHome)).map(async (edge) => ({
      edge,
      about: (
        await context.relations(
          edge.target,
          "status",
          "out",
          Number.MAX_SAFE_INTEGER,
        )
      ).filter((relation) => relation.role === "about"),
    })),
  );
}

export async function respawnHomePlace(context: WorldContext, actor: string) {
  const [record] = await homeRecords(context, actor);
  const target = record?.about.find((edge) => edge.text === "direct-place");
  const place = target && (await context.node(target.target));
  return place?.kind === "existence" ? place : undefined;
}

// ホームの記述と、その場所への関係。確定時には respawnHomeActor に本人を渡す。
export function homeChange(
  request: string,
  actor: string,
  place: { id: string; text: string },
  at: number,
): Pick<Change, "nodes" | "edges"> {
  const script = derivedId(`${request}:${respawnHome}`);
  const period = { from: at };
  return {
    nodes: [{ id: script, kind: "script", text: place.text, viewers: [] }],
    edges: [
      {
        id: derivedId(`${script}:content`),
        kind: "status",
        role: "content",
        text: respawnHome,
        source: actor,
        target: script,
        period,
      },
      {
        id: derivedId(`${script}:about`),
        kind: "status",
        role: "about",
        text: "direct-place",
        source: script,
        target: place.id,
        period,
      },
    ],
  };
}

export async function setRespawnHome(
  store: WorldStore,
  context: WorldContext,
  actor: string,
  request: string,
  at: number,
  ask: HomeRequest,
): Promise<RespawnHome | undefined> {
  const script = derivedId(`${request}:${respawnHome}`);
  const prior = await store.receipt(context.worldId, request);
  if (prior) {
    const node = prior.changes.nodes.find((entry) => entry.id === script);
    const place = prior.changes.edges.find((edge) => edge.source === script);
    if (!node || !place)
      throw new WorldConflict("同じ要求IDに異なる内容は使用できません");
    return { placeId: place.target, name: node.text };
  }

  const [placeId] = await directPlaces(context, actor);
  const place = placeId && (await context.node(placeId));
  if (!place || place.kind !== "existence") return;
  const records = await homeRecords(context, actor);
  const changes: Change = {
    ...homeChange(request, actor, place, at),
    revisions: [],
    endEdges: records.flatMap(({ edge, about }) => [
      edge.id,
      ...about.map((relation) => relation.id),
    ]),
  };
  const home = { placeId: place.id, name: place.text };
  if (await requestHome(store, context.worldId, actor, home, changes, at, ask))
    return { ...home, pending: request };
  await commitPlayChange(
    store,
    await store.claim(context.worldId, request),
    context,
    { commitId: request, at, respawnHomeActor: actor, changes },
    directChangeScope(changes),
  );
  return home;
}

export const homeApprovalMs = 7 * 24 * 3_600_000;
export type HomeRequest = (
  recipients: string[],
  text: string,
  share: {
    changes: Change;
    at: number;
    dependencies: Dependency[];
    directScope: DirectChangeScope;
    respawnHomeActor: string;
  },
) => Promise<unknown>;

// 本人以外が保管先に登録した場所は、登録者全員の承認を経てホームにする（ADR-134）。
export async function homeApprovers(
  context: WorldContext,
  actor: string,
  placeId: string,
) {
  return [
    ...new Set(
      (await context.relations(placeId, "has", "in", Number.MAX_SAFE_INTEGER))
        .filter((edge) => edge.role === "use" && edge.source !== actor)
        .map((edge) => edge.source),
    ),
  ];
}

// 承認が要るときは受領依頼を送り、true を返す。承認までに本人が移動しても
// 申請が無効にならないよう、確定時の前提は登録者と終える旧ホームの関係だけにする。
export async function requestHome(
  store: WorldStore,
  worldId: string,
  actor: string,
  home: { placeId: string; name: string },
  changes: Change,
  at: number,
  ask: HomeRequest,
) {
  const basis = store.context(worldId);
  const recipients = await homeApprovers(basis, actor, home.placeId);
  if (!recipients.length) return false;
  for (const id of changes.endEdges) await basis.edge(id);
  const name = (await store.context(worldId).node(actor))?.text ?? "人物";
  await ask(recipients, `${name}が「${home.name}」をホームにする`, {
    changes,
    at,
    dependencies: basis.dependencies,
    directScope: directChangeScope(changes),
    respawnHomeActor: actor,
  });
  return true;
}

export async function respawnPolicy(
  db: Pick<pg.Pool, "query">,
  worldId: string,
  actorIds: readonly string[] = [],
) {
  const { respawn_enabled, death_place_id, disabled_actor_ids } = (
    await db.query<{
      respawn_enabled: boolean;
      death_place_id: string | null;
      disabled_actor_ids: string[];
    }>(
      `SELECT c.respawn_enabled,c.death_place_id,ARRAY(
        SELECT actor_id FROM world_join
        WHERE construction_id=c.id AND respawn_disabled AND actor_id=ANY($2::uuid[])
        UNION
        SELECT actor_id FROM world_controlled_actor
        WHERE world_id=c.world_id AND respawn_disabled AND actor_id=ANY($2::uuid[])
      ) AS disabled_actor_ids FROM world_construction c WHERE c.id=$1`,
      [worldId, actorIds],
    )
  ).rows[0]!;
  return respawn_enabled
    ? {
        placeId: death_place_id,
        ...(actorIds.length && { disabledActorIds: disabled_actor_ids }),
      }
    : null;
}

export async function isPermanentlyDead(context: WorldContext, actor: string) {
  const edge = await context.edge(deathEdgeId(actor));
  return (
    edge?.kind === "status" &&
    edge.role === "content" &&
    edge.source === actor &&
    edge.text === permanentDeath &&
    edge.period.until === undefined
  );
}

export function recordPermanentDeath(
  change: Change,
  actor: string,
  at: number,
) {
  const script = derivedId(`${permanentDeath}:${actor}:script`);
  change.nodes.push({ id: script, kind: "script", text: "死亡している。" });
  change.edges.push({
    id: deathEdgeId(actor),
    kind: "status",
    role: "content",
    source: actor,
    target: script,
    text: permanentDeath,
    period: { from: at },
  });
}

export function recordDeathSpProhibition(
  change: Change,
  request: string,
  players: readonly string[],
  at: number,
) {
  const seconds = Number(process.env.DEATH_SP_LOCK_SECONDS?.trim() || 43_200);
  const until = at + seconds * 1000;
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 0 ||
    !Number.isFinite(new Date(until).getTime())
  )
    throw new Error("DEATH_SP_LOCK_SECONDS に有効な秒数を指定してください");
  if (!seconds) return [];
  return players.map((player) => {
    const script = derivedId(`${request}:${player}:${spUseProhibition}`);
    const id = derivedId(`${script}:content`);
    change.nodes.push({ id: script, kind: "script", text: "SP使用禁止" });
    change.edges.push({
      id,
      kind: "status",
      role: "content",
      source: player,
      target: script,
      text: spUseProhibition,
      release: "解除時刻を過ぎる。",
      period: { from: at, until },
    });
    return id;
  });
}
