import {
  type PlaySelection,
  type ObservationRecord,
  pairOf,
  type Appearance,
  type WorldEdge,
} from "@gestaloka/contracts";
import type pg from "pg";
import { z } from "zod";
import { reject } from "../http/access-error.js";
import {
  heldItems,
  readJudgmentScope,
  visibleTo,
} from "../world/belongings.js";
import { gateBefore } from "../world/locations.js";
import type { WorldContext } from "../world/store.js";
import { opponentMissing } from "./application-input.js";
import type { BotPlay, Session } from "./bot-play.js";
import {
  stageMaterials,
  type ChoiceFacts,
  type ChoiceOption,
} from "./choice-actions.js";
import { choices } from "./choices.js";
import {
  bookMaterials,
  experienceTimeout,
  researchChoices,
  type ExperienceScope,
} from "./evidence.js";
import { publishedLaws } from "./extension-laws.js";
import { worldNeeds } from "./needs.js";
import { readRecentExperiences } from "./recent-experience.js";
import { groundItems } from "./search-appearances.js";
import { latest } from "./state-lifetime.js";
import { materialLimit, selectStates } from "./state-selection.js";
import { editableStatus, notScenery } from "./status-changes.js";
import { subjectStates } from "./subject-facts.js";
import { treatmentChoices, treatmentStateOption } from "./treatment.js";
import type { requirementText, unmetRequirements } from "./vehicles.js";

type Db = Pick<pg.Pool, "query">;
type Bot = Pick<BotPlay, "pool" | "store" | "now" | "blueprints" | "world">;
// 行動の選択肢を作るのに使う、この人物の周りの読み取り。
export type ChoiceReads = {
  bot: Bot;
  unmetRequirements: typeof unmetRequirements;
  requirementText: typeof requirementText;
  places: (context: WorldContext, actor: string) => Promise<string[]>;
  session: (
    world: string,
    actor: string,
    db: Db,
  ) => Promise<Session | undefined>;
  nearby: (
    context: WorldContext,
    actor: string,
    world?: string,
  ) => Promise<Set<string>>;
  removalPlace: (
    context: WorldContext,
    actor: string,
  ) => Promise<string | undefined>;
  counterparts: (
    context: WorldContext,
    world: string,
    actor: string,
    here: string,
    id: string,
  ) => Promise<{
    pairs: NonNullable<ChoiceFacts["pairs"]>[string];
    unpaired: string;
  }>;
  localConsumables: (
    db: Db,
    world: string,
    context: WorldContext,
    actor: string,
    place: string,
  ) => Promise<ChoiceFacts["items"]>;
  observable: (
    context: WorldContext,
    targetId: string,
    readers: string[],
  ) => Promise<{ id: ObservationRecord; label: string; text: string }[]>;
};
// 隣でなくても、今いる場所とは別の、道でつながる既存の場所なら指定できる（ADR-063、ADR-089）。
async function routedPlace(context: WorldContext, from: string, to: string) {
  const place = await context.node(to);
  return place?.kind === "existence" &&
    to !== from &&
    (await context.routeNeighbors(to, undefined, 1)).length
    ? place
    : undefined;
}
export async function exploreDestination(
  context: WorldContext,
  from: string,
  to: string,
) {
  return (
    (await routedPlace(context, from, to)) ??
    reject(
      "EXPLORE_DESTINATION_REQUIRED",
      "その先につなぐ場所（to）には、ほかの場所と道でつながっている既存の場所を、今いる場所とは別に指定してください。抽選なし・0 SPです。",
    )
  );
}
// 離れた場所へは直接移れるが、通行の条件のある道は飛び越えられない（ADR-237）。
async function travelDestination(
  context: WorldContext,
  from: string,
  to: string,
) {
  const place = await routedPlace(context, from, to);
  const gate = place && (await gateBefore(context, from, to));
  if (gate)
    reject(
      "ROUTE_REQUIREMENT_UNMET",
      `「${place.text}」へは、通行の条件のある道を通らないと着けません。手前の「${gate.label}」（ID: ${gate.id}）から、隣の候補にある条件つきの行き先を選んで進んでください。SPは消費していません。`,
    );
  return place;
}

