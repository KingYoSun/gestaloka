import type pg from "pg";
import { derivedId } from "../world/model.js";
import { lockBoardPlayer } from "./place-board.js";

type Db = Pick<pg.Pool, "query">;

export const tradeResultRequired = {
  code: "TRADE_REQUEST_RESULT_REQUIRED",
  message:
    "取引の結果を確認できません。再申請せず、時間をおいて現在の所持品などで確認してください",
} as const;

export const tradeAlreadySettled = {
  code: "TRADE_REQUEST_ALREADY_SETTLED",
  message:
    "この要求は処理済みです。再申請せず、現在の所持品などで取引の結果を確認してください",
} as const;

export const isTrade = (receipt: {
  trade?: { terms: { paymentLabel?: string } } | undefined;
  seriesExchange?: unknown;
}) => !!(receipt.trade?.terms.paymentLabel ?? receipt.seriesExchange);

// 自動手番と照合できれば、要求の受付に使ったアカウントを実行者とみなさない。
export const tradeStepExists = (source: string, world: string, actor: string) =>
  `EXISTS (SELECT 1 FROM npc_task_step s
            WHERE s.id=${source} AND s.world_id=${world} AND s.actor_id=${actor})`;

export async function automaticTradeStep(
  db: Db,
  world: string,
  actor: string,
  request: string,
) {
  const { rowCount } = await db.query(
    `SELECT 1 WHERE ${tradeStepExists("$1", "$2", "$3")}`,
    [request, world, actor],
  );
  return !!rowCount;
}

// 召喚・本人が承認した昇格・来歴不明のNPCでは、現在の唯一の割当を実行者の根拠にしない。
const knownTradeAssignmentOrigin = (
  world: string,
  actor: string,
  user: string,
) =>
  `NOT COALESCE(n.summoned,false) AND (
      SELECT CASE WHEN count(*)=0 THEN EXISTS (
        SELECT 1 FROM world_join j
        WHERE j.construction_id=${world} AND j.actor_id=${actor} AND j.state='ready'
      ) ELSE count(*)=1 AND bool_and(decided_by IS NOT NULL AND decided_by<>${user}) END
      FROM (SELECT decided_by FROM npc_promotion p
        WHERE p.world_id=${world} AND p.npc_id=${actor} AND p.state='approved' LIMIT 2) promotion
    )`;

// 会話の申し出か公開交換の出品を実行した取引の中でだけ、元の要求に実行者との一致を残す。
export async function markConversationApplicant(
  db: Db,
  world: string,
  actor: string,
  request: string,
  user: string,
) {
  await db.query(
    `UPDATE bot_request r SET conversation_applicant_verified=true
     WHERE r.id=$1 AND r.world_id=$2 AND r.actor_id=$3 AND r.user_id=$4 AND r.result IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM bot_npc n WHERE n.world_id=r.world_id AND n.actor_id=r.actor_id
           AND (n.controller='bot' AND n.user_id=r.user_id) IS NOT TRUE
       )`,
    [request, world, actor, user],
  );
}

export const verifiedConversationApplicantQuery = (
  request: string,
  world: string,
  actor: string,
  user: string,
  subject: string,
) =>
  `SELECT 1 FROM bot_request r
     LEFT JOIN bot_npc n ON n.world_id=r.world_id AND n.actor_id=r.actor_id
     WHERE r.id=${request} AND r.world_id=${world} AND r.actor_id=${actor} AND r.user_id=${user}
       AND r.conversation_applicant_verified IS TRUE
       AND EXISTS (
         SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         WHERE a.construction_id=r.world_id AND a.actor_id=r.actor_id AND a.role='player'
           AND s.active AND s.user_id=r.user_id
           AND (n.actor_id IS NULL OR s.id=${subject})
       )
       AND CASE WHEN n.actor_id IS NULL THEN NOT EXISTS (
         SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         WHERE a.construction_id=r.world_id AND a.actor_id=r.actor_id AND a.role='player'
           AND s.active AND s.user_id IS DISTINCT FROM r.user_id
       ) ELSE n.controller='bot' AND n.user_id=r.user_id
         AND NOT ${tradeStepExists("r.id", "r.world_id", "r.actor_id")}
         AND EXISTS (SELECT 1 FROM app_user u WHERE u.id=r.user_id AND NOT u.banned)
       END`;

