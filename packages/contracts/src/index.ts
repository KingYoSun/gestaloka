import { z } from "zod";
import {
  Change,
  Environment,
  EnvironmentName,
  Need,
  PlaceSeries,
  RelationKind,
  StartingItem,
} from "./world.js";
import {
  BlueprintDraft,
  BlueprintPublication,
  boardText,
  PromotionProposal,
  ExtensionLaw,
  NoticeCategory,
} from "./play.js";
import { StoryDates, StoryListQuery, StoryReadQuery } from "./stories.js";
import { WorldLaws } from "./laws.js";
import { Observation, PlayActivityQuery } from "./observation.js";
import { ReservationOutcomesQuery } from "./reservation-outcomes.js";
import {
  NpcGuidelines,
  NpcMemoryChange,
  NpcMemoryQuery,
  NpcTaskCommand,
  NpcTaskKind,
  NpcTaskState,
} from "./npc-work.js";
export * from "./stories.js";
export * from "./laws.js";
export * from "./npc-work.js";
export * from "./observation.js";
export * from "./reservation-outcomes.js";

export const WorldDice = z
  .strictObject({
    count: z.number().int().positive().describe("振るダイスの個数"),
    sides: z.number().int().min(2).describe("ダイス1個の面数"),
  })
  .refine(
    ({ count, sides }) => count * sides <= 2147483647,
    "出目の合計が保存できる整数の範囲を超えています",
  );
export type WorldDice = z.infer<typeof WorldDice>;
export const defaultDice: WorldDice = { count: 3, sides: 6 };

export {
  DrawReward,
  DrawTable,
  DrawTableResult,
  drawTableLimit,
  type DrawTableAction,
} from "./draw.js";
export {
  DeferredApplication,
  ExchangeOffer,
  StockExchangeOffer,
  ExchangeTerms,
  ConversationOffer,
  BlueprintDraft,
  BlueprintPublication,
  BlueprintProposal,
  CraftMaterials,
  ProductProposal,
  PromotionProposal,
  type BlueprintAction,
  InstallationPolicy,
  type StorageAction,
  PlayCommand,
  PlayerPlayCommand,
  PlaySelection,
  ObservationRecord,
  EvidenceOption,
  EvidenceEdit,
  BookQuery,
  BookPage,
  ExperienceQuery,
  experienceGuide,
  ChooseCommand,
  SelectionPreview,
  requiredTemplate,
  PlayQuote,
  playQuote,
  durationText,
  gmStateMinutes,
  stateDuration,
  ApplyCommand,
  WorldApplication,
  WaitMinutes,
  ReservationStage,
  ReservationStages,
  applicationSp,
  locatedIssues,
  planOperations,
  stateTargets,
  NpcAction,
  InstantNpcProposal,
  ItemOutcome,
  PlaySearch,
  PlayResponse,
  SkillRequestResult,
  PlayRequestResult,
  TradeReceipt,
  TradeRequestResult,
  PlacePeoplePage,
  CompanionDetails,
  ReceivingSlots,
  SpectatingView,
  BelongingOp,
  type SeriesPayment,
  LocationOp,
  ExtensionLaw,
  lawEffects,
  pairOf,
  PlayerReportInput,
  PlayerReportStatus,
  PlayerReportReceipt,
  NoticeCategory,
  PlayerNotices,
  NpcBaseList,
  NpcBaseListCommand,
  NpcBaseListResult,
  FriendCommand,
  FriendResult,
  FriendAvailability,
  AppointmentCommand,
  AppointmentResult,
  Appointments,
  Board,
  BoardCommand,
  BoardPost,
  BoardResult,
  ViewersInput,
  ViewersResult,
  WaitingCommand,
  WaitingContextStatus,
  ReceiptResult,
  playActionMessage,
  WaitingEvent,
  WaitingStatus,
} from "./play.js";
export {
  BasePolicy,
  Environment,
  EnvironmentName,
  PlaceSeries,
  Change,
  Appearance,
  Commission,
  InstantProfile,
  InstantReduction,
  InstantReductionResult,
  WorldNode,
  WorldEdge,
  RelationKind,
  BelongingRole,
  CommandRestriction,
  CommandRestrictions,
  ConditionExpression,
  StartingItem,
  Need,
  ItemUse,
  needMark,
  satisfiedMark,
  buffMark,
} from "./world.js";

export const Health = z.object({
  service: z.literal("gestaloka"),
  status: z.literal("ok"),
});
export const HealthEvent = z.object({
  type: z.literal("health"),
  data: Health,
});

export const ApiError = z.object({
  code: z.string(),
  message: z.string(),
  callsUsed: z.number().int().optional(),
});
export const BlockingState = z.object({
  stateId: z.uuid(),
  shortId: z.string(),
  text: z.string(),
  until: z.number().optional(),
});
export type BlockingState = z.infer<typeof BlockingState>;
export function describeBlockingStates(states: readonly BlockingState[] = []) {
  return states
    .map(({ shortId, text }) => `原因の状態 ${shortId}「${text}」。`)
    .join("");
}
// 状態の本文に添える、自動で終わる条件と解除の条件。
export function stateNote(state: {
  since?: string | undefined;
  lifetime?: string | undefined;
  release?: string | undefined;
}) {
  const note = [
    state.since && "付いた時刻: " + state.since,
    state.lifetime,
    state.release && "解除の条件: " + state.release,
  ]
    .filter(Boolean)
    .join("。");
  return note && "（" + note + "）";
}
export const PlayError = ApiError.extend({
  blockingStates: z.array(BlockingState).optional(),
  capacity: z
    .object({
      holderId: z.uuid(),
      usedSlots: z.number(),
      limitSlots: z.number(),
      projectedSlots: z.number(),
    })
    .optional(),
  item: z
    .object({
      itemId: z.uuid(),
      requestedCount: z.number(),
      maxAcceptableCount: z.number(),
    })
    .optional(),
});
export const PlayerCliRelease = z.object({
  version: z.string(),
  node: z.string(),
  downloadUrl: z.string().startsWith("/"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().positive(),
  setupUrl: z.string().startsWith("/"),
});
export const BrowserSession = z.object({ id: z.uuid() });
// 絞り込みを知らない旧版のサーバーは、noticeCategoriesを返さない。
export const BrowserSessionStatus = BrowserSession.extend({
  noticeCategories: z.array(NoticeCategory).optional(),
});
export const ResourceId = z.object({ id: z.uuid() });
export const WorldList = z.array(ResourceId);
export const BudgetUsd = z
  .number()
  .min(0.000000001)
  .finite()
  .max(Number.MAX_SAFE_INTEGER / 1_000_000_000);
export const CreateWorld = z
  .object({
    requestId: z.uuid(),
    prompt: z.string().min(1),
    playerSettings: z.string().optional(),
    budgetUsd: BudgetUsd,
  })
  .strict();
export const WORLD_DAY_MS = 86_400_000;
export const ConstructionDuration = z
  .number()
  .int()
  .safe()
  .min(WORLD_DAY_MS)
  .multipleOf(WORLD_DAY_MS)
  .describe("管理者が追加する期間。ミリ秒表記で、1日以上かつ1日の整数倍");
export const WorldCommand = z.discriminatedUnion("command", [
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("advance"),
      duration: ConstructionDuration,
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.enum(["resume", "finish"]),
    })
    .strict(),
]);
const InventoryLimits = z.object({
  carrySlots: z.number().int().positive().safe().describe("人物の手持ち枠"),
  storageSlots: z.number().int().positive().safe().describe("保管庫の標準枠"),
  bundleSlots: z
    .number()
    .int()
    .positive()
    .safe()
    .optional()
    .describe("バンドルに収められる通常枠の合計。既定は15"),
  attachSlots: z
    .number()
    .int()
    .positive()
    .safe()
    .optional()
    .describe("人物が同時に身に付けられる品の数。既定は6"),
  attachCarrySlots: z
    .number()
    .int()
    .positive()
    .safe()
    .optional()
    .describe("身に付けた品1つが手持ち枠に足せる枠数の上限。既定は15"),
  unitsPerSlot: z
    .number()
    .int()
    .positive()
    .safe()
    .describe("物品の1枠あたりの標準個数"),
  skillSlots: z
    .number()
    .int()
    .positive()
    .safe()
    .describe(
      "人物の技能枠。既定は50。手持ち枠の有効・無効にかかわらず適用する",
    ),
});
export const CombatMode = z.enum(["pve", "pvp"]);
export type CombatMode = z.infer<typeof CombatMode>;
export const NonCombatAreas = z.array(
  z.strictObject({
    rootId: z.uuid(),
    memberPlaceIds: z.array(z.uuid()),
  }),
);
export type NonCombatAreas = z.infer<typeof NonCombatAreas>;
export const WorldStatus = z.object({
  inventoryLimits: InventoryLimits.optional(),
  inventoryCapacity: z.boolean().optional(),
  id: z.uuid(),
  prompt: z.string(),
  playerSettings: z.string().optional(),
  startingItems: z.array(StartingItem).optional(),
  needs: z.array(Need).optional(),
  createdAt: z.iso.datetime(),
  state: z.enum([
    "generating",
    "ready",
    "running",
    "paused",
    "finished",
    "joining",
    "playing",
    "play_paused",
  ]),
  at: z.number().int().nonnegative().safe(),
  target: z.number().int().nonnegative().safe(),
  hasParticipant: z.boolean(),
  publication: z.object({
    title: z.string(),
    description: z.string(),
    published: z.boolean(),
    accepting: z.boolean(),
    freePlayerLimit: z.int32().nonnegative().default(1),
    waitlistUrl: z.string().nullable().default(null),
    playerList: z.boolean(),
    instantNpcMultiplier: z.number().int().positive(),
    deathJudgment: z.boolean(),
    combatMode: CombatMode,
    respawnEnabled: z.boolean(),
    deathCriteria: z.string(),
    deathPlaceId: z.uuid().nullable(),
    nonCombatAreas: NonCombatAreas,
    nonCombatPlaceSeries: z.array(PlaceSeries).default([]),
  }),
  error: z.string().nullable(),
});
export const PageQuery = z
  .object({ before: z.string().optional(), after: z.string().optional() })
  .refine((value) => !value.before || !value.after);
