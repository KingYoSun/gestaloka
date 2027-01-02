import type pg from "pg";
import {
  type PlayerPlayCommand,
  type WorldApplication,
  applicationSp,
  lawEffects,
  pairOf,
  type WorldEdge,
  planOperations,
  stateTargets,
} from "@gestaloka/contracts";
import type { z } from "zod";
import { reject } from "../http/access-error.js";
import { selection } from "../llm/selection.js";
import type { BelongingOp } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { derivedId, type Change } from "../world/model.js";
import type { WorldContext } from "../world/store.js";
import type {
  Advance,
  BotPlay,
  Input,
  OppositionProposal,
  SeriesExchange,
} from "./bot-play.js";
import { activeLaw } from "./extension-laws.js";
import {
  arrivingItems,
  reservedStates,
  pendingStateLimit,
} from "./reservation-stages.js";
import type { ReservationTrace } from "./reservation-trace.js";
import { stagedLearning, type StagedLearning } from "./staged-learning.js";
import { editableStatus } from "./status-changes.js";

type Db = Pick<pg.Pool, "query">;
type Bot = Pick<BotPlay, "pool" | "store" | "blueprints" | "world" | "current">;
// 申請の組み立てに使う、この人物の周りの読み取り。
export type ApplicationReads = {
  bot: Bot;
  places: (context: WorldContext, actor: string) => Promise<string[]>;
  counterparts: (
    context: WorldContext,
    world: string,
    actor: string,
    here: string,
    id: string,
  ) => Promise<{ pairs: { id: string; placeId: string }[] }>;
  growthLimit: (
    world: string,
    target: string,
    request: string,
    learning: StagedLearning | null | undefined,
  ) => Promise<unknown>;
  rewardCheck: (
    worldId: string,
    actor: string,
    person: string | undefined,
    reward: { itemId: string; count: number },
    resent: string | undefined,
  ) => Promise<void>;
  removalPlace: (
    context: WorldContext,
    actor: string,
  ) => Promise<string | undefined>;
  heldItemInReach: (
    context: WorldContext,
    actor: string,
    target: string,
  ) => Promise<boolean>;
  canSee: (
    db: Db,
    world: string,
    context: WorldContext,
    viewer: string,
    target: string,
  ) => Promise<boolean>;
  nearby: (context: WorldContext, actor: string) => Promise<Set<string>>;
  itemCarry: (
    context: WorldContext,
    actor: string,
    node: { id: string; text: string },
    basis: string | undefined,
    max: number,
    carrySlots: number | undefined,
  ) => Promise<number | undefined>;
  physicalStates: (
    context: WorldContext,
    target: string,
  ) => Promise<{ states: { relation: WorldEdge }[] }>;
};
// 保存する計画の形式。判定の中身の形を変えたら上げる。古い形式の計画は、未確定なら使わずに決め直す。
export const planFormat = 2;
// 対抗の相手にできない理由。状態などのIDを指した申請と、相手がその場にいない申請を分ける。
export const opponentMissing = (node: { kind: string } | undefined) =>
  (node && node.kind !== "existence"
    ? "指定したIDは状態や出来事などの記録で、対抗の相手ではありません。相手の人物か個体のIDを選んでください。"
    : "指定した相手は今この場にいません。離れたか倒れた可能性があります。候補を取り直して、本人以外の今いる相手を選んでください。") +
  "抽選なし・0 SPです。";
