import {
  type ConditionExpression,
  type ReservationStage as Stage,
  type WorldEdge,
  durationText,
} from "@gestaloka/contracts";
import type { BelongingOp } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { derivedId, type Change } from "../world/model.js";
import type { Reward } from "./blueprints.js";
import type { Input, Plan, CreationRoll } from "./bot-play.js";
import { conditionWaitMs } from "./reservation-patrol.js";
import { stagedLearning, type StagedLearning } from "./staged-learning.js";
import { japanTime } from "./state-lifetime.js";

// 時間をかける申請で届く物品の呼称と個数。
export const arrivingItems = (ops: BelongingOp[]) =>
  ops.flatMap((op) =>
    op.type === "create" ? [{ label: op.label, count: op.count }] : [],
  );
// 段の成立までに要るものを、知らせに出す文にする。
export const stageNeedsText = ({ needs, waitMinutes, when }: Stage) =>
  [
    ...needs.map(({ label, count, by }) =>
      by ? `「${label}」を${count}回重ねる` : `「${label}」を${count}個納める`,
    ),
    ...(waitMinutes ? [`${durationText(waitMinutes)}待つ`] : []),
    ...(when ? [`条件「${when.text}」が成り立つ`] : []),
  ].join("、");
// 多段の予約で、成立した段の成果と時刻。
export type CompletedStage = { text: string; at: string };
// 予約の表に入れる内容。受領が要る予約は、承認されるまで受領の記録に持つ（ADR-144）。
export type ReservationSeed = {
  text: string;
  waitMinutes: number;
  operations?: BelongingOp[];
  reserved?: Change;
  premises: string[];
  placeId: string | null;
  condition: ReservedCondition | null;
  needs?: {
    label: string;
    count: number;
    usage: string;
    provided: number;
  }[];
  // 多段の予約の、まだ予約にしていない先の段。
  stages?: Stage[];
  // null は、記録を始める前に立てた予約。
  completed?: CompletedStage[] | null;
  learning?: StagedLearning | null | undefined;
  // 物品の段の対象。状態・技能の段の対象は reserved から読む。
  targetIds?: string[];
};
// 多段の予約の段を、予約の表に入れる形にする（ADR-190）。
// live は、申請が置き換える技能と、同じ予約の前の段で成立して今も続く状態・技能の関係。
// 状態と技能の段は live の同じ種類を置き換え、プロフィールの項目と物品は足す。
export function stageSeed(
  id: string,
  at: number,
  base: {
    text: string;
    actor: string;
    target: string;
    placeId: string | null;
    learning?: StagedLearning | null | undefined;
  },
  [stage, ...stages]: Stage[],
  live: readonly WorldEdge[],
): ReservationSeed {
  const { outcome, needs, waitMinutes, when } = stage!;
  const node = derivedId(id + ":outcome");
  const skill = outcome.kind === "skill";
  const ends =
    skill || outcome.kind === "state"
      ? live.filter((edge) => (edge.role === "skill") === skill)
      : [];
  const period = { from: at };
  return {
    text: base.text,
    waitMinutes,
    ...(outcome.kind === "item"
      ? {
          operations: [
            {
              type: "create",
              label: outcome.text,
              ...(outcome.count && { count: outcome.count }),
              holder: base.actor,
              basis: base.text,
            },
          ],
        }
      : {
          reserved: {
            nodes: [
              {
                id: node,
                kind: "script",
                text: outcome.text,
                ...(skill && base.learning),
                ...(skill &&
                  ends.length && {
                    derivedFromSkills: ends.map((edge) => edge.target),
                  }),
              },
            ],
            revisions: [],
            edges: [
              skill
                ? {
                    id: derivedId(node + ":skill"),
                    kind: "has",
                    source: base.target,
                    target: node,
                    role: "skill",
                    text: base.text,
                    period,
                  }
                : {
                    id: derivedId(node + ":content"),
                    kind: "status",
                    role: "content",
                    source: base.target,
                    target: node,
                    period,
                    ...(outcome.kind === "state" && {
                      stateOrigin: { requestId: id, actorId: base.actor },
                    }),
                  },
            ],
            endEdges: ends.map((edge) => edge.id),
          },
        }),
    premises: live.map((edge) => edge.id),
    placeId: base.placeId,
    condition: when ?? null,
    ...(needs.length && {
      needs: needs.map(({ by, ...item }) => ({
        ...item,
        usage: by ?? "consume",
        provided: 0,
      })),
    }),
    stages,
    learning: base.learning,
    targetIds: [base.target],
  };
}
// 予約で成立する状態・技能の関係。多段の予約で、後の段が置き換える。
export const outcomeEdges = (changes: Change) =>
  changes.edges.filter(
    (edge) =>
      edge.role === "skill" ||
      (edge.kind === "status" && edge.role === "content" && edge.stateOrigin),
  );
