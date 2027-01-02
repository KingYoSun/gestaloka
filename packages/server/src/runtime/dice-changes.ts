import type pg from "pg";
import type { ConditionExpression, WorldEdge } from "@gestaloka/contracts";
import type { z } from "zod";
import { reject } from "../http/access-error.js";
import {
  type BelongingOp,
  planBelongings,
  stoneLabel,
} from "../world/belongings.js";
import { linkRoute } from "../world/locations.js";
import { derivedId, type Change } from "../world/model.js";
import { recordPlaceSeries } from "../world/place-series.js";
import { UnresolvedCondition, type WorldContext } from "../world/store.js";
import type { SavedDice } from "./bot-play.js";
import {
  type StateText,
  usedStates,
  usedAids,
  stateOps,
  stateUntil,
  type SavedOp,
} from "./gm-ops.js";
import { applicable } from "./rules.js";
import { latest } from "./state-lifetime.js";
import {
  settleStateEnds,
  type StatusReview,
  judged,
} from "./status-changes.js";
import { settleStorageSlots } from "./storage-registration.js";

// 人物に残る状態を加える。続く時間があれば、その時点で終わる関係にする。
export function addState(
  changes: Change,
  key: string,
  person: string,
  at: number,
  {
    text,
    minutes,
    commandRestrictions,
    release,
  }: z.infer<z.ZodObject<typeof StateText>>,
  placeDescriptionOrigin?: string,
  until = minutes ? stateUntil(at, minutes) : undefined,
) {
  const state = derivedId(key);
  const stateId = derivedId(`${state}:content`);
  changes.nodes.push({ id: state, kind: "script", text });
  changes.edges.push({
    id: stateId,
    kind: "status",
    role: "content",
    text: judged,
    source: person,
    target: state,
    period: {
      from: at,
      ...(until !== undefined && { until }),
    },
    ...(placeDescriptionOrigin ? { placeDescriptionOrigin } : {}),
    ...(commandRestrictions === undefined ? {} : { commandRestrictions }),
    ...(release ? { release } : {}),
  });
  return stateId;
}

// 状態の継続条件か、予約の成立の条件（ADR-144）を付ける。
export function addStateCondition(
  changes: Change,
  owner: string | { reservationId: string; until: number },
  condition: ConditionExpression,
  actor: string | undefined,
  target: string,
  effect?: WorldEdge,
  locationSubjects?: Set<string>,
) {
  const refs: Readonly<Record<string, string | undefined>> = {
    $actor: actor,
    $target: target,
    $effect: effect?.source,
  };
  const resolve = (value: string, edge = false): string => {
    if (!value.startsWith("$")) return value;
    const id = edge && value === "$effect" ? effect?.id : refs[value];
    if (!id)
      throw new UnresolvedCondition(
        "状態の継続条件に使える参照を指定してください",
      );
    return id;
  };
  const bind = (expression: ConditionExpression): ConditionExpression => {
    if ("all" in expression) return { all: expression.all.map(bind) };
    if ("any" in expression) return { any: expression.any.map(bind) };
    if ("not" in expression) return { not: bind(expression.not) };
    if ("eq" in expression) {
      const operand = (value: string) => {
        const reference = /^([^.]+)\.directPlaceId$/.exec(value)?.[1];
        if (!reference) return value;
        const subject = resolve(reference);
        locationSubjects?.add(subject);
        return subject + ".directPlaceId";
      };
      return { eq: [operand(expression.eq[0]), operand(expression.eq[1])] };
    }
    const { id, source, target, ...selector } = expression;
    return {
      ...selector,
      ...(id === undefined ? {} : { id: resolve(id, true) }),
      ...(source === undefined ? {} : { source: resolve(source) }),
      ...(target === undefined ? {} : { target: resolve(target) }),
    };
  };
  changes.nodes.push({
    id: derivedId(
      `${typeof owner === "string" ? owner : owner.reservationId}:condition`,
    ),
    kind: "condition",
    text: "",
    ...(typeof owner === "string" ? { stateId: owner } : owner),
    expression: bind(condition),
  });
}

