import type { WorldContext } from "./store.js";
import { derivedId, type Change } from "./model.js";
type Context = Pick<WorldContext, "locationsOf" | "outgoingRelations">;

export { LocationOp } from "@gestaloka/contracts";

/** 有効な経路で、content と about の両側に同じ端点が揃うもの。 */
export function routeEndpoints(edges: Change["edges"]) {
  const routes = new Map<
    string,
    { sources: Set<string>; targets: Set<string> }
  >();
  for (const edge of edges) {
    if (
      edge.kind !== "status" ||
      edge.period.until !== undefined ||
      edge.role !== "content" ||
      edge.text !== "route"
    )
      continue;
    if (!routes.has(edge.target))
      routes.set(edge.target, { sources: new Set(), targets: new Set() });
    routes.get(edge.target)!.sources.add(edge.source);
  }
  for (const edge of edges)
    if (
      edge.kind === "status" &&
      edge.role === "about" &&
      edge.text !== "route-requires" &&
      edge.period.until === undefined
    )
      routes.get(edge.source)?.targets.add(edge.target);
  const ids = new Set<string>();
  for (const { sources, targets } of routes.values())
    if (
      sources.size >= 2 &&
      sources.size === targets.size &&
      [...sources].every((id) => targets.has(id))
    )
      for (const id of sources) ids.add(id);
  return ids;
}

export function generatedFixedPlaces(
  changes: Change,
  declared: readonly string[],
  actor?: string | null,
) {
  const places = routeEndpoints(changes.edges);
  for (const id of declared) places.add(id);
  for (const edge of changes.edges)
    if (edge.kind === "has" && !edge.role) places.delete(edge.target);
  return changes.nodes
    .filter((n) => n.kind === "existence" && n.id !== actor && places.has(n.id))
    .map((n) => n.id);
}

const LATEST = Number.MAX_SAFE_INTEGER;

// 最新の始点を持つ所在記録のうち、終わっていないもの。人数によらず、まとめて読む。
async function currentLocations(
  context: Context,
  actors: Iterable<string>,
  at?: number,
) {
  const located = [...(await context.locationsOf(actors, at))].map(
    ([actor, { latest, active }]) =>
      [actor, active.filter((e) => e.period.from === latest)] as const,
  );
  const relations = await context.outgoingRelations(
    located.flatMap(([, edges]) => edges.map((e) => e.target)),
    "status",
    at ?? LATEST,
  );
  return new Map(
    located.map(([actor, edges]) => [
      actor,
      edges.map((edge) => {
        const about = relations
          .get(edge.target)!
          .filter((a) => a.role === "about");
        const direct = about.filter((a) => a.text === "direct-place");
        return {
          edge,
          aboutIds: about.map((a) => a.target).sort(),
          directPlaceId: direct.length === 1 ? direct[0]!.target : null,
        };
      }),
    ]),
  );
}
export async function locationRecords(
  context: Context & Pick<WorldContext, "node">,
  actor: string,
  at?: number,
) {
  return Promise.all(
    (await currentLocations(context, [actor], at))
      .get(actor)!
      .map(async ({ edge, ...place }) => ({
        id: edge.id,
        at: edge.period.from,
        text: (await context.node(edge.target, at ?? LATEST))!.text,
        ...place,
      })),
  );
}
export async function directPlacesOf(
  context: Context,
  actors: Iterable<string>,
  at?: number,
) {
  return new Map(
    [...(await currentLocations(context, actors, at))].map(
      ([actor, records]) => {
        const ids = new Set(records.map((r) => r.directPlaceId));
        const [id] = ids;
        return [actor, ids.size === 1 && id ? [id] : []];
      },
    ),
  );
}
export async function directPlaces(
  context: Context,
  actor: string,
  at?: number,
) {
  return (await directPlacesOf(context, [actor], at)).get(actor)!;
}

export const exploreRouteLimit = 12;

