import type { Change, ItemUse } from "@gestaloka/contracts";
import type pg from "pg";
import { z } from "zod";
import { openAiExplicitCache } from "../llm/cache.js";
import {
  diceJudgmentMaterials,
  diceStoragePlace,
  measureDiceMaterials,
} from "../llm/dice-prompt.js";
import { selection } from "../llm/selection.js";
import { type WorldContext, experienceTerms } from "../world/store.js";
import type { BotPlay, ProposalOutcome } from "./bot-play.js";
import {
  type JudgmentSelection,
  selectJudgmentMaterials,
} from "./judgment-materials.js";
import {
  completeJudgmentPreview,
  judgmentLabels,
  judgmentLoader,
  stripJudgmentPreview,
} from "./judgment-records.js";
import { npcJudgmentTiming } from "./npc-worker-timing.js";
import { editableStatus, judged } from "./status-changes.js";

type Bot = Pick<BotPlay, "pool" | "store" | "now" | "construction">;

export type Consumable = {
  id: string;
  label: string;
  count?: number;
  use?: ItemUse;
};

// 資料に入った品1つにつき、添える状態の上限。
export const itemStateLimit = 5;

export function judgmentConsumables(
  materials: unknown[],
  consumables: Consumable[],
) {
  const labels = judgmentLabels(materials);
  return consumables.flatMap((item) => {
    const label = labels.get(item.id);
    return label === undefined ? [] : [{ ...item, label }];
  });
}

export async function receivedActions(
  pool: pg.Pool,
  world: string | undefined,
  actor: string,
  ids: string[],
) {
  type Received = {
    id: string;
    outcome: ProposalOutcome;
    action: string | null;
  };
  const result = new Map<string, Received>();
  if (!ids.length || !world) return result;
  const { rows } = await pool.query<Received>(
    `SELECT id,outcome,CASE WHEN result#>>'{receiving,applicationId}'=id::text
        THEN left(result#>>'{receiving,text}',400) END AS action FROM bot_request
       WHERE world_id=$1 AND actor_id=$2 AND id=ANY($3::uuid[]) AND outcome IS NOT NULL`,
    [world, actor, [...new Set(ids)]],
  );
  for (const row of rows) result.set(row.id, row);
  return result;
}

