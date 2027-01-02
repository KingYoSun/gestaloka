import { createHash } from "node:crypto";
import { ExecutionBudget } from "../execution-budget.js";
import { AccessError, reject } from "../http/access-error.js";
import { ModelCallInProgress } from "../llm/budget.js";
import { askBounded } from "../llm/checks.js";
import { canonical } from "../llm/prompt.js";
import { measuring, selection } from "../llm/selection.js";
import { derivedId } from "../world/model.js";
import type { BotPlay, CreationRoll, FactorField } from "./bot-play.js";
import { RuntimeStopped } from "./control.js";
import { historyLimit } from "./state-selection.js";

type Bot = Pick<BotPlay, "pool" | "construction">;

export type CreationAttempt = {
  scope: string;
  text: string;
  facts: [Record<string, unknown>, ...unknown[]];
  judgmentLighting?: string | undefined;
};

type FailedCreation = Pick<CreationRoll, "setting" | "roll"> & {
  textKey: string;
  recordedAt: string;
  text: string;
  factors: Partial<Pick<CreationRoll, FactorField>> | null;
  facts: unknown[];
};

export const askDecision: typeof askBounded = (model, ...args) =>
  selection.getStore() ? askBounded(model, ...args) : model.decide(...args);

// プレイヤーの照合を続けられないときは、別の試みとみなして抽選し直さない。
export function repeatUnavailable(error: unknown) {
  if (!selection.getStore()) return;
  if (
    error instanceof AccessError ||
    error instanceof ModelCallInProgress ||
    error instanceof RuntimeStopped
  )
    throw error;
  reject(
    "JUDGMENT_UNAVAILABLE",
    "前回との違いを照合できませんでした。抽選せず、SPも消費していません。",
  );
}

// 失敗した申請の文のうち、今回の文と同じ試みの出し直しだと判断モデルが答えたものの位置。
// judgment は前回の判定で成否を左右した条件で、手段や作用箇所を変えてそれが変わるなら別の試みとする。
// 未設定・低い確率では出し直しとみなさない。選択式で照合に失敗したら再抽選を止める。
async function sameAttempt(
  bot: Bot,
  requestId: string,
  role: string,
  failed: { text: string; judgment?: string[] }[],
  current: string,
) {
  const model = bot.construction.agent.model;
  if (measuring() || !model.decision || !failed.length) return undefined;
  // 番号だけの配列では、別の行と取り違えるモデルがある。質問と同じ名前を付けて渡す。
  const state = {
      failed: Object.fromEntries(failed.map((row, i) => [`f${i}`, row])),
      current,
    },
    answers = await askDecision(
      model,
      derivedId(`${requestId}:repeat:${JSON.stringify(state)}`),
      role,
      state,
      Object.fromEntries(
        failed.map((_, i) => [
          `f${i}`,
          {
            instructions: `current は、failed.f${i}.text と同じ試みを出し直したものか。同じ対象に同じ結果を得ようとしていれば、言い回し・言語・細部・規模・根拠の説明が違っても同じ試みとする。failed.f${i}.judgment があれば、それは前回の判定で成否や失敗時の危険を左右した条件である。current が手段・道具・作用する部位や場所を変えて、その条件を変えているなら別の試みとする。根拠や経験を説明し直す・書き足すこと、その条件に関わらない道具や細部を足すことでは、条件は変わらない。`,
            criteria: {
              true: "同じ対象に同じ結果を、前回の判定の条件を変えずに得ようとする出し直し",
              false:
                "対象か得ようとする結果が異なる、または手段・作用箇所を変えて前回の判定の条件を変えた別の試み",
            },
          },
        ]),
      ),
    ).catch(repeatUnavailable);
  const index = failed.findIndex(
    (_, i) => (answers?.[`f${i}`] ?? 0) >= model.decision!.repeatThreshold,
  );
  return index < 0 ? undefined : index;
}

