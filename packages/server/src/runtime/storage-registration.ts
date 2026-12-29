import type { BelongingOp } from "../world/belongings.js";
import type { Change } from "../world/model.js";
import type { WorldContext } from "../world/store.js";
import { selection } from "../llm/selection.js";
import type { SavedOp } from "./gm-ops.js";

export async function newStorageTargets(
  context: WorldContext,
  changes: Change,
) {
  const ids = [
    ...new Set(
      changes.edges
        .filter((edge) => edge.kind === "has" && edge.role === "use")
        .map((edge) => edge.target),
    ),
  ];
  const fresh = await Promise.all(
    ids.map(async (id) => {
      const node = await context.node(id);
      return node?.kind === "existence" &&
        node.storageLimitSlots === undefined &&
        !(
          await context.relations(id, "has", "in", Number.MAX_SAFE_INTEGER)
        ).some((edge) => edge.role === "use")
        ? id
        : undefined;
    }),
  );
  return fresh.filter((id) => id !== undefined);
}

export function prepareStorageSlots(
  targets: readonly string[],
  operations: readonly BelongingOp[] | undefined,
  ops: SavedOp[],
) {
  for (const id of targets) {
    const sizes = new Set(
      operations?.flatMap((op) =>
        op.type === "grant" && op.storage === id && op.limitSlots
          ? [op.limitSlots]
          : [],
      ),
    );
    if (sizes.size !== 1) {
      return {
        success: false,
        reason: "ITEM_POLICY_REJECTED",
        message:
          "新しい保管先の大きさと用途に合わせ、grant.limitSlots に希望の枠数を一つ指定してください。",
      } as const;
    }
    ops.push({ op: "revise", id, limitSlots: [...sizes][0]! });
  }
}

// 登録の照合に渡す根拠と対象・場所の名前も読んでおき、抽選の後に変わったら確定の前に止める。
export async function readStorageRegistrationEvidence(context: WorldContext) {
  const { selected = [], sources } = selection.getStore() ?? {};
  for (const id of selected) {
    const { target, place } = sources?.get(id) ?? {};
    const edge = await context.edge(id);
    for (const node of [edge?.target ?? id, target?.id, place?.id])
      if (node) await context.node(node);
  }
}

export async function settleStorageSlots(
  context: WorldContext,
  changes: Change,
  ops: readonly SavedOp[],
) {
  // 新しく登録する保管先の枠数。GMが決めなければ世界の既定の枠数にする。
  for (const id of await newStorageTargets(context, changes)) {
    const node = await context.node(id);
    if (node?.kind !== "existence") continue;
    const limit = ops.find((op) => op.op === "revise" && op.id === id) as
      Extract<SavedOp, { op: "revise" }> | undefined;
    const storageLimitSlots =
      limit?.limitSlots ?? (await context.inventoryLimits()).storageSlots;
    const revised = changes.revisions.find((n) => n.id === id);
    if (revised?.kind === "existence")
      revised.storageLimitSlots = storageLimitSlots;
    else changes.revisions.push({ ...node, storageLimitSlots });
  }
}