export async function selectJudgment<T>(
  bot: Bot,
  context: WorldContext,
  materials: T[],
  requiredIds: readonly string[],
  requests: readonly (JudgmentSelection["request"] & {
    subjects: readonly string[];
  })[],
  frame: {
    actor: string;
    premise?: string;
    consumable: Consumable[];
    storagePlace?: string | undefined;
    ranks?: ReadonlyMap<string, number> | undefined;
    scoped?: boolean | undefined;
    supplementOnly?: boolean;
    // 申請が指した過去の申請と、その確定した出来事（ADR-202）。
    pointed?:
      { requests: string[][]; events: Map<string, string>[] } | undefined;
    measure?: (materials: unknown[]) => number;
    fits?: (materials: T[], index: number, requiredOnly?: boolean) => boolean;
    action?: (index: number, labels: ReadonlyMap<string, string>) => object;
    onFiltered?: (index: number) => void;
  },
) {
  npcJudgmentTiming.getStore()?.("enterExperienceSearch");
  const model = bot.construction.agent.model;
  const {
    provider,
    api,
    model: modelId,
  } = model.settingsFor(
    model.environment.LLM_DICE_MODEL ? "dice" : "resolution",
  );
  const creation = frame.premise !== undefined;
  const cacheSkills =
    creation &&
    provider === "openai" &&
    api === "responses" &&
    openAiExplicitCache(modelId);
  const through = bot.now().getTime();
  const choice = selection.getStore();
  const explicitOnly = choice?.actor === frame.actor;
  const matches = await Promise.all(
    requests.map(
      async (
        { text, effect, subjects, requiredIds: references, practiceWorld },
        index,
      ) => {
        const change = effect as
          | (Partial<Change> & {
              state?: string;
              targetId?: string | string[];
            })
          | undefined;
        const search = [
          text,
          change?.state,
          ...[
            ...(change?.nodes ?? []),
            ...(change?.revisions ?? []),
            ...(practiceWorld ? (change?.edges ?? []) : []),
          ].map((row) => row.text),
        ].join("\n");
        // 指した過去の申請は、本人が確定した出来事を経験として届ける（ADR-202）。
        const ids = practiceWorld
          ? (frame.pointed?.requests[index] ?? [])
          : undefined;
        const events =
          frame.pointed?.events[index] ?? new Map<string, string>();
        const rows =
          explicitOnly && !ids?.length
            ? []
            : await context.relevantExperiences(
                frame.actor,
                through,
                search,
                [
                  ...(requests[index]!.targets ?? subjects),
                  ...(references ?? []),
                  ...[change?.targetId ?? []].flat(),
                  ...(change?.edges ?? []).flatMap(({ source, target }) => [
                    source,
                    target,
                  ]),
                ],
                ids,
              );
        for (const id of events.keys())
          if (!rows.some((r) => r.id === id))
            rows.push({ id, sharedReferences: [] });
        return { rows, events, search };
      },
    ),
  );
  npcJudgmentTiming.getStore()?.("searchRecordedExperiences");
  const semantic = explicitOnly
    ? requests.map(() => [])
    : await context.supplementalExperiences(
        frame.actor,
        through,
        requests.map(({ text, effect }) => [
          text,
          text + "\n" + JSON.stringify(effect ?? ""),
        ]),
      );
  npcJudgmentTiming.getStore()?.("searchSemanticExperiences");
  const evidence = matches.map(({ rows }, index) => {
    const unique = new Map(rows.map((row) => [row.state?.ref ?? row.id, row]));
    for (const hit of semantic[index]!) {
      const row = typeof hit === "string" ? { id: hit } : hit;
      const key = typeof hit === "string" ? hit : hit.state.ref;
      if (unique.has(key)) continue;
      unique.set(key, { ...row, sharedReferences: [] });
    }
    return [...unique.values()].filter(
      (r) =>
        !explicitOnly ||
        (r.state &&
          frame.pointed?.requests[index]?.includes(r.state.requestId)) ||
        matches[index]!.events.has(r.id),
    );
  });
  const events = await context.nodes(
    new Set(
      evidence.flatMap((rows) =>
        rows.flatMap(({ id, state }) => (state ? [] : [id])),
      ),
    ),
  );
  // The graph proves whose action was committed and what changed. The saved
  // request supplies the rolled action, including receipts from older scenes.
  const practiceIds = evidence.flatMap((rows, i) =>
    requests[i]!.practiceWorld
      ? rows.flatMap((r) => (r.state ? [r.state.requestId] : []))
      : [],
  );
  const receipts = await receivedActions(
    bot.pool,
    requests.find((r) => r.practiceWorld)?.practiceWorld,
    frame.actor,
    practiceIds,
  );
  // 同じ対象を参照しただけの実演が他の根拠を押し出さないよう、
  // 語や意味の一致、明示、個数変化、系列・状態の記録を残し、残りは対象別に直近を補う。
  for (const [i, rows] of evidence.entries()) {
    const request = requests[i]!;
    if (!request.craft || rows.length < 2) continue;
    const match = matches[i]!;
    const words = new Set(experienceTerms(match.search));
    const hits = new Set(
      semantic[i]!.map((h) => (typeof h === "string" ? h : h.id)),
    );
    const recent = new Map<string, { id: string; at: number }>();
    const skip = new Set<string>();
    for (const { id, state, sharedReferences: refs } of rows) {
      const node = events.get(id);
      if (
        state ||
        !refs.length ||
        node?.kind !== "event" ||
        match.events.has(id) ||
        hits.has(id) ||
        request.pointed?.has(id) ||
        request.requiredIds?.has(id) ||
        refs.some((r) => r.match !== "sameId" || r.countBefore !== undefined) ||
        experienceTerms(node.text).some((word) => words.has(word))
      )
        continue;
      const key = refs.map((r) => r.id).join(":"),
        last = recent.get(key),
        at = node.period.from;
      if (!last || at > last.at) {
        if (last) skip.add(last.id);
        recent.set(key, { id, at });
      } else skip.add(id);
    }
    evidence[i] = rows.filter((r) => r.state || !skip.has(r.id));
  }
  const experiences = evidence.map((rows, i) =>
    rows.flatMap(({ id, state, sharedReferences }) => {
      const receipt =
        state && requests[i]!.practiceWorld
          ? receipts.get(state.requestId)
          : undefined;
      const node = state
        ? { id, kind: "script" as const, text: state.text }
        : events.get(id);
      return node && (state || node.kind === "event")
        ? [
            {
              // 対抗の記録は、倒した相手の死体が現れても本文をGMが確定している。
              node:
                node.kind === "event" &&
                node.appearances?.length &&
                !node.instantTarget
                  ? {
                      id,
                      kind: node.kind,
                      text: `出現した個体：${node.appearances.map((a) => a.species).join("、")}。その場の記録（発言中の主張は未確認）：${node.text}`,
                    }
                  : node,
              experiencedBy: frame.actor,
              ...(matches[i]!.events.has(id)
                ? { experienceRequest: matches[i]!.events.get(id) }
                : {}),
              ...(state
                ? {
                    stateExperience: state.ref,
                    experienceRequest: state.requestId,
                    ...(receipt?.action &&
                    receipt.outcome.success &&
                    receipt.outcome.roll !== undefined &&
                    !receipt.outcome.repeated
                      ? {
                          confirmedAction: {
                            action: receipt.action,
                            success: true,
                          },
                        }
                      : {}),
                  }
                : {}),
              ...(sharedReferences.length ? { sharedReferences } : {}),
            },
          ]
        : [];
    }),
  );
  npcJudgmentTiming.getStore()?.("assembleExperienceRecords");
  // 未指定の道具でも現在の状態が作業を妨げ得る。製作では計量と選別の前に読む。
  const craftSubjects = choice
    ? []
    : requests.flatMap((r) => (r.craft ? r.subjects : []));
  const itemStates = craftSubjects.length
    ? (
        await withItemStates(bot, context.worldId, materials, craftSubjects)
      ).slice(materials.length)
    : [];
  const required = new Set(requiredIds);
  if (choice) {
    for (const value of Object.values(choice.picks))
      if (z.uuid().safeParse(value).success) required.add(value);
  }
  const selected = (await selectJudgmentMaterials({
    ...(frame.ranks?.size ? { ranks: frame.ranks } : {}),
    ...(frame.scoped ? { wholeFiltered: true } : {}),
    experiences: experiences.map((rows, i) =>
      requests[i]!.craft ? [...rows, ...itemStates] : rows,
    ),
    materials: frame.supplementOnly ? [] : materials,
    requiredIds: required,
    requests,
    previewComplete: completeJudgmentPreview(materials),
    hydrate: judgmentLoader(context),
    ...(frame.onFiltered ? { onFiltered: frame.onFiltered } : {}),
    measure: (rows, index, filtered, requiredOnly) => {
      const value = stripJudgmentPreview(
        frame.supplementOnly ? [...materials, ...rows] : rows,
      );
      if (frame.fits && !frame.fits(value as T[], index, requiredOnly))
        return Infinity;
      // 選択式は craftFits と judgeChecks が実際の質問・手段を含めて計量する。
      if (choice && model.decision) return 0;
      if (frame.measure) return frame.measure(value);
      return measureDiceMaterials(
        {
          role: "user",
          [diceJudgmentMaterials]: !creation || filtered,
          [diceStoragePlace]: filtered ? undefined : frame.storagePlace,
          content: JSON.stringify({
            actor: frame.actor,
            premise: frame.premise,
            [creation ? "nodes" : "materials"]: value,
            ...(frame.action?.(index, judgmentLabels(value)) ?? {
              action: requests[index]!.text,
              changes: requests[index]!.effect,
            }),
            consumable: judgmentConsumables(value, frame.consumable),
          }),
        },
        cacheSkills,
      );
    },
  })) as (T[] | undefined)[];
  // 正本に戻すと judgmentLocation が外れる。送信時の再選別でも所在地を必須にする。
  for (const row of materials as {
    states?: { judgmentLocation?: boolean; node?: { id: string } }[];
  }[])
    for (const state of row.states ?? [])
      if (state.judgmentLocation && state.node) required.add(state.node.id);
  return Promise.all(
    selected.map(async (rows, i) => {
      if (!rows && !frame.supplementOnly) return;
      const request = requests[i]!;
      const packet = frame.supplementOnly
        ? [...materials, ...(rows ?? [])]
        : rows!;
      return {
        rows: request.craft
          ? packet
          : await withItemStates(
              bot,
              context.worldId,
              packet,
              request.subjects,
              undefined,
              !!request.opponents?.length,
            ),
        selection: {
          request,
          requiredIds: required,
          ranks: frame.ranks,
          fixed: frame.supplementOnly ? materials.length : 0,
        },
      };
    }),
  );
}

