// 台帳の操作名を通信の単位にする。SQLは各DBの実行側だけで組み立てる。
export function ledgerStatements(sqlite) {
  const now = sqlite ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : "now()";
  const uuid = sqlite ? "" : "::uuid";
  return {
    storyDecision: `INSERT INTO story_review(authority,target,reason,suspended,decided_at)
 VALUES($1,$2,$3,$4,${now}) ON CONFLICT(authority,target) DO UPDATE SET
 reason=excluded.reason,suspended=excluded.suspended,decided_at=excluded.decided_at
 RETURNING reason,suspended,decided_at`,
    storyStatus:
      "SELECT reason,suspended,decided_at FROM story_review WHERE authority=$1 AND target=$2",
    storyHolds: `SELECT target FROM story_review WHERE authority=$1 AND target>$2
 AND (suspended OR decided_at>$3) ORDER BY target LIMIT 50`,
    register:
      "INSERT INTO withdrawal_authority(source,id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    lookup: "SELECT id FROM withdrawal_authority WHERE source=$1",
    legacy:
      "INSERT INTO withdrawal_legacy_backup(authority,job) VALUES($1,$2) ON CONFLICT DO NOTHING",
    accept: `INSERT INTO withdrawal_receipt(authority,receipt,user_id,identity_id,keep,retention_days,origin_host)
 VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(authority,user_id) DO UPDATE SET user_id=excluded.user_id
 RETURNING receipt,confirmed_at,retention_days,keep`,
    status:
      "SELECT confirmed_at,retention_days,structured_at,reviewed_at,erased_at,finished_at FROM withdrawal_receipt WHERE receipt=$1",
    pending: `SELECT receipt,confirmed_at,structured_at,reviewed_at,erased_at FROM withdrawal_receipt
 WHERE authority=$1 AND finished_at IS NULL AND ($2${uuid} IS NULL OR receipt>$2) ORDER BY receipt LIMIT 50`,
    review:
      "SELECT * FROM withdrawal_receipt WHERE authority=$1 AND receipt=$2 AND finished_at IS NULL",
    reviewed: `UPDATE withdrawal_receipt SET rules=$2,reviewed_at=${now},erased_at=NULL WHERE receipt=$1`,
    page: `SELECT * FROM withdrawal_receipt WHERE authority=$1
 AND user_id IS NOT NULL AND ($2 OR structured_at IS NULL OR (reviewed_at IS NOT NULL AND erased_at IS NULL)) AND ($3${uuid} IS NULL OR user_id>$3) ORDER BY user_id LIMIT 16`,
    processed: `UPDATE withdrawal_receipt SET structured_at=coalesce(structured_at,${now}),erased_at=CASE WHEN reviewed_at IS NOT NULL THEN coalesce(erased_at,${now}) END WHERE receipt=$1`,
  };
}

export function remoteLedger(url, token) {
  if (!url || !token || new URL(url).protocol !== "https:")
    throw Error("WITHDRAWAL_LEDGER_CONFIGURATION");
  return async (operation, params = []) => {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ operation, params }),
    });
    if (!response.ok) throw Error("WITHDRAWAL_LEDGER_UNAVAILABLE");
    const rows = await response.json();
    if (!Array.isArray(rows)) throw Error("WITHDRAWAL_LEDGER_UNAVAILABLE");
    return rows;
  };
}
