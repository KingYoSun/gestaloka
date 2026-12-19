import { z } from "zod";

// 世界ごとに公開を許す範囲。既存世界では承認するまで拡張は有効にならない。
export const LawScope = z.enum([
  "generate",
  "learn",
  "increase-count",
  "state",
  "observe",
  "explore",
  "oppose",
  "seize",
  "demand",
  "change",
]);
const integer = z.number().int().safe();
export const WorldLaws = z.strictObject({
  baseAdjustment: integer.default(0).describe("世界の判定の基本値への補正"),
  scopes: z.array(LawScope).default([]).describe("拡張の公開を許可する行動"),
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