// 資料に入った当事者の品に、今付いている状態を添える。使った後に足した状態を、
// 品の説明と並べて次の判定へ渡す（ADR-203）。確定の前提にはしない。
export async function withItemStates<T>(
  bot: Bot,
  worldId: string,
  rows: T[],
  subjects: readonly string[],
  holder?: string,
  // 死体に残る「倒した行為の記録」は、今回の相手の現状と紛れるので、相手のいる行為には渡さない。
  opposing = false,
): Promise<T[]> {
  const facts = rows as {
    node?: { id: string };
    belongings?: { items?: { id: string; label: string }[] };
  }[];
  const known = new Set(facts.flatMap((f) => (f.node ? [f.node.id] : [])));
  const items = new Map(
    facts.flatMap((f) =>
      f.node && subjects.includes(f.node.id)
        ? (f.belongings?.items ?? [])
            .filter(({ id }) => !known.has(id))
            .map(({ id, label }) => [id, label] as const)
        : [],
    ),
  );
  if (!items.size) return rows;
  const context = bot.store.context(worldId),
    at = bot.now().getTime();
  const edges = await context.outgoingRelations(
    [...items.keys()],
    "status",
    at,
    at,
    true,
  );
  const nodes = await context.nodes(
    [...edges.values()].flat().map((edge) => edge.target),
    true,
  );
  // 個体を倒して死体を残した出来事の記録。対抗で付いた状態や使った補助の状態と違い、その品の今の働きを表さない。
  const slain = new Set<string>();
  const records = opposing
    ? [...edges.values()]
        .flat()
        .filter((edge) => edge.text === judged && !edge.stateOrigin)
        .map((edge) => edge.target)
    : [];
  if (records.length) {
    const about = await context.outgoingRelations(
      records,
      "status",
      at,
      at,
      true,
    );
    const events = await context.nodes(
      [...about.values()].flat().map((edge) => edge.target),
      true,
    );
    for (const [record, links] of about)
      if (
        links.some((edge) => {
          const event = events.get(edge.target);
          return (
            edge.role === "about" &&
            event?.kind === "event" &&
            event.instantTarget &&
            event.appearances?.length
          );
        })
      )
        slain.add(record);
  }
  const added = [...items].flatMap(([id, text]) => {
    const states = (edges.get(id) ?? [])
      .flatMap((relation) => {
        const node = nodes.get(relation.target);
        return node &&
          editableStatus(relation, node) &&
          !slain.has(relation.target)
          ? [
              {
                node: { id: node.id, kind: node.kind, text: node.text },
                since: relation.period.from,
                ...(relation.period.until === undefined
                  ? {}
                  : { until: relation.period.until }),
                ...(relation.release ? { release: relation.release } : {}),
                relationId: relation.id,
                about: [],
              },
            ]
          : [];
      })
      .sort((a, b) => a.since - b.since)
      .slice(-itemStateLimit);
    return states.length
      ? [
          {
            node: { id, kind: "existence", text },
            states,
            omittedStates: 0,
            ...(holder && { holder }),
          },
        ]
      : [];
  });
  return added.length ? [...rows, ...(added as T[])] : rows;
}
