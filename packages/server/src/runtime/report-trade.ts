import type pg from "pg";
import type { z } from "zod";
import { ReportTradeReport } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { type ReadWithin, readSnapshot } from "./observation.js";
import { readPlayRequest } from "./play-request.js";
import { tradeStepExists } from "./trade-party.js";
import {
  CommittedAt,
  settledTradeParty,
  TradeRecordMismatch,
} from "./trade-receipt.js";

// どの確認が欠けても同じ応答にし、報告や取引があるかを示さない。
const notFound = () =>
  new AccessError(
    404,
    "REPORT_TRADE_NOT_FOUND",
    "この報告に紐づく取引を確認できません",
  );

/** 報告者が当事者と確かめられた取引1件の、承認・成立・代価・反映先だけを返す。 */
export async function readReportTrade(
  pool: Pick<pg.Pool, "connect">,
  store: Parameters<typeof readPlayRequest>[1],
  {
    worldId,
    reportId,
    tradeId,
  }: Record<"worldId" | "reportId" | "tradeId", string>,
  source: { observedAt: string; graph: string | null; within: ReadWithin },
): Promise<z.infer<typeof ReportTradeReport>> {
  const { graph } = source;
  const receipts =
    graph === null
      ? undefined
      : await source.within((config) =>
          store.receipts(graph, [tradeId], config),
        );
  // 報告がどの取引のことかを直接示す記録は、本文に書かれた申請IDだけ。
  const party = await readSnapshot(pool, async (db) => {
    const { rows } = await db.query<{
      actor: string;
      user: string;
      own: boolean | null;
    }>(
      `SELECT p.actor_id AS actor,p.user_id AS "user",
         r.actor_id=p.actor_id AND r.user_id=p.user_id
           AND NOT ${tradeStepExists("r.id", "r.world_id", "r.actor_id")} AS own
       FROM player_report p
       JOIN bot_request r ON r.world_id=p.world_id AND r.id=$3 AND r.received_at<=p.created_at
         AND strpos(lower(p.text),r.id::text)>0
       WHERE p.world_id=$1 AND p.id=$2 AND p.actor_id IS NOT NULL`,
      [worldId, reportId, tradeId],
    );
    const [linked] = rows;
    if (!linked || linked.own) return !!linked;
    const { actor, user } = linked;
    return settledTradeParty(
      db,
      { world: worldId, actor, user, id: tradeId },
      async () => (receipts ? receipts[0] : "unreadable"),
      // 確定時刻が壊れた控えでは、時刻で探す承認を1件も採らず、時刻なしで確かめられる人だけを通す。
      ({ committedAt }) =>
        CommittedAt.safeParse(committedAt).data ?? "-infinity",
    ).catch((error) => {
      // 出品と合わない購入では当事者が決まらない。読み取りの失敗と違い、報告者に関わらず同じになる。
      if (error instanceof TradeRecordMismatch) return undefined;
      throw error;
    });
  });
  if (!party) throw notFound();
  const report = await readPlayRequest(pool, store, worldId, tradeId, source, {
    trade: true,
  }).catch((error) => {
    // 確かめた後に、退会などで申請が消えた。
    throw error instanceof AccessError && error.status === 404
      ? notFound()
      : error;
  });
  const missing = report.missing.filter(({ item }) =>
    /^trade(\.|$)/.test(item),
  );
  return ReportTradeReport.parse({
    observedAt: source.observedAt,
    completeness: missing.length ? "partial" : "complete",
    missing,
    worldId,
    reportId,
    tradeId,
    trade: report.trade,
  });
}
