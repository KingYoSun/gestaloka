import type { NpcTaskRow } from "./npc-orchestrator.js";
import { japanTime } from "./state-lifetime.js";

export type OrderProductionEvidence = {
  dueAt?: string;
  result?: unknown;
};

const failureReason = (result: unknown) => {
  if (result && typeof result === "object" && "outcome" in result) {
    const outcome = result.outcome;
    if (outcome && typeof outcome === "object" && "reason" in outcome)
      return outcome.reason;
  }
};

export function orderProductionStatus(
  label: string,
  production: NonNullable<
    NonNullable<NpcTaskRow["order_record"]>["production"]
  >,
  evidence?: OrderProductionEvidence,
) {
  if (production.itemId)
    return `「${label}」は用意済みです。注文主の受領はまだ確認されていません。`;
  if (production.outcome === "pending") {
    if (!evidence?.dueAt)
      return `「${label}」はまだ届けられません。到着時刻の確定記録はありません。`;
    return `「${label}」は手配済みで、到着を待っています。到着予約は${japanTime(evidence.dueAt)}です。`;
  }
  if (production.outcome === "failed")
    return failureReason(evidence?.result) === "MATERIAL_ID_REQUIRED"
      ? `「${label}」の用意は成立していません。再試行には、使う材料とその物品IDの指定が必要です。`
      : `「${label}」を用意する今回の操作は成立していません。到着を待つ段階には進んでいません。`;
  return `「${label}」を用意しようとしましたが、現物は確認できていません。`;
}