export async function verifiedConversationApplicant(
  db: Db,
  world: string,
  actor: string,
  request: string,
  user: string,
) {
  const { rowCount } = await db.query(
    verifiedConversationApplicantQuery("$1", "$2", "$3", "$4", "$5"),
    [request, world, actor, user, tradeAssignmentSubject(world, actor, user)],
  );
  return !!rowCount;
}

// 成立前に調べるときは、初回の担当設定と、既存の担当の変更を確定まで待たせる。
export async function lockTradeParty(db: Db, world: string, actor: string) {
  await lockBoardPlayer(db, world, actor, "use");
  await db.query(
    "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2 FOR SHARE",
    [world, actor],
  );
}

// 実行者の記録がない場合は、本人だけが操作できたことを別に確かめる。
export const tradeStandingFor = (
  world: string,
  actor: string,
  user: string,
  manual = "false",
) =>
  `SELECT standing."current",standing.assigned,
     standing."current" AND standing."exclusiveGrant" AND standing."assignmentUnchanged" AS proven
   FROM (SELECT n.actor_id IS NOT NULL AS assigned,
       COALESCE(n.actor_id IS NULL OR (n.controller='bot' AND n.user_id=${user}),false) AS "current",
       COALESCE((
         SELECT bool_and(COALESCE(s.user_id=${user} AND
           (n.actor_id IS NOT NULL OR s.id=s.user_id OR j.id IS NOT NULL),false))
         FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         LEFT JOIN world_join j ON j.id=a.id AND j.subject_id=a.subject_id
           AND j.construction_id=a.construction_id AND j.actor_id=a.actor_id
         WHERE a.construction_id=${world} AND a.actor_id=${actor} AND a.role='player'
       ),false) AS "exclusiveGrant",
       (n.actor_id IS NULL OR (
         (${manual} OR ${knownTradeAssignmentOrigin(world, actor, user)})
         AND EXISTS (SELECT 1 FROM operation_audit a WHERE a.operation='npcs.put' AND a.outcome='accepted'
           AND a.request_id=n.assignment_id AND a.details->>'actorId'=n.actor_id::text)
         AND NOT EXISTS (SELECT 1 FROM operation_audit a WHERE a.operation='npcs.put' AND a.outcome='accepted'
           AND a.request_id<>n.assignment_id AND a.details->>'actorId'=n.actor_id::text)
       )) AS "assignmentUnchanged"
     FROM (VALUES (1)) scope
     LEFT JOIN bot_npc n ON n.world_id=${world} AND n.actor_id=${actor}) standing`;

// 明細の通知を始めた後の要求は、自動手番なら必ず手順の行が残る。行のない要求は、来歴が不明な担当でも本人の操作と分かる。
// 承認は、確定の後に別の担当が送り直した旧版の結果と区別できないので含めない。
const recordedManualRequest = `COALESCE(r.command<>'receive'
  AND r.received_at>=(SELECT at FROM trade_notice_start),false)`;

// 要求の利用者は受付者。
export const tradeStanding = (source: string, world: string, actor: string) =>
  `SELECT r.user_id AS "userId",party.*
   FROM bot_request r
   CROSS JOIN LATERAL (${tradeStandingFor("r.world_id", "r.actor_id", "r.user_id", recordedManualRequest)}) party
   WHERE r.id=${source} AND r.world_id=${world} AND r.actor_id=${actor} AND r.user_id IS NOT NULL
     AND NOT ${tradeStepExists("r.id", "r.world_id", "r.actor_id")}`;

export async function tradePartyStanding(
  db: Db,
  world: string,
  actor: string,
  source: string,
) {
  const { rows } = await db.query<{
    userId: string;
    current: boolean;
    assigned: boolean;
    proven: boolean;
  }>(tradeStanding("$1", "$2", "$3"), [source, world, actor]);
  return rows[0];
}

export const tradeAssignmentSubject = (
  world: string,
  actor: string,
  user: string,
) => derivedId(`npc:${world}:${actor}:${user}`);

