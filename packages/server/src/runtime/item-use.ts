import { type ItemUse, type Need, stateNote } from "@gestaloka/contracts";
import type pg from "pg";
import { AccessError, reject } from "../http/access-error.js";
import { q } from "../llm/checks.js";
import { selection, measuring } from "../llm/selection.js";
import { visibleTo } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { derivedId, itemDefinitionId, type Change } from "../world/model.js";
import type { WorldContext } from "../world/store.js";
import { usableStock } from "./base-policy.js";
import type { BotPlay } from "./bot-play.js";
import {
  lastingEffect,
  recoveryPortions,
  type ChoiceFacts,
} from "./choice-actions.js";
import { reviewProposal } from "./judgment-context.js";
import { worldNeeds } from "./needs.js";
import { fullDose, undeterminedItem } from "./npc-plan-run.js";
import { groundItems } from "./search-appearances.js";
import { latest } from "./state-lifetime.js";
import { editableStatus } from "./status-changes.js";

type Db = Pick<pg.Pool, "query">;
type Bot = Pick<BotPlay, "construction" | "pool">;
// 身に付けた品が手持ち枠に足す枠数（ADR-200）。
const itemCarryFields =
  "1枠は、物品1つか、同じ小物をまとめた1束ぶん。枠を増やすのは、物を入れて運ぶための品だけ。呼称と説明から読み取れる大きさと用途に見合う数にする。" +
  "背負って運ぶ大きな入れ物はmaxに近い数、肩や腰に下げる中くらいの入れ物はmaxの半分ほど、小物だけが入る小さな入れ物はmaxの1〜2割にする。maxを超えない。" +
  "武器・防具・衣服・装身具・道具は、物を挟める・掛けられるとしても、物を入れて運ぶための品に含めない。";
// 本人が読める場所・物品の説明。
export async function placeStates(
  context: WorldContext,
  place: string,
  actor: string,
  omitRoutes = false,
) {
  const edges = await context.relations(
    place,
    "status",
    "out",
    latest,
    latest,
    { limit: 32, omitRoutes },
  );
  const nodes = await context.nodes(edges.map((e) => e.target));
  return edges.flatMap((edge) => {
    const node = nodes.get(edge.target);
    return editableStatus(edge, node) && node && visibleTo(node, actor, true)
      ? [{ id: node.id, text: node.text, relation: edge }]
      : [];
  });
}

// 物品の呼称と、取得の経緯・本人が読める確定した説明。
export async function itemMaterial(
  context: WorldContext,
  actor: string,
  node: { id: string; text: string },
  basis?: string,
  consume = false,
) {
  const definition = await context.node(itemDefinitionId(node.id));
  const states = await placeStates(context, node.id, actor);
  const scope = selection.getStore();
  if (consume && scope)
    scope.itemRecords = new Set(states.map((s) => s.relation.id));
  const parts = [
    definition?.kind === "script" ? definition.text : basis,
    ...states.map((s) => (consume ? s.text + stateNote(s.relation) : s.text)),
  ].filter(Boolean);
  const description = (consume ? [...new Set(parts)] : parts).join("\n");
  return { label: node.text, ...(description && { description }) };
}

// 初回に照合した携行枠は品に保存し、外しても残す（ADR-200）。
export async function itemCarry(
  bot: Bot,
  context: WorldContext,
  actor: string,
  node: { id: string; text: string },
  basis: string | undefined,
  max: number,
  carrySlots: number | undefined,
) {
  if (carrySlots === undefined || carrySlots > max)
    reject(
      "ATTACHMENT_REQUIRED",
      `身に付けて増える枠数を carrySlots に0〜${max}で指定してください。入れ物でなければ0です。`,
    );
  // 0枠は過大にならないので照合しない。過大と言い切れるときだけ断る（ADR-233）。
  if (
    carrySlots &&
    !(await reviewProposal(
      bot.construction.agent.model,
      derivedId(`carry:${node.id}`),
      {
        item: await itemMaterial(context, actor, node, basis),
        max,
        carrySlots,
      },
      q(
        "carrySlots は、この品を身に付けて増える枠数の申告。品の説明・用途・大きさに照らして、認められる枠数か。控えめな枠数は認める。" +
          itemCarryFields,
        "用途と大きさに合うか、控えめ。又は大きさがはっきりせず、過大とまでは言い切れない",
        "大きさや用途から見て明らかに過大。又は入れ物でない品に枠を加えた",
      ),
      0.2,
    ))
  )
    reject(
      "ATTACHMENT_REQUIRED",
      "その品の用途と大きさに合う carrySlots を指定してください。",
    );
  return carrySlots;
}

