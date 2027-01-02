import type { DrawTable } from "@gestaloka/contracts";
import type pg from "pg";
import { reject } from "../http/access-error.js";
import type { BelongingOp } from "../world/belongings.js";
import type { WorldContext } from "../world/store.js";
import type { DrawInput, DrawOutcome } from "./bot-play.js";
import {
  drawEntry,
  drawSpCost,
  heldDrawItem,
  tableAvailability,
} from "./draw.js";

export async function selectDrawEntry(
  pool: pg.Pool,
  context: WorldContext,
  actor: string,
  input: DrawInput,
  table: DrawTable,
  requireVersion: boolean,
  previewEntry?: string,
): Promise<DrawOutcome> {
  if (
    (requireVersion || input.versionId || table.price) &&
    input.versionId !== table.versionId
  )
    reject("DRAW_TABLE_CHANGED", "公開版と代価を確認し直してください");
  const { reason, stock } = await tableAvailability(context, table, actor);
  if (reason) reject(reason.code, reason.message);
  const target = (await context.node(input.targetId))!.text;
  const basis = `「${target}」からの抽選`;
  const payments: BelongingOp[] = [];
  const operations: BelongingOp[] = [];
  let payment: NonNullable<DrawOutcome["table"]>["payment"] = null;
  let lowStock: NonNullable<DrawOutcome["table"]>["lowStock"];
  if (table.price) {
    const price = table.price;
    const item =
      input.paymentItemId &&
      (await heldDrawItem(context, actor, input.paymentItemId, price.count));
    if (
      !item ||
      item.seriesId !== price.paymentSeriesId ||
      item.text !== price.paymentLabel
    )
      reject(
        "DRAW_PAYMENT_REQUIRED",
        "提示された系列と個数を満たす手持ちの代価を指定してください",
      );
    payment = { ...price, itemId: item.id };
    // 受取先のない代価は、持っていることだけを確かめる。
    if (price.storageId) {
      await context.assertMovable(item.id);
      payments.push({
        type: "move",
        item: item.id,
        from: actor,
        to: price.storageId,
        ...(item.count ? { count: price.count } : {}),
        basis,
      });
    }
  } else if (input.paymentItemId)
    reject("DRAW_PAYMENT_UNAVAILABLE", "この表は代価の指定なしで引けます");
  // 試みのある候補は、判定の前に当たりを保存し、再実行で同じ候補を判定する（ADR-114）。
  const saved =
    previewEntry ??
    (!table.summons || table.entries.some(({ attempt }) => attempt)
      ? (
          await pool.query<{ entry: string | null }>(
            "SELECT coalesce(outcome->>'drawnEntryId',outcome#>>'{table,entryId}') AS entry FROM bot_request WHERE id=$1",
            [input.requestId],
          )
        ).rows[0]?.entry
      : undefined);
  const selected = saved
    ? table.entries.find((entry) => entry.entryId === saved)
    : await drawEntry(table);
  if (!selected)
    reject("DRAW_TABLE_CHANGED", "当選した候補の公開版を確認し直してください");
  const { entryId, result, attempt } = selected;
  if ((attempt || !table.summons) && !saved)
    await pool.query("UPDATE bot_request SET outcome=$2 WHERE id=$1", [
      input.requestId,
      { drawnEntryId: entryId },
    ]);
  if (result.kind === "stock") {
    const item = stock.get(result.itemId)!;
    await context.assertMovable(item.id);
    operations.push({
      type: "move",
      item: item.id,
      from: result.storageId,
      to: actor,
      ...(item.count ? { count: result.count } : {}),
      basis,
    });
    // 残りの回数が目安を上回る状態から目安以下になった1回だけ知らせる。
    const remaining =
      Math.floor(
        ((item.count ?? 1) - (await context.reserved(item.id))) / result.count,
      ) - 1;
    if (table.lowStock && remaining === table.lowStock)
      lowStock = { managerId: table.managerId, label: item.text, remaining };
  }
  return {
    target,
    dependencies: context.dependencies,
    ...(result.kind === "item" || result.kind === "skill"
      ? { reward: result }
      : {}),
    table: {
      versionId: table.versionId,
      entryId,
      result,
      ...(attempt ? { attempt, fumble: selected.fumble } : {}),
      payments,
      operations,
      payment,
      ...(lowStock ? { lowStock } : {}),
      spCost: drawSpCost(table),
    },
  };
}