export const selfState = (edge: WorldEdge) =>
  edge.stateOrigin?.actorId === edge.source && !edge.stateOrigin.attachedItemId;

// selectに選択済みのIDを渡すと、選択式の候補を返す。
export async function physicalStates(
  bot: Bot,
  context: WorldContext,
  target: string,
  select: boolean | readonly string[] = false,
  viewer?: string | readonly string[],
  preview = false,
) {
  const all = (
      await subjectStates(bot, context, target, viewer, true, preview)
    ).filter(
      ({ node, relation }) =>
        node?.kind === "script" &&
        !node.spawn &&
        !node.type &&
        relation.text !== "location" &&
        // 本人以外の候補は、終えられる状態だけにしてから件数を数える。
        (typeof select === "boolean" ||
          target === viewer ||
          (editableStatus(relation, node) &&
            !notScenery.includes(relation.text ?? ""))),
    ),
    chosen = select ? selectStates(all) : all;
  // 同文でも関係ごとに終了・置換できるようにする。旧版で上限を超えた分も残す。
  // 本人が付けたのではない分は、選別から漏れたうちの新しい順に上限まで足す。
  // それでも漏れた状態は、IDで選ばれたときに足す。
  if (typeof select === "object") {
    const listed = new Set(chosen),
      rest = all.filter((s) => !listed.has(s)),
      always = ({ relation }: (typeof all)[number]) =>
        selfState(relation) || select.includes(relation.id);
    chosen.push(
      ...rest.filter(always),
      ...rest
        .filter((s) => !always(s))
        .sort((a, b) => b.relation.period.from - a.relation.period.from)
        .slice(0, materialLimit),
    );
  }
  return {
    states: chosen.map(({ node, relation, about }) => ({
      id: node!.id,
      text: node!.text,
      about,
      relation,
      relationId: relation.id,
      ...(relation.commandRestrictions?.length
        ? { commandRestrictions: relation.commandRestrictions }
        : {}),
    })),
    omittedStates: all.length - chosen.length,
  };
}

export async function readRoutes(context: WorldContext, here: string[]) {
  const routes = new Map<
    string,
    { id: string; label: string; requires?: string[] }
  >();
  for (const place of here)
    for (const edge of await context.relations(place, "status", "out", latest))
      if (edge.role === "content" && edge.text === "route") {
        const about = (
          await context.relations(edge.target, "status", "out", latest)
        ).filter((e) => e.role === "about");
        const text = async (id: string) => (await context.node(id))!.text;
        const requires = await Promise.all(
          about.flatMap((e) =>
            e.text === "route-requires" ? [text(e.target)] : [],
          ),
        );
        for (const { target: id, text: kind } of about)
          if (kind !== "route-requires" && !here.includes(id))
            routes.set(id, {
              id,
              label: await text(id),
              ...(requires.length && { requires }),
            });
      }
  return [...routes.values()];
}