export const AdminRecord = z.object({
  id: z.string(),
  at: z.number().int().nonnegative().safe(),
  summary: z.string(),
  continuation: z.string().nullable(),
  counts: z.object({ nodes: z.number().int(), edges: z.number().int() }),
});
export const AdminPage = z.object({
  items: z.array(AdminRecord),
  next: z.string().nullable(),
  previous: z.string().nullable(),
});
export const PlayerCharacter = z.object({
  actorId: z.uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  count: z.number().int().positive().safe().optional(),
  // その場に現れた出現個体。手番を回す相手には指定できない。
  instant: z.literal(true).optional(),
});
export const PLAYER_ICON_MAX_BYTES = 5 * 1024 * 1024;
export const PlayerIconInput = z
  .object({
    image: z
      .string()
      .max(4 * Math.ceil(PLAYER_ICON_MAX_BYTES / 3))
      .nullable(),
  })
  .strict();
export const PlayerIcon = PlayerIconInput.extend({
  image: z.string().nullable(),
});
export const KnowledgeRecord = z.object({
  id: z.uuid(),
  kind: z.enum(["observation", "interpretation"]),
  text: z.string(),
  characters: z.array(PlayerCharacter).optional(),
  from: z.number().int().nonnegative().safe(),
  until: z.number().int().nonnegative().safe().optional(),
});
export const KnowledgePage = z.object({
  viewerId: z.uuid(),
  at: z.number().int().nonnegative().safe(),
  items: z.array(KnowledgeRecord),
  next: z.string().nullable(),
  previous: z.string().nullable(),
});
const HeldItem = z.object({
  label: z.string(),
  quantity: z.number().int().positive().safe(),
  mine: z.boolean(),
});
// 本人の携行品、利用できる保管先の最新の在庫、技能。同じ呼称の物品は数量にまとめる。
export const Belongings = z.object({
  viewerId: z.uuid(),
  items: z.array(HeldItem),
  storages: z.array(
    z.object({ id: z.uuid(), label: z.string(), items: z.array(HeldItem) }),
  ),
  skills: z.array(
    z.object({ id: z.uuid(), text: z.string(), name: z.string().optional() }),
  ),
});
// いまシーンで出会える相手。プレイヤーは待機接続があるかNPCモードの人物、NPCはプレイヤーが操作していない人物。
export const SessionPartners = z.object({
  items: z.array(
    z.object({
      actorId: z.uuid(),
      name: z.string(),
      placeId: z.uuid().nullable(),
      place: z.string().nullable(),
    }),
  ),
  next: z.uuid().nullable(),
});
export const EventQuery = z.object({
  actorId: z.uuid().optional(),
  role: z.enum(["admin", "player"]),
  after: z.string().regex(/^\d+$/).optional(),
});
export const ActorQuery = z.object({ actorId: z.uuid().optional() });
export const FriendQuery = ActorQuery.extend({ targetId: z.uuid() });
export const ReceivingSlotsQuery = ActorQuery.extend({
  applicationId: z.uuid(),
});
export const InventoryContentsQuery = ActorQuery.extend({
  containerId: z.uuid(),
  after: z.uuid().optional(),
});
export const InventoryContents = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      count: z.number().optional(),
      unitsPerSlot: z.union([z.number(), z.literal("unlimited")]).optional(),
      slots: z.number(),
      totalSlots: z.number(),
      states: z.array(z.string()).optional(),
    }),
  ),
  next: z.uuid().nullable(),
});
const BundleRequest = {
  requestId: z.uuid(),
  storageId: z.uuid(),
};
const bundleId = z.uuid();
const bundleItems = z.array(z.uuid());
export const InventoryBundleCommand = z.discriminatedUnion("action", [
  z
    .object({
      ...BundleRequest,
      action: z.literal("create"),
      label: z.string().trim().min(1),
      itemIds: bundleItems.min(2),
    })
    .strict(),
  z
    .object({
      ...BundleRequest,
      action: z.literal("add"),
      bundleId,
      itemIds: bundleItems.min(1),
    })
    .strict(),
  z
    .object({
      ...BundleRequest,
      action: z.literal("release"),
      bundleId,
      itemId: z.uuid(),
    })
    .strict(),
  z
    .object({ ...BundleRequest, action: z.literal("dissolve"), bundleId })
    .strict(),
]);
export const InventoryBundleResult = z.object({
  bundleId,
  itemCount: z.number(),
  normalSlots: z.number(),
});
export const WorldEvent = z.object({
  id: z.string().regex(/^\d+$/),
  worldId: z.uuid(),
  type: z.literal("invalidate"),
});
export const DeliveryCursor = z.object({ cursor: z.string().regex(/^\d+$/) });
export const PlayerAction = z
  .object({ requestId: z.uuid(), actionText: z.string().min(1) })
  .strict();
export const RequestIdentity = z.object({ requestId: z.uuid() }).strict();
export const PlayerStatus = z.object({
  id: z.uuid(),
  viewerId: z.uuid(),
  runId: z.uuid().nullable(),
  at: z.number().int().nonnegative().safe(),
  state: z.enum(["ready", "running", "paused"]),
  error: z.string().nullable(),
});
export const PlayRun = z.object({
  id: z.uuid(),
  viewerId: z.uuid(),
  worldId: z.uuid(),
  actionText: z.string(),
  startedAt: z.number().int().nonnegative().safe(),
  at: z.number().int().nonnegative().safe(),
  state: z.enum(["ready", "running", "paused"]),
  error: z.string().nullable(),
});

export const SceneCommand = z.discriminatedUnion("command", [
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("prepare"),
      purpose: z.string().min(1),
      shared: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("invite"),
      invitationId: z.uuid(),
      accept: z.boolean(),
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("act"),
      actionText: z.string().min(1),
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("react"),
      opportunityId: z.uuid(),
      actionText: z.string().min(1).nullable(),
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.literal("vote"),
      proposalId: z.uuid(),
      continue: z.boolean(),
    })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.enum(["start", "finish", "resume", "leave"]),
    })
    .strict(),
]);
export const SceneStatus = z.object({
  id: z.uuid(),
  requestId: z.uuid(),
  viewerId: z.uuid(),
  at: z.number().int().nonnegative().safe(),
  state: z.enum([
    "preparing",
    "ready",
    "active",
    "acting",
    "reflecting",
    "result",
    "paused",
  ]),
  synopsis: z.string().nullable(),
  synopsisCharacters: z.array(PlayerCharacter).optional(),
  result: z.string().nullable(),
  resultCharacters: z.array(PlayerCharacter).optional(),
  error: z.string().nullable(),
  messages: z.array(
    z.object({
      id: z.uuid(),
      text: z.string(),
      characters: z.array(PlayerCharacter).optional(),
    }),
  ),
  actions: z.array(
    z.object({
      id: z.uuid(),
      text: z.string(),
      state: z.enum(["running", "complete", "boundary"]),
      characters: z.array(PlayerCharacter).optional(),
    }),
  ),
  recordIds: z.array(z.uuid()),
  nextPurpose: z.string().nullable(),
  waiting: z
    .array(
      z.object({
        kind: z.enum(["participants", "npc", "system"]),
        actors: z.array(z.object({ id: z.uuid(), name: z.string() })),
        reason: z.string(),
        deadline: z.iso.datetime().nullable(),
      }),
    )
    .optional(),
  departed: z.boolean().optional(),
  waitingFor: z.array(z.uuid()).optional(),
  waitingInvitation: z.boolean().optional(),
  soloProposal: z.uuid().optional(),
  shared: z
    .object({
      owner: z.boolean(),
      requestIds: z.array(z.uuid()),
      phase: z.enum(["selecting", "inviting", "settled"]),
      pending: z.number().int().nonnegative(),
      deadline: z.iso.datetime().nullable(),
      rounds: z.number().int().nonnegative().optional(),
      flow: z
        .enum(["open", "manual", "voting", "rounds", "inactive", "closing"])
        .optional(),
    })
    .optional(),
});
export const NpcModeCommand = z.discriminatedUnion("command", [
  z
    .object({ requestId: z.uuid(), command: z.enum(["away", "return"]) })
    .strict(),
  z
    .object({
      requestId: z.uuid(),
      command: z.enum(["join", "decline"]),
      sceneId: z.uuid(),
    })
    .strict(),
]);
export const NpcReport = z.object({
  active: z.boolean(),
  summary: z.string(),
  scenes: z.array(
    z.object({
      sceneId: z.uuid(),
      handoff: z.enum(["available", "processing"]).nullable(),
      log: z.array(
        z.object({ kind: z.enum(["observation", "intent"]), text: z.string() }),
      ),
    }),
  ),
});
export const ScenePresence = z
  .object({ requestId: z.uuid(), connectionId: z.uuid(), active: z.boolean() })
  .strict();
