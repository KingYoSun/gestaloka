import { z } from "zod";
import {
  CommandRestrictions,
  ConditionExpression,
  ItemUse,
  gmStateMinutes,
} from "@gestaloka/contracts";

// GMが返す成功時の影響は、データモデルの4種類の操作だけで表す（ADR-114）。
// 状態が自然に続く実時間（分）。省いた状態は、終了を申請するまで続く。
export const StateText = {
  text: z.string().trim().min(1),
  minutes: z.number().int().positive().max(5256000).optional(),
  commandRestrictions: CommandRestrictions.optional(),
  // この状態が解除される条件。本人と相手が読んで次の行動を選ぶ。
  release: z.string().trim().min(1).optional(),
};
export const stateUntil = (at: number, minutes: number) =>
  at + gmStateMinutes(minutes) * 60000;
// GMは使い切りをnullで明示する。保存時は従来どおり呼称だけを残す。
export const GmItemUse = ItemUse.extend({
  leaves: ItemUse.shape.leaves.unwrap().nullable(),
}).transform<ItemUse>(({ leaves, ...use }) =>
  leaves === null ? use : { ...use, leaves },
);
export const GmOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("end"),
    id: z.uuid(),
    when: z.enum(["used", "success"]).optional(),
  }),
  z.strictObject({
    op: z.literal("describe"),
    target: z.uuid(),
    ...StateText,
    // 判定で使って変わる品に足す状態は、状態の使い切りと同じ条件で確定する（ADR-203）。
    when: z.enum(["used", "success"]).optional(),
    while: ConditionExpression.optional(),
    mark: z.enum(["location", "route", "place-series", "part-of"]).optional(),
    about: z.array(z.uuid()).optional(),
  }),
  z.strictObject({
    op: z.literal("create"),
    holder: z.uuid(),
    label: z.string().trim().min(1).max(400),
    count: z.number().int().positive().safe(),
  }),
  z.strictObject({
    op: z.literal("revise"),
    id: z.uuid(),
    text: StateText.text.optional(),
    // 申請者の状態案に付ける期限と解除の条件。
    minutes: StateText.minutes,
    release: StateText.release,
    count: z.number().int().nonnegative().safe().optional(),
    limitSlots: z.number().int().positive().safe().optional(),
    summons: z.string().trim().min(1).optional(),
    carrySlots: z.number().int().nonnegative().safe().optional(),
    // 残る品の判断が抜けた効果は保存せず、初回消費で判定する。
    use: GmItemUse.or(ItemUse.transform(() => undefined)).optional(),
  }),
]);
export type GmOp = z.infer<typeof GmOp>;
// 保存する操作。現物を減らす操作には、呼称と減る個数をサーバーが添える。
// 消費しても手元に残る品があれば、その呼称（leaves）も添える（ADR-177）。
export type SavedOp = GmOp & { label?: string; used?: number; leaves?: string };
type Describe = Extract<SavedOp, { op: "describe" }>;

export const opsPrompt =
  '成功したときに確定する変更は、ダイス設定のopsに操作の配列で返す。使える操作は4種類だけ: {op:"end",id}は関係を終える、{op:"describe",target,text}は存在に記述を付ける、{op:"create",holder,label,count}は存在を作る、{op:"revise",id,...}はノードを改訂する。IDは入力にあるものをそのまま使う。以下で求められた操作だけを返し、該当がなければ空配列。';

export type Item = { id: string; label: string; count?: number | undefined };
// その判定でGMが触れてよい対象。判定の資料として渡したIDから作る。
export type OpScope = {
  // 判定で使うと変わる記録。当事者と、その持つ品に属する資料から作る（ADR-203）。
  // 状態の関係は終え、品には使った後の状態を足す。
  aids?: readonly string[];
  // 終えてよい状態の関係。
  states?: readonly string[];
  // 使い切る・減らしてよい現物と、資料に示した個数。
  items?: readonly Item[];
  // 終えてよい本人の技能。
  skills?: readonly string[];
  // 状態を付けてよい存在。
  subjects?: readonly string[];
  // 記述を原文の抜き出しに限る対象。
  excerpt?: { target: string; source: string };
  // 所在を変えてよい存在と、行き先の候補（IDと呼称）。
  locate?: { subjects: readonly string[]; places: ReadonlyMap<string, string> };
  // 探索で作る場所、接続元、道でつなげる既知の場所。
  explore?: {
    place: string;
    from: string;
    neighbors: readonly string[];
    remaining: number;
  };
  // 物を持たせてよい存在。
  holders?: readonly string[];
  // 本文を改訂してよいノード。
  texts?: readonly string[];
  // 召喚石にしてよい物品。消費したときの効果と身に付けたときの枠数も、この物品にだけ付けられる。
  summonable?: readonly string[];
  // 枠数を決める保管先。
  storages?: readonly string[];
};

// 判定で決まった使い切りを残したまま、申請の操作を加える。
export const withOps = <T extends { ops?: SavedOp[] | undefined }>(
  setting: T,
  ops: readonly SavedOp[],
): T =>
  ops.length ? { ...setting, ops: [...ops, ...(setting.ops ?? [])] } : setting;

