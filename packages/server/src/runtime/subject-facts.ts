import { z } from "zod";
import { selection } from "../llm/selection.js";
import {
  readBelongings,
  readJudgmentScope,
  visibleTo,
} from "../world/belongings.js";
import { isRespawnHome, itemDefinitionId } from "../world/model.js";
import { isStrictReview, type WorldContext } from "../world/store.js";
import { respawned } from "./death-policy.js";
import { withItemStates } from "./judgment-selection.js";
import { latest } from "./state-lifetime.js";
import { selectStates } from "./state-selection.js";
import { editableStatus } from "./status-changes.js";
import type { BotPlay } from "./bot-play.js";
import type { PendingStateRows } from "./reservation-stages.js";

type Bot = Pick<BotPlay, "pool" | "store" | "now" | "construction">;
export type JudgmentScope = {
  actor: string;
  participants: string[];
  places: string[];
  queries: string[];
  craft?: { learners: readonly string[]; lookup: string[] };
  references?: string[];
  ranks: Map<string, number>;
  scoped: boolean;
};
// viewerを渡すと、対象の本人以外には、その参加者（複数なら全員）が読める状態だけを返す。判定の材料は渡さずに全部を読む。
export async function subjectStates(
  bot: Pick<BotPlay, "now">,
  context: WorldContext,
  target: string,
  viewer?: string | readonly string[],
  showLocation = true,
  preview = false,
) {
  const states = [];
  const others = [viewer ?? []].flat().filter((id) => id !== target);
  // 期限のある状態は、期限の前だけ現在の状態として読む。
  const at = bot.now().getTime();
  const relations =
    (
      await context.outgoingRelations([target], "status", at, latest, preview)
    ).get(target) ?? [];
  const active = relations.filter(
    (edge) =>
      edge.role === "content" &&
      (!isStrictReview(edge) || (viewer && !others.length)) &&
      edge.text !== respawned &&
      !edge.text?.startsWith("satisfied:") &&
      !isRespawnHome(edge) &&
      (showLocation || edge.text !== "location"),
  );
  const ids = active.map((edge) => edge.target);
  // 状態の文と、その文が指す先は、件数ぶんの往復をせず1回ずつでまとめて読む。
  const [nodes, about] = await Promise.all([
    context.nodes(ids, preview),
    context.outgoingRelations(ids, "status", latest, latest, preview),
  ]);
  for (const e of active) {
    const node = nodes.get(e.target);
    if (!others.every((id) => visibleTo(node, id, true))) continue;
    const links = about.get(e.target) ?? [];
    // 認めた通行の手段の控えは、人物に付いた状態として見せない。
    if (links.some(({ text }) => text === "means")) continue;
    states.push({ relation: e, node, about: links });
  }
  return states;
}
export async function subjectFacts(
  bot: Bot,
  reservations: (id: string) => Promise<Parameters<PendingStateRows>[0]>,
  pendingStateRows: PendingStateRows,
  context: WorldContext,
  ids: Iterable<string>,
  stateSubjects: readonly string[],
  mentioned: readonly string[],
  judgment: JudgmentScope | undefined,
  viewer: string | undefined,
) {
  // 判定資料は出目を決める参照で、確定の前提にしない。資料の場所に誰かが出入りしても、
  // 申請や受領待ちを無効にしない。変更が読む記録は、検証の段階で申請の文脈に残る。
  if (judgment) context = bot.store.context(context.worldId);
  const result = [],
    includedStates = new Set<string>(),
    wanted = new Set([...ids, ...(judgment?.places ?? [])]);
  // 申請手段・法則の指定は索引で候補を絞る時点から残す。任意の加点資料は含めない。
  const selected = selection.getStore();
  const references = new Set(judgment?.references);
  if (selected)
    for (const value of Object.values(selected.picks))
      if (z.uuid().safeParse(value).success) references.add(value);
  const readScoped = async (
    ids: Iterable<string>,
    kind: "status" | "has",
    at: number,
  ) => {
    const anchors = [...ids];
    if (judgment && !selected) {
      const selected = await context.scopedJudgmentEdges(
        anchors,
        kind,
        judgment.queries,
        at,
        [...wanted, ...mentioned, ...references],
        judgment.craft,
      );
      if (selected) {
        if (anchors.length) judgment.scoped = true;
        if (selected.similarities)
          for (const edges of selected.edges.values())
            for (const { id, target } of edges) {
              const similarity = selected.similarities.get(id);
              if (similarity !== undefined)
                judgment.ranks.set(
                  target,
                  Math.max(similarity, judgment.ranks.get(target) ?? 0),
                );
            }
        return selected.edges;
      }
    }
    return context.outgoingRelations(anchors, kind, at, at, true);
  };
  const nodes = judgment && (await context.nodes(wanted, true));
  const judgmentBelongings = judgment
    ? await readJudgmentScope(
        context,
        judgment.participants,
        judgment.places,
        [judgment.actor],
        [
          ...(await Promise.all(
            [...wanted]
              .filter((id) => nodes?.get(id)?.kind === "existence")
              .map(async (id) =>
                (await context.storageAccess(id, judgment.actor)).allowed
                  ? [id]
                  : [],
              ),
          )),
        ].flat(),
        true,
        readScoped,
      )
    : undefined;
  const judgmentAt = bot.now().getTime();
  const stateEdges = judgment
    ? await readScoped(wanted, "status", judgmentAt)
    : undefined;
  const stateIds = [...(stateEdges?.values() ?? [])]
    .flat()
    .filter(
      (e) => e.role === "content" && e.text !== respawned && !isRespawnHome(e),
    )
    .map((e) => e.target);
  const [stateNodes, stateAbout] = judgment
    ? await Promise.all([
        context.nodes(stateIds, true),
        context.outgoingRelations(
          stateIds,
          "status",
          judgmentAt,
          judgmentAt,
          true,
        ),
      ])
    : [];
  for (const id of wanted) {
    if (includedStates.has(id)) continue;
    const node = nodes ? nodes.get(id) : await context.node(id);
    if (!node) continue;
    // 接続元の一部として探索された場所と、その接続元は、互いの様子を同じ材料として渡す。
    if (!judgment && node.kind === "existence")
      for (const place of await context.partPlaces(id)) wanted.add(place);
    // 多くの状態を持つ対象でも入力が膨らまないよう、選んだ状態だけを渡す。
    const all = stateEdges
        ? (stateEdges.get(id) ?? [])
            .filter(
              (e) =>
                e.role === "content" &&
                !isStrictReview(e) &&
                e.text !== respawned &&
                !isRespawnHome(e),
            )
            .map((relation) => ({
              relation,
              node: stateNodes!.get(relation.target),
              about: stateAbout!.get(relation.target) ?? [],
            }))
        : await subjectStates(bot, context, id, viewer),
      chosen = new Set(judgment ? all : selectStates(all));
    if (stateSubjects.includes(id))
      for (const state of all)
        if (mentioned.includes(state.relation.target)) chosen.add(state);
    const states = [...chosen].map(({ node, about, relation }) => ({
      node: judgment && node ? { ...node, judgmentNodeId: node.id } : node,
      since: relation.period.from,
      ...(relation.text === "location" ? { location: true } : {}),
      ...(relation.period.until === undefined
        ? {}
        : { until: relation.period.until }),
      ...(judgment && relation.text === "location"
        ? { judgmentLocation: true }
        : {}),
      ...(relation.commandRestrictions?.length
        ? { commandRestrictions: relation.commandRestrictions }
        : {}),
      ...(relation.release ? { release: relation.release } : {}),
      ...(stateSubjects.includes(id) && editableStatus(relation, node)
        ? { relationId: relation.id }
        : {}),
      about: about.map((edge) => edge.target),
    }));
    for (const state of states)
      if (state.relationId && state.node) includedStates.add(state.node.id);
    // 物品の成立と現在の保持の経緯は、持つ側の持ち物にしか現れない。申請者が持たない
    // 物品でも判定に届くよう、移動の回数によらず成立時と現在の1件ずつを添える。
    // 持つ側も材料に含まれるなら、現在の経緯はその持ち物に出るので重ねない。
    const [held, origin, definition] =
      node.kind === "existence"
        ? await Promise.all([
            context.holding(id, false, !!judgment),
            context.holding(id, true, !!judgment),
            context.node(itemDefinitionId(id)),
          ])
        : [];
    const acquired = (edge: NonNullable<typeof held>) => ({
      basis: edge.text ?? null,
      since: edge.period.from,
      ...(judgment
        ? {
            judgmentEdgeId: edge.id,
            ...("judgmentTruncated" in edge ? { judgmentTruncated: true } : {}),
          }
        : {}),
    });
    const holder =
      held && !wanted.has(held.source)
        ? judgment
          ? (await context.nodes([held.source], true)).get(held.source)
          : await context.node(held.source)
        : undefined;
    // 時刻に成立を待つ状態は、確定済みの states と分けて添える（ADR-144）。
    const pendingStates = pendingStateRows(await reservations(id)).filter(
      (pending) => pending.targetId === id,
    );
    result.push({
      node: judgment ? { ...node, judgmentNodeId: node.id } : node,
      states,
      ...(pendingStates.length && { pendingStates }),
      omittedStates: all.length - states.length,
      ...(held && !wanted.has(held.source)
        ? {
            held: {
              by: held.source,
              label: holder?.text ?? "",
              ...(judgment && holder
                ? {
                    judgmentNodeId: holder.id,
                    ...("judgmentTruncated" in holder
                      ? { judgmentTruncated: true }
                      : {}),
                  }
                : {}),
              ...(definition?.kind === "script"
                ? { basis: definition.text, since: held.period.from }
                : acquired(held)),
            },
          }
        : {}),
      ...(definition?.kind !== "script" &&
      origin?.text &&
      origin.id !== held?.id
        ? { origin: acquired(origin) }
        : {}),
      ...(node.kind === "existence"
        ? {
            belongings: judgmentBelongings
              ? (judgmentBelongings.get(id) ?? {
                  items: [],
                  storages: [],
                  skills: [],
                })
              : await readBelongings(
                  context,
                  id,
                  latest,
                  viewer === id ? undefined : viewer,
                  false,
                ),
          }
        : {}),
    });
  }
  // 手段に選ばなかった品も、付いている不利や制限だけは本人の資料に残す。
  const withStates = selected
    ? await withItemStates(
        bot,
        context.worldId,
        result,
        [selected.actor],
        selected.actor,
        selected.template === "oppose",
      )
    : result;
  if (selected) {
    const own = result.find(
      (row) => row.node.id === selected.actor,
    )?.belongings;
    if (own) {
      const used = ({ id }: { id: string }) => references.has(id);
      own.skills = own.skills.filter(used);
      own.items = own.items.filter(used);
      const material = own.items.find(
        (i) => i.id === selected.picks.lawMaterial,
      );
      if (material) {
        const reserved = await context.reserved(material.id);
        if (reserved)
          Object.assign(material, {
            available: Math.max(0, (material.count ?? 1) - reserved),
          });
      }
      own.storages = own.storages.filter((s) => used(s) || s.items.some(used));
      for (const s of own.storages) s.items = s.items.filter(used);
    }
  }
  await context.validate();
  return withStates;
}