/**
 * 新しい場所が、外へ抜ける場所（出口）が1つだけの行き止まりの中で、出口から4か所目以降になるか（#1248）。
 * nextToは新しい場所から道1本で着く場所。新しい場所から4歩の場所が1つだけか、その先（6歩）へ続くものが1つだけなら、
 * 外へはそこからしか抜けられない。出口から3か所までの枝は6歩に届かないので、脇に枝があっても変わらない。
 * 場所が多すぎて調べきれないときは断らない。
 */
export async function beyondExit(
  context: Pick<WorldContext, "routeSteps">,
  nextTo: string[],
) {
  const seen = new Set(nextTo);
  // 今の歩数の場所と、その途中で通った4歩の場所。
  let reached = new Map(nextTo.map((id) => [id, new Set<string>()]));
  for (let steps = 2; steps <= 6; steps++) {
    const found = await context.routeSteps([...reached.keys()], [...seen]);
    if (!found?.length) return false;
    const next = new Map<string, Set<string>>();
    for (const [from, to] of found) {
      const via = next.get(to) ?? new Set();
      for (const id of steps === 4 ? [to] : reached.get(from)!) via.add(id);
      next.set(to, via);
      seen.add(to);
    }
    if (steps === 4 && next.size === 1) return true;
    reached = next;
  }
  return new Set([...reached.values()].flatMap((via) => [...via])).size === 1;
}

/**
 * 通行の条件のある道を通らなければ from から to へ着けないとき、その道の手前の場所を返す（ADR-237）。
 * 条件のない道だけを to から逆にたどり、from に届かずに尽きたら着けない。
 * 100か所まで広がれば外とつながっているとみなし、調べ切らずに通す。
 */
export async function gateBefore(
  context: Pick<WorldContext, "routeEntrances">,
  from: string,
  to: string,
) {
  const seen = new Set([to]);
  let next = [to];
  let gate: { id: string; label: string } | undefined;
  while (next.length) {
    const found = await context.routeEntrances(next, [...seen]);
    gate ??= found.find(({ open }) => !open);
    next = found.filter(({ open }) => open).map(({ id }) => id);
    for (const id of next) seen.add(id);
    if (seen.has(from) || seen.size >= 100) return undefined;
  }
  return gate;
}

export function addRoute(
  changes: Change,
  requestId: string,
  at: number,
  source: { id: string; text: string },
  place: { id: string; text: string },
  text: string,
  requires?: string,
) {
  changes.nodes.push({ id: place.id, kind: "existence", text: place.text });
  linkRoute(
    changes,
    derivedId(`${requestId}:route`),
    at,
    [source, place],
    text,
    requires && { place: place.id, requires },
  );
}
export const returnRoute = (route: string) => derivedId(`${route}:return`);

// 二つの場所を、行き来の記述で結ぶ。どちらの場所を調べても相手の名前とIDを読める。
// 条件つきの場所へは、入る道と戻る道を別の記述にし、入る道にだけ条件を付ける（ADR-237）。
export function linkRoute(
  changes: Change,
  route: string,
  at: number,
  endpoints: { id: string; text: string }[],
  text: string,
  entry?: { place: string; requires: string } | "",
) {
  changes.nodes.push({ id: route, kind: "script", text });
  if (entry) {
    changes.nodes.push({ id: returnRoute(route), kind: "script", text });
    changes.edges.push({
      id: derivedId(`${route}:requires`),
      kind: "status",
      role: "about",
      text: "route-requires",
      source: route,
      target: entry.requires,
      period: { from: at },
    });
  }
  for (const endpoint of endpoints) {
    const inside = entry && endpoint.id === entry.place;
    changes.edges.push(
      {
        id: derivedId(`${route}:content:${endpoint.id}`),
        kind: "status",
        role: "content",
        text: "route",
        source: endpoint.id,
        target: inside ? returnRoute(route) : route,
        period: { from: at },
      },
      {
        id: derivedId(`${route}:about:${endpoint.id}`),
        kind: "status",
        role: "about",
        text: endpoint.text,
        source: entry && !inside ? returnRoute(route) : route,
        target: endpoint.id,
        period: { from: at },
      },
    );
  }
}
