import { z } from "zod";

// 世界ごとに公開を許す範囲。既存世界では承認するまで拡張は有効にならない。
const scope = z.enum([
  "generate",
  "learn",
  "increase-count",
  "state",
  "observe",
  "explore",
  "oppose",
  "seize",
  "demand",
]);
const integer = z.number().int().safe();
const description = z.string().trim().min(1);
export const WorldLaws = z.strictObject({
  baseAdjustment: integer.default(0).describe("世界の判定の基本値への補正"),
  scopes: z.array(scope).default([]).describe("拡張の公開を許可する行動"),
  maxAdjustment: integer
    .nonnegative()
    .default(0)
    .describe("拡張の補正の絶対値の上限"),
  maxOutput: integer
    .nonnegative()
    .default(0)
    .describe("拡張が認められる1案の成果数の上限"),
});
export type WorldLaws = z.infer<typeof WorldLaws>;

export const ExtensionLaw = z.strictObject({
  name: description,
  scope,
  condition: description.describe(
    "この仕組みが使える条件。Jevが今回の手順と根拠を照合する",
  ),
  outcome: description.describe("この条件で認める成果や変化の範囲"),
  adjustment: integer.describe(
    "成功上限に加える補正。基礎法則で出目の範囲に収める",
  ),
  maxOutput: integer.positive().describe("1案で認める成果数"),
  requireSkill: z.boolean().optional(),
  requireMaterial: z.boolean().optional(),
  minMinutes: integer
    .positive()
    .optional()
    .describe("申請に必要な最小所要時間（実時間の分）"),
});
export type ExtensionLaw = z.infer<typeof ExtensionLaw>;
