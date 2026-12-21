import { z } from "zod";
import { DrawCandidates, DrawTable } from "./draw.js";

const Time = z.number().int().nonnegative().safe();
const Period = z
  .object({ from: Time, until: Time.optional() })
  .strict()
  .refine(
    (period) => period.until === undefined || period.until >= period.from,
    "期間の終点は始点以降にしてください",
  );
export const PlaceSeries = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n]+$/)
  .describe("この世界の特定の地理的範囲を識別する系統名");
// 場所の系統に適用する環境（ADR-172）。文は自由文で、今の環境は時刻から選ぶ。
export const EnvironmentName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\r\n]+$/)
  .describe("環境のプリセットの名前");
const EnvironmentHour = z.number().int().min(0).max(23);
export const Environment = z.strictObject({
  summary: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("地形・足場・資源など、変わらないことを書く文"),
  axes: z
    .array(
      z.strictObject({
        minutes: z
          .number()
          .int()
          .min(10)
          .max(1440)
          .describe("パターンを選び直す間隔（分）"),
        patterns: z
          .array(
            z.strictObject({
              text: z
                .string()
                .trim()
                .min(1)
                .max(200)
                .describe("天候・気温・明るさなどを書く文"),
              weight: z
                .number()
                .int()
                .positive()
                .safe()
                .optional()
                .describe("選ばれやすさ。省くと1"),
              hours: z
                .strictObject({ from: EnvironmentHour, until: EnvironmentHour })
                .refine(
                  ({ from, until }) => from !== until,
                  "時刻の範囲は始まりと終わりを別の時刻にしてください",
                )
                .optional()
                .describe(
                  "このパターンを選べる時刻（Asia/Tokyo）。fromの時からuntilの時の前まで。日付をまたいでよい。省くといつでも選べる",
                ),
            }),
          )
          .min(1)
          .max(16),
      }),
    )
    .max(4),
});
export type Environment = z.infer<typeof Environment>;
const Content = { id: z.uuid(), text: z.string() };
const Observation = z
  .object({
    aspect: z
      .string()
      .describe("受容した側面・範囲。textがない場合は、受容内容の本文も含める"),
    through: Time,
    sourceIds: z.array(z.uuid()).default([]),
    pathIds: z.array(z.uuid()).default([]),
    versions: z
      .record(z.string(), Time)
      .optional()
      .describe("サーバーが確定時に保存する版。モデルからの値は使用しない"),
  })
  .strict();

const SpawnSubject = z.object({
  kind: z.enum(["instant-npc", "existence", "script", "event"]),
  species: z.string().trim().min(1),
  description: z.string().trim().min(1),
});
const spawnCount = z.number().int().positive().safe();
const TradePrice = z
  .object({
    seriesId: z.uuid(),
    label: z.string().trim().min(1),
    count: spawnCount,
  })
  .strict();
// 保管先で登録者以外が預けられる宛先（ADR-143）。
export const PickupKinds = z.array(z.enum(["public", "addressed"])).max(2);
// 拠点の条件（ADR-143）。許可・出禁の人物は、このscriptから人物へのstatus/aboutで表す。
export const BasePolicy = z
  .object({
    access: z
      .enum(["open", "invited"])
      .describe(
        "openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる",
      ),
    capacity: z
      .number()
      .int()
      .positive()
      .max(100)
      .optional()
      .describe("この場所に直接いるプレイヤーとユニークNPCの上限"),
    fee: TradePrice.extend({
      keep: z
        .boolean()
        .optional()
        .describe("trueなら、持っていれば入れて、品は引かない"),
    })
      .optional()
      .describe("外から入るたびに手持ちから引き、この場所に置く系列品"),
    pickup: PickupKinds.optional().describe(
      "登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる",
    ),
    consume: z
      .boolean()
      .optional()
      .describe(
        "trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える",
      ),
  })
  .strict();
export type BasePolicy = z.infer<typeof BasePolicy>;
const ProfileText = z.string().trim().min(1).max(400);
const ProfileItem = z
  .object({
    label: ProfileText,
    count: spawnCount,
    seriesId: z.uuid().optional(),
    unitsPerSlot: z.union([spawnCount, z.literal("unlimited")]).optional(),
  })
  .strict();
