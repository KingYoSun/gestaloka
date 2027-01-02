import { AsyncLocalStorage } from "node:async_hooks";
import { reject } from "../http/access-error.js";
import {
  askFixed,
  unavailableReview,
  judgeChecks as decideChecks,
  q,
} from "../llm/checks.js";
import { strictReviewPrompt } from "../llm/dice-instructions.js";
import { canonical } from "../llm/prompt.js";
import { explain } from "../llm/selection.js";
import type { Dependency } from "../world/store.js";
import type { DrawOutcome } from "./bot-play.js";
import type { LawUse } from "./law-application.js";
import type { ReservationTrace } from "./reservation-trace.js";

// 「決める」段階が、どの申請のために出目を振っているか。
type CheckDecision = NonNullable<Awaited<ReturnType<typeof decideChecks>>>;
export type Checkpoint = {
  dependencies?: Dependency[];
  checks?: Record<string, CheckDecision>;
  trace?: ReservationTrace;
};
export const decidingRequest = new AsyncLocalStorage<{
  checks?: Record<string, CheckDecision>;
  pending?:
    | {
        rolls: unknown[] | null;
        checkpoint: Checkpoint | null;
        draw: DrawOutcome | null;
      }
    | undefined;
  id: string;
  extension?: LawUse | undefined;
  strict?: boolean;
  // 予約の候補（received）と、この判定で照合した結果まで含めた記録（ADR-243）。
  evidence?: {
    received?: ReservationTrace | undefined;
    trace?: ReservationTrace | undefined;
  };
}>();
// 抽選を保存してから計画が揃うまでの間だけ、照合結果を出目と同じ取引に残す。
export async function judgeChecks(...args: Parameters<typeof decideChecks>) {
  const current = decidingRequest.getStore();
  if (!current?.checks) return decideChecks(...args);
  const key = canonical([args[1], args[4].map((c) => [c.key, c.actorId])]);
  const saved = current.pending?.checkpoint?.checks?.[key];
  if (saved) return saved;
  const result = await decideChecks(...args);
  if (result) current.checks[key] = result;
  return result;
}
// 認めたときは確度を返す。threshold を0.2にすると、合わないと言い切れるときだけ断る（ADR-233）。
export async function reviewProposal(
  model: Parameters<typeof askFixed>[0],
  requestId: string,
  facts: object,
  valid: ReturnType<typeof q>,
  threshold = 0.8,
) {
  const strict = decidingRequest.getStore()?.strict;
  const answers = await askFixed(model, requestId, facts, {
    valid,
    ...(strict && {
      strict: q(
        strictReviewPrompt + " この申請に独立した裏付けがあるか。",
        "確定した記録だけから必要な裏付けを確認できる",
        "不足するか、申請者の主張に依存している",
      ),
    }),
  });
  if ((answers?.valid ?? 1) <= 0.2 || (strict && (answers?.strict ?? 1) <= 0.2))
    return false;
  if (
    (answers?.valid ?? 0) >= threshold &&
    (!strict || (answers?.strict ?? 0) >= 0.8)
  )
    return answers!.valid!;
  reject(
    "JUDGMENT_UNAVAILABLE",
    (answers?.valid === undefined
      ? unavailableReview
      : explain(
          false,
          "選んだ対象と作用の根拠",
          "今回の提案を裏付ける記録か、具体的な手順を添えてください。",
          ["target", "item", "npc", "subject", "means", "title", "property"],
        )) + "SPは消費していません。",
  );
}
