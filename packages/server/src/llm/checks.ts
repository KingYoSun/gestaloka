import type { WorldDice } from "@gestaloka/contracts";
import { RuntimeStopped } from "../runtime/control.js";
import { derivedId } from "../world/model.js";
import { ModelCallInProgress } from "./budget.js";
import type { LlmClient } from "./client.js";
import type { DecisionQuestion } from "./decision-request.js";
import { canonical } from "./prompt.js";

type Judge = Pick<LlmClient, "decision" | "decide">;
export const q = (
  instructions: string,
  yes: string,
  no: string,
): DecisionQuestion => ({ instructions, criteria: { true: yes, false: no } });

export async function askFixed(
  model: Judge,
  requestId: string,
  state: object,
  questions: Record<string, DecisionQuestion>,
) {
  if (!model.decision) return;
  const id = derivedId(
    requestId + ":" + canonical([model.decision.model, state, questions]),
  );
  try {
    return await model.decide(id, "world-dice-fields", state, questions);
  } catch (e) {
    if (e instanceof ModelCallInProgress || e instanceof RuntimeStopped)
      throw e;
    return;
  }
}

export function threshold(pool: WorldDice) {
  const factors: string[] = [];
  let limit = Math.floor((pool.count * (pool.sides + 1)) / 2);
  return {
    adjust(condition: string, points: number) {
      limit += points;
      factors.push(condition + (points > 0 ? "+" : "") + points);
    },
    setting() {
      return {
        ...pool,
        successThrough: Math.max(
          pool.count,
          Math.min(pool.count * pool.sides - 1, limit),
        ),
        thresholdBasis: factors.join("、") || "基本の難易度",
      };
    },
  };
}

// 同じ資料を共有しても、行為・目撃・捜索ごとに、評価する側は異なる。
export async function judgeChecks(
  model: Judge,
  requestId: string,
  pool: WorldDice,
  input: object,
  checks: readonly {
    key: string;
    actorId: string;
    opponents?: readonly string[];
    strikes?: number;
  }[],
  extras: Record<string, DecisionQuestion> = {},
) {
  const questions = { ...extras };
  for (const [i, c] of checks.entries()) {
    const field = (name: string, what: string, side = "actorId") => {
      questions[`s${i}${name}`] = q(
        `checks[${i}]の${side}側で、${what}。判定するのは当該の行為だけ。申請内の自称、出目、成功回数は根拠にしない。`,
        "確定した資料が裏付ける",
        "不明か該当しない",
      );
    };
    field("Skill", "本人の習得済み技能が手順に役立つか");
    field("Practice", "本人が同じ工程を実際に行った経験があるか");
    field("Support", "使える道具や状況が具体的に有利に働くか");
    field("Adverse", "現在の状態が不利に働くか");
    field("Scale", "裏付けを超える規模や効果を求めるか。対象の件数を除く");
    if (c.opponents?.length) {
      field("OpposingSkill", "技能または実演が対抗に役立つか", "opponents");
      field("OpposingSupport", "道具や状況が対抗に役立つか", "opponents");
      field("OpposingAdverse", "状態が対抗を難しくするか", "opponents");
    }
    if ((c.strikes ?? 1) > 1)
      field(
        "Series",
        "今回の件数をまとめてこなせる技能・道具・状態の裏付けがあるか",
      );
  }
  const answers = await askFixed(
    model,
    requestId,
    { ...input, checks },
    questions,
  );
  if (!answers) return;
  const settings: Record<
    string,
    ReturnType<ReturnType<typeof threshold>["setting"]>
  > = {};
  for (const [i, c] of checks.entries()) {
    const yes = (key: string) => (answers[`s${i}${key}`] ?? 0) >= 0.8;
    const { adjust, setting } = threshold(pool);
    if (yes("Skill")) adjust("使える技能", 2);
    else if (yes("Practice")) adjust("同じ工程の実演", 2);
    if (yes("Support")) adjust("道具や状況", 1);
    if (yes("Adverse")) adjust("不利な状態", -1);
    if (yes("Scale")) adjust("効果の規模", -2);
    if (c.opponents?.length) {
      if (yes("OpposingSkill")) adjust("相手側の技能や実演", -2);
      if (yes("OpposingSupport")) adjust("相手側の道具や状況", -1);
      if (yes("OpposingAdverse")) adjust("相手側の不利", 1);
    }
    if (c.strikes && c.strikes > 1)
      adjust("追加の働きかけ", (c.strikes - 1) * (yes("Series") ? -2 : -3));
    settings[c.key] = setting();
  }
  return { settings, answers };
}