// 掲示板の依頼の型（ADR-193）。本文が依頼文で、掲示板・行き先・現れる個体は status/about で結ぶ。
export const Commission = z
  .object({
    item: z
      .object({ label: ProfileText, count: z.number().int().min(1).max(20) })
      .strict()
      .describe("掲示板で納める品の呼称と個数"),
    reward: ProfileItem.describe(
      "1個納めるごとに払う報酬。払うときに生まれる。系列品ならseriesIdとunitsPerSlotを書く",
    ),
  })
  .strict();
export type Commission = z.infer<typeof Commission>;
export const InstantProfile = z
  .object({
    items: z
      .array(ProfileItem.extend({ price: TradePrice.optional() }).strict())
      .max(6),
    skills: z
      .array(
        z
          .object({
            name: ProfileText,
            text: ProfileText,
          })
          .strict(),
      )
      .max(3),
    states: z.array(ProfileText).max(3),
    hostileThrough: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "現れた時点で世界のダイスを振り、出目がこの値以下なら同席者に敵対する",
      ),
    waryThrough: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "敵対しなかった出目がこの値以下なら同席者を警戒する。どちらでもなければ友好的に振る舞う",
      ),
    opposedAdjustment: z
      .number()
      .int()
      .safe()
      .optional()
      .describe(
        "この個体への対抗の成功上限に足す補正。負の値ほど手ごわい。省略は0",
      ),
  })
  .strict();
export type InstantProfile = z.infer<typeof InstantProfile>;
const spawn = SpawnSubject.extend({
  probability: z.number().min(0).max(1),
  price: TradePrice.optional().describe(
    "出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する",
  ),
});
export const SpawnRule = z.union([
  spawn
    .extend({ minCount: spawnCount, maxCount: spawnCount })
    .strict()
    .refine(
      (rule) => rule.minCount <= rule.maxCount,
      "最大発生数は最低発生数以上にしてください",
    ),
  spawn.extend({ count: spawnCount }).strict(),
]);
export const Appearance = SpawnSubject.extend({
  id: z.uuid(),
  summons: z.string().trim().min(1).optional(),
  count: spawnCount
    .optional()
    .describe("出現した一団の個体数、または一つにまとまった物品の個数"),
  ruleId: z
    .uuid()
    .optional()
    .describe(
      "出現させた発生用ノード。個体が死亡したときのドロップの抽選に使う",
    ),
  until: Time.optional().describe(
    "この時刻を過ぎると、その場の発見物から消える。拾った物は消えない",
  ),
}).strict();
export type Appearance = z.infer<typeof Appearance>;

// 出現個体はノードを持たない。行為者・作用の対象になった個体を、出現を記録した出来事までたどれるようにする。
// 本人以外の参加者のうち、誰が読めるか。世界内の事実ではなく読取りの範囲で、GMの判定は範囲に関係なく読む。
const viewers = z
  .union([z.literal("all"), z.array(z.uuid())])
  .optional()
  .describe(
    "本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ",
  );
const InstantRef = z.object({ id: z.uuid(), sourceEventId: z.uuid() }).strict();
// targetIdは、1回の対抗が複数の一団を相手にしたときに、どの一団かを示す。
export const InstantReduction = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("death"),
      count: spawnCount,
      targetId: z.uuid().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("separation"),
      count: spawnCount,
      stays: z.boolean(),
      targetId: z.uuid().optional(),
    })
    .strict(),
]);
export const InstantReductionResult = z
  .object({
    targetId: z.uuid(),
    kind: z.enum(["death", "separation"]),
    count: spawnCount,
    remaining: z.number().int().nonnegative().safe(),
    separatedId: z.uuid().optional(),
  })
  .strict();
const UnitsPerSlot = z.union([
  z.number().int().positive().safe(),
  z.literal("unlimited"),
]);
// 世界の設定で、参加する人物へ渡す系列つきの物品。
export const StartingItem = z
  .object({
    label: z.string().trim().min(1).describe("物品の呼称"),
    count: z.number().int().positive().safe().describe("個数"),
    seriesId: z.uuid().describe("物品の系列ID"),
    unitsPerSlot: UnitsPerSlot.optional().describe(
      "1枠あたりの個数。省くと世界の標準、unlimitedなら何個でも1枠",
    ),
  })
  .strict();
