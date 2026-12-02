import { randomInt } from "node:crypto";
import type { z } from "zod";
import type {
  Appearance,
  Change,
  ExchangeOffer,
  InstantProfile,
  WorldEdge,
  WorldNode,
} from "@gestaloka/contracts";
import {
  derivedId,
  type WorldContext,
  type WorldStore,
} from "../world/store.js";
import { directPlaces } from "../world/locations.js";
import { stoneLabel } from "../world/belongings.js";
import { commitPlayChange, directChangeScope } from "./play-change-scope.js";

const latest = Number.MAX_SAFE_INTEGER;
const about = (edge: WorldEdge, text: string) =>
  edge.role === "about" && edge.text === text;
const profileId = (group: string) => derivedId(group + ":profile");
const profileItemId = (group: string, index: number) =>
  derivedId(group + ":profile-item:" + index);

export async function instantProfile(
  ctx: WorldContext,
  group: string,
): Promise<InstantProfile | undefined> {
  const node = await ctx.node(profileId(group));
  return node?.kind === "script" ? node.instantProfile : undefined;
}

export function recordProfile(
  changes: Change,
  group: Appearance,
  profile: InstantProfile,
  at: number,
) {
  const { id, species } = group;
  changes.nodes.push(
    { id, kind: "existence", text: species },
    {
      id: profileId(id),
      kind: "script",
      text: species + "の出現時の設定",
      instantProfile: profile,
      viewers: [],
    },
  );
  const link = (
    kind: "has" | "status",
    target: string,
    role?: "skill" | "content",
  ) =>
    changes.edges.push({
      id: derivedId(id + ":" + target),
      kind,
      source: id,
      target,
      ...(role ? { role } : {}),
      period: { from: at },
    });
  for (const [index, item] of profile.items.entries()) {
    const { label, count, seriesId, unitsPerSlot } = item;
    const target = profileItemId(id, index);
    changes.nodes.push({
      id: target,
      kind: "existence",
      text: label,
      count,
      seriesId,
      unitsPerSlot,
    });
    link("has", target);
  }
  for (const [index, skill] of profile.skills.entries()) {
    const target = derivedId(id + ":profile-skill:" + index);
    changes.nodes.push({ id: target, kind: "script", ...skill });
    link("has", target, "skill");
  }
  for (const [index, text] of profile.states.entries()) {
    const target = derivedId(id + ":profile-state:" + index);
    changes.nodes.push({ id: target, kind: "script", text, viewers: [] });
    link("status", target, "content");
  }
}

// Only references exposed in the search result are hits. Neither free text nor
// internal dependency/version keys identify a node the player discovered.
function materialIds(value: unknown, ids: Set<string>) {
  if (Array.isArray(value)) {
    for (const item of value) materialIds(item, ids);
  } else if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    for (const [key, child] of Object.entries(row)) {
      if (["aboutIds", "sourceIds"].includes(key) && Array.isArray(child)) {
        for (const id of child) if (typeof id === "string") ids.add(id);
      } else if (
        ["source", "target"].includes(key) &&
        typeof child === "string"
      )
        ids.add(child);
      else if (
        key === "id" &&
        typeof child === "string" &&
        !("source" in row) &&
        !("aboutIds" in row)
      )
        ids.add(child);
      else materialIds(child, ids);
    }
  }
}