export const ScenePresenceStatus = z.object({
  connectionId: z.uuid(),
  active: z.boolean(),
  kind: z.enum(["human", "bot"]),
  expiresAt: z.iso.datetime(),
});
export const SceneInboxQuery = z.object({
  actorId: z.uuid().optional(),
  after: z.string().optional(),
});
export const SceneInbox = z.object({
  viewerId: z.uuid(),
  opportunities: z
    .array(
      z.object({
        id: z.uuid(),
        sceneId: z.uuid(),
        sourceInputId: z.uuid(),
        nextInput: z.literal(true).optional(),
        deadline: z.iso.datetime(),
        seenEventIds: z.array(z.uuid()),
        context: z.array(z.string()),
      }),
    )
    .default([]),
  proposals: z
    .array(
      z.object({ id: z.uuid(), sceneId: z.uuid(), deadline: z.iso.datetime() }),
    )
    .default([]),
  invitations: z.array(
    z.object({
      id: z.uuid(),
      sceneId: z.uuid(),
      deadline: z.iso.datetime(),
      context: z.array(z.string()),
    }),
  ),
  items: z.array(
    z.object({
      id: z.string(),
      sceneId: z.uuid().nullable(),
      kind: z.enum([
        "invitation",
        "invitation_closed",
        "participation_settled",
        "scene_ready",
        "scene_started",
        "participant_left",
        "result",
        "presence_inactive",
        "opportunity",
        "end_proposal",
        "paused",
      ]),
      invitationId: z.uuid().optional(),
      contact: z.boolean().optional(),
      contactOutcome: z
        .enum(["delivered", "unreachable", "unanswered"])
        .optional(),
      opportunityId: z.uuid().optional(),
      sourceInputId: z.uuid().optional(),
      proposalId: z.uuid().optional(),
      requestId: z.uuid().optional(),
      answer: z.enum(["accepted", "declined", "expired"]).optional(),
      deadline: z.iso.datetime().optional(),
      context: z.array(z.string()).optional(),
    }),
  ),
  next: z.string().nullable(),
});
export const SceneResponse = z.object({ scene: SceneStatus.nullable() });
export const SceneViewQuery = z.object({
  actorId: z.uuid().optional(),
  sceneId: z.uuid().optional(),
  view: z.literal("compact").optional(),
});
export const SceneRecordQuery = PageQuery.safeExtend({
  actorId: z.uuid().optional(),
  sceneId: z.uuid(),
  kind: z.enum(["events", "actions"]),
});
export const SceneRecordPage = z.object({
  viewerId: z.uuid(),
  items: z.array(
    z.object({
      id: z.uuid(),
      at: z.number().nonnegative().safe().nullable(),
      text: z.string(),
      kind: z.enum(["message", "action"]),
      continuation: z.string().nullable(),
      characters: z.array(PlayerCharacter).optional(),
    }),
  ),
  next: z.string().nullable(),
  previous: z.string().nullable(),
});
export const KnowledgeQuery = PageQuery.safeExtend({
  actorId: z.uuid().optional(),
});

export const Member = z.object({
  id: z.uuid(),
  role: z.enum(["admin", "user"]),
  banned: z.boolean(),
  createdAt: z.iso.datetime(),
});
export const SpectatingSetting = z.strictObject({
  public: z.boolean(),
  publicDiceBasis: z.boolean(),
});
export const SpectatingUpdate = SpectatingSetting.partial().refine(
  (value) => Object.keys(value).length > 0,
);
const operationPage = { before: z.uuid().optional() };
const operationReason = z.string().trim().min(1);
const quotaCount = z.number().int().positive().safe();
const disclosureText = z.string().trim().min(1).max(2000);
export const CommercePlan = z.strictObject({
  monthlyPriceYen: quotaCount.describe("月額料金（円・税込）"),
  paidDailySp: quotaCount.describe("1日あたりのSP"),
  playersPerUnit: quotaCount.default(1).describe("1口で適用できるプレイヤー数"),
});
/** 特商法表記と販売条件。説明は管理画面の入力欄と公開ページの見出しに使う。 */
const paymentTerms = {
  paymentMethods: disclosureText.describe("支払い方法"),
  paymentTiming: disclosureText.describe("支払い時期"),
  serviceStart: disclosureText.describe("利用開始時期・加入当日のSP"),
  cancellation: disclosureText.describe("解約"),
  refunds: disclosureText.describe("返金"),
};
export const CommerceDisclosure = z.strictObject({
  serviceName: disclosureText.describe("サービス名"),
  seller: disclosureText.describe("販売事業者"),
  manager: disclosureText.describe("運営統括責任者"),
  email: z.email().describe("問い合わせメール"),
  address: disclosureText.nullable().describe("所在地"),
  phone: disclosureText.nullable().describe("電話番号"),
  offering: disclosureText.describe("提供内容・無料枠と有料枠の違い"),
  plans: z.array(CommercePlan).min(1).max(10).describe("月額プラン"),
  freeDailySp: z
    .number()
    .int()
    .nonnegative()
    .safe()
    .describe("無料参加の1日あたりのSP"),
  additionalCosts: disclosureText.describe("料金以外に必要な費用"),
  ...paymentTerms,
  requirements: disclosureText.describe("参加条件・動作環境"),
  checkoutTerms: z
    .strictObject(paymentTerms)
    .optional()
    .describe("決済用の短文（加入当日のSPと解約期限を含む）"),
  offerPeriod: disclosureText.nullable().describe("募集期限・販売数量"),
});
export const CatalogPageQuery = z.object({ before: z.uuid().optional() });
export const WorldCatalogPage = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      description: z.string(),
      playerSettings: z.string().optional(),
      combatMode: CombatMode,
      accepting: z.boolean(),
      waitlist: z
        .boolean()
        .describe(
          "招待待ちの登録を /auth/waitlist?world=<世界ID> で案内している",
        ),
      canJoin: z.boolean(),
      joinBlock: z
        .enum(["WORLD_INVITATION_REQUIRED", "PLAYER_LIMIT_REACHED"])
        .optional(),
    }),
  ),
  next: z.uuid().nullable(),
});
export const PlayerPreset = z.object({
  id: z.uuid(),
  title: z.string().trim().min(1),
  description: z.string(),
  version: z.number().int().positive().safe(),
});
export const PlayerPresetPage = z.object({
  items: z.array(PlayerPreset),
  next: z.uuid().nullable(),
});
export const WorldPlayerPage = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      actorId: z.uuid().nullable(),
      state: z.enum(["joining", "ready", "paused"]),
      name: z.string().nullable().optional(),
      icon: z.string().nullable().optional(),
      at: z.number().int().nonnegative().safe(),
    }),
  ),
  next: z.uuid().nullable(),
});
export const LegacyClaimPage = z.object({
  subjectId: z.uuid(),
  version: z.string().regex(/^[a-f0-9]{32}$/),
  linked: z.boolean(),
  total: z.number().int().nonnegative().safe(),
  items: z.array(
    z.object({
      id: z.uuid(),
      prompt: z.string(),
      actorId: z.uuid().nullable(),
    }),
  ),
  next: z.uuid().nullable(),
});
const DisableRespawn = z
  .boolean()
  .optional()
  .describe("この人物をリスポーンなしで作成する。省略すると世界の設定に従う");
export const JoinWorld = z
  .object({
    operation: z.literal("worlds.join"),
    worldId: z.uuid(),
    name: z.string().trim().min(1).optional(),
    presetId: z.uuid().optional(),
    presetVersion: z.number().int().positive().safe().optional(),
    character: z.string().min(1).optional(),
    disableRespawn: DisableRespawn,
  })
  .strict()
  .refine((v) =>
    v.character !== undefined
      ? v.presetId === undefined && v.presetVersion === undefined
      : v.name === undefined &&
        v.presetId !== undefined &&
        v.presetVersion !== undefined,
  );
export const PlayerDeviceRequest = z
  .object({
    requestId: z.uuid(),
    worldId: z.uuid(),
    secret: z.string().regex(/^[a-f0-9]{64}$/),
    character: z.string().min(1).optional(),
    icon: PlayerIconInput.shape.image.optional(),
  })
  .strict();
