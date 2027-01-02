import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { z } from "zod";
import type {
  AppointmentCommand,
  BelongingOp,
  PlayerReportInput,
  PromotionProposal,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import type { WorldConstruction } from "./construction.js";
import { derivedId, worldNow, type Change } from "../world/model.js";
import { instantPlaceEdge } from "../world/conditions.js";
import { directPlaces } from "../world/locations.js";
import { planBelongings } from "../world/belongings.js";
import { WorldConflict } from "../world/store.js";
import type { Session } from "./bot-play.js";
import type { Appearance } from "@gestaloka/contracts";
import { commitPlayChange, directChangeScope } from "./play-change-scope.js";
import {
  homeApprovers,
  homeChange,
  homeRecords,
  requestHome,
} from "./death-policy.js";
import { PlayApplications } from "./play-applications.js";
import { operatorDecision } from "./operator-decision.js";
import { instantProfile, observedAppearance } from "./search-appearances.js";
import { defineSchema } from "../schema.js";
import { RuntimeControl } from "./control.js";
import type { NoticeKind } from "./notice-category.js";
import { japanTime } from "./state-lifetime.js";

// 予定を知らせる時刻は開始の30分前。1人が1つの世界に置ける、これからの予定は20件まで（ADR-199）。
const appointmentLeadMinutes = 30,
  appointmentLimit = 20;
type AppointmentRow = { id: string; at: Date; text: string; notified: boolean };
const appointmentView = ({ id, at, ...row }: AppointmentRow) => ({
  appointmentId: id,
  at: at.toISOString(),
  text: row.text,
  notifyAt: new Date(+at - appointmentLeadMinutes * 60000).toISOString(),
  notified: row.notified,
});

export type PromotionProfile = {
  description: string;
  memory: string;
  // 旧版で承認済み、まだ確定していない計画だけが持つ。
  items?: { label: string; basis: string }[];
  skills: { text: string; basis: string }[];
  through: string;
};
type Db = Pick<pg.Pool, "query">;
const reject = (code: string, message: string): never => {
  throw new AccessError(409, code, message);
};

export class PlayerTools {
  constructor(
    readonly construction: WorldConstruction,
    readonly now = () => new Date(),
  ) {}
  static async setup(db: Db) {
    await defineSchema(
      db,
      `CREATE TABLE IF NOT EXISTS player_report_policy (
      singleton boolean PRIMARY KEY CHECK(singleton),daily_limit bigint NOT NULL DEFAULT 10 CHECK(daily_limit>0),
      turns_per_report bigint NOT NULL DEFAULT 3 CHECK(turns_per_report>0),max_characters bigint NOT NULL DEFAULT 1200 CHECK(max_characters>0),
      version integer NOT NULL DEFAULT 1,updated_by uuid,updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO player_report_policy(singleton) VALUES(true) ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS player_report_usage (
      user_id uuid NOT NULL,world_id uuid NOT NULL,day date NOT NULL,turns bigint NOT NULL DEFAULT 0,sent bigint NOT NULL DEFAULT 0,
      PRIMARY KEY(user_id,world_id,day));
      CREATE INDEX IF NOT EXISTS player_report_usage_world_day ON player_report_usage(world_id,day);
      CREATE INDEX IF NOT EXISTS player_report_usage_day ON player_report_usage(day) WHERE turns>0;
      CREATE TABLE IF NOT EXISTS player_report (
      id uuid PRIMARY KEY,world_id uuid NOT NULL,user_id uuid NOT NULL,actor_id uuid,text text NOT NULL,
      created_at timestamptz NOT NULL);
      ALTER TABLE player_report ALTER COLUMN actor_id DROP NOT NULL;
      CREATE TABLE IF NOT EXISTS operator_decision (
        id uuid PRIMARY KEY, requested_by uuid NOT NULL, requested_at timestamptz NOT NULL DEFAULT now(),
        question text NOT NULL, answer text, decided_by uuid, decided_at timestamptz,
        CHECK ((answer IS NULL) = (decided_by IS NULL) AND (answer IS NULL) = (decided_at IS NULL)));
      ALTER TABLE player_report
        ADD COLUMN IF NOT EXISTS law jsonb,
        ADD COLUMN IF NOT EXISTS decision_id uuid REFERENCES operator_decision(id),
        ADD COLUMN IF NOT EXISTS issue_number integer CHECK(issue_number > 0);
      CREATE INDEX IF NOT EXISTS player_report_world_time ON player_report(world_id,created_at,id);
      CREATE INDEX IF NOT EXISTS player_report_handled_time ON player_report(world_id,
        (issue_number IS NOT NULL OR decision_id IS NOT NULL),created_at,id);
      CREATE TABLE IF NOT EXISTS npc_promotion (
      id uuid PRIMARY KEY,world_id uuid NOT NULL,user_id uuid NOT NULL,actor_id uuid NOT NULL,
      source_request_id uuid NOT NULL,npc_index integer NOT NULL,label text NOT NULL,description text NOT NULL,source_text text NOT NULL,
      state text NOT NULL DEFAULT 'pending',npc_id uuid,created_at timestamptz NOT NULL,decided_by uuid);
      ALTER TABLE npc_promotion ADD COLUMN IF NOT EXISTS auto_review jsonb, ADD COLUMN IF NOT EXISTS profile_chat_id bigint, ADD COLUMN IF NOT EXISTS profile_proposal jsonb;
      -- 管理者が作った申請には申請者の人物がいない（#1105）。
      ALTER TABLE npc_promotion ALTER COLUMN actor_id DROP NOT NULL;
      CREATE TABLE IF NOT EXISTS npc_promotion_policy(world_id uuid PRIMARY KEY,condition text NOT NULL,version uuid NOT NULL,admin uuid NOT NULL);
      CREATE TABLE IF NOT EXISTS creation_policy(world_id uuid PRIMARY KEY,criteria text NOT NULL,version uuid NOT NULL,admin uuid NOT NULL);
      ALTER TABLE creation_policy ADD COLUMN IF NOT EXISTS laws jsonb;
      CREATE TABLE IF NOT EXISTS world_extension_law(
        world_id uuid NOT NULL, law_id uuid NOT NULL, revision uuid NOT NULL, law jsonb NOT NULL,
        report_id uuid, PRIMARY KEY(world_id,law_id));
      CREATE UNIQUE INDEX IF NOT EXISTS world_extension_law_name ON world_extension_law(world_id,(law->>'name'));
      ALTER TABLE creation_policy ADD COLUMN IF NOT EXISTS shown boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS fumble_criteria text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS skill_criteria text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS explore_criteria text NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS dice jsonb;
      CREATE UNIQUE INDEX IF NOT EXISTS npc_promotion_active ON npc_promotion(world_id,source_request_id,npc_index) WHERE state<>'rejected';
      CREATE INDEX IF NOT EXISTS npc_promotion_world_time ON npc_promotion(world_id,created_at,id);
      CREATE INDEX IF NOT EXISTS npc_promotion_actor_time ON npc_promotion(world_id,actor_id,created_at,id);
      CREATE INDEX IF NOT EXISTS npc_promotion_approved_npc ON npc_promotion(world_id,npc_id) WHERE state='approved';`,
    );
  }
  #day(now = this.now()) {
    return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
  }
  // 宛先が無いのは管理者が作った昇格申請で、通知を送らない。
  async playerNotice(
    db: Db,
    world: string,
    actor: string | null,
    id: string,
    text: string,
    kind: NoticeKind,
  ) {
    if (!actor) return;
    await db.query(
      `WITH inserted AS (
         INSERT INTO player_notice(id,world_id,actor_id,created_at,text,kind)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING actor_id
       ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
      [id, world, actor, this.now(), text, kind],
    );
  }
  // 本人のこれからの予定を、時刻の近い順に返す（ADR-199）。
  async appointments(world: string, actor: string) {
    const { rows } = await this.construction.pool.query<AppointmentRow>(
      "SELECT id,at,text,notified FROM player_appointment WHERE world_id=$1 AND actor_id=$2 AND at>$3 ORDER BY at,id",
      [world, actor, this.now()],
    );
    return { appointments: rows.map(appointmentView) };
  }
  async appointment(
    db: Db,
    world: string,
    actor: string,
    input: z.infer<typeof AppointmentCommand>,
  ) {
    const now = this.now();
    if (input.action !== "cancel" && input.at && new Date(input.at) <= now)
      reject("APPOINTMENT_PAST", "予定の日時は未来の時刻を指定してください");
    const columns = "RETURNING id,at,text,notified";
    let row: AppointmentRow | undefined;
    if (input.action === "add") {
      row = (
        await db.query<AppointmentRow>(
          `INSERT INTO player_appointment(id,world_id,actor_id,at,text) SELECT $1,$2,$3,$4,$5
           WHERE (SELECT count(*) FROM player_appointment WHERE world_id=$2 AND actor_id=$3 AND at>$6)<$7 ${columns}`,
          [
            derivedId(`${input.requestId}:appointment`),
            world,
            actor,
            input.at,
            input.text,
            now,
            appointmentLimit,
          ],
        )
      ).rows[0];
      if (!row)
        reject(
          "APPOINTMENT_LIMIT",
          `これからの予定は${appointmentLimit}件まで登録できます。appointment cancel で不要な予定を取り消してください`,
        );
    } else {
      const target = [input.appointmentId, world, actor, now],
        where = "WHERE id=$1 AND world_id=$2 AND actor_id=$3 AND at>$4";
      row = (
        input.action === "cancel"
          ? await db.query<AppointmentRow>(
              `DELETE FROM player_appointment ${where} ${columns}`,
              target,
            )
          : // 日時が変われば、知らせた予定も新しい日時で知らせ直す。
            await db.query<AppointmentRow>(
              `UPDATE player_appointment SET at=COALESCE($5,at),text=COALESCE($6,text),
               notified=notified AND at=COALESCE($5,at) ${where} ${columns}`,
              [...target, input.at ?? null, input.text ?? null],
            )
      ).rows[0];
      if (!row)
        reject(
          "APPOINTMENT_NOT_FOUND",
          "本人が登録した、これからの予定のIDを指定してください。appointment list で確かめられます",
        );
    }
    const view = appointmentView(row!);
    return {
      ...view,
      state:
        input.action === "cancel"
          ? ("cancelled" as const)
          : ("scheduled" as const),
      message:
        input.action === "cancel"
          ? "予定を取り消しました"
          : view.notified
            ? "予定を変更しました。この日時の知らせは届け済みです"
            : new Date(view.notifyAt) <= now
              ? `開始まで${appointmentLeadMinutes}分を切っているので、すぐに notices で知らせます`
              : `開始の${appointmentLeadMinutes}分前の${japanTime(view.notifyAt)}に notices で知らせます`,
    };
  }
  // 知らせる時刻になった予定を本人へ届け、届けたまま開始時刻を過ぎた予定を消す。
  // 届けた印と通知を同じ取引で確定するので、処理をやり直しても二度届かない。
  async remindAppointments(world?: string) {
    await RuntimeControl.runWhenActive(this.construction.pool, async (db) => {
      const now = this.now(),
        due = `AND ($2::uuid IS NULL OR world_id=$2) ORDER BY at,id LIMIT 100 FOR UPDATE SKIP LOCKED`;
      const { rows } = await db.query<
        AppointmentRow & { world_id: string; actor_id: string }
      >(
        `UPDATE player_appointment SET notified=true WHERE id IN (
           SELECT id FROM player_appointment WHERE NOT notified
           AND at<=$1::timestamptz+make_interval(mins=>$3) ${due}
         ) RETURNING *`,
        [now, world ?? null, appointmentLeadMinutes],
      );
      for (const row of rows)
        await this.playerNotice(
          db,
          row.world_id,
          row.actor_id,
          randomUUID(),
          `登録した予定のお知らせです。${japanTime(+row.at)}「${row.text}」`,
          "system",
        );
      await db.query(
        `DELETE FROM player_appointment WHERE id IN (
           SELECT id FROM player_appointment WHERE notified AND at<=$1 ${due})`,
        [now, world ?? null],
      );
    });
  }
  // サーバー担当NPCの手番は、操作担当の管理者の通常手番に数えない。
  async completedTurn(db: Db, user: string, world: string, actor: string) {
    await db.query(
      `INSERT INTO player_report_usage(user_id,world_id,day,turns) SELECT $1,$2,$3,1
      WHERE NOT EXISTS(SELECT 1 FROM bot_npc WHERE world_id=$2 AND actor_id=$4 AND controller='server')
      ON CONFLICT(user_id,world_id,day) DO UPDATE SET turns=player_report_usage.turns+1`,
      [user, world, this.#day(), actor],
    );
  }
  // 日本時間の日ごとに、通常手番を完了したアカウントを母数として生成GMの利用回数を数える。
  async activity(db: Db, world: string, days: string[]) {
    const now = this.now();
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b),
        half = sorted.length / 2;
      return sorted.length
        ? (sorted[Math.ceil(half) - 1]! + sorted[Math.floor(half)]!) / 2
        : null;
    };
    const read = async (day: string) => {
      const from = new Date(`${day}T00:00:00+09:00`),
        end = new Date(from.getTime() + 86400000),
        to = end < now ? end : now;
      const active = new Map(
        (
          await db.query<{ user: string; turns: number }>(
            `SELECT user_id AS user,turns::float8 AS turns FROM player_report_usage
            WHERE world_id=$1 AND day=$2 AND turns>0`,
            [world, day],
          )
        ).rows.map((r) => [r.user, r.turns]),
      );
      // サーバー担当NPCの申請による呼出しは、操作担当の管理者に付いていても数えない。
      const used = new Map(
        (
          await db.query<{ user: string; calls: number }>(
            `SELECT c.user_id AS user,count(*)::float8 AS calls
            FROM world_build b JOIN llm_call c ON c.world_id=b.world_id
            LEFT JOIN bot_request r ON r.id=c.operation_id
            WHERE b.run_id=$1 AND c.created_at>=$2 AND c.created_at<$3
            AND c.state='complete' AND c.user_id IS NOT NULL
            AND c.request->>'role' IN ('world-creation-dice','world-explore-dice')
            AND NOT EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=r.actor_id AND n.controller='server')
            GROUP BY 1`,
            [world, from, to],
          )
        ).rows.map((r) => [r.user, r.calls]),
      );
      const counts = [...active.keys()].map((user) => used.get(user) ?? 0),
        outside = [...used].filter(([user]) => !active.has(user));
      return [
        active,
        {
          day,
          from: from.toISOString(),
          to: to.toISOString(),
          accounts: active.size,
          turns: [...active.values()].reduce((a, b) => a + b, 0),
          generation: {
            zeroAccounts: counts.filter((n) => !n).length,
            median: median(counts),
            usedAccounts: counts.filter(Boolean).length,
            usedMedian: median(counts.filter(Boolean)),
            withoutTurns: {
              accounts: outside.length,
              calls: outside.reduce((a, [, n]) => a + n, 0),
            },
          },
        },
      ] as const;
    };
    const results = await Promise.all(days.map(read));
    const [first, second] = results.map(([users]) => users);
    return {
      worldId: world,
      asOf: now.toISOString(),
      granularity: "JST日",
      basis:
        "accountsは、その日に通常手番を1回以上完了した利用者アカウント数。同じ利用者の複数人物は1件と数え、外部botが操作した人物の手番を含む。手番スキップと報告だけの日は数えない。サーバー担当NPCの手番は数えないが、この扱いの導入前の日は操作担当の管理者アカウントに混在しうる。generationは完了した生成GM（新規作成・探索のダイス判定）の呼出し数で、母数は同じaccounts。withoutTurnsは、その日に通常手番を完了せず生成GMだけを使ったアカウントで、母数と中央値に含めない。日別の保存値のため、当日はfromからtoまでの累計となり、当日の過去時刻の値は復元できない。",
      days: results.map(([, day]) => day),
      ...(second
        ? { bothDays: [...first!.keys()].filter((u) => second.has(u)).length }
        : {}),
    };
  }
  async reportStatus(
    db: Db,
    user: string,
    world: string,
    lock = false,
    now = this.now(),
  ) {
    const date = this.#day(now),
      policy = (
        await db.query(
          `SELECT daily_limit::float8 AS "dailyLimit",turns_per_report::float8 AS "turnsPerReport",max_characters::float8 AS "maxCharacters",version,
          coalesce(u.turns,0)::float8 AS turns,coalesce(u.sent,0)::float8 AS sent
          FROM player_report_policy p LEFT JOIN player_report_usage u ON u.user_id=$1 AND u.world_id=$2 AND u.day=$3
          WHERE singleton${lock ? " FOR SHARE OF p" : ""}`,
          [user, world, date],
        )
      ).rows[0];
    const allowance = Math.min(
      policy.dailyLimit,
      Math.max(1, Math.floor(policy.turns / policy.turnsPerReport)),
    );
    return {
      date,
      ...policy,
      allowance,
      available: Math.max(0, allowance - policy.sent),
    };
  }
  async report(
    db: Db,
    user: string,
    world: string,
    actor: string | null,
    input: z.infer<typeof PlayerReportInput>,
  ) {
    const now = this.now();
    const date = this.#day(now);
    await db.query(
      "INSERT INTO player_report_usage(user_id,world_id,day) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [user, world, date],
    );
    await db.query(
      "SELECT day FROM player_report_usage WHERE user_id=$1 AND world_id=$2 AND day=$3 FOR UPDATE",
      [user, world, date],
    );
    const quota = await this.reportStatus(db, user, world, true, now);
    if ([...input.text].length > quota.maxCharacters)
      reject(
        "REPORT_TOO_LONG",
        `報告・感想は${quota.maxCharacters}文字以内で送ってください`,
      );
    if (!quota.available)
      reject(
        "REPORT_LIMIT",
        "本日の送信枠がありません。通常手番の完了数と日次上限を確認してください",
      );
    const at = now.toISOString();
    await db.query(
      "INSERT INTO player_report(id,world_id,user_id,actor_id,text,created_at,law) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [input.requestId, world, user, actor, input.text, at, input.law],
    );
    await db.query(
      "UPDATE player_report_usage SET sent=sent+1 WHERE user_id=$1 AND world_id=$2 AND day=$3",
      [user, world, date],
    );
    return {
      id: input.requestId,
      createdAt: at,
      ...(await this.reportStatus(db, user, world, false, now)),
    };
  }
  async reports(db: Db, world: string, before?: string, handled?: boolean) {
    const rows = (
      await db.query(
        `SELECT id,world_id AS "worldId",user_id AS "userId",actor_id AS "actorId",text,law,created_at AS "createdAt",
        issue_number AS "issueNumber",${operatorDecision} AS decision,(issue_number IS NOT NULL OR decision_id IS NOT NULL) AS handled
      FROM player_report t WHERE world_id=$1 AND ($2::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM player_report WHERE world_id=$1 AND id=$2))
        AND ($3::boolean IS NULL OR (issue_number IS NOT NULL OR decision_id IS NOT NULL)=$3)
      ORDER BY created_at DESC,id DESC LIMIT 51`,
        [world, before ?? null, handled ?? null],
      )
    ).rows;
    return {
      items: rows
        .slice(0, 50)
        .map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      next: rows.length > 50 ? rows[49].id : null,
    };
  }
  // actor を省くのは管理者の申請で、本人の受容を問わない。
  async promotionSource(
    db: Db,
    world: string,
    actor: string | null,
    input: { sourceRequestId: string; npcIndex: number },
  ) {
    const w = await this.construction.get(world),
      store = this.construction.agent.store;
    const source = (
      await db.query(
        "SELECT result FROM bot_request WHERE world_id=$1 AND id=$2",
        [world, input.sourceRequestId],
      )
    ).rows[0]?.result;
    const receipt = source
      ? ((await store.receipt(
          w.world_id!,
          observedAppearance(input.sourceRequestId),
        )) ?? (await store.receipt(w.world_id!, input.sourceRequestId)))
      : undefined;
    const event = receipt?.changes.nodes.find((n) => n.kind === "event");
    const seen =
      event &&
      (!actor ||
        (
          await store
            .context(w.world_id!)
            .history(actor, "see", "out", Number.MAX_SAFE_INTEGER)
        ).some((e) => e.target === event.id));
    if (!seen)
      reject(
        "PROMOTION_SOURCE_NOT_AVAILABLE",
        "本人が受容した出現を指定してください",
      );
    const label = source?.instantNpcs?.[input.npcIndex];
    if (typeof label !== "string")
      reject(
        "INSTANT_NPC_NOT_FOUND",
        "出現したインスタントNPCの番号を確認してください",
      );
    const appearance = (
      source?.appearances as Appearance[] | undefined
    )?.filter((a) => a.kind === "instant-npc")[input.npcIndex];
    this.#checkPromotionCount(appearance?.count);
    if (appearance) {
      const session = await this.#promotionSession(db, world, appearance.id);
      this.#checkPromotionCount(
        session?.data.members.find((m) => m.actorId === appearance.id)?.instant
          ?.count,
      );
    }
    return { label, eventText: event!.text, appearance };
  }
  async #promotionSession(db: Db, world: string, npc: string) {
    return (
      await db.query<Session>(
        "SELECT s.* FROM bot_scene p JOIN bot_session s ON s.id=p.session_id WHERE p.world_id=$1 AND p.actor_id=$2 AND NOT p.closed",
        [world, npc],
      )
    ).rows[0];
  }
  #checkPromotionCount(count = 1) {
    if (count > 1)
      reject(
        "INSTANT_NPC_GROUP",
        "一団から分かれた個体を昇格に指定してください",
      );
  }
  async requestPromotion(
    db: Db,
    world: string,
    user: string,
    actor: string | null,
    input: {
      requestId: string;
      sourceRequestId: string;
      npcIndex: number;
      description: string;
      profile?: PromotionProposal | undefined;
    },
    source: Awaited<ReturnType<PlayerTools["promotionSource"]>>,
  ) {
    const { label, eventText } = source;
    const inserted = await db.query(
      `INSERT INTO npc_promotion(id,world_id,user_id,actor_id,source_request_id,npc_index,label,description,source_text,created_at,profile_proposal)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
      [
        input.requestId,
        world,
        user,
        actor,
        input.sourceRequestId,
        input.npcIndex,
        label,
        input.description,
        eventText,
        this.now().toISOString(),
        input.profile,
      ],
    );
    if (!inserted.rowCount) {
      // 承認済みなら、申請者以外にも本人のIDを示して昇格済みと分かるようにする。
      const npc = (
        await db.query<{ npc_id: string | null }>(
          "SELECT npc_id FROM npc_promotion WHERE world_id=$1 AND source_request_id=$2 AND npc_index=$3 AND state<>'rejected'",
          [world, input.sourceRequestId, input.npcIndex],
        )
      ).rows[0]?.npc_id;
      reject(
        "PROMOTION_EXISTS",
        npc
          ? `この個体は昇格済みです。本人のIDは ${npc} です`
          : "この個体には審査待ちの昇格申請があります",
      );
    }
    return { promotionId: input.requestId, label, state: "pending" };
  }
  async promotions(db: Db, world: string, actor?: string, before?: string) {
    const rows = (
      await db.query(
        `SELECT id,actor_id AS "actorId",source_request_id AS "sourceRequestId",npc_index AS "npcIndex",label,description,source_text AS "sourceText",
      state,npc_id AS "npcId",created_at AS "createdAt",decided_by AS "decidedBy",CASE WHEN $2::uuid IS NULL THEN auto_review END AS "autoReview" FROM npc_promotion
      WHERE world_id=$1 AND ($2::uuid IS NULL OR actor_id=$2) AND ($3::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM npc_promotion WHERE world_id=$1 AND id=$3))
      ORDER BY created_at DESC,id DESC LIMIT 51`,
        [world, actor ?? null, before ?? null],
      )
    ).rows;
    return {
      items: rows
        .slice(0, 50)
        .map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
      next: rows.length > 50 ? rows[49].id : null,
    };
  }
  async decidePromotion(
    db: Db,
    admin: string,
    world: string,
    id: string,
    approve: boolean,
    profile?: PromotionProfile,
    playingSession?: Session,
    target: { placeId?: string | undefined; homeId?: string | undefined } = {},
  ) {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,225))", [
      world,
    ]);
    const row = (
      await db.query(
        "SELECT * FROM npc_promotion WHERE world_id=$1 AND id=$2 FOR UPDATE",
        [world, id],
      )
    ).rows[0];
    if (!row)
      throw new AccessError(
        404,
        "PROMOTION_NOT_FOUND",
        "昇格申請が見つかりません",
      );
    const state = approve ? "approved" : "rejected";
    if (row.state !== "pending") {
      if (row.state !== state)
        reject("PROMOTION_DECIDED", "この昇格申請は決定済みです");
      return { id, state, npcId: row.npc_id };
    }
    const source = (
      await db.query(
        "SELECT result FROM bot_request WHERE world_id=$1 AND id=$2",
        [world, row.source_request_id],
      )
    ).rows[0]?.result;
    const appearance = (
      source?.appearances as Appearance[] | undefined
    )?.filter((a) => a.kind === "instant-npc")[row.npc_index];
    const npc = appearance?.id ?? derivedId(`promotion:${id}:npc`);
    let notice = `「${row.label}」の昇格申請は却下されました。`;
    if (approve) {
      const session = await this.#promotionSession(db, world, npc);
      if (!profile)
        return reject(
          "PROFILE_REQUIRED",
          "人物設定をまとめてから承認してください",
        );
      const currentSession =
        playingSession && playingSession.id === session?.id
          ? playingSession
          : session;
      const member = currentSession?.data.members.find(
        (m) => m.actorId === npc,
      );
      const instant = member?.instant;
      this.#checkPromotionCount(instant?.count);
      const w = await this.construction.get(world),
        store = this.construction.agent.store,
        commitId = derivedId(`promotion:${id}`);
      const receipt = await store.receipt(w.world_id!, commitId);
      const context = store.context(w.world_id!);
      const presence = await context.edge(instantPlaceEdge(npc));
      const named = async (id?: string) => {
        if (!id) return;
        const node = await context.node(id);
        if (node?.kind !== "existence" || id === npc)
          reject("PLACE_NOT_FOUND", "指定した場所のIDを確認してください");
        return node!;
      };
      const [chosen, homePlace] = [
        await named(target.placeId),
        await named(target.homeId),
      ];
      let [place] =
        chosen && !receipt
          ? [chosen.id]
          : await directPlaces(context, npc, receipt?.at);
      if (!receipt) {
        place ??= instant?.places[0] ?? presence?.target;
        if (!place) {
          place =
            (
              await db.query<{ instant_place_id: string | null }>(
                "SELECT instant_place_id FROM bot_scene WHERE id=$1 AND actor_id=$1 AND world_id=$2",
                [npc, world],
              )
            ).rows[0]?.instant_place_id ?? undefined;
        }
        // 旧版の個体には出現場所の列がない。出現イベントを起こした人物の当時の所在を使う。
        if (!place) {
          const source = await store.receipt(
            w.world_id!,
            row.source_request_id,
          );
          const event = source?.changes.nodes.find((n) => n.kind === "event");
          const speaker = source?.changes.edges.find(
            (e) => e.kind === "happen" && e.target === event?.id,
          )?.source;
          if (event && speaker)
            place = (
              await directPlaces(context, speaker, event.period.from)
            )[0];
        }
      }
      if (!place) {
        const reason = `「${row.label}」がいた場所を記録から特定できないため、昇格の承認を保留しました。`;
        await this.playerNotice(
          db,
          world,
          row.actor_id,
          derivedId(`promotion:${id}:location-pending`),
          reason,
          "system",
        );
        return { id, state: "pending", reason };
      }
      const placeName = (await context.node(place, receipt?.at))!.text;
      if (!receipt) {
        const at = Math.max(
          worldNow(w, this.now().getTime()),
          (await context.latestTime(npc)) ?? 0,
        );
        // 状態が残った出現個体や設定のある一団は、すでに存在ノードを持つ。
        const existing = await context.node(npc);
        const changes: Change = {
          nodes: [
            ...(existing
              ? []
              : [{ id: npc, kind: "existence" as const, text: row.label }]),
            {
              id: derivedId(`${npc}:description`),
              kind: "script",
              text: profile.description,
            },
          ],
          revisions:
            existing && existing.text !== row.label
              ? [{ kind: "existence", id: npc, text: row.label }]
              : [],
          endEdges: [],
          edges: [
            {
              id: derivedId(`${npc}:description-edge`),
              kind: "status",
              role: "content",
              source: npc,
              target: derivedId(`${npc}:description`),
              period: { from: at },
            },
          ],
        };
        if (profile.memory) {
          const memory = derivedId(npc + ":memory");
          changes.nodes.push({
            id: memory,
            kind: "script",
            text: profile.memory,
            viewers: [npc],
          });
          changes.edges.push(
            {
              id: derivedId(memory + ":content"),
              kind: "interpret",
              role: "content",
              source: npc,
              target: memory,
              period: { from: at },
            },
            {
              id: derivedId(memory + ":about"),
              kind: "interpret",
              role: "about",
              source: memory,
              target: npc,
              period: { from: at },
            },
          );
        }
        if (instant)
          changes.edges.push({
            id: derivedId(npc + ":origin"),
            kind: "status",
            role: "about",
            source: derivedId(npc + ":description"),
            target: instant.sourceEventId,
            period: { from: at },
          });
        if (presence && presence.period.until === undefined)
          changes.endEdges.push(presence.id);
        const operations: BelongingOp[] = [
          {
            type: "locate",
            subjectId: npc,
            text: placeName,
            aboutIds: [place],
          },
        ];
        const initial = await instantProfile(context, npc);
        if (!initial)
          for (const { label, basis } of profile.items ?? [])
            operations.push({ type: "create", holder: npc, label, basis });
        const learned = new Set(initial?.skills.map((skill) => skill.text));
        for (const { text, basis } of profile.skills) {
          if (learned.has(text)) continue;
          learned.add(text);
          operations.push({ type: "learn", person: npc, text, basis });
        }
        const belongings = await planBelongings(
          context,
          commitId,
          at,
          operations,
        );
        // 指定が無ければ承認時の所在をホームにする。一人になったときの帰り先になる（#803）。
        // 他者が保管先に登録した場所なら、昇格後に登録者へホームの申請を送る（ADR-134）。
        // 先に設定してあったホームは終え、ホームを一つにする（#1105）。
        const homeId = derivedId(`${commitId}:home`);
        const homeAt = homePlace ?? { id: place, text: placeName };
        const home = {
          ...homeChange(homeId, npc, homeAt, at),
          revisions: [],
          endEdges: (await homeRecords(context, npc)).flatMap(
            ({ edge, about }) => [edge.id, ...about.map((r) => r.id)],
          ),
        };
        const shared = (
          await homeApprovers(store.context(w.world_id!), npc, homeAt.id)
        ).length;
        changes.nodes.push(
          ...belongings.changes.nodes,
          ...(shared ? [] : home.nodes),
        );
        changes.edges.push(
          ...belongings.changes.edges,
          ...(shared ? [] : home.edges),
        );
        if (!shared) changes.endEdges.push(...home.endEdges);
        const scope = directChangeScope(changes);
        try {
          await commitPlayChange(
            store,
            await store.claim(w.world_id!, commitId),
            context,
            { commitId, at, respawnHomeActor: npc, changes },
            scope,
          );
        } catch (error) {
          if (error instanceof WorldConflict)
            throw new AccessError(409, "WORLD_CHANGED", error.message);
          throw error;
        }
        if (shared) {
          await db.query(
            "INSERT INTO bot_request(id,actor_id,world_id,hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
            [homeId, npc, world, commitId],
          );
          await requestHome(
            store,
            w.world_id!,
            npc,
            { placeId: homeAt.id, name: homeAt.text },
            home,
            at,
            new PlayApplications(
              this.construction.pool,
              store,
              this.now,
            ).homeRequest(db, world, npc, homeId),
          );
        }
      }
      await db.query(
        "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,'server',$3,$4) ON CONFLICT DO NOTHING",
        [world, npc, admin, id],
      );
      if (currentSession && member && instant) {
        // 一人で再接触を待っていた個体も、昇格した人物は退場させない。
        delete member.instant;
        delete member.instantDepartureDeadline;
        await db.query(
          "UPDATE bot_scene SET instant_departure_at=NULL WHERE id=$1 AND actor_id=$1",
          [npc],
        );
        if (currentSession !== playingSession)
          await db.query("UPDATE bot_session SET data=$2 WHERE id=$1", [
            currentSession.id,
            currentSession.data,
          ]);
      }
      await db.query(
        "INSERT INTO world_controlled_actor(world_id,actor_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        [w.world_id, npc],
      );
      notice =
        `「${row.label}」の昇格が承認されました。本人のIDは ${npc} です。` +
        `承認時の所在地は「${placeName}」（${place}）です。現地で gestaloka contact --target ${npc} を使えます。`;
    }
    await this.playerNotice(
      db,
      world,
      row.actor_id,
      derivedId(`promotion:${id}:notice`),
      notice,
      "system",
    );
    await db.query(
      "UPDATE npc_promotion SET state=$2,npc_id=$3,decided_by=$4,profile_chat_id=$5 WHERE id=$1",
      [
        id,
        state,
        approve ? npc : null,
        admin,
        approve ? profile?.through : null,
      ],
    );
    return { id, state, npcId: approve ? npc : null };
  }
}