export const empty = (): Change => ({
  nodes: [],
  revisions: [],
  edges: [],
  endEdges: [],
});
export function oppositionProposal({
  effects,
  performed,
  failed,
  anonymous,
  aids,
  materials,
  fumble,
  revisions,
}: OppositionProposal) {
  return {
    effects,
    performed,
    failed,
    anonymous,
    aids,
    materials,
    fumble,
    revisions,
  };
}
// 前の実行が残した判定の記録。その判定を使う再送だけで返す（#1747）。
async function judgedTrace(bot: Bot, graph: string, request: string) {
  const row = (
    await bot.pool.query<{
      planned: boolean;
      format: number | null;
      trace: ReservationTrace | null;
    }>(
      `SELECT p.plan IS NOT NULL AS planned,(p.plan->>'format')::int AS format,CASE WHEN p.plan IS NULL THEN p.checkpoint->'trace' ELSE p.plan->'trace' END AS trace
          FROM bot_plan p JOIN bot_request r ON r.id=p.id
          WHERE p.id=$1 AND (p.plan IS NOT NULL OR r.creation_rolls IS NOT NULL)`,
      [request],
    )
  ).rows[0];
  if (
    !row ||
    (row.planned &&
      row.format !== planFormat &&
      !(await bot.store.receipt(graph, request)))
  )
    return;
  return row.trace ?? {};
}
// 申請の対象に立つ予約と、申請者本人を対象にした予約から、回数の残る行動の要件を、それぞれ期日の近い順に予約3件分まで引く。
// 誰の申請でも結び付け、Jevの照合で最も確かな1件だけを進める（ADR-190）。要件ごとに1つの候補にする（#1264）。thing は、対象が物か場所であること。
async function advanceCandidates(
  bot: Bot,
  world: string,
  actor: string,
  target: string | undefined,
  thing: boolean,
  request: string,
): Promise<
  Pick<Extract<Input, { command: "update" }>, "advances" | "unsettled">
