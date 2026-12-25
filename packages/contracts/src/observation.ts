import { z } from "zod";

/**
 * 保存せずに毎回読み直す管理照会の共通部分。
 * completeness は読み取りが終わったかだけを示す。complete でも、項目の判定は unknown になり得る。
 */
export const MissingReason = z
  .enum(["not-recorded", "removed", "read-failed", "truncated", "changing"])
  .describe(
    "not-recorded=記録する前の版か記録されない経路、removed=処理の終了や保持期間で消えた、read-failed=読み取りに失敗した、truncated=今回の照会が上限で打ち切った、changing=処理中か読み取り中に変わった",
  );
export const Observation = z
  .object({
    observedAt: z.iso.datetime(),
    completeness: z.enum(["complete", "partial", "unavailable"]),
    missing: z.array(
      z.object({ item: z.string(), reason: MissingReason }).strict(),
    ),
  })
  .strict();
export const Verdict = z.enum([
  "match",
  "mismatch",
  "not-applicable",
  "unknown",
]);