// 現物を使い切る操作と、個数を減らす操作。個数のある現物は、使い切るときも減る個数を添える。
export function consumeOp(item: Item, used?: number, leaves?: string): SavedOp {
  return {
    ...(item.count === undefined || used === undefined || used >= item.count
      ? {
          op: "end",
          id: item.id,
          label: item.label,
          ...(item.count === undefined ? {} : { used: item.count }),
        }
      : {
          op: "revise",
          id: item.id,
          count: item.count - used,
          used,
          label: item.label,
        }),
    ...(leaves ? { leaves } : {}),
  };
}
// 保存済みの判定から、現物を減らす操作に必要な項目だけを読む。
export const ConsumptionOp = z.object({
  op: z.string().optional(),
  id: z.string().optional(),
  label: z.string().optional(),
  used: z.number().optional(),
  count: z.number().optional(),
  leaves: z.string().optional(),
});
export type ConsumptionOp = z.infer<typeof ConsumptionOp>;

// 操作のうち現物を減らすものを、物品と減る個数の一覧にする。
export function consumed(ops: readonly ConsumptionOp[] | undefined) {
  return (ops ?? []).flatMap((op) =>
    !op.id || op.label === undefined || (op.op !== "end" && op.op !== "revise")
      ? []
      : [
          {
            id: op.id,
            label: op.label,
            ...(op.used === undefined ? {} : { count: op.used }),
            ...(op.leaves ? { leaves: op.leaves } : {}),
          },
        ],
  );
}
// 確定と本人への通知で、同じ現物の使用数と最後に指定された残品を共有する。
export function consumptionByItem(ops: readonly ConsumptionOp[]) {
  const totals = new Map<string, ReturnType<typeof consumed>[number]>();
  for (const item of consumed(ops)) {
    const prior = totals.get(item.id);
    if (item.count !== undefined) item.count += prior?.count ?? 0;
    if (!item.leaves && prior?.leaves) item.leaves = prior.leaves;
    totals.set(item.id, item);
  }
  return [...totals.values()];
}
export function usedAids(
  ops: readonly SavedOp[] | undefined,
  success: boolean,
) {
  return (ops ?? []).flatMap((op) =>
    op.op === "end" && op.when && (success || op.when === "used")
      ? [op.id]
      : [],
  );
}
// 行為が外れても残す、使った品の変化。
export const usedStates = (ops: readonly SavedOp[] | undefined) =>
  (ops ?? []).filter(
    (op): op is Describe => op.op === "describe" && op.when === "used",
  );
// 判定で使うと変わる記録を、資料から決める。当事者と、資料に入ったその持ち物が対象で、
// 状態はrelationIdの付いた関係、品はそのIDで指す。判定の種類によらずこの決め方だけを使う。
export function usableRecords(
  materials: readonly unknown[],
  parties: readonly string[],
) {
  type Fact = {
    node?: { id?: unknown };
    states?: { relationId?: unknown }[];
    belongings?: { items?: { id?: unknown }[] };
  };
  const facts = materials.filter(
    (f): f is Fact => !!f && typeof f === "object" && "node" in f,
  );
  const owners = new Set<unknown>(parties);
  const items = facts.flatMap((f) =>
    owners.has(f.node?.id)
      ? (f.belongings?.items ?? []).flatMap(({ id }) =>
          typeof id === "string" ? [id] : [],
        )
      : [],
  );
  for (const id of items) owners.add(id);
  return [
    ...items,
    ...facts.flatMap((f) =>
      owners.has(f.node?.id)
        ? (f.states ?? []).flatMap(({ relationId }) =>
            typeof relationId === "string" ? [relationId] : [],
          )
        : [],
    ),
  ];
}
export const aidPrompt =
  '資料のうちrelationIdの付いた状態（短い状態判定ではsupportingStates）と、判定の当事者（行為者と行為を受ける側）が持つ品は、今回実際に補助として用い、状態・技能・品の説明の文面上それで使い切るか変わるものだけ、opsで変える。状態は{op:"end",id:その状態のrelationId,when:"used"}で終える。品の説明に書かれた効果は、{op:"describe",target:その品のID,text:使った後の品の様子,when:"used"}でその品に残す。textは、後からその品だけを調べた人が何が変わったかを読める文にする。成功が消費条件のものはwhen:"success"。出目の成否はサーバーが照合する。受ける側の補助は、行為が外れても使ったなら変える。node.idが持ち物の品のIDと同じ資料は、その品に今付いている状態で、品の説明より新しい。statesのreleaseは、その状態が解除される条件。継続する技能・状態、使わなかった補助、過去の経験は変えない。現在の資料にない補助は申請に書かれていても上限の根拠にしない。';
export const stateOps = (ops: readonly SavedOp[] | undefined) =>
  (ops ?? []).filter(
    (op): op is Describe => op.op === "describe" && op.mark === undefined,
  );