export async function repeatedCreation(
  bot: Bot,
  world: string,
  actor: string,
  requestId: string,
  attempt: CreationAttempt,
  factorField: FactorField,
  reservedCalls: number,
  checkLighting: () => Promise<number | null | undefined>,
): Promise<CreationRoll | null | undefined> {
  const { scope, text, facts, judgmentLighting } = attempt;
  const key = createHash("sha256").update(text).digest("hex");
  const values = [world, actor, scope];
  const model = bot.construction.agent.model;
  const find = async (key: string) =>
    (
      await bot.pool.query<FailedCreation>(
        `SELECT text,facts,setting,roll,factors,text_key AS "textKey",
                  recorded_at::text AS "recordedAt" FROM bot_creation_failure
           WHERE world_id=$1 AND actor_id=$2 AND scope=$3 AND text_key=$4`,
        [...values, key],
      )
    ).rows[0];
  let previous = await find(key);
  let after: Set<string> | undefined;
  const matchesFacts = (failure: Pick<FailedCreation, "facts">) => {
    // 旧形式の抽選IDは比較しない。失敗や出目を含む旧資料なら判定をやり直す。
    const before = new Set<string>();
    const [contextFact, ...otherFacts] = failure.facts;
    const comparable = { ...(contextFact as Record<string, unknown>) };
    delete comparable.judgmentLighting;
    before.add(canonical(comparable));
    for (const fact of otherFacts) {
      before.add(
        canonical(
          fact && typeof fact === "object" && "recentAttempts" in fact
            ? { recentAttempts: fact.recentAttempts }
            : fact,
        ),
      );
    }
    after ??= new Set(facts.map(canonical));
    return (
      before.size === after.size && [...after].every((fact) => before.has(fact))
    );
  };
  if (!previous && model.decision) {
    const { rows } = await bot.pool.query<
      Pick<FailedCreation, "facts" | "text" | "setting"> & {
        text_key: string;
      }
    >(
      `SELECT text,text_key,facts,setting FROM bot_creation_failure
         WHERE world_id=$1 AND actor_id=$2 AND scope=$3
         ORDER BY recorded_at DESC LIMIT ${historyLimit}`,
      values,
    );
    // 候補が残るときは全件を元の順で照合し、モデルが最初に選んだ失敗を再確認する。
    if (!rows.some(matchesFacts)) return;
    const index = await ExecutionBudget.withCallReserve(reservedCalls, () =>
      sameAttempt(
        bot,
        requestId,
        "world-creation-repeat",
        rows.map(
          ({ text, setting: { thresholdBasis, fumble, observation } }) => ({
            text,
            judgment: [
              thresholdBasis,
              fumble?.thresholdBasis,
              observation,
            ].filter((basis): basis is string => !!basis),
          }),
        ),
        text,
      ),
    );
    if (index !== undefined) previous = await find(rows[index]!.text_key);
  }
  if (!previous || !matchesFacts(previous)) return;
  const saved = previous.facts[0] as { judgmentLighting?: unknown };
  if (
    judgmentLighting !== undefined &&
    typeof saved?.judgmentLighting === "string" &&
    saved.judgmentLighting !== judgmentLighting
  ) {
    const score = await checkLighting();
    if (score === undefined) return null;
    if (score !== null) {
      if (score < 0.8) return;
      await bot.pool.query(
        `UPDATE bot_creation_failure
           SET facts=jsonb_set(facts,'{0,judgmentLighting}',to_jsonb($5::text),false)
           WHERE world_id=$1 AND actor_id=$2 AND scope=$3 AND text_key=$4
             AND facts->0->>'judgmentLighting'=$6 AND recorded_at=$7::timestamptz`,
        [
          ...values,
          previous.textKey,
          judgmentLighting,
          saved.judgmentLighting,
          previous.recordedAt,
        ],
      );
    }
  }
  const factors = previous.factors?.[factorField];
  return {
    setting: previous.setting,
    roll: previous.roll,
    success: false,
    repeated: true,
    ...(factors ? { [factorField]: factors } : {}),
  };
}
