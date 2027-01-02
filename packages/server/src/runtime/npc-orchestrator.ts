import type pg from "pg";
import { randomUUID } from "node:crypto";
import {
  ItemOutcome,
  NpcMemoryQuery,
  NpcMemoryChoice,
  NpcTaskChoice,
  type NpcGuidelines,
  type NpcMemoryChange,
  type NpcPlanStep,
  type NpcTaskCommand,
  type NpcTaskKind,
  type NpcTaskProof,
  type NpcTaskState,
  type NpcTaskWait,
} from "@gestaloka/contracts";
import { z } from "zod";
import { AccessError } from "../http/access-error.js";
import { derivedId } from "../world/model.js";
import { indexNpcMemory, memorySearchSchema } from "./npc-memory-search.js";
import {
  matchConversationTasks,
  type TaskStatement,
} from "./npc-conversation-task.js";
import {
  orderProductionStatus,
  type OrderProductionEvidence,
} from "./npc-task-result.js";
import { defineSchema } from "../schema.js";

type Db = Pick<pg.Pool, "query">;
// 待ち条件の scheduled は項目の有無で読むので、付けるのは true のときだけにする。
const savedWait = (wait: Wait | undefined) =>
  wait?.kind === "time" && !wait.scheduled
    ? { kind: wait.kind, at: wait.at }
    : (wait ?? null);
const replyDeadline = (now: Date) =>
  new Date(+now + 7 * 86_400_000).toISOString();
type MemoryChange = z.infer<typeof NpcMemoryChoice>;
type Wait =
  | z.infer<typeof NpcTaskWait>
  | { kind: "receipt" | "arrival" | "task"; id: string };
type State = z.infer<typeof NpcTaskState>;
type Kind = z.infer<typeof NpcTaskKind>;
type OrderResult = {
  requestId: string;
  outcome: string;
  method?: string;
  itemId?: string;
  count?: number;
  // 用意した品を本人の手元でなく、登録した保管先に置いた場合の置き場所。
  holderId?: string;
  // 注文主が持つ品を充てた場合の、品の呼称と根拠にした注文主の発言。
  label?: string;
  confirmation?: OrderRequest;
  // 受け渡しに添えた代価のうち、注文主から本人に移った分。分けて渡した注文の精算済みの額を判断に示す。
  paid?: { label: string; count: number };
};
export type OrderRequest = { ref: string; customerId: string; text: string };
// 条件を示しただけの注文は acceptedAt を持たず、用件としては完了にしておく。
type OrderRecord = {
  quotedAt?: string;
  acceptedAt?: string;
  request: OrderRequest;
  production?: OrderResult;
  receipt?: OrderResult;
};
export type OrderAction =
  | {
      kind: "accept" | "quote";
      orders: {
        request: OrderRequest;
        itemLabel: string;
        count?: number | undefined;
        terms: string;
        plan?: NpcPlanStep[] | undefined;
      }[];
    }
  | { kind: "production"; holderId?: string }
  | { kind: "receipt" }
  | {
      kind: "settle";
      request: OrderRequest;
      item: { id: string; label: string; count?: number | undefined };
    };
export type NpcTaskRow = {
  recovery: boolean;
  // 届いたメモへの対応を決める用件。終わりを相手に知らせない。
  answering: boolean;
  demanded_at: string | null;
  id: string;
  world_id: string;
  actor_id: string;
  kind: Kind;
  state: State;
  version: number;
  purpose: string;
  terms: string | null;
  completion: string;
  proof: z.infer<typeof NpcTaskProof> | null;
  directive: string | null;
  counterpart_id: string | null;
  parent_id: string | null;
  wait: Wait | null;
  evidence: object | null;
  order_record: OrderRecord | null;
  decision_id: string | null;
  // 段取りと、次に実行する手順の番号（ADR-212）。
  plan: { steps: NpcPlanStep[]; next: number } | null;
};
export type NpcScope = { world_id: string; actor_id: string };
export type NpcClaim = NpcScope & {
  assignment_id: string;
  work_claim: string;
  guidelines: z.infer<typeof NpcGuidelines>;
  guidelines_version: number;
};
const taskMemorySource = z.strictObject({
  recordId: z.string(),
  number: z.number().int().positive(),
  speakerId: z.uuid(),
});
const taskMemorySources = z.array(taskMemorySource);
type TaskMemorySource = z.infer<typeof taskMemorySource>;
const TaskMemoryChoice = z.strictObject({
  heard: z
    .array(
      z.strictObject({
        ref: z.string(),
        text: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .regex(/^[^\r\n]+$/),
      }),
    )
    .min(1)
    .max(8),
  keep: z.array(z.number().int().positive()).max(8).optional(),
});
const npcUpdates = z.strictObject({
  task: NpcTaskChoice.optional(),
  remember: NpcMemoryChoice.optional(),
});
export const NpcUpdatesWithoutTaskSpeech = npcUpdates.extend({
  taskRef: z
    .string()
    .regex(/^\d+\.\d+$/)
    .optional(),
});
export const NpcUpdates = NpcUpdatesWithoutTaskSpeech.extend({
  remember: z.union([NpcMemoryChoice, TaskMemoryChoice]).optional(),
});
// 単独・裁定用件の進捗は判断開始時に対象と版が決まっている。子用件の作成には明示した親を使う。
export const ErrandTaskChoice = z.discriminatedUnion("action", [
  NpcTaskChoice.options[0],
  NpcTaskChoice.options[1].omit({ taskId: true, expectedVersion: true }),
]);
export function npcTurnUpdates(errand?: Pick<NpcTaskRow, "id" | "version">) {
  if (!errand) return NpcUpdates;
  return NpcUpdates.extend({
    task: z
      .preprocess(
        (task) =>
          task &&
          typeof task === "object" &&
          "action" in task &&
          task.action === "progress"
            ? { ...task, taskId: errand.id, expectedVersion: errand.version }
            : task,
        NpcTaskChoice,
      )
      .optional(),
  });
}
export type NpcWork = {
  claim: Omit<NpcClaim, "guidelines">;
  task?: { id: string; version: number };
  taskRef?: string;
  solo: boolean;
  // 規則で断られた操作のあとに手番を渡している。待ちにせず、理由だけを記帳する。
  refused?: true;
  // この操作が実行する段取りの手順の番号。成立か受領待ちで次の手順へ進める（ADR-212）。
  planStep?: number;
  revision?: number;
  updates?: z.infer<typeof npcUpdates>;
  taskMemory?: { id: string; statements: TaskMemorySource[] };
  orderAction?: OrderAction;
  orderProgress?: Extract<
    z.infer<typeof NpcTaskChoice>,
    { action: "progress" }
  >;
};
type TaskFilter = {
  worldId: string;
  actorId?: string | undefined;
  taskId?: string | undefined;
  kind?: Kind | undefined;
  state?: State | undefined;
  after?: string | undefined;
  stepsBefore?: { at: string; id: string } | undefined;
};
type Result = Record<string, unknown>;
// 申請文や所持束のIDを使わず、同じ宛先に渡す同じ品の数量を照合する。
const taskTransfers = (items: string, sender: string) => `
  SELECT (i->'holding'->>'toId')::uuid AS recipient, i->>'label' AS label,
         sum(coalesce((i->>'count')::bigint,1)) AS quantity
  FROM jsonb_array_elements(${items}) i
  WHERE i->'holding'->>'fromId'=${sender}::text
    AND i->'holding'->>'toId' IS DISTINCT FROM ${sender}::text
  GROUP BY 1,2`;
const conflict = (message: string): never => {
  throw new AccessError(409, "NPC_WORK_CHANGED", message);
};
const asScope = (world_id: string, actor_id: string): NpcScope => ({
  world_id,
  actor_id,
});
const taskView = (row: NpcTaskRow) => ({
  id: row.id,
  actorId: row.actor_id,
  kind: row.kind,
  state: row.state,
  version: row.version,
  purpose: row.purpose,
  terms: row.terms,
  completion: row.completion,
  proof: row.proof,
  directive: row.directive,
  counterpartId: row.counterpart_id,
  parentId: row.parent_id,
  wait: row.wait,
  evidence: row.evidence,
  plan: row.plan,
});

function orderResult(
  row: NpcTaskRow,
  stage: "production" | "receipt",
  requestId: string,
  outcome: string,
  items: unknown,
  holder = row.order_record?.production?.holderId ?? row.actor_id,
  // 受領で品と引き換えに移った代価。手番内と時間差のどちらの受領も同じ形で渡る。
  payment?: unknown,
): OrderResult {
  const proof = row.proof;
  const matched =
    proof?.kind === "item" && outcome === "accepted"
      ? (z
          .array(ItemOutcome)
          .safeParse(items)
          .data?.filter(
            (i) =>
              i.label === proof.label &&
              // 受領は、注文主に渡った同じ呼称の品で確かめる。用意の記録は求めない（ADR-154）。
              (stage === "production"
                ? i.holding?.fromId === null
                : i.holding?.toId === proof.toId),
          ) ?? [])
      : [];
  // 複数の束に分けて渡った品は、合わせた数で確かめる。
  const count = matched.reduce((sum, i) => sum + (i.count ?? 1), 0);
  const item =
    proof?.kind === "item" && count >= (proof.count ?? 1)
      ? matched[0]
      : undefined;
  const paid = z
    .object({ label: z.string(), count: z.int(), from: z.uuid(), to: z.uuid() })
    .safeParse(payment).data;
  // 作った品は、届いた先（手元・保管先・その場）から渡す（ADR-148）。
  if (stage === "production" && item?.holding) holder = item.holding.toId;
  return {
    requestId,
    outcome,
    ...(item && { itemId: item.itemId, count }),
    ...(holder !== row.actor_id && { holderId: holder }),
    ...(item &&
      paid?.from === proof?.toId &&
      paid?.to === row.actor_id && {
        paid: { label: paid.label, count: paid.count },
      }),
  };
}

const needsItem = (task: NpcTaskRow) =>
  !!task.order_record ||
  task.proof?.kind === "item" ||
  task.kind === "procurement";

export class NpcOrchestrator {
  constructor(
    readonly pool: pg.Pool,
    readonly now: () => Date,
    // 通知に載せる担当NPCの名前。
    readonly name: (
      world: string,
      actor: string,
    ) => Promise<string | undefined> = async () => undefined,
  ) {}