export const PlayerDeviceCode = z.object({
  id: z.uuid(),
  userCode: z.string(),
  verificationPath: z.string(),
});
export const PlayerDeviceApproval = z.union([
  z
    .object({ character: z.literal(true), disableRespawn: DisableRespawn })
    .strict(),
  z.object({ actorId: z.uuid() }).strict(),
  z
    .object({
      presetId: z.uuid(),
      presetVersion: z.number().int().positive().safe(),
      disableRespawn: DisableRespawn,
    })
    .strict(),
]);
export const PlayerDeviceStatus = z.object({
  legalConsentRequired: z.literal(true).optional(),
  id: z.uuid(),
  worldId: z.uuid(),
  combatMode: CombatMode.optional(),
  actorId: z.uuid().nullable(),
  joinId: z.uuid().nullable(),
  presetId: z.uuid().nullable(),
  presetVersion: z.number().int().positive().nullable(),
  character: z.string().optional(),
  welcome: z
    .object({
      worldName: z.string(),
      playerName: z.string(),
      dailySpLimit: z.number().int().positive(),
      dailySpResetTime: z.string(),
      webUrl: z.url().optional(),
    })
    .optional(),
  state: z.enum([
    "authorization_pending",
    "authorized",
    "joining",
    "paused",
    "ready",
  ]),
});
export const ModelLimit = z
  .object({
    concurrency: quotaCount.optional(),
    requestsPerMinute: quotaCount.optional(),
    tokensPerMinute: quotaCount.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
export const ModelLimitName = z
  .string()
  .regex(/^(deepseek|gemini|openai|anthropic|openrouter|meta):.+$/);
export const ModelProvider = z.enum([
  "deepseek",
  "gemini",
  "openai",
  "anthropic",
  "openrouter",
  "meta",
]);
export const ModelSetting = z
  .object({
    provider: ModelProvider,
    model: z.string().trim().min(1),
    baseUrl: z.url(),
    api: z.enum(["chat-completions", "responses", "messages"]),
    effort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]),
    initialEffort: z.enum(["none", "low", "medium", "high", "xhigh", "max"]),
    contextTokens: quotaCount,
    maxOutputTokens: quotaCount,
    inputUsdPerMillion: z.number().positive().finite(),
    cachedInputUsdPerMillion: z.number().nonnegative().finite(),
    cacheWrite5mUsdPerMillion: z.number().nonnegative().finite().optional(),
    cacheWrite1hUsdPerMillion: z.number().nonnegative().finite().optional(),
    cacheWrite30mUsdPerMillion: z.number().nonnegative().finite().optional(),
    cacheWrite12hUsdPerMillion: z.number().nonnegative().finite().optional(),
    cacheStorageUsdPerMillionTokenHour: z
      .number()
      .nonnegative()
      .finite()
      .optional(),
    outputUsdPerMillion: z.number().positive().finite(),
    pricingDate: z.iso.date(),
  })
  .strict();