// GMの操作を、その判定で触れてよい対象に限る。対象でない操作は捨てる。
export function scopeOps(
  ops: readonly GmOp[] | undefined,
  scope: OpScope,
): SavedOp[] {
  const result: SavedOp[] = [];
  let remaining = scope.explore?.remaining ?? 0;
  const items = new Map(scope.items?.map((item) => [item.id, item])),
    touched = new Set<string>();
  const once = (key: string) => !touched.has(key) && !!touched.add(key);
  for (const op of ops ?? []) {
    if (op.op === "end") {
      if (op.when) {
        if (scope.aids?.includes(op.id) && once("end:" + op.id))
          result.push(op);
        continue;
      }
      const item = items.get(op.id);
      if (item && once("item:" + op.id)) result.push(consumeOp(item));
      else if (
        !item &&
        (scope.states?.includes(op.id) || scope.skills?.includes(op.id)) &&
        once("end:" + op.id)
      )
        result.push(op);
    } else if (op.op === "create") {
      if (scope.holders?.includes(op.holder)) result.push(op);
    } else if (op.op === "revise") {
      const item = items.get(op.id);
      if (item) {
        // 個数のない品への呼称だけの改訂は、使って残った品の呼称として読む（ADR-177）。
        const used =
          item.count !== undefined &&
          op.count !== undefined &&
          op.count < item.count
            ? item.count - op.count
            : undefined;
        if (
          (used !== undefined || (item.count === undefined && op.text)) &&
          once("item:" + op.id)
        )
          result.push(consumeOp(item, used, op.text));
        continue;
      }
      const revised = {
        ...(scope.texts?.includes(op.id)
          ? {
              ...(op.text !== undefined && { text: op.text }),
              ...(op.minutes !== undefined && { minutes: op.minutes }),
              ...(op.release !== undefined && { release: op.release }),
            }
          : {}),
        ...(op.summons !== undefined && scope.summonable?.includes(op.id)
          ? { summons: op.summons }
          : {}),
        ...(op.use !== undefined &&
        op.summons === undefined &&
        scope.summonable?.includes(op.id)
          ? { use: op.use }
          : {}),
        ...(op.carrySlots !== undefined && scope.summonable?.includes(op.id)
          ? { carrySlots: op.carrySlots }
          : {}),
        ...(op.limitSlots !== undefined && scope.storages?.includes(op.id)
          ? { limitSlots: op.limitSlots }
          : {}),
      };
      if (Object.keys(revised).length && once("revise:" + op.id))
        result.push({ op: "revise", id: op.id, ...revised });
    } else if (!op.mark && op.when) {
      // 使った品には、使った後の状態を1件だけ足す。条件のない記述は、これまでの対象にだけ残す。
      if (!scope.aids?.includes(op.target) || !once("used:" + op.target))
        continue;
      const state = { ...op };
      delete state.about;
      delete state.while;
      result.push(state);
    } else if (op.mark === "location") {
      const { subjects, places } = scope.locate ?? {};
      if (!places || !subjects?.includes(op.target)) continue;
      const about =
        op.about ??
        [...places].filter(([, label]) => label === op.text).map(([id]) => id);
      if (about.length > 1)
        throw new Error("同名の場所のうち移動先のIDをaboutに指定してください");
      if (about.some((id) => !places.has(id)))
        throw new Error("移動先はdestinationsのIDをaboutに指定してください");
      if (once("location:" + op.target))
        result.push({
          op: "describe",
          target: op.target,
          mark: "location",
          text: about[0] ? places.get(about[0])! : op.text,
          ...(about.length ? { about } : {}),
        });
    } else if (op.mark) {
      const explore = scope.explore;
      if (!explore || op.target !== explore.place) continue;
      if (op.mark === "place-series") {
        if (once("series"))
          result.push({
            op: "describe",
            target: op.target,
            mark: op.mark,
            text: op.text,
          });
      } else if (op.mark === "part-of") {
        if (once("description"))
          result.push({
            op: "describe",
            target: op.target,
            mark: op.mark,
            text: op.text,
            about: [explore.from],
          });
      } else {
        const [to] = op.about ?? [];
        if (
          to &&
          op.about!.length === 1 &&
          remaining > 0 &&
          explore.neighbors.includes(to) &&
          once("route:" + to)
        ) {
          remaining--;
          result.push({
            op: "describe",
            target: op.target,
            mark: op.mark,
            text: op.text,
            about: [to],
          });
        }
      }
    } else if (scope.explore?.place === op.target) {
      if (once("description"))
        result.push({ op: "describe", target: op.target, text: op.text });
    } else if (scope.subjects?.includes(op.target)) {
      const source =
        scope.excerpt?.target === op.target ? scope.excerpt.source : undefined;
      if (source !== undefined) {
        const offset = source.lastIndexOf(op.text);
        const rest = source.slice(offset + op.text.length).trimStart();
        if (
          offset < 0 ||
          (rest &&
            !/\p{Terminal_Punctuation}$/u.test(op.text) &&
            !/^\p{Terminal_Punctuation}/u.test(rest))
        )
          throw new SyntaxError(
            "変化後の状態を述べる箇所を、文末または句読点まで原文のまま抜き出してください",
          );
      }
      const state = { ...op };
      delete state.about;
      result.push(state);
    }
  }
  return result;
}
