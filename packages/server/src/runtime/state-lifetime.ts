import type {
  ConditionExpression,
  WorldEdge,
  WorldNode,
} from "@gestaloka/contracts";
import { visibleTo } from "../world/belongings.js";
import type { WorldContext } from "../world/store.js";

export const latest = Number.MAX_SAFE_INTEGER;

// 記録の時刻を、読む人やモデルが時差を取り違えないよう、日本時間と明記した文にする。
export const japanTime = (at: string | number) =>
  new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) +
  "（日本時間）";
// 時刻を、日本時間の差（+09:00）を付けたISO形式にする。
export const japanIso = (at: Date) =>
  new Date(+at + 9 * 3_600_000).toISOString().slice(0, 19) + "+09:00";
// 期限だけで終わる状態の lifetime は、この文と一致する。
export const deadlineText = (until: number | undefined) =>
  until === undefined ? "" : japanTime(until) + "まで続く";
type Reader = {
  node: (id: string) => Promise<WorldNode | undefined>;
  edge: (id: string) => Promise<WorldEdge | undefined>;
  // 読む相手に名前を出してよい人物。
  named: (id: string) => boolean;
  viewer?: string | undefined;
};

// 継続条件の式を、「間」に続く文にする。
async function conditionText(
  expression: ConditionExpression,
  reader: Reader,
): Promise<string> {
  const person = async (id: string | undefined) =>
    (id && reader.named(id) && (await reader.node(id))?.text) || "相手";
  if ("all" in expression || "any" in expression) {
    const all = "all" in expression;
    const parts = await Promise.all(
      (all ? expression.all : expression.any).map(async (child) => {
        const text = await conditionText(child, reader);
        return "all" in child || "any" in child ? "（" + text + "）" : text;
      }),
    );
    return parts.join(all ? "、かつ" : "、または");
  }
  if ("not" in expression)
    return "「" + (await conditionText(expression.not, reader)) + "」ではない";
  if ("eq" in expression) {
    const located = expression.eq.filter((v) => v.endsWith(".directPlaceId"));
    const who = await Promise.all(located.map((v) => person(v.split(".")[0])));
    const place = expression.eq.find((v) => !located.includes(v));
    return place
      ? who.join("と") + "が" + (await reader.node(place))?.text + "にいる"
      : who.join("と") + "が同じ場所にいる";
  }
  const edge =
    (expression.id && (await reader.edge(expression.id))) || expression;
  if (edge.kind === "effect") return "この状態を起こした作用が続いている";
  // 呼称で指す相手は、まだ記録にないことがある。
  if ("named" in edge && edge.named) {
    const anchor = await person(edge.source ?? edge.target);
    return edge.kind === "has" && edge.source
      ? anchor + "が「" + edge.named + "」と呼べる物を持っている"
      : anchor + "に「" + edge.named + "」を含む記録がある";
  }
  const target = edge.target ? await reader.node(edge.target) : undefined;
  const readable =
    !!edge.source &&
    reader.named(edge.source) &&
    (edge.source === reader.viewer ||
      visibleTo(target, reader.viewer ?? "", true));
  if (edge.kind === "has")
    return (
      (await person(edge.source)) +
      "が" +
      (readable && target ? "「" + target.text + "」" : "決まった物") +
      "を持っている"
    );
  if (edge.kind === "status" && readable && target?.kind === "script")
    return (
      (await person(edge.source)) + "の状態「" + target.text + "」が続いている"
    );
  return "前提になった記録が続いている";
}

// 状態が自動で終わる期限・残り手番・継続条件。どれもなければ空文字。
async function lifetime(
  edge: WorldEdge,
  turns: number | undefined,
  condition: ConditionExpression | undefined,
  reader: Reader,
) {
  return [
    deadlineText(edge.period.until),
    turns ? "本人の手番であと" + turns + "回続く" : "",
    condition ? (await conditionText(condition, reader)) + "間だけ続く" : "",
  ]
    .filter(Boolean)
    .join("。");
}

// 確定した差分で発生した状態。届く相手が複数いるので、名前は本人だけを出す。
export function startedLifetime(
  context: WorldContext,
  changes: { nodes: WorldNode[]; edges: WorldEdge[] },
  edge: WorldEdge,
) {
  const condition = changes.nodes.find(
    (node) => node.kind === "condition" && node.stateId === edge.id,
  );
  return lifetime(
    edge,
    edge.turns,
    condition?.kind === "condition" ? condition.expression : undefined,
    {
      node: async (id) =>
        changes.nodes.find((node) => node.id === id) ?? context.node(id),
      edge: async (id) =>
        changes.edges.find((edge) => edge.id === id) ?? context.edge(id),
      named: (id) => id === edge.source,
    },
  );
}

// 現在の状態を読む人へ、状態の関係IDごとに出す。
export async function stateLifetimes(
  context: WorldContext,
  edges: readonly WorldEdge[],
  viewer: string,
  remaining: ReadonlyMap<string, number>,
  at: number,
) {
  const required = await context.outgoingRelations(
    edges.map((edge) => edge.target),
    "required",
    at,
    latest,
  );
  const conditions = await context.nodes(
    [...required.values()].flat().map((edge) => edge.target),
  );
  return new Map(
    await Promise.all(
      edges.map(async (edge) => {
        const condition = [...conditions.values()].find(
          (node) => node.kind === "condition" && node.stateId === edge.id,
        );
        // 隠れて作用した相手の名前は、その出来事を見た人にだけ出す。
        const witnessed =
          condition &&
          (
            await Promise.all(
              (await context.relations(edge.target, "status", "out", latest))
                .filter((about) => about.role === "about")
                .map((about) =>
                  context.relations(about.target, "see", "in", latest),
                ),
            )
          )
            .flat()
            .some((see) => see.source === viewer);
        return [
          edge.id,
          await lifetime(
            edge,
            remaining.get(edge.id) ?? edge.turns,
            condition?.kind === "condition" ? condition.expression : undefined,
            {
              node: (id) => context.node(id),
              edge: (id) => context.edge(id),
              named: (id) => !!witnessed || id === viewer || id === edge.source,
              viewer,
            },
          ),
        ] as const;
      }),
    ),
  );
}
