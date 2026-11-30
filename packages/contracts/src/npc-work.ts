import { z } from "zod";

const text = z.string().trim().min(1);
const id = z.uuid();
const version = z.number().int().nonnegative().safe();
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
export const NpcTaskWait = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("time"), at: z.iso.datetime() }),
  ...(["contact", "receipt", "arrival"] as const).map((kind) =>
    z.strictObject({ kind: z.literal(kind), id }),
  ),
  z.strictObject({ kind: z.literal("manual"), reason: text }),
]);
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
  z.strictObject({
    action: z.literal("consult"),
    taskId: id.optional(),
    expectedVersion: version.optional(),
    question: text,
  }),
]);
export const NpcTaskCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("instruct"), ...taskContents }),
  progress.extend({ managementRequestId: id.optional() }),
  z.strictObject({
    action: z.literal("escalate"),
    taskId: id,
    expectedVersion: version,
    question: text.describe("人間の運営者に判断してほしい事項"),
  }),
  z.strictObject({
    action: z.literal("answer"),
    taskId: id,
    expectedVersion: version,
    answer: text,
    decisionId: id
      .optional()
      .describe("人間の判断待ちの相談では、決定を確認してその記録IDを指定する"),
    managementRequestId: id.optional(),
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