> {
  const found: Advance[] = [];
  const unsettled: Advance[] = [];
  const w = await bot.world(world);
  const context = bot.store.context(w.id);
  // 再送では、判定した時に外した予約だけを外す。今の残額で外し直すと、判定の番号が別の予約を指す（#1747）。
  const judged = await judgedTrace(bot, w.id, request);
  // 対象と本人に立つ予約に加え、本人が今いる場所に出された依頼も候補にする（ADR-190）。
  const [here] = await directPlaces(context, actor);
  const scopes: { id?: string; where: string; key: unknown }[] = [
    ...new Set([target ?? actor, actor]),
  ].map((id) => ({ id, where: "target_ids && $2::uuid[]", key: [id] }));
  if (here)
    scopes.push({
      where:
        'place_id=$2 AND reward IS NOT NULL AND requirements @> \'[{"usage":"action"}]\'',
      key: here,
    });
  for (const { id, where, key } of scopes) {
    const { rows } = await bot.pool.query<{
      id: string;
      text: string;
      changes: Change | null;
      operations: BelongingOp[] | null;
      learning: StagedLearning | null;
      requirements: {
        label: string;
        count: number;
        usage: string;
        provided: number;
      }[];
      target_ids: string[];
    }>(
      `SELECT id,text,changes,operations,learning,requirements,target_ids FROM bot_reservation WHERE world_id=$1 AND ${where} AND quest_id IS NULL AND missing>0 ORDER BY due,id LIMIT $3`,
      [world, key, pendingStateLimit],
    );
    const targets = await context.nodes(rows.flatMap((r) => r.target_ids));
    const open = rows
      .filter(
        (row) =>
          ![...found, ...unsettled].some((f) => f.reservationId === row.id),
      )
      .map((row) => {
        const state = row.changes
          ? reservedStates(row.changes, row.learning)[0]?.text
          : arrivingItems(row.operations ?? [])[0]?.label;
        const about = targets.get(row.target_ids[0] ?? "")?.text;
        return row.requirements.flatMap((need, requirement): Advance[] =>
          need.usage === "action" && need.provided < need.count
            ? [
                {
                  reservationId: row.id,
                  requirement,
                  reservation: row.text,
                  label: need.label,
                  count: need.count,
                  provided: need.provided,
                  auto: true,
                  ...(thing && id && id !== actor && { thing: true as const }),
                  ...(state && { state }),
                  ...(about && { target: about }),
                },
              ]
            : [],
        );
      })
      .filter((needs) => needs.length);
    // 報酬の残りを決められない予約は外し、期日の近い順に次の予約で補う（#1747）。
    for (let next = 0, kept = 0; next < open.length && kept < 3;) {
      const part = open.slice(next, next + 3 - kept);
      next += part.length;
      const unknown = judged
        ? new Set(judged.unsettled)
        : await bot.blueprints.unsettled(
            world,
            w,
            part.map(([need]) => need!.reservationId),
          );
      for (const needs of part)
        if (unknown.has(needs[0]!.reservationId)) unsettled.push(...needs);
        else {
          found.push(...needs);
          kept++;
        }
    }
  }
  return {
    advances: found.length ? found : null,
    ...(unsettled.length && { unsettled }),
  };
}
export async function applicationInput(
  reads: ApplicationReads,
  worldId: string,
  actor: string,
  input: Extract<
    z.infer<typeof PlayerPlayCommand>,
    { command: "apply" | "observe" }
  >,
  // 本人が同じ内容で前に出した申請の再送か。
  resent = false,
): Promise<Input> {
  const { bot } = reads;
  const { requestId, dependencies } = input;
  const common = { requestId, dependencies };
  if (input.command === "observe")
    return input.query
      ? { command: "observe", requestId, query: input.query }
      : {
          ...common,
          command: "update",
          text: input.text!,
          changes: empty(),
          observe: { targetId: input.targetId!, record: input.record },
        };
  const quoted = applicationSp(input.action);
  if (quoted !== input.expectedSp)
    reject("SP_QUOTE_CHANGED", `この申請で必要なSPは${quoted}です`);
  // 本人が手に持つ物を身に付けるときは、付着の状態を判定なしで記録する。
  const attach = input.action.type === "attach" ? input.action : undefined;
  const action: WorldApplication =
    input.action.type === "attach"
      ? {
          type: "state",
          targetId: actor,
          text: selection.getStore()?.proposal?.property ?? "物を身に付ける",
          description: "物を身に付ける",
          attachedItemId: input.action.itemId,
        }
      : input.action;
  if (action.type === "record-observation")
    return {
      ...common,
      command: "memo",
      text: "確定した観察結果を記録する",
      participants: action.participants ?? [],
      recordObservationId: action.observationId,
    };
  if (action.type === "direct") {
    const {
      text,
      operations,
      payment,
      deferredUntil,
      stealth,
      departAloneOnTimeout,
    } = action;
    const given = operations[0];
    let seriesExchange: SeriesExchange | undefined;
    if (payment) {
      if (
        operations.length !== 1 ||
        given?.type !== "move" ||
        given.to !== payment.from ||
        payment.from === payment.to ||
        ![payment.from, payment.to].includes(actor) ||
        deferredUntil ||
        stealth ||
        departAloneOnTimeout
      )
        reject(
          "INPUT_INVALID",
          "対面交換では、渡す現物のmoveを一つと、その品を受け取る側が払う代価を一つ指定してください。申請できるのは、渡す側か払う側の本人です",
        );
      seriesExchange = { given, payment };
    }
    return {
      ...common,
      command: "update",
      text,
      operations,
      ...(seriesExchange ? { seriesExchange } : {}),
      deferredUntil,
      stealth,
      departAloneOnTimeout,
    };
  }
  if (action.type === "law") {
    const world = await bot.world(worldId);
    const context = bot.store.context(world.id);
    const [here] = await reads.places(context, actor);
    const law =
      input.command === "apply" && input.lawId
        ? (await activeLaw(bot.pool, worldId, input.lawId))?.law
        : undefined;
    if (!law?.effects || !here || (law.places && !law.places.includes(here)))
      reject(
        "LAW_NOT_APPLICABLE",
        "この法則は、今いる場所では使えないか、公開が終わっています",
      );
    if (!law.free !== !action.free)
      reject(
        "SP_QUOTE_CHANGED",
        `この申請で必要なSPは${law.free ? 0 : 1}です。report --laws で法則を読み、play --template law で選び直してください`,
      );
    const places: Record<string, string> = {};
    for (const slot of law.slots ?? []) {
      const id = action.picks[slot.name];
      const source = action.picks[pairOf(slot) ?? ""];
      const picked =
        slot.nameIncludes && id ? await context.node(id) : undefined;
      const pair =
        id && source
          ? (
              await reads.counterparts(context, worldId, actor, here, source)
            ).pairs.find((pair) => pair.id === id)
          : undefined;
      if (
        (pairOf(slot) && !pair) ||
        (slot.nameIncludes && !picked?.text.includes(slot.nameIncludes))
      )
        reject(
          "LAW_NOT_APPLICABLE",
          "法則の枠の相手を、候補から選び直してください。",
        );
      if (pair) places[slot.name + ".place"] = pair.placeId;
    }
    const effects = lawEffects(law, {
      ...action.picks,
      ...places,
      actor,
      here,
    });
    const stateful = (
      e: (typeof effects)[number],
    ): e is NonNullable<Input["lawStates"]>[number] =>
      e.type === "state" || e.type === "end";
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: action.text,
      operations: effects.filter((e) => !stateful(e)),
      lawStates: effects.filter(stateful),
      ...(law.free && { lawFree: true as const }),
    };
  }
  if (action.type === "summon")
    return {
      ...common,
      command: "update",
      text: "召喚石を使う",
      summonItemId: action.itemId,
      operations: [{ type: "consume", id: action.itemId }],
    };
  if (action.type === "generate") {
    if ("placeItem" in action)
      return {
        ...common,
        command: "update",
        text: "場所の描写から現物を確認する",
        placeItem: action.placeItem,
        // 同時に確定した物も参照できるよう、説明と所在の依存版は計画で読む。
        dependencies: [],
      };
    const grants = action.plans
      .flatMap(planOperations)
      .filter((op) => op.type === "grant");
    if (grants.length) {
      const world = await bot.world(worldId);
      const context = bot.store.context(world.id, dependencies);
      for (const grant of grants)
        if (
          (await context.relations(grant.storage, "has", "in", world.at)).some(
            (e) => e.role === "use",
          )
        )
          reject(
            "STORAGE_ALREADY_REGISTERED",
            "登録済みの保管先を分けるときはshare-storageを使ってください",
          );
      await context.validate();
      common.dependencies = context.dependencies;
    }
    const proposals = action.plans.map(({ operation, ...rest }) => ({
      ...rest,
      operations: [operation].flat(),
    }));
    if (proposals.length === 1) {
      const learner = proposals[0]!.operations.flatMap((op) =>
        op.type === "learn" ? [op.person] : [],
      )[0];
      if (action.growth)
        await reads.growthLimit(
          worldId,
          learner ?? actor,
          requestId,
          stagedLearning(proposals[0]!.operations),
        );
      if (action.reward)
        await reads.rewardCheck(
          worldId,
          actor,
          learner,
          action.reward,
          resent ? requestId : undefined,
        );
      const advances =
        action.growth ||
        action.waitMinutes !== undefined ||
        action.when ||
        action.requirements
          ? {}
          : await advanceCandidates(
              bot,
              worldId,
              actor,
              learner,
              false,
              requestId,
            );
      return {
        ...common,
        ...proposals[0]!,
        command: "update",
        waitMinutes: action.waitMinutes,
        when: action.when,
        whenCondition: action.whenCondition,
        requirements: action.requirements,
        premises: action.premises,
        ...(action.growth && {
          growth: true as const,
          stages: action.stages,
        }),
        ...(action.reward && { reward: action.reward }),
        ...advances,
      };
    }
    return { ...common, command: "create-batch", proposals };
  }
  if (action.type === "rename")
    return {
      ...common,
      command: "rename",
      targetId: action.targetId,
      name: action.name,
    };
  if (action.type === "clarify")
    return {
      ...common,
      command: "rename",
      targetId: action.targetId,
      name: action.text,
      descriptionOnly: true,
      basis: action.basis,
    };
  if (action.type === "oppose") {
    const session = await bot.current(worldId, actor);
    const missing = stateTargets(action).find(
      (target) =>
        target === actor ||
        !session?.data.members.some((member) => member.actorId === target),
    );
    if (missing)
      reject(
        "OPPONENT_NOT_PRESENT",
        opponentMissing(
          await bot.store.context((await bot.world(worldId)).id).node(missing),
        ),
      );
    return {
      ...common,
      command: "oppose",
      text: action.text,
      effect: {
        ...oppositionProposal(action),
        targetId: action.targetId,
        state: action.description,
        replacesStateId: action.replacesStateId,
      },
    };
  }
  if (action.type === "seize") {
    const { from, to } = action.operation;
    if (from === actor || to !== actor)
      reject(
        "OPPONENT_NOT_PRESENT",
        "他の人物が持つ物を本人に移す操作を指定してください",
      );
    return {
      ...common,
      command: "oppose",
      text: action.text,
      ...oppositionProposal(action),
      operations: [action.operation],
      stealth: action.stealth,
    };
  }
  const world = await bot.world(worldId);
  const context = bot.store.context(world.id, dependencies);
  if (action.type === "remove-place-item") {
    const { placeId, itemId, count, text } = action;
    if (
      (await reads.removalPlace(context, actor)) !== placeId ||
      (await context.holding(itemId))?.source !== placeId ||
      (await context.node(itemId))?.kind !== "existence"
    )
      reject(
        "PLACE_ITEM_REQUIRED",
        "今いる未登録の場所が直接持つ物品を指定してください",
      );
    await context.validate();
    return {
      ...common,
      dependencies: context.dependencies,
      command: "oppose",
      text,
      revisions: action.revisions,
      operations: [{ type: "consume", id: itemId, count }],
    };
  }
  if (action.type === "increase-count") {
    const item = await context.node(action.itemId);
    if (item?.kind !== "existence" || action.count <= (item.count ?? 0))
      return reject(
        "COUNT_INCREASE_REQUIRED",
        "既存の物品と、現在より多い個数を指定してください",
      );
    await context.validate();
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: action.text,
      materials: action.materials,
      aids: action.aids,
      revisions: action.revisions,
      method: action.method,
      fumble: action.fumble,
      operations: [{ type: "update", id: item.id, count: action.count }],
    };
  }
  if (action.type === "revise-memo") {
    const memo = await context.node(action.targetId);
    if (memo?.kind !== "script" || memo.type !== "memo")
      return reject("MEMO_REQUIRED", "編集する既存メモのIDを指定してください");
    await context.validate();
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: "メモを更新する",
      deferredUntil: action.deferredUntil,
      changes: { ...empty(), revisions: [{ ...memo, text: action.text }] },
    };
  }
  if (action.type === "interpret") {
    const id = derivedId(`${requestId}:interpretation`);
    return {
      ...common,
      command: "update",
      text: action.text,
      changes: {
        ...empty(),
        nodes: [{ id, kind: "script", text: action.text }],
        edges: [
          {
            id: derivedId(`${id}:content`),
            kind: "interpret",
            role: "content",
            source: actor,
            target: id,
            period: { from: world.at },
          },
          {
            id: derivedId(`${id}:about`),
            kind: "interpret",
            role: "about",
            source: id,
            target: action.targetId,
            period: { from: world.at },
          },
        ],
      },
    };
  }
  if (action.type === "share-storage") {
    if (
      !(await context.relations(action.storage, "has", "in", world.at)).some(
        (edge) => edge.role === "use" && edge.source === actor,
      )
    )
      reject(
        "STORAGE_NOT_REGISTERED",
        "本人が登録している保管先を指定してください",
      );
    await context.validate();
    const { person, storage, basis } = action;
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: action.basis,
      operations: [{ type: "grant", person, storage, basis }],
    };
  }
  if (action.type === "detach") {
    const state = await context.edge(action.stateId);
    if (
      !state ||
      state.source !== actor ||
      !state.stateOrigin?.attachedItemId ||
      (state.period.until ?? Infinity) <= world.at
    )
      reject("ATTACHMENT_REQUIRED", "本人が外せる現行の付着を指定してください");
    await context.validate();
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: "身に付いた物を外す",
      resolvedState: true,
      changes: { ...empty(), endEdges: [action.stateId] },
    };
  }
  const targets = stateTargets(action);
  for (const target of targets)
    if (
      target !== actor &&
      !(await reads.places(context, actor)).includes(target) &&
      !(
        (await reads.heldItemInReach(context, actor, target)) &&
        (await reads.canSee(bot.pool, worldId, context, actor, target))
      ) &&
      !(await reads.nearby(context, actor)).has(target)
    )
      reject(
        "TARGET_NOT_FOUND",
        `${(await context.node(target))?.text ?? target}は本人か現在地から作用できる対象ではありません`,
      );
  const endEdges =
    "operation" in action
      ? [...new Set(action.endStateIds)]
      : action.stateId
        ? [action.stateId]
        : [];
  const effects = "operation" in action ? undefined : action.effects;
  if (effects) {
    const owners = new Set(effects.map((e) => e.targetId));
    if (owners.size !== effects.length || targets.some((id) => !owners.has(id)))
      reject(
        "INVALID_COMMAND",
        "対象ごとに状態の変化を1件ずつ指定してください",
      );
    for (const { targetId, endStateIds } of effects) {
      if (
        !targets.includes(targetId) &&
        (await context.holding(targetId))?.source !== actor
      )
        reject(
          "INVALID_COMMAND",
          "状態の変化は指定した人物か、本人が手に持つ品に限ります",
        );
      for (const id of endStateIds ?? []) {
        if ((await context.edge(id))?.source !== targetId)
          reject(
            "STATE_TARGET_CHANGED",
            "同じ対象の現行状態を指定してください",
          );
        if (!endEdges.includes(id)) endEdges.push(id);
      }
    }
  }
  for (const stateId of endEdges) {
    const previous = await context.edge(stateId);
    if (
      !previous ||
      !(
        targets.includes(previous.source) ||
        effects?.some(
          (e) =>
            e.endStateIds?.includes(stateId) && e.targetId === previous.source,
        )
      ) ||
      !editableStatus(previous, await context.node(previous.target))
    )
      reject("STATE_TARGET_CHANGED", "同じ対象の現行状態を指定してください");
  }
  if ("operation" in action) {
    await context.validate();
    return {
      ...common,
      dependencies: context.dependencies,
      command: "update",
      text: action.description
        ? `${action.text}\n${action.description}`
        : action.text,
      endStateTargets: targets,
      stateProposal: { targets },
      changes: { ...empty(), endEdges },
    };
  }
  const holding = action.attachedItemId
    ? (
        await context.relations(action.attachedItemId, "has", "in", world.at)
      ).find((edge) => !edge.role && edge.source === actor)
    : undefined;
  if (action.attachedItemId && !holding)
    reject("ATTACHMENT_REQUIRED", "本人が持つ着脱可能な物を指定してください");
  if (action.attachedItemId && targets[0] === actor && !attach)
    reject(
      "ATTACHMENT_REQUIRED",
      "本人に身に付けるときは attach に物のIDを指定してください",
    );
  if (
    action.attachedItemId &&
    (action.stateId || action.affectsMovement || action.feature)
  )
    reject(
      "ATTACHMENT_REQUIRED",
      "着脱可能な付着は独立した状態として指定してください",
    );
  const item = action.attachedItemId
    ? await context.node(action.attachedItemId)
    : undefined;
  if (action.attachedItemId && item?.kind !== "existence")
    reject("ATTACHMENT_REQUIRED", "本人が持つ着脱可能な物を指定してください");
  // 身に付けられる数には上限がある。枠数が未定の品は、ここで一度だけ決めて品に残す（ADR-200）。
  const inventory = item ? await context.inventorySettings() : undefined;
  const carried: Change["revisions"] = [];
  if (item?.kind === "existence" && inventory?.enabled) {
    const { attachSlots, attachCarrySlots } = inventory.limits;
    if ((await context.attachedItems(targets[0]!)).length >= attachSlots)
      reject(
        "ATTACH_LIMIT",
        `身に付けられる品は${attachSlots}点までです。detach で外してから身に付けてください`,
      );
    if (attach && item.carrySlots === undefined)
      carried.push({
        ...item,
        carrySlots: await reads.itemCarry(
          context,
          actor,
          item,
          holding?.text,
          attachCarrySlots,
          attach.carrySlots,
        ),
      });
  }
  for (const premise of action.premises ?? []) {
    const edge = await context.edge(premise);
    if (!edge || (edge.period.until ?? Infinity) <= world.at)
      reject(
        "PREMISE_NOT_FOUND",
        `前提 ${premise} は続いている関係ではありません。状態・所持・所在の関係IDを指定してください`,
      );
  }
  // プロフィールの項目は、予約でだけ足せる・置き換えられる。置き換えた項目はプロフィールのまま残す。
  const replaced = action.stateId
    ? await context.edge(action.stateId)
    : undefined;
  const profile =
    action.profile || (!!replaced && !replaced.text && !replaced.stateOrigin);
  if (
    profile &&
    !(action.waitMinutes || action.when || action.requirements || action.growth)
  )
    reject(
      "PROFILE_RESERVATION_REQUIRED",
      "プロフィールの項目を置き換えるには、waitMinutes・when・requirementsのどれかを付けて申請してください。項目を終えるだけなら operation:end を指定してください",
    );
  if (
    action.profile &&
    !replaced &&
    (await reads.physicalStates(context, targets[0]!)).states.filter(
      ({ relation }) => !relation.text && !relation.stateOrigin,
    ).length >= 8
  )
    reject(
      "PROFILE_LIMIT",
      "プロフィールの項目は8件までです。stateIdで今ある項目を置き換えるか、operation:end で終えてから申請してください",
    );
  // 物か場所を1つ対象にした申請。数えた行動は、対象に状態を残さない（ADR-185）。
  const thing =
    targets.length === 1 &&
    targets[0] !== actor &&
    ((await reads.places(context, actor)).includes(targets[0]!) ||
      (await reads.heldItemInReach(context, actor, targets[0]!)));
  if (action.growth) {
    if (
      !thing &&
      targets[0] !== actor &&
      !(
        await bot.pool.query(
          "SELECT 1 FROM world_controlled_actor WHERE world_id=$1 AND actor_id=$2",
          [world.id, targets[0]],
        )
      ).rowCount
    )
      reject(
        "GROWTH_NOT_APPLICABLE",
        "多段の予約の対象には、物、場所、本人、他の登録済みの人物のどれか1つを指定してください",
      );
    await reads.growthLimit(worldId, targets[0]!, requestId, undefined);
    if (action.reward)
      await reads.rewardCheck(
        worldId,
        actor,
        thing ? undefined : targets[0],
        action.reward,
        resent ? requestId : undefined,
      );
  }
  // 回数の残る行動を列挙し、Jevで今回の行動と照合する（ADR-190）。
  const advances =
    !action.growth &&
    !item &&
    action.waitMinutes === undefined &&
    !action.when &&
    !action.requirements
      ? await advanceCandidates(
          bot,
          worldId,
          actor,
          targets.length === 1 ? targets[0] : undefined,
          thing && !action.stateId && !action.feature,
          requestId,
        )
      : {};
  await context.validate();
  // 対象ごとに状態案を作る。1人目の記録IDは対象が1人の申請と同じにする。
  const ids = targets.map((target, i) =>
    derivedId(i ? `${requestId}:state:${target}` : `${requestId}:state`),
  );
  return {
    ...common,
    dependencies: context.dependencies,
    command: "update",
    text: action.text,
    materials: action.materials,
    ...((action.waitMinutes || action.when || action.requirements) && {
      waitMinutes: action.waitMinutes,
      when: action.when,
      whenCondition: action.whenCondition,
      requirements: action.requirements,
      premises: action.premises,
    }),
    ...(action.stateId && { treatmentTargetId: targets[0] }),
    ...(!item &&
      !action.feature && {
        stateProposal: {
          targets,
          effects: action.effects,
          performed: action.performed,
        },
      }),
    ...(action.growth && { growth: true as const, stages: action.stages }),
    ...(action.reward && { reward: action.reward }),
    ...advances,
    ...(profile && { profileState: true as const }),
    ...(!action.stateId && !item && { checkStateDescription: true as const }),
    ...(attach && { resolvedState: true }),
    changes: {
      nodes: ids.map((id) => ({
        id,
        kind: "script" as const,
        text: item ? `${item.text}が付いている。` : action.description,
      })),
      revisions: carried,
      edges: targets.map((source, i) => ({
        id: derivedId(`${ids[i]}:content`),
        kind: "status" as const,
        role: "content",
        source,
        target: ids[i]!,
        ...(action.feature ? { text: action.feature } : {}),
        ...(action.commandRestrictions === undefined
          ? {}
          : { commandRestrictions: action.commandRestrictions }),
        period: {
          from: world.at,
          ...(action.minutes
            ? { until: world.at + action.minutes * 60000 }
            : {}),
        },
        stateOrigin: {
          requestId,
          actorId: actor,
          ...(action.attachedItemId
            ? { attachedItemId: action.attachedItemId }
            : {}),
          ...(action.affectsMovement ? { affectsMovement: true } : {}),
        },
      })),
      endEdges,
    },
  };
}