// 消費の判定に渡す対象の記録。断られた消費を、後で今の記録と比べるときにも使う。
export async function itemRecord(
  bot: Bot,
  world: string,
  context: WorldContext,
  actor: string,
  node: { id: string; text: string },
  place: boolean,
  // まだ確定していない品の、取得の経緯。
  made?: string,
) {
  const held =
    place || made !== undefined ? undefined : await context.holding(node.id);
  const basis = made ?? held?.text;
  return {
    basis,
    item: {
      ...(await itemMaterial(context, actor, node, basis, true)),
      ...(place && { place }),
    },
    ...(place && {
      premise: (await bot.construction.get(world)).initial_prompt,
    }),
    // 手に持たない品は、使っても減らない設備かどうかも確かめる。
    placed: !place && held?.source !== actor,
  };
}

// 未確定の品と、申請ごとに量が変わる現在地の供給だけを照合する。
// 選択式の申請でも、担当NPCや出現個体の行動でも、同じ資料と量ごとの設問を使う（ADR-214）。
// 品に残した効果は照合せずに使う。残る品のない効果に残る品を添えたときだけ照合し、量は品の効果のままにする（ADR-229）。
export async function itemUse(
  bot: Bot,
  world: string,
  context: WorldContext,
  actor: string,
  id: string,
  node: { id: string; text: string; use?: ItemUse | undefined },
  needs: readonly Need[],
  use: ItemUse | undefined,
  // 現在地の供給を使うときの申請文。
  supply?: string,
  made?: string,
): Promise<ItemUse & { stays?: boolean }> {
  const fixed = supply === undefined ? node.use : undefined;
  if (fixed && (fixed.leaves || !use?.leaves)) return fixed;
  if (selection.getStore()?.template !== "consume")
    return selection.run(
      {
        actor,
        template: "consume",
        picks: { item: node.id },
        evidence: [],
      },
      () =>
        itemUse(bot, world, context, actor, id, node, needs, use, supply, made),
    );
  const { basis, ...used } = await itemRecord(
    bot,
    world,
    context,
    actor,
    node,
    supply !== undefined,
    made,
  );
  await reviewProposal(
    bot.construction.agent.model,
    id,
    {
      ...used,
      text: supply,
      use,
      needs: needs.map(({ id, label, turns }) => ({ id, label, turns })),
    },
    // 実際の設問は、欲求と量に応じて eligibility が組み立てる。
    q("この品を使う効果案は成立するか", "成立する", "成立しない"),
  );
  const { restored, lasts, stays } = selection.getStore()!;
  if (fixed) return { ...fixed, leaves: use!.leaves! };
  return {
    ...use!,
    restore: { [use!.satisfies[0]!]: restored! },
    ...(stays && { stays }),
    // 続く効果は説明の文のまま残す。長さは一律にし、別に尋ねない。
    ...(lasts && {
      buff: {
        text: lastingEffect(node.text, used.item.description!, basis),
        turns: 10,
      },
    }),
  };
}

// 効果が未定の品を、満量を選んだ初回の消費として照合する。断られた欲求、回答を得られなかった欲求、
// ひと口に届かない欲求では値を返さない（ADR-229）。
export async function fullUse(
  bot: Bot,
  world: string,
  context: WorldContext,
  actor: string,
  node: { id: string; text: string },
  needs: readonly Need[],
  need: Need,
  made?: string,
) {
  const use = await itemUse(
    bot,
    world,
    context,
    actor,
    derivedId(`use:${node.id}`),
    node,
    needs,
    fullDose(need),
    undefined,
    made,
  ).catch((e: unknown) => {
    if (!(e instanceof AccessError)) throw e;
  });
  if (
    use &&
    use.restore![need.id]! >=
      recoveryPortions(need.turns).find((p) => p.id === "10")!.n
  )
    return use;
}