type Rule = NonNullable<Extract<WorldNode, { kind: "script" }>["spawn"]>;
// 当たりを抽選し、発生数を返す。外れは0。
function draw(rule: Rule, limit = Infinity) {
  if (randomInt(0x100000000) / 0x100000000 >= rule.probability) return 0;
  return Math.min(
    limit,
    "count" in rule
      ? rule.count
      : rule.minCount +
          Math.floor(Math.random() * (rule.maxCount - rule.minCount + 1)),
  );
}
// 物品と出現NPCは、発生数を持つ一つの出現にまとめる。
function appear(key: string, rule: Rule, count: number): Appearance[] {
  const { kind, species, description } = rule,
    counted = kind === "existence" || kind === "instant-npc";
  return Array.from(
    { length: counted ? Math.min(count, 1) : count },
    (_, i) => ({
      id: derivedId(key + ":" + i),
      kind,
      species,
      description,
      ...(counted ? { count } : {}),
    }),
  );
}
// 出現を出来事として記録し、個体以外をその場に残る発見物にする。その場に、呼称が同じ
// 個数つきの発見物があれば、現れた物品をそこへ足して物品を増やさない。状態が付いた発見物にも
// 足し、複数あれば個数の多いものを選ぶ。足した出現のidは、足した先の物品のidに書き換える。
export async function recordAppearances(
  ctx: WorldContext,
  changes: Change,
  request: string,
  event: Omit<Extract<WorldNode, { kind: "event" }>, "kind" | "period">,
  places: string[],
  at: number,
  appearances: Appearance[],
) {
  const stacks = new Map<string, Extract<WorldNode, { kind: "existence" }>>();
  const stackKey = (label: string, summons?: string) =>
    JSON.stringify([label, summons]);
  if (appearances.some((a) => a.kind === "existence")) {
    const standard = (await ctx.inventoryLimits()).unitsPerSlot;
    for (const place of places)
      for (const id of await groundItems(ctx, place)) {
        const node = await ctx.node(id);
        const key =
          node?.kind === "existence" ? stackKey(node.text, node.summons) : "";
        const known = stacks.get(key);
        if (
          node?.kind === "existence" &&
          node.count &&
          !node.seriesId &&
          (node.unitsPerSlot ?? standard) === standard &&
          ((await ctx.latestTime(id)) ?? 0) <= at &&
          (!known ||
            node.count > known.count! ||
            (node.count === known.count && node.id < known.id))
        )
          stacks.set(key, node);
      }
  }
  const added = new Map<string, Extract<WorldNode, { kind: "existence" }>>();
  for (const a of appearances) {
    const stack =
      a.kind === "existence" &&
      stacks.get(
        stackKey(
          a.summons ? a.species : a.species + "：" + a.description,
          a.summons,
        ),
      );
    if (!stack || !a.count || a.until) continue;
    a.id = stack.id;
    const node = added.get(stack.id) ?? stack;
    added.set(stack.id, { ...node, count: node.count! + a.count });
  }
  changes.revisions.push(...added.values());
  const ground = derivedId(request + ":ground");
  const link = (edge: Omit<WorldEdge, "id" | "period">, until?: number) =>
    changes.edges.push({
      ...edge,
      id: derivedId(
        request + ":" + edge.kind + ":" + edge.source + ":" + edge.target,
      ),
      period: { from: at, ...(until !== undefined ? { until } : {}) },
    });
  changes.nodes.push({
    ...event,
    kind: "event",
    ...(appearances.length ? { appearances } : {}),
    period: { from: at },
  });
  if (appearances.some((a) => a.kind !== "instant-npc" && !added.has(a.id))) {
    changes.nodes.push({
      id: ground,
      kind: "script",
      text: "この場に残っている発見物",
    });
    for (const place of places)
      link({
        kind: "status",
        role: "content",
        text: "ground",
        source: place,
        target: ground,
      });
  }
  for (const {
    id,
    kind,
    species,
    description,
    count,
    summons,
    until,
  } of appearances) {
    if (kind === "instant-npc" || added.has(id)) continue;
    // 説明がそのまま呼称になっている物は、同じ文を重ねない。
    const text =
      summons || species.includes(description)
        ? species
        : species + "：" + description;
    changes.nodes.push(
      kind === "event"
        ? { kind, id, text, period: { from: at } }
        : kind === "existence" && count
          ? { kind, id, text, count, ...(summons ? { summons } : {}) }
          : { kind, id, text },
    );
    link(
      {
        kind: "status",
        role: "about",
        text: "ground-item",
        source: ground,
        target: id,
      },
      until,
    );
  }
  return link;
}
// 死亡した個体は、数だけの死体をその場の発見物として残す。死体は期限を過ぎると発見物から消える。
export const corpseHours = 6;
export const corpse = (
  request: string,
  name: string,
  description: string,
  count: number,
  at: number,
): Appearance => ({
  id: derivedId(request + ":corpse"),
  kind: "existence",
  species: name + "の死体",
  description,
  count,
  until: at + corpseHours * 3600000,
});
// 個体の発生用ノードへspawn-deathで結ばれた発生用ノードを抽選し、個体のいた場所に残す。
export async function deathDropRules(
  ctx: WorldContext,
  ruleId: string | undefined,
) {
  const rules: { id: string; rule: Rule }[] = [];
  if (ruleId)
    for (const edge of await ctx.relations(ruleId, "status", "in", latest)) {
      const node = about(edge, "spawn-death")
        ? await ctx.node(edge.source)
        : undefined;
      if (node?.kind !== "script" || !node.spawn) continue;
      rules.push({ id: node.id, rule: node.spawn });
    }
  return rules;
}
export function deathDrops(
  request: string,
  rules: Awaited<ReturnType<typeof deathDropRules>>,
  deaths: number,
  summons: { id: string; name: string }[] = [],
) {
  return rules.flatMap(({ id, rule }) => {
    let count = 0;
    for (let i = 0; i < deaths; i++) count += draw(rule);
    const name =
      rule.kind === "instant-npc"
        ? rule.species
        : rule.kind === "existence" && summons.find((s) => s.id === id)?.name;
    return appear(
      request + ":" + id,
      name ? { ...rule, kind: "existence", species: stoneLabel(name) } : rule,
      count,
    ).map((a) => (name ? { ...a, summons: name } : a));
  });
}
// 個体の発生用ノードへspawn-tradeで結ばれた品物を、公開交換と同じ形で返す。個体はノードを
// 持たないので在庫は無く、受領のたびに品物が生まれて代価が消える。
export async function instantTrades(
  ctx: WorldContext,
  sellers: { actorId: string; ruleId?: string }[],
  retryOfferId?: string,
) {
  const offers: z.infer<typeof ExchangeOffer>[] = [];
  for (const { actorId, ruleId } of sellers) {
    const profile = await instantProfile(ctx, actorId);
    for (const [index, item] of (profile?.items ?? []).entries()) {
      if (!item.price) continue;
      const itemId = profileItemId(actorId, index);
      const id = derivedId("stock-trade:" + itemId);
      if (
        id !== retryOfferId &&
        (await ctx.holding(itemId))?.source !== actorId
      )
        continue;
      offers.push({
        id,
        itemId,
        sellerId: actorId,
        storageId: actorId,
        itemLabel: item.label,
        count: 1,
        paymentSeriesId: item.price.seriesId,
        paymentLabel: item.price.label,
        paymentCount: item.price.count,
        text:
          item.label + "を" + item.price.count + item.price.label + "で譲る",
      });
    }
    for (const edge of ruleId
      ? await ctx.relations(ruleId, "status", "in", latest)
      : []) {
      const node = about(edge, "spawn-trade")
        ? await ctx.node(edge.source)
        : undefined;
      if (node?.kind !== "script" || node.spawn?.kind !== "existence") continue;
      const { species, description, price } = node.spawn;
      if (!price) continue;
      const id = derivedId(`trade:${actorId}:${node.id}`),
        itemLabel = species + "：" + description;
      offers.push({
        id,
        sellerId: actorId,
        storageId: actorId,
        createsItem: true,
        itemLabel,
        count: "count" in node.spawn ? node.spawn.count : node.spawn.maxCount,
        paymentSeriesId: price.seriesId,
        paymentLabel: price.label,
        paymentCount: price.count,
        text: node.text.trim() || itemLabel,
      });
    }
  }
  return offers;
}