// 判定に成功した申請から、予約の表に入れる内容を作る。
export async function reservationSeed(
  input: Extract<Input, { command: "update" }>,
  plan: Plan,
  actor: string,
): Promise<ReservationSeed> {
  const setting = (plan.outcome as CreationRoll).setting;
  const reserved = plan.reservedState;
  const placeId = (await directPlaces(plan.context, actor))[0] ?? null;
  // 多段の予約は、最初の段を予約にし、残りの段を持たせる（ADR-190）。
  if (input.growth) {
    const live: WorldEdge[] = [];
    for (const id of reserved?.endEdges ?? []) {
      const edge = await plan.context.edge(id);
      if (edge) live.push(edge);
    }
    return {
      ...stageSeed(
        input.requestId,
        plan.at,
        {
          text: input.text,
          actor,
          target: plan.growthTarget ?? actor,
          placeId,
          learning: stagedLearning(input.operations),
        },
        input.stages ?? setting.stages!,
        live,
      ),
      completed: [],
    };
  }
  // 届く物品は、成立時のIDと照合済みの効果・召喚先・携行枠のまま、届く時刻に作る（#1390）。
  const operations = plan.arriving?.map((node, i) => ({
    ...(input.operations![i] as Extract<BelongingOp, { type: "create" }>),
    label: node.text,
    node,
  }));
  return {
    text: input.text,
    waitMinutes: input.waitMinutes ?? 0,
    ...(reserved ? { reserved } : operations ? { operations } : {}),
    premises: [...(input.premises ?? []), ...(reserved?.endEdges ?? [])],
    // 成立する状態は、申請した場所の一覧と対象の判定資料から引く（ADR-144）。
    placeId: reserved ? placeId : null,
    condition: input.when
      ? { text: input.when, expression: input.whenCondition ?? setting.when! }
      : null,
    // 材料の要件は、提供済みの数を0にして持つ。
    ...(input.requirements && {
      needs: input.requirements.map(({ by, ...item }) => ({
        ...item,
        usage: by ?? "consume",
        provided: 0,
      })),
    }),
  };
}
// 予約の成立の条件。申請者が書いた文と対応する式（ADR-144）。
export type ReservedCondition = {
  text: string;
  expression: ConditionExpression;
};
// 予約で成立する状態・プロフィールの項目・技能（関係の元と先の本文）。
// learning は二段階で習得する技能。本人には、申請した時と同じ「名前：本文」で示す。
export const reservedStates = (
  changes: Change,
  learning?: StagedLearning | null,
) =>
  changes.edges.flatMap((edge) => {
    const node = changes.nodes.find((n) => n.id === edge.target);
    const state = edge.kind === "status" && edge.role === "content";
    // 状態にはkindを付けない。申請の由来のない状態は、プロフィールの項目。
    const kind =
      edge.role === "skill"
        ? "skill"
        : state && !edge.stateOrigin
          ? "profile"
          : undefined;
    return (state || kind) && node?.kind === "script"
      ? [
          {
            targetId: edge.source,
            text:
              kind === "skill" && learning?.name
                ? `${learning.name}：${node.text}`
                : node.text,
            ...(kind && { kind }),
          },
        ]
      : [];
  });