// ダイスの成功で決まった所在・物品の操作を、申請と同じ確定に加える。
export async function appendOps(
  context: WorldContext,
  key: string,
  at: number,
  changes: Change,
  ops: (BelongingOp & { leaves?: string })[],
) {
  if (!ops.length) return at;
  const added = await planBelongings(context, derivedId(key), at, ops);
  changes.nodes.push(...added.changes.nodes);
  changes.revisions.push(...added.changes.revisions);
  changes.edges.push(...added.changes.edges);
  changes.endEdges.push(...added.changes.endEdges);
  return added.at;
}

// 成功した判定の操作を、申請と同じ確定の差分に加える。変換は操作の種類ごとに一つだけ持つ。
// 確定しなかった改訂は、応答に見せないよう操作の並びから外す。
export async function settleAids(
  context: WorldContext,
  at: number,
  changes: Change,
  actor: string,
  setting?: SavedDice,
  success = false,
) {
  // 行為が外れても、使った品にはその後の状態を残す（ADR-203）。成功時は操作の確定が残す。
  const selected = await applicable(setting?.ops, success);
  if (!success)
    for (const op of usedStates(selected))
      addState(changes, `used:${op.target}:${at}`, op.target, at, op);
  const ids = usedAids(selected, true);
  if (!ids.length) return;
  // 使い切る状態は判定の範囲で絞ってあるので、手持ちの品や受ける側に付いた状態も終える（ADR-202）。
  const edges = await Promise.all(ids.map((id) => context.edge(id)));
  changes.endEdges = (
    await settleStateEnds(context, at, changes, ids, [
      actor,
      ...edges.flatMap((edge) => (edge ? [edge.source] : [])),
    ])
  ).endEdges;
}