  // 進まなかった手番の用件は、1時間後に選び直す。
  #stalled(): Wait {
    return {
      kind: "time",
      at: new Date(+this.now() + 3_600_000).toISOString(),
    };
  }

  async setup() {
    await defineSchema(
      this.pool,
      `
      ALTER TABLE bot_npc ADD COLUMN IF NOT EXISTS work_due timestamptz DEFAULT '-infinity';
      ALTER TABLE bot_npc ADD COLUMN IF NOT EXISTS work_claim uuid, ADD COLUMN IF NOT EXISTS work_until timestamptz;
      ALTER TABLE bot_npc ADD COLUMN IF NOT EXISTS guidelines jsonb NOT NULL DEFAULT '[]',
        ADD COLUMN IF NOT EXISTS guidelines_version integer NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS bot_npc_work_due ON bot_npc ((coalesce(work_until,work_due)),world_id,actor_id)
        WHERE controller='server' AND coalesce(work_until,work_due) IS NOT NULL;
      CREATE TABLE IF NOT EXISTS npc_task (
        id uuid PRIMARY KEY, world_id uuid NOT NULL, actor_id uuid NOT NULL,
        FOREIGN KEY(world_id,actor_id) REFERENCES bot_npc(world_id,actor_id) ON DELETE CASCADE,
        kind text NOT NULL, state text NOT NULL, version integer NOT NULL DEFAULT 1,
        purpose text NOT NULL, terms text, completion text NOT NULL,
        counterpart_id uuid, parent_id uuid REFERENCES npc_task(id) ON DELETE SET NULL,
        proof jsonb, directive text, wait jsonb, next_at timestamptz, evidence jsonb,
        notice_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS npc_task_owner ON npc_task(world_id,actor_id,id);
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS order_record jsonb;
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS decision_id uuid REFERENCES operator_decision(id);
      DROP INDEX IF EXISTS npc_task_human_pending;
      CREATE INDEX IF NOT EXISTS npc_order_recent ON npc_task(world_id,actor_id,counterpart_id,(coalesce(order_record->>'acceptedAt',order_record->>'quotedAt')) DESC,id)
        WHERE order_record IS NOT NULL;
      DROP INDEX IF EXISTS npc_order_customer;
      DROP INDEX IF EXISTS npc_order_product;
      CREATE INDEX IF NOT EXISTS npc_task_inbox ON npc_task(world_id,kind,state,id);
      DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='npc_task'::regclass AND attname='recovery' AND NOT attisdropped) THEN
          ALTER TABLE npc_task ADD COLUMN recovery boolean NOT NULL DEFAULT false;
          UPDATE bot_npc n SET work_due='-infinity' FROM world_construction w
            WHERE n.controller='server' AND n.world_id=w.id AND jsonb_array_length(w.needs)>0;
        END IF;
      END $$;
      CREATE UNIQUE INDEX IF NOT EXISTS npc_task_recovery ON npc_task(world_id,actor_id) WHERE recovery;
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS demanded_at timestamptz;
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS answering boolean NOT NULL DEFAULT false;
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS reply_to uuid;
      -- 用件の段取りと、次に実行する手順の番号（ADR-212）。
      ALTER TABLE npc_task ADD COLUMN IF NOT EXISTS plan jsonb;
      DROP INDEX IF EXISTS npc_task_priority;
      CREATE INDEX IF NOT EXISTS npc_task_ready_priority ON npc_task(world_id,actor_id,demanded_at NULLS LAST,recovery DESC,id) WHERE state='ready';
      DROP INDEX IF EXISTS npc_task_ready;
      CREATE INDEX IF NOT EXISTS npc_task_open ON npc_task(world_id,actor_id,id) WHERE state IN ('ready','waiting');
      CREATE INDEX IF NOT EXISTS npc_task_time ON npc_task(world_id,actor_id,next_at) WHERE next_at IS NOT NULL;
      CREATE INDEX IF NOT EXISTS npc_task_wait ON npc_task(world_id,(wait->>'kind'),(wait->>'id'),actor_id) WHERE state='waiting';
      DROP INDEX IF EXISTS npc_task_operator_notice;
      -- 廃止した相談の用件は取り消し、接触・手動・相談・来訪・返信を待つ用件は今の時刻の時刻待ちに移して一度ずつ実行させる（ADR-154）。
      UPDATE npc_task SET state='cancelled',wait=NULL,next_at=NULL,version=version+1
        WHERE kind='consultation' AND state IN ('ready','waiting');
      WITH moved AS (
        UPDATE npc_task SET wait=jsonb_build_object('kind','time','at',
            to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),next_at=now(),version=version+1
          WHERE state='waiting' AND wait->>'kind' IN ('contact','manual','consultation','visit','reply')
          RETURNING world_id,actor_id
      ) UPDATE bot_npc n SET work_due='-infinity' FROM moved m
          WHERE n.world_id=m.world_id AND n.actor_id=m.actor_id;
      -- 同行の待機の期限までに起きる予定を持たせる（ADR-176）。
      UPDATE bot_npc n SET work_due=c.wait_until FROM bot_companion c
        WHERE c.world_id=n.world_id AND c.npc_id=n.actor_id AND n.controller='server'
          AND (n.work_due IS NULL OR n.work_due>c.wait_until);
      -- 待機中の用件は、再開の時刻か、受領・到着・子の用件のどれかに結び付く（ADR-154）。以前の行は検査しない。
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_constraint WHERE conname='npc_task_wait' AND conrelid='npc_task'::regclass AND position('visit' in pg_get_constraintdef(oid))>0) THEN
          ALTER TABLE npc_task DROP CONSTRAINT npc_task_wait;
        END IF;
        IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname='npc_task_wait' AND conrelid='npc_task'::regclass) THEN
          ALTER TABLE npc_task ADD CONSTRAINT npc_task_wait CHECK (state<>'waiting'
            OR (wait->>'kind' IN ('receipt','arrival','task') AND wait ? 'id')
            OR (wait->>'kind'='time' AND next_at IS NOT NULL)) NOT VALID;
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS npc_task_step (
        id uuid PRIMARY KEY, world_id uuid NOT NULL, actor_id uuid NOT NULL,
        FOREIGN KEY(world_id,actor_id) REFERENCES bot_npc(world_id,actor_id) ON DELETE CASCADE,
        task_id uuid REFERENCES npc_task(id) ON DELETE SET NULL, input jsonb,
        choice jsonb, outcome jsonb, at timestamptz NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS npc_task_pending_step ON npc_task_step(world_id,actor_id) WHERE outcome IS NULL;
      CREATE INDEX IF NOT EXISTS npc_task_steps ON npc_task_step(task_id,at DESC,id DESC);
      ALTER TABLE npc_task_step ADD COLUMN IF NOT EXISTS result jsonb, ADD COLUMN IF NOT EXISTS turn text;
      CREATE INDEX IF NOT EXISTS npc_task_memo_recipient ON npc_task_step(task_id,(input#>>'{participants,0}'),at DESC,id DESC)
        WHERE input->>'command'='memo' AND result ? 'applicationId';
      CREATE INDEX IF NOT EXISTS npc_task_step_receipt ON npc_task_step(task_id,(result->>'state'),at DESC,id DESC) WHERE result ? 'applicationId';
      CREATE INDEX IF NOT EXISTS npc_task_step_observation ON npc_task_step(task_id,at DESC,id DESC)
        WHERE result ? 'observation' AND outcome->>'succeeded'='true';
      CREATE INDEX IF NOT EXISTS npc_task_step_refused_use ON npc_task_step(world_id,actor_id,at DESC,id DESC) WHERE outcome ? 'basis';
      CREATE INDEX IF NOT EXISTS npc_task_step_recent ON npc_task_step(world_id,actor_id,at DESC,id DESC)
        WHERE input IS NOT NULL AND outcome IS NOT NULL;
      -- 段取りから作った予約の開始を、期間で読む（reservationOutcomes.read）。
      CREATE INDEX IF NOT EXISTS npc_plan_start ON npc_task_step(world_id,at,id) WHERE outcome->>'command'='plan';
       DO $$ BEGIN
         IF to_regclass('npc_task_transfer') IS NULL THEN
           CREATE TABLE npc_task_transfer (
             task_id uuid NOT NULL REFERENCES npc_task(id) ON DELETE CASCADE,
             recipient uuid NOT NULL, label text NOT NULL, quantity bigint NOT NULL,
             request_id uuid NOT NULL, accepted boolean NOT NULL DEFAULT false,
             PRIMARY KEY(task_id,recipient,label,quantity)
           );
           INSERT INTO npc_task_transfer(task_id,recipient,label,quantity,request_id,accepted)
           SELECT t.id, m.recipient, m.label, m.quantity, s.id, status.state='accepted'
           FROM npc_task_step s JOIN npc_task t ON t.id=s.task_id
           LEFT JOIN play_application a ON a.id=s.id
           LEFT JOIN bot_session b ON b.id=(s.result->>'sessionId')::uuid
             AND b.data#>>'{receiving,id}'=s.id::text
           CROSS JOIN LATERAL (SELECT coalesce(a.result->>'state',s.result->>'state') AS state) status
           CROSS JOIN LATERAL (${taskTransfers(
             "coalesce(a.share->'items',b.data#>'{receiving,items}',s.result->'items','[]'::jsonb)",
             "s.actor_id",
           )}) m
           WHERE t.order_record IS NULL AND s.input->>'command' IN ('apply','update')
             AND s.result->>'applicationId'=s.id::text
             AND (status.state='accepted' OR (status.state='receiving' AND b.id IS NOT NULL)
               OR (status.state='pending' AND a.id IS NOT NULL))
           ORDER BY (status.state='accepted') DESC,s.at,s.id
           ON CONFLICT DO NOTHING;
           CREATE INDEX npc_task_transfer_request ON npc_task_transfer(request_id) WHERE NOT accepted;
           CREATE INDEX npc_task_transfer_accepted ON npc_task_transfer(task_id,recipient,label,quantity) WHERE accepted;
         END IF;
       END $$;
      CREATE TABLE IF NOT EXISTS npc_memory (
        world_id uuid NOT NULL, actor_id uuid NOT NULL,
        FOREIGN KEY(world_id,actor_id) REFERENCES bot_npc(world_id,actor_id) ON DELETE CASCADE,
        id uuid NOT NULL, version integer NOT NULL, current boolean NOT NULL DEFAULT true,
        book text NOT NULL, label text NOT NULL, text text NOT NULL, fields jsonb,
        refs uuid[] NOT NULL, links uuid[] NOT NULL, source jsonb NOT NULL, at timestamptz NOT NULL,
        PRIMARY KEY(world_id,actor_id,id,version)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS npc_memory_current ON npc_memory(world_id,actor_id,id) WHERE current;
      CREATE INDEX IF NOT EXISTS npc_memory_book ON npc_memory(world_id,actor_id,book,id) WHERE current;
      CREATE UNIQUE INDEX IF NOT EXISTS npc_memory_case_task ON npc_memory(world_id,actor_id,(source->>'caseTaskId')) WHERE current AND source ? 'caseTaskId';
      CREATE INDEX IF NOT EXISTS npc_memory_recent_case ON npc_memory(world_id,actor_id,at DESC,id) WHERE current AND source ? 'caseTaskId';
      CREATE INDEX IF NOT EXISTS npc_memory_refs ON npc_memory USING gin(refs) WHERE current;
      CREATE INDEX IF NOT EXISTS npc_memory_links ON npc_memory USING gin(links) WHERE current;
      CREATE INDEX IF NOT EXISTS npc_memory_recent ON npc_memory(world_id,actor_id,at DESC) WHERE current;
      ${memorySearchSchema}
      CREATE INDEX IF NOT EXISTS npc_task_open_peer ON npc_task(world_id,actor_id,counterpart_id,id) WHERE state IN ('ready','waiting');`,
    );
    await this.pool.query(
      "CREATE INDEX IF NOT EXISTS bot_record_actor_chat ON bot_record(actor_id,chat_id)",
    );
  }

  static async wake(db: Db, world: string, actors: string[], at?: string) {
    // The worker compares due times with the application clock, which may lag the database clock.
    if (actors.length)
      await db.query(
        `UPDATE bot_npc SET work_due=least(work_due,$3::timestamptz)
         WHERE world_id=$1 AND actor_id=ANY($2::uuid[]) AND controller='server'`,
        [world, actors, at ?? new Date()],
      );
  }

  async due(world?: string) {
    return (
      await this.pool.query<NpcScope & { due: Date | number }>(
        `SELECT world_id,actor_id,coalesce(work_until,work_due) AS due FROM bot_npc WHERE controller='server'
         AND coalesce(work_until,work_due)<=$1 AND ($2::uuid IS NULL OR world_id=$2)
         ORDER BY coalesce(work_until,work_due),world_id,actor_id LIMIT 32`,
        [this.now(), world ?? null],
      )
    ).rows;
  }

  async claim({ world_id, actor_id }: NpcScope) {
    const at = this.now();
    return (
      await this.pool.query<NpcClaim>(
        `UPDATE bot_npc SET work_due=NULL,work_claim=$3,work_until=$4
         WHERE world_id=$1 AND actor_id=$2 AND controller='server' AND coalesce(work_until,work_due)<=$5
         RETURNING world_id,actor_id,work_claim,assignment_id,guidelines,guidelines_version`,
        [world_id, actor_id, randomUUID(), new Date(+at + 300_000), at],
      )
    ).rows[0];
  }

  async release(claim: NpcClaim, retry: boolean) {
    await this.pool.query(
      `UPDATE bot_npc n SET work_claim=NULL,work_until=NULL,work_due=least(
        work_due,$4::timestamptz,
        (SELECT min(next_at) FROM npc_task t WHERE t.world_id=n.world_id AND t.actor_id=n.actor_id AND next_at IS NOT NULL),
        (SELECT wait_until FROM bot_companion c WHERE c.world_id=n.world_id AND c.npc_id=n.actor_id)
      ) WHERE world_id=$1 AND actor_id=$2 AND work_claim=$3`,
      [
        claim.world_id,
        claim.actor_id,
        claim.work_claim,
        retry ? this.now() : null,
      ],
    );
  }

  async lock(db: Db, work: NpcWork) {
    const {
      world_id,
      actor_id,
      work_claim,
      assignment_id,
      guidelines_version,
    } = work.claim;
    const row = await db.query(
      `SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2 AND work_claim=$3
         AND assignment_id=$4 AND guidelines_version=$5 AND controller='server' FOR UPDATE`,
      [world_id, actor_id, work_claim, assignment_id, guidelines_version],
    );
    if (!row.rowCount)
      conflict("NPCの担当・行動指針または実行担当が変わりました");
    if (work.task)
      await this.#task(db, work.claim, work.task.id, work.task.version);
  }

  async ready(
    scope: NpcScope,
    needs: boolean,
    away = false,
    full = false,
    peers: string[] = [],
  ) {
    // 同席者のいない場で進むのは、段取りのある用件、回復の用件、届いたメモへの対応だけ（ADR-212）。
    const planned = peers.length
      ? ""
      : "AND (recovery OR answering OR plan IS NOT NULL)";
    const { world_id, actor_id } = scope;
    await this.pool.query(
      `WITH due AS (
         SELECT id FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND next_at<=$3 ORDER BY next_at,id LIMIT 32
       ) UPDATE npc_task t SET state='ready',wait=NULL,next_at=NULL,version=version+1,
         evidence=jsonb_build_object('kind','time','at',t.next_at)
         FROM due WHERE t.id=due.id AND t.next_at<=$3`,
      [world_id, actor_id, this.now()],
    );
    // 共有グラフの本人の状態を正本とし、発生した欲求、満杯の手、ほかに進める用件が
    // ないままホームを離れていることを、本人の状態を戻す一つの用件にまとめる。
    // 同席者を相手にした用件は、待機中でもその場で進められるので、進める用件に数える。
    const own =
      needs ||
      full ||
      (away &&
        !(
          await this.pool.query(
            `SELECT 1 FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND NOT recovery
              AND ((state='ready' ${planned}) OR (state='waiting' AND counterpart_id=ANY($3::uuid[]))) LIMIT 1`,
            [world_id, actor_id, peers],
          )
        ).rowCount);
    if (own)
      await this.pool.query(
        `INSERT INTO npc_task(id,world_id,actor_id,kind,state,purpose,completion,recovery)
         VALUES(gen_random_uuid(),$1,$2,'work','ready',$3,$4,true)
         ON CONFLICT(world_id,actor_id) WHERE recovery DO UPDATE SET
           state='ready',purpose=EXCLUDED.purpose,completion=EXCLUDED.completion,
           version=npc_task.version+1,wait=NULL,next_at=NULL,evidence=NULL
           WHERE npc_task.state IN ('completed','cancelled') OR npc_task.purpose<>EXCLUDED.purpose`,
        [
          world_id,
          actor_id,
          ...(needs
            ? ["発生中の自分の欲求を満たす", "発生中の欲求がすべて解消する"]
            : full
              ? [
                  "手が満杯なので、手元の所持品を整理して空きを作る",
                  "手に空きができる",
                ]
              : ["ホームへ戻るか、出先で過ごすかを決める", "ホームに戻る"]),
        ],
      );
    else
      await this.pool.query(
        `UPDATE npc_task SET state='completed',version=version+1,wait=NULL,next_at=NULL
         WHERE world_id=$1 AND actor_id=$2 AND recovery AND state IN ('ready','waiting')`,
        [world_id, actor_id],
      );
    return (
      await this.pool.query<NpcTaskRow>(
        `SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND state='ready' ${planned}
         ORDER BY demanded_at NULLS LAST,recovery DESC,id LIMIT 1`,
        [world_id, actor_id],
      )
    ).rows[0];
  }

  indexMemory() {
    return indexNpcMemory(this.pool);
  }

  async conversationTasks(scope: NpcScope, dialogue: TaskStatement[]) {
    const peers = [...new Set(dialogue.map((line) => line.speaker))];
    if (!peers.length) return { matches: [] };
    const ids = [
      ...new Set(
        dialogue.flatMap(
          ({ text }) =>
            text.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi) ??
            [],
        ),
      ),
    ].slice(0, 8);
    const { rows } = await this.pool.query<NpcTaskRow>(
      `SELECT t.* FROM unnest($3::uuid[]) p(id) CROSS JOIN LATERAL (
        SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND counterpart_id=p.id
          AND state IN ('ready','waiting') ORDER BY id LIMIT 8
      ) t
      UNION
      SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND counterpart_id=ANY($3::uuid[])
        AND id=ANY($4::uuid[]) AND (state IN ('ready','waiting','completed') OR order_record IS NOT NULL)`,
      [scope.world_id, scope.actor_id, peers, ids],
    );
    const matches = await matchConversationTasks(dialogue, rows);
    const active = matches.filter(
      ({ row }) =>
        (row.state === "ready" || row.state === "waiting") &&
        !row.order_record?.production?.itemId &&
        row.order_record?.production?.outcome !== "pending",
    );
    const latest = rows.filter(
      (row) => row.counterpart_id === dialogue.at(-1)?.speaker,
    );
    const unique =
      latest.length === 1 && latest[0]?.state === "ready"
        ? latest[0]
        : undefined;
    return {
      matches,
      selected:
        (
          active[0] ??
          matches.find(
            ({ row }) => row.state === "ready" || row.state === "waiting",
          )
        )?.row ?? unique,
    };
  }

  async activeTask(scope: NpcScope, id: string) {
    return (
      await this.pool.query<NpcTaskRow>(
        `SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND id=$3 AND state IN ('ready','waiting')`,
        [scope.world_id, scope.actor_id, id],
      )
    ).rows[0];
  }

  async context(scope: NpcScope, selected?: NpcTaskRow) {
    const { rows } = await this.pool.query<NpcTaskRow>(
      `SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND state IN ('ready','waiting')
       AND id IS DISTINCT FROM $3 ORDER BY id LIMIT 8`,
      [scope.world_id, scope.actor_id, selected?.id ?? null],
    );
    const cases = await this.pool.query(
      `SELECT source->>'caseTaskId' AS "taskId",id,version,book,label FROM npc_memory
       WHERE world_id=$1 AND actor_id=$2 AND current AND source ? 'caseTaskId'
       ORDER BY at DESC,id LIMIT 8`,
      [scope.world_id, scope.actor_id],
    );
    return {
      ...(cases.rows.length && { cases: cases.rows }),
      selected: selected && {
        ...taskView(selected),
        settledTransfers: (
          await this.pool.query(
            `SELECT recipient,label,quantity::float8 AS count,request_id AS "requestId"
             FROM npc_task_transfer WHERE task_id=$1 AND accepted
             ORDER BY recipient,label,quantity LIMIT 8`,
            [selected.id],
          )
        ).rows,
      },
      items: rows.map(taskView),
    };
  }

  async orderProductionEvidence(scope: NpcScope, rows: NpcTaskRow[]) {
    const ids = [
      ...new Set(
        rows.flatMap((row) => {
          const id = row.order_record?.production?.requestId;
          return id ? [id] : [];
        }),
      ),
    ];
    if (!ids.length) return new Map<string, OrderProductionEvidence>();
    const { rows: evidence } = await this.pool.query<{
      id: string;
      result: unknown;
      due: Date | null;
    }>(
      `SELECT q.id,jsonb_build_object('outcome',jsonb_build_object('reason',s.result#>'{outcome,reason}')) AS result,a.due
       FROM unnest($3::uuid[]) q(id)
       LEFT JOIN npc_task_step s ON s.id=q.id AND s.world_id=$1 AND s.actor_id=$2
       LEFT JOIN bot_reservation a ON a.id=q.id AND a.world_id=$1 AND a.actor_id=$2`,
      [scope.world_id, scope.actor_id, ids],
    );
    return new Map(
      evidence.map(({ id, result, due }) => [
        id,
        { result, ...(due && { dueAt: due.toISOString() }) },
      ]),
    );
  }

  async receiptReferences(scope: NpcScope, taskIds: string[]) {
    if (!taskIds.length) return [];
    const { rows } = await this.pool.query<{ id: string }>(
      `
      SELECT hit.id FROM unnest($3::uuid[]) t(id)
      CROSS JOIN (VALUES ('accepted'),('rejected')) AS decision(state)
      CROSS JOIN LATERAL (
        SELECT result->>'applicationId' AS id FROM npc_task_step s
        WHERE s.world_id=$1 AND s.actor_id=$2 AND s.task_id=t.id
          AND result ? 'applicationId' AND result->>'state'=decision.state
        ORDER BY s.at DESC,s.id DESC LIMIT 1
      ) hit`,
      [scope.world_id, scope.actor_id, taskIds],
    );
    return rows.map(({ id }) => id);
  }

  async observations(scope: NpcScope, tasks: NpcTaskRow[]) {
    const ids = tasks
      .filter((task) => task.proof?.kind === "report")
      .map((task) => task.id);
    if (!ids.length) return new Map();
    const { rows } = await this.pool.query<{
      id: string;
      requestId: string;
      observation: unknown;
    }>(
      `SELECT t.id,step.id AS "requestId",step.result->'observation' AS observation
       FROM unnest($3::uuid[]) t(id) CROSS JOIN LATERAL (
         SELECT id,result FROM npc_task_step WHERE task_id=t.id AND world_id=$1 AND actor_id=$2
         AND result ? 'observation' AND outcome->>'succeeded'='true' ORDER BY at DESC,id DESC LIMIT 1
       ) step`,
      [scope.world_id, scope.actor_id, ids],
    );
    return new Map(rows.map(({ id, ...source }) => [id, source]));
  }

  static async notice(
    db: Db,
    world: string,
    actor: string,
    id: string,
    text: string,
  ) {
    await db.query(
      `WITH written AS (
        INSERT INTO player_notice(id,world_id,actor_id,created_at,text,kind)
        VALUES($1,$2,$3,now(),$4,'system') ON CONFLICT DO NOTHING RETURNING 1
      ) SELECT pg_notify('gestaloka_turn',$2::uuid::text||':'||$3::uuid::text) FROM written`,
      [id, world, actor, text],
    );
  }

  // 相手のいる用件の完了と取消は、担当NPCの進捗でも管理操作でも相手に知らせる。
  // 要求された用件は、待機も依頼者に知らせる。
  async #taskNotice(
    db: Db,
    task: NpcTaskRow,
    id: string,
    text: string,
    closed: boolean,
  ) {
    if (task.counterpart_id && !task.answering && (closed || task.demanded_at))
      await NpcOrchestrator.notice(
        db,
        task.world_id,
        task.counterpart_id,
        derivedId(id),
        task.demanded_at
          ? `要求した「${task.purpose}」${text}`
          : `${(await this.name(task.world_id, task.actor_id)) ?? "担当の人物"}の用件「${task.purpose}」${text}`,
      );
  }

  // 進展のない手番が3回続いた用件は取り消して、最後の経過を相手に知らせる（ADR-154）。
  // 手番の中の操作を新しい順に読み、3手番ぶんに進展がないことを確かめる。場面の開始は手番に数えない。
  async #abandon(db: Db, scope: NpcScope, id: string, requestId: string) {
    const task = await this.#task(db, scope, id);
    // 受領・到着・子の用件を待つ用件は、その結果を待っているので取り消さない。
    if (
      task.recovery ||
      (task.wait?.kind === "time" && task.wait.scheduled) ||
      (task.state !== "ready" &&
        (task.state !== "waiting" || task.wait?.kind !== "time"))
    )
      return;
    const limit = 33;
    const { rows } = await db.query<{ turn: string | null; advanced: boolean }>(
      `SELECT turn,((outcome->>'advanced')::boolean OR outcome ? 'scheduled') AS advanced FROM npc_task_step
       WHERE task_id=$1 AND turn IS NOT NULL AND outcome ? 'advanced' ORDER BY at DESC,id DESC LIMIT $2`,
      [id, limit],
    );
    const turns = new Set<string | null>();
    for (const row of rows) {
      if (turns.add(row.turn).size > 3) break;
      if (row.advanced) return;
    }
    // 3手番ぶんを読み切れなかったときは取り消さない。
    if (turns.size < 3 || (turns.size === 3 && rows.length === limit)) return;
    const note = (task.evidence as { note?: string } | null)?.note ?? "";
    await this.#progress(db, task, "cancelled", undefined, {
      requestId,
      note: `進展のない手番が3回続いたため取り消しました。${note}`,
    });
    await this.#taskNotice(
      db,
      task,
      `${requestId}:abandoned`,
      `は、進展のない手番が3回続いたため取り消されました。${note}`,
      true,
    );
    await NpcOrchestrator.event(
      db,
      scope.world_id,
      "task",
      task.id,
      { taskState: "cancelled", requestId },
      [scope.actor_id],
    );
  }

  async reserveTaskTransfer(
    db: Db,
    work: NpcWork,
    requestId: string,
    items: unknown[],
  ) {
    const change = work.orderProgress ?? work.updates?.task;
    const taskId =
      change?.action === "progress" ? change.taskId : work.task?.id;
    if (!taskId) return;
    const { rows } = await db.query<{ repeated: boolean }>(
      `WITH moves AS (${taskTransfers("$2::jsonb", "$3")}), reserved AS (
         INSERT INTO npc_task_transfer(task_id,recipient,label,quantity,request_id)
         SELECT t.id,m.recipient,m.label,m.quantity,$4 FROM npc_task t CROSS JOIN moves m
         WHERE t.id=$1 AND t.order_record IS NULL
         ON CONFLICT DO NOTHING RETURNING 1
       )
       SELECT EXISTS(SELECT FROM npc_task WHERE id=$1 AND order_record IS NULL)
         AND (SELECT count(*) FROM reserved)<>(SELECT count(*) FROM moves) AS repeated`,
      [taskId, JSON.stringify(items), work.claim.actor_id, requestId],
    );
    if (rows[0]?.repeated)
      conflict(
        "この用件で同じ相手に同じ品と数量を渡す申請は受領待ちか、確定済みです",
      );
  }

  async customerOrders(
    scope: NpcScope,
    customers: string[],
    db: Db = this.pool,
  ) {
    if (!customers.length) return [];
    return (
      await db.query<NpcTaskRow>(
        `SELECT t.* FROM unnest($3::uuid[]) AS c(id) CROSS JOIN LATERAL (
         SELECT * FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND counterpart_id=c.id AND order_record IS NOT NULL
         ORDER BY coalesce(order_record->>'acceptedAt',order_record->>'quotedAt') DESC,id LIMIT 8
       ) t`,
        [scope.world_id, scope.actor_id, customers],
      )
    ).rows;
  }

  static async event(
    db: Db,
    world: string,
    kind: "receipt" | "arrival" | "task",
    id: string,
    evidence: object,
    actors?: string[],
    // 復旧で確かめた品は判定にだけ使い、用件の根拠や注文の明細には写さない。
    recoveredItems?: ItemOutcome[],
  ) {
    const items =
      recoveredItems ??
      z.array(ItemOutcome).safeParse("items" in evidence && evidence.items)
        .data ??
      [];
    if (kind === "receipt")
      await db.query(
        "outcome" in evidence && evidence.outcome === "accepted"
          ? "UPDATE npc_task_transfer SET accepted=true WHERE request_id=$1 AND NOT accepted"
          : "DELETE FROM npc_task_transfer WHERE request_id=$1 AND NOT accepted",
        [id],
      );
    // 再開の時刻を決めずに伝えた申請が受け取られても、用件は起こさない。相手の同席か相手からの到達で再開し、どちらもなければ7日後に起きる（ADR-154・ADR-193）。
    if (
      kind === "receipt" &&
      "outcome" in evidence &&
      evidence.outcome === "accepted"
    ) {
      const at = replyDeadline(new Date());
      const told = await db.query<{ actor_id: string }>(
        `UPDATE npc_task SET wait=$4,next_at=$5,version=version+1,evidence=$3
         WHERE world_id=$1 AND state='waiting' AND wait->>'kind'='receipt' AND wait->>'id'=$2
           AND evidence->>'command'='memo' RETURNING actor_id`,
        [world, id, { kind, id, ...evidence }, { kind: "time", at }, at],
      );
      await this.wake(
        db,
        world,
        told.rows.map((row) => row.actor_id),
        at,
      );
    }
    // 相手が断った申請を待っていた用件は取り消し、送り直さない（ADR-154）。回復の用件は取り消さない。
    // 先の用件が取り消されて再開する用件は、残りの段取りを外して次の判断に回す（ADR-212）。
    const { rows } = await db.query<NpcTaskRow>(
      `UPDATE npc_task SET state=CASE WHEN $7 AND wait->>'kind'='receipt' AND NOT recovery THEN 'cancelled' ELSE 'ready' END,
         version=version+1,wait=NULL,next_at=NULL,evidence=$4,
         plan=CASE WHEN $4::jsonb->>'taskState'='cancelled' THEN NULL ELSE plan END
       WHERE world_id=$1 AND state='waiting' AND ((wait->>'kind'=$2 AND wait->>'id'=$3)
         OR (wait->>'kind'='time' AND NOT wait ? 'scheduled' AND ((recovery AND actor_id=ANY($6::uuid[]))
           -- 相手が送った申請の受領が決まったら、その相手との時刻待ちの用件を再開する。自分が送った申請の受領では再開しない。
           OR ($2='receipt' AND counterpart_id=($5::uuid[])[1]))))
         AND ($5::uuid[] IS NULL OR actor_id=ANY($5))
       RETURNING *`,
      [
        world,
        kind,
        id,
        { kind, id, ...evidence },
        actors ?? null,
        items.flatMap((item) => (item.holding ? [item.holding.toId] : [])),
        kind === "receipt" &&
          "outcome" in evidence &&
          evidence.outcome === "rejected",
      ],
    );
    if (kind === "arrival" || kind === "receipt") {
      const stage = kind === "arrival" ? "production" : "receipt";
      const result = evidence as {
        outcome: string;
        payment?: unknown;
      };
      // 注文でない用件も、完了の条件の品が渡った受領で完了にする（ADR-212）。
      const orders = rows.filter((row) =>
        row.order_record
          ? row.order_record[stage]?.requestId === id
          : stage === "receipt" &&
            !!orderResult(row, stage, id, result.outcome, items).itemId,
      );
      // 注文に結び付いていない申請で品が渡ったときは、相手・呼称・個数が合う最も古い未完了の注文の受領にする（#1260）。
      // 受領と同時に作られた品には渡し手の記録がないので、申請の送り手（actorsの先頭）を渡し手とする。
      const candidates = recoveredItems
        ? [
            ...items
              .reduce((totals, item) => {
                const key = JSON.stringify([
                  item.holding?.fromId,
                  item.holding?.toId,
                  item.label,
                ]);
                const prior = totals.get(key);
                totals.set(key, {
                  ...item,
                  count: (prior?.count ?? 0) + (item.count ?? 1),
                });
                return totals;
              }, new Map<string, ItemOutcome>())
              .values(),
          ]
        : items;
      if (kind === "receipt" && result.outcome === "accepted" && !orders.length)
        for (const item of candidates) {
          if (!item.holding) continue;
          orders.push(
            ...(
              await db.query<NpcTaskRow>(
                `UPDATE npc_task SET version=version+1,wait=NULL,next_at=NULL,evidence=$6 WHERE id=(
                   SELECT id FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND counterpart_id=$3 AND state IN ('ready','waiting')
                     AND order_record ? 'acceptedAt' AND proof->>'label'=$4 AND coalesce((proof->>'count')::bigint,1)<=$5
                   ORDER BY order_record->>'acceptedAt',id LIMIT 1 FOR UPDATE) RETURNING *`,
                [
                  world,
                  item.holding.fromId ?? actors?.[0],
                  item.holding.toId,
                  item.label,
                  item.count ?? 1,
                  { kind, id, ...evidence },
                ],
              )
            ).rows,
          );
        }
      for (const row of new Map(orders.map((row) => [row.id, row])).values()) {
        const fact = orderResult(
          row,
          stage,
          id,
          result.outcome,
          items,
          undefined,
          result.payment,
        );
        if (stage === "production" && row.order_record?.production?.method)
          fact.method = row.order_record.production.method;
        const closed = stage === "receipt" && !!fact.itemId;
        const completion = recoveredItems
          ? {
              requestId: fact.requestId,
              outcome: fact.outcome,
              itemId: fact.itemId,
            }
          : fact;
        await db.query(
          "UPDATE npc_task SET order_record=order_record || $2::jsonb, state=CASE WHEN $3 THEN 'completed' ELSE state END WHERE id=$1",
          [row.id, { [stage]: completion }, closed],
        );
        if (closed) {
          const paid =
            recoveredItems &&
            row.proof?.kind === "item" &&
            items.some(
              ({ holding }) =>
                holding?.fromId === row.counterpart_id &&
                holding?.toId === row.actor_id,
            );
          await NpcOrchestrator.ended(
            db,
            recoveredItems
              ? { ...row, purpose: row.order_record ? "注文" : "用件" }
              : row,
            "completed",
            paid
              ? "品と代価の受け取りが確定しました。"
              : "品の受け取りが確定しました。",
          );
        }
        if (kind === "arrival" && row.counterpart_id) {
          const label =
            row.proof?.kind === "item" ? row.proof.label : row.purpose;
          const text =
            result.outcome === "cancelled"
              ? `「${label}」の到着は成立していません。今回の到着予約は取り消されました。`
              : orderProductionStatus(label, fact);
          await NpcOrchestrator.notice(
            db,
            world,
            row.counterpart_id,
            derivedId(`npc-order-result:${id}:arrival:${row.counterpart_id}`),
            text,
          );
        }
        if (closed)
          await this.event(
            db,
            world,
            "task",
            row.id,
            { taskState: "completed", requestId: id },
            [row.actor_id],
          );
      }
    }
    for (const row of rows) {
      if (row.state !== "cancelled") continue;
      await NpcOrchestrator.ended(
        db,
        row,
        "cancelled",
        "相手が申請を断ったため取り消しました。",
      );
      if (row.counterpart_id && !row.answering)
        await NpcOrchestrator.notice(
          db,
          world,
          row.counterpart_id,
          derivedId(`npc-task-refused:${id}:${row.id}`),
          `「${row.purpose}」の用件は、申請が断られたため取り消されました。`,
        );
      await this.event(
        db,
        world,
        "task",
        row.id,
        { taskState: "cancelled", requestId: id },
        [row.actor_id],
      );
    }
    await this.wake(db, world, [...new Set(rows.map((r) => r.actor_id))]);
  }

  // 担当NPCに届いたメモに、応じるかを決める手番を開く（#1421）。送り手との実行可能な用件があれば、
  // 判断中の一手も新しいメモを読んで選び直すよう版を進める。同席者のいない場で判断を求めるのは対応を決める用件だけなので、
  // 実行可能で段取りのまだない対応の用件がなければ作る（ADR-212）。
  // 担当NPCどうしの送り合いが続かないよう、一つの用件から続けて届いたメモでは一度だけ作る。
  // 尋ねる側は、段取りの用件か、用件によらないメモ（プレイヤーなど）への対応の用件である。
  // 尋ねられた側の対応が送るメモでは、尋ねた本人に届いた返事にだけ作り、その返事への対応が送るメモでは作らない。
  static async memoReceived(
    db: Db,
    world: string,
    id: string,
    sender: string,
    recipients: string[],
    text: string,
  ) {
    const source = (
      await db.query<
        Pick<NpcTaskRow, "id"> & { reply: boolean; asker: string | null }
      >(
        `SELECT t.id,t.answering AND t.reply_to IS NOT NULL AS reply,o.actor_id AS asker
         FROM npc_task_step s JOIN npc_task t ON t.id=s.task_id
         LEFT JOIN npc_task o ON o.id=t.reply_to AND (NOT o.answering OR o.reply_to IS NULL) WHERE s.id=$1`,
        [id],
      )
    ).rows[0];
    const { rows } = await db.query<{ actor_id: string }>(
      "SELECT actor_id FROM bot_npc WHERE world_id=$1 AND actor_id=ANY($2::uuid[]) AND controller='server'",
      [world, recipients],
    );
    for (const { actor_id } of rows) {
      const ready = await db.query<{ answering: boolean }>(
        `UPDATE npc_task SET version=version+1
         WHERE world_id=$1 AND actor_id=$2 AND counterpart_id=$3 AND state='ready' RETURNING answering AND plan IS NULL AS answering`,
        [world, actor_id, sender],
      );
      if (
        !ready.rows.some((row) => row.answering) &&
        (!source?.reply || source.asker === actor_id)
      )
        await db.query(
          `INSERT INTO npc_task(id,world_id,actor_id,kind,state,purpose,completion,counterpart_id,answering,reply_to)
           VALUES($1,$2,$3,'work','ready',$4,$5,$6,true,$7) ON CONFLICT DO NOTHING`,
          [
            derivedId(`${source?.id ?? id}:npc-memo:${actor_id}`),
            world,
            actor_id,
            `届いたメモ「${text.replace(/\s+/g, " ").slice(0, 80)}」にどう応じるかを決める`,
            "返事や頼まれたことを済ませるか、応じないと決める",
            sender,
            source?.id ?? null,
          ],
        );
    }
    await this.wake(
      db,
      world,
      rows.map((row) => row.actor_id),
    );
  }

  async met(db: Db, world: string, sessionId: string, actors: string[]) {
    const { rows } = await db.query<{ actor_id: string }>(
      `UPDATE npc_task SET state='ready',version=version+1,wait=NULL,next_at=NULL,
         evidence=jsonb_build_object('kind','contact','id',counterpart_id,'sessionId',$3::text)
           || CASE WHEN evidence->>'note' IS NOT NULL
                   THEN jsonb_build_object('note',evidence->>'note') ELSE '{}'::jsonb END
       WHERE world_id=$1 AND actor_id=ANY($2::uuid[]) AND state='waiting' AND wait->>'kind'='time'
         AND NOT wait ? 'scheduled'
         AND (recovery OR counterpart_id=ANY($2::uuid[])) RETURNING actor_id`,
      [world, actors, sessionId],
    );
    await NpcOrchestrator.wake(db, world, [
      ...new Set(rows.map((r) => r.actor_id)),
    ]);
  }

  async list(db: Db, q: TaskFilter) {
    const { rows } = await db.query<NpcTaskRow>(
      `SELECT * FROM npc_task WHERE world_id=$1 AND ($2::uuid IS NULL OR actor_id=$2)
       AND ($3::uuid IS NULL OR id=$3) AND ($4::text IS NULL OR kind=$4)
       AND ($5::text IS NULL OR state=$5) AND ($6::uuid IS NULL OR id>$6)
       ORDER BY id LIMIT 51`,
      [
        q.worldId,
        q.actorId ?? null,
        q.taskId ?? null,
        q.kind ?? null,
        q.state ?? null,
        q.after ?? null,
      ],
    );
    const steps =
      q.taskId && rows.length
        ? (
            await db.query(
              `SELECT id,at,outcome FROM npc_task_step WHERE task_id=$1
                AND ($2::timestamptz IS NULL OR (at,id)<($2,$3::uuid))
                ORDER BY at DESC,id DESC LIMIT 51`,
              [q.taskId, q.stepsBefore?.at ?? null, q.stepsBefore?.id ?? null],
            )
          ).rows
        : undefined;
    return {
      items: rows.slice(0, 50).map(taskView),
      next: rows[50] ? rows[49]!.id : null,
      ...(steps && {
        steps: steps.slice(0, 50),
        stepsNext: steps[50] ? { at: steps[49].at, id: steps[49].id } : null,
      }),
    };
  }

  async #task(db: Db, scope: NpcScope, id: string, version?: number) {
    const row = (
      await db.query<NpcTaskRow>(
        "SELECT * FROM npc_task WHERE id=$1 AND world_id=$2 AND actor_id=$3 FOR UPDATE",
        [id, scope.world_id, scope.actor_id],
      )
    ).rows[0];
    if (!row || (version !== undefined && row.version !== version))
      return conflict("対象のタスクまたは版を確認し直してください");
    return row;
  }

  async #registered(db: Db, scope: NpcScope) {
    if (
      !(
        await db.query(
          "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
          [scope.world_id, scope.actor_id],
        )
      ).rowCount
    )
      conflict("登録済みのNPCを指定してください");
  }

  async demandOrder(
    db: Db,
    world: string,
    actor: string,
    requester: string,
    id: string,
  ) {
    const row = await this.#task(db, { world_id: world, actor_id: actor }, id);
    if (
      row.counterpart_id !== requester ||
      !row.order_record?.acceptedAt ||
      row.state === "completed" ||
      row.state === "cancelled"
    )
      conflict("依頼者の進行中の注文を指定してください");
    return row.version;
  }

  async demand(
    db: Db,
    world: string,
    actor: string,
    requester: string,
    id: string,
    at: string,
    task: {
      purpose: string;
      terms?: string | undefined;
      completion: string;
      proof?: z.infer<typeof NpcTaskProof> | undefined;
    },
    order?: { id: string; version: number },
  ) {
    if (order) {
      const changed = await db.query(
        `UPDATE npc_task SET demanded_at=coalesce(demanded_at,$5),version=version+1
         WHERE id=$1 AND version=$2 AND world_id=$3 AND actor_id=$4`,
        [order.id, order.version, world, actor, at],
      );
      if (!changed.rowCount) conflict("指定した注文が変わりました");
    } else {
      await db.query(
        `INSERT INTO npc_task(id,world_id,actor_id,kind,state,purpose,terms,completion,counterpart_id,proof,demanded_at)
         VALUES($1,$2,$3,'work','ready',$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
        [
          derivedId(`${id}:npc-demand`),
          world,
          actor,
          task.purpose,
          task.terms ?? null,
          task.completion,
          requester,
          task.proof ?? null,
          at,
        ],
      );
    }
    await NpcOrchestrator.wake(db, world, [actor], at);
  }

  async #create(
    db: Db,
    scope: NpcScope,
    id: string,
    contents: {
      kind: Kind;
      purpose: string;
      completion: string;
      proof?: z.infer<typeof NpcTaskProof> | undefined;
      terms?: string | undefined;
      counterpartId?: string | undefined;
      parentId?: string | undefined;
      wait?: Wait | undefined;
      plan?: NpcPlanStep[] | undefined;
    },
    order?: OrderRecord,
  ) {
    const state =
      order && !order.acceptedAt
        ? "completed"
        : contents.wait
          ? "waiting"
          : "ready";
    await db.query(
      `INSERT INTO npc_task(id,world_id,actor_id,kind,state,purpose,terms,completion,counterpart_id,parent_id,wait,next_at,proof,order_record,plan)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT(id) DO UPDATE SET state=excluded.state,version=npc_task.version+1,purpose=excluded.purpose,terms=excluded.terms,
         completion=excluded.completion,proof=excluded.proof,order_record=npc_task.order_record || excluded.order_record,
         plan=coalesce(excluded.plan,npc_task.plan)
         WHERE NOT npc_task.order_record ? 'acceptedAt'`,
      [
        id,
        scope.world_id,
        scope.actor_id,
        contents.kind,
        state,
        contents.purpose,
        contents.terms ?? null,
        contents.completion,
        contents.counterpartId ?? null,
        contents.parentId ?? null,
        savedWait(contents.wait),
        contents.wait?.kind === "time" ? contents.wait.at : null,
        contents.proof ?? null,
        order ?? null,
        contents.plan ? { steps: contents.plan, next: 0 } : null,
      ],
    );
    if (state === "ready" || contents.wait?.kind === "time")
      await NpcOrchestrator.wake(
        db,
        scope.world_id,
        [scope.actor_id],
        contents.wait?.kind === "time" ? contents.wait.at : undefined,
      );
  }

  // 「作る・変える」の手順を始めた用件を、予約の成立まで待たせ、次の手順へ進める（ADR-212）。
  // 同じ手順を二度始めないよう、手順の番号が変わっていれば何もしない。
  async planned(db: Db, id: string, step: number, reservation: string) {
    const row = (
      await db.query<NpcTaskRow>(
        "SELECT * FROM npc_task WHERE id=$1 AND state='ready' AND (plan->>'next')::int=$2 FOR UPDATE",
        [id, step],
      )
    ).rows[0];
    if (!row) return false;
    // 申請を伴わない予約なので、始めた時刻と経路だけを残す。用件の履歴には出さない。
    await this.#log(db, row, reservation, undefined, { command: "plan" });
    // 注文の品なら、成立したときに用意の結果が注文の記録に入り、注文主に届く。
    await db.query(
      `UPDATE npc_task SET plan=jsonb_set(plan,'{next}',to_jsonb($2::int+1)),
         order_record=CASE WHEN order_record IS NULL THEN NULL ELSE order_record || $3::jsonb END WHERE id=$1`,
      [
        id,
        step,
        { production: { requestId: reservation, outcome: "pending" } },
      ],
    );
    await this.#progress(
      db,
      row,
      "waiting",
      { kind: "arrival", id: reservation },
      { command: "plan", requestId: reservation },
    );
    return true;
  }

  async #progress(
    db: Db,
    row: NpcTaskRow,
    state: State,
    wait: Wait | undefined,
    evidence: object,
    plan?: NpcPlanStep[],
  ) {
    const at = wait?.kind === "time" ? wait.at : undefined;
    // 書き直された段取りは最初の手順から始める（ADR-212）。
    await db.query(
      "UPDATE npc_task SET state=$2,wait=$3,next_at=$4,evidence=$5,plan=coalesce($6,plan),version=version+1 WHERE id=$1",
      [
        row.id,
        state,
        savedWait(wait),
        at ?? null,
        evidence,
        plan ? { steps: plan, next: 0 } : null,
      ],
    );
    if (state === "ready" || at)
      await NpcOrchestrator.wake(db, row.world_id, [row.actor_id], at);
    const note = (evidence as { note?: unknown }).note;
    if (row.state !== "completed" && row.state !== "cancelled")
      await NpcOrchestrator.ended(
        db,
        row,
        state,
        typeof note === "string" ? note : "",
        this.now(),
      );
  }

  // 用件の終わりは、本人の記憶帳にも結果と最後の経過を残す（ADR-155）。
  // 本人も参照に入れ、相手のない用件の終わりも判断に渡る。
  static async ended(
    db: Db,
    row: NpcTaskRow,
    state: string,
    note: string,
    at?: Date,
  ) {
    if (row.recovery || (state !== "completed" && state !== "cancelled"))
      return;
    // 終わった後に開き直した用件は、前の結末を改訂して最後の結末を残す。
    const key = [
      row.world_id,
      row.actor_id,
      derivedId(`npc-task-end:${row.id}`),
    ];
    const prior = await db.query<{ version: number }>(
      "UPDATE npc_memory SET current=false WHERE world_id=$1 AND actor_id=$2 AND id=$3 AND current RETURNING version",
      key,
    );
    await db.query(
      `INSERT INTO npc_memory(world_id,actor_id,id,book,label,text,refs,links,source,at,version)
       VALUES($1,$2,$3,'用件',$4,$5,$6,'{}',$7,COALESCE($8,now()),$9)`,
      [
        ...key,
        row.purpose,
        `「${row.purpose}」${state === "completed" ? "は完了しました" : "は取り消されました"}。${note}`,
        [
          row.actor_id,
          row.id,
          ...(row.counterpart_id ? [row.counterpart_id] : []),
        ],
        { kind: "task", taskId: row.id },
        at ?? null,
        (prior.rows[0]?.version ?? 0) + 1,
      ],
    );
  }

  async taskCommand(
    db: Db,
    world: string,
    actor: string,
    administrator: string,
    request: string,
    command: z.infer<typeof NpcTaskCommand>,
  ) {
    const scope = asScope(world, actor);
    await this.#registered(db, scope);
    let taskId = request;
    if (command.action === "restore" || command.action === "reconcile") {
      const controller = await db.query(
        "SELECT controller FROM bot_npc WHERE world_id=$1 AND actor_id=$2 FOR UPDATE",
        [world, actor],
      );
      if (controller.rows[0]?.controller !== "bot")
        conflict("外部Bot担当からの移行中にだけ使えます");
    }
    if (command.action === "instruct" || command.action === "restore") {
      let wait: Wait | undefined;
      if (command.action === "instruct") wait = command.wait;
      else {
        const { kind, id } = command.wait;
        if (kind === "visit" || kind === "reply") {
          if (id === actor || id !== command.counterpartId)
            conflict("待機の相手と用件の相手を一致させてください");
          const present = await db.query(
            "SELECT 1 FROM bot_scene a JOIN bot_scene b ON b.world_id=a.world_id AND b.session_id=a.session_id WHERE a.world_id=$1 AND a.actor_id=$2 AND b.actor_id=$3 AND NOT a.closed AND NOT b.closed",
            [world, actor, id],
          );
          if (!present.rowCount)
            wait = { kind: "time", at: replyDeadline(this.now()) };
        } else if (kind === "receipt") {
          const pending = await db.query(
            "SELECT 1 FROM play_application WHERE world_id=$1 AND id=$2 AND sender=$3 AND $4::uuid=ANY(recipients) AND result IS NULL FOR UPDATE",
            [world, id, actor, command.counterpartId ?? null],
          );
          if (!pending.rowCount) {
            const live = await db.query(
              `SELECT 1 FROM bot_scene p JOIN bot_session s ON s.id=p.session_id
               WHERE p.world_id=$1 AND p.actor_id=$3 AND NOT p.closed
                 AND s.data->'receiving'->>'id'=$2 AND s.data->'receiving'->>'sender'=$3::text
                 AND (s.data->'receiving'->'recipients') ? $4 FOR UPDATE OF s`,
              [world, id, actor, command.counterpartId ?? null],
            );
            if (!live.rowCount)
              conflict("本人から相手に送った未決の申請を指定してください");
          }
        } else {
          const prior = await this.#task(db, scope, id);
          if (prior.state !== "ready" && prior.state !== "waiting")
            conflict("本人の未完了の先行用件を指定してください");
        }
        if (kind === "receipt" || kind === "task") wait = { kind, id };
      }
      if (command.action === "restore" && command.existing) {
        const old = await this.#task(
          db,
          scope,
          command.existing.taskId,
          command.existing.expectedVersion,
        );
        if (
          (old.state !== "ready" && old.state !== "waiting") ||
          old.purpose !== command.purpose ||
          old.counterpart_id !== (command.counterpartId ?? null) ||
          (command.wait.kind === "task" && old.id === command.wait.id)
        )
          conflict("元の用件と相手・現在版を照合してください");
        taskId = old.id;
        await this.#progress(db, old, wait ? "waiting" : "ready", wait, {
          kind: "handover",
          requestId: request,
          note: command.terms ?? command.completion,
        });
      } else {
        if (command.parentId) await this.#task(db, scope, command.parentId);
        await this.#create(db, scope, taskId, {
          ...command,
          kind: "instruction",
          wait,
        });
      }
    } else {
      const task = await this.#task(
        db,
        scope,
        command.taskId,
        command.expectedVersion,
      );
      taskId = task.id;
      if (task.state === "completed" || task.state === "cancelled")
        conflict("終了済みのタスクです");
      const edit =
        "managementRequestId" in command
          ? command.managementRequestId
          : undefined;
      if (
        edit &&
        !(
          await db.query(
            `SELECT 1 FROM operation_request WHERE id=$1 AND operation='worlds.edit' AND result->>'worldId'=$2 AND result->>'commitId'=$1::text`,
            [edit, world],
          )
        ).rowCount
      )
        conflict("この世界で確定した管理修正の要求IDを指定してください");
      const wait = command.action === "progress" ? command.wait : undefined;
      if ((command.state === "waiting") !== !!wait)
        conflict("状態に対応する待ち条件を指定してください");
      await this.#progress(
        db,
        task,
        command.state,
        wait,
        {
          note: command.note,
          requestId: request,
          managementRequestId: edit,
          ...(command.action === "reconcile" && { source: command.source }),
        },
        command.action === "progress" ? command.plan : undefined,
      );
      await db.query("UPDATE npc_task SET directive=$2 WHERE id=$1", [
        task.id,
        command.note,
      ]);
      if (command.state === "completed" || command.state === "cancelled") {
        if (command.action !== "reconcile")
          await this.#taskNotice(
            db,
            task,
            `${request}:demand-notice`,
            `${command.state === "completed" ? "が完了しました" : "は取り消されました"}。${command.note}`,
            true,
          );
        await NpcOrchestrator.event(
          db,
          world,
          "task",
          task.id,
          { taskState: command.state, requestId: request },
          [actor],
        );
      }
    }
    await this.#log(db, scope, request, taskId, { administrator, ...command });
    const task = await this.#task(db, scope, taskId);
    return { taskId, state: task.state, version: task.version };
  }

  async #log(
    db: Db,
    scope: NpcScope,
    id: string,
    taskId: string | undefined,
    outcome: object,
  ) {
    await db.query(
      "INSERT INTO npc_task_step(id,world_id,actor_id,task_id,outcome,at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
      [id, scope.world_id, scope.actor_id, taskId ?? null, outcome, this.now()],
    );
  }

  async memory(
    db: Db,
    scope: NpcScope,
    query: z.infer<typeof NpcMemoryQuery>,
    references: string[] = [],
    size = 50,
  ) {
    if (query.version !== undefined && !query.id)
      conflict("記憶の版を指定するには記憶のIDが必要です");
    const { rows } = await db.query(
      `SELECT id,version,book,label,text,fields,refs AS "references",links,source,at FROM npc_memory
       WHERE world_id=$1 AND actor_id=$2 AND (CASE WHEN $10::integer IS NULL THEN current ELSE version=$10 END)
         AND ($3::uuid IS NULL OR id=$3)
         AND ($4::text IS NULL OR book=$4) AND ($5::text IS NULL OR label=$5)
         AND ($6::uuid IS NULL OR refs @> ARRAY[$6]::uuid[] OR links @> ARRAY[$6]::uuid[])
         AND ($7::uuid IS NULL OR id>$7)
         AND (cardinality($8::uuid[])=0 OR refs && $8 OR links && $8)
       ORDER BY ${
         // 判断に渡す関係の記憶は新しい順に選ぶ（ADR-155）。照会はIDの順にページを送る。
         references.length ? "at DESC,id" : "id"
       } LIMIT $9`,
      [
        scope.world_id,
        scope.actor_id,
        query.id ?? null,
        query.book ?? null,
        query.label ?? null,
        query.referenceId ?? null,
        query.after ?? null,
        references,
        size + 1,
        query.version ?? null,
      ],
    );
    return {
      items: rows.slice(0, size),
      next: rows[size] ? rows[size - 1].id : null,
    };
  }

  async taskMemory(scope: NpcScope, taskId: string) {
    const id = derivedId(`npc-task-memory:${taskId}`);
    const { items } = await this.memory(this.pool, scope, { id }, [], 1);
    const entry = items[0];
    const statements = taskMemorySources.safeParse(entry?.source?.statements);
    return {
      id,
      version: entry?.version as number | undefined,
      notes: statements.success
        ? (entry.text as string).split("\n").map((text, index) => ({
            text,
            ...statements.data[index]!,
          }))
        : [],
    };
  }

  async #memoryChange(
    db: Db,
    scope: NpcScope,
    entry: z.infer<typeof NpcMemoryChange>,
  ) {
    if (!entry.id) {
      if (entry.expectedVersion !== undefined)
        conflict("改訂する記憶のIDを指定してください");
      return;
    }
    const found = await db.query(
      "SELECT 1 FROM npc_memory WHERE world_id=$1 AND actor_id=$2 AND id=$3 AND current AND version=$4 FOR UPDATE",
      [scope.world_id, scope.actor_id, entry.id, entry.expectedVersion ?? null],
    );
    if (!found.rowCount) conflict("本人の記憶と現在の版を指定してください");
  }

  async #remember(
    db: Db,
    scope: NpcScope,
    id: string,
    entry: z.infer<typeof NpcMemoryChange>,
    source: object,
  ) {
    if (entry.id) {
      const prior = await db.query(
        "UPDATE npc_memory SET current=false WHERE world_id=$1 AND actor_id=$2 AND id=$3 AND current AND version=$4 RETURNING source",
        [scope.world_id, scope.actor_id, entry.id, entry.expectedVersion],
      );
      if (!prior.rowCount) conflict("本人の記憶と現在の版を指定してください");
      const previous = prior.rows[0].source;
      if (previous?.caseTaskId)
        source = {
          caseTaskId: previous.caseTaskId,
          caseVersion: previous.caseVersion,
          ...source,
        };
    }
    const version = (entry.expectedVersion ?? 0) + 1;
    await db.query(
      `INSERT INTO npc_memory(world_id,actor_id,id,version,book,label,text,fields,refs,links,source,at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        scope.world_id,
        scope.actor_id,
        entry.id ?? id,
        version,
        entry.book,
        entry.label,
        entry.text,
        entry.fields ?? null,
        entry.references ?? [],
        entry.links ?? [],
        source,
        this.now(),
      ],
    );
    return { id: entry.id ?? id, version };
  }

  async seedMemory(
    db: Db,
    scope: NpcScope,
    admin: string,
    request: string,
    entry: z.infer<typeof NpcMemoryChange>,
  ) {
    await this.#registered(db, scope);
    await this.#memoryChange(db, scope, entry);
    return this.#remember(db, scope, request, entry, {
      kind: "initial",
      administrator: admin,
      requestId: request,
    });
  }

  async guidelines(db: Db, scope: NpcScope) {
    const { rows } = await db.query(
      "SELECT guidelines,guidelines_version AS version FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
      [scope.world_id, scope.actor_id],
    );
    return rows[0] ?? conflict("登録済みのNPCを指定してください");
  }

  async setGuidelines(
    db: Db,
    scope: NpcScope,
    admin: string,
    request: string,
    guidelines: z.infer<typeof NpcGuidelines>,
    version: number,
  ) {
    if (
      !(
        await db.query(
          `UPDATE bot_npc SET guidelines=$3,guidelines_version=guidelines_version+1
         WHERE world_id=$1 AND actor_id=$2 AND guidelines_version=$4`,
          [scope.world_id, scope.actor_id, JSON.stringify(guidelines), version],
        )
      ).rowCount
    )
      conflict("行動指針の現在の版を確認し直してください");
    await this.#log(db, scope, request, undefined, {
      administrator: admin,
      guidelines,
      version: version + 1,
    });
    await NpcOrchestrator.wake(db, scope.world_id, [scope.actor_id]);
    return { version: version + 1 };
  }

  async pending<T>(scope: NpcScope) {
    return (
      await this.pool.query<{ id: string; input: unknown; choice: T }>(
        "SELECT id,input,choice FROM npc_task_step WHERE world_id=$1 AND actor_id=$2 AND outcome IS NULL",
        [scope.world_id, scope.actor_id],
      )
    ).rows[0];
  }

  // tell は宛先が一人。時間差の受領結果は申請側に記録される。
  async memoState(taskId: string, recipient: string) {
    const last = (
      await this.pool.query<{
        id: string;
        sender: string;
        state: string | null;
      }>(
        `SELECT s.id,s.actor_id AS sender,coalesce(a.result->>'state',s.result->>'state') AS state
       FROM npc_task_step s LEFT JOIN play_application a ON a.id=s.id
       WHERE s.task_id=$1 AND s.input->>'command'='memo' AND s.result ? 'applicationId'
         AND s.input#>>'{participants,0}'=$2
       ORDER BY s.at DESC,s.id DESC LIMIT 1`,
        [taskId, recipient],
      )
    ).rows[0];
    if (!last) return;
    // 届いたメモは、通知を読むか、その後に申請を送ってくるまで、読んでいないとみなす（ADR-210）。
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM player_notice p WHERE p.id=$1 AND NOT p.read
         AND NOT EXISTS (SELECT 1 FROM bot_npc n
           WHERE n.world_id=p.world_id AND n.actor_id=p.actor_id AND n.controller='server')
         AND NOT EXISTS (SELECT 1 FROM play_application r
           WHERE r.world_id=p.world_id AND r.sender=p.actor_id AND r.at>p.created_at
             AND r.recipients @> ARRAY[$2]::uuid[])`,
      [derivedId(`application:${last.id}:memo:${recipient}`), last.sender],
    );
    return {
      state: last.state,
      unread: last.state === "pending" || !!rowCount,
    };
  }

  // 本人が確定した操作の記録。新しい順に、手番をまたいで読む。refusedUse は対象の記録から断られた消費だけ。
  async recent(scope: NpcScope, size: number, refusedUse = false) {
    return (
      await this.pool.query<{
        id: string;
        taskId: string | null;
        input: Record<string, unknown>;
        result: Result | null;
        outcome: {
          code?: string;
          reason?: string;
          offer?: object;
          succeeded?: boolean;
          basis?: string;
        };
        turn: string | null;
        at: Date;
      }>(
        `SELECT id,task_id AS "taskId",input,result,outcome,turn,at FROM npc_task_step
         WHERE world_id=$1 AND actor_id=$2 AND input IS NOT NULL AND ${refusedUse ? "outcome ? 'basis'" : "outcome IS NOT NULL"}
         ORDER BY at DESC,id DESC LIMIT $3`,
        [scope.world_id, scope.actor_id, size],
      )
    ).rows;
  }

  async prepare(
    work: NpcWork,
    id: string,
    input: object,
    choice: { turnKey?: string | null },
  ) {
    const inserted = await this.pool.query(
      `INSERT INTO npc_task_step(id,world_id,actor_id,task_id,input,choice,at,turn)
       SELECT $1,n.world_id,n.actor_id,$4,$5,$6,$7,$9 FROM bot_npc n
       WHERE n.world_id=$2 AND n.actor_id=$3 AND n.work_claim=$8
       ON CONFLICT DO NOTHING`,
      [
        id,
        work.claim.world_id,
        work.claim.actor_id,
        work.task?.id ?? null,
        input,
        choice,
        this.now(),
        work.claim.work_claim,
        choice.turnKey ?? null,
      ],
    );
    if (!inserted.rowCount) conflict("このNPCの別の操作が保存されています");
  }

  async recover(
    work: NpcWork,
    requestId: string,
    command: string,
    result: Result,
    succeeded: boolean,
  ) {
    const pending = await this.pending(work.claim);
    if (pending?.id !== requestId) return;
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,225))", [
        work.claim.world_id,
      ]);
      // 結果が保存された手順は、仕事の今の状態で検証し直さずに記帳する（ADR-114）。
      // 二重の記帳は、未記帳の手順の行を確保して防ぐ。
      if (
        (
          await db.query(
            `SELECT 1 FROM npc_task_step s JOIN bot_request r ON r.id=s.id
         WHERE s.id=$1 AND s.outcome IS NULL AND r.result IS NOT NULL FOR UPDATE OF s`,
            [requestId],
          )
        ).rowCount
      )
        await this.complete(db, work, requestId, command, result, succeeded);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  async validate(db: Db, work: NpcWork) {
    await this.lock(db, work);
    for (const change of [work.updates?.task, work.orderProgress]) {
      if (!change) continue;
      const id = change.action === "create" ? change.parentId : change.taskId;
      if (id) {
        const row = await this.#task(
          db,
          work.claim,
          id,
          change.action === "create" ? undefined : change.expectedVersion,
        );
        if (
          row.state === "completed" ||
          row.state === "cancelled" ||
          (change === work.orderProgress && !row.order_record)
        )
          conflict("進行中の仕事を指定してください");
        if (
          row.wait?.kind === "time" &&
          row.wait.scheduled &&
          Date.parse(row.wait.at) > +this.now()
        )
          conflict("予定した再開時刻を待ってください");
        if (
          row.demanded_at &&
          change.action === "progress" &&
          change.state === "cancelled"
        )
          conflict(
            "裁定で引き受けた仕事は取り消せません。進め方を自分で決めて、相手に伝えてください",
          );
      }
      if (
        change.action === "progress" &&
        (change.state === "waiting") !== !!change.wait
      )
        conflict("後回しにする場合は、再開する時刻を指定してください");
    }
    const memory = work.updates?.remember;
    if (memory) {
      if (
        memory.appendToTask &&
        (memory.id ||
          memory.expectedVersion !== undefined ||
          memory.source !== "action")
      )
        conflict(
          "用件への追記は成立した操作に添え、元の用件IDで指定してください",
        );
      if (
        memory.appendToTask === "created" &&
        work.updates?.task?.action !== "create"
      )
        conflict("今回作る用件を指定してください");
      if (memory.appendToTask && memory.appendToTask !== "created")
        await this.#task(db, work.claim, memory.appendToTask);
      await this.#memoryChange(db, work.claim, memory);
      if (work.taskMemory && !memory.id) {
        const current = await this.memory(db, work.claim, {
          id: work.taskMemory.id,
        });
        if (current.items.length) conflict("用件の記憶が更新されました");
      }
      for (const source of work.taskMemory?.statements ?? [memory])
        await this.#checkMemorySource(db, work.claim, {
          source: memory.source,
          recordId: source.recordId,
        });
    }
  }

  async #checkMemorySource(
    db: Db,
    scope: NpcScope,
    memory: Pick<MemoryChange, "source" | "recordId">,
  ) {
    if (
      (memory.source === "heard" || memory.source === "observed") &&
      !memory.recordId
    )
      conflict("本人が聞いた・見た記録のIDを指定してください");
    if (
      memory.recordId &&
      !(
        await db.query(
          `SELECT 1 FROM bot_record r JOIN bot_scene s ON s.id=r.scene_id AND s.actor_id=r.actor_id
         WHERE s.world_id=$1 AND r.actor_id=$2 AND r.chat_id=$3 LIMIT 1`,
          [scope.world_id, scope.actor_id, memory.recordId],
        )
      ).rowCount
    )
      conflict("本人に届いた記録を指定してください");
  }

  async complete(
    db: Db,
    work: NpcWork,
    requestId: string,
    command: string,
    result: Result,
    succeeded: boolean,
    display?: (recipient: string, text: string) => Promise<boolean>,
  ) {
    const { claim: scope, updates, task } = work;
    const memory = updates?.remember;
    const change = updates?.task;
    const receiptId =
      result.applicationId ??
      (result.application as { applicationId?: string } | undefined)
        ?.applicationId ??
      (result.receiving as { applicationId?: string } | undefined)
        ?.applicationId;
    const arrival = (result.arrival as { dueAt?: string } | undefined)?.dueAt;
    const pending =
      receiptId === requestId &&
      ["pending", "receiving", "waiting"].includes(String(result.state));
    const evidence = {
      requestId,
      command,
      state: result.state,
      commitId: result.commitId,
      ...(work.taskRef && { taskRef: work.taskRef }),
    };
    // 記帳文は操作の前に成功を見込んで書かれるので、成立しなかった操作には残さない。
    const recordedNote = (text: string, waitsForReceipt: boolean) =>
      succeeded
        ? text
        : `${command}は${waitsForReceipt ? "相手の受領を待っています" : "成立していません"}`;
    const note =
      change?.action === "progress"
        ? recordedNote(change.note, !work.orderProgress && pending)
        : undefined;
    let affected = task?.id;
    let progressed = false;
    const audience = result.resultAudience as
      { displayedTo: { actorId: string }[] } | undefined;
    // 進展は、相手に何かが届いたか、世界の変更が確定したこと。受領を待つ申請は相手に届いている。
    // 発言は世界を変えないので、本人のほかに届いたときだけ数える。
    const advanced =
      pending ||
      !!arrival ||
      (succeeded &&
        ((command !== "say" && typeof result.commitId === "string") ||
          !!audience?.displayedTo.some(
            (person) => person.actorId !== scope.actor_id,
          )));
    // 手番を渡す操作のほか、単独の手番を進展のない操作で終えたときも、進まなかった手番として扱う。
    const stopped =
      command === "finish" ||
      command === "end-turn" ||
      (work.solo &&
        !advanced &&
        !!(result.action as { endedTurn?: unknown } | undefined)?.endedTurn);
    const order = work.orderAction;
    if (order && "orders" in order && succeeded)
      for (const { request, itemLabel, count, terms, plan } of order.orders) {
        if (
          !audience?.displayedTo.some((p) => p.actorId === request.customerId)
        )
          continue;
        // 同じ品の見積もりは出し直しと受諾で同じ記録を進め、同じ発言の同じ品は受け直しても一件の注文にとどめる。
        const same = (
          await this.customerOrders(scope, [request.customerId], db)
        ).find(
          ({ proof, order_record: book }) =>
            proof?.kind === "item" &&
            proof.label === itemLabel &&
            (!book!.acceptedAt || book!.request.ref === request.ref),
        );
        const at = this.now().toISOString();
        const accepted = order.kind === "accept";
        // 引き受け済みの注文を受け直したときは、伝えた条件だけを書き換える。
        if (same?.order_record?.acceptedAt) {
          if (accepted && same.terms !== terms)
            await db.query(
              "UPDATE npc_task SET terms=$2,version=version+1 WHERE id=$1",
              [same.id, terms],
            );
          continue;
        }
        await this.#create(
          db,
          scope,
          same?.id ??
            derivedId(
              JSON.stringify([
                "npc-order",
                scope.world_id,
                scope.actor_id,
                request.ref,
                itemLabel,
              ]),
            ),
          {
            kind: "work",
            purpose: `${itemLabel}${accepted ? "を用意する" : "の条件を示す"}`,
            terms,
            completion: accepted
              ? "注文主が現物を受領する"
              : "注文主に条件を伝える",
            counterpartId: request.customerId,
            proof: {
              kind: "item",
              toId: request.customerId,
              label: itemLabel,
              ...(count && { count }),
            },
            ...(accepted && { plan }),
          },
          { [accepted ? "acceptedAt" : "quotedAt"]: at, request },
        );
      }
    if (change?.action === "create" && (command !== "say" || succeeded)) {
      const created = derivedId(requestId + ":task");
      // 相手と報告先は、名前から保存の前に結んである（ADR-195）。
      await this.#create(
        db,
        scope,
        created,
        change as typeof change & {
          counterpartId?: string;
          proof?: z.infer<typeof NpcTaskProof>;
        },
      );
      if (change.parentId) {
        const parent = await this.#task(db, scope, change.parentId);
        if (parent.state === "ready") {
          await this.#progress(
            db,
            parent,
            "waiting",
            { kind: "task", id: created },
            evidence,
          );
          progressed = task?.id === parent.id;
        }
      }
    }
    for (const progress of [change, work.orderProgress]) {
      if (progress?.action !== "progress") continue;
      const selected = await this.#task(db, scope, progress.taskId);
      // この操作の受領で完了した注文と、途中で取り消された用件は、記帳で開き直さない。
      if (selected.state === "completed" || selected.state === "cancelled") {
        progressed ||= task?.id === selected.id;
        continue;
      }
      const separateOrder = progress === work.orderProgress;
      const usesOperationResult = !work.orderProgress || separateOrder;
      if (
        usesOperationResult &&
        selected.order_record &&
        order &&
        !("orders" in order) &&
        (order.kind !== "settle" || succeeded)
      ) {
        const outcome =
          pending || arrival ? "pending" : succeeded ? "accepted" : "failed";
        const stage = order.kind === "settle" ? "receipt" : order.kind;
        const fact: OrderResult =
          order.kind === "settle"
            ? {
                requestId,
                outcome,
                itemId: order.item.id,
                count: order.item.count ?? 1,
                label: order.item.label,
                confirmation: order.request,
              }
            : orderResult(
                selected,
                stage,
                requestId,
                outcome,
                result.items,
                ...(order.kind === "production" && order.holderId
                  ? [order.holderId]
                  : []),
              );
        if (stage === "production") fact.method = progress.note;
        selected.order_record[stage] = fact;
        // 同席中に始めた製作も段取りの「作る」を済ませたことにし、単独になってから作り直さない（ADR-212）。
        await db.query(
          `UPDATE npc_task SET order_record=order_record || $2::jsonb,
             plan=CASE WHEN $3 AND plan->'steps'->(plan->>'next')::int->>'do'='make'
               THEN jsonb_set(plan,'{next}',to_jsonb((plan->>'next')::int+1)) ELSE plan END WHERE id=$1`,
          [
            selected.id,
            { [stage]: fact },
            stage === "production" &&
              outcome !== "failed" &&
              work.planStep === undefined,
          ],
        );
        if (
          stage === "production" &&
          selected.counterpart_id &&
          (outcome === "failed" || arrival || fact.itemId)
        ) {
          const repeat =
            result.outcome &&
            typeof result.outcome === "object" &&
            "repeated" in result.outcome &&
            result.outcome.repeated;
          if (!repeat) {
            const label =
              selected.proof?.kind === "item"
                ? selected.proof.label
                : selected.purpose;
            const text = orderProductionStatus(label, fact, {
              result,
              ...(arrival && { dueAt: arrival }),
            });
            if (!(await display?.(selected.counterpart_id, text)))
              await NpcOrchestrator.notice(
                db,
                scope.world_id,
                selected.counterpart_id,
                derivedId(
                  `npc-order-result:${requestId}:production:${selected.counterpart_id}`,
                ),
                text,
              );
          }
        }
      }
      if (!separateOrder) affected = selected.id;
      // 操作が成立しなかった完了と、品が渡っていない完了は、完了にしない。
      const delivered =
        progress.state !== "completed" ||
        (await this.#delivered(selected, usesOperationResult ? result : {}));
      // 品を渡すことが条件でない用件の完了は、相手の受領を待たない。申請はサーバーが相手に届ける。
      // メモで伝えた完了と取り消しも閉じる。品が条件の完了は品が渡っているときだけ閉じる（ADR-193）。
      const memo = command === "memo";
      const told =
        usesOperationResult &&
        pending &&
        ((progress.state === "completed" &&
          (!needsItem(selected) || (memo && delivered))) ||
          (memo && progress.state === "cancelled"));
      const progressNote = told
        ? progress.note
        : recordedNote(progress.note, usesOperationResult && pending);
      // 自動受領の通知はこの記帳より先に届く。受領済みなら直接、返事待ちに入る。
      const time = progress.wait?.kind === "time" ? progress.wait : undefined;
      const wait: Wait | undefined =
        told || (memo && work.solo && progress.state === "ready")
          ? undefined
          : usesOperationResult && pending
            ? memo && time
              ? time
              : { kind: "receipt", id: requestId }
            : usesOperationResult && arrival
              ? { kind: "arrival", id: requestId }
              : progress.wait?.kind === "counterpart" &&
                  succeeded &&
                  ((memo && result.state === "accepted") ||
                    command === "end-turn")
                ? { kind: "time", at: replyDeadline(this.now()) }
                : time;
      const held =
        progress.state === "completed" && !((succeeded || told) && delivered);
      const state =
        held || (progress.state === "waiting" && !wait)
          ? "ready"
          : progress.state;
      // 進まなかった手番の用件は、1時間後に選び直す。断られた操作と品が渡っていない完了は、
      // 実行可能のまま理由を次の判断に渡す。回復の用件は取り消さないので、どちらも1時間後にする。
      const idle =
        state === "ready" &&
        (stopped
          ? selected.recovery || (work.solo && !work.refused)
          : selected.recovery && (held || (work.solo && !succeeded)));
      const condition = wait ?? (idle ? this.#stalled() : undefined);
      const closed =
        !condition && (state === "completed" || state === "cancelled");
      await this.#progress(
        db,
        selected,
        condition ? "waiting" : state,
        condition,
        {
          ...evidence,
          note:
            delivered || wait
              ? progressNote
              : `完了にできません。完了の条件の品が相手に渡った記録がありません。${progressNote}`,
        },
        progress.plan,
      );
      // 手順が成立したか相手の受領を待つなら次の手順へ進める（ADR-212）。
      if (work.planStep !== undefined && (succeeded || pending))
        await db.query(
          "UPDATE npc_task SET plan=jsonb_set(plan,'{next}',to_jsonb($2::int+1)) WHERE id=$1 AND (plan->>'next')::int=$2",
          [selected.id, work.planStep],
        );
      if (condition || closed)
        await this.#taskNotice(
          db,
          selected,
          separateOrder
            ? `${requestId}:order-demand-notice`
            : `${requestId}:demand-notice`,
          condition
            ? `は待機中です。${progressNote}`
            : `${state === "completed" ? "が完了しました" : "は取り消されました"}。${progressNote}`,
          closed,
        );
      if (closed)
        await NpcOrchestrator.event(
          db,
          scope.world_id,
          "task",
          selected.id,
          { taskState: state, ...evidence },
          [scope.actor_id],
        );
      progressed ||= task?.id === selected.id;
    }
    if (
      task &&
      !progressed &&
      command !== "start" &&
      command !== "finish" &&
      (work.solo || command === "end-turn")
    ) {
      const selected = await this.#task(db, scope, task.id);
      const wait: Wait = pending
        ? { kind: "receipt", id: requestId }
        : arrival
          ? { kind: "arrival", id: requestId }
          : this.#stalled();
      // 断られた操作は待ちにせず、実行可能のままにする。
      if (
        selected.state !== "cancelled" &&
        !(selected.wait?.kind === "time" && selected.wait.scheduled) &&
        (selected.recovery || (work.solo && succeeded && !work.refused))
      )
        await this.#progress(db, selected, "waiting", wait, evidence);
    }
    const counted = !!affected && (progressed || work.solo);
    if (memory && (memory.source !== "action" || succeeded)) {
      const caseTaskId =
        memory.appendToTask === "created"
          ? derivedId(requestId + ":task")
          : memory.appendToTask;
      let entry: z.infer<typeof NpcMemoryChange> = memory;
      let previousVersion: number | undefined;
      if (caseTaskId) {
        await this.#task(db, scope, caseTaskId);
        const prior = (
          await db.query(
            `SELECT c.id,c.version,c.label,c.fields,c.refs,c.links,q.text FROM npc_memory c JOIN npc_memory q
           ON (q.world_id,q.actor_id,q.id,q.version)=(c.world_id,c.actor_id,c.id,1)
           WHERE c.world_id=$1 AND c.actor_id=$2 AND c.current AND c.source ? 'caseTaskId' AND c.source->>'caseTaskId'=$3`,
            [scope.world_id, scope.actor_id, caseTaskId],
          )
        ).rows[0];
        if (prior) {
          previousVersion = prior.version;
          entry = {
            ...memory,
            id: prior.id,
            expectedVersion: prior.version,
            label: prior.label,
            text: prior.text + "\n" + memory.text,
            fields: { ...prior.fields, ...memory.fields },
            references: memory.references ?? prior.refs,
            links: memory.links ?? prior.links,
          };
        }
      }
      await this.#remember(
        db,
        scope,
        work.taskMemory?.id ?? derivedId(requestId + ":memory"),
        entry,
        {
          ...(caseTaskId && {
            caseTaskId,
            previousVersion,
            caseVersion: (entry.expectedVersion ?? 0) + 1,
          }),
          kind: memory.source,
          recordId: memory.recordId,
          ...(work.taskMemory && { statements: work.taskMemory.statements }),
          ...(memory.source === "action"
            ? { requestId, commitId: result.commitId }
            : {}),
        },
      );
    }
    await db.query(
      "UPDATE npc_task_step SET task_id=$2,outcome=$3,result=$4,choice=NULL WHERE id=$1 AND outcome IS NULL",
      [
        requestId,
        affected ?? null,
        {
          ...evidence,
          succeeded,
          // 進展の有無は、進捗を記帳した用件と、単独の手番で選んだ用件に残す。進捗の記帳がない会話の手番と、判断に失敗した手番は数えない（ADR-154）。
          ...(counted && { advanced }),
          ...(change?.action === "progress" &&
            change.wait?.kind === "time" &&
            change.wait.scheduled && { scheduled: change.wait.at }),
          ...(note !== undefined && { note }),
        },
        // 終了した場面の全記録は、実行記録に残さない。
        { ...result, result: undefined },
      ],
    );
    if (affected && counted && stopped)
      await this.#abandon(db, scope, affected, requestId);
    await NpcOrchestrator.wake(db, scope.world_id, [scope.actor_id]);
  }

  // 品を渡すことが完了の条件の用件で、品が渡ったか。ほかの用件は検査しない。
  async #delivered(task: NpcTaskRow, result: Result) {
    if (task.order_record) return !!task.order_record.receipt?.itemId;
    const proof = task.proof;
    if (!needsItem(task)) return true;
    const prior = task.evidence as {
      kind?: string;
      outcome?: string;
      items?: unknown;
    } | null;
    const settled =
      (prior?.kind === "arrival" || prior?.kind === "receipt") &&
      prior.outcome === "accepted";
    const items =
      z.array(ItemOutcome).safeParse(settled ? prior.items : result.items)
        .data ?? [];
    const to = proof?.kind === "item" ? proof.toId : task.actor_id;
    const label = proof?.kind === "item" ? proof.label : undefined;
    return (
      items
        .filter(
          (item) =>
            item.holding?.toId === to && (!label || item.label === label),
        )
        .reduce((count, item) => count + (item.count ?? 1), 0) >=
      (proof?.kind === "item" ? (proof.count ?? 1) : 1)
    );
  }

  // 断られた手順には、理由と、入力に現れない申し出の内容、消費の対象の記録の指紋を残す。
  async discard(
    claim: NpcClaim,
    id: string,
    code: string,
    reason?: string,
    offer?: object,
    basis?: string,
  ) {
    await this.pool.query(
      `UPDATE npc_task_step s SET outcome=$2,choice=NULL
       WHERE id=$1 AND outcome IS NULL AND EXISTS(SELECT 1 FROM bot_npc n
         WHERE n.world_id=s.world_id AND n.actor_id=s.actor_id AND n.work_claim=$3)`,
      [id, { code, reason, offer, basis, succeeded: false }, claim.work_claim],
    );
  }

  async block(work: NpcWork) {
    if (work.solo && work.task) {
      await this.pool.query(
        `UPDATE npc_task t SET state='waiting',wait=$4,next_at=($4::jsonb->>'at')::timestamptz,version=version+1
         WHERE t.id=$1 AND t.version=$2 AND t.state='ready' AND
           EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=t.world_id AND n.actor_id=t.actor_id
             AND n.work_claim=$3 AND n.assignment_id=$5)`,
        [
          work.task.id,
          work.task.version,
          work.claim.work_claim,
          this.#stalled(),
          work.claim.assignment_id,
        ],
      );
      await NpcOrchestrator.wake(this.pool, work.claim.world_id, [
        work.claim.actor_id,
      ]);
    }
  }
}
