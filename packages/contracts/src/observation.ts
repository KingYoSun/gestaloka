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

const receipted = z.enum(["present", "absent", "pending", "unavailable"]);
const count = z.number().int().nonnegative();
/** 世界と要求IDから、申請・予約・進捗・SP・報酬を照合した結果。人物・本文・品名は含めない。 */
export const PlayRequestReport = Observation.extend({
  worldId: z.uuid(),
  requestId: z.uuid(),
  request: z.object({
    command: z.string().nullable(),
    receivedAt: z.iso.datetime().nullable(),
    state: z
      .enum([
        "completed",
        "receiving",
        "cancelled",
        "conflict",
        "recovered",
        "unfinished",
      ])
      .describe(
        "receiving=相手の承認待ちで結果を保存した、conflict=記録の競合で確定しなかった、recovered=手番の終了後に確定結果だけを回収した、unfinished=結果をまだ保存していない",
      ),
    judgment: z
      .enum(["success", "failure", "none", "unknown"])
      .describe("none=品の提供など、判定のない申請"),
    trace: z
      .enum(["candidates", "none", "create", "unsearched", "missing"])
      .describe(
        "予約の候補の記録。candidates=候補あり、none=探して0件、create=候補を探さずに予約を作る申請（別の予約も進める申請は candidates）、unsearched=探さない申請、missing=この判定に使った候補を確認できない（0件とは限らない）",
      ),
    selected: count
      .nullable()
      .optional()
      .describe("照合で選んだ候補の番号。nullは該当なし、省略は記録なし"),
    world: receipted.describe(
      "この申請の世界の確定記録。設計図の段階を完成させた提供では、段階の確定記録",
    ),
  }),
  payment: z
    .object({
      savedRun: z
        .enum([
          "created",
          "reused",
          "failed",
          "empty",
          "none",
          "same-commit",
          "unrecorded",
        ])
        .describe(
          "申請結果を保存した回の支払い処理。same-commit=品の提供と同じ確定で払った",
        ),
      receipt: z
        .enum([...receipted.options, "not-separate"])
        .describe(
          "同じ要求の世界側の支払いの控え。not-separate=品の提供など、別の控えを作らない申請で、未払いを意味しない",
        ),
      from: z.uuid().nullable().describe("直接の記録がある支払い元の予約"),
    })
    .describe(
      "3つは別の事実で、savedRunがfailedでもreceiptはpresentになり得る",
    ),
  reservations: z.array(
    z.object({
      reservationId: z.uuid(),
      roles: z
        .array(z.enum(["created", "target", "counted", "specified"]))
        .describe("specified=提供先など、申請で指定した予約"),
      state: z
        .enum([
          "active",
          "advanced",
          "fulfilled",
          "released",
          "ended",
          "unknown",
        ])
        .describe("advanced=次の段の予約（currentId）へ進んだ"),
      currentId: z.uuid().nullable(),
      requirements: z.array(z.object({ count, provided: count })),
      reward: z
        .object({ each: count, remaining: count, held: count.nullable() })
        .nullable(),
    }),
  ),
  checks: z.array(
    z.object({
      item: z.enum([
        "result",
        "sp",
        "counted",
        "progress",
        "payment",
        "payer",
        "reservation",
        "escrow",
        "provision",
      ]),
      reservationId: z.uuid().optional(),
      verdict: Verdict,
      reason: MissingReason.optional(),
      basis: z.string(),
    }),
  ),
}).strict();
