import { z } from "zod";

const id = z.uuid();
const text = z.string().trim().min(1);
const count = z.number().int().positive().safe();

export const DrawReward = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("item"),
    label: text,
    summons: text
      .optional()
      .describe("生物や召喚石が景品なら、呼び出す個体の名前"),
  }),
  z.object({ kind: z.literal("skill"), text }).strict(),
]);
export type DrawReward = z.infer<typeof DrawReward>;
export const DrawCandidates = z
  .array(DrawReward)
  .min(1)
  .describe(
    "説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く",
  );
export const DrawTableResult = z.discriminatedUnion("kind", [
  ...DrawReward.options,
  z.object({ kind: z.literal("message"), text }).strict(),
  z
    .object({ kind: z.literal("stock"), storageId: id, itemId: id, count })
    .strict(),
]);
const DrawPrice = z
  .object({
    storageId: id
      .optional()
      .describe(
        "代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない",
      ),
    paymentSeriesId: id,
    paymentLabel: text,
    count,
  })
  .strict();
const DrawWeight = count;
export const FumbleProposal = z
  .strictObject({
    text,
    minutes: count.max(5256000).optional(),
    release: text.optional(),
  })
  .describe(
    "ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない",
  );
const prize = {
  result: DrawTableResult,
  attempt: text
    .optional()
    .describe(
      "当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す",
    ),
  fumble: FumbleProposal.optional(),
};
const DrawEntry = z
  .object({
    entryId: id,
    weight: DrawWeight,
    ...prize,
  })
  .strict();
const lowStock = count.describe(
  "在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない",
);
export const drawTableLimit = 32;
export const DrawTable = z
  .object({
    versionId: id,
    managerId: id,
    entries: z.array(DrawEntry).min(1).max(drawTableLimit),
    summons: z
      .record(id, text)
      .optional()
      .describe("公開時に判定した景品ごとの召喚先"),
    price: DrawPrice.nullable(),
    lowStock: lowStock.optional(),
  })
  .strict();
export type DrawTable = z.infer<typeof DrawTable>;
export type DrawTableResult = z.infer<typeof DrawTableResult>;

const target = { requestId: id, targetId: id };
const draft = { ...target, revision: count };
export const DrawTableActions = [
  z
    .object({
      ...target,
      command: z.literal("draw-table-edit"),
      fromPublished: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...target,
      command: z.literal("draw-table-show"),
      view: z.enum(["draft", "published"]),
    })
    .strict(),
  z
    .object({
      ...draft,
      command: z.literal("draw-table-settings"),
      description: text,
      price: DrawPrice.nullable(),
      lowStock: lowStock.optional(),
    })
    .strict(),
  z
    .object({
      ...draft,
      command: z.literal("draw-table-put"),
      entryId: id.optional(),
      weight: DrawWeight.optional(),
      ...prize,
    })
    .strict(),
  z
    .object({ ...draft, command: z.literal("draw-table-remove"), entryId: id })
    .strict(),
  z.object({ ...draft, command: z.literal("draw-table-publish") }).strict(),
] as const;
export type DrawTableAction = z.infer<(typeof DrawTableActions)[number]>;
