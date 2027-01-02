import type { PlayCommand } from "@gestaloka/contracts";
import type { z } from "zod";
import { exploreRouteLimit } from "../world/locations.js";
import { readPlaceSeries } from "../world/place-series.js";
import type { WorldContext } from "../world/store.js";

type ExploreInput = Extract<
  z.infer<typeof PlayCommand>,
  { command: "explore" }
>;

export async function exploreGeography(
  context: WorldContext,
  input: ExploreInput,
  reject: (code: string, message: string) => never,
  now: () => Date,
): Promise<{
  input: ExploreInput;
  neighbors: { id: string; label: string; noExtraRoute?: true }[];
  placeSeriesByPlace: Record<string, string>;
}> {
  const { fromId: source, toId: to } = input;
  const neighbors = await context.routeNeighbors(
    source,
    undefined,
    exploreRouteLimit,
  );
  const ids = neighbors.map((n) => n.id);
  const full = await context.fullRoutePlaces(
    to && !ids.includes(to) ? [...ids, to] : ids,
  );
  // 新地点から戻る道も1か所。指定先と近道が重なるときは同じ場所として数える。
  const links = new Set(input.geography?.links?.map((link) => link.targetId));
  if (to) links.add(to);
  if (links.size + 1 > exploreRouteLimit)
    reject(
      "EXPLORE_ROUTE_LIMIT",
      `新しい場所からつながる先は、戻り道、指定先、近道を合わせて${exploreRouteLimit}か所までです。`,
    );
  if (
    neighbors.length === exploreRouteLimit ||
    [...links].some((id) => full.has(id))
  ) {
    const alternatives = neighbors
      .filter((n) => !full.has(n.id))
      .map((n) => `${n.label}（${n.id}）`);
    reject(
      "EXPLORE_ROUTE_LIMIT",
      (neighbors.length === exploreRouteLimit ? "接続元" : "指定した接続先") +
        `には既に${exploreRouteLimit}か所以上がつながっています。` +
        (alternatives.length
          ? `周辺で道を追加できる場所は${alternatives.join("、")}です。`
          : "別の場所から探索してください。"),
    );
  }
  const memberships = await readPlaceSeries(
    context,
    [source, ...ids],
    now().getTime(),
  );
  return {
    input,
    neighbors: neighbors.map((n) =>
      full.has(n.id) || n.id === to ? { ...n, noExtraRoute: true } : n,
    ),
    placeSeriesByPlace: Object.fromEntries(
      [...memberships].map(([place, { text }]) => [place, text]),
    ),
  };
}