// BOOKと選択式の申請で、同じ人物から読める記録だけを取得する。
export async function bookFacts(
  reads: ChoiceReads,
  world: string,
  actor: string,
  input: Pick<PlaySelection, "picks" | "evidence" | "research"> & {
    template?: string;
  },
  experiences: ExperienceScope = "selected",
  browse = false,
) {
  const { bot } = reads;
  const w = await bot.world(world);
  const ctx = bot.store.context(w.id);
  const locations = await reads.places(ctx, actor);
  const place = locations[0];
  const picked = Object.values(input.picks);
  const [scope, physical, placeNode, placeStates] = await Promise.all([
    readJudgmentScope(ctx, [actor], [], []),
    physicalStates(bot, ctx, actor, picked, actor),
    place ? ctx.node(place) : undefined,
    place ? physicalStates(bot, ctx, place, true, actor) : undefined,
  ]);
  const own = scope.get(actor)!;
  const held = await ctx.reservedItems(own.items.map((i) => i.id));
  const current = {
    items: own.items,
    skills: own.skills,
    states: physical.states,
    placeStates: placeStates?.states ?? [],
  };
  const { facts, definitions } = bookMaterials(actor, current, held, placeNode);
  const recent = () =>
    readRecentExperiences(bot.pool, world, actor, (db) =>
      reads.session(world, actor, db),
    );
  const proof = bot.store.context(w.id, [], experienceTimeout);
  const research = await researchChoices(
    bot.pool,
    world,
    ctx,
    bot.now().getTime(),
    input,
    facts,
    recent,
    definitions,
    browse,
    current,
    proof,
    experiences,
  );
  return { ctx, proof, locations, facts, ...research };
}