// 世界ごとに定義する欲求。上限は世界のダイスの合計に対する値で、出目が上限以下なら発生する。
export const Need = z.strictObject({
  id: z.uuid().describe("欲求のID。物品の効果と状態の印が参照する"),
  label: z.string().trim().min(1).max(40).describe("欲求の呼称"),
  text: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .describe("発生したときに本人へ残る状態の本文"),
  turns: z
    .number()
    .int()
    .positive()
    .max(100000)
    .describe("カウンタの最大値（手番数）"),
  through: z
    .number()
    .int()
    .nonnegative()
    .describe("カウンタが残っている間の、発生の上限"),
  throughAtZero: z
    .number()
    .int()
    .nonnegative()
    .describe("カウンタが0になった後の、発生の上限"),
  instantThrough: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe("出現個体と召喚個体に、現れた時点で状態を付ける上限"),
});
export type Need = z.infer<typeof Need>;
// 欲求の状態と、物品の消費で付いた状態の印。
export const needMark = (needId: string) => `need:${needId}`;
export const satisfiedMark = (needId: string) => `satisfied:${needId}`;
export const buffMark = "buff";
// 物品を消費したときの効果。空の satisfies は、効果なしと定義済みであることを表す。
export const ItemUse = z.strictObject({
  satisfies: z.array(z.uuid()).describe("満たす欲求のID"),
  restore: z
    .record(z.uuid(), z.number().int().nonnegative().max(100000))
    .optional()
    .describe(
      "満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る",
    ),
  buff: z
    .strictObject({
      text: z.string().trim().min(1).describe("消費した本人に残る状態の本文"),
      turns: z
        .number()
        .int()
        .positive()
        .max(100000)
        .describe("状態が続く手番数"),
    })
    .optional(),
  leaves: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .optional()
    .describe("消費した後に手元に残る品の呼称。全部が無くなる品では省く"),
});
export type ItemUse = z.infer<typeof ItemUse>;
const ConditionRelationKind = z.enum([
  "has",
  "effect",
  "happen",
  "see",
  "interpret",
  "status",
]);
export const RelationKind = z.enum([
  ...ConditionRelationKind.options,
  "required",
]);
export type RelationKind = z.infer<typeof RelationKind>;
const WorldRole = z.enum(["content", "about", "use", "skill", "summary"]);
const ConditionNodeRef = z.union([
  z.uuid(),
  z.enum(["$actor", "$target", "$effect"]),
]);
const ConditionOperand = z.union([
  z.uuid(),
  z.templateLiteral([
    z.union([z.uuid(), z.enum(["$actor", "$target"])]),
    ".directPlaceId",
  ]),
]);
const ConditionEdge = z
  .strictObject({
    id: z.union([z.uuid(), z.literal("$effect")]).optional(),
    kind: ConditionRelationKind.optional(),
    source: ConditionNodeRef.optional(),
    target: ConditionNodeRef.optional(),
    role: WorldRole.nullable().optional(),
    text: z.string().optional(),
    // 接続先（sourceとtargetのうち指定しない側）の呼称・本文に含まれる文字列。まだ記録にない物も指せる。
    named: z.string().trim().min(1).optional(),
  })
  .refine(
    (edge) => edge.id || (edge.kind && (edge.source || edge.target)),
    "辺のIDか、種類と接続先の少なくとも一方を指定してください",
  )
  .refine(
    (edge) => !edge.named || (!edge.id && !edge.source !== !edge.target),
    "namedは、種類と、sourceかtargetの一方だけを指定した関係に付けてください",
  );
export type ConditionExpression =
  | { all: ConditionExpression[] }
  | { any: ConditionExpression[] }
  | { not: ConditionExpression }
  | { eq: [string, string] }
  | z.infer<typeof ConditionEdge>;
