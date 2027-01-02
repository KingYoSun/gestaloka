import type pg from "pg";
import { AccessError } from "../http/access-error.js";
import { checkBaseEntry, type BaseFee } from "./base-policy.js";
import type { BelongingOp } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { derivedId, type Change } from "../world/model.js";
import type { WorldContext } from "../world/store.js";

type Db = Pick<pg.Pool, "query">;
export type Locate = Extract<BelongingOp, { type: "locate" }>;
export const latest = Number.MAX_SAFE_INTEGER;
export const vehiclePageSize = 20;
export const destinationOf = (op: Locate) =>
  op.directPlaceId ?? (op.aboutIds.length === 1 ? op.aboutIds[0] : undefined);

export function vehicleError(code: string, message: string): never {
  throw new AccessError(409, code, message);
}

export async function isVehicle(context: WorldContext, id: string) {
  return (await context.marked(id, "status", "vehicle")).length > 0;
}

export async function vehicleOperator(
  context: Pick<WorldContext, "marked" | "relations">,
  vehicleId: string,
) {
  const [edge] = await context.marked(vehicleId, "status", "operator");
  if (!edge) return undefined;
  const about = (
    await context.relations(edge.target, "status", "out", latest)
  ).filter((relation) => relation.role === "about");
  return (
    about[0] && {
      actorId: about[0].target,
      edges: [edge.id, ...about.map((a) => a.id)],
    }
  );
}

export function assignOperator(
  changes: Change,
  request: string,
  at: number,
  vehicleId: string,
  actorId: string,
) {
  const script = derivedId(`${request}:operator`);
  changes.nodes.push({ id: script, kind: "script", text: "専用の操縦権" });
  changes.edges.push(
    {
      id: derivedId(`${script}:content`),
      kind: "status",
      role: "content",
      text: "operator",
      source: vehicleId,
      target: script,
      period: { from: at },
    },
    {
      id: derivedId(`${script}:about`),
      kind: "status",
      role: "about",
      source: script,
      target: actorId,
      period: { from: at },
    },
  );
}

export async function vehiclePosition(
  context: WorldContext,
  vehicleId: string,
) {
  const holding = await context.holding(vehicleId);
  const containers: string[] = [];
  if (holding) {
    let current = holding;
    for (;;) {
      if (current.source === vehicleId || containers.includes(current.source))
        vehicleError(
          "LOCATION_CYCLE",
          "所持先が循環しているため所在地を確認できません",
        );
      containers.push(current.source);
      const next = await context.holding(current.source);
      if (!next) break;
      current = next;
    }
  }
  const root = containers.at(-1);
  const [location] = await directPlaces(context, root ?? vehicleId);
  return { holding, containers, root, placeId: location ?? root };
}

export async function ride(context: WorldContext, actor: string) {
  const [vehicleId] = await directPlaces(context, actor);
  if (!vehicleId || !(await isVehicle(context, vehicleId))) return undefined;
  const { placeId } = await vehiclePosition(context, vehicleId);
  return { vehicleId, directPlaceId: vehicleId, outerPlaceId: placeId ?? null };
}

// 自分で判断できる人物。NPCか、プレイヤーが操作する人物。
export async function vehiclePerson(db: Db, graph: string, id: string) {
  const { rows } = await db.query<{ controller: string | null; npc: boolean }>(
    `SELECT n.controller,true AS npc FROM bot_npc n JOIN world_construction c ON c.id=n.world_id
     WHERE c.world_id=$1 AND n.actor_id=$2
     UNION ALL SELECT NULL,false FROM world_controlled_actor WHERE world_id=$1 AND actor_id=$2
     ORDER BY npc DESC LIMIT 1`,
    [graph, id],
  );
  return rows[0];
}