// 即時購入は売り手の操作を伴わないため、成立時の許可行だけを参照する。
export async function lockInstantPurchaseSellerAccess(
  db: Db,
  world: string,
  seller: string,
) {
  await lockBoardPlayer(db, world, seller, "use");
  const assignment = (
    await db.query<{
      controller: string | null;
      user_id: string | null;
      assignment_id: string | null;
    }>(
      "SELECT controller,user_id,assignment_id FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
      [world, seller],
    )
  ).rows[0];
  if (assignment && (assignment.controller !== "bot" || !assignment.user_id))
    return;
  const assignedUser = assignment?.user_id ?? null;
  const assignedSubject = assignedUser
    ? tradeAssignmentSubject(world, seller, assignedUser)
    : null;
  const grants = `SELECT a.id,s.user_id FROM world_access a
     JOIN world_subject s ON s.id=a.subject_id AND s.active
     WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player'
       AND ($3::uuid IS NULL OR (s.user_id=$3 AND s.id=$4))
     ORDER BY a.id LIMIT 2`;
  const scope = [world, seller, assignedUser, assignedSubject];
  const { rows } = await db.query<{ id: string; user_id: string | null }>(
    grants,
    scope,
  );
  const [grant] = rows;
  if (rows.length !== 1 || !grant?.user_id) return;
  // 退会処理と同じく、利用者を押さえてから登録を確かめる。
  const eligible = await db.query(
    "SELECT 1 FROM app_user WHERE id=$1 AND NOT banned FOR SHARE",
    [grant.user_id],
  );
  if (!eligible.rowCount) return;
  const { rows: locked } = await db.query<{
    id: string;
    user_id: string | null;
  }>(`${grants} FOR SHARE OF s FOR KEY SHARE OF a`, scope);
  if (
    locked.length !== 1 ||
    locked[0]?.id !== grant.id ||
    locked[0].user_id !== grant.user_id
  )
    return;
  if (assignment) {
    // 担当変更と同じ順序で登録を押さえ、読み始めた時の担当を照合する。
    const current = await db.query(
      `SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2 AND controller='bot'
         AND user_id=$3 AND assignment_id IS NOT DISTINCT FROM $4 FOR SHARE`,
      [world, seller, assignedUser, assignment.assignment_id],
    );
    if (!current.rowCount) return;
  }
  return grant.id;
}