export const ConditionExpression: z.ZodType<ConditionExpression> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(ConditionExpression).nonempty() }),
    z.strictObject({ any: z.array(ConditionExpression).nonempty() }),
    z.strictObject({ not: ConditionExpression }),
    z.strictObject({ eq: z.tuple([ConditionOperand, ConditionOperand]) }),
    ConditionEdge,
  ]),
);
z.globalRegistry.add(ConditionExpression, { id: "WorldConditionExpression" });

export const WorldNode = z.discriminatedUnion("kind", [
  z
    .object({
      ...Content,
      text: z
        .string()
        .describe(
          "同一性を参照するための呼称・識別用ラベル。職業・所属・居場所・性質・状態の事実はscriptとstatusで表す",
        ),
      kind: z.literal("existence"),
      count: z
        .number()
        .int()
        .positive()
        .safe()
        .optional()
        .describe("物品の個数。無い物品は、個数を数えないひとまとまり"),
      seriesId: z.uuid().optional().describe("管理者が指定する物品の系列ID"),
      summons: z
        .string()
        .trim()
        .min(1)
        .optional()
        .describe("召喚石を使うと現れる生物の呼称"),
      unitsPerSlot: UnitsPerSlot.optional(),
      storageLimitSlots: z.number().int().positive().safe().optional(),
      commissionLimit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe(
          "掲示板の場所に同時に貼る依頼の上限。省くと20件。管理者だけが変える",
        ),
      carrySlots: z
        .number()
        .int()
        .nonnegative()
        .safe()
        .optional()
        .describe(
          "身に付けている間、持ち主の手持ち枠に足す枠数。実行側だけが記録する",
        ),
      use: ItemUse.optional().describe(
        "消費したときの効果。実行側だけが記録する",
      ),
      viewers,
    })
    .strict(),
  z
    .object({
      ...Content,
      kind: z.literal("script"),
      name: z.string().trim().min(1).optional(),
      derivedFromSkills: z.array(z.uuid()).optional(),
      type: z
        .enum([
          "memo",
          "draw-source",
          "place-series",
          "base-policy",
          "commission",
        ])
        .optional(),
      basePolicy: BasePolicy.optional(),
      commission: Commission.optional(),
      environment: EnvironmentName.optional().describe(
        "場所の系統に適用した環境のプリセットの名前。管理者だけが変える",
      ),
      instantProfile: InstantProfile.optional(),
      drawTable: DrawTable.optional(),
      drawCandidates: DrawCandidates.optional(),
      spawn: SpawnRule.optional(),
      placeItemReferences: z
        .array(
          z.strictObject({
            quote: z.string().min(1),
            itemId: z.uuid(),
            label: z.string(),
          }),
        )
        .optional(),
      viewers,
    })
    .strict()
    .refine(
      (node) =>
        !(node.drawTable || node.drawCandidates) ||
        (node.type === "draw-source" &&
          !(node.drawTable && node.drawCandidates)),
      "抽選器に固定表か説明式の候補のどちらかを指定してください",
    )
    .refine(
      (node) => !node.basePolicy === (node.type !== "base-policy"),
      "拠点の条件は拠点の条件のscriptだけに指定してください",
    )
    .refine(
      (node) => !node.commission === (node.type !== "commission"),
      "依頼の内容は依頼の型のscriptだけに指定してください",
    )
    .refine(
      (node) => !node.environment || node.type === "place-series",
      "環境は場所の系統に指定してください",
    ),
  z
    .object({
      ...Content,
      kind: z.literal("event"),
      appearances: z.array(Appearance).optional(),
      instantActor: InstantRef.optional(),
      instantTarget: InstantRef.optional(),
      instantReduction: InstantReductionResult.optional(),
      period: Period,
    })
    .strict(),
  // stateIdは状態の継続条件、reservationIdは予約の成立の条件（ADR-144）。成立の条件はuntilまで待つ。
  z
    .strictObject({
      ...Content,
      kind: z.literal("condition"),
      expression: ConditionExpression,
      stateId: z.uuid().optional(),
      reservationId: z.uuid().optional(),
      until: z.number().int().nonnegative().safe().optional(),
    })
    .refine(
      (node) => !node.stateId !== !node.reservationId,
      "条件は状態か予約の一方に付けてください",
    ),
]);
export type WorldNode = z.infer<typeof WorldNode>;
// hasの役割。useは家・場所の保管先の登録、skillは身につけた技能を表す。
// 役割なしのhasは、存在へ向くと物品を持つこと（持つ存在の物であること）、記述へ向くと記録やメモを持つことを表す。
export const BelongingRole = z.enum(["use", "skill"]);
export type BelongingRole = z.infer<typeof BelongingRole>;
export const CommandRestriction = z.enum(["say", "move", "vehicle-travel"]);
export type CommandRestriction = z.infer<typeof CommandRestriction>;
export const CommandRestrictions = z.array(CommandRestriction);
export const WorldEdge = z
  .object({
    id: z.uuid(),
    kind: RelationKind,
    source: z.uuid(),
    target: z.uuid(),
    role: WorldRole.optional().describe(
      "status/interpretはcontentかabout。hasの役割なしは、存在へ向くと物品を持つこと、記述へ向くと記録やメモを持つこと。useは家・場所の保管先の登録。use・skill・summaryと物品を持つhasは実行側だけが記録する",
    ),
    text: z
      .string()
      .optional()
      .describe(
        "関係の内容。seeでは受容本文。status/contentでtext=locationは主体の現在の所在専用のscriptを示し、status/aboutで場所を参照する",
      ),
    period: Period,
    observation: Observation.optional(),
    splitDescription: z
      .strictObject({
        originEdge: z.uuid().nullable(),
        source: z.uuid(),
      })
      .optional(),
    stateOrigin: z
      .strictObject({
        requestId: z.uuid(),
        actorId: z.uuid(),
        attachedItemId: z.uuid().optional(),
        affectsMovement: z.literal(true).optional(),
      })
      .optional(),
    placeDescriptionOrigin: z.uuid().optional(),
    commandRestrictions: CommandRestrictions.optional(),
    turns: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("状態が続く本人の手番数。実行側だけが記録する"),
    release: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("この状態が解除される条件。実行側だけが記録する"),
  })
  .strict()
  .refine(
    (edge) =>
      edge.kind === "status" || edge.kind === "interpret"
        ? edge.role === "content" || edge.role === "about"
        : edge.role === undefined ||
          (edge.kind === "has" &&
            edge.role !== "content" &&
            edge.role !== "about"),
    "status/interpretはcontent/about、hasは所在・利用・技能・要約の役割だけを持てます",
  )
  .refine(
    (edge) => !edge.splitDescription || (edge.kind === "has" && !edge.role),
    "取り分けた品の説明は所持の関係にだけ指定できます",
  )
  .refine(
    (edge) => edge.observation === undefined || edge.kind === "see",
    "観測の範囲はseeだけに指定してください",
  )
  .refine(
    (edge) =>
      edge.stateOrigin === undefined ||
      (edge.kind === "status" && edge.role === "content"),
    "状態の由来はstatus/contentだけに指定してください",
  )
  .refine(
    (edge) =>
      edge.placeDescriptionOrigin === undefined ||
      (edge.kind === "status" && edge.role === "content"),
    "場所の説明の由来はstatus/contentだけに指定してください",
  )
  .refine(
    (edge) =>
      edge.commandRestrictions === undefined ||
      (edge.kind === "status" && edge.role === "content"),
    "コマンド制限はstatus/contentだけに指定してください",
  )
  .refine(
    (edge) =>
      (edge.turns === undefined && edge.release === undefined) ||
      (edge.kind === "status" && edge.role === "content"),
    "手番数と解除の条件はstatus/contentだけに指定してください",
  );
export type WorldEdge = z.infer<typeof WorldEdge>;

export const Change = z
  .object({
    nodes: z.array(WorldNode),
    revisions: z.array(WorldNode).default([]),
    edges: z.array(WorldEdge),
    endEdges: z.array(z.uuid()),
  })
  .strict()
  .refine(
    (change) =>
      new Set([...change.nodes, ...change.revisions].map((node) => node.id))
        .size ===
        change.nodes.length + change.revisions.length &&
      new Set([...change.edges.map((edge) => edge.id), ...change.endEdges])
        .size ===
        change.edges.length + change.endEdges.length,
    "一つの差分で同じ同一性を重複して変更できません",
  );
export type Change = z.infer<typeof Change>;