export async function choiceFacts(
  reads: ChoiceReads,
  world: string,
  actor: string,
  session: Session | undefined,
  input: PlaySelection,
  scope?: ExperienceScope,
) {
  const { bot } = reads;
  const {
    ctx,
    locations,
    facts: book,
    experiences,
    records,
    products,
    pending,
    display,
    sourcesFor,
  } = await bookFacts(reads, world, actor, input, scope);
  const { requestId, template } = input;
  const first = book.places[0];
  const [near, needs, laws, routes, limits, access] = await Promise.all([
    reads.nearby(ctx, actor, world),
    worldNeeds(bot.pool, world),
    publishedLaws(
      bot.pool,
      world,
      undefined,
      z.uuid().safeParse(input.picks.law).data,
    ),
    readRoutes(ctx, locations),
    ctx.inventoryLimits(),
    first && ctx.storageAccess(first.id, actor),
  ]);
  const members =
    session?.data.members.filter((m) => m.actorId !== actor) ?? [];
  const controllers = new Map(
    (
      await bot.pool.query<{ actor_id: string; controller: string }>(
        "SELECT actor_id,controller FROM bot_npc WHERE world_id=$1 AND actor_id=ANY($2::uuid[])",
        [world, members.map((m) => m.actorId)],
      )
    ).rows.map((row) => [row.actor_id, row.controller]),
  );
  const sources = new Map<
    string,
    { sourceRequestId: string; npcIndex: number }
  >();
  if (template === "promote-npc" && members.some((m) => m.instant)) {
    for (const r of (
      await bot.pool.query<{ id: string; appearances: Appearance[] }>(
        "SELECT id,result->'appearances' AS appearances FROM bot_request WHERE world_id=$1 AND actor_id=$2 AND result ? 'instantNpcs' ORDER BY received_at DESC LIMIT 32",
        [world, actor],
      )
    ).rows)
      r.appearances
        ?.filter((a) => a.kind === "instant-npc")
        .forEach((a, npcIndex) =>
          sources.set(a.id, { sourceRequestId: r.id, npcIndex }),
        );
  }
  const subjects = await ctx.nodes([...near, ...members.map((m) => m.actorId)]);
  const people: ChoiceFacts["people"] = [];
  for (const m of members) {
    const id = m.actorId;
    if (m.instant) {
      people.push({
        id,
        label: m.instant.name,
        detail: m.instant.description,
        instant: true,
        ...(m.instant.count && { count: m.instant.count }),
        ...sources.get(id),
      });
      continue;
    }
    const node = subjects.get(id);
    if (!node || !near.has(id) || !visibleTo(node, actor, true)) continue;
    const controller = controllers.get(id);
    people.push({
      id,
      label: node.text,
      server: controller === "server",
      companion: !!controller,
      ...(["seize", "demand"].includes(template) && {
        items: (await heldItems(ctx, id, latest, actor)).map(
          ({ id, label, count }) => ({ id, label, count: count ?? 1 }),
        ),
      }),
    });
  }
  const placed = new Map<string, string>();
  for (const place of locations)
    for (const id of await groundItems(ctx, place)) placed.set(id, place);
  const nearby: ChoiceFacts["nearby"] = [];
  const vehicles =
    template === "explore" && input.picks.requires
      ? await ctx.markedOf(near, "status", "vehicle")
      : undefined;
  for (const id of near) {
    const node = subjects.get(id);
    if (
      !node ||
      node.kind !== "existence" ||
      !visibleTo(node, actor, true) ||
      locations.includes(id) ||
      people.some((p) => p.id === id)
    )
      continue;
    const placeId = placed.get(id);
    nearby.push({
      id,
      label: node.text,
      ...(placeId && { placeId }),
      count: node.count ?? 1,
      vehicle: !!vehicles?.get(id)?.length,
    });
  }
  const things: ChoiceOption[] = [];
  if (["state", "treat", "replace", "end"].includes(template)) {
    const standing = nearby.filter((n) => !n.placeId);
    const persons = new Set(
      (
        await bot.pool.query<{ actor_id: string }>(
          `SELECT actor_id FROM world_controlled_actor WHERE world_id=$1 AND actor_id=ANY($3::uuid[])
             UNION SELECT actor_id FROM bot_npc WHERE world_id=$2 AND actor_id=ANY($3::uuid[])`,
          [ctx.worldId, world, standing.map((n) => n.id)],
        )
      ).rows.map((row) => row.actor_id),
    );
    for (const { id, label } of [
      ...standing.filter((n) => !persons.has(n.id)),
      ...(
        await Promise.all(
          locations.map((place) => heldItems(ctx, place, latest, actor)),
        )
      ).flat(),
    ])
      things.push({ id, label });
  }
  const removalPlace =
    template === "remove-place-item"
      ? await reads.removalPlace(ctx, actor)
      : undefined;
  const local = removalPlace
    ? await heldItems(ctx, removalPlace, latest, actor)
    : [];
  const kept = await ctx.reservedItems(local.map(({ id }) => id));
  const goals =
    template === "craft" ? await bot.blueprints.craftGoals(world, actor) : [];
  const goal = goals.find((g) => g.id === input.picks.product);
  const references =
    (template === "craft" || input.picks.design === "compose") &&
    input.evidence.length
      ? [
          ...(await sourcesFor(
            input.evidence.map((id) => ({ id, label: "" })),
          )),
        ].map(([id, s]) => ({
          id,
          label: "選択した確定記録",
          detail: s.text,
        }))
      : [];
  const target =
    template === "observe" &&
    (await ctx.nodes([input.picks.target ?? ""])).get(input.picks.target ?? "");
  const slots =
    (template === "law" &&
      laws.items.find(({ lawId }) => lawId === input.picks.law)?.law.slots) ||
    [];
  const pairs: NonNullable<ChoiceFacts["pairs"]> = {};
  const unpaired: NonNullable<ChoiceFacts["unpaired"]> = {};
  for (const source of slots.flatMap((slot) => pairOf(slot) ?? [])) {
    const picked = z.uuid().safeParse(input.picks[source]).data;
    if (!first || !picked) continue;
    const found = await reads.counterparts(ctx, world, actor, first.id, picked);
    pairs["$" + source] = found.pairs;
    unpaired["$" + source] = found.unpaired;
  }
  const stateOwner =
    ["treat", "replace", "end"].includes(template) &&
    input.picks.target !== actor &&
    z.uuid().safeParse(input.picks.target).data;
  const picked = new Set(Object.values(input.picks));
  const readStates = async (
    target: string,
    select: false | readonly string[],
  ) => (await physicalStates(bot, ctx, target, select, actor)).states;
  const treatment =
    template === "treat"
      ? await treatmentChoices(
          input.picks,
          actor,
          stateOwner,
          people,
          members,
          locations,
          readStates,
        )
      : undefined;
  const unmet =
    template === "travel" &&
    routes.some((r) => r.requires && r.id === input.picks.destination)
      ? await reads.unmetRequirements(
          ctx,
          actor,
          first?.id,
          input.picks.destination,
          bot.now().getTime(),
        )
      : [];
  // 隣の場所は一覧から選び、離れた場所はIDで指定する。
  const [to, distant] =
    template === "explore"
      ? [input.picks.to, exploreDestination]
      : [
          template === "travel" ? input.picks.destination : undefined,
          travelDestination,
        ];
  if (first && to && !routes.some(({ id }) => id === to)) {
    const place = await distant(ctx, first.id, to);
    if (place) routes.push({ id: place.id, label: place.text });
  }
  const facts: ChoiceFacts = {
    ...book,
    ...treatment,
    ...(stateOwner && {
      targetStates: (await readStates(stateOwner, [...picked])).map(
        treatmentStateOption,
      ),
    }),
    requestId,
    template,
    pairs,
    unpaired,
    things,
    ...(removalPlace && {
      // 取り置き中の分は取り除けない。
      removable: local.flatMap(({ id, label, count }) => {
        const free = (count ?? 1) - (kept.get(id) ?? 0);
        return free > 0 ? { id, label, count: free } : [];
      }),
    }),
    products,
    goals,
    references,
    ...(first &&
      (template === "consume"
        ? needs.length
        : slots.some(({ from }) => from.includes("nearby"))) && {
        localItems: await reads.localConsumables(
          bot.pool,
          world,
          ctx,
          actor,
          first.id,
        ),
      }),
    storageSlots: limits.storageSlots,
    maxCarrySlots: limits.attachCarrySlots,
    places: first
      ? [
          {
            ...first,
            registerable: !!access && !access.registered,
            canUse: !access?.registered || access.allowed,
          },
          ...routes.map(({ id, label, requires }) => ({
            id,
            label,
            ...(requires && {
              detail: `通行の条件: ${requires.join("、")}`,
              ...(id === input.picks.destination &&
                unmet.length && { unmet: reads.requirementText(unmet) }),
            }),
          })),
        ]
      : [],
    people,
    nearby,
    needs: needs.map(({ id, label, turns }) => ({
      id,
      label,
      turns,
      detail: `最大${turns}手番`,
    })),
    laws: laws.items.map(({ lawId: id, law, revision }) => ({
      id,
      label: law.name,
      detail: law.condition + " → " + law.outcome,
      law,
      revision,
    })),
    ...(target && {
      records: await reads.observable(ctx, target.id, [actor]),
    }),
    named: [
      ...(
        await ctx.nodes(
          slots.flatMap(({ from }) =>
            from.filter((id) => z.uuid().safeParse(id).success),
          ),
        )
      ).values(),
    ].map(({ id, text }) => ({ id, label: text })),
  };
  const opponent = template === "oppose" && input.picks.target;
  if (opponent && !people.some(({ id }) => id === opponent))
    reject(
      "CHOICE_CHANGED",
      opponentMissing((await ctx.nodes([opponent])).get(opponent)),
    );
  const result = choices(input, facts, experiences, records, pending);
  const page = display(
    result.preview.evidence,
    result.selected,
    result.mandatory,
  );
  result.preview.evidence = page.items;
  if (page.next) result.preview.nextEvidence = page.next;
  if (page.experienceState)
    result.preview.experienceState = page.experienceState;
  return {
    ...result,
    facts,
    goal,
    stagesMaterials:
      template === "craft"
        ? stageMaterials(result.command, input.picks, first)
        : undefined,
    stock:
      template === "craft" || template === "increase-count"
        ? new Map(
            book.items
              .filter((i) => result.mandatory.includes(i.id))
              .map((i) => [
                i.id,
                { count: i.count, reserved: i.reserved ?? 0 },
              ]),
          )
        : undefined,
    placeId: first?.id,
    sources: await sourcesFor(result.selected),
  };
}