// 成立時の登録で本人を確かめ、今の操作権限はその時点の登録で確かめる。
export async function readInstantPurchaseSeller(
  db: Db,
  {
    world,
    actor,
    user,
    id,
  }: { world: string; actor: string; user: string; id: string },
) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM bot_request r
     JOIN world_access a ON a.id=r.instant_purchase_seller_access_id
       AND a.construction_id=r.world_id AND a.actor_id=$3 AND a.role='player'
     JOIN world_subject s ON s.id=a.subject_id AND s.user_id=$4
     JOIN app_user u ON u.id=s.user_id AND NOT u.banned
     LEFT JOIN bot_npc n ON n.world_id=r.world_id AND n.actor_id=a.actor_id
     WHERE r.id=$1 AND r.world_id=$2 AND r.command='demand'
       AND r.actor_id<>a.actor_id
       AND r.result->>'state'='accepted' AND r.result->>'commitId'=r.id::text
       AND 1=(
         SELECT count(*) FROM (
           SELECT 1 FROM world_access current_grant
           JOIN world_subject current_subject ON current_subject.id=current_grant.subject_id
             AND current_subject.user_id=$4 AND current_subject.active
           WHERE current_grant.construction_id=r.world_id AND current_grant.actor_id=a.actor_id
             AND current_grant.role='player'
             AND (n.actor_id IS NULL OR
               (n.controller='bot' AND n.user_id=$4 AND current_subject.id=$5))
           LIMIT 2
         ) grants
       )`,
    [id, world, actor, user, tradeAssignmentSubject(world, actor, user)],
  );
  return !!rowCount;
}

// 受付者の最初の権限が現在の割当なら、受付後に別の担当を経て同じ割当に戻ることはできない。
export const firstTradeAssignmentQuery = (user: string, subject: string) =>
  `SELECT 1 FROM bot_npc n
     JOIN operation_audit a ON a.request_id=n.assignment_id
     LEFT JOIN LATERAL (
       SELECT count(*) AS count, bool_and(p.decided_by IS NOT NULL AND p.decided_by<>${user}) AS other_decider
       FROM (SELECT decided_by FROM npc_promotion
         WHERE world_id=$1 AND npc_id=$2 AND state='approved' LIMIT 2) p
     ) promotion ON true
     WHERE n.world_id=$1 AND n.actor_id=$2 AND n.controller='bot' AND n.user_id=${user}
       AND NOT COALESCE(n.summoned,false)
       AND a.operation='npcs.put' AND a.outcome='accepted'
       AND a.details->>'actorId'=$2::uuid::text AND a.details->>'userId'=${user}::uuid::text
       AND a.details->>'controller'='bot'
       AND (promotion.count=1 AND promotion.other_decider
         OR promotion.count=0 AND EXISTS (SELECT 1 FROM world_join j
           WHERE j.construction_id=$1 AND j.actor_id=$2 AND j.state='ready'))
       AND EXISTS (SELECT 1 FROM world_access p JOIN world_subject s ON s.id=p.subject_id
         WHERE p.construction_id=$1 AND p.actor_id=$2 AND p.role='player'
           AND s.id=${subject} AND s.user_id=${user} AND s.active)
       AND NOT EXISTS (SELECT 1 FROM world_access p JOIN world_subject s ON s.id=p.subject_id
         WHERE p.construction_id=$1 AND p.actor_id=$2 AND p.role='player'
           AND s.user_id=${user} AND s.id<>${subject})
       AND NOT EXISTS (SELECT 1 FROM operation_audit other
         WHERE other.operation='npcs.put' AND other.outcome='accepted' AND other.details->>'actorId'=$2::uuid::text
           AND other.details->>'userId'=${user}::uuid::text AND other.request_id<>n.assignment_id)
       AND NOT EXISTS (SELECT 1 FROM operation_audit incomplete
         WHERE incomplete.operation='npcs.put' AND incomplete.outcome='accepted' AND incomplete.details->>'actorId'=$2::uuid::text
           AND incomplete.details->>'controller'='bot' AND incomplete.details->>'userId' IS NULL)
     LIMIT 1`;

// 成立前に担当の行を押さえて確認する。
export async function firstTradeAssignment(
  db: Db,
  world: string,
  actor: string,
  user: string,
) {
  const { rowCount } = await db.query(firstTradeAssignmentQuery("$3", "$4"), [
    world,
    actor,
    user,
    tradeAssignmentSubject(world, actor, user),
  ]);
  return !!rowCount;
}

// 承認の受付時刻だけで成立を推定しない。申請IDと成立の結果を照合する。
const approvalApplication = `COALESCE(
  CASE WHEN result->>'state'='accepted' THEN result->>'applicationId' END,
  CASE WHEN result#>>'{application,state}'='confirmed' THEN result#>>'{application,applicationId}' END
)`;
export const tradeApprovalIndex = `CREATE INDEX IF NOT EXISTS bot_request_trade_approval_owner
  ON bot_request(world_id,actor_id,(${approvalApplication}),user_id NULLS FIRST,received_at) WHERE command='receive';`;

export const tradeApprovalRequests = (
  id: string,
  world: string,
  actor: string,
) =>
  `SELECT id,user_id FROM bot_request
   WHERE world_id=${world} AND actor_id=${actor} AND command='receive'
     AND ${approvalApplication}=${id}::text`;

// 時刻を渡さなければ、成立した承認を受付時刻で絞らずに探す。
export const tradeApprovals = (
  id: string,
  world: string,
  actor: string,
  at?: string,
  opened?: string,
) => {
  const matching = opened
    ? `SELECT id,user_id FROM bot_request
       WHERE world_id=${world} AND actor_id=${actor} AND command='receive'
         AND received_at BETWEEN ${opened}::timestamptz AND ${at}::timestamptz
         AND (${approvalApplication}=${id}::text OR (
           result#>>'{application,state}'='waiting'
           AND result#>>'{application,applicationId}'=${id}::text
           AND result#>>'{decision,choice}'='approve'
           AND result#>>'{decision,applicationId}'=${id}::text
         ))`
    : `${tradeApprovalRequests(id, world, actor)}
       AND received_at ${at ? `BETWEEN ${at}::timestamptz-interval '1 hour' AND ${at}` : "IS NOT NULL"}`;
  // 索引の両端が同じ利用者なら、途中の承認もその利用者。利用者不明の行も両端の比較に含める。
  return `SELECT first_approval.id,first_approval.user_id
   FROM (${matching} ORDER BY user_id NULLS FIRST LIMIT 1) first_approval
   CROSS JOIN (${matching} ORDER BY user_id DESC NULLS LAST LIMIT 1) last_approval
   WHERE first_approval.user_id=last_approval.user_id
     AND NOT EXISTS (SELECT 1 FROM (${matching}) candidate
       WHERE ${tradeStepExists("candidate.id", world, actor)})`;
};