const FallbackModelSetting = ModelSetting.extend({
  inputUsdPerMillion: z.number().nonnegative().finite(),
  outputUsdPerMillion: z.number().nonnegative().finite(),
});
export const ModelConfiguration = z
  .object({
    default: ModelSetting,
    resolution: ModelSetting,
    judgment: z.enum(["separate", "combined"]),
    fallbacks: z
      .object({
        npcFallbacks: z.array(FallbackModelSetting).min(1).optional(),
        diceFallbacks: z.array(FallbackModelSetting).min(1).optional(),
        monthlyCreditsUsd: z
          .partialRecord(
            ModelProvider,
            z
              .number()
              .positive()
              .max(Number.MAX_SAFE_INTEGER / 1_000_000_000),
          )
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const economicsAssumptions = z
  .object({
    yenPerUsd: z.number().positive(),
    monthlyPriceYen: z.number().int().positive(),
    paidShare: z.number().min(0).max(1),
    feeRate: z.number().min(0).lt(1),
    openaiCreditUsd: z.number().nonnegative(),
    lunaReplacementRatio: z.number().nonnegative(),
  })
  .strict();
export const CostQuery = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    provider: ModelProvider.nullable().optional(),
    model: z.string().min(1).optional(),
    worldId: z.uuid().nullable().optional(),
    userId: z.uuid().nullable().optional(),
    task: z.string().min(1).nullable().optional(),
    responseId: z.uuid().optional(),
    operationId: z.uuid().optional(),
    callId: z.uuid().optional(),
    view: z.enum(["summary", "calls", "timeline", "groups", "economics"]),
    assumptions: economicsAssumptions.optional(),
    interval: z.enum(["hour", "day", "month"]).default("day"),
    by: z.enum(["user", "task", "model"]).optional(),
    order: z.enum(["calls", "cost"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
    after: z.string().optional(),
  })
  .strict()
  .refine((v) => Date.parse(v.from) < Date.parse(v.to), {
    message: "期間の終了は開始より後にしてください",
  })
  .refine(
    (v) => {
      if (v.view !== "economics") return !v.assumptions;
      const day = 86400000;
      return (
        v.assumptions &&
        v.worldId !== null &&
        v.interval === "day" &&
        [v.from, v.to].every(
          (t) => (Date.parse(t) + 9 * 3600000) % day === 0,
        ) &&
        Date.parse(v.to) - Date.parse(v.from) <= 31 * day &&
        [
          v.provider,
          v.model,
          v.userId,
          v.task,
          v.responseId,
          v.operationId,
          v.callId,
          v.after,
          v.limit,
          v.order,
        ].every((x) => x === undefined)
      );
    },
    {
      message:
        "economicsはassumptionsと日本時間0時で区切った1〜31日を指定します。絞り込みはworldIdだけです。",
    },
  )
  .refine((v) => (v.view === "groups") === (v.by !== undefined), {
    message: "集計の単位はview: groupsでだけ指定してください",
  });
const nanoAmount = z.string().regex(/^\d+$/);
export const CostTotals = z.object({
  calls: z.number().int().nonnegative(),
  calculatedNanoUsd: nanoAmount,
  reservedNanoUsd: nanoAmount,
  unknownNanoUsd: nanoAmount,
  reservedCalls: z.number().int().nonnegative(),
  unknownCalls: z.number().int().nonnegative(),
});
const tokens = z.number().nonnegative().nullable();
const CostGroup = CostTotals.extend({
  usageMissingCalls: z.number().int().nonnegative(),
  inputTokens: tokens,
  cachedInputTokens: tokens,
  cacheWriteTokens: tokens,
  outputTokens: tokens,
  cacheHitRate: z.number().min(0).max(1).nullable(),
  callShare: z.number().min(0).max(1).nullable(),
  costShare: z.number().min(0).max(1).nullable(),
});
export const CostCall = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  worldId: z.uuid().nullable(),
  graphWorldId: z.uuid().nullable(),
  userId: z.uuid().nullable(),
  responseId: z.uuid().nullable(),
  operationId: z.uuid().nullable(),
  provider: ModelProvider.nullable(),
  requestedModel: z.string().nullable(),
  responseModel: z.string().nullable(),
  task: z.string().nullable(),
  configurationVersion: z.number().int().nullable(),
  pricingDate: z.string().nullable(),
  status: z.enum(["calculated", "reserved", "unknown"]),
  calculatedNanoUsd: nanoAmount.nullable(),
  reservationNanoUsd: nanoAmount,
  elapsedMs: z.number().int().nullable(),
  cacheStorage: z
    .object({
      tokenSeconds: z.number().nonnegative(),
      nanoUsdPerTokenSecond: z.number().nonnegative(),
    })
    .nullable()
    .optional(),
  usage: z
    .object({
      input: z.number(),
      cachedInput: z.number(),
      cacheMissInput: z.number(),
      output: z.number(),
      cacheWrite5m: z.number().nullable(),
      cacheWrite1h: z.number().nullable(),
      cacheWrite30m: z.number().nullable().optional(),
      cacheWrite12h: z.number().nullable().optional(),
      reasoning: z.number().nullable(),
    })
    .nullable(),
  ratesNanoUsdPerToken: z
    .object({
      input: z.number(),
      cachedInput: z.number(),
      output: z.number(),
      cacheWrite5m: z.number().nullable(),
      cacheWrite1h: z.number().nullable(),
      cacheWrite30m: z.number().nullable().optional(),
      cacheWrite12h: z.number().nullable().optional(),
    })
    .nullable(),
});
const costScenario = z.object({
  costYen: z.number(),
  yenPerAccount: z.number().nullable(),
  yenPerActiveDay: z.number().nullable(),
  yenPerTurn: z.number().nullable(),
  breakEvenSubscribers: z.number(),
  breakEvenShare: z.number().nullable(),
  contributionYen: z.number(),
});
const activityTotals = z.object({
  accounts: z.number(),
  turns: z.number(),
  calls: z.number(),
  calculatedNanoUsd: nanoAmount,
});
export const CostReport = z.object({
  currency: z.literal("USD"),
  basis: z.literal("calculated"),
  totals: CostTotals.optional(),
  economics: activityTotals
    .extend({
      assumptions: economicsAssumptions,
      from: z.string(),
      to: z.string(),
      asOf: z.string(),
      activeDays: z.number(),
      monthFraction: z.number(),
      openaiUsd: z.number(),
      lunaUsd: z.number(),
      daily: z.array(activityTotals.extend({ day: z.string() })),
      breakdown: z.array(
        z.object({
          task: z.string().nullable(),
          model: z.string().nullable(),
          provider: z.string().nullable(),
          calls: z.number(),
          calculatedNanoUsd: nanoAmount,
          unsettledCalls: z.number(),
          usageMissingCalls: z.number(),
          inputTokens: tokens,
          cachedInputTokens: tokens,
          outputTokens: tokens,
        }),
      ),
      appliedCreditUsd: z.number(),
      netRevenueYen: z.number(),
      afterCredit: costScenario,
      withoutCredit: costScenario,
      atScale: costScenario,
    })
    .optional(),
  calls: z.array(CostCall).optional(),
  timeline: z.array(CostTotals.extend({ at: z.iso.datetime() })).optional(),
  groups: z
    .object({
      by: z.enum(["user", "task", "model"]),
      order: z.enum(["calls", "cost"]),
      total: CostGroup,
      top: z.array(CostGroup.extend({ key: z.string() })),
      others: CostGroup.extend({ groups: z.number().int().nonnegative() }),
      unassigned: CostGroup,
    })
    .optional(),
  next: z.string().nullable(),
});
export const PlayUsageQuery = z
  .object({
    worldId: z.uuid(),
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine((v) => Date.parse(v.from) < Date.parse(v.to), {
    message: "期間の終了は開始より後にしてください",
  });
const count = z.number().int().nonnegative();
export const PlayUsageReport = z.object({
  timeZone: z.literal("Asia/Tokyo"),
  rows: z.array(
    z.object({
      date: z.iso.date(),
      userId: z.uuid().nullable(),
      command: z.string().nullable(),
      requests: count,
      completed: count,
      rolledIncomplete: count,
      notRolled: count,
      originals: count,
      originalsUnknown: count,
      batchSizes: z.record(z.string(), count),
      rolls: z.object({
        fresh: count,
        reused: count,
        unrolled: count,
        succeeded: count,
      }),
      results: z.object({ succeeded: count, partial: count, failed: count }),
      spentSp: count,
      gmCalls: count,
      changes: z.object({
        receipts: count,
        existences: count,
        items: count,
        skills: count,
      }),
    }),
  ),
  missing: z.object({ timeOfDay: count }),
});
// 要求単位の内訳（#1755）。各分類は排他的で、合計は requests に一致する。
export const PlayOutcomeDimensions = {
  // committed は、結果は未保存だが世界の確定記録がある申請。
  result: z.enum(["saved", "processing", "committed", "unsaved"]),
  // 手番の終了で取り消した申請。結果が未保存なら undecided。
  cancelled: z.enum(["yes", "no", "undecided"]),
  judgment: z.enum([
    "succeeded",
    "partial",
    "failed",
    "unknown",
    "notApplicable",
  ]),
  sp: z.enum(["none", "reserved", "unsettled", "spent", "returned", "unknown"]),
  // 予約の候補。none は探して0件、notApplicable は候補を探さない申請。
  // noRecord は、判定に使った候補の記録がない申請で、候補の有無は不明。
  candidates: z.enum(["present", "none", "notApplicable", "noRecord"]),
  // 要件との一致と、照合で選んだ番号は別の記録から読む。
  // chosen の notAsked は、照合していないか、照合しても選ぶ前に断られた申請。
  fit: z.enum([
    "match",
    "undecided",
    "mismatch",
    "notAsked",
    "notApplicable",
    "unknown",
  ]),
  chosen: z.enum(["chosen", "none", "notAsked", "notApplicable", "unknown"]),
  // 予約の回数への加算。notCounted は、加算していないが理由の記録がない申請。
  // pending は、判定中か、中断して再送か精算を待つ申請。結果を保存した時に相手の承認待ちだった申請も含み、
  // その後の承認や拒否は反映しない。加算の記載がなく、理由の記録も処理中の裏付けもない申請は unknown。
  count: z.enum([
    "counted",
    "noMatch",
    "notRolled",
    "refused",
    "failed",
    "closed",
    "cancelled",
    "discarded",
    "turnEnded",
    "notCounted",
    "pending",
    "notApplicable",
    "unknown",
  ]),
  // 判定した時の対象と、実際に加算した予約・要件。比較できる母数は same + different。
  // noSelection は、対象を選ばなかったのに加算した申請。targetUnknown は、対象の記録が欠けた申請。
  target: z.enum([
    "same",
    "different",
    "noSelection",
    "targetUnknown",
    "notCounted",
    "countUnknown",
    "notApplicable",
  ]),
};
export const PlayOutcomesQuery = z
  .object({
    worldId: z.uuid(),
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
    // shared は、共有用に5人以上の操作の件数だけを返す。
    view: z.enum(["admin", "shared"]).default("admin"),
    // 前の応答の uncounted.after。from と to は変えずに渡す。
    after: z.string().max(200).optional(),
  })
  .strict()
  .refine((v) => Date.parse(v.from) < Date.parse(v.to), {
    message: "期間の終了は開始より後にしてください",
  })
  .refine((v) => v.view === "admin" || v.after === undefined, {
    message: "共有用の集計は分けて読めません",
  })
  // 期間を少しずつずらした差から少数の申請が分かるため、共有用は重ならない週だけにする。
  .refine(
    (v) =>
      v.view === "admin" ||
      ((Date.parse(v.from) - Date.parse("1970-01-05T00:00:00+09:00")) %
        604800000 ===
        0 &&
        Date.parse(v.to) - Date.parse(v.from) === 604800000),
    {
      message:
        "共有用の期間は、日本時間の月曜0時から次の月曜0時までの1週間にしてください",
    },
  );
export const PlayOutcomesReport = Observation.extend({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  // まだ数えていない範囲。after を渡すと続きを読む。null は、続きのページがないことだけを示す。
  // 旧記録が世界全体で2万件を超えると、null でも旧記録は数えていない。completeness は partial のままで、
  // missing に unplaced の truncated が入る。
  // from と同じ時刻の申請は、一部を数え終えている場合がある。日だけ分かる旧記録は日の始まりに並べる。
  uncounted: z
    .object({
      from: z.iso.datetime({ offset: true }),
      to: z.iso.datetime({ offset: true }),
      after: z.string().nullable(),
    })
    .nullable(),
  // この応答で数えた申請のうち、日だけ分かる旧記録。旧記録を数えていないときも 0 なので、unplaced で見分ける。
  dateOnly: count,
  // 受付時刻のない旧記録のうち、期間に入るか決められない申請。どの続きでも同じ値で、母数に含めない。null は旧記録が未集計。
  unplaced: z.object({ timeOfDay: count, undated: count }).nullable(),
  // 読めなかったときと shared では null。
  totals: z
    .object({
      requests: count,
      command: z.record(z.string(), count),
      result: z.record(PlayOutcomeDimensions.result, count),
      cancelled: z.record(PlayOutcomeDimensions.cancelled, count),
      judgment: z.record(PlayOutcomeDimensions.judgment, count),
      sp: z.record(PlayOutcomeDimensions.sp, count),
      candidates: z.record(PlayOutcomeDimensions.candidates, count),
      fit: z.record(PlayOutcomeDimensions.fit, count),
      chosen: z.record(PlayOutcomeDimensions.chosen, count),
      count: z.record(PlayOutcomeDimensions.count, count),
      target: z.record(PlayOutcomeDimensions.target, count),
    })
    .nullable(),
  // shared だけで返す、操作別の件数（5件きざみ）。5人未満の操作は、0件の操作と区別せずに省く。
  // 空は「表示できる操作なし」で、利用なしではない。表を出せないときは項目ごと省き、理由は返さない。
  shared: z.record(z.string(), count).optional(),
  // 分類の重なり。同じ組み合わせの申請をまとめた件数。
  rows: z
    .array(
      z.object({
        command: z.string().nullable(),
        ...PlayOutcomeDimensions,
        requests: count,
        // 確保中・未精算・消費の量。sp の区分に対応する。
        spAmount: count,
      }),
    )
    .optional(),
});
const wholeMinute = z.iso
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) % 60000 === 0, {
    message: "期間は分の境目で指定してください",
  });
export const ReservationPatrolQuery = z
  .object({ worldId: z.uuid(), from: wholeMinute, to: wholeMinute })
  .strict()
  .refine(
    (v) => {
      const span = Date.parse(v.to) - Date.parse(v.from);
      return span > 0 && span <= 31 * 86400000;
    },
    { message: "期間の終了は開始より後の31日以内にしてください" },
  );
const appliedCounts = z.object({ arrival: count, releaseOnly: count });
const patrolTimes = {
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  ageSeconds: count,
};
export const ReservationPatrolReport = Observation.extend({
  worldId: z.uuid(),
  readAt: z.object({
    conditions: z.iso.datetime().nullable(),
    reservations: z.iso.datetime(),
    applied: z.iso.datetime().nullable(),
  }),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  paused: z.boolean(),
  waiting: z.object({
    count,
    ready: count,
    graceExpired: count,
    commission: count,
    heldAtLastListing: count,
    oldest: z
      .object({
        notBefore: z.iso.datetime(),
        notAfter: z.iso.datetime().nullable(),
      })
      .nullable(),
  }),
  applied: z
    .object({ waiting: appliedCounts, notWaiting: appliedCounts })
    .nullable(),
  excluded: z.object({
    condition: count,
    requirements: count,
    blueprint: count,
  }),
  unknown: count,
  lastPatrol: z
    .object({
      ...patrolTimes,
      list: z.enum(["read", "failed"]),
      world: z.enum(["listed", "absent", "unknown"]),
    })
    .nullable(),
  lastListed: z
    .object({
      ...patrolTimes,
      complete: z.boolean(),
      failed: z.boolean(),
      cleared: count,
      unreached: count,
      remaining: count,
      held: count,
    })
    .nullable(),
  period: z.object({
    patrols: count,
    cleared: count,
    failures: count,
    failedCleared: count,
    failedRemaining: count,
    interrupted: count,
    lastFailure: z
      .object({ at: z.iso.datetime(), code: z.string() })
      .nullable(),
    others: z.enum([
      "stopped",
      "stopped-earlier",
      "cleared",
      "remaining",
      "none",
      "unknown",
    ]),
    uncertainPatrols: count,
    minutesWithoutRecord: count,
  }),
});
export const RuntimeSettings = z
  .object({
    paused: z.boolean(),
    worldEditsUntil: z.iso.datetime().optional(),
    concurrency: z.number().int().positive().safe().nullable(),
    sampleIntervalSeconds: z.number().int().positive().safe(),
    retentionDays: z.number().int().positive().safe(),
    thresholds: z.partialRecord(
      z.enum([
        "errorPercent",
        "latencyMs",
        "queueAgeSeconds",
        "postgresBytes",
        "postgresConnectionPercent",
        "postgresUnavailable",
        "graphUnavailable",
        "calculatedUsd",
        "unsettledUsd",
      ]),
      z.number().nonnegative().finite(),
    ),
  })
  .strict();
export const JobKind = z.enum(["construction", "scene", "join"]);
export const JobQuery = z
  .object({
    kind: JobKind.optional(),
    worldId: z.uuid().optional(),
    userId: z.uuid().optional(),
    before: z.uuid().optional(),
  })
  .strict();
export const MonitorPageQuery = z
  .object({ before: z.string().regex(/^\d+$/).optional() })
  .strict();
const backupSettings = z.object({
  enabled: z.boolean(),
  intervalHours: z.number().int().positive().safe(),
  retentionDays: z.number().int().positive().safe(),
  password: z.string().min(16),
});
export const BackupConfiguration = z.union([
  backupSettings
    .extend({
      repository: z.string().regex(/^s3:https?:\/\/[^\s?#@]+$/),
      accessKey: z.string().min(1),
      secretKey: z.string().min(1),
      region: z.string().min(1),
    })
    .strict(),
  backupSettings.extend({ repository: z.literal("local") }).strict(),
]);
const worldTime = z.number().int().nonnegative().safe();
export const WorldGraphQuery = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("inventory"),
      minCount: z.number().int().positive().safe(),
      standard: z.boolean().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("edge"), id: z.uuid() }).strict(),
  z
    .object({
      kind: z.literal("nodes"),
      after: z.uuid().optional(),
      spawn: z
        .strictObject({
          name: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe("呼称・説明・本文のどれかに含まれる文字列"),
          place: z
            .string()
            .trim()
            .min(1)
            .optional()
            .describe("出現設定を直接結んだ場所のID、または場所の名前の全体"),
        })
        .optional()
        .describe("出現設定（発生用ノード）だけを、指定した条件で絞って読む"),
    })
    .strict(),
  z
    .object({ kind: z.literal("node"), id: z.uuid(), at: worldTime.optional() })
    .strict(),
  z
    .object({
      kind: z.literal("relations"),
      id: z.uuid(),
      relation: RelationKind,
      direction: z.enum(["in", "out"]),
      at: worldTime,
      through: worldTime.optional(),
      after: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("history"),
      id: z.uuid(),
      relation: RelationKind,
      direction: z.enum(["in", "out"]),
      through: worldTime,
      from: worldTime.default(0),
      after: z.object({ from: worldTime, id: z.uuid() }).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("receipts"), after: z.uuid().optional() })
    .strict(),
]);
export const isReadOnlyOperation = (name: string) =>
  /\.(read|list|records|graph|samples|notifications|jobs|job|uses|history|evaluation|settings|promotions|stats)$/.test(
    name,
  );

