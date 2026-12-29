import type { BelongingOp } from "@gestaloka/contracts";
import { selection } from "../llm/selection.js";
import type { WorldContext } from "../world/store.js";
import { skillDefinition } from "./choice-actions.js";

// 選択式の二段階で習得する技能。段の成果は「名前：本文」の1文なので、分けた形を別に持つ（#1751）。
export type StagedLearning = { name?: string; text: string };

const latest = Number.MAX_SAFE_INTEGER;
const sameSkillText = (skill: string, text: string) =>
  skillDefinition(skill) === skillDefinition(text);

// 選択式で申請した習得案の、技能の名前と本文。「今すぐ」でも二段階でも返す。直接の申請とNPCの段取りでは返さない。
export const stagedLearning = (
  operations: readonly BelongingOp[] | undefined,
): StagedLearning | undefined => {
  const op = operations?.[0];
  return selection.getStore()?.template === "learn" && op?.type === "learn"
    ? { ...(op.name && { name: op.name }), text: op.text }
    : undefined;
};
// 同じ本文の技能を今習得しているか。比べ方は選択式の受付にそろえる。技能枠は世界ごとの設定なので、件数では打ち切らない。
export async function hasLearned(
  context: WorldContext,
  actor: string,
  text: string,
) {
  const skills = await context.relations(actor, "has", "out", latest, latest, {
    role: "skill",
    limit: latest,
  });
  const nodes = await context.nodes(skills.map((edge) => edge.target));
  return [...nodes.values()].some((node) => sameSkillText(node.text, text));
}

// 予約と保存待ちの計画も、習得済みの技能と同じ形で本文を比べる。
export const learningSame = (
  learning: StagedLearning | null | undefined,
  rows: { skill: string | null }[],
) =>
  !!learning &&
  rows.some(
    ({ skill }) => skill !== null && sameSkillText(skill, learning.text),
  );
