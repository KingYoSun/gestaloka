import { z } from "zod";

const text = z.string().trim().min(1);
const id = z.uuid();
const version = z.number().int().nonnegative().safe();
// consultation は廃止した相談の用件で、過去の記録を読むためだけに残す（ADR-154）。
export const NpcTaskKind = z.enum([
  "work",
  "procurement",
  "consultation",
  "instruction",
]);
export const NpcTaskState = z.enum([
  "ready",
  "waiting",
  "completed",
  "cancelled",
]);
// 指定できる待機は時刻だけ。受領・製作・子の用件を待つ待機は、操作の結果としてサーバーが付ける（ADR-154）。
export const NpcTaskWait = z
  .strictObject({ kind: z.literal("time"), at: z.iso.datetime() })
  .describe(
    "決めた時刻まで後回しにするときだけ指定する。相手に会うのを待つためには使わない。",
  );
export const NpcTaskProof = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("item"),
    toId: id,
    label: text,
    count: z.number().int().positive().safe().optional(),
  }),
  z.strictObject({ kind: z.literal("report"), toId: id }),
]);
const taskContents = {
  purpose: text,
  terms: text.optional(),
  completion: text,
  proof: NpcTaskProof.optional(),
  counterpartId: id.optional(),
  parentId: id.optional(),
  wait: NpcTaskWait.optional(),
};
const progress = z.strictObject({
  action: z.literal("progress"),
  taskId: id,
  expectedVersion: version,
  note: text,
  state: NpcTaskState,
  wait: NpcTaskWait.optional(),
});
export const NpcTaskChoice = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    kind: z.enum(["work", "procurement"]),
    ...taskContents,
  }),
  progress,
]);
export const NpcTaskCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("instruct"), ...taskContents }),
  z.strictObject({
    action: z.literal("restore"),
    ...taskContents,
    existing: z
      .strictObject({ taskId: id, expectedVersion: version })
      .optional(),
    wait: z.strictObject({
      kind: z.enum(["visit", "reply", "receipt", "task"]),
      id,
    }),
  }),
  progress.extend({ managementRequestId: id.optional() }),
  z.strictObject({
    action: z.literal("reconcile"),
    taskId: id,
    expectedVersion: version,
    state: z.enum(["completed", "cancelled"]),
    note: text,
    source: text,
  }),
]);

export const NpcMemoryQuery = z.strictObject({
  id: id.optional(),
  version: version.optional(),
  book: text.optional(),
  label: text.optional(),
  referenceId: id.optional(),
  after: id.optional(),
});
export const NpcMemoryEntry = z.strictObject({
  book: text,
  label: text,
  text,
  fields: z.record(z.string(), z.string()).optional(),
  references: z.array(id).optional(),
  links: z.array(id).optional(),
});
export const NpcMemoryChange = NpcMemoryEntry.extend({
  id: id.optional(),
  expectedVersion: version.optional(),
});
export const NpcMemoryChoice = NpcMemoryChange.extend({
  source: z.enum(["observed", "heard", "inferred", "action"]),
  recordId: z.string().regex(/^\d+$/).optional(),
});
export const NpcGuidelines = z.array(
  z.strictObject({ when: text, consider: text }),
);