// 本人・現在地・判定資料に出す、届く物品と成立を待つ状態の予約の上限。期日の近い順に出す。
export const pendingStateLimit = 20;
// 依頼の報酬を、照会と応答に出す形にする。count は1回・1個あたり、remaining は払っていない個数（ADR-190）。
export const rewardView = ({ label, count, remaining, ...reward }: Reward) => ({
  ...("itemId" in reward && { itemId: reward.itemId }),
  label,
  count,
  remaining,
});
export type ReservationRow = {
  id: string;
  actor_id: string;
  text: string;
  operations: BelongingOp[] | null;
  changes: Change | null;
  premises: string[];
  due: Date;
  condition: ReservedCondition | null;
  requirements:
    { label: string; count: number; usage: string; provided: number }[] | null;
  stages: Stage[] | null;
  completed: CompletedStage[] | null;
  learning: StagedLearning | null;
  target_ids: string[];
  claimant: string | null;
  reward: Reward | null;
};
// 多段の予約の今の段に残っていることと、待つだけで進むかを、本人に示す文にする（#1741）。
// 先の段は数だけを書き、手作業の有無も先に知らせない（ADR-190）。
// 確定の後に予約の保存が失敗すると、品が届いても行が残る。予約の記録として書き、未完成とは断定しない。
export const stageNextText = (
  { requirements, condition, due, stages, operations }: ReservationRow,
  now: Date,
) => {
  const later = stages?.length ?? 0;
  const settled = later
    ? "この段が成立し、次の段へ進みます"
    : operations
      ? "完成します"
      : "成立します";
  const rest = later
    ? `この段の後に、あと${later}段あります。次の操作は、段が進んだときの通知で確認してください。`
    : "";
  const open = (requirements ?? []).filter(
    (need) => need.provided < need.count,
  );
  const left = open
    .map(({ label, usage, count, provided }) =>
      usage === "action"
        ? `「${label}」をあと${count - provided}回行う`
        : `申請した場所で「${label}」をあと${count - provided}個納める`,
    )
    .join("、");
  // 検索では条件の成立を判定しないので、満たしているとも、いないとも書かない。
  const must = condition
    ? `この段が進むには、判定時に条件「${condition.text}」を満たしている必要があります。今満たしているかは、この検索では判定していません。`
    : "";
  if (left)
    return (
      `${later ? "" : "最後の段です。"}予約の記録では、${left}ことが残っています。${condition ? "そろい、条件も満たしていると" : "そろうと"}、${settled}。待つだけでは予約は進みません。` +
      must +
      (due > now ? `早くても${japanTime(+due)}より後になります。` : "") +
      (later
        ? rest
        : `申請する前に、${operations ? "品がもう所持に届いて" : "成果がもう付いて"}いないかを確かめてください。`)
    );
  // 条件だけを待つ最後の段では、手作業の申請は要らない。条件を満たすための操作まで不要とは書かない。
  if (must)
    return (
      (due > now
        ? `${japanTime(+due)}以降に判定し、条件を満たしていれば自動で${settled}。`
        : `${japanTime(+due)}から判定の対象です。予約の記録ではまだ確定していません。条件を満たしていれば自動で${settled}。`) +
      "条件のほかに、追加の行動・納品はありません。条件を満たしていなければ、満たすまで進みません。" +
      must +
      (later
        ? rest
        : `この予約を申請し直す必要はありません。${operations ? "品がもう届いていないかは、所持で" : "成果がもう付いていないかを"}確かめてください。`)
    );
  return due > now
    ? `${japanTime(+due)}以降に自動で${settled}。この段に操作は要りません。${rest}`
    : `予定の${japanTime(+due)}を過ぎましたが、予約の記録ではまだ確定していません。この段に操作は要りません。確定すると通知が届きます。${rest}`;
};
// 時刻に成立する状態の予約を、照会と判定資料に出す形にする（ADR-144）。
export type PendingStateRows = typeof pendingStateRows;
export const pendingStateRows = (rows: readonly ReservationRow[]) =>
  rows.flatMap(
    ({
      id,
      changes,
      premises,
      due,
      condition,
      requirements,
      reward,
      ...row
    }) => {
      // 成果を持たない掲示板の依頼。期日が取りやめの時刻になる（ADR-193）。
      const bare = !changes && !row.operations && !row.stages;
      return (
        changes
          ? reservedStates(changes, row.learning)
          : // 多段の予約の物品の段。届く時刻だけを待つ物品は arriving に出す。
            row.stages
            ? arrivingItems(row.operations ?? []).map(({ label, count }) => ({
                targetId: row.target_ids[0]!,
                text: label + (count ? `（${count}個）` : ""),
                kind: "item",
              }))
            : bare && reward
              ? [
                  {
                    targetId: row.target_ids[0]!,
                    text: row.text,
                    kind: "commission",
                    claimantId: row.claimant,
                  },
                ]
              : []
      ).map((state) => ({
        reservationId: id,
        ...state,
        ...(!bare && { dueAt: due.toISOString() }),
        // 多段の予約で、この段の後に続く段の数。先の段の中身は出さない（ADR-190）。
        ...(row.stages && { remainingStages: row.stages.length }),
        ...(reward && { reward: rewardView(reward) }),
        ...(premises.length && { premises }),
        ...(condition && {
          when: condition.text,
          whenCondition: condition.expression,
        }),
        // 材料は現地にいる人が provide で、要件の番号（index）を指定して出す。
        ...(requirements && {
          requirements: requirements.map((item, index) => ({ ...item, index })),
        }),
        ...((condition || requirements) && {
          expiresAt: new Date(
            +due + (bare ? 0 : conditionWaitMs),
          ).toISOString(),
        }),
      }));
    },
  );
// 時間をかける申請で、判定に成功した状態・技能と、それが置き換える関係（ends）の終了を予約へ取り分ける。
// 残りは申請時に確定する。
export function takeReservedStates(
  changes: Change,
  targets: readonly string[],
  ends: readonly string[],
) {
  const states = changes.edges.filter(
    (edge) =>
      (edge.role === "skill" ||
        (edge.kind === "status" &&
          edge.role === "content" &&
          targets.includes(edge.source))) &&
      changes.nodes.some((n) => n.id === edge.target && n.kind === "script"),
  );
  const scripts = new Set(states.map((edge) => edge.target));
  const stateIds = new Set(states.map((edge) => edge.id));
  const moved = (node: Change["nodes"][number]) =>
    scripts.has(node.id) ||
    (node.kind === "condition" && stateIds.has(node.stateId ?? ""));
  const conditions = new Set(
    changes.nodes.filter(moved).map((node) => node.id),
  );
  const edgeMoved = (edge: Change["edges"][number]) =>
    stateIds.has(edge.id) ||
    scripts.has(edge.source) ||
    scripts.has(edge.target) ||
    conditions.has(edge.source);
  const reserved: Change = {
    nodes: changes.nodes.filter(moved),
    revisions: [],
    edges: changes.edges.filter(edgeMoved),
    endEdges: changes.endEdges.filter((id) => ends.includes(id)),
  };
  changes.nodes = changes.nodes.filter((node) => !moved(node));
  changes.edges = changes.edges.filter((edge) => !edgeMoved(edge));
  changes.endEdges = changes.endEdges.filter((id) => !ends.includes(id));
  return reserved;
}
