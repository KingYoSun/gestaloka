import { ModelCallInProgress } from "../llm/budget.js";
import {
  defaultCreationCriteria,
  defaultFumbleCriteria,
  defaultSkillCriteria,
  defaultExploreCriteria,
} from "../runtime/bot-play.js";
import type { PromotionProfile } from "../runtime/player-tools.js";
import { prepareManualProfile } from "../runtime/promotion-profile.js";
import { RuntimeMonitor } from "../runtime/monitor.js";
import { NpcOrchestrator } from "../runtime/npc-orchestrator.js";
import { Backups } from "../runtime/backups.js";
import { McpAuthorization, type McpPrincipal } from "./mcp.js";
import { McpOrigin, type McpPermission } from "./mcp-origin.js";
import { WorldManagement } from "./world-management.js";
import { seal } from "../secrets.js";
import { readJobs, resumeJob } from "../runtime/jobs.js";
import { RuntimeControl, RuntimeStopped } from "../runtime/control.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import type pg from "pg";
import { derivedId } from "../world/model.js";
import { z } from "zod";
import { AccessError } from "./access-error.js";
import { WorldAccess } from "./access.js";
import { Billing, setupBilling } from "./billing.js";
import { Stories } from "./stories.js";
import { hasLegalConsent, requireLegalConsent } from "./legal.js";
import { PlayerTools } from "../runtime/player-tools.js";
import {
  getWorldLaws,
  publishLaw,
  publishedLaws,
} from "../runtime/extension-laws.js";
import type { WorldPlayers } from "../runtime/players.js";
import { ModelLimits } from "../llm/limits.js";
import { WorldBudget } from "../llm/world-budget.js";
import { ExecutionBudget } from "../execution-budget.js";
import { ModelSettings, ModelCheckFailed } from "../llm/settings.js";
import { readCosts } from "../llm/costs.js";
import { readPlayUsage } from "../runtime/play-usage.js";
import { readPlayOutcomes } from "../runtime/play-outcomes.js";
import { ReadSlots, type ReadWithin } from "../runtime/observation.js";
import { readPlayActivity } from "../runtime/play-activity.js";
import {
  boardPage,
  lockBoardPlayer,
  moderatePost,
} from "../runtime/place-board.js";
import { readPlayRequest } from "../runtime/play-request.js";
import { readReportTrade } from "../runtime/report-trade.js";
import {
  closeOffer,
  offerNotFound,
  OfferRefused,
  reopenOffer,
} from "../runtime/withdrawn-offer.js";
import { readReservationPatrol } from "../runtime/reservation-patrol.js";
import { readReservationOutcomes } from "../runtime/reservation-outcomes.js";
import { InspectionStore } from "../inspection/store.js";
import {
  inspectionHistory,
  inspectionSettings,
  configureInspection,
} from "../inspection/history.js";

import {
  defaultDice,
  Member,
  Operation,
  LegacyClaimPage,
  WorldCatalogPage,
  PlayerPresetPage,
} from "@gestaloka/contracts";
import { defineSchema } from "../schema.js";

type Input = z.infer<typeof Operation>;
type UserRow = {
  id: string;
  role: "admin" | "user";
  banned: boolean;
  created_at: Date;
};
const member = (row: UserRow) =>
  Member.parse({ ...row, createdAt: row.created_at.toISOString() });
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
type Database = Pick<pg.Pool, "query">;
async function useInvite(
  db: Database,
  token: string,
  userId: string,
  requiredForRegistration: boolean,
) {
  const invite = (
    await db.query<{
      id: string;
      construction_id: string | null;
      available: boolean;
    }>(
      `SELECT id,construction_id,NOT revoked AND expires_at>now() AND uses<max_uses AS available
     FROM app_invite WHERE token_hash=$1 FOR UPDATE`,
      [hash(token)],
    )
  ).rows[0];
  if (!requiredForRegistration && !invite?.construction_id) return;
  if (invite?.construction_id) {
    const already = await db.query(
      "SELECT 1 FROM world_participation WHERE user_id=$1 AND construction_id=$2",
      [userId, invite.construction_id],
    );
    if (already.rowCount) return;
  }
  if (!invite?.available)
    throw new AccessError(
      403,
      "INVITATION_REQUIRED",
      "有効な招待トークンが必要です",
    );
  if (invite.construction_id)
    await db.query(
      "INSERT INTO world_participation(user_id,construction_id) VALUES($1,$2)",
      [userId, invite.construction_id],
    );
  await db.query("INSERT INTO invite_use(invite_id,user_id) VALUES($1,$2)", [
    invite.id,
    userId,
  ]);
  await db.query("UPDATE app_invite SET uses=uses+1 WHERE id=$1", [invite.id]);
}
type Context = {
  continuation?: McpPermission | null;
  mcp?: McpPrincipal;
  legacyToken?: string | undefined;
  players?: WorldPlayers | undefined;
};
const targetWorld = (
  input: Input | { operation: "recovery.admin"; userId: string },
) =>
  "query" in input &&
  "worldId" in input.query &&
  typeof input.query.worldId === "string"
    ? input.query.worldId
    : "worldId" in input
      ? input.worldId
      : undefined;
type LiveSource = {
  observedAt: string;
  graph: string | null;
  context: Context;
  within: ReadWithin;
};
type LiveRead<I> = (
  input: I,
  source: LiveSource,
) => Promise<Record<string, unknown>>;
/** 応答を保存しない照会の操作名。ここへ足すと、liveReads への登録が型で必須になる。 */
type LiveOperation =
  | "boards.list"
  | "playRequests.read"
  | "reportTrades.read"
  | "playActivity.read"
  | "playOutcomes.read"
  | "reservationPatrol.read"
  | "reservationOutcomes.read";
type Stored =
  | Exclude<Input, { operation: LiveOperation }>
  | { operation: "recovery.admin"; userId: string; reason: string };

export async function requireMember(
  database: Database,
  userId: string,
  admin = false,
) {
  const row = (
    await database.query<UserRow>(
      "SELECT * FROM app_user WHERE id=$1 FOR SHARE",
      [userId],
    )
  ).rows[0];
  if (!row)
    throw new AccessError(403, "REGISTRATION_REQUIRED", "利用登録が必要です");
  if (row.banned)
    throw new AccessError(403, "USER_BANNED", "利用が停止されています");
  if (admin && row.role !== "admin")
    throw new AccessError(403, "ADMIN_REQUIRED", "管理者の権限が必要です");
  return member(row);
}

