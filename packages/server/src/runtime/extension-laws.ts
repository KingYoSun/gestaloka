import type pg from "pg";
import type { z } from "zod";
import { ExtensionLaw, WorldLaws, type Operation } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import type { WorldContext } from "../world/store.js";
import { checkDelegation } from "./rules.js";

type Db = Pick<pg.Pool, "query">;
type Publication = NonNullable<
  Extract<
    z.infer<typeof Operation>,
    { operation: "creationPolicy.put" }
  >["extension"]
>;

export async function getWorldLaws(
  db: Db,
  worldId: string,
): Promise<WorldLaws> {
  const result = await db.query(
    "SELECT laws FROM creation_policy WHERE world_id=$1",
    [worldId],
  );
  return WorldLaws.parse(result.rows[0]?.laws ?? {});
}

// 確定時に読み直した後は、取引が終わるまで改訂と無効化を待たせる。
export async function activeLaw(
  db: Db,
  worldId: string,
  lawId: string,
): Promise<{ law: ExtensionLaw; revision: string } | undefined> {
  const { rows } = await db.query<{ law: ExtensionLaw; revision: string }>(
    "SELECT law,revision FROM world_extension_law WHERE world_id=$1 AND law_id=$2 FOR SHARE",
    [worldId, lawId],
  );
  return rows[0];
}

// 公開中の法則に報告本文や提案者を結合しない。
export async function publishedLaws(
  db: Db,
  worldId: string,
  before?: string,
  lawId?: string,
) {
  if (lawId) {
    const found = await activeLaw(db, worldId, lawId);
    return { items: found ? [{ lawId, ...found }] : [], next: null };
  }
  const { rows } = await db.query<{
    lawId: string;
    revision: string;
    law: ExtensionLaw;
  }>(
    `SELECT law_id AS "lawId",revision,law FROM world_extension_law
     WHERE world_id=$1 AND ($2::uuid IS NULL OR law_id<$2) ORDER BY law_id DESC LIMIT 51`,
    [worldId, before],
  );
  return {
    items: rows.slice(0, 50),
    next: rows.length > 50 ? rows[49]!.lawId : null,
  };
}

export async function publishLaw(
  db: Db,
  worldId: string,
  revision: string,
  change: Publication,
  context: WorldContext,
) {
  const lawId = change.lawId ?? revision;
  const stale = () =>
    new AccessError(
      409,
      "LAW_CHANGED",
      "法則が変更または無効化されました。公開中の法則を確認してください",
    );
  if ("disable" in change) {
    const removed = await db.query(
      "DELETE FROM world_extension_law WHERE world_id=$1 AND law_id=$2 AND revision=$3",
      [worldId, lawId, change.revision],
    );
    if (!removed.rowCount) throw stale();
    return null;
  }

  let law: ExtensionLaw;
  if ("reportId" in change) {
    const proposal = (
      await db.query(
        "SELECT law FROM player_report WHERE world_id=$1 AND id=$2",
        [worldId, change.reportId],
      )
    ).rows[0]?.law;
    if (!proposal)
      throw new AccessError(
        404,
        "LAW_PROPOSAL_NOT_FOUND",
        "この世界の報告に法則の提案が見つかりません",
      );
    law = ExtensionLaw.parse(proposal);
    if (law.scope !== change.scope)
      throw new AccessError(
        409,
        "LAW_SCOPE_MISMATCH",
        "指定した適用範囲が提案と一致しません",
      );
  } else law = change.law;

  const reason = await checkDelegation(await getWorldLaws(db, worldId), law);
  if (reason !== null)
    throw new AccessError(409, "LAW_DELEGATION_DENIED", reason);

  // 変化・枠・場所に書かれた相手が、この世界にあることを確かめる（ADR-218）。
  const ids = new Set(
    JSON.stringify([law.places, law.slots, law.effects]).match(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,
    ),
  );
  for (const found of [await context.nodes(ids), await context.edges(ids)])
    for (const id of found.keys()) ids.delete(id);
  if (ids.size)
    throw new AccessError(
      409,
      "LAW_TARGET_NOT_FOUND",
      `法則に書かれた相手がこの世界に見つかりません（${[...ids].join(", ")}）`,
    );

  // 世界の設定行をロック済みの管理操作で、公開中の定義だけを更新する。
  const values = [
    worldId,
    lawId,
    revision,
    law,
    "reportId" in change ? change.reportId : null,
  ];
  try {
    if (change.revision) {
      const updated = await db.query(
        `UPDATE world_extension_law SET revision=$3,law=$4,report_id=$5
           WHERE world_id=$1 AND law_id=$2 AND revision=$6`,
        [...values, change.revision],
      );
      if (!updated.rowCount) throw stale();
    } else {
      await db.query(
        "INSERT INTO world_extension_law(world_id,law_id,revision,law,report_id) VALUES($1,$2,$3,$4,$5)",
        values,
      );
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    throw new AccessError(
      409,
      "LAW_NAME_IN_USE",
      "この世界には同名の法則があります。改訂する場合は lawId と revision を指定してください",
    );
  }
  return { lawId, revision, law };
}