export async function applyOps(
  pool: pg.Pool,
  world: string,
  context: WorldContext,
  key: string,
  at: number,
  changes: Change,
  setting: Pick<SavedDice, "ops"> | undefined,
  {
    actor,
    subjects,
    review,
    skip,
  }: {
    actor?: string;
    // 状態を終えてよい人物。指定したときは、申請の終了候補をGMが選んだ関係に置き換える。
    subjects?: readonly string[];
    review?: StatusReview | undefined;
    // ここでは確定しない記述。
    skip?: (op: Extract<SavedOp, { op: "describe" }>) => boolean;
  } = {},
) {
  const ops = await applicable(setting?.ops, true);
  const proposed = (id: string) => changes.nodes.find((n) => n.id === id);
  const learned = changes.edges.filter((e) => e.role === "skill");
  const ends: string[] = [],
    aided: string[] = [];
  const removes: (BelongingOp & { leaves?: string })[] = [];
  const dropped = new Set<SavedOp>();
  for (const op of ops) {
    if (op.label !== undefined && op.op !== "describe" && op.op !== "create")
      removes.push({
        type: "consume",
        id: op.id,
        ...(op.used === undefined ? {} : { count: op.used }),
        ...(op.leaves ? { leaves: op.leaves } : {}),
      });
    else if (op.op === "end") {
      const ending = await context.edge(op.id);
      if (ending) {
        ends.push(op.id);
        // 使い切る状態は判定の範囲で絞ってあるので、付いた先も終えてよい対象にする（ADR-202）。
        if (op.when) aided.push(ending.source);
        continue;
      }
      // 申請が新しい技能で置き換えると述べた本人の技能を終え、新しい技能の元として残す。
      const skill = learned.length === 1 && proposed(learned[0]!.target);
      const edge =
        skill &&
        (await context.relations(op.id, "has", "in", latest)).find(
          (e) => e.source === actor && e.role === "skill",
        );
      if (
        !edge ||
        skill.kind !== "script" ||
        changes.endEdges.includes(edge.id)
      )
        continue;
      changes.endEdges.push(edge.id);
      (skill.derivedFromSkills ??= []).push(op.id);
    } else if (op.op === "revise") {
      const node = proposed(op.id);
      if (node) {
        if (op.text !== undefined) node.text = op.text;
        const state = changes.edges.find(
          (e) => e.role === "content" && e.target === node.id,
        );
        if (state && op.release) state.release = op.release;
        // 申請者が指定した期限を優先する。
        if (state && op.minutes)
          state.period.until ??= stateUntil(state.period.from, op.minutes);
        if (op.summons !== undefined && node.kind === "existence") {
          node.summons = op.summons;
          node.text = stoneLabel(op.summons);
        }
        if (op.use && node.kind === "existence") node.use = op.use;
        if (op.carrySlots !== undefined && node.kind === "existence")
          node.carrySlots = Math.min(
            op.carrySlots,
            (await context.inventoryLimits()).attachCarrySlots,
          );
        continue;
      }
      if (op.limitSlots !== undefined || op.text === undefined) continue;
      // 説明は、関係のIDか記述のIDで指す。人物の状態と、終える説明は改訂しない。
      const edge =
        (await context.edge(op.id)) ??
        (await context.relations(op.id, "status", "in", latest)).find(
          (e) => e.role === "content",
        );
      const script = edge && (await context.node(edge.target));
      if (
        edge?.kind !== "status" ||
        edge.role !== "content" ||
        edge.period.until !== undefined ||
        script?.kind !== "script" ||
        changes.endEdges.includes(edge.id) ||
        (
          await pool.query(
            "SELECT 1 FROM world_controlled_actor WHERE world_id=$1 AND actor_id=$2 UNION ALL SELECT 1 FROM bot_npc WHERE world_id=$3 AND actor_id=$2",
            [context.worldId, edge.source, world],
          )
        ).rowCount
      ) {
        dropped.add(op);
        continue;
      }
      at = Math.max(at, (await context.latestTime(script.id)) ?? 0);
      changes.revisions = [
        ...changes.revisions.filter((n) => n.id !== script.id),
        { ...script, text: op.text },
      ];
    }
  }
  if (subjects)
    changes.endEdges = (
      await settleStateEnds(
        context,
        at,
        changes,
        ends,
        [...subjects, ...aided],
        review,
      )
    ).endEdges;
  for (const op of ops) {
    if (op.op !== "describe" || skip?.(op)) continue;
    const place = proposed(op.target);
    if (op.mark === "location") {
      await context.assertMovable(op.target);
      const [existing, ...same] =
        op.about ?? (await context.namedPlaces(op.text));
      const known =
        existing && !same.length ? await context.node(existing) : undefined;
      if (
        (existing && !same.length && known?.kind !== "existence") ||
        (!op.about && known && known.text !== op.text)
      )
        reject("WORLD_CHANGED", "確定する移動先が見つかりません");
      const destination = known ?? {
        id: derivedId(key + ":displacement-place"),
        kind: "existence" as const,
        text: op.text,
      };
      if (!known) changes.nodes.push(destination);
      at = await appendOps(context, key + ":displacement", at, changes, [
        {
          type: "locate",
          subjectId: op.target,
          text: destination.text,
          aboutIds: [destination.id],
        },
      ]);
    } else if (op.mark === "place-series")
      await recordPlaceSeries(context, changes, op.target, op.text, at);
    else if (op.mark === "route") {
      const to = op.about![0]!;
      const requires = changes.edges.find(
        (e) => e.text === "route-requires",
      )?.target;
      linkRoute(
        changes,
        derivedId(`${key}:route:${to}`),
        at,
        [
          { id: op.target, text: place!.text },
          { id: to, text: (await context.node(to))!.text },
        ],
        op.text,
        requires && { place: op.target, requires },
      );
    } else if (place?.kind === "existence") {
      // 新しい場所の説明。接続元の一部なら印を付ける。
      const script = derivedId(`${op.target}:description`);
      changes.nodes.push({ id: script, kind: "script", text: op.text });
      changes.edges.push({
        id: derivedId(`${script}:content`),
        kind: "status",
        role: "content",
        source: op.target,
        target: script,
        period: { from: at },
      });
      if (op.mark === "part-of")
        changes.edges.push({
          id: derivedId(`${script}:part-of`),
          kind: "status",
          role: "about",
          text: "part-of",
          source: script,
          target: op.about![0]!,
          period: { from: at },
        });
    } else {
      const { while: condition, ...state } = op;
      // 同じ対象に残る2件目からの状態は、順番でIDを分ける。
      const nth = stateOps(ops.slice(0, ops.indexOf(op))).filter(
        ({ target }) => target === op.target,
      ).length;
      const stateId = addState(
        changes,
        `${key}:state:${op.target}${nth ? ":" + nth : ""}`,
        op.target,
        at,
        state,
      );
      if (condition)
        addStateCondition(changes, stateId, condition, actor, op.target);
    }
  }
  await settleStorageSlots(context, changes, ops);
  if (dropped.size && setting)
    setting.ops = ops.filter((op) => !dropped.has(op));
  return appendOps(context, key + ":consume", at, changes, removes);
}
