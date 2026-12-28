import { z } from "zod";
import { MissingReason, Observation } from "./observation.js";

const count = z.number().int().nonnegative();
const after = z
  .object({ at: z.iso.datetime(), id: z.uuid() })
  .strict()
  .optional();

const period = {
  worldId: z.uuid(),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  after,
};
const ordered = (v: { from: string; to: string }) =>
  Date.parse(v.from) < Date.parse(v.to);
const message = "期間の終了は開始より後にしてください";

/**
 * open は観測時点で残る予約、received は期間内に受け付けた申請に由来する予約、started は期間内にNPCの段取りが始めた予約。
 * open はほかの二つと対象が重なるので合算しない。
 */
export const ReservationOutcomesQuery = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("open"), worldId: z.uuid(), after }).strict(),
  z
    .object({ scope: z.literal("received"), ...period })
    .strict()
    .refine(ordered, { message }),
  z
    .object({ scope: z.literal("started"), ...period })
    .strict()
    .refine(ordered, { message }),
]);

const Tally = z
  .object({
    before: z
      .object({ notDue: count, waiting: count, due: count, unknown: count })
      .strict()
      .describe("世界に反映前。期日前・正当な待ち・巡回の対象・待ちか不明"),
    unrecorded: z
      .object({
        count,
        notDue: count,
        oldestAt: z.iso.datetime().nullable(),
      })
      .strict()
      .describe("世界に反映済みで、予約の完了と本人への通知が未反映"),
    releaseOnly: z
      .object({ count, notDue: count })
      .strict()
      .describe(
        "取り置きの解除か取りやめだけが世界で確定し、予約が残っている。通知復旧前の取りやめ確定を含み、取り置きの解除がない場合もある。付与の記録ではない。notDueは期日前の内数",
      ),
    holdMissing: count.describe(
      "予約に払っていない報酬があるのに、世界に取り置きがなく、解除の記録も確かめられない。原因は示さない",
    ),
    settled: z
      .object({ retried: count, direct: count, notRecorded: count })
      .strict()
      .describe(
        "世界・予約・通知が一致。retriedは前の処理で世界だけに反映され、後の処理で完了した。directは同じ処理で完了した。notRecordedは経緯の記録がない",
      ),
    cancelled: count.describe("付与せずに取りやめ、通知を保存した"),
    contradicted: count.describe(
      "世界に反映済みなのに、成立しなかったと記録した",
    ),
    changing: count.describe("照会中に変わった"),
    unknown: z.partialRecord(MissingReason, count),
  })
  .strict();

export const ReservationOutcomesReport = Observation.extend({
  worldId: z.uuid(),
  scope: z.enum(["open", "received", "started"]),
  scanned: count.describe(
    "この応答で調べた予約の行、申請、または段取りの開始の記録の数。startedでは記録を確認できた数で、0件でも開始がなかったとは限らない",
  ),
  excluded: z
    .object({ commission: count, blueprint: count })
    .strict()
    .describe(
      "この記録を使わずに終わる予約。掲示板の依頼と設計図の段階（openだけ）",
    ),
  untraced: z
    .object({ notCreated: count, undetermined: count, unread: count })
    .strict()
    .describe(
      "予約の痕跡がない申請（receivedだけ）。notCreatedは予約の作成が記録されていない。undeterminedは承認されたが、予約を伴ったかの記録がない。unreadは世界の記録を読めず確かめられない",
    ),
  unconfirmed: z
    .object({ notDue: count, due: count, unknown: count })
    .strict()
    .describe(
      "残る予約のうち、世界の記録を読めず、付与と解除を確かめられなかった予約の数。予約の行だけで分かる期日前と巡回の対象に分け、残りはunknown。effectsではunknownのread-failedに入る",
    ),
  effects: z
    .object({
      item: Tally,
      state: Tally,
      rewardRelease: Tally.describe(
        "払わなかった報酬の取り置きの解除。返却された個数は示さない",
      ),
      unidentified: Tally.describe("品か状態かの記録がない予約"),
    })
    .strict(),
  next: after.unwrap().nullable(),
}).strict();