export const McpClientConfiguration = z
  .object({
    name: z.string().trim().min(1),
    enabled: z.boolean(),
    redirectUris: z
      .array(
        z.url().refine((s) => {
          const u = new URL(s);
          return (
            !u.hash &&
            !u.username &&
            !u.password &&
            (u.protocol === "https:" ||
              (u.protocol === "http:" &&
                ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) ||
              ![
                "http:",
                "javascript:",
                "data:",
                "file:",
                "about:",
                "vbscript:",
              ].includes(u.protocol))
          );
        }),
      )
      .min(1),
    scopes: z.array(z.string().regex(/^[a-zA-Z]+(?:\.[a-zA-Z]+)+$/)),
    requestAllScopes: z
      .boolean()
      .optional()
      .describe("OAuthの同意画面で登録済みの全操作権限をまとめて要求する"),
    worldIds: z.array(z.uuid()).nullable(),
  })
  .strict();
export * from "./inspection.js";
import {
  InspectionSelection,
  InspectionPageQuery,
  InspectionEvaluation,
  InspectionSchedule,
  InspectionHistoryQuery,
} from "./inspection.js";

export const Operation = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("inspection.select"),
      selection: InspectionSelection,
    })
    .strict(),
  z
    .object({
      operation: z.literal("inspection.read"),
      ...InspectionPageQuery.shape,
    })
    .strict(),
  z
    .object({
      operation: z.literal("inspection.evaluate"),
      worldId: z.uuid(),
      manifestId: z.string().regex(/^[a-f0-9]{64}$/),
      configuration: InspectionEvaluation,
    })
    .strict(),
  z
    .object({
      operation: z.literal("inspection.evaluation"),
      worldId: z.uuid(),
      id: z.uuid(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("inspection.history"),
      query: InspectionHistoryQuery,
    })
    .strict(),
  z
    .object({ operation: z.literal("inspection.settings"), worldId: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("inspection.configure"),
      worldId: z.uuid(),
      configuration: InspectionSchedule,
      expectedVersion: z.number().int().nonnegative(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("requests.read"), id: z.uuid() }).strict(),
  z
    .object({
      operation: z.literal("mcp.clients.list"),
      before: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("mcp.clients.put"),
      clientId: z.uuid(),
      configuration: McpClientConfiguration,
      advertisedReadScopes: z.array(z.string()).optional(),
      expectedVersion: z.number().int().nonnegative(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("mcp.grants.list"),
      before: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("mcp.grants.revoke"),
      grantId: z.uuid(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.list"),
      before: z.uuid().optional(),
    })
    .strict(),
  z.object({ operation: z.literal("worlds.read"), worldId: z.uuid() }).strict(),
  z
    .object({
      operation: z.literal("worlds.records"),
      worldId: z.uuid(),
      before: z.string().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.create"),
      prompt: z.string().min(1),
      playerSettings: z.string().optional(),
      budgetUsd: BudgetUsd,
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.command"),
      worldId: z.uuid(),
      command: z.discriminatedUnion("command", [
        WorldCommand.options[0].omit({ requestId: true }),
        WorldCommand.options[1].omit({ requestId: true }),
      ]),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.graph"),
      worldId: z.uuid(),
      query: WorldGraphQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.edit"),
      worldId: z.uuid(),
      at: worldTime,
      dependencies: z.array(
        z.object({ key: z.string().min(1), version: worldTime }).strict(),
      ),
      changes: Change,
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("backups.read") }).strict(),
  z
    .object({
      operation: z.literal("backups.jobs"),
      before: z.string().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("backups.list"),
      before: z.string().optional(),
    })
    .strict(),
  z.object({ operation: z.literal("backups.job"), id: z.uuid() }).strict(),
  z
    .object({
      operation: z.literal("backups.configure"),
      configuration: BackupConfiguration,
      expectedVersion: z.number().int().nonnegative(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({ operation: z.literal("backups.create"), reason: operationReason })
    .strict(),
  z
    .object({
      operation: z.literal("backups.restore"),
      snapshot: z.string().regex(/^[a-f0-9]{64}$/),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("monitor.samples"),
      query: MonitorPageQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("monitor.notifications"),
      query: MonitorPageQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("monitorWebhook.put"),
      url: z.url().nullable(),
      expectedVersion: z.number().int().nonnegative(),
      reason: z.string().trim().min(1),
    })
    .strict(),
  z.object({ operation: z.literal("runtime.read") }).strict(),
  z
    .object({
      operation: z.literal("runtime.put"),
      configuration: RuntimeSettings,
      expectedVersion: z.number().int().positive(),
      reason: z.string().trim().min(1),
    })
    .strict(),
  z.object({ operation: z.literal("jobs.list"), query: JobQuery }).strict(),
  z
    .object({ operation: z.literal("jobs.read"), kind: JobKind, id: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("jobs.resume"),
      kind: JobKind,
      id: z.uuid(),
      reason: z.string().trim().min(1),
    })
    .strict(),
  z
    .object({ operation: z.literal("playSessions.list"), worldId: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("playSessions.advance"),
      worldId: z.uuid(),
      sessionId: z.uuid(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("costs.read"), query: CostQuery }).strict(),
  z
    .object({ operation: z.literal("playUsage.read"), query: PlayUsageQuery })
    .strict(),
  z
    .object({
      operation: z.literal("playRequests.read"),
      worldId: z.uuid(),
      id: z.uuid(),
      // 旧版の応答の検証を変えないよう、指定した照会だけに登場の項目を足す（#1775）。
      appearance: z
        .literal(true)
        .optional()
        .describe(
          "trueなら、発言での登場の照合をappearanceとchecks・missingへ足す。省くと足さない",
        ),
      consumption: z
        .literal(true)
        .optional()
        .describe(
          "trueなら、選択式の手当て・置き換えで使い切る品の照合をconsumptionとchecks・missingへ足す。省くと足さない",
        ),
      trade: z
        .literal(true)
        .optional()
        .describe(
          "trueなら、同じ要求の売買の承認・成立・代価・反映先を照合する",
        ),
    })
    .strict(),
  z
    .object({
      operation: z.literal("reportTrades.read"),
      worldId: z.uuid(),
      reportId: z.uuid(),
      tradeId: z
        .uuid()
        .describe("取引の申請の要求ID。公開交換では買い手の交換要求ID"),
    })
    .strict(),
  z
    .object({
      operation: z.literal("playActivity.read"),
      query: PlayActivityQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("playOutcomes.read"),
      query: PlayOutcomesQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("reservationPatrol.read"),
      query: ReservationPatrolQuery,
    })
    .strict(),
  z
    .object({
      operation: z.literal("reservationOutcomes.read"),
      query: ReservationOutcomesQuery,
    })
    .strict(),
  z.object({ operation: z.literal("models.read") }).strict(),
  z
    .object({
      operation: z.literal("models.put"),
      configuration: ModelConfiguration,
      expectedVersion: z.number().int().nonnegative().safe(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("credentials.put"),
      provider: ModelProvider,
      value: z.string().min(1),
      expectedVersion: z.number().int().nonnegative().safe(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({ operation: z.literal("worldBudgets.read"), worldId: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("worldBudgets.put"),
      worldId: z.uuid(),
      budgetUsd: BudgetUsd,
      expectedVersion: z.number().int().nonnegative().safe(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("responseLimits.read") }).strict(),
  z.object({ operation: z.literal("playPolicy.read") }).strict(),
  z.strictObject({ operation: z.literal("commerceDisclosure.read") }),
  z.strictObject({
    operation: z.literal("commerceDisclosure.put"),
    configuration: CommerceDisclosure,
    expectedVersion: quotaCount,
    reason: operationReason,
  }),
  z.strictObject({
    operation: z.literal("commerceDisclosure.publish"),
    disclosed: z.boolean(),
    expectedVersion: quotaCount,
    reason: operationReason,
  }),
  z.strictObject({ operation: z.literal("billing.read") }),
  z.strictObject({
    operation: z.literal("billing.stop"),
    expireOpen: z.boolean(),
    expectedVersion: quotaCount,
    reason: operationReason,
  }),
  z.strictObject({
    operation: z.literal("billing.put"),
    acceptingPlans: z.boolean(),
    billedWorldIds: z.array(z.uuid()),
    expectedVersion: quotaCount,
    reason: operationReason,
  }),
  z.object({ operation: z.literal("reportPolicy.read") }).strict(),
  z
    .object({
      operation: z.literal("reportPolicy.put"),
      dailyLimit: quotaCount,
      turnsPerReport: quotaCount,
      maxCharacters: quotaCount,
      expectedVersion: z.number().int().positive().safe(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("reports.list"),
      worldId: z.uuid(),
      handled: z
        .boolean()
        .optional()
        .describe("Issue番号または運営者の決定を記録した報告が対応済み"),
      before: z.uuid().optional(),
    })
    .strict(),
  z.strictObject({
    operation: z.literal("reports.put"),
    worldId: z.uuid(),
    reportId: z.uuid(),
    issueNumber: z.int().positive().max(2147483647).optional(),
    decision: z.string().trim().min(1).optional(),
    reason: operationReason,
  }),
  z
    .object({
      operation: z.literal("stories.list"),
      ...StoryListQuery.omit({ character: true }).shape,
    })
    .strict(),
  z
    .object({
      operation: z.literal("stories.read"),
      storyId: z.uuid(),
      ...StoryReadQuery.omit({ image: true }).shape,
    })
    .strict(),
  z
    .object({
      operation: z.literal("stories.stats"),
      worldId: z.uuid(),
      ...StoryDates.shape,
    })
    .strict(),
  z
    .object({
      operation: z.literal("boards.list"),
      worldId: z.uuid(),
      placeId: z.uuid().optional().describe("省くと、世界のすべての場所"),
      before: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("boards.edit"),
      worldId: z.uuid(),
      postId: z.uuid(),
      text: boardText,
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("boards.remove"),
      worldId: z.uuid(),
      postId: z.uuid(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("offers.close"),
      worldId: z.uuid(),
      offerId: z.uuid(),
      sellerId: z.uuid(),
      reason: z
        .enum(["inspection", "report"])
        .describe("inspection=点検で見つけた、report=報告を受けた"),
    })
    .strict(),
  z
    .object({
      operation: z.literal("offers.reopen"),
      worldId: z.uuid(),
      closeRequestId: z.uuid().describe("offers.close の requestId"),
      reason: z
        .enum(["mistake", "reconsidered"])
        .describe("mistake=対象を誤った、reconsidered=判断を改めた"),
    })
    .strict(),
  z
    .object({
      operation: z.literal("activity.read"),
      worldId: z.uuid(),
      days: z.array(z.iso.date()).min(1).max(2),
    })
    .strict(),
  z
    .object({
      operation: z.literal("blueprints.create"),
      worldId: z.uuid(),
      template: BlueprintDraft,
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("blueprints.publish"),
      worldId: z.uuid(),
      template: z.union([
        BlueprintPublication,
        z.object({ templateId: z.uuid() }).strict(),
      ]),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("notices.send"),
      worldId: z.uuid(),
      text: z.string().trim().min(1).max(4000),
      actorIds: z
        .array(z.uuid())
        .min(1)
        .optional()
        .describe(
          "宛先の人物。省くと、サーバー担当のNPCを除く、操作中の人物全員",
        ),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("npcs.promotions"),
      worldId: z.uuid(),
      before: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("npcs.decidePromotion"),
      worldId: z.uuid(),
      promotionId: z.uuid(),
      approve: z.boolean(),
      profile: PromotionProposal.optional().describe(
        "承認時に申請時の補足案を差し替える場合に指定する",
      ),
      placeId: z
        .uuid()
        .optional()
        .describe(
          "昇格後の所在。省くと承認時の所在。今の同席者と別の場所なら、セッションを分ける",
        ),
      homeId: z
        .uuid()
        .optional()
        .describe("昇格後のホーム。省くと昇格後の所在"),
      reason: operationReason,
    })
    .strict(),
  z.strictObject({
    operation: z.literal("npcs.requestPromotion"),
    worldId: z.uuid(),
    sourceRequestId: z
      .uuid()
      .describe("出現個体が現れた申請のID。npcs.promotions と同じ"),
    npcIndex: z.number().int().nonnegative(),
    description: z.string().trim().min(1),
    profile: PromotionProposal.optional(),
    reason: operationReason,
  }),
  z.strictObject({
    operation: z.literal("npcs.moveInstant"),
    worldId: z.uuid(),
    actorId: z.uuid().describe("場面にいる出現個体"),
    placeId: z.uuid(),
    reason: operationReason,
  }),
  z.object({ operation: z.literal("npcs.read"), worldId: z.uuid() }).strict(),
  z.strictObject({
    operation: z.literal("npcs.tasks.list"),
    worldId: z.uuid(),
    actorId: z.uuid().optional(),
    taskId: z.uuid().optional(),
    kind: NpcTaskKind.optional(),
    state: NpcTaskState.optional(),
    after: z.uuid().optional(),
    stepsBefore: z
      .strictObject({ at: z.iso.datetime(), id: z.uuid() })
      .optional(),
  }),
  z.strictObject({
    operation: z.literal("npcs.tasks.put"),
    worldId: z.uuid(),
    actorId: z.uuid(),
    command: NpcTaskCommand,
    reason: operationReason,
  }),
  z.strictObject({
    operation: z.literal("npcs.memory.read"),
    worldId: z.uuid(),
    actorId: z.uuid(),
    query: NpcMemoryQuery,
  }),
  z.strictObject({
    operation: z.literal("npcs.memory.put"),
    worldId: z.uuid(),
    actorId: z.uuid(),
    entry: NpcMemoryChange,
    reason: operationReason,
  }),
  z.strictObject({
    operation: z.literal("npcs.guidelines.read"),
    worldId: z.uuid(),
    actorId: z.uuid(),
  }),
  z.strictObject({
    operation: z.literal("npcs.guidelines.put"),
    worldId: z.uuid(),
    actorId: z.uuid(),
    guidelines: NpcGuidelines,
    expectedVersion: z.number().int().nonnegative().safe(),
    reason: operationReason,
  }),
  z
    .object({ operation: z.literal("promotionPolicy.read"), worldId: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("promotionPolicy.put"),
      worldId: z.uuid(),
      condition: z
        .string()
        .trim()
        .describe("明確に合致すれば承認する条件。空欄で手動判断のみ"),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("creationPolicy.read"),
      worldId: z.uuid(),
      before: z
        .uuid()
        .optional()
        .describe("公開中の法則の次のページ。extensions.next を指定する"),
    })
    .strict(),
  z
    .object({
      operation: z.literal("creationPolicy.put"),
      worldId: z.uuid(),
      laws: WorldLaws.optional().describe(
        "世界の法則。省略時は現在の内容を維持する",
      ),
      extension: z
        .union([
          z.strictObject({
            reportId: z.uuid(),
            scope: ExtensionLaw.shape.scope,
            lawId: z.uuid().optional(),
            revision: z.uuid().optional(),
          }),
          z.strictObject({
            law: ExtensionLaw,
            lawId: z.uuid().optional(),
            revision: z.uuid().optional(),
          }),
          z.strictObject({
            disable: z.literal(true),
            lawId: z.uuid(),
            revision: z.uuid(),
          }),
        ])
        .refine(
          ({ lawId, revision }) => !!lawId === !!revision,
          "変更には lawId と revision を一緒に指定してください",
        )
        .optional()
        .describe(
          "承認は同じ世界のreportIdとscope、または運営者のlawを指定。改訂は現在のlawIdとrevisionを添える。無効化はlawId、revision、disable:trueを指定する",
        ),
      dice: WorldDice.optional().describe(
        "世界の判定で振るダイス。既定は3d6。省略すると現在の設定を保つ",
      ),
      criteria: z
        .string()
        .trim()
        .optional()
        .describe("新規作成のダイス基準。空欄で既定、省略で現状維持"),
      exploreCriteria: z
        .string()
        .trim()
        .optional()
        .describe("探索の判定基準と拒否条件。空欄で既定、省略で現状維持"),
      skillCriteria: z
        .string()
        .trim()
        .optional()
        .describe(
          "技能の習得・発展・統合の成功範囲と、ダイスを振る前にエラーを返す条件。空欄で既定、省略で現状維持",
        ),
      fumbleCriteria: z
        .string()
        .trim()
        .optional()
        .describe(
          "失敗時のファンブルをGMが設定するときの基準。空欄で既定の基準。省略すると現在の設定を保つ",
        ),
      shown: z
        .boolean()
        .optional()
        .describe(
          "基準の文をプレイヤーのstatusに表示する。省略すると現在の設定を保つ。初期値は非表示",
        ),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("npcs.put"),
      worldId: z.uuid(),
      actorId: z.uuid(),
      controller: z.enum(["bot", "server"]).nullable(),
      userId: z.uuid().optional(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("playPolicy.put"),
      turnCalls: quotaCount,
      receiptTimeoutSeconds: quotaCount,
      expectedVersion: z.number().int().positive().safe(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("responseLimits.put"),
      calls: quotaCount,
      expectedVersion: z.number().int().positive().safe(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({ operation: z.literal("modelLimits.read"), name: ModelLimitName })
    .strict(),
  z
    .object({
      operation: z.literal("modelLimits.put"),
      name: ModelLimitName,
      limits: ModelLimit.nullable(),
      expectedVersion: z.number().int().nonnegative().safe(),
      reason: operationReason,
    })
    .strict(),
  JoinWorld,
  z
    .object({ operation: z.literal("worlds.resumeJoin"), joinId: z.uuid() })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.disableActorRespawn"),
      worldId: z.uuid(),
      actorId: z.uuid(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.grantDailySp"),
      worldId: z.uuid(),
      actorId: z.uuid(),
      amount: z
        .int32()
        .positive()
        .describe(
          "補う日次SP。今の回復期間（次の回復時刻まで）の残量に足し、上限を超えてもよい",
        ),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.configure"),
      worldId: z.uuid(),
      freePlayerLimit: z
        .int32()
        .nonnegative()
        .optional()
        .describe(
          "一般アカウントがこの世界で所持できる無料プレイヤー数。既定は1。省略すると現在の設定を保つ",
        ),
      dailySpLimit: z
        .int32()
        .positive()
        .optional()
        .describe(
          "この世界のアカウントごとの日次SP上限。既定は100。省略すると現在の設定を保つ",
        ),
      dailySpResetTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional()
        .describe(
          "この世界の日次SPが上限まで回復する日本時間の時刻（HH:MM）。既定は09:00。変えると、その時点で全員の日次SPが上限まで回復する。省略すると現在の設定を保つ",
        ),
      inventoryCapacity: z
        .boolean()
        .optional()
        .describe("所持・保管枠の制限を有効にする"),
      inventoryLimits: InventoryLimits.partial().strict().optional(),
      title: z.string().trim().min(1),
      description: z.string(),
      playerSettings: z.string().optional(),
      published: z.boolean(),
      accepting: z.boolean(),
      waitlistUrl: z
        .string()
        .regex(/^https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/viewform$/)
        .nullable()
        .optional()
        .describe(
          "招待待ちを受け付けるGoogleフォームの回答用URL（https://docs.google.com/forms/d/e/…/viewform。末尾の?以降は付けない）。公開中の世界に設定すると、ログインしていない人も開ける案内ページに、世界の名称・説明とフォームへのリンクを出す。nullで受付を止め、省略すると現在の設定を保つ",
        ),
      playerList: z
        .boolean()
        .optional()
        .describe(
          "いま出会えるフレンドと居場所の一覧（players）を参加者へ提供する。省略すると現在の設定を保つ",
        ),
      instantNpcMultiplier: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          "検索で出現した個体が同じ場所に同時に同席できる数を、発生用ノードの発生数（maxCount、旧形式はcount）の何倍までにするか。既定は2。省略すると現在の設定を保つ",
        ),
      startingItems: z
        .array(StartingItem)
        .max(12)
        .optional()
        .describe(
          "参加する人物が最初から手に持つ系列つきの物品。設定後に始まる参加から適用する。省略すると現在の設定を保つ",
        ),
      needs: z
        .array(Need)
        .max(8)
        .refine(
          (needs) =>
            new Set(needs.map((need) => need.id)).size === needs.length,
          "欲求のIDは重複できません",
        )
        .optional()
        .describe(
          "人物の欲求の定義。手番ごとにカウンタが減り、世界のダイスで状態が発生する。空配列で解除し、省略すると現在の設定を保つ",
        ),
      deathJudgment: z
        .boolean()
        .optional()
        .describe(
          "プレイヤーとユニークNPCを対抗行動の死亡判定の対象にする。既定は有効。省略すると現在の設定を保つ",
        ),
      combatMode: CombatMode.optional().describe(
        "新規世界の既定はpve。pvpではプレイヤー間の対抗行動と非戦闘地域を有効にする。省略すると現在の設定を保つ",
      ),
      respawnEnabled: z
        .boolean()
        .optional()
        .describe(
          "死亡した人物を復帰させる。既定は有効。無効なら死亡後はその人物で操作できない。省略すると現在の設定を保つ",
        ),
      deathCriteria: z
        .string()
        .optional()
        .describe(
          "人物の死亡を判定するGMへ渡す、この世界の条件文。空なら行動と結果だけから判定する。省略すると現在の設定を保つ",
        ),
      deathPlaceId: z
        .uuid()
        .nullable()
        .optional()
        .describe(
          "Homeが未設定の人物の復帰先。nullなら本人の最初の所在地へ移す。省略すると現在の設定を保つ",
        ),
      nonCombatPlaceSeries: z
        .array(PlaceSeries)
        .optional()
        .describe(
          "非戦闘にする場所の系統名。世界内の特定の範囲ごとに指定する。空配列で解除し、省略すると現在の設定を保つ",
        ),
      nonCombatAreas: NonCombatAreas.optional().describe(
        "非戦闘地域。範囲の場所IDと、古い地理記録を補う場所IDを指定する。両方の内部にあたる part-of の子にも適用する。空配列で解除し、省略すると現在の設定を保つ",
      ),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("presets.put"),
      presetId: z.uuid(),
      title: PlayerPreset.shape.title,
      description: z.string(),
      settings: z.string().trim().min(1),
      expectedVersion: z.number().int().nonnegative().safe(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("presets.list"), ...operationPage }).strict(),
  z
    .object({
      operation: z.literal("environments.put"),
      name: EnvironmentName,
      environment: Environment,
      expectedVersion: z
        .number()
        .int()
        .nonnegative()
        .safe()
        .describe("新しい名前なら0、直すなら一覧で読んだ版"),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("environments.list"),
      after: EnvironmentName.optional().describe("前のページの最後の名前"),
    })
    .strict(),
  z
    .object({
      operation: z.literal("worlds.environment"),
      worldId: z.uuid(),
      series: z
        .array(PlaceSeries)
        .min(1)
        .max(50)
        .describe("環境を適用する場所の系統の名前"),
      environment: EnvironmentName.nullable().describe(
        "適用する環境のプリセットの名前。nullで解除する",
      ),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("account.claim"),
      version: LegacyClaimPage.shape.version,
    })
    .strict(),
  z
    .object({
      operation: z.literal("account.register"),
      invitation: z.string().optional(),
    })
    .strict(),
  z.object({ operation: z.literal("settings.read") }).strict(),
  z
    .object({
      operation: z.literal("settings.invites"),
      enabled: z.boolean(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("users.list"), ...operationPage }).strict(),
  z
    .object({
      operation: z.literal("users.role"),
      userId: z.uuid(),
      role: z.enum(["admin", "user"]),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("users.ban"),
      userId: z.uuid(),
      banned: z.boolean(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("invites.create"),
      worldId: z.uuid().optional(),
      expiresAt: z.iso.datetime({ offset: true }),
      maxUses: z.number().int().positive().safe(),
      reason: operationReason,
    })
    .strict(),
  z.object({ operation: z.literal("invites.list"), ...operationPage }).strict(),
  z
    .object({
      operation: z.literal("invites.uses"),
      inviteId: z.uuid(),
      ...operationPage,
    })
    .strict(),
  z
    .object({
      operation: z.literal("invites.revoke"),
      inviteId: z.uuid(),
      reason: operationReason,
    })
    .strict(),
  z
    .object({
      operation: z.literal("audit.list"),
      before: DeliveryCursor.shape.cursor.optional(),
    })
    .strict(),
]);
