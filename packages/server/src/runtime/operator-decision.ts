// The source row is aliased to t in both administrative inboxes.
export const operatorDecision = `(SELECT jsonb_build_object(
  'id',d.id,'question',d.question,'requestedBy',d.requested_by,'requestedAt',d.requested_at,
  'answer',d.answer,'decidedBy',d.decided_by,'decidedAt',d.decided_at)
  FROM operator_decision d WHERE d.id=t.decision_id)`;