/** Shared by HTTP, local recovery, and the later MCP adapter. */
export class Operations {
  readonly mcp: McpAuthorization;
  readonly billing: Billing;
  readonly backups = new Backups();
  readonly models: ModelSettings;
  /** 応答を保存せず、再送でも権限を確かめて読み直す照会。全体の操作ロックの外で読む。 */
  readonly liveReads: {
    [K in LiveOperation]: LiveRead<Extract<Input, { operation: K }>>;
  } = {
    "boards.list": ({ worldId, placeId, before }, source) =>
      boardPage(this.pool, worldId, placeId, before, async (ids) => {
        const { graph } = source;
        return graph
          ? source.within(() =>
              this.#access(source.context)
                .botPlay.store.context(graph)
                .nodes(ids),
            )
          : undefined;
      }),
    "playRequests.read": ({ worldId, id, ...more }, source) =>
      readPlayRequest(
        this.pool,
        this.#access(source.context).botPlay.store,
        worldId,
        id,
        source,
        more,
      ),
    "reportTrades.read": (input, source) =>
      readReportTrade(
        this.pool,
        this.#access(source.context).botPlay.store,
        input,
        source,
      ),
    "playActivity.read": ({ query }, source) =>
      readPlayActivity(
        this.pool,
        this.#access(source.context).botPlay.store,
        source,
        query,
      ),
    "playOutcomes.read": ({ query }, { context, ...source }) =>
      readPlayOutcomes(
        this.pool,
        this.#access(context).botPlay.store,
        query,
        source,
      ),
    "reservationPatrol.read": ({ query }, source) =>
      readReservationPatrol(
        this.pool,
        this.#access(source.context).botPlay.store,
        source,
        query,
      ),
    "reservationOutcomes.read": ({ query }, source) =>
      readReservationOutcomes(
        this.pool,
        this.#access(source.context).botPlay.store,
        source,
        query,
      ),
  };
  readonly readSlots = new ReadSlots();
  clock = () => new Date();
  constructor(
    readonly pool: pg.Pool,
    readonly tokenSecret: string,
    transport: typeof fetch = fetch,
    mcpOptions: ConstructorParameters<typeof McpAuthorization>[1] = {},
  ) {
    if (!/^[a-f0-9]{64}$/.test(tokenSecret))
      throw new Error(
        "OPERATIONS_TOKEN_SECRETを設定してください（pnpm auth:init）",
      );
    this.models = new ModelSettings(pool, tokenSecret, transport);
    this.mcp = new McpAuthorization(pool, mcpOptions);
    this.billing = new Billing(pool, transport);
  }
  async setup() {
    await PlayerTools.setup(this.pool);
    await setupBilling(this.pool);
    await ModelSettings.setup(this.pool);
    await ModelLimits.setup(this.pool);
    await ExecutionBudget.setup(this.pool);
    await RuntimeMonitor.setup(this.pool);
    await WorldBudget.setup(this.pool);
    await InspectionStore.setup(this.pool);
    await defineSchema(
      this.pool,
      `CREATE TABLE IF NOT EXISTS session_play_policy (
      singleton boolean PRIMARY KEY CHECK(singleton),
      turn_calls bigint NOT NULL DEFAULT 8 CHECK(turn_calls>0),
      receipt_timeout_seconds bigint NOT NULL DEFAULT 600 CHECK(receipt_timeout_seconds>0),
      version integer NOT NULL DEFAULT 1,updated_by uuid,updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO session_play_policy(singleton) VALUES(true) ON CONFLICT DO NOTHING;`,
    );
    await defineSchema(
      this.pool,
      `CREATE TABLE IF NOT EXISTS app_user (
      id uuid PRIMARY KEY REFERENCES app_identity(id),role text NOT NULL CHECK(role IN ('admin','user')),
      banned boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE app_user ADD COLUMN IF NOT EXISTS public_spectating boolean NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS public_dice_basis boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS operation_state (singleton boolean PRIMARY KEY CHECK(singleton),
        bootstrapped boolean NOT NULL DEFAULT false,invite_required boolean NOT NULL DEFAULT true);
      INSERT INTO operation_state(singleton) VALUES(true) ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS app_invite (id uuid PRIMARY KEY, token_hash text UNIQUE NOT NULL,
        expires_at timestamptz NOT NULL,max_uses bigint NOT NULL CHECK(max_uses>0),uses bigint NOT NULL DEFAULT 0,
        revoked boolean NOT NULL DEFAULT false,created_by uuid NOT NULL REFERENCES app_user(id),created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS invite_use(invite_id uuid NOT NULL REFERENCES app_invite(id),user_id uuid NOT NULL REFERENCES app_user(id),
        used_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(invite_id,user_id));
      ALTER TABLE app_invite ADD COLUMN IF NOT EXISTS construction_id uuid;
      CREATE TABLE IF NOT EXISTS world_participation(
        user_id uuid NOT NULL REFERENCES app_user(id), construction_id uuid NOT NULL,
        PRIMARY KEY(user_id,construction_id));
      CREATE TABLE IF NOT EXISTS operation_request(id uuid PRIMARY KEY,actor_id uuid REFERENCES app_identity(id),
        operation text NOT NULL,input_hash text NOT NULL,result jsonb,error jsonb,created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS operation_request_actor ON operation_request(actor_id);
      CREATE INDEX IF NOT EXISTS operation_story_read ON operation_request((result->'story'->>'id')) WHERE operation='stories.read';
      CREATE INDEX IF NOT EXISTS operation_story_items ON operation_request USING gin((result->'items') jsonb_path_ops) WHERE operation='stories.list';
      CREATE TABLE IF NOT EXISTS operation_audit(id bigserial PRIMARY KEY,request_id uuid NOT NULL REFERENCES operation_request(id),
        actor_id uuid REFERENCES app_identity(id),operation text NOT NULL,outcome text NOT NULL,details jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS operation_audit_request ON operation_audit(request_id,id);
      CREATE INDEX IF NOT EXISTS operation_audit_npc ON operation_audit((details->>'actorId')) WHERE operation='npcs.put';
      CREATE INDEX IF NOT EXISTS operation_audit_npc_owner
        ON operation_audit((details->>'actorId'),(details->>'userId'),request_id)
        WHERE operation='npcs.put' AND outcome='accepted';`,
    );
    await this.pool.query(`CREATE TABLE IF NOT EXISTS player_preset (
      id uuid PRIMARY KEY,title text NOT NULL,description text NOT NULL,settings text NOT NULL,
      version integer NOT NULL DEFAULT 1,updated_by uuid NOT NULL REFERENCES app_identity(id),updated_at timestamptz NOT NULL DEFAULT now());`);
  }
  /** 使えない招待なら、登録の手続きに入る前に本人へ見せる理由と、招待の対象の世界を返す。 */
  async invitationProblem(token: string) {
    const invite = (
      await this.pool.query<{
        open: boolean;
        free: boolean;
        worldId: string | null;
      }>(
        `SELECT NOT revoked AND expires_at>now() AS open,uses<max_uses AS free,construction_id AS "worldId" FROM app_invite WHERE token_hash=$1`,
        [hash(token)],
      )
    ).rows[0];
    if (invite?.open && invite.free) return;
    return {
      text: `この招待URLは${invite?.open ? "招待枠が埋まったため" : ""}使えません。招待を送った人に確認してください。`,
      worldId: invite?.worldId,
    };
  }
  /** 招待待ちの登録を受け付けている公開中の世界。 */
  async waitlists(worldId?: string) {
    return (
      await this.pool.query<{
        id: string;
        title: string;
        description: string;
        accepting: boolean;
        url: string;
      }>(
        `SELECT id,coalesce(nullif(public_title,''),id::text) AS title,public_description AS description,accepting,waitlist_url AS url
       FROM world_construction WHERE published AND waitlist_url IS NOT NULL AND ($1::uuid IS NULL OR id=$1) ORDER BY id DESC`,
        [worldId ?? null],
      )
    ).rows;
  }
  async invitationWorld(token: string) {
    return (
      await this.pool.query<{ title: string }>(
        `SELECT coalesce(nullif(w.public_title,''),w.id::text) AS title FROM app_invite i JOIN world_construction w ON w.id=i.construction_id
       WHERE i.token_hash=$1`,
        [hash(token)],
      )
    ).rows[0];
  }
  async state(userId: string) {
    const user = (
      await this.pool.query<UserRow>("SELECT * FROM app_user WHERE id=$1", [
        userId,
      ])
    ).rows[0];
    const state = (
      await this.pool.query<{
        bootstrapped: boolean;
        invite_required: boolean;
      }>("SELECT * FROM operation_state WHERE singleton")
    ).rows[0]!;
    return {
      member: user ? member(user) : null,
      inviteRequired: state.invite_required,
      bootstrapAvailable: !state.bootstrapped,
      legalConsentRequired: !(await hasLegalConsent(this.pool, userId)),
    };
  }
  async spectating(
    userId: string,
    isPublic?: boolean,
    publicDiceBasis?: boolean,
  ) {
    const fields =
      'public_spectating AS "public",public_dice_basis AS "publicDiceBasis"';
    const read = isPublic === undefined && publicDiceBasis === undefined;
    const setting = (
      await this.pool.query<{ public: boolean; publicDiceBasis: boolean }>(
        read
          ? `SELECT ${fields} FROM app_user WHERE id=$1 AND NOT banned`
          : `UPDATE app_user SET public_spectating=COALESCE($2,public_spectating),public_dice_basis=COALESCE($3,public_dice_basis) WHERE id=$1 AND NOT banned RETURNING ${fields}`,
        read ? [userId] : [userId, isPublic, publicDiceBasis],
      )
    ).rows[0];
    if (!setting) {
      await this.authorize(userId);
      throw new AccessError(403, "USER_BANNED", "利用が停止されています");
    }
    return setting;
  }
  async catalog(
    userId: string,
    before?: string,
    worldId?: string,
    players?: WorldPlayers,
  ) {
    const account = await this.authorize(userId);
    const rows = (
      await this.pool.query(
        `SELECT c.id,c.world_id,c.free_player_limit,c.public_title AS title,c.public_description AS description,c.player_settings AS "playerSettings",c.combat_mode AS "combatMode",c.accepting,c.published AND c.waitlist_url IS NOT NULL AS waitlist,
      c.accepting AND c.published AND c.world_id IS NOT NULL AND c.state IN ('finished','playing','play_paused') AS "canJoin"
      FROM world_construction c WHERE ($2::uuid IS NULL OR c.id<$2) AND ($3::uuid IS NULL OR c.id=$3)
      AND (c.published OR EXISTS (SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
        WHERE a.construction_id=c.id AND a.role='player' AND s.active AND s.user_id=$1))
      ORDER BY c.id DESC LIMIT 51`,
        [userId, before ?? null, worldId ?? null],
      )
    ).rows;
    const row = rows[0];
    if (worldId && players && row?.canJoin) {
      const block = await players.joinBlock(
        this.pool,
        userId,
        worldId,
        row.world_id,
        account.role,
        row.free_player_limit,
      );
      if (block) {
        row.canJoin = false;
        row.joinBlock = block;
      }
    }
    return WorldCatalogPage.parse({
      items: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49]!.id : null,
    });
  }
  async presets(userId: string, before?: string) {
    await this.authorize(userId);
    const rows = (
      await this.pool.query(
        "SELECT id,title,description,version FROM player_preset WHERE ($1::uuid IS NULL OR id<$1) ORDER BY id DESC LIMIT 51",
        [before ?? null],
      )
    ).rows;
    return PlayerPresetPage.parse({
      items: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49]!.id : null,
    });
  }
  async authorize(
    userId: string,
    admin = false,
    database: Database = this.pool,
  ) {
    return requireMember(database, userId, admin);
  }
  #token(id: string) {
    return `${id}.${createHmac("sha256", this.tokenSecret).update(`invite:${id}`).digest("base64url")}`;
  }
  async #legacySource(
    userId: string,
    token: string | undefined,
    db: Database,
    lock = false,
  ) {
    const source = token
      ? (
          await db.query<{ id: string; user_id: string | null }>(
            `SELECT id,user_id FROM world_subject WHERE token_hash=$1 AND active${lock ? " FOR UPDATE" : ""}`,
            [hash(token)],
          )
        ).rows[0]
      : undefined;
    if (!source)
      throw new AccessError(
        401,
        "LEGACY_COOKIE_REQUIRED",
        "このブラウザーで引き継げるデータが見つかりません",
      );
    if (source.user_id && source.user_id !== userId)
      throw new AccessError(
        403,
        "LEGACY_ALREADY_CLAIMED",
        "このデータは別のユーザーへ引き継ぎ済みです",
      );
    return source;
  }
  async #legacySnapshot(id: string, db: Database) {
    const row = (
      await db.query<{ total: string; version: string }>(
        `SELECT count(DISTINCT construction_id)::text AS total,
        md5($1::text||coalesce(string_agg(construction_id::text||':'||role||':'||coalesce(actor_id::text,''),',' ORDER BY construction_id,role),'')) AS version
        FROM world_access WHERE subject_id=$1::uuid`,
        [id],
      )
    ).rows[0]!;
    return { total: Number(row.total), version: row.version };
  }
  async legacyPreview(userId: string, token?: string, before?: string) {
    await this.authorize(userId);
    const source = await this.#legacySource(userId, token, this.pool);
    const snapshot = await this.#legacySnapshot(source.id, this.pool);
    const rows = (
      await this.pool.query<{
        id: string;
        prompt: string;
        actorId: string | null;
      }>(
        `SELECT a.construction_id AS id,b.initial_prompt AS prompt,max(a.actor_id::text)::uuid AS "actorId"
       FROM world_access a JOIN world_build b ON b.run_id=a.construction_id
       WHERE a.subject_id=$1 AND ($2::uuid IS NULL OR a.construction_id<$2)
       GROUP BY a.construction_id,b.initial_prompt ORDER BY a.construction_id DESC LIMIT 51`,
        [source.id, before ? z.uuid().parse(before) : null],
      )
    ).rows;
    return LegacyClaimPage.parse({
      subjectId: source.id,
      linked: source.user_id === userId,
      ...snapshot,
      items: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49]!.id : null,
    });
  }
  async execute(
    actor: string,
    requestId: string,
    input: Input,
    context: Context = {},
  ) {
    return McpOrigin.run(
      context.mcp
        ? { grantId: context.mcp.grantId, scope: input.operation }
        : (context.continuation ?? null),
      () =>
        this.#execute(
          z.uuid().parse(actor),
          requestId,
          Operation.parse(input),
          context,
        ),
    );
  }
  async recover(userId: string, requestId: string, reason: string) {
    return this.#execute(null, z.uuid().parse(requestId), {
      operation: "recovery.admin",
      userId: z.uuid().parse(userId),
      reason: z.string().trim().min(1).parse(reason),
    });
  }
  async #execute(
    actor: string | null,
    requestId: string,
    input:
      Input | { operation: "recovery.admin"; userId: string; reason: string },
    context: Context = {},
  ) {
    z.uuid().parse(requestId);
    const digest = hash(JSON.stringify(input));
    // 断った時も対象と理由の区分を監査に残す。どちらもIDと区分だけである。
    const { operation, ...target } = input;
    const offer = operation === "offers.close" || operation === "offers.reopen";
    const audited = offer ? target : {};
    await this.pool.query(
      "INSERT INTO operation_request(id,actor_id,operation,input_hash) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [requestId, actor, input.operation, digest],
    );
    let preflightError: AccessError | undefined;
    let dependencies:
      | { configurationVersion?: number; credentials: Record<string, number> }
      | undefined;
    if (
      actor &&
      (input.operation === "models.put" ||
        input.operation === "credentials.put") &&
      !(
        await this.pool.query(
          "SELECT id FROM operation_request WHERE id=$1 AND actor_id=$2 AND (result IS NOT NULL OR error IS NOT NULL)",
          [requestId, actor],
        )
      ).rowCount
    ) {
      try {
        await this.authorize(actor, true);
        await this.#mcpCheck(this.pool, actor, input, context);
        if (input.operation === "models.put")
          dependencies = {
            credentials: await this.models.verify(input.configuration),
          };
        else {
          const current = await this.models.latest();
          dependencies = {
            configurationVersion: current?.version ?? 0,
            credentials: {},
          };
          if (
            current &&
            [
              current.configuration.default.provider,
              current.configuration.resolution.provider,
            ].includes(input.provider)
          )
            await this.models.verify(current.configuration, input);
        }
      } catch (error) {
        preflightError =
          error instanceof AccessError
            ? error
            : new AccessError(
                409,
                "MODEL_CHECK_FAILED",
                error instanceof ModelCheckFailed
                  ? error.message
                  : "モデル設定または接続を確認できません",
              );
      }
    }
    let profile: PromotionProfile | undefined;
    if (
      actor &&
      input.operation === "npcs.decidePromotion" &&
      input.approve &&
      (
        await this.pool.query(
          "SELECT 1 FROM operation_request WHERE id=$1 AND actor_id=$2 AND input_hash=$3 AND result IS NULL AND error IS NULL",
          [requestId, actor, digest],
        )
      ).rowCount
    ) {
      try {
        await this.authorize(actor, true);
        await this.#mcpCheck(this.pool, actor, input, context);
        await RuntimeControl.check(this.pool, {});
        profile = await prepareManualProfile(
          this.#access(context).botPlay,
          input.worldId,
          input.promotionId,
          actor,
          input.profile,
        );
      } catch (error) {
        if (error instanceof ModelCallInProgress)
          throw new AccessError(409, "REQUEST_IN_PROGRESS", error.message);
        preflightError =
          error instanceof AccessError
            ? error
            : new AccessError(
                409,
                "PROMOTION_PROFILE_UNAVAILABLE",
                "人物設定を作成できなかったため保留しました。設定を確認し改めて承認してください",
              );
      }
    }
    const live = (this.liveReads as Record<string, LiveRead<typeof input>>)[
      input.operation
    ];
    let observed: Record<string, unknown> = {};
    if (
      live &&
      actor &&
      (
        await this.pool.query(
          "SELECT 1 FROM operation_request WHERE id=$1 AND actor_id=$2 AND input_hash=$3",
          [requestId, actor, digest],
        )
      ).rowCount
    )
      try {
        await this.authorize(actor, true);
        await this.#mcpCheck(this.pool, actor, input, context);
        const world = (
          await this.pool.query<{ world_id: string | null }>(
            "SELECT world_id FROM world_construction WHERE id=$1",
            [targetWorld(input)],
          )
        ).rows[0];
        if (!world)
          throw new AccessError(404, "WORLD_NOT_FOUND", "世界が見つかりません");
        observed = await this.readSlots.run((within) =>
          live(input, {
            observedAt: this.clock().toISOString(),
            graph: world.world_id,
            context,
            within,
          }),
        );
      } catch (error) {
        if (!(error instanceof AccessError))
          console.error("照会の読み取りに失敗", input.operation, error);
        preflightError =
          error instanceof AccessError
            ? error
            : new AccessError(
                503,
                "READ_FAILED",
                "記録を読み取れませんでした。時間をおいて読み直してください",
              );
      }
    const database = await this.pool.connect();
    let result: Record<string, unknown> = {},
      failure: AccessError | undefined;
    try {
      await database.query("BEGIN");
      await database.query(
        "SELECT singleton FROM operation_state WHERE singleton FOR UPDATE",
      );
      const saved = (
        await database.query<{
          actor_id: string | null;
          input_hash: string;
          result: Record<string, unknown> | null;
          error: {
            status: 403 | 404 | 409;
            code: string;
            message: string;
          } | null;
        }>("SELECT * FROM operation_request WHERE id=$1", [requestId])
      ).rows[0];
      const completed =
        !live && !!saved && (saved.result !== null || saved.error !== null);
      if (saved && (saved.actor_id !== actor || saved.input_hash !== digest)) {
        await this.#audit(
          database,
          actor,
          requestId,
          input.operation,
          "conflict",
          audited,
        );
        await database.query("COMMIT");
        throw new AccessError(
          409,
          "REQUEST_CONFLICT",
          "同じ要求IDに異なる内容は使用できません",
        );
      }
      await database.query("SAVEPOINT operation");
      try {
        if (actor && input.operation !== "account.register")
          await this.authorize(
            actor,
            !["account.claim", "worlds.join", "worlds.resumeJoin"].includes(
              input.operation,
            ),
            database,
          );
        if (actor) await this.#mcpCheck(database, actor, input, context, true);
        if (
          actor &&
          ["worlds.join", "worlds.resumeJoin"].includes(input.operation)
        )
          await requireLegalConsent(database, actor);
        if (actor && input.operation === "account.register") {
          const current = (
            await database.query<UserRow>(
              "SELECT * FROM app_user WHERE id=$1",
              [actor],
            )
          ).rows[0];
          if (current?.banned)
            throw new AccessError(403, "USER_BANNED", "利用が停止されています");
          if (!current) await requireLegalConsent(database, actor);
        }
        if (completed) {
          if (saved.error)
            throw new AccessError(
              saved.error.status,
              saved.error.code,
              saved.error.message,
            );
          result = saved!.result!;
        } else if (preflightError) throw preflightError;
        else {
          if (
            dependencies &&
            !(await this.models.unchanged(database, dependencies))
          )
            throw new AccessError(
              409,
              "SETTINGS_CHANGED",
              "接続確認中に設定が変わりました。現在の設定を読み直してください",
            );
          result = live
            ? observed
            : await this.#perform(
                database,
                actor,
                input as Stored,
                context,
                requestId,
                profile,
              );
        }
        if (completed || input.operation === "requests.read")
          await this.#checkReadReplay(
            database,
            requestId,
            input.operation,
            result,
            context.mcp,
          );
      } catch (error) {
        if (
          !(error instanceof AccessError) &&
          !(error instanceof RuntimeStopped)
        )
          throw error;
        await database.query("ROLLBACK TO SAVEPOINT operation");
        failure =
          error instanceof RuntimeStopped
            ? new AccessError(409, error.code, error.message)
            : error;
      }
      const retryableFailure =
        !!failure &&
        ([401, 403, 503].includes(failure.status) ||
          [
            "MAINTENANCE",
            "USER_BANNED",
            "AUTHORITY_LOST",
            "PLAYER_LIMIT_REACHED",
            "MCP_AUTH_REVOKED",
          ].includes(failure.code));
      if (!completed)
        await database.query(
          "UPDATE operation_request SET result=$2,error=$3 WHERE id=$1",
          [
            requestId,
            failure ? null : JSON.stringify(live ? {} : result),
            failure && !retryableFailure && !live
              ? JSON.stringify({
                  status: failure.status,
                  code: failure.code,
                  message: failure.message,
                })
              : null,
          ],
        );
      await this.#audit(
        database,
        actor,
        requestId,
        input.operation,
        failure ? "denied" : completed ? "replayed" : "accepted",
        {
          ...audited,
          ...(context.mcp
            ? { clientId: context.mcp.clientId, grantId: context.mcp.grantId }
            : {}),
          ...(failure
            ? {
                code: failure.code,
                ...(failure instanceof OfferRefused && {
                  before: failure.state,
                  after: failure.state,
                }),
              }
            : completed ||
                live ||
                input.operation.endsWith(".list") ||
                input.operation === "invites.uses" ||
                input.operation.endsWith(".read") ||
                input.operation.startsWith("monitor.")
              ? {}
              : {
                  ...result,
                  ...("reason" in input ? { reason: input.reason } : {}),
                }),
        },
      );
      await database.query("COMMIT");
    } catch (error) {
      if (!(error instanceof AccessError && error.code === "REQUEST_CONFLICT"))
        await database.query("ROLLBACK");
      throw error;
    } finally {
      database.release();
    }
    if (failure)
      throw offer && failure.status === 403 ? offerNotFound() : failure;
    // 受付停止を先に確定し、Stripeの通信中は共通の操作ロックを保持しない。
    if (input.operation === "billing.stop") {
      await this.billing.inspectCheckouts(
        Number(result.version),
        input.expireOpen,
      );
      return { ...result, ...(await this.billing.summary(this.pool)) };
    }
    if (
      ["backups.configure", "backups.create", "backups.restore"].includes(
        input.operation,
      )
    )
      await this.backups.call("activate", { id: requestId });
    if (input.operation === "invites.create")
      return { ...result, token: this.#token(result.id as string) };
    return result;
  }
  async #mcpCheck(
    db: Database,
    actor: string,
    input:
      Input | { operation: "recovery.admin"; userId: string; reason: string },
    context: Context,
    lock = false,
  ) {
    const p = context.mcp;
    if (!p) return;
    if (p.userId !== actor)
      throw new AccessError(
        403,
        "MCP_ACTOR_MISMATCH",
        "認可された利用者を変更できません",
      );
    let worldId = targetWorld(input);
    if (input.operation === "inspection.select")
      worldId = input.selection.worldId;
    if (input.operation === "jobs.read" || input.operation === "jobs.resume") {
      if (input.kind === "construction") worldId = input.id;
      else
        worldId = (
          await db.query(
            `SELECT construction_id FROM ${input.kind === "scene" ? "world_scene" : "world_join"} WHERE id=$1`,
            [input.id],
          )
        ).rows[0]?.construction_id;
    }
    if (input.operation === "worlds.resumeJoin")
      worldId = (
        await db.query("SELECT construction_id FROM world_join WHERE id=$1", [
          input.joinId,
        ])
      ).rows[0]?.construction_id;
    if (input.operation === "stories.read")
      worldId = (
        await db.query("SELECT world_id FROM player_story WHERE id=$1", [
          input.storyId,
        ])
      ).rows[0]?.world_id;
    await this.mcp.check(db, p, input.operation, worldId, lock);
    if (input.operation === "costs.read" && input.query.view === "economics")
      await this.mcp.check(db, p, "activity.read", worldId, lock);
  }
  async #audit(
    database: Database,
    actor: string | null,
    request: string,
    operation: string,
    outcome: string,
    details: unknown,
  ) {
    await database.query(
      "INSERT INTO operation_audit(request_id,actor_id,operation,outcome,details) VALUES($1,$2,$3,$4,$5)",
      [request, actor, operation, outcome, JSON.stringify(details)],
    );
  }
  // 過去の応答を一括更新せず、要求の再送と requests.read のどちらでも元の取得時点を照合する。
  async #checkReadReplay(
    db: Database,
    id: string,
    operation: string,
    result: Record<string, unknown>,
    principal: Context["mcp"],
  ) {
    const indirect = operation === "requests.read";
    while (operation === "requests.read" && result.result) {
      id = result.id as string;
      operation = result.operation as string;
      result = result.result as Record<string, unknown>;
    }
    if (indirect && principal && operation === "costs.read" && result.economics)
      await this.mcp.check(db, principal, "activity.read", undefined, true);
    if (operation !== "stories.read" && operation !== "stories.list") return;
    const items = operation === "stories.read" ? [result.story] : result.items;
    const ids = (items as { id: string }[]).map((item) => item.id);
    if (
      (
        await db.query(
          `SELECT 1 FROM player_story WHERE id=ANY($1::uuid[]) AND last_hold_at >=
        (SELECT created_at FROM operation_request WHERE id=$2) LIMIT 1`,
          [ids, id],
        )
      ).rowCount
    )
      throw new AccessError(
        404,
        "STORY_NOT_FOUND",
        "作品の掲載状況が変わりました。読み直してください",
      );
  }

  async #perform(
    db: pg.PoolClient,
    actor: string | null,
    input: Stored,
    context: Context,
    requestId: string,
    profile?: PromotionProfile,
  ): Promise<Record<string, unknown>> {
    switch (input.operation) {
      case "inspection.select":
        return InspectionStore.select(db, input.selection);
      case "inspection.read":
        return InspectionStore.read(
          db,
          input.worldId,
          input.manifestId,
          input.after,
        );
      case "inspection.evaluate": {
        await InspectionStore.manifest(db, input.worldId, input.manifestId);
        if (
          !(
            await db.query(
              "SELECT version FROM llm_settings WHERE version=$1",
              [input.configuration.configurationVersion],
            )
          ).rowCount
        )
          throw new AccessError(
            409,
            "INSPECTION_MODEL_NOT_FOUND",
            "保存済みの評価モデル設定版を指定してください",
          );
        await db.query(
          "INSERT INTO inspection_evaluation(id,manifest_id,configuration) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
          [requestId, input.manifestId, input.configuration],
        );
        return { id: requestId, status: "queued" };
      }
      case "inspection.evaluation": {
        const row = (
          await db.query(
            'SELECT e.id,e.manifest_id AS "manifestId",e.configuration,e.status,e.result FROM inspection_evaluation e JOIN inspection_manifest m ON m.id=e.manifest_id WHERE e.id=$1 AND m.world_id=$2',
            [input.id, input.worldId],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(
            404,
            "INSPECTION_EVALUATION_NOT_FOUND",
            "評価実行が見つかりません",
          );
        return row;
      }
      case "inspection.history":
        return inspectionHistory(db, input.query);
      case "inspection.settings":
        return inspectionSettings(db, input.worldId);
      case "inspection.configure":
        return configureInspection(
          db,
          input.worldId,
          input.configuration,
          input.expectedVersion,
        );
      case "requests.read": {
        const row = (
          await db.query(
            `SELECT r.operation,r.result,r.error,a.outcome,a.details->>'code' AS code FROM operation_request r
          LEFT JOIN LATERAL (SELECT outcome,details FROM operation_audit WHERE request_id=r.id ORDER BY id DESC LIMIT 1) a ON true
          WHERE r.id=$1 AND r.actor_id=$2`,
            [input.id, actor],
          )
        ).rows[0];
        if (!row) return { id: input.id, state: "unreceived" };
        if (context.mcp)
          await this.mcp.check(db, context.mcp, row.operation, undefined, true);
        return {
          id: input.id,
          operation: row.operation,
          state: row.error
            ? "failed"
            : row.result !== null
              ? "accepted"
              : "pending",
          outcome: row.outcome ?? null,
          code: row.code ?? null,
          result:
            row.result && row.operation === "invites.create"
              ? { ...row.result, token: this.#token(row.result.id) }
              : row.result,
          error: row.error,
        };
      }
      case "mcp.clients.list":
        return {
          ...(await this.mcp.clients(db, input.before)),
          resource: this.mcp.resource,
        };
      case "mcp.clients.put":
        return this.mcp.put(
          db,
          input.clientId,
          input.configuration,
          input.expectedVersion,
          actor!,
          input.advertisedReadScopes,
        );
      case "mcp.grants.list":
        return this.mcp.grants(db, input.before);
      case "mcp.grants.revoke": {
        const r = (
          await db.query(
            "UPDATE mcp_grant SET revoked=true WHERE id=$1 RETURNING id,revoked",
            [input.grantId],
          )
        ).rows[0];
        if (!r)
          throw new AccessError(
            404,
            "MCP_GRANT_NOT_FOUND",
            "認可が見つかりません",
          );
        return r;
      }
      case "worlds.list": {
        const allowed = context.mcp
          ? await this.mcp.worlds(db, context.mcp)
          : null;
        const rows = (
          await db.query(
            "SELECT id FROM world_construction WHERE ($1::uuid IS NULL OR id<$1) AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY id DESC LIMIT 51",
            [input.before ?? null, allowed],
          )
        ).rows;
        return {
          items: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49].id : null,
        };
      }
      case "worlds.read": {
        return {
          world: await this.#access(context).status(actor!, input.worldId),
        };
      }
      case "worlds.records":
        return this.#access(context).records(
          actor!,
          input.worldId,
          input.before,
        );
      case "worlds.create":
        return this.#access(context).create(actor!, {
          requestId,
          prompt: input.prompt,
          playerSettings: input.playerSettings,
          budgetUsd: input.budgetUsd,
        });
      case "worlds.command":
        return this.#access(context).command(actor!, input.worldId, {
          ...input.command,
          requestId,
        });
      case "worlds.graph":
        return new WorldManagement(this.#access(context).players).read(
          db,
          input.worldId,
          input.query,
        );
      case "worlds.edit": {
        await RuntimeControl.check(db, {}, true, "worlds.edit");
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,225))",
          [input.worldId],
        );
        return new WorldManagement(this.#access(context).players).edit(
          db,
          actor!,
          input.worldId,
          requestId,
          input,
        );
      }
      case "worlds.environment": {
        await RuntimeControl.check(db, {}, true, "worlds.edit");
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,225))",
          [input.worldId],
        );
        return new WorldManagement(this.#access(context).players).environment(
          db,
          actor!,
          input.worldId,
          requestId,
          input,
        );
      }
      case "stories.list":
        return new Stories(this.pool).list(actor!, input);
      case "stories.read":
        return new Stories(this.pool).read(actor!, input.storyId, input);
      case "stories.stats":
        return new Stories(this.pool).stats(actor!, input);
      case "blueprints.create":
      case "blueprints.publish": {
        const play = this.#access(context).botPlay;
        const world = await play.world(input.worldId, db);
        return input.operation === "blueprints.create"
          ? play.blueprints.createDraft(
              db,
              input.worldId,
              world,
              input.template,
            )
          : play.blueprints.publish(db, input.worldId, world, input.template);
      }
      case "boards.edit":
      case "boards.remove": {
        const { botPlay } = this.#access(context);
        const { id } = await botPlay.world(input.worldId, db);
        const { notice, ...post } = await moderatePost(
          db,
          botPlay.store.context(id),
          input.worldId,
          input.postId,
          input.operation === "boards.edit" ? input.text : undefined,
        );
        await botPlay.tools.playerNotice(
          db,
          input.worldId,
          post.authorId,
          derivedId(`${requestId}:board-notice`),
          notice,
          // 運営が文を書いて送るお知らせではなく、操作の結果の自動の知らせである。
          "system",
        );
        return { postId: input.postId, ...post };
      }
      case "offers.close":
      case "offers.reopen": {
        const { botPlay } = this.#access(context);
        const { id: graph } = await botPlay.world(input.worldId, db);
        const scope = { db, store: botPlay.store, graph, requestId };
        return input.operation === "offers.close"
          ? closeOffer(scope, input)
          : reopenOffer(scope, input);
      }
      case "notices.send":
        return this.#access(context).botPlay.sendNotice(
          db,
          input.worldId,
          requestId,
          input.text,
          input.actorIds,
        );
      case "reports.list":
        return this.#access(context).botPlay.tools.reports(
          db,
          input.worldId,
          input.before,
          input.handled,
        );
      case "reports.put": {
        if (!input.decision && input.issueNumber === undefined)
          throw new AccessError(
            400,
            "REPORT_UPDATE_EMPTY",
            "Issue番号か運営者の決定を指定してください",
          );
        const report = (
          await db.query(
            "SELECT decision_id FROM player_report WHERE world_id=$1 AND id=$2 FOR UPDATE",
            [input.worldId, input.reportId],
          )
        ).rows[0];
        if (!report)
          throw new AccessError(
            404,
            "REPORT_NOT_FOUND",
            "報告が見つかりません",
          );
        if (input.decision) {
          if (report.decision_id)
            throw new AccessError(
              409,
              "REPORT_ALREADY_DECIDED",
              "この報告には決定が記録されています",
            );
          await db.query(
            "INSERT INTO operator_decision(id,requested_by,question,answer,decided_by,decided_at) VALUES($1,$2,$3,$4,$2,now())",
            [requestId, actor, input.reason, input.decision],
          );
        }
        return (
          await db.query(
            `UPDATE player_report SET issue_number=coalesce($3,issue_number),decision_id=coalesce($4,decision_id)
           WHERE world_id=$1 AND id=$2 RETURNING id,issue_number AS "issueNumber",decision_id AS "decisionId",true AS handled`,
            [
              input.worldId,
              input.reportId,
              input.issueNumber,
              input.decision ? requestId : null,
            ],
          )
        ).rows[0];
      }
      case "activity.read":
        return this.#access(context).botPlay.tools.activity(
          db,
          input.worldId,
          input.days,
        );
      case "promotionPolicy.read":
      case "promotionPolicy.put": {
        await this.#access(context).botPlay.construction.get(input.worldId);
        if (input.operation === "promotionPolicy.put")
          await db.query(
            "INSERT INTO npc_promotion_policy(world_id,condition,version,admin) VALUES($1,$2,$3,$4) ON CONFLICT(world_id) DO UPDATE SET condition=EXCLUDED.condition,version=EXCLUDED.version,admin=EXCLUDED.admin",
            [input.worldId, input.condition, requestId, actor],
          );
        return (
          (
            await db.query(
              "SELECT condition,version FROM npc_promotion_policy WHERE world_id=$1",
              [input.worldId],
            )
          ).rows[0] ?? { condition: "", version: null }
        );
      }
      case "creationPolicy.read":
      case "creationPolicy.put": {
        const { botPlay } = this.#access(context);
        await botPlay.construction.get(input.worldId);
        if (input.operation === "creationPolicy.put") {
          await db.query(
            `INSERT INTO creation_policy(world_id,criteria,version,admin,shown,fumble_criteria,skill_criteria,explore_criteria,dice,laws)
              VALUES($1,coalesce($2,''),$3,$4,coalesce($5,false),coalesce($6,''),coalesce($7,''),coalesce($8,''),$9,$10)
              ON CONFLICT(world_id) DO UPDATE SET criteria=coalesce($2,creation_policy.criteria),
                version=EXCLUDED.version,admin=EXCLUDED.admin,shown=coalesce($5,creation_policy.shown),
                fumble_criteria=coalesce($6,creation_policy.fumble_criteria),skill_criteria=coalesce($7,creation_policy.skill_criteria),
                explore_criteria=coalesce($8,creation_policy.explore_criteria),dice=coalesce($9,creation_policy.dice),
                laws=coalesce($10,creation_policy.laws)`,
            [
              input.worldId,
              input.criteria ?? null,
              requestId,
              actor,
              input.shown ?? null,
              input.fumbleCriteria ?? null,
              input.skillCriteria ?? null,
              input.exploreCriteria ?? null,
              input.dice ?? null,
              input.laws ?? null,
            ],
          );
        }
        return {
          ...((
            await db.query(
              `SELECT criteria,version,shown,coalesce(dice,$2::jsonb) AS dice,fumble_criteria AS "fumbleCriteria",skill_criteria AS "skillCriteria",explore_criteria AS "exploreCriteria" FROM creation_policy WHERE world_id=$1`,
              [input.worldId, defaultDice],
            )
          ).rows[0] ?? {
            criteria: "",
            version: null,
            shown: false,
            fumbleCriteria: "",
            skillCriteria: "",
            exploreCriteria: "",
            dice: defaultDice,
          }),
          defaultCriteria: defaultCreationCriteria,
          defaultFumbleCriteria,
          defaultSkillCriteria,
          defaultExploreCriteria,
          laws: await getWorldLaws(db, input.worldId),
          ...(input.operation === "creationPolicy.read"
            ? {
                extensions: await publishedLaws(
                  db,
                  input.worldId,
                  input.before,
                ),
              }
            : input.extension && {
                extension: await publishLaw(
                  db,
                  input.worldId,
                  requestId,
                  input.extension,
                  botPlay.store.context(
                    (await botPlay.world(input.worldId)).id,
                  ),
                ),
              }),
        };
      }
      case "npcs.promotions":
        return this.#access(context).botPlay.tools.promotions(
          db,
          input.worldId,
          undefined,
          input.before,
        );
      case "npcs.decidePromotion": {
        await RuntimeControl.check(db, {}, true);
        const play = this.#access(context).botPlay;
        const result = await play.tools.decidePromotion(
          db,
          actor!,
          input.worldId,
          input.promotionId,
          input.approve,
          profile,
          undefined,
          input,
        );
        if (input.placeId && result.npcId)
          await play.relocate(db, input.worldId, result.npcId, requestId);
        return result;
      }
      case "npcs.requestPromotion": {
        const tools = this.#access(context).botPlay.tools;
        return tools.requestPromotion(
          db,
          input.worldId,
          actor!,
          null,
          { ...input, requestId },
          await tools.promotionSource(db, input.worldId, null, input),
        );
      }
      case "npcs.moveInstant":
        await RuntimeControl.check(db, {}, true);
        await this.#access(context).botPlay.relocate(
          db,
          input.worldId,
          input.actorId,
          requestId,
          input.placeId,
        );
        return { actorId: input.actorId, placeId: input.placeId };
      case "npcs.read":
        return {
          items: (
            await db.query(
              'SELECT actor_id AS "actorId",controller,user_id AS "userId" FROM bot_npc WHERE world_id=$1 ORDER BY actor_id',
              [input.worldId],
            )
          ).rows,
        };
      case "npcs.tasks.list":
        return this.#access(context).botPlay.npcWork.list(db, input);
      case "npcs.memory.read":
        return this.#access(context).botPlay.npcWork.memory(
          db,
          {
            world_id: input.worldId,
            actor_id: input.actorId,
          },
          input.query,
        );
      case "npcs.guidelines.read":
        return this.#access(context).botPlay.npcWork.guidelines(db, {
          world_id: input.worldId,
          actor_id: input.actorId,
        });
      case "npcs.tasks.put":
      case "npcs.memory.put":
      case "npcs.guidelines.put": {
        await RuntimeControl.check(db, {}, true);
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,225))",
          [input.worldId],
        );
        const work = this.#access(context).botPlay.npcWork;
        const scope = { world_id: input.worldId, actor_id: input.actorId };
        if (input.operation === "npcs.tasks.put") {
          if (
            input.command.action === "restore" &&
            input.command.counterpartId
          ) {
            const play = this.#access(context).botPlay;
            const world = await play.world(input.worldId, db);
            if (
              (
                await play.store
                  .context(world.id)
                  .node(input.command.counterpartId)
              )?.kind !== "existence"
            )
              throw new AccessError(
                409,
                "ACTOR_NOT_FOUND",
                "この世界の相手の人物IDを指定してください",
              );
          }
          return work.taskCommand(
            db,
            input.worldId,
            input.actorId,
            actor!,
            requestId,
            input.command,
          );
        }
        if (input.operation === "npcs.memory.put")
          return work.seedMemory(db, scope, actor!, requestId, input.entry);
        return work.setGuidelines(
          db,
          scope,
          actor!,
          requestId,
          input.guidelines,
          input.expectedVersion,
        );
      }
      case "npcs.put": {
        const play = this.#access(context).botPlay,
          world = await play.world(input.worldId, db);
        if (
          (await play.store.context(world.id).node(input.actorId))?.kind !==
          "existence"
        )
          throw new AccessError(
            409,
            "ACTOR_NOT_FOUND",
            "既存の存在を指定してください",
          );
        const user = input.controller === "server" ? actor! : input.userId;
        if (input.controller !== null) {
          if (!user)
            throw new AccessError(
              409,
              "USER_REQUIRED",
              "bot担当の利用者IDを指定してください",
            );
          // 退会の削除処理と同じく、利用者の行を担当用の登録より先に押さえる。
          await requireMember(db, user);
        }
        const prior = (
          await db.query<{ user_id: string | null }>(
            "SELECT user_id FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
            [input.worldId, input.actorId],
          )
        ).rows[0];
        // 初めてNPCにするときは、この人物が共有伝言を読み書きし終えるまで待つ（ADR-244）。
        // 登録が残っていれば共有伝言はもう断られるので、担当の交代と解除では待たない。
        if (!prior)
          await lockBoardPlayer(db, input.worldId, input.actorId, "assign");
        if (prior?.user_id)
          await db.query("UPDATE world_subject SET active=false WHERE id=$1", [
            derivedId(`npc:${input.worldId}:${input.actorId}:${prior.user_id}`),
          ]);
        if (input.controller === null) {
          await db.query(
            "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,NULL,NULL,$3) ON CONFLICT(world_id,actor_id) DO UPDATE SET controller=NULL,user_id=NULL,assignment_id=$3",
            [input.worldId, input.actorId, requestId],
          );
          return { actorId: input.actorId, controller: null };
        }
        await db.query(
          "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(world_id,actor_id) DO UPDATE SET controller=$3,user_id=$4,assignment_id=$5,work_claim=NULL,work_until=NULL",
          [input.worldId, input.actorId, input.controller, user, requestId],
        );
        await db.query(
          "INSERT INTO world_controlled_actor(world_id,actor_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
          [world.id, input.actorId],
        );
        if (input.controller === "server")
          await NpcOrchestrator.wake(db, input.worldId, [input.actorId]);
        if (input.controller === "bot") {
          const subject = derivedId(
            `npc:${input.worldId}:${input.actorId}:${user}`,
          );
          await db.query(
            "INSERT INTO world_subject(id,user_id) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET active=true",
            [subject, user],
          );
          await db.query(
            "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3) ON CONFLICT DO NOTHING",
            [subject, input.worldId, input.actorId],
          );
        }
        return {
          actorId: input.actorId,
          controller: input.controller,
          userId: user,
        };
      }
      case "backups.read":
      case "backups.jobs":
      case "backups.list":
      case "backups.job":
        return this.backups.call(input.operation.slice(8), input);
      case "backups.configure":
      case "backups.create":
      case "backups.restore":
        return this.backups.call("prepare", {
          id: requestId,
          actor,
          input,
          ...(context.mcp
            ? {
                permission: {
                  grantId: context.mcp.grantId,
                  scope: input.operation,
                },
              }
            : {}),
        });
      case "jobs.list":
        return readJobs(db, input.query);
      case "jobs.read":
        return { job: (await readJobs(db, {}, input)).items[0] };
      case "jobs.resume": {
        if (!context.players)
          throw new AccessError(
            503,
            "RUNTIME_NOT_CONFIGURED",
            "実行サービスを設定してください",
          );
        return resumeJob(db, context.players, input.kind, input.id);
      }
      case "playSessions.list":
        return {
          items: await this.#access(context).botPlay.sessions(
            input.worldId,
            db,
          ),
        };
      case "playSessions.advance": {
        const play = this.#access(context).botPlay;
        if (!(await play.advance(db, input.worldId, input.sessionId)))
          throw new AccessError(
            409,
            "SESSION_NOT_STALLED",
            "保存状態から進められる手番はありません。playSessions.listで現在の状態を確認してください",
          );
        return {
          session: (await play.sessions(input.worldId, db, input.sessionId))[0],
        };
      }
      case "monitor.samples":
        return RuntimeMonitor.page(db, "samples", input.query.before);
      case "monitor.notifications":
        return RuntimeMonitor.page(db, "notifications", input.query.before);
      case "monitorWebhook.put": {
        const cipher =
          input.url === null
            ? null
            : seal(
                this.tokenSecret,
                "gestaloka.monitor-webhook.v1",
                "url",
                input.url,
              );
        const row = (
          await db.query(
            "UPDATE runtime_control SET webhook_cipher=$1,webhook_version=webhook_version+1,version=version+1,updated_by=$2,updated_at=now() WHERE singleton AND webhook_version=$3 RETURNING webhook_version AS version,webhook_cipher IS NOT NULL AS configured",
            [cipher, actor, input.expectedVersion],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在の通知先の設定版を読み直してください",
          );
        return row;
      }
      case "runtime.read":
        return RuntimeControl.read(db);
      case "runtime.put": {
        const previous = await RuntimeControl.read(db);
        const { worldEditsUntil, ...configuration } = input.configuration;
        const row = (
          await db.query(
            "UPDATE runtime_control SET configuration=$1,version=version+1,updated_by=$2,updated_at=now() WHERE singleton AND version=$3 RETURNING version",
            [
              configuration.paused && worldEditsUntil
                ? input.configuration
                : configuration,
              actor,
              input.expectedVersion,
            ],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在の運用設定版を読み直してください",
          );
        return {
          ...(await RuntimeControl.read(db)),
          previous: previous.configuration,
        };
      }
      case "costs.read":
        return readCosts(db, input.query);
      case "playUsage.read":
        return readPlayUsage(
          db,
          this.#access(context).botPlay.store,
          input.query,
        );
      case "models.read":
        return this.models.read(db);
      case "models.put": {
        const saved = await this.models.put(
          db,
          input.configuration,
          input.expectedVersion,
          actor,
        );
        if (!saved)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在のモデル設定版を読み直してください",
          );
        return saved;
      }
      case "credentials.put": {
        const saved = await this.models.putSecret(
          db,
          input.provider,
          input.value,
          input.expectedVersion,
          actor,
        );
        if (!saved)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在のAPIキー設定版を読み直してください",
          );
        return saved;
      }
      case "commerceDisclosure.read":
      case "commerceDisclosure.put":
      case "commerceDisclosure.publish": {
        const current = (
          await db.query("SELECT * FROM commerce_disclosure WHERE singleton")
        ).rows[0];
        let row = current;
        if ("expectedVersion" in input) {
          if (current.version !== input.expectedVersion)
            throw new AccessError(
              409,
              "SETTINGS_CHANGED",
              "現在の特商法表記の設定版を読み直してください",
            );
          const next = { ...current, ...input };
          if (next.disclosed && !next.configuration)
            throw new AccessError(
              409,
              "DISCLOSURE_NOT_READY",
              "表記の内容が未設定です。先に「表記の内容を保存」で全項目を設定してください",
            );
          row = (
            await db.query(
              "UPDATE commerce_disclosure SET configuration=$1,disclosed=$2,version=version+1,updated_by=$3,updated_at=now() WHERE singleton RETURNING *",
              [next.configuration, next.disclosed, actor],
            )
          ).rows[0];
        }
        return {
          // 未設定のうちは項目を返さず、管理画面が空の入力欄から始められるようにする。
          ...(row.configuration ? { configuration: row.configuration } : {}),
          disclosed: row.disclosed,
          version: row.version,
          updatedBy: row.updated_by,
          updatedAt: row.updated_at.toISOString(),
        };
      }
      case "billing.read":
      case "billing.stop":
      case "billing.put": {
        let row = (
          await db.query(
            "SELECT * FROM billing_setting WHERE singleton FOR UPDATE",
          )
        ).rows[0];
        if (
          input.operation !== "billing.read" &&
          row.version !== input.expectedVersion
        )
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在の課金の設定版を読み直してください",
          );
        if (input.operation === "billing.stop") {
          row = (
            await db.query(
              "UPDATE billing_setting SET accepting=false,version=version+1,updated_by=$1,updated_at=now() WHERE singleton RETURNING *",
              [actor],
            )
          ).rows[0];
        }
        if (input.operation === "billing.put") {
          const worlds = [...new Set(input.billedWorldIds)];
          const { protectedWorldIds } = await this.billing.summary(db);
          if (protectedWorldIds.some((id: string) => !worlds.includes(id)))
            throw new AccessError(
              409,
              "BILLING_WORLD_IN_USE",
              "契約・申込みがある世界は外せません。受付だけを停止してください。",
            );
          const { rows } = await db.query(
            "SELECT id FROM world_construction WHERE id=ANY($1::uuid[])",
            [worlds],
          );
          const { configuration, disclosed } = await this.billing.setting(db);
          if (
            rows.length !== worlds.length ||
            (worlds.length && !configuration)
          )
            throw new AccessError(
              409,
              "BILLING_NOT_READY",
              "対象の世界と、特商法表記の無料枠・プランの設定を確認してください",
            );
          const missing = this.billing.missing({
            configuration,
            disclosed,
            world_ids: worlds,
          });
          if (input.acceptingPlans && missing.length)
            throw new AccessError(
              409,
              "BILLING_NOT_READY",
              `申込みを受け付けるには、次の設定が必要です: ${missing.join("、")}`,
            );
          row = (
            await db.query(
              "UPDATE billing_setting SET accepting=$1,world_ids=$2,version=version+1,updated_by=$3,updated_at=now() WHERE singleton RETURNING *",
              [input.acceptingPlans, worlds, actor],
            )
          ).rows[0];
        }
        return {
          acceptingPlans: row.accepting,
          billedWorldIds: row.world_ids,
          missing: (await this.billing.setting(db)).missing,
          ...(await this.billing.summary(db)),
          version: row.version,
          updatedBy: row.updated_by,
          updatedAt: row.updated_at.toISOString(),
        };
      }
      case "playPolicy.read":
      case "playPolicy.put":
      case "reportPolicy.read":
      case "reportPolicy.put": {
        const reporting = input.operation.startsWith("reportPolicy."),
          table = reporting ? "player_report_policy" : "session_play_policy";
        const columns = reporting
          ? {
              dailyLimit: "daily_limit",
              turnsPerReport: "turns_per_report",
              maxCharacters: "max_characters",
            }
          : {
              turnCalls: "turn_calls",
              receiptTimeoutSeconds: "receipt_timeout_seconds",
            };
        const fields = Object.entries(columns),
          projection = fields
            .map(([key, column]) => `${column}::float8 AS "${key}"`)
            .join(",");
        const before = (
          await db.query(
            `SELECT ${projection},version,updated_by AS "updatedBy",updated_at AS "updatedAt" FROM ${table} WHERE singleton`,
          )
        ).rows[0];
        if (!("expectedVersion" in input))
          return { ...before, updatedAt: before.updatedAt.toISOString() };
        const row = (
          await db.query(
            `UPDATE ${table} SET ${fields.map(([, column], i) => `${column}=$${i + 1}`).join(",")},
            version=version+1,updated_by=$${fields.length + 1},updated_at=now() WHERE singleton AND version=$${fields.length + 2}
            RETURNING ${projection},
            version,updated_by AS "updatedBy",updated_at AS "updatedAt"`,
            [
              ...fields.map(
                ([key]) => (input as unknown as Record<string, unknown>)[key],
              ),
              actor,
              input.expectedVersion,
            ],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在のプレイ設定版を読み直してください",
          );
        return {
          ...row,
          updatedAt: row.updatedAt.toISOString(),
          previous: Object.fromEntries(
            fields.map(([key]) => [key, before[key]]),
          ),
        };
      }
      case "responseLimits.read": {
        const row = (
          await db.query(
            'SELECT calls,version,updated_by AS "updatedBy",updated_at AS "updatedAt" FROM response_call_policy WHERE singleton',
          )
        ).rows[0];
        return { ...row, updatedAt: row.updatedAt.toISOString() };
      }
      case "responseLimits.put": {
        const before = (
          await db.query(
            "SELECT calls FROM response_call_policy WHERE singleton FOR UPDATE",
          )
        ).rows[0].calls;
        const row = (
          await db.query(
            'UPDATE response_call_policy SET calls=$1,version=version+1,updated_by=$2,updated_at=now() WHERE singleton AND version=$3 RETURNING calls,version,updated_by AS "updatedBy",updated_at AS "updatedAt"',
            [input.calls, actor, input.expectedVersion],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "現在の設定版を読み直してください",
          );
        return {
          ...row,
          updatedAt: row.updatedAt.toISOString(),
          previous: before,
        };
      }
      case "worldBudgets.read":
      case "worldBudgets.put": {
        const world = (
          await db.query<{ world_id: string }>(
            "SELECT world_id FROM world_build WHERE run_id=$1",
            [input.worldId],
          )
        ).rows[0];
        if (!world)
          throw new AccessError(404, "WORLD_NOT_FOUND", "世界が見つかりません");
        const previous = await WorldBudget.read(db, world.world_id);
        if (input.operation === "worldBudgets.put") {
          const row =
            (
              await db.query(
                `INSERT INTO world_budget(world_id,limit_nano,updated_by)
            SELECT $1,$2,$3 WHERE $4::int=0 ON CONFLICT(world_id) DO NOTHING RETURNING world_id`,
                [
                  world.world_id,
                  Math.round(input.budgetUsd * 1_000_000_000),
                  actor,
                  input.expectedVersion,
                ],
              )
            ).rows[0] ??
            (
              await db.query(
                "UPDATE world_budget SET limit_nano=$2,version=version+1,updated_by=$3,updated_at=now() WHERE world_id=$1 AND version=$4 AND $4>0 RETURNING world_id",
                [
                  world.world_id,
                  Math.round(input.budgetUsd * 1_000_000_000),
                  actor,
                  input.expectedVersion,
                ],
              )
            ).rows[0];
          if (!row)
            throw new AccessError(
              409,
              "SETTINGS_CHANGED",
              "現在の予算設定を読み直してください",
            );
        }
        return {
          worldId: input.worldId,
          ...(await WorldBudget.read(db, world.world_id)),
          ...(input.operation === "worldBudgets.put" ? { previous } : {}),
        };
      }
      case "modelLimits.read": {
        const row = (
          await db.query(
            'SELECT name,limits,version,updated_by AS "updatedBy",updated_at AS "updatedAt" FROM llm_model_policy WHERE name=$1',
            [input.name],
          )
        ).rows[0];
        return row
          ? { ...row, updatedAt: row.updatedAt.toISOString() }
          : {
              name: input.name,
              limits: null,
              version: 0,
              updatedBy: null,
              updatedAt: null,
            };
      }
      case "modelLimits.put": {
        const before = (
          await db.query(
            "SELECT limits,version FROM llm_model_policy WHERE name=$1 FOR UPDATE",
            [input.name],
          )
        ).rows[0];
        if ((before?.version ?? 0) !== input.expectedVersion)
          throw new AccessError(
            409,
            "SETTINGS_CHANGED",
            "設定が変わりました。現在の版を読み直してください",
          );
        const row = (
          await db.query(
            `INSERT INTO llm_model_policy(name,limits,updated_by) VALUES($1,$2,$3)
          ON CONFLICT(name) DO UPDATE SET limits=EXCLUDED.limits,version=llm_model_policy.version+1,updated_by=EXCLUDED.updated_by,updated_at=now()
          RETURNING name,limits,version,updated_by AS "updatedBy",updated_at AS "updatedAt"`,
            [input.name, JSON.stringify(input.limits), actor],
          )
        ).rows[0];
        return {
          ...row,
          updatedAt: row.updatedAt.toISOString(),
          previous: before?.limits ?? null,
        };
      }
      case "worlds.join":
      case "worlds.resumeJoin": {
        if (!context.players)
          throw new AccessError(
            503,
            "MODEL_NOT_CONFIGURED",
            "参加処理を設定してください",
          );
        return input.operation === "worlds.join"
          ? context.players.join(actor!, requestId, input, db)
          : context.players.resume(actor!, input.joinId, db);
      }
      case "worlds.disableActorRespawn": {
        const { worldId, actorId } = input;
        const changed = await db.query(
          `UPDATE world_controlled_actor AS actor SET respawn_disabled=true
           FROM world_construction AS world
           WHERE world.id=$1 AND actor.world_id=world.world_id AND actor.actor_id=$2`,
          [worldId, actorId],
        );
        if (!changed.rowCount)
          throw new AccessError(
            404,
            "ACTOR_NOT_FOUND",
            "指定した世界に登録されている人物が見つかりません",
          );
        return { worldId, actorId, respawnDisabled: true };
      }
      case "worlds.grantDailySp": {
        const { worldId, actorId, amount } = input;
        if (
          !(
            await db.query(
              `SELECT 1 FROM world_controlled_actor AS actor JOIN world_construction AS world
               ON actor.world_id=world.world_id WHERE world.id=$1 AND actor.actor_id=$2`,
              [worldId, actorId],
            )
          ).rowCount
        )
          throw new AccessError(
            404,
            "ACTOR_NOT_FOUND",
            "指定した世界に登録されている人物が見つかりません",
          );
        const { botPlay } = this.#access(context);
        const { resetsAt } = await botPlay.dailySp(worldId, actorId, db);
        await db.query(
          "INSERT INTO daily_sp_grant(request_id,world_id,actor_id,sp_reset,amount) VALUES($1,$2,$3,$4,$5)",
          [requestId, worldId, actorId, resetsAt, amount],
        );
        return {
          worldId,
          actorId,
          amount,
          dailySp: await botPlay.dailySp(worldId, actorId, db),
        };
      }
      case "worlds.configure": {
        const row = (
          await db.query(
            `UPDATE world_construction SET public_title=$2,public_description=$3,published=$4,accepting=$5,player_settings=coalesce($6,player_settings),player_list=coalesce($7,player_list),instant_npc_multiplier=coalesce($8,instant_npc_multiplier),starting_items=coalesce($13::jsonb,starting_items),daily_sp_limit=coalesce($14,daily_sp_limit),death_judgment=coalesce($9,death_judgment),death_criteria=coalesce($10,death_criteria),death_place_id=CASE WHEN $11 THEN $12 ELSE death_place_id END,respawn_enabled=coalesce($15,respawn_enabled),non_combat_areas=coalesce($16::jsonb,non_combat_areas),non_combat_place_series=coalesce($17::text[],non_combat_place_series),free_player_limit=coalesce($18,free_player_limit),combat_mode=coalesce($19,combat_mode),needs=coalesce($20::jsonb,needs),daily_sp_reset=coalesce($21::time,daily_sp_reset),waitlist_url=CASE WHEN $22 THEN $23 ELSE waitlist_url END WHERE id=$1
          RETURNING id,public_title AS title,public_description AS description,player_settings AS "playerSettings",published,accepting,waitlist_url AS "waitlistUrl",player_list AS "playerList",instant_npc_multiplier AS "instantNpcMultiplier",starting_items AS "startingItems",daily_sp_limit AS "dailySpLimit",to_char(daily_sp_reset,'HH24:MI') AS "dailySpResetTime",death_judgment AS "deathJudgment",death_criteria AS "deathCriteria",death_place_id AS "deathPlaceId",respawn_enabled AS "respawnEnabled",non_combat_areas AS "nonCombatAreas",non_combat_place_series AS "nonCombatPlaceSeries",combat_mode AS "combatMode",free_player_limit AS "freePlayerLimit",needs`,
            [
              input.worldId,
              input.title,
              input.description,
              input.published,
              input.accepting,
              input.playerSettings ?? null,
              input.playerList ?? null,
              input.instantNpcMultiplier ?? null,
              input.deathJudgment ?? null,
              input.deathCriteria ?? null,
              input.deathPlaceId !== undefined,
              input.deathPlaceId ?? null,
              input.startingItems ? JSON.stringify(input.startingItems) : null,
              input.dailySpLimit ?? null,
              input.respawnEnabled ?? null,
              input.nonCombatAreas
                ? JSON.stringify(input.nonCombatAreas)
                : null,
              input.nonCombatPlaceSeries ?? null,
              input.freePlayerLimit ?? null,
              input.combatMode ?? null,
              input.needs ? JSON.stringify(input.needs) : null,
              input.dailySpResetTime ?? null,
              input.waitlistUrl !== undefined,
              input.waitlistUrl ?? null,
            ],
          )
        ).rows[0];
        if (!row)
          throw new AccessError(404, "WORLD_NOT_FOUND", "世界が見つかりません");
        if (
          input.inventoryCapacity !== undefined ||
          input.inventoryLimits !== undefined ||
          input.nonCombatAreas?.length
        ) {
          const construction = this.#access(context).construction;
          const graph = (await construction.get(input.worldId)).world_id;
          if (!graph)
            throw new AccessError(
              409,
              "WORLD_NOT_READY",
              "世界の構築が終わっていません",
            );
          const store = construction.agent.store;
          if (input.nonCombatAreas?.length) {
            const ids = new Set(
              input.nonCombatAreas.flatMap(({ rootId, memberPlaceIds }) => [
                rootId,
                ...memberPlaceIds,
              ]),
            );
            const graphContext = store.context(graph);
            for (const place of ids)
              if ((await graphContext.node(place))?.kind !== "existence")
                throw new AccessError(
                  409,
                  "PLACE_NOT_FOUND",
                  "非戦闘地域にはこの世界に存在する場所のIDを指定してください",
                );
          }
          if (
            input.inventoryCapacity !== undefined ||
            input.inventoryLimits !== undefined
          ) {
            const { limits, enabled } = await store.configureInventory(
              graph,
              input.inventoryCapacity,
              input.inventoryLimits,
            );
            row.inventoryCapacity = enabled;
            row.inventoryLimits = limits;
          }
        }
        return row;
      }
      case "presets.put": {
        const row =
          (
            await db.query(
              `INSERT INTO player_preset(id,title,description,settings,updated_by)
          SELECT $1,$2,$3,$4,$5 WHERE $6::int=0
          ON CONFLICT(id) DO NOTHING RETURNING id,version`,
              [
                input.presetId,
                input.title,
                input.description,
                input.settings,
                actor,
                input.expectedVersion,
              ],
            )
          ).rows[0] ??
          (
            await db.query(
              `UPDATE player_preset SET title=$2,description=$3,settings=$4,updated_by=$5,updated_at=now(),version=version+1
            WHERE id=$1 AND version=$6 AND $6>0 RETURNING id,version`,
              [
                input.presetId,
                input.title,
                input.description,
                input.settings,
                actor,
                input.expectedVersion,
              ],
            )
          ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "PRESET_CHANGED",
            "設定が変わりました。プリセットを読み直してください",
          );
        return row;
      }
      case "presets.list": {
        const rows = (
          await db.query(
            "SELECT id,title,description,settings,version,updated_by,updated_at FROM player_preset WHERE ($1::uuid IS NULL OR id<$1) ORDER BY id DESC LIMIT 51",
            [input.before ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49]!.id : null,
        };
      }
      case "environments.put": {
        const row =
          (
            await db.query(
              `INSERT INTO environment_preset(name,environment,updated_by)
          SELECT $1,$2,$3 WHERE $4::int=0
          ON CONFLICT(name) DO NOTHING RETURNING name,version`,
              [
                input.name,
                JSON.stringify(input.environment),
                actor,
                input.expectedVersion,
              ],
            )
          ).rows[0] ??
          (
            await db.query(
              `UPDATE environment_preset SET environment=$2,updated_by=$3,updated_at=now(),version=version+1
            WHERE name=$1 AND version=$4 AND $4>0 RETURNING name,version`,
              [
                input.name,
                JSON.stringify(input.environment),
                actor,
                input.expectedVersion,
              ],
            )
          ).rows[0];
        if (!row)
          throw new AccessError(
            409,
            "ENVIRONMENT_CHANGED",
            "環境のプリセットが変わりました。一覧を読み直してください",
          );
        return row;
      }
      case "environments.list": {
        const rows = (
          await db.query(
            "SELECT name,environment,version,updated_by,updated_at FROM environment_preset WHERE ($1::text IS NULL OR name>$1) ORDER BY name LIMIT 51",
            [input.after ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49]!.name : null,
        };
      }
      case "account.claim": {
        const source = await this.#legacySource(
          actor!,
          context.legacyToken,
          db,
          true,
        );
        const snapshot = await this.#legacySnapshot(source.id, db);
        if (snapshot.version !== input.version)
          throw new AccessError(
            409,
            "CLAIM_CHANGED",
            "引き継ぐ対象が変わりました。一覧を確認し直してください",
          );
        await db.query("UPDATE world_subject SET user_id=$2 WHERE id=$1", [
          source.id,
          actor,
        ]);
        return {
          subjectId: source.id,
          worldCount: snapshot.total,
          linked: true,
        };
      }
      case "account.register": {
        const known = (
          await db.query<UserRow>("SELECT * FROM app_user WHERE id=$1", [actor])
        ).rows[0];
        if (known) {
          if (known.banned)
            throw new AccessError(403, "USER_BANNED", "利用が停止されています");
          if (input.invitation)
            await useInvite(db, input.invitation, actor!, false);
          return { member: member(known) };
        }
        const state = (
          await db.query<{ bootstrapped: boolean; invite_required: boolean }>(
            "SELECT * FROM operation_state WHERE singleton",
          )
        ).rows[0]!;
        const row = (
          await db.query<UserRow>(
            "INSERT INTO app_user(id,role) VALUES($1,$2) RETURNING *",
            [actor, state.bootstrapped ? "user" : "admin"],
          )
        ).rows[0]!;
        if (!state.bootstrapped)
          await db.query(
            "UPDATE operation_state SET bootstrapped=true WHERE singleton",
          );
        const inviteRequired = state.bootstrapped && state.invite_required;
        if (input.invitation || inviteRequired)
          await useInvite(db, input.invitation ?? "", actor!, inviteRequired);
        return { member: member(row) };
      }
      case "settings.read":
        return {
          inviteRequired: (
            await db.query(
              "SELECT invite_required FROM operation_state WHERE singleton",
            )
          ).rows[0].invite_required,
        };
      case "settings.invites":
        await db.query(
          "UPDATE operation_state SET invite_required=$1 WHERE singleton",
          [input.enabled],
        );
        return { inviteRequired: input.enabled };
      case "users.list": {
        const rows = (
          await db.query<UserRow>(
            "SELECT * FROM app_user WHERE ($1::uuid IS NULL OR id<$1) ORDER BY id DESC LIMIT 51",
            [input.before ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50).map(member),
          next: rows.length > 50 ? rows[49]!.id : null,
        };
      }
      case "recovery.admin":
      case "users.role":
      case "users.ban": {
        const before = (
          await db.query<UserRow>(
            "SELECT * FROM app_user WHERE id=$1 FOR UPDATE",
            [input.userId],
          )
        ).rows[0];
        if (!before && input.operation === "recovery.admin") {
          const row = (
            await db.query<UserRow>(
              "INSERT INTO app_user(id,role) SELECT id,'admin' FROM app_identity WHERE id=$1 RETURNING *",
              [input.userId],
            )
          ).rows[0];
          if (!row)
            throw new AccessError(
              404,
              "USER_NOT_FOUND",
              "先に本人がログインしてアプリIDを確認してください",
            );
          await requireLegalConsent(db, input.userId);
          await db.query(
            "UPDATE operation_state SET bootstrapped=true WHERE singleton",
          );
          return { before: null, member: member(row) };
        }
        if (!before)
          throw new AccessError(
            404,
            "USER_NOT_FOUND",
            "ユーザーが見つかりません",
          );
        const role =
          input.operation === "users.ban"
            ? before.role
            : input.operation === "recovery.admin"
              ? "admin"
              : input.role;
        const banned =
          input.operation === "users.ban"
            ? input.banned
            : input.operation === "recovery.admin"
              ? false
              : before.banned;
        if (
          before.role === "admin" &&
          !before.banned &&
          (banned || role !== "admin")
        ) {
          const count = Number(
            (
              await db.query(
                "SELECT count(*) FROM app_user WHERE role='admin' AND NOT banned",
              )
            ).rows[0].count,
          );
          if (count === 1)
            throw new AccessError(
              409,
              "LAST_ADMIN",
              "最後の有効な管理者は降格・BANできません",
            );
        }
        const after = (
          await db.query<UserRow>(
            "UPDATE app_user SET role=$2,banned=$3 WHERE id=$1 RETURNING *",
            [input.userId, role, banned],
          )
        ).rows[0]!;
        return { before: member(before), member: member(after) };
      }
      case "invites.create": {
        if (Date.parse(input.expiresAt) <= Date.now())
          throw new AccessError(
            409,
            "INVITE_EXPIRY",
            "招待の有効期限は未来の日時にしてください",
          );
        if (
          input.worldId &&
          !(
            await db.query("SELECT id FROM world_construction WHERE id=$1", [
              input.worldId,
            ])
          ).rowCount
        )
          throw new AccessError(404, "WORLD_NOT_FOUND", "世界が見つかりません");
        const id = randomUUID();
        await db.query(
          "INSERT INTO app_invite(id,token_hash,expires_at,max_uses,created_by,construction_id) VALUES($1,$2,$3,$4,$5,$6)",
          [
            id,
            hash(this.#token(id)),
            input.expiresAt,
            input.maxUses,
            actor,
            input.worldId ?? null,
          ],
        );
        return {
          id,
          expiresAt: input.expiresAt,
          maxUses: input.maxUses,
          ...(input.worldId && { worldId: input.worldId }),
        };
      }
      case "invites.revoke": {
        const row = await db.query(
          "UPDATE app_invite SET revoked=true WHERE id=$1 RETURNING id",
          [input.inviteId],
        );
        if (!row.rowCount)
          throw new AccessError(
            404,
            "INVITE_NOT_FOUND",
            "招待が見つかりません",
          );
        return { id: input.inviteId, revoked: true };
      }
      case "invites.list": {
        const rows = (
          await db.query(
            "SELECT id,construction_id,expires_at,max_uses,uses,revoked,created_by,created_at FROM app_invite WHERE ($1::uuid IS NULL OR id<$1) ORDER BY id DESC LIMIT 51",
            [input.before ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50).map((row) => ({
            id: row.id,
            ...(row.construction_id && { worldId: row.construction_id }),
            expiresAt: row.expires_at.toISOString(),
            maxUses: Number(row.max_uses),
            uses: Number(row.uses),
            revoked: row.revoked,
            createdBy: row.created_by,
            createdAt: row.created_at.toISOString(),
          })),
          next: rows.length > 50 ? rows[49]!.id : null,
        };
      }
      case "invites.uses": {
        const rows = (
          await db.query(
            "SELECT user_id,used_at FROM invite_use WHERE invite_id=$1 AND ($2::uuid IS NULL OR user_id<$2) ORDER BY user_id DESC LIMIT 51",
            [input.inviteId, input.before ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50).map((row) => ({
            userId: row.user_id,
            usedAt: row.used_at.toISOString(),
          })),
          next: rows.length > 50 ? rows[49]!.user_id : null,
        };
      }
      case "audit.list": {
        const rows = (
          await db.query(
            "SELECT id::text,request_id,actor_id,operation,outcome,details,created_at FROM operation_audit WHERE ($1::bigint IS NULL OR id<$1) ORDER BY operation_audit.id DESC LIMIT 51",
            [input.before ?? null],
          )
        ).rows;
        return {
          items: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49]!.id : null,
        };
      }
    }
  }
  #access(context: Context) {
    if (!context.players)
      throw new AccessError(
        503,
        "RUNTIME_NOT_CONFIGURED",
        "実行サービスを設定してください",
      );
    return new WorldAccess(context.players.construction);
  }
}
