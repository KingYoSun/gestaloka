import type {
  WorldDice,
  ConditionExpression,
  ReservationStage,
} from "@gestaloka/contracts";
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

export type ReservationCheck = {
  waitMinutes?: number | undefined;
  when?: string | undefined;
  whenCondition?: ConditionExpression | undefined;
  stages?: ReservationStage[] | undefined;
  requirements?: readonly object[] | undefined;
  growth?: object | undefined;
  advances?: readonly object[] | undefined;
};

// 立てる予約の内容と、今回の行為が進める要件は、行為自体の判定と同時に尋ねる。
export function reservationQuestions(
  plan?: ReservationCheck,
): Record<string, DecisionQuestion> {
  if (!plan) return {};
  const questions: Record<string, DecisionQuestion> = {};
  if (plan.waitMinutes || plan.when || plan.requirements || plan.growth)
    questions.reservationConflict = q(
      "予約の条件文whenと式whenCondition、各段のwhen.textとexpressionで意味が食い違うか。時間、品・行動の要件と成果に、試みと矛盾する変更や過剰な利益があるか。成長では始める行動を二重に数えない。今の可否と難易度は開始の行動だけで判断し、将来そろえる条件や納品物が今ないことだけでは不利にしない。待ち時間・段数の優遇はサーバーで処理する。",
      "条件文と式に食い違いがあるか、要件や段ごとの成果が対象・行為・規模に合わない",
      "指定された条件と成果だけが成立し、手順と対応している",
    );
  for (const i of plan.advances?.keys() ?? [])
    questions["advance" + i] = q(
      `今回の行為が成功すればadvances[${i}]のreservationとlabelにある行動を実際に1回行ったことになるか。時刻や頻度の表現は除く。進めたいという主張や番号だけは根拠にしない。`,
      "必要な行為を実際に行う",
      "要件と異なるか、回数を数えるための申告だけ",
    );
  return questions;
}

export function reservationResult(
  plan: ReservationCheck | undefined,
  answers: Record<string, number>,
) {
  if (!plan) return {};
  const unknown = {
    reason: "JUDGMENT_UNAVAILABLE" as const,
    message:
      "予約の条件や行動の対応を照合できませんでした。Jevの設定と申請内容を確認してください。",
  };
  if (plan.waitMinutes || plan.when || plan.requirements || plan.growth) {
    const conflict = answers.reservationConflict;
    if (conflict === undefined || (conflict > 0.2 && conflict < 0.8))
      return unknown;
    if (conflict >= 0.8)
      return {
        reason: "CONDITION_UNRESOLVED" as const,
        message:
          "予約の条件と式、行動・材料の要件、各段の成果を申請の内容に合わせてください。",
      };
  }
  if (!plan.advances?.length) return {};
  let best: number | null = null,
    score = 0;
  for (const i of plan.advances.keys()) {
    const fit = answers["advance" + i];
    if (fit === undefined || (fit > 0.2 && fit < 0.8)) return unknown;
    if (fit >= 0.8 && fit > score) {
      best = i + 1;
      score = fit;
    }
  }
  return {
    advances: best,
    advancesBasis: best
      ? "今回の行動と要件が一致しました。"
      : "今回の行動と一致する要件がありません。",
  };
}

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
