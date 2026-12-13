import { timingSafeEqual } from "node:crypto";
import { ledgerStatements } from "../withdrawal-ledger.mjs";

const eligible = `id=$1 AND restoring IS NULL AND (restore_after IS NULL OR restore_after<$2)
 AND (withdrawal_authority.id=$3 OR ($3 IS NULL AND EXISTS(
 SELECT 1 FROM withdrawal_legacy_backup WHERE authority=$1 AND job=$4)))`;
const sql = {
  ...ledgerStatements(true),
  eligible: `SELECT id FROM withdrawal_authority WHERE ${eligible}`,
  acquire: `UPDATE withdrawal_authority SET restoring=$5 WHERE ${eligible} RETURNING id`,
  release:
    "UPDATE withdrawal_authority SET restoring=NULL WHERE id=$1 AND restoring=$2 RETURNING id",
  finish: `UPDATE withdrawal_receipt SET user_id=NULL,identity_id=NULL,keep='[]',rules='[]',
 finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE authority=$1 AND origin_host=$3 AND finished_at IS NULL AND erased_at<$2`,
  deadlines: `SELECT (SELECT min(strftime('%Y-%m-%dT%H:%M:%fZ',confirmed_at,'+'||(30+retention_days)||' days'))
 FROM withdrawal_receipt WHERE authority=$1 AND origin_host=$3 AND finished_at IS NULL AND retention_days>0
 AND julianday(s.value)<=julianday(confirmed_at)+30 AND (erased_at IS NULL OR julianday(erased_at)>=julianday(s.value))) AS deadline
 FROM json_each($2) s ORDER BY s.key`,
};
const encoder = new TextEncoder();
export default {
  async fetch(request, env) {
    const actual = encoder.encode(request.headers.get("Authorization") ?? "");
    const expected = encoder.encode(`Bearer ${env.LEDGER_TOKEN}`);
    if (
      request.method !== "POST" ||
      !env.LEDGER_TOKEN ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return new Response(null, { status: 403 });
    try {
      const { operation, params } = await request.json();
      if (
        typeof operation !== "string" ||
        !Object.hasOwn(sql, operation) ||
        !Array.isArray(params)
      )
        return new Response(null, { status: 400 });
      const statement = env.DB.prepare(
        sql[operation].replace(/\$(\d+)/g, "?$1"),
      );
      const { results } = await statement
        .bind(
          ...params.map((v) =>
            Array.isArray(v)
              ? JSON.stringify(v)
              : typeof v === "boolean"
                ? Number(v)
                : v,
          ),
        )
        .all();
      for (const row of results) {
        if (row.keep) row.keep = JSON.parse(row.keep);
        if (row.rules) row.rules = JSON.parse(row.rules);
      }
      return Response.json(results, {
        headers: { "Cache-Control": "no-store" },
      });
    } catch {
      return new Response(null, { status: 409 });
    }
  },
};