export async function holdingActor(
  db: Db,
  context: WorldContext,
  actor: string,
  position: Awaited<ReturnType<typeof vehiclePosition>>,
) {
  for (const id of position.containers) {
    const access = await context.storageAccess(id, actor);
    if (access.registered) {
      if (!access.allowed)
        vehicleError(
          "STORAGE_NOT_REGISTERED",
          "乗り物を取り出せる保管先を指定してください",
        );
      return actor;
    }
  }
  const { root } = position;
  return root &&
    (root === actor || (await vehiclePerson(db, context.worldId, root)))
    ? root
    : undefined;
}

// 現地に出ている乗り物を手に戻すときに終える所在の記録。乗り物でない物、人物、現地に出ていない乗り物は空。
export async function stowableVehicle(
  db: Db,
  context: WorldContext,
  actor: string,
  id: string,
) {
  if (
    !(await isVehicle(context, id)) ||
    (await vehiclePerson(db, context.worldId, id))
  )
    return [];
  const { active } = await context.locations(id);
  if (!active.length) return [];
  const [from] = await directPlaces(context, actor);
  if (from !== id)
    requireVehicleHere(from, (await directPlaces(context, id))[0]);
  if ((await context.locationSubjects(id, latest, { limit: 1 })).length)
    vehicleError(
      "VEHICLE_OCCUPIED",
      "乗っている人物が全員降りてから手に戻してください",
    );
  const operator = await vehicleOperator(context, id);
  if (operator && operator.actorId !== actor)
    vehicleError(
      "VEHICLE_OPERATED",
      "ほかの人物が操縦権を持つ乗り物は手に戻せません",
    );
  const about = await context.outgoingRelations(
    active.map((e) => e.target),
    "status",
    latest,
  );
  return [
    ...active,
    ...[...about.values()].flat().filter((e) => e.role === "about"),
  ];
}

export function requireVehicleHere(
  place: string | null | undefined,
  vehiclePlace: string | undefined,
) {
  if (!vehiclePlace || place !== vehiclePlace)
    vehicleError("VEHICLE_NOT_HERE", "乗り物と同じ場所で操作してください");
}

// 今の本人では満たせない、道の条件（ADR-237）。
export async function unmetRequirements(
  context: WorldContext,
  mover: string,
  from: string | undefined,
  to: string | undefined,
  at: number,
) {
  if (!from || !to || from === to) return [];
  const required = [
    ...new Set(
      (
        await Promise.all(
          (await context.routesBetween(from, to)).map((route) =>
            context.relations(route, "status", "out", latest),
          ),
        )
      )
        .flat()
        .filter((e) => e.role === "about" && e.text === "route-requires")
        .map((e) => e.target),
    ),
  ];
  if (!required.length) return [];
  const met = await context.capabilities(mover, required, at);
  return Promise.all(
    required
      .filter((id) => !met.has(id))
      .map(async (id) => ({ id, text: (await context.node(id))!.text })),
  );
}

export const requirementText = (required: readonly { text: string }[]) =>
  `この道を通るには、${required.map(({ text }) => `「${text}」`).join("と")}が要ります`;

// 条件を満たすと認めた手段を残す。乗り物は、それ自身の能力として残す。
export function recordCapability(
  changes: Change,
  at: number,
  mover: string,
  required: { id: string; text: string },
  meansId?: string,
) {
  const script = derivedId(
    `${mover}:capability:${required.id}:${meansId ?? ""}`,
  );
  const edge = (
    role: "content" | "about",
    source: string,
    target: string,
    text?: string,
  ) =>
    changes.edges.push({
      id: derivedId(`${script}:${role}:${target}`),
      kind: "status",
      role,
      ...(text && { text }),
      source,
      target,
      period: { from: at },
    });
  changes.nodes.push({
    id: script,
    kind: "script",
    text: `「${required.text}」を満たす`,
  });
  edge("content", mover, script, "capability");
  edge("about", script, required.id);
  if (meansId) edge("about", script, meansId, "means");
}

function arrival(subjectId: string, placeId: string, text: string): Locate {
  return { type: "locate", subjectId, aboutIds: [placeId], text };
}

export function vehicleLocate(
  actor: string,
  vehicleId: string,
  destinationId?: string,
) {
  return arrival(
    destinationId ? vehicleId : actor,
    destinationId ?? vehicleId,
    destinationId ? "乗り物で移動する" : "乗り物に乗る",
  );
}

