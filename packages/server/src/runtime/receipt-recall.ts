import type pg from "pg";

type Db = Pick<pg.Pool, "query">;

export function compactMemoReceipts<
  Memo extends { relatedReceipts?: readonly { applicationId: string }[] },
>(memos: Memo[]) {
  const memoReceiptEvidence: NonNullable<Memo["relatedReceipts"]>[number][] =
    [];
  const numbers = new Map<string, number>();
  let occurrences = 0;
  const linkedMemos = memos.map((memo) => {
    if (!memo.relatedReceipts?.length) return memo;
    const relatedReceipts = memo.relatedReceipts.map((receipt) => {
      occurrences++;
      const key = JSON.stringify(receipt);
      const number = numbers.get(key);
      if (number !== undefined) return number;
      const next = memoReceiptEvidence.push(receipt);
      numbers.set(key, next);
      return next;
    });
    return { ...memo, relatedReceipts };
  });
  return occurrences > memoReceiptEvidence.length
    ? {
        memos: linkedMemos,
        memoReceiptEvidence,
        memoReceiptReadme:
          "メモのrelatedReceiptsの番号は、memoReceiptEvidence内の同じ番号（1始まり）の確定済みの決着を指す。",
      }
    : { memos };
}

// 本文の断片から申請IDを引く。決着は本人に届いた受領記録を読み直す。
const indexDecisions = (condition: string) => `
  INSERT INTO npc_receipt_lookup
  SELECT DISTINCT r.world_id,least(r.actor_id,p.id::uuid),greatest(r.actor_id,p.id::uuid),
    t.term,c.payload#>>'{receiptResult,outcome}',r.received_at,r.id
  FROM bot_request r JOIN bot_chat c ON c.payload ? 'receiptResult'
    AND c.payload->'receiptResult'->>'applicationId'=r.id::text
  CROSS JOIN LATERAL jsonb_array_elements_text(r.result#>'{receiving,recipients}') p(id)
  CROSS JOIN LATERAL npc_receipt_terms(r.result#>>'{receiving,text}') t
  WHERE r.result->>'state'='receiving' AND r.received_at IS NOT NULL
    AND (c.payload#>>'{receiptResult,outcome}'='accepted' OR c.payload#>'{receiptResult,rejectedBy}' IS NOT NULL)
    ${condition}
  ON CONFLICT DO NOTHING`;

export const receiptRecallSchema = `
  CREATE OR REPLACE FUNCTION npc_receipt_terms(body text) RETURNS TABLE(term text)
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $terms$
    SELECT DISTINCT substr(word,n,2)
    FROM regexp_split_to_table(lower(normalize(body,NFKC)), '[[:space:][:punct:]。、×「」]+') word
    CROSS JOIN LATERAL generate_series(1,greatest(length(word)-1,1)) n
    WHERE word<>''
  $terms$;
  DO $setup$ BEGIN
    IF to_regclass('npc_receipt_lookup') IS NULL THEN
      CREATE TABLE npc_receipt_lookup (
        world_id uuid NOT NULL, party_a uuid NOT NULL, party_b uuid NOT NULL,
        term text NOT NULL, outcome text NOT NULL, opened_at timestamptz NOT NULL,
        application_id uuid NOT NULL,
        PRIMARY KEY (world_id,party_a,party_b,term,outcome,opened_at,application_id)
      );
      ${indexDecisions("")};
    END IF;
  END $setup$;`;

export async function indexReceiptDecision(db: Db, applicationId: string) {
  await db.query(indexDecisions("AND r.id=$1"), [applicationId]);
}

export async function memoReceiptIds(
  db: Db,
  world: string,
  actor: string,
  peers: string[],
  text: string,
  since: number,
  memoId: string,
) {
  const { rows } = await db.query<{ id: string }>(
    // 各当事者・文字列・決着から直近1件ずつを候補にし、原文との重なりで選ぶ。
    `WITH terms AS MATERIALIZED (SELECT term FROM npc_receipt_terms($4)),
     candidates AS (
       SELECT DISTINCT hit.application_id,hit.opened_at,hit.outcome FROM terms
       CROSS JOIN unnest($3::uuid[]) p(id)
       CROSS JOIN (VALUES ('accepted'),('rejected')) s(outcome)
       CROSS JOIN LATERAL (
         SELECT application_id,opened_at,outcome FROM npc_receipt_lookup
         WHERE world_id=$1 AND party_a=least($2::uuid,p.id) AND party_b=greatest($2::uuid,p.id)
           AND term=terms.term AND outcome=s.outcome AND opened_at>=to_timestamp($5::float8/1000)
         ORDER BY opened_at DESC,application_id DESC LIMIT 1
       ) hit
     )
     SELECT DISTINCT ON (c.outcome) r.id
     FROM candidates c JOIN bot_request r ON r.id=c.application_id
     CROSS JOIN LATERAL (
       SELECT count(*) AS overlap FROM npc_receipt_terms(r.result#>>'{receiving,text}') t JOIN terms USING (term)
     ) score
     WHERE r.result->>'memoId' IS DISTINCT FROM $6::text
     ORDER BY c.outcome,score.overlap DESC,c.opened_at DESC,r.id DESC`,
    [world, actor, peers, text, since, memoId],
  );
  return rows.map(({ id }) => id);
}