// 成立した製作で新しく作った品の効果を、初回の消費と同じ資料と設問で決めて品に残す（ADR-229）。
// 欲求ごとに満量を選んだ消費と同じ量になる。使っても減らない品と、ひと口に届く欲求がない品は、未定のまま初回の消費に任せる。
export async function madeUses(
  bot: Bot,
  world: string,
  context: WorldContext,
  actor: string,
  changes: Change,
) {
  const holdings = new Map(
    changes.edges.flatMap((e) =>
      e.kind === "has" && !e.role ? [[e.target, e.text] as const] : [],
    ),
  );
  const made = changes.nodes.flatMap((n) =>
    n.kind === "existence" && undeterminedItem(n) && holdings.has(n.id)
      ? [n]
      : [],
  );
  // 見積りでは照会しない。
  const needs =
    made.length && !measuring() ? await worldNeeds(bot.pool, world) : [];
  for (const node of needs.length ? made : []) {
    const uses = (
      await Promise.all(
        needs.map((need) =>
          fullUse(
            bot,
            world,
            context,
            actor,
            node,
            needs,
            need,
            holdings.get(node.id) ?? "",
          ),
        ),
      )
    ).filter(Boolean);
    const buff = uses.find((use) => use!.buff)?.buff;
    if (uses.length && !uses.some((use) => use!.stays))
      node.use = {
        satisfies: uses.flatMap((use) => use!.satisfies),
        restore: Object.assign({}, ...uses.map((use) => use!.restore)),
        ...(buff && { buff }),
      };
  }
}

export async function itemsForSale(
  db: Db,
  world: string,
  place: string,
  ids: string[],
) {
  const { rows } = await db.query<{ id: string }>(
    "SELECT offer->>'itemId' AS id FROM play_application WHERE world_id=$1 AND result IS NULL AND offer->>'storageId'=$2 AND offer->>'itemId'=ANY($3::text[])",
    [world, place, ids],
  );
  return new Set(rows.map((r) => r.id));
}

// 場所そのものを使う供給と、在庫から1個減らす現物を区別する。
// 候補の取得と実行の両方で、現地・保持者・取り置き・売出しを読み直す。
export async function localConsumables(
  db: Db,
  world: string,
  context: WorldContext,
  actor: string,
  place: string,
  selected?: string,
  // 回復の行き先を選ぶときは、まだ着いていない場所の品も読む。
  remote = false,
): Promise<ChoiceFacts["items"]> {
  if (
    !(await usableStock(context, place, actor)) ||
    (!remote && !(await directPlaces(context, actor)).includes(place))
  )
    return [];
  const ground = await groundItems(context, place);
  const ids = selected
    ? [selected]
    : [
        ...new Set([
          ...ground,
          ...(await context.relations(place, "has", "out", latest)).flatMap(
            (e) => (e.role ? [] : [e.target]),
          ),
        ]),
      ];
  if (!ids.length) return [];
  const [nodes, holdings, reserved, actors, forSale] = await Promise.all([
    context.nodes(ids),
    context.holdings(ids),
    context.reservedItems(ids),
    context.inventoryActors(context.worldId, ids),
    itemsForSale(db, world, place, ids),
  ]);
  return ids.flatMap((id) => {
    const node = nodes.get(id);
    const held = holdings.get(id);
    if (
      node?.kind !== "existence" ||
      actors.has(id) ||
      id === actor ||
      id === place ||
      !visibleTo(node, actor, true) ||
      (held ? held.source !== place : !ground.has(id)) ||
      forSale.has(id) ||
      (reserved.get(id) ?? 0) >= (node.count ?? 1)
    )
      return [];
    return [
      {
        id,
        label: node.text,
        count: node.count ?? 1,
        reserved: reserved.get(id) ?? 0,
        ...(node.use && { use: node.use }),
        detail: `現在地の現物。残り${node.count ?? 1}個から1個を使う`,
      },
    ];
  });
}