export async function checkVehicleTravel(
  db: Db,
  world: string,
  context: WorldContext,
  actor: string,
  vehicleId: string,
  to: string,
) {
  const { rows } = await db.query<{ actor_id: string }>(
    "SELECT actor_id FROM bot_companion WHERE world_id=$1 AND npc_id=$2",
    [world, vehicleId],
  );
  // 乗り物自身の移動は自走として扱う。
  if (
    actor !== vehicleId &&
    rows[0]?.actor_id !== actor &&
    ((await vehicleOperator(context, vehicleId))?.actorId !== actor ||
      !(await directPlaces(context, actor)).includes(vehicleId))
  )
    vehicleError(
      "VEHICLE_CONTROL_REQUIRED",
      "操縦権を持って乗車するか、同行中の乗り物を指定してください",
    );
  const { placeId, holding } = await vehiclePosition(context, vehicleId);
  if (holding)
    vehicleError("VEHICLE_NOT_DEPLOYED", "乗り物を現地に出してください");
  if (!placeId || (await context.node(to))?.kind !== "existence")
    vehicleError("VEHICLE_PLACE_REQUIRED", "現在地と移動先を確認してください");
  await checkLocationCycle(context, vehicleId, to);
  return { vehicleId, fromId: placeId, destinationId: to };
}

async function checkLocationCycle(
  context: WorldContext,
  subject: string,
  to: string,
) {
  const seen = new Set([subject]);
  let place: string | undefined = to;
  while (place) {
    if (seen.has(place))
      vehicleError("LOCATION_CYCLE", "所在が自分自身を指す移動はできません");
    seen.add(place);
    [place] = await directPlaces(context, place);
  }
}

export async function checkLocation(
  db: Db,
  world: string,
  context: WorldContext,
  actor: string,
  op: Locate,
): Promise<{
  travel?: Awaited<ReturnType<typeof checkVehicleTravel>>;
  board?: { vehicleId: string; directPlaceId: string; outerPlaceId: string };
  leave?: { vehicleId: string; directPlaceId: string };
  deploy?: Locate;
  release?: string;
  fees?: BaseFee[];
}> {
  const to = destinationOf(op);
  const [from] = await directPlaces(context, op.subjectId);
  if (await isVehicle(context, op.subjectId)) {
    if (!to) vehicleError("VEHICLE_PLACE_REQUIRED", "移動先を指定してください");
    const travel = await checkVehicleTravel(
      db,
      world,
      context,
      actor,
      op.subjectId,
      to,
    );
    // 乗り物で拠点へ入るときは、操縦する人物が条件を満たして入場料を払う（ADR-143）。
    return {
      travel,
      fees: await checkBaseEntry(db, world, context, actor, travel.fromId, to),
    };
  }
  if (to && (await isVehicle(context, to))) {
    await checkLocationCycle(context, op.subjectId, to);
    const position = await vehiclePosition(context, to);
    if (from !== to) requireVehicleHere(from, position.placeId);
    const holding = position.holding;
    if (holding) {
      const holder = await holdingActor(db, context, actor, position);
      if (holder && holder !== actor)
        vehicleError(
          "VEHICLE_NOT_DEPLOYED",
          "所持者が乗り物を現地に出してください",
        );
    }
    return {
      board: {
        vehicleId: to,
        directPlaceId: to,
        outerPlaceId: position.placeId!,
      },
      ...(holding
        ? {
            deploy: arrival(to, position.placeId!, "乗り物を現地に出す"),
            release: holding.id,
          }
        : {}),
    };
  }
  if (from && (await isVehicle(context, from))) {
    const { placeId } = await vehiclePosition(context, from);
    requireVehicleHere(to, placeId);
    return { leave: { vehicleId: from, directPlaceId: placeId! } };
  }
  return {
    fees: await checkBaseEntry(db, world, context, op.subjectId, from, to),
  };
}