export const appearanceAnnouncement = (appearances: Appearance[]) =>
  appearances
    .map((a) =>
      a.kind === "instant-npc" && (a.count ?? 1) > 1
        ? `${a.species} ×${a.count}`
        : a.species,
    )
    .join("、") + "が現れた";

function appearanceResult(appearances: Appearance[], text: string) {
  return {
    appearances,
    ...(text !== appearanceAnnouncement(appearances)
      ? { appearanceText: text }
      : {}),
  };
}

// 検索による出現の抽選の結果。現れるもの、出来事の本文、個体の設定の記録。
export type DrawnAppearance = {
  appearances: Appearance[];
  text: string;
  changes: Change;
};

export async function searchAppearances(
  store: WorldStore,
  ctx: WorldContext,
  actor: string,
  members: string[],
  request: string,
  at: number,
  material: unknown,
  present: {
    id: string;
    name: string;
    places: string[];
    count?: number;
    ruleId?: string;
    sourceEventId: string;
  }[],
  instantPlaces: () => Promise<string[]>,
  multiplier: number,
  players: number,
  findItems: boolean,
  // 抽選の結果の保存先。外れも保存し、再実行では引き直さない（ADR-114）。
  decision: {
    drawn: DrawnAppearance | null | undefined;
    save: (drawn: DrawnAppearance | null) => Promise<void>;
  },
) {
  const prior = await store.receipt(ctx.worldId, request);
  if (prior) {
    const event = prior.changes.nodes.find(
      (n) => n.kind === "event" && n.appearances,
    );
    if (event?.kind === "event" && event.appearances?.length)
      return appearanceResult(event.appearances, event.text);
    return;
  }
  const hits = new Set<string>(),
    rules = new Set<string>();
  materialIds(material, hits);
  for (const hit of hits) {
    for (const edge of await ctx.relations(hit, "status", "in", latest))
      if (about(edge, "spawn-hit")) rules.add(edge.source);
  }
  if (!rules.size && !decision.drawn) return;
  const held = new Set(
    (await ctx.relations(actor, "has", "out", latest))
      .filter((e) => !e.role)
      .map((e) => e.target),
  );
  const places = await directPlaces(ctx, actor);
  let drawn = decision.drawn;
  if (drawn === undefined) {
    drawn = await drawAppearances();
    await decision.save(drawn);
  }
  if (!drawn) {
    await ctx.validate();
    return;
  }
  const { appearances, text, changes } = drawn;
  const event = derivedId(request + ":appearance");
  const link = await recordAppearances(
    ctx,
    changes,
    request,
    { id: event, text },
    places,
    at,
    appearances,
  );
  link({ kind: "happen", source: actor, target: event });
  for (const member of members)
    link({ kind: "see", source: member, target: event });
  const scope = directChangeScope(changes);
  await commitPlayChange(
    store,
    await store.claim(ctx.worldId, request),
    ctx,
    { commitId: request, at, changes, instantProfileSnapshot: true },
    scope,
    true,
  );
  return appearanceResult(appearances, text);

  async function drawAppearances(): Promise<DrawnAppearance | null> {
    const appearances: Appearance[] = [];
    const descriptions: string[] = [];
    const itemCounts = new Map<
      string,
      { species: string; added: number; total: number }
    >();
    const changes: Change = {
      nodes: [],
      edges: [],
      endEdges: [],
      revisions: [],
    };
    let nearby: typeof present | undefined;
    for (const ruleId of rules) {
      const node = await ctx.node(ruleId);
      if (node?.kind !== "script" || !node.spawn) continue;
      const rule = node.spawn;
      if (rule.kind === "existence" && !findItems) continue;
      const conditions = await ctx.relations(ruleId, "status", "out", latest);
      if (
        !conditions.every((edge) => {
          if (about(edge, "spawn-hold")) return held.has(edge.target);
          if (about(edge, "spawn-at")) return places.includes(edge.target);
          return true;
        })
      )
        continue;
      if (!places.length && rule.kind !== "instant-npc") continue;
      if (rule.kind === "instant-npc" && !nearby) {
        const here = present.length ? await instantPlaces() : [];
        nearby = present.filter((p) =>
          p.places.some((place) => here.includes(place)),
        );
      }
      // その場に残っている同種の個体と合わせて、発生数に世界ごとの倍率を掛けた数を超えない。
      // 物品は、その場に落ちている同じ物と合わせて、発生数に同席するプレイヤーの人数（最低1）を
      // 掛けた数を超えない。拾われれば、また現れる。
      const label = rule.species + "：" + rule.description;
      const limit =
          ("count" in rule ? rule.count : rule.maxCount) *
          (rule.kind === "instant-npc" ? multiplier : Math.max(1, players)),
        staying =
          rule.kind === "instant-npc"
            ? nearby!
                .filter((p) => p.name === rule.species || p.ruleId === ruleId)
                .reduce((count, p) => count + (p.count ?? 1), 0)
            : rule.kind === "existence"
              ? await lying(ctx, places, label)
              : 0;
      if (staying >= limit) continue;
      const spawned = appear(
        request + ":" + ruleId,
        rule,
        draw(rule, limit - staying),
      );
      if (!spawned.length) continue;
      if (rule.kind === "instant-npc") {
        const appearance = spawned[0]!;
        appearance.ruleId = ruleId;
        let joined = false;
        for (const group of nearby!) {
          if (group.ruleId !== ruleId) continue;
          // 一団から意図的に分けた個体には、後から現れた個体を加えない。
          const origin = await ctx.node(group.sourceEventId);
          if (origin?.kind !== "event" || origin.instantReduction) continue;
          appearance.id = group.id;
          joined = true;
          break;
        }
        if (!joined) {
          const ids = [
            ...new Set(
              conditions
                .filter((edge) => about(edge, "spawn-profile"))
                .map((edge) => edge.target),
            ),
          ];
          while (ids.length) {
            const [id] = ids.splice(randomInt(ids.length), 1);
            const candidate = await ctx.node(id!);
            if (candidate?.kind !== "script" || !candidate.instantProfile)
              continue;
            recordProfile(changes, appearance, candidate.instantProfile, at);
            break;
          }
        }
      }
      if (rule.kind === "existence") {
        const added = (itemCounts.get(label)?.added ?? 0) + spawned[0]!.count!;
        itemCounts.set(label, {
          species: rule.species,
          added,
          total: staying + added,
        });
      }
      appearances.push(...spawned);
      const candidates: string[] = [];
      const descriptionIds = new Set(
        conditions
          .filter((edge) => about(edge, "spawn-description"))
          .map((edge) => edge.target),
      );
      for (const id of descriptionIds) {
        const candidate = await ctx.node(id);
        if (
          candidate?.kind === "script" &&
          !Array.isArray(candidate.viewers) &&
          candidate.text.trim()
        )
          candidates.push(candidate.text);
      }
      if (candidates.length)
        descriptions.push(candidates[randomInt(candidates.length)]!);
    }
    if (!appearances.length) return null;
    const other = appearances.filter((a) => a.kind !== "existence");
    const text = [
      ...(other.length ? [appearanceAnnouncement(other)] : []),
      ...Array.from(
        itemCounts.values(),
        ({ species, added, total }) =>
          `${species}を${added}個見つけた。その場に計${total}個ある。`,
      ),
      ...descriptions,
    ].join("\n\n");
    return { appearances, text, changes };
  }
}
// 期限のある発見物は、期限の前だけその場にある物として読む。
export async function groundItems(ctx: WorldContext, place: string) {
  const ids = new Set<string>();
  for (const edge of await ctx.relations(place, "status", "out", latest)) {
    if (edge.role !== "content" || edge.text !== "ground") continue;
    for (const e of await ctx.relations(
      edge.target,
      "status",
      "out",
      Date.now(),
      latest,
    ))
      if (about(e, "ground-item")) ids.add(e.target);
  }
  return ids;
}
async function lying(ctx: WorldContext, places: string[], text: string) {
  let count = 0;
  for (const place of places)
    for (const id of await groundItems(ctx, place)) {
      const node = await ctx.node(id);
      if (node?.kind === "existence" && node.text === text)
        count += node.count ?? 1;
    }
  return count;
}
export async function groundPlacement(ctx: WorldContext, id: string) {
  return (await ctx.relations(id, "status", "in", Date.now(), latest)).filter(
    (e) => about(e, "ground-item"),
  );
}
// 発見物が、指定した場所のどれかに残っているか。
export async function groundedAt(
  ctx: WorldContext,
  id: string,
  places: string[],
) {
  for (const placement of await groundPlacement(ctx, id))
    if (
      (await ctx.relations(placement.source, "status", "in", latest)).some(
        (edge) =>
          edge.role === "content" &&
          edge.text === "ground" &&
          places.includes(edge.source),
      )
    )
      return true;
  return false;
}
