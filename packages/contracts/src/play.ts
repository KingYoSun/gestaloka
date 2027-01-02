import { z } from "zod";
import {
  Change,
  CommandRestrictions,
  ConditionExpression,
  ItemUse,
  PickupKinds,
} from "./world.js";
import { DrawCandidates, DrawTableActions, FumbleProposal } from "./draw.js";
import { NpcTaskProof } from "./npc-work.js";
import { LawScope } from "./laws.js";

const selectedLaw = {
  lawId: z
    .uuid()
    .optional()
    .describe("本人が今回使う公開中の拡張法則ID。未指定なら通常の申請"),
  lawRevision: z
    .uuid()
    .optional()
    .describe("確認した内容の改訂を検出する値。旧版の指定には使えない"),
};
const request = {
    requestId: z.uuid(),
    // 申請文に書いた短縮IDが指す完全なID。CLIが添え、サーバーは判定資料の起点に使う（ADR-202）。
    references: z
      .record(z.string().regex(/^@[a-f0-9]{8}$/), z.uuid())
      .optional(),
  },
  text = z.string().trim().min(1);
const id = z.uuid(),
  basis = text.describe(
    "この事実が成立した根拠。初期設定、または成立した出来事の内容",
  ),
  count = z.number().int().positive().safe();
const instantNpcName = text.max(
  30,
  "登場させる個体の呼び名は30字までです。人物像は {name, description} の description に書いてください",
);
export const InstantNpcProposal = z.union([
  instantNpcName,
  z.strictObject({
    name: instantNpcName,
    description: text,
    items: z
      .array(z.strictObject({ label: text.max(400), count }))
      .max(6)
      .optional()
      .describe(
        "登場時に持つ品の呼称と個数。申請者の手持ちと同じ呼称の系列品には同じ系列を使う",
      ),
  }),
]);
const groundedStatements = z.array(
  z.strictObject({
    text,
    basis: text.describe(
      "出現時の説明、本人の行動、観測した結果に含まれる根拠の原文",
    ),
  }),
);
export const PromotionProposal = z.strictObject({
  additions: groundedStatements
    .optional()
    .describe("確定した公開情報として人物像に加える文の案"),
  skills: groundedStatements
    .optional()
    .describe("本人が使える技能と適用範囲の案"),
});
export type PromotionProposal = z.infer<typeof PromotionProposal>;

// 時間をかける製作と状態は、待たせる時間が長すぎないよう6時間までにする。
export const WaitMinutes = count
  .max(360, "時間指定は360分（6時間）までです")
  .describe(
    "物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う",
  );
// 予約した確定の前提。確定する時点で続いている必要のある関係（状態・所持・所在）のID（ADR-144）。
export const Premises = z
  .array(id)
  .nonempty()
  .max(8)
  .refine((ids) => new Set(ids).size === ids.length, "同じ前提が重複しています")
  .describe(
    "waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで",
  );
// 予約した確定の材料の必要数。現地にいる誰でも同じ呼称の品を provide で出せ、成立時に消費する（ADR-144）。
// by が action の要件は、判定に成功し、Jevが照合できた行動の回数で数える（ADR-190）。
export const MaterialRequirements = z
  .array(
    z
      .strictObject({
        label: text,
        count,
        by: z.literal("action").optional(),
      })
      .refine(
        (item) => !item.by || item.count <= 20,
        "行動の回数は20回までです",
      ),
  )
  .nonempty()
  .max(8)
  .describe(
    '成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める',
  );
// 依頼の報酬。数えた1回・納めた1個ごとに払う品と個数（ADR-190）。
export const Reward = z
  .strictObject({ itemId: id, count: count.max(999) })
  .describe(
    "依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない",
  );
export const When = text.describe(
  "成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す",
);
export const ReservationStage = z
  .strictObject({
    outcome: z.strictObject({
      kind: z.enum(["state", "skill", "profile", "item"]),
      text: text.max(240),
      count: count.max(999).optional(),
    }),
    needs: z
      .array(
        z.strictObject({
          label: text.max(40),
          count: count.max(20),
          by: z.literal("action").optional(),
        }),
      )
      .max(3)
      .default([]),
    waitMinutes: z.int().min(0).max(360).default(0),
    when: z
      .strictObject({
        text: text.max(240),
        expression: ConditionExpression,
      })
      .optional(),
  })
  .refine(
    (stage) => stage.needs.length || stage.waitMinutes || stage.when,
    "各段に、needs・waitMinutes・whenの少なくとも1つを書いてください",
  );
export type ReservationStage = z.infer<typeof ReservationStage>;
export const ReservationStages = z.array(ReservationStage).min(2).max(4);
const reservation = {
  waitMinutes: WaitMinutes.optional(),
  when: When.optional(),
  whenCondition: ConditionExpression.optional(),
  requirements: MaterialRequirements.optional(),
  premises: Premises.optional(),
};
const matchesReservation = (v: {
  when?: string | undefined;
  whenCondition?: ConditionExpression | undefined;
  growth?: true | undefined;
  stages?: ReservationStage[] | undefined;
}) => (!v.whenCondition || !!v.when) && (!v.stages || v.growth === true);
const reservationOnly = "whenConditionはwhenに、stagesはgrowthに添えてください";
const material = z.strictObject({ id, count: count.optional() });
const uniqueIds = (items: { id: string }[]) =>
  new Set(items.map((item) => item.id)).size === items.length;
const materialList = <T extends z.ZodType<{ id: string }>>(entry: T) =>
  z
    .array(entry)
    .refine(uniqueIds, "同じ材料は必要数をまとめて指定してください")
    .optional()
    .describe(
      "成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない",
    );
const materials = materialList(material);
export const ItemOutcome = z.object({
  itemId: id,
  label: z.string(),
  count: count.optional(),
  holding: z.object({ fromId: id.nullable(), toId: id }).optional(),
  created: z.literal(true).optional().describe("この申請で新しく作った物品"),
  use: ItemUse.optional().describe(
    "新しく作った物品を消費したときの効果。作成の成立時に決まったときだけ載る",
  ),
  consumed: z
    .literal(true)
    .optional()
    .describe("この申請で消費した物品。countは消費した個数"),
  remaining: z
    .number()
    .int()
    .nonnegative()
    .safe()
    .optional()
    .describe("消費した後に残る個数。全部を消費したときは0"),
  leaves: z
    .string()
    .optional()
    .describe("消費した後に手元に残った品の呼称（ADR-177）"),
});
export const ExchangeTerms = z
  .object({
    storageId: id,
    itemId: id,
    count,
    paymentSeriesId: id
      .optional()
      .describe(
        "代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）",
      ),
    paymentLabel: text,
    paymentCount: count,
    text,
  })
  .strict();
export const StockExchangeOffer = ExchangeTerms.extend({
  id,
  sellerId: id,
  itemLabel: text,
});
export const ConversationOffer = ExchangeTerms.pick({
  count: true,
  paymentLabel: true,
  paymentCount: true,
}).extend({ buyerId: id, itemLabel: text });
const CreatedExchangeOffer = StockExchangeOffer.omit({ itemId: true }).extend({
  createsItem: z.literal(true),
});
export const ExchangeOffer = z.union([
  StockExchangeOffer,
  CreatedExchangeOffer,
]);
export const DeferredApplication = z.object({
  id,
  senderId: id,
  senderName: z.string(),
  text,
  deadline: z.iso.datetime(),
  awaitingYou: z.boolean(),
  preview: z.array(z.string()),
});
export type ItemOutcome = z.infer<typeof ItemOutcome>;
export const LocationOp = z
  .object({
    type: z.literal("locate"),
    subjectId: z.uuid(),
    text: z.string().trim().min(1),
    aboutIds: z.array(z.uuid()),
    directPlaceId: z
      .uuid()
      .optional()
      .describe("直接滞在する具体的な場所。複数の場所を参照するときに指定する"),
  })
  .strict();

const part = count
  .optional()
  .describe(
    "対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける",
  );
export const ProductProposal = z.strictObject({
  summons: text
    .optional()
    .describe("召喚石として成立する場合、呼び出せる個体の呼称"),
  use: ItemUse.optional().describe(
    "完成品を消費したときに本人に生じる変化の案",
  ),
  carrySlots: z
    .number()
    .int()
    .nonnegative()
    .safe()
    .optional()
    .describe("身に付けると手持ちに加わる枠数の案"),
});
export const BelongingOp = z.discriminatedUnion("type", [
  LocationOp,
  z
    .object({
      type: z.literal("create"),
      label: text,
      ...ProductProposal.shape,
      count: count.optional().describe("個数。数えないまとまりなら省く"),
      holder: id.describe("物品を持つ存在。持つ存在の物になる"),
      basis: basis.describe(
        "この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める",
      ),
    })
    .strict()
    .describe("新しい物品を持つ存在のもとに成立させる"),
  z
    .object({
      type: z.literal("move"),
      item: id,
      from: id.nullable().describe("今持っている存在。所在が未記録ならnull"),
      to: id,
      count: part,
      into: id
        .optional()
        .describe(
          "同じ持ち主のもとにある、呼称と中身が同じ別の品のID。指定すると、品をその品の個数に足して1つにまとめる。fromとtoには今の持ち主を書く。個数のない品は1個と数える",
        ),
      basis,
    })
    .strict()
    .describe("物品を渡す・置く・預ける。物品は受け取った存在の物になる"),
  z
    .object({
      type: z.literal("grant"),
      person: id,
      storage: id,
      basis,
      limitSlots: count
        .optional()
        .describe("初めて登録する保管先の希望枠数。既存の枠数は変更しない"),
    })
    .strict()
    .describe("家・場所を保管先として登録する"),
  z
    .object({ type: z.literal("revoke"), person: id, storage: id })
    .strict()
    .describe("保管先の登録を終える"),
  z
    .object({
      type: z.literal("learn"),
      person: id,
      text,
      name: text
        .optional()
        .describe("技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空"),
      basis,
      consumeSkillIds: z
        .array(id)
        .refine(
          (ids) => new Set(ids).size === ids.length,
          "同じ元技能は一度だけ指定してください",
        )
        .optional()
        .describe(
          "成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる",
        ),
    })
    .strict()
    .describe("できることとその範囲を技能として記録する"),
  z
    .object({
      type: z.literal("update"),
      id,
      text: text.optional(),
      count: count
        .optional()
        .describe(
          "物品の新しい個数。増やす・新しく付けるときはダイスで判定する",
        ),
      basis: basis.optional(),
    })
    .strict()
    .refine(
      (op) => op.text !== undefined || op.count !== undefined,
      "textかcountを指定してください",
    )
    .describe(
      "物品の呼称・個数、または技能の内容と範囲を改める。技能の根拠が変わる場合はbasisを指定する",
    ),
  z
    .object({
      type: z.literal("consume"),
      use: ItemUse.optional().describe(
        "未確定のときだけ照合する消費効果の案。現在地を使うときは申請ごとに指定する",
      ),
      id: id.describe(
        "物品または技能のID。onSelfなら現在地のIDも指定でき、泉や水瓶の水など、そこに備わるものをその場で飲み食いする。場所は減らない",
      ),
      count: count
        .optional()
        .describe(
          "減らす個数。2個以上ある物品では省けず、全部なら今の個数を書く",
        ),
      onSelf: z
        .boolean()
        .optional()
        .describe(
          "食べる・飲むなど、消費した物品を本人に作用させる。作用しない物品なら申請を断り、物品は減らない",
        ),
      discard: z
        .boolean()
        .optional()
        .describe(
          "使わずに捨てる。効果も残る品も出さずに無くす。手に持つ品、今いる自分の保管先の品、本人の技能が対象。onSelfとは併用できない",
        ),
    })
    .strict()
    .refine(
      (op) => !(op.onSelf && op.discard),
      "onSelfとdiscardは併用できません",
    )
    .describe("消費・消失した物品、または失った技能を除く"),
]);
export type BelongingOp = z.infer<typeof BelongingOp>;

// 法則を使うと起きる変化（ADR-218）。品への追加効果と保管先の登録は、それぞれ製作と登録の申請で扱う。
const LawEffect = z.union([
  ...BelongingOp.options.filter((op) =>
    ["locate", "move", "learn", "update", "consume"].includes(
      op.shape.type.value,
    ),
  ),
  BelongingOp.options[1].omit({ summons: true, use: true, carrySlots: true }),
  z
    .strictObject({
      type: z.literal("state"),
      targetId: id,
      text,
      minutes: count.optional(),
    })
    .describe("人物・物・場所に状態を付ける"),
  z
    .strictObject({ type: z.literal("end"), stateId: id })
    .describe("状態を終える"),
]);
type LawEffect = z.infer<typeof LawEffect>;
// 対になる物を選ぶ枠（ADR-219）が、元の物を選ばせる枠の名前。
export const pairOf = ({ from: [first] }: { from: string[] }) =>
  first?.startsWith("$") ? first.slice(1) : undefined;
const LawSlot = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z][a-zA-Z0-9]*$/)
    .refine(
      (name) =>
        ![
          "actor",
          "here",
          "law",
          "lawSkill",
          "lawMaterial",
          "design",
          "property",
        ].includes(name),
      "この名前は枠に使えません",
    ),
  label: text.describe("選ぶときに本人へ示す見出し"),
  from: z
    .array(
      z.union([
        id,
        z.enum(["actor", "people", "items", "skills", "states", "nearby"]),
        z.string().regex(/^\$[a-z][a-zA-Z0-9]*$/),
      ]),
    )
    .nonempty()
    .describe(
      "選べる相手。存在のIDか、actor（本人）・people（同席者）・items（手持ちの品）・skills（本人の技能）・states（本人の状態）・nearby（その場の物）。今いる場所は候補に出ない。前の枠を$枠の名前で1つだけ書くと、その枠で選んだ物と対になる物（同じ人が最初に得た、同じ名前の、別の場所に置かれた物）を選ぶ",
    ),
  nameIncludes: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("この語を名前に含む相手だけを選べるようにする"),
});
export const ExtensionLaw = z
  .strictObject({
    name: text,
    scope: LawScope,
    condition: text.describe(
      "この仕組みが使える条件。Jevが今回の手順と根拠を照合する",
    ),
    outcome: text.describe("この条件で認める成果や変化の範囲"),
    adjustment: z
      .number()
      .int()
      .safe()
      .describe("成功上限に加える補正。基礎法則で出目の範囲に収める"),
    maxOutput: count.describe("1案で認める成果数"),
    requireSkill: z.boolean().optional(),
    requireMaterial: z.boolean().optional(),
    minMinutes: count
      .optional()
      .describe("申請に必要な最小所要時間（実時間の分）"),
    free: z
      .boolean()
      .optional()
      .describe(
        "changeの法則を、SPを使わず抽選もせずに使えるようにする。条件の照合もしない。運営者が定義全体を渡すときだけ指定でき、requireSkill・requireMaterialとは併用できない（ADR-227）",
      ),
    places: z
      .array(id)
      .nonempty()
      .optional()
      .describe("changeの法則を使える場所のID。省くとどこでも使える"),
    slots: z
      .array(LawSlot)
      .optional()
      .describe("changeの法則を使う本人が、相手や行き先を選ぶ枠"),
    effects: z
      .array(z.record(z.string(), z.unknown()))
      .nonempty()
      .optional()
      .describe(
        'changeの法則を使うと起きる変化。操作のlocate・create・move・learn・update・consumeと、{type:"state",targetId,text,minutes?}、{type:"end",stateId}で書く。IDの代わりに、本人を$actor、使った場所を$here、選ばせる相手を$枠の名前、対になる物を選ぶ枠ではその物のある場所を$枠の名前.placeで書ける',
      ),
  })
  .superRefine((law, ctx) => {
    const { scope, slots = [], effects, places, maxOutput, minMinutes } = law;
    const fail = (message: string, path: PropertyKey[] = ["effects"]) =>
      ctx.addIssue({ code: "custom", path, message });
    if ((scope === "change") !== !!effects)
      fail("effectsは、scopeがchangeの法則にだけ必要です");
    if (!effects)
      return void (
        (slots.length || places || law.free) &&
        fail("places・slots・freeは、effectsと一緒に指定してください")
      );
    if (minMinutes) fail("changeの法則に所要時間は指定できません");
    if (law.free && (law.requireSkill || law.requireMaterial))
      fail("freeの法則に技能・材料の条件は指定できません", ["free"]);
    if (effects.length > maxOutput)
      fail("maxOutputには変化の数以上を指定してください", ["maxOutput"]);
    if (new Set(slots.map((s) => s.name)).size !== slots.length)
      fail("枠の名前が重複しています", ["slots"]);
    const names = ["actor", "here"];
    for (const [i, slot] of slots.entries()) {
      const pairs = slot.from.some((x) => x.startsWith("$"));
      if (
        pairs &&
        (slot.from.length > 1 ||
          !slots.slice(0, i).some((s) => pairOf(slot) === s.name))
      )
        fail("対になる物の枠には、それより前の枠を1つだけ指定してください", [
          "slots",
          i,
          "from",
        ]);
      names.push(slot.name, ...(pairs ? [slot.name + ".place"] : []));
    }
    const { error } = LawEffects.safeParse(
      fillLaw(
        effects,
        Object.fromEntries(
          names.map((name, i) => [
            name,
            `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
          ]),
        ),
      ),
    );
    for (const { message, path } of locatedIssues(error?.issues ?? []))
      fail(message, ["effects", ...path]);
  });
export type ExtensionLaw = z.infer<typeof ExtensionLaw>;
const LawEffects = z.array(LawEffect);
function fillLaw(value: unknown, ids: Record<string, string>): unknown {
  if (typeof value === "string")
    return value.startsWith("$") ? (ids[value.slice(1)] ?? value) : value;
  if (Array.isArray(value)) return value.map((v) => fillLaw(v, ids));
  return value && typeof value === "object"
    ? Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, fillLaw(v, ids)]),
      )
    : value;
}
// 公開された変化の枠を、今回の本人・場所・選んだ相手のIDで埋める。
export const lawEffects = (
  law: ExtensionLaw,
  ids: Record<string, string>,
): LawEffect[] => LawEffects.parse(fillLaw(law.effects ?? [], ids));

const directOperations = BelongingOp.options.filter((op) =>
  ["locate", "move", "consume", "revoke"].includes(op.shape.type.value),
);
const SeriesPayment = z
  .strictObject({
    seriesId: id.describe("代価の系列ID"),
    label: text.describe("双方に示す代価の呼称"),
    from: id.describe("代価を払う人物。operationsのmoveで品を受け取る側"),
    to: id.describe("代価を受け取る人物。operationsのmoveで品を渡す側"),
    count,
    basis,
  })
  .describe(
    "対面交換の代価。品を渡す側と代価を払う側のどちらの本人も申請でき、もう一方の承認後に品と代価が同時に移る",
  );
export type SeriesPayment = z.infer<typeof SeriesPayment>;

const GenerationOperation = z.union(
  BelongingOp.options.filter((op) =>
    ["create", "learn", "grant"].includes(op.shape.type.value),
  ),
);
const craft = {
  revisions: z
    .array(z.strictObject({ id, text }))
    .optional()
    .describe("現在地の説明を変える場合の状態の関係IDと改訂後の全文"),
  method: text
    .optional()
    .describe("経験に残したい今回の工程。本文で試みる手段だけを短く書く"),
  aids: z
    .array(
      z.strictObject({
        id: id.describe("使い切る状態の関係ID、または使用後に変化が残る品のID"),
        when: z
          .enum(["used", "success"])
          .describe("使用時はused、成功時だけならsuccess"),
        text: text.optional().describe("品に残る変化。状態を終えるときは省く"),
      }),
    )
    .refine(uniqueIds, "同じ補助は一度だけ指定してください")
    .optional(),
  materials: materialList(
    material.extend({
      purpose: z
        .enum(["payment", "medium", "source"])
        .optional()
        .describe(
          "paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する",
        ),
      leaves: ItemUse.shape.leaves
        .nullable()
        .describe(
          "成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし",
        ),
    }),
  ),
  fumble: FumbleProposal.optional(),
};
export const CraftMaterials = craft.materials;
const craftIntent = z
  .enum(["craft", "supply"])
  .optional()
  .describe(
    "craftは通常製作。supplyは現在地からの取り分けが0 SPで成立するときだけ実行する。省略すると自動判定。品を作る操作だけの案に指定する",
  );
const validIntent = (
  intent: z.infer<typeof craftIntent>,
  operations?: BelongingOp[],
) => !intent || !!operations?.every((op) => op.type === "create");
const intentOnly = "intentは品を作る操作だけの案に指定してください";
// leaves:null は使い切りの提案。残品の扱いを委ねる省略と区別する。
export const hasCraftProposal = (
  plan: Pick<z.infer<typeof Generation>, keyof typeof craft> & {
    intent?: z.infer<typeof craftIntent>;
    operation?: BelongingOp | BelongingOp[] | undefined;
    operations?: BelongingOp[] | undefined;
  },
) =>
  (plan.operations ?? (plan.operation ? [plan.operation].flat() : [])).some(
    (op) =>
      op.type === "create" &&
      !!(op.use || op.summons || op.carrySlots !== undefined),
  ) ||
  !!(
    plan.intent ||
    plan.method ||
    plan.aids ||
    plan.fumble ||
    plan.revisions
  ) ||
  !!plan.materials?.some((m) => m.leaves !== undefined || m.purpose);
const Generation = z
  .strictObject({
    text,
    ...craft,
    intent: craftIntent,
    operation: z
      .union([GenerationOperation, z.array(GenerationOperation).min(1).max(5)])
      .describe(
        "この案で成立させる操作。分解して部品を取り出すなど、一つの行為で複数の物を作るときは配列に並べる。案ごとに一回だけ判定し、成功すると全部成立して材料も一度だけ減る",
      ),
  })
  .refine((p) => validIntent(p.intent, [p.operation].flat()), intentOnly);
// 案の操作を配列で読む。1件の指定と配列の指定を同じに扱う。
export const planOperations = (plan: z.infer<typeof Generation>) =>
  [plan.operation].flat();
const craftOperations = (ops: BelongingOp[]) =>
  ops.length <= 5 &&
  ops.every((op) => op.type === "create" || op.type === "learn");
const craftOnly =
  "製作や習得の変化案は、本人の製作・技能習得・個数増加に指定できます。多段の予約ではstagesに成果を書いてください";
const PlaceItemReference = z.strictObject({
  relationId: id.describe("現在地の説明を指す状態の関係ID"),
  text: text.describe("描写のどの物を何に使いたいか"),
  itemId: id.optional().describe("対応する現物がすでに分かる場合の物品ID"),
  quote: text
    .optional()
    .describe("初めて特定する物を区別できる現在の説明の連続した原文"),
  label: text.optional().describe("初めて特定する現物の呼称"),
  revision: text
    .optional()
    .describe("その物の記述だけを除く必要がある場合の改訂後の説明全文"),
});
const targetIds = z.union([id, z.array(id).min(1).max(5)]);
const stateTargetId = targetIds.describe(
  "状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する",
);
// 状態の申請の対象を配列で読む。1件の指定と配列の指定を同じに扱う。
export const stateTargets = (action: { targetId: string | string[] }) => [
  ...new Set([action.targetId].flat()),
];
// 対抗の相手。同じIDを並べた数が、その相手へ働きかける回数になる（ADR-171）。
const opposeTargetId = targetIds.describe(
  "対抗の相手。1回の行動で複数の相手に、または同じ相手に続けて働きかけるときは配列に並べる（合計5件まで）。同じIDを並べた数が、その相手へ働きかける回数になる。判定は1回で、並べた数が多いほど厳しくなる",
);
// 観察で読む記録の種類。説明、記載・中身・付いた状態、そこにある物と個数（ADR-221）。
export const ObservationRecord = z.enum(["description", "states", "items"]);
export type ObservationRecord = z.infer<typeof ObservationRecord>;

const remaining = z.strictObject({
  text,
  minutes: count
    .max(5256000)
    .nullable()
    .optional()
    .describe("持続時間（分）。自然終了しない場合はnull"),
  release: text.optional(),
  commandRestrictions: CommandRestrictions.optional(),
  while: ConditionExpression.optional(),
});
const changeForTarget = z.strictObject({
  targetId: id,
  states: z
    .array(remaining)
    .describe("対象に残る状態。何も残らないときは空配列"),
  endStateIds: z
    .array(id)
    .optional()
    .describe("その対象から消える状態の関係ID"),
});
const performed = text
  .max(240)
  .optional()
  .describe(
    "成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない",
  );
const oppositionProposal = {
  revisions: z.array(z.strictObject({ id, text })).optional(),
  performed,
  failed: text.max(240).optional(),
  anonymous: text.max(240).optional(),
  effects: z
    .array(
      changeForTarget.extend({
        damage: z
          .boolean()
          .optional()
          .describe(
            "相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる",
          ),
        separate: count.optional(),
        stays: z.boolean().optional(),
        placeId: id.optional(),
        placeName: text.optional(),
      }),
    )
    .optional(),
  aids: craft.aids,
  materials: craft.materials,
  fumble: craft.fumble,
};

export const WorldApplication = z.xor([
  z
    .strictObject({ type: z.literal("summon"), itemId: id })
    .describe("手持ちの召喚石を1個使い、現在地にサーバーNPCを呼び出す"),
  z.strictObject({
    type: z.literal("direct"),
    text,
    operations: z.array(z.union(directOperations)).nonempty(),
    payment: SeriesPayment.optional(),
    deferredUntil: z.iso.datetime().optional(),
    stealth: z.boolean().optional(),
    departAloneOnTimeout: z.boolean().optional(),
  }),
  z
    .strictObject({
      type: z.literal("generate"),
      plans: z.array(Generation).nonempty().max(5),
      ...reservation,
      reward: Reward.optional(),
      stages: ReservationStages.optional(),
      growth: z
        .literal(true)
        .optional()
        .describe(
          "多段の予約（ADR-190）。技能の習得か物品の製作の1案に付ける。案のtextに始める行為、操作に身に付く技能かできあがる品、stagesに2〜4段の要件と成果を書く。物を育てて品を得るときは、その物を対象にしたstateのgrowthを使う。waitMinutes・when・requirements・premisesとは一緒に指定できない",
        ),
    })
    .refine(matchesReservation, reservationOnly)
    .refine(
      (value) =>
        value.plans.every(
          (p) =>
            !hasCraftProposal(p) ||
            (!value.growth && craftOperations(planOperations(p))),
        ),
      craftOnly,
    )
    .refine((value) => {
      const kinds = new Set(
        value.plans.flatMap(planOperations).map((op) => op.type),
      );
      const reserved =
        value.waitMinutes !== undefined || !!value.when || !!value.requirements;
      const single =
        value.plans.length === 1 &&
        kinds.size === 1 &&
        (kinds.has("learn") || kinds.has("create"));
      if (value.reward && !value.growth) return false;
      // 多段の予約は、操作が1つだけの技能の習得か物品の製作の1案。
      if (value.growth)
        return (
          single &&
          !reserved &&
          !value.premises &&
          planOperations(value.plans[0]!).length === 1
        );
      // 後から成立させられるのは、物品の製作（時間だけ）か、技能の習得・発展（時間・条件・材料）の1案。
      return (
        (!reserved && !value.premises) ||
        (single &&
          (kinds.has("learn") ||
            (!value.when && !value.requirements && !value.premises)))
      );
    }, "waitMinutesは物品の製作か技能の習得の1案に、when・requirements・premisesは技能の習得の1案に指定してください。growthは、操作が1つの技能の習得か物品の製作の1案に、ほかの予約の項目を付けずに指定してください。rewardはgrowthと一緒に指定してください"),
  z.strictObject({
    type: z.literal("generate"),
    placeItem: PlaceItemReference,
  }),
  z.strictObject({ type: z.literal("rename"), targetId: id, name: text }),
  z.strictObject({
    type: z.literal("clarify"),
    targetId: id,
    text,
    basis: basis.optional(),
  }),
  z.strictObject({ type: z.literal("interpret"), targetId: id, text }),
  z.strictObject({
    type: z.literal("revise-memo"),
    targetId: id,
    text,
    deferredUntil: z.iso.datetime().optional(),
  }),
  z.strictObject({
    type: z.literal("increase-count"),
    itemId: id,
    count,
    text,
    ...craft,
  }),
  z
    .strictObject({
      type: z.literal("attach"),
      itemId: id,
      carrySlots: z
        .number()
        .int()
        .nonnegative()
        .safe()
        .optional()
        .describe(
          "この品で増える手持ち枠数の案。未確定のときだけ照合する。入れ物でない品は0",
        ),
    })
    .describe("本人が手に持つ着脱可能な物を、本人に身に付ける"),
  z.strictObject({ type: z.literal("detach"), stateId: id }),
  z.strictObject({
    type: z.literal("share-storage"),
    person: id,
    storage: id,
    basis,
  }),
  z
    .strictObject({
      type: z.literal("state"),
      targetId: stateTargetId,
      text,
      description: text,
      performed,
      effects: z.array(changeForTarget).optional(),
      stateId: id.optional(),
      materials,
      attachedItemId: id.optional(),
      minutes: count.optional(),
      affectsMovement: z.literal(true).optional(),
      commandRestrictions: CommandRestrictions.optional(),
      feature: z.literal("vehicle").optional(),
      ...reservation,
      reward: Reward.optional(),
      stages: ReservationStages.optional(),
      growth: z
        .literal(true)
        .optional()
        .describe(
          "多段の予約（ADR-190）。対象を1つ（物、場所、本人、他の登録済みの人物）指定し、textに始める行為、descriptionに育った先の望み、stagesに2〜4段の要件と成果を書く。Jevが照合した行動は誰の申請でも成功時に数える。profileを付けると、望みをプロフィールの項目として育てる。他の人物を対象にすると、その人物が受領で承認したときに予約になる。1つの対象に3件まで。waitMinutes・when・requirements・premises・stateId・minutes・付着・乗り物とは一緒に指定できない",
        ),
      profile: z
        .literal(true)
        .optional()
        .describe(
          "成立した状態を対象の人物のプロフィールの項目として記録する。waitMinutes・when・requirementsのどれかを付けた申請に指定する。他の人物を対象にすると、その人物が受領で承認したときに予約になる。stateIdにプロフィールの項目を指定した置き換えは、指定しなくてもプロフィールとして記録する。1人8件まで",
        ),
    })
    .refine(matchesReservation, reservationOnly)
    .refine(
      (value) =>
        typeof value.targetId === "string" ||
        !(value.stateId || value.attachedItemId || value.feature),
      "状態の置き換え・付着・乗り物は対象を1つだけ指定してください",
    )
    .refine(
      (value) =>
        (value.waitMinutes === undefined &&
          !value.when &&
          !value.requirements) ||
        !(value.attachedItemId || value.feature),
      "後から成立する状態は、付着・乗り物ではない状態に指定してください",
    )
    .refine(
      (value) =>
        !value.profile ||
        ((value.waitMinutes !== undefined ||
          !!value.when ||
          !!value.requirements ||
          !!value.growth) &&
          typeof value.targetId === "string" &&
          !value.minutes &&
          !value.affectsMovement &&
          !value.commandRestrictions),
      "プロフィールの項目は、人物を1人対象に、waitMinutes・when・requirements・growthのどれかを付けて申請してください。minutes・affectsMovement・commandRestrictionsは指定できません",
    )
    .refine(
      (value) =>
        !value.premises ||
        value.waitMinutes !== undefined ||
        !!value.when ||
        !!value.requirements,
      "前提はwaitMinutes・when・requirementsのどれかと一緒に指定してください",
    )
    .refine(
      (value) =>
        !value.growth ||
        (typeof value.targetId === "string" &&
          value.waitMinutes === undefined &&
          !value.when &&
          !value.requirements &&
          !value.premises &&
          !value.stateId &&
          !value.minutes &&
          !value.effects &&
          !value.performed &&
          !value.attachedItemId &&
          !value.feature),
      "多段の予約は、対象を1つだけ指定し、waitMinutes・when・requirements・premises・stateId・minutes・effects・performed・付着・乗り物を付けずに申請してください",
    )
    .refine(
      (value) => !value.reward || !!value.growth,
      "rewardはgrowthと一緒に指定してください",
    ),
  z.strictObject({
    type: z.literal("state"),
    operation: z.literal("end"),
    targetId: stateTargetId,
    text,
    endStateIds: z.array(id).nonempty(),
    description: text.optional(),
  }),
  z.strictObject({
    type: z.literal("record-observation"),
    observationId: id,
    participants: z.array(id).optional(),
  }),
  z
    .strictObject({
      type: z.literal("oppose"),
      text,
      targetId: opposeTargetId,
      description: text,
      ...oppositionProposal,
      replacesStateId: id.optional(),
    })
    .refine(
      (value) => typeof value.targetId === "string" || !value.replacesStateId,
      "状態の置き換えは対象を1つだけ指定してください",
    ),
  z
    .strictObject({
      type: z.literal("law"),
      text,
      picks: z.record(z.string(), id).describe("法則の枠の名前と、選んだID"),
      free: z
        .literal(true)
        .optional()
        .describe("法則がfreeのときに付ける。SPを使わず抽選もしない"),
    })
    .describe("変化を持つ法則を使う。lawテンプレートで法則と枠の相手を選ぶ"),
  z.strictObject({
    type: z.literal("remove-place-item"),
    revisions: oppositionProposal.revisions,
    text,
    placeId: id,
    itemId: id,
    count: count.optional().describe("減らす個数。省くと全部"),
  }),
  z.strictObject({
    type: z.literal("seize"),
    text,
    ...oppositionProposal,
    operation: z.strictObject({
      type: z.literal("move"),
      item: id,
      from: id,
      to: id,
      count: part,
      basis,
    }),
    stealth: z.boolean().optional(),
  }),
]);
export type WorldApplication = z.infer<typeof WorldApplication>;

// 選択肢のどれにも合わない入力は、種別の合う選択肢の指摘に置き換え、入力の中の場所を示す。
// どの種別にも合わなければ、選べる種別を並べる。
export function locatedIssues(
  issues: readonly z.core.$ZodIssue[],
  prefix: PropertyKey[] = [],
): z.core.$ZodIssue[] {
  return issues.flatMap((issue): z.core.$ZodIssue[] => {
    const path = [...prefix, ...issue.path];
    if (issue.code !== "invalid_union" || !issue.errors.length)
      return [{ ...issue, path }];
    const kinds = (i: z.core.$ZodIssue): unknown[] =>
      i.path.length !== path.length + 1
        ? []
        : i.code === "invalid_value"
          ? i.values
          : i.code === "custom"
            ? (i.params?.kinds ?? [])
            : [];
    const options = issue.errors.map((option) => locatedIssues(option, path));
    const matched = options.filter((o) => !o.some((i) => kinds(i).length));
    if (matched.length)
      return matched.reduce((x, y) => (y.length < x.length ? y : x));
    const mismatches = options.flat().filter((i) => kinds(i).length);
    const values = [...new Set(mismatches.flatMap(kinds))];
    return [
      {
        code: "custom",
        path: mismatches[0]!.path,
        message: "次のどれかを指定してください: " + values.join(", "),
        params: { kinds: values },
      },
    ];
  });
}

export function applicationSp(action: WorldApplication): number {
  if (
    action.type === "direct" ||
    action.type === "summon" ||
    action.type === "attach" ||
    action.type === "detach" ||
    action.type === "share-storage" ||
    action.type === "remove-place-item" ||
    action.type === "clarify" ||
    action.type === "interpret" ||
    action.type === "record-observation" ||
    action.type === "revise-memo" ||
    (action.type === "law" && action.free)
  )
    return 0;
  if (action.type === "generate")
    return "placeItem" in action ? 0 : action.plans.length;
  return 1;
}
const Surroundings = z.strictObject({
  kind: z.literal("surroundings"),
  vehicleAfter: id.optional(),
  passengerAfter: id.optional(),
});
const Self = z.strictObject({ kind: z.literal("self") });
const Subject = z.strictObject({
  kind: z.literal("subject"),
  targetId: z.uuid(),
});
export const PlaySearch = z.discriminatedUnion("kind", [
  Surroundings,
  Self,
  // targetId か text を付けると、その相手と交わしたメモ、text に近いメモ、新しいメモだけを返す（ADR-205）。
  z.strictObject({
    kind: z.literal("memos"),
    targetId: z.uuid().optional(),
    text: z.string().trim().min(1).optional(),
  }),
  z
    .object({
      kind: z.literal("history"),
      targetId: z.uuid().optional(),
      before: id.optional(),
    })
    .strict(),
  Subject,
]);
const ObservationQuery = z.discriminatedUnion("kind", [
  Surroundings,
  Self,
  Subject,
  z.strictObject({ kind: z.literal("seek") }),
]);
const dependencies = z.array(
  z
    .object({ key: z.string(), version: z.number().int().nonnegative().safe() })
    .strict(),
);
const Effect = z
  .object({
    ...oppositionProposal,
    targetId: targetIds.describe(
      "その場の存在、または同席している出現個体のID。複数に働きかけるときは配列",
    ),
    state: text.describe("後から対象を調べて観察できる状態"),
    replacesStateId: id
      .optional()
      .describe("同じ性質について置き換える既存状態のID"),
  })
  .strict();
export const NpcAction = z
  .object({ text, effect: Effect.optional(), departs: z.boolean().optional() })
  .strict();
const BlueprintMode = z.enum(["build", "open", "build-and-open", "craft"]);
// 受け取り枠は拠点の条件（BasePolicy.pickup）で決める（ADR-143）。
export const InstallationPolicy = z
  .object({ relocatable: z.boolean() })
  .strict();
export const BlueprintPublication = z
  .object({
    mode: BlueprintMode,
    name: text,
    version: z.number().int().positive(),
    authorId: id,
  })
  .strict();
const BlueprintMaterial = z
  .object({
    label: text,
    count,
    usage: z.enum(["consume", "tool"]),
  })
  .strict();
export const BlueprintDraft = BlueprintPublication.extend({
  installation: InstallationPolicy.optional().describe(
    "製作した物を保管先として設置する。受け取り枠は設置後に管理者が base-configure で決める",
  ),
  instructions: text.describe("プレイヤーに示す使い方と、完成後にできること"),
  materials: z
    .array(BlueprintMaterial)
    .nonempty()
    .optional()
    .describe("建築・製作に必要な消費材と道具。開店のみの場合は省く"),
  testerIds: z
    .array(id)
    .optional()
    .describe("原案者と一緒に下書きを試せる人物"),
})
  .refine(
    (template) =>
      (template.mode === "open") === (template.materials === undefined),
    "建築・製作のテンプレートに材料を指定してください",
  )
  .refine(
    (template) => !template.installation || template.mode === "craft",
    "物品の設置は製作テンプレートで指定してください",
  );
export const BlueprintProposal = z
  .object({
    templateId: id,
    placeId: id,
    keeperId: id,
    description: text,
    storageLimitSlots: count
      .optional()
      .describe(
        "建屋か保管先を設置する設計図で、規模と用途に見合う希望の保管枠数",
      ),
    product: z
      .object({
        label: text
          .optional()
          .describe("完成品の名前。labelSourceId を指定するときは省く"),
        labelSourceId: id
          .optional()
          .describe(
            "完成時に名前を1件引く固定表を持つ対象。自分が管理し、候補が物品だけで代価のない公開済みの表に限る",
          ),
        drawSourceId: id
          .optional()
          .describe(
            "完成品に同じ抽選を付ける元の対象。自分が管理する公開済みの固定表に限る",
          ),
      })
      .strict()
      .refine(
        (product) => !product.label !== !product.labelSourceId,
        "完成品の名前か、名前を引く固定表のどちらか一方を指定してください",
      )
      .optional(),
    building: z
      .object({
        label: text,
        materials: z.array(BlueprintMaterial).nonempty().optional(),
      })
      .strict()
      .optional(),
    shop: z
      .object({
        stock: z
          .array(
            ExchangeTerms.omit({ storageId: true }).extend({
              stockCount: count,
            }),
          )
          .nonempty(),
      })
      .strict()
      .optional(),
  })
  .strict();
const BlueprintActions = [
  z
    .object({
      ...request,
      command: z.literal("blueprint-templates"),
      after: id.optional(),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("blueprint-propose"),
      plan: BlueprintProposal,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("blueprint-list"),
      after: id.optional(),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("blueprint-show"),
      questId: id,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("blueprint-consent"),
      questId: id,
    })
    .strict(),
  z
    .object({ ...request, command: z.literal("blueprint-start"), questId: id })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("provide"),
      reservationId: id.describe("材料を集めている予約（設計図の段階か状態）"),
      requirement: z.number().int().nonnegative(),
      itemId: id,
      count,
    })
    .strict(),
  z
    .object({ ...request, command: z.literal("blueprint-cancel"), questId: id })
    .strict(),
] as const;
export type BlueprintAction = z.infer<(typeof BlueprintActions)[number]>;
const storage = { ...request, storageId: id };
const StorageActions = [
  z
    .object({
      ...request,
      command: z.literal("storage-list"),
      after: id.optional(),
    })
    .strict(),
  z
    .object({
      ...storage,
      command: z.literal("storage-post"),
      itemId: id.describe(
        "保管先の中の品（登録者だけ）か、手元の品（保管先へ移して預ける）",
      ),
      allocations: z
        .array(z.object({ count, recipientId: id.optional() }).strict())
        .nonempty(),
    })
    .strict(),
  z
    .object({
      ...storage,
      command: z.literal("storage-offers"),
      after: id.optional(),
    })
    .strict(),
  z
    .object({
      ...storage,
      command: z.literal("storage-claim"),
      allocationId: id,
      count,
    })
    .strict(),
  z
    .object({
      ...storage,
      command: z.literal("storage-withdraw"),
      allocationId: id,
    })
    .strict(),
  z
    .object({
      ...storage,
      command: z.literal("storage-history"),
      after: id.optional(),
    })
    .strict(),
  z
    .object({ ...storage, command: z.literal("storage-relocate"), placeId: id })
    .strict(),
] as const;
export type StorageAction = z.infer<(typeof StorageActions)[number]>;
export const PlayCommand = z.discriminatedUnion("command", [
  ...DrawTableActions,
  ...StorageActions,
  ...BlueprintActions,
  z.object({ ...request, command: z.literal("home-set") }).strict(),
  z
    .object({
      ...request,
      command: z.literal("base-configure"),
      placeId: id.describe("本人が保管先に登録した場所か、設置した家具"),
      access: z
        .enum(["open", "invited"])
        .optional()
        .describe(
          "openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる",
        ),
      capacity: count
        .max(100)
        .nullable()
        .optional()
        .describe("この場所に直接いられる人数。nullで上限をなくす。場所だけ"),
      fee: z
        .strictObject({
          itemId: id.describe("入場料にする系列品。本人の手持ちから選ぶ"),
          count,
          keep: z
            .boolean()
            .optional()
            .describe("trueなら、持っていれば入れて、品は引かない"),
        })
        .nullable()
        .optional()
        .describe(
          "外から入るたびに払わせる系列品と個数。nullでなくす。場所だけ",
        ),
      pickup: PickupKinds.optional().describe(
        "登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる。空にすると預けられない",
      ),
      consume: z
        .boolean()
        .optional()
        .describe(
          "trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える。持ち出しはできない。場所だけ",
        ),
      allow: z
        .array(id)
        .max(32)
        .optional()
        .describe("入れて、預けられる人物の一覧。指定すると置き換わる"),
      ban: z
        .array(id)
        .max(32)
        .optional()
        .describe("出入りと預け入れを禁じる人物の一覧。指定すると置き換わる"),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("vehicle-request-control"),
      vehicleId: id,
      oppose: z.boolean().optional(),
      applicationId: id.optional(),
    })
    .strict(),
  z
    .object({ ...request, command: z.literal("vehicle-board"), vehicleId: id })
    .strict(),
  z
    .object({ ...request, command: z.literal("vehicle-leave"), vehicleId: id })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("vehicle-travel"),
      vehicleId: id,
      destinationId: id,
    })
    .strict(),
  NpcAction.extend({ ...request, command: z.literal("npc-action"), npcId: id }),
  z
    .object({
      ...request,
      command: z.literal("start"),
      reservationId: id.optional().describe("掲示板で受注する依頼のID"),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("draw-configure"),
      targetId: id,
      description: text.describe("この抽選器から繰り返し得られる結果の範囲"),
      candidates: DrawCandidates.optional(),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("draw"),
      targetId: id,
      versionId: id.optional(),
      paymentItemId: id.optional(),
      text: text.optional().describe("同席者に伝える行動の描写"),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("search"),
      // 旧版のCLIが送るbelongingsは受け付けて、本人検索へ誘導する。
      query: z.union([
        PlaySearch,
        z
          .object({ kind: z.literal("belongings") })
          .strict()
          .describe("廃止。持ち物・保管先・技能はselfに含まれる"),
      ]),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("contact"),
      targetId: z.uuid(),
      // 手番を待たずに声をかけられるよう、合流の記録と一緒に届ける（ADR-188）。
      text: text
        .optional()
        .describe("合流先の同席者へ、合流と同時に届けるコメント"),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.enum(["team-invite", "team-follow"]),
      targetId: id,
    })
    .strict(),
  z
    .object({ ...request, command: z.literal("team-join"), teamId: id })
    .strict(),
  z
    .object({
      ...request,
      command: z.enum(["team-status", "team-leave", "team-stay"]),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("companion-request"),
      targetId: id,
      text,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.enum([
        "companion-follow",
        "companion-wait",
        "companion-return",
        "companion-dismiss",
      ]),
      targetId: id,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.enum(["companion-move", "companion-home"]),
      targetId: id,
      placeId: id,
    })
    .strict(),
  z.object({ ...request, command: z.literal("companion-status") }).strict(),
  z
    .object({
      ...request,
      command: z.literal("say"),
      text,
      mode: z.enum(["voice", "nonverbal"]).optional(),
      // 呼び名は人物の名前、descriptionは人物像としてプロフィールに出る。文字列だけなら呼び名とみなす。
      instantNpcs: z.array(InstantNpcProposal).default([]),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("update"),
      text,
      ...craft,
      intent: craftIntent,
      stealth: z.boolean().optional(),
      operations: z.array(BelongingOp).min(1).optional(),
      changes: Change.optional(),
      resolvedState: z.boolean().optional(),
      deferredUntil: z.iso.datetime().optional(),
      departAloneOnTimeout: z
        .boolean()
        .optional()
        .describe(
          "同行者の承認がなく、未回答のまま期限に達したら単独で出発する",
        ),
      ...reservation,
      dependencies,
    })
    .strict()
    .refine(matchesReservation, reservationOnly)
    .refine(
      (v) => !!v.operations !== !!v.changes,
      "operationsかchangesの一方を指定してください",
    )
    .refine((v) => validIntent(v.intent, v.operations), intentOnly)
    .refine((v) => {
      if (!hasCraftProposal(v)) return true;
      const op = v.operations?.length === 1 ? v.operations[0] : undefined;
      const increase =
        op?.type === "update" &&
        op.count !== undefined &&
        !op.text &&
        !op.basis;
      return (
        (increase
          ? !v.waitMinutes && !v.when && !v.requirements && !v.premises
          : v.operations && craftOperations(v.operations)) &&
        !v.deferredUntil &&
        !v.resolvedState &&
        !v.stealth &&
        !v.departAloneOnTimeout
      );
    }, craftOnly),
  z
    .object({
      ...request,
      command: z.literal("memo"),
      text,
      participants: z.array(z.uuid()).default([]),
      deferredUntil: z.iso.datetime().optional(),
      dependencies,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("rename"),
      targetId: id,
      name: z.string().trim().min(1),
      descriptionOnly: z.literal(true).optional(),
      basis: basis.optional(),
      dependencies,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("promote-npc"),
      sourceRequestId: z.uuid(),
      npcIndex: z.number().int().nonnegative(),
      description: text,
      profile: PromotionProposal.optional(),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("create"),
      text,
      materials,
      changes: Change,
      dependencies,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("create-batch"),
      proposals: z
        .array(
          z.union([
            z.object({ text, materials, changes: Change }).strict(),
            z
              .strictObject({
                text,
                ...craft,
                intent: craftIntent,
                operations: z.array(BelongingOp).min(1),
              })
              .refine((v) => validIntent(v.intent, v.operations), intentOnly)
              .refine(
                (p) => !hasCraftProposal(p) || craftOperations(p.operations),
                craftOnly,
              ),
          ]),
        )
        .min(1)
        .max(5),
      dependencies,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("explore"),
      ...selectedLaw,
      text: text.describe("新しい場所の様子と、接続元からの行き方"),
      geography: z
        .strictObject({
          route: text.describe("出発地点から新しい場所へ通じる道の描写"),
          description: text.describe("到着地点で初めて見える様子"),
          exit: text.optional().describe("toId へ続く道を提案する場合の描写"),
          partOf: z.boolean().optional().describe("接続元に含まれる場所か"),
          series: text.optional().describe("所属する地域の系統名"),
          links: z
            .array(z.strictObject({ targetId: id, text }))
            .optional()
            .describe("隣接する既知の場所へ通じる近道と、その道の描写"),
          passage: z
            .strictObject({
              requires: text
                .max(200)
                .describe("通るのに要る手段。例: 空を飛べること"),
              meansId: id.describe(
                "その条件を満たす、本人の技能・状態・品か、同じ場所にある乗り物のID",
              ),
            })
            .optional()
            .describe(
              "特別な手段がなければ着けない場所の、通行の条件。入る人が条件を満たすときだけ通れ、戻りは条件なしで通れる",
            ),
        })
        .optional(),
      label: text.describe("新しい場所の呼び名"),
      fromId: z
        .uuid()
        .describe(
          "接続元の場所。本人の現在の所在地にある場所。探索でつながる先は戻り道を含めて各場所12か所まで",
        ),
      toId: z
        .uuid()
        .optional()
        .describe(
          "新しい場所の先で道がつながる既存の場所。既に12か所以上とつながる場所は指定できない。行き止まりの奥から先へ進むときは、行き止まりの外の場所を指定する",
        ),
      dependencies,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("oppose"),
      text,
      ...oppositionProposal,
      stealth: z.boolean().optional(),
      operations: z.array(BelongingOp).min(1).optional(),
      changes: Change.optional(),
      effect: Effect.optional().describe(
        "同席している出現個体への作用。targetIdに個体のIDを指定する",
      ),
      dependencies,
    })
    .strict()
    .refine(
      (v) => [v.operations, v.changes, v.effect].filter(Boolean).length === 1,
      "operations・changes・effectのどれか一つを指定してください",
    ),
  z
    .object({
      ...request,
      command: z.literal("receive"),
      applicationId: z.uuid(),
      accept: z.boolean(),
    })
    .strict(),
  z.object({ ...request, command: z.literal("comment"), text }).strict(),
  z.object({ ...request, command: z.literal("applications") }).strict(),
  z
    .object({
      ...request,
      command: z.literal("withdraw"),
      applicationId: id.optional(),
      contributionId: id
        .optional()
        .describe("provideで取り置いた本人の品の取り置きID"),
      reservationId: id
        .optional()
        .describe(
          "辞退する掲示板の依頼または取り下げる予約のID（pendingStatesのreservationId）。予約を立てた本人か、予約の対象の人物が指定できる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る",
        ),
    })
    .strict()
    .refine(
      (v) =>
        [v.applicationId, v.contributionId, v.reservationId].filter(Boolean)
          .length === 1,
      "applicationId・contributionId・reservationIdのどれか1つを指定してください",
    ),
  ExchangeTerms.extend({ ...request, command: z.literal("offer") }),
  ConversationOffer.extend({
    ...request,
    command: z.literal("offer-exchange"),
  }),
  z.strictObject({
    ...request,
    command: z.literal("demand"),
    ...selectedLaw,
    targetId: id,
    text,
    terms: z.discriminatedUnion("kind", [
      z
        .strictObject({
          kind: z.literal("trade"),
          itemLabel: text,
          count,
          paymentLabel: text,
          paymentCount: count
            .optional()
            .describe(
              "会話で照合する代価の総数。売買の向きにかかわらず、申請時に指定する",
            ),
          buy: z.boolean(),
          offerRecordId: z
            .string()
            .regex(/^\d{1,18}$/)
            .optional(),
        })
        .refine((trade) => !trade.buy || trade.paymentCount !== undefined),
      z.strictObject({
        kind: z.literal("work"),
        purpose: text,
        terms: text.optional(),
        completion: text,
        proof: NpcTaskProof.optional(),
        orderTaskId: id.optional(),
      }),
      z.strictObject({
        kind: z.literal("action"),
        action: text,
      }),
    ]),
  }),
  z
    .object({
      ...request,
      command: z.literal("exchange"),
      offerId: id,
      paymentItemId: id,
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.literal("end-turn"),
      // 次に手番を回す同席者。省略すると手番順の次の同席者に回る。
      to: id.optional(),
    })
    .strict(),
  z
    .object({
      ...request,
      command: z.enum(["leave", "finish"]),
      text: text
        .optional()
        .describe("残る同席者へ、退出と同時に届けるコメント"),
    })
    .strict(),
]);
export const ApplyCommand = z
  .strictObject({
    ...request,
    command: z.literal("apply"),
    ...selectedLaw,
    action: WorldApplication,
    advances: z
      .strictObject({
        reservationId: id,
        requirement: z.number().int().nonnegative(),
      })
      .optional()
      .describe(
        "予約のID（pendingStatesのreservationId）と要件の番号（index）で、進める要件を1件に絞る。指定しなければ、Jevが行動に最も合うと判断した1件が対象。同点なら候補順で選ぶ。要件に合う行動がダイス判定に成功したときだけ1回と数える。数えたかどうかと理由はadvanced.messageに出る。状態、1案の製作・習得・取り寄せに指定でき、when・requirementsを付けた申請には指定できない",
      ),
    expectedSp: z.number().int().nonnegative(),
    dependencies,
  })
  .refine(
    ({ action, advances }) =>
      !advances ||
      action.type !== "increase-count" ||
      !hasCraftProposal(action),
    craftOnly,
  );
export const PlayerPlayCommand = z.discriminatedUnion("command", [
  ApplyCommand,
  z
    .strictObject({
      ...request,
      command: z.literal("observe"),
      targetId: id.optional(),
      text: text.optional(),
      record: ObservationRecord.optional().describe(
        "読む記録の種類。省くと、対象にある記録をすべて読む",
      ),
      query: ObservationQuery.optional(),
      dependencies,
    })
    .refine(
      ({ query, targetId, text, record }) =>
        query
          ? targetId === undefined && record === undefined && text === undefined
          : targetId !== undefined && text !== undefined,
      "観察の対象と調べ方、または観察の種類を指定してください",
    ),
  ...PlayCommand.options.filter(
    (option) =>
      !["update", "create", "create-batch", "oppose", "rename"].some(
        (command) => option.shape.command.safeParse(command).success,
      ),
  ),
]);
// 選択肢の本文はサーバーで組み立てる。プレイヤーが送り返すのは選んだ値と版だけ。
export function requiredTemplate(
  input: z.infer<typeof PlayerPlayCommand>,
): string | undefined {
  switch (input.command) {
    case "apply": {
      const a = input.action;
      switch (a.type) {
        case "direct":
          if (a.operations.some((op) => op.type === "consume" && !op.discard))
            return "consume";
          if (a.operations.some((op) => op.type === "locate"))
            return a.operations.length > 1 &&
              a.operations.every(
                (op) => op.type === "locate" && op.aboutIds.length === 1,
              )
              ? "direct"
              : "travel";
          return a.payment ? "direct" : undefined;
        case "generate":
          return "plans" in a &&
            a.plans.some((p) =>
              planOperations(p).some((op) => op.type === "learn"),
            )
            ? "learn"
            : "craft";
        case "state":
          return "operation" in a ? "end" : "state";
        case "rename":
        case "clarify":
        case "seize":
        case "oppose":
        case "increase-count":
        case "attach":
        case "remove-place-item":
        case "law":
          return a.type;
      }
      return;
    }
    case "say":
      return input.instantNpcs.length ? "appear" : undefined;
    case "observe":
      return input.query
        ? input.query.kind === "seek"
          ? "direct"
          : undefined
        : "observe";
    case "demand":
    case "explore":
    case "companion-request":
    case "draw-configure":
    case "npc-action":
    case "promote-npc":
      return input.command;
    case "draw-table-publish":
    case "exchange":
    case "blueprint-start":
    case "provide":
    case "vehicle-request-control":
    case "draw":
    case "vehicle-travel":
    case "receive":
      return "direct";
  }
}
const evidenceKind = z.enum(["item", "state", "skill", "experience", "record"]);
export const EvidenceEdit = z.strictObject({
  requestId: id,
  id,
  sourceVersion: text,
  tags: z.array(text).optional(),
  category: text.nullable().optional(),
  bookmarked: z.boolean().optional(),
  summary: text.optional(),
});
export type EvidenceEdit = z.infer<typeof EvidenceEdit>;
export const PlaySelection = z.strictObject({
  requestId: id,
  template: text,
  picks: z.record(z.string(), text),
  evidence: z.array(id),
  research: z
    .strictObject({
      query: text.optional(),
      kind: evidenceKind.optional(),
      category: text.optional(),
      tag: text.optional(),
      bookmarked: z.boolean().optional(),
      relatedTo: id.optional(),
      after: id.optional(),
    })
    .optional(),
  direct: PlayerPlayCommand.optional(),
  terms: z.boolean().optional(),
});
export type PlaySelection = z.infer<typeof PlaySelection>;
export const ChooseCommand = PlaySelection.omit({ research: true }).extend({
  command: z.literal("choose"),
  revision: text,
});
export type ChooseCommand = z.infer<typeof ChooseCommand>;
export const PlayQuote = z.strictObject({
  expectedSp: z
    .number()
    .int()
    .nonnegative()
    .describe("この申請で消費するSPの上限"),
  chargeWhen: z.enum(["never", "new-roll", "review-saved", "draw-saved"]),
  versionId: id.optional().describe("抽選器の公開版"),
  provision: z
    .strictObject({
      maxCount: z.number().int().nonnegative(),
      remaining: z.number().int().nonnegative().optional(),
      totalCount: z.number().int().nonnegative().optional(),
      reservedCount: z.number().int().nonnegative().optional(),
      heldBy: id.optional(),
      reason: z
        .strictObject({ code: z.string(), message: z.string() })
        .optional(),
      completionBlock: z
        .strictObject({ code: z.string(), message: z.string() })
        .optional(),
    })
    .optional()
    .describe("provideで、その品から今出せる数と出せない理由"),
  stateDuration: z
    .strictObject({
      minutes: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("指定した分数。この長さが期限になる"),
      message: z.string(),
    })
    .optional()
    .describe("stateで付く状態の期限の目安"),
});
export type PlayQuote = z.infer<typeof PlayQuote>;
const choiceOption = z.object({
  id: text,
  label: text,
  detail: z.string().optional(),
});
export const EvidenceOption = choiceOption.extend({
  kind: evidenceKind.optional(),
  sourceVersion: text.optional(),
  tags: z.array(text).optional(),
  category: text.optional(),
  bookmarked: z.boolean().optional(),
  summarizableText: text.optional(),
  cost: z
    .object({ usedBytes: z.number(), materialBytes: z.number() })
    .optional(),
  reason: text.optional(),
  required: z.boolean().optional(),
});
export type EvidenceOption = z.infer<typeof EvidenceOption>;
// 実演だけが欠けた一覧を読めると示す合図。ない要求には、そろった一覧か取得エラーだけを返す（ADR-246）。
// skip は、先のページで取得に失敗した後、残りのページで実演を待たないときに使う。
export const ExperienceQuery = z.object({
  experiences: z.enum(["partial", "skip"]).optional(),
});
export type ExperienceQuery = z.infer<typeof ExperienceQuery>;
export const experienceGuide =
  "自分が行い、今も確定記録を読める実演を選べます。";
// 実演を取得できなかった印。件数やIDは示さず、0件とも区別する。
const experienceState = z.literal("unavailable").optional();
export const BookQuery = ExperienceQuery.extend({
  query: text.optional(),
  relatedTo: id.optional(),
  after: id.optional(),
});
export type BookQuery = z.infer<typeof BookQuery>;
export const BookPage = z.object({
  items: z.array(EvidenceOption),
  next: id.optional(),
  experienceState,
});

export const SelectionPreview = PlayQuote.partial().extend({
  fields: z.array(
    z.object({
      slot: text,
      label: text,
      optional: z.boolean(),
      input: z.literal("text").optional(),
      options: z.array(choiceOption),
    }),
  ),
  evidence: z.array(EvidenceOption),
  nextEvidence: id.optional(),
  experienceState,
  // 必須の項目を選び終え、容量に収まっている。記録との照合は送信後に行う。
  ready: z.boolean(),
  // 送信すると起きること。照合の時点、まだ照合していない素材の条件、規則で止まると分かっている理由。
  notes: z.array(z.string()).optional(),
  summary: z.string().optional(),
  revision: text.optional(),
  usedBytes: z.number(),
  limitBytes: z.number(),
  materialBytes: z.number(),
  materialLimitBytes: z.number(),
});
export type SelectionPreview = z.infer<typeof SelectionPreview>;

// GMが見込んだ続く時間を、長さの順を保って6時間までの期限へ縮める（ADR-147）。
export const gmStateMinutes = (minutes: number) =>
  Math.ceil((360 * minutes) / (minutes + 360));
export const durationText = (minutes: number) =>
  [
    [Math.floor(minutes / 1440), "日"],
    [Math.floor((minutes % 1440) / 60), "時間"],
    [minutes % 60, "分"],
  ]
    .flatMap(([value, unit]) => (value ? [`${value}${unit}`] : []))
    .join("") || "0分";

// 状態の申請で付く期限の目安。人物か場所かは申請からは分からないので、両方を書く（#1131）。
export function stateDuration(
  action: Extract<z.infer<typeof WorldApplication>, { type: "state" }>,
): Pick<PlayQuote, "stateDuration"> {
  if ("operation" in action || action.profile || action.growth) return {};
  if (action.effects && action.effects.every((e) => !e.states.length))
    return {};
  const treated =
    action.stateId || action.effects?.some((e) => e.endStateIds?.length)
      ? "人物の状態の手当てでは、手当て前の状態に期限があれば、その残り時間の半分までになる。"
      : "";
  return {
    stateDuration: action.minutes
      ? {
          minutes: action.minutes,
          message: `指定した${durationText(action.minutes)}が期限になる。${treated}`,
        }
      : {
          message: `期限を指定していないため、本文に時間を書いても自動では終わらない。${treated}`,
        },
  };
}

export function playQuote(
  input: z.infer<typeof PlayerPlayCommand>,
  draw?: { sp: number; versionId?: string },
): PlayQuote {
  switch (input.command) {
    case "demand":
      return { expectedSp: 1, chargeWhen: "new-roll" };
    case "apply": {
      const a = input.action;
      const expectedSp =
        a.type === "generate" && "plans" in a
          ? a.plans.filter((p) => p.intent !== "supply").length
          : applicationSp(a);
      return {
        expectedSp,
        chargeWhen:
          expectedSp === 0
            ? "never"
            : input.action.type === "rename"
              ? "review-saved"
              : "new-roll",
        ...(input.action.type === "state" && stateDuration(input.action)),
      };
    }
    case "draw": {
      const expectedSp = draw?.sp ?? 1;
      return {
        expectedSp,
        chargeWhen: expectedSp ? "draw-saved" : "never",
        ...(draw?.versionId ? { versionId: draw.versionId } : {}),
      };
    }
    case "blueprint-start":
      return { expectedSp: 1, chargeWhen: "review-saved" };
    case "explore":
      return { expectedSp: 1, chargeWhen: "new-roll" };
    case "say":
      if (input.instantNpcs.length)
        return { expectedSp: 1, chargeWhen: "new-roll" };
      break;
    case "npc-action":
      if (input.effect) return { expectedSp: 1, chargeWhen: "new-roll" };
      break;
    case "vehicle-request-control":
      if (input.oppose) return { expectedSp: 1, chargeWhen: "new-roll" };
      break;
  }
  return { expectedSp: 0, chargeWhen: "never" };
}
export const FriendCommand = z.union([
  z
    .object({ ...request, action: z.enum(["propose", "remove"]), targetId: id })
    .strict(),
  z
    .object({
      ...request,
      action: z.enum(["accept", "decline", "withdraw"]),
      offerId: id,
    })
    .strict(),
  // 同じ場所の別セッションにいるフレンドへ、場を離れずに通知で届ける（ADR-186）。
  z
    .object({
      ...request,
      action: z.literal("message"),
      targetId: id,
      text: z.string().trim().min(1).max(500),
      join: z
        .boolean()
        .optional()
        .describe("合流の申し出として、応じ方の案内を添える"),
    })
    .strict(),
]);
export const FriendResult = z.object({
  offerId: id.describe("提案ID。伝言では相手に届いた通知のID"),
  proposerId: id,
  recipientId: id,
  state: z.enum([
    "pending",
    "accepted",
    "declined",
    "withdrawn",
    "removed",
    "sent",
  ]),
});
// 伝言を今送れるかだけを返し、送れない理由は区別しない（ADR-186）。
export const FriendAvailability = z.object({ available: z.boolean() }).strict();
export const NpcBaseListCommand = z.strictObject({
  ...request,
  action: z.enum(["add", "remove"]),
  targetId: id,
});
export const NpcBaseListResult = z.strictObject({
  targetId: id,
  state: z.enum(["added", "removed"]),
});
export const NpcBaseList = z.strictObject({
  items: z.array(
    z.strictObject({
      targetId: id,
      name: z.string().nullable(),
      location: z
        .strictObject({
          place: z.string(),
          checkedAt: z.iso.datetime(),
          atBase: z.literal(true).optional(),
        })
        .nullable(),
      message: z.literal("確認できません").optional(),
    }),
  ),
  next: id.nullable(),
});
// 本人だけが読む予定。時刻の前に本人の通知へ一度だけ届ける（ADR-199）。
const appointmentAt = z.iso.datetime({
  error: "日時は2026-01-31T21:00+09:00のように、ZかUTCとの差を付けて指定する",
});
const appointmentText = z.string().trim().min(1).max(200);
export const AppointmentCommand = z.discriminatedUnion("action", [
  z
    .object({
      ...request,
      action: z.literal("add"),
      at: appointmentAt,
      text: appointmentText,
    })
    .strict(),
  z
    .object({
      ...request,
      action: z.literal("change"),
      appointmentId: id,
      at: appointmentAt.optional(),
      text: appointmentText.optional(),
    })
    .strict()
    .refine((input) => input.at !== undefined || input.text !== undefined, {
      error: "変更する日時か用件を指定する",
    }),
  z
    .object({ ...request, action: z.literal("cancel"), appointmentId: id })
    .strict(),
]);
const appointment = {
  appointmentId: id,
  at: z.iso.datetime(),
  text: z.string(),
  notifyAt: z.iso.datetime().describe("本人の notices へ知らせる時刻"),
  notified: z.boolean().describe("この日時の知らせを届けたか"),
};
export const AppointmentResult = z.object({
  ...appointment,
  state: z.enum(["scheduled", "cancelled"]),
  message: z.string(),
});
export const Appointments = z.object({
  appointments: z.array(z.object(appointment)),
});
// 場所の共有伝言（ADR-244）。
export const boardText = z.string().trim().min(1).max(500);
export const BoardCommand = z.discriminatedUnion("action", [
  z.object({ ...request, action: z.literal("post"), text: boardText }).strict(),
  z
    .object({
      ...request,
      action: z.literal("edit"),
      postId: id,
      text: boardText,
    })
    .strict(),
  z.object({ ...request, action: z.literal("remove"), postId: id }).strict(),
]);
export const BoardResult = z.object({
  postId: id,
  state: z.enum(["posted", "edited", "removed"]),
  message: z.string(),
});
const boardChange = z.object({
  at: z.iso.datetime(),
  by: z.enum(["author", "operator"]).describe("authorは投稿者、operatorは運営"),
});
export const BoardPost = z.object({
  postId: id,
  placeId: id,
  authorId: id,
  author: z.string(),
  text: z.string().optional().describe("撤去した伝言にはない"),
  postedAt: z.iso.datetime(),
  edited: boardChange.optional().describe("最後の書き換え"),
  removed: boardChange.optional(),
});
export const Board = z.object({
  placeId: id,
  place: z.string(),
  posts: z.array(BoardPost).describe("新しい順。撤去した記録を含む"),
  next: id.nullable(),
});
export const ViewersInput = z
  .object({
    ...request,
    targetId: id
      .optional()
      .describe("本人の物・保管先・技能・状態のID。orderとは一緒に使わない"),
    viewers: z
      .union([z.literal("all"), z.array(id)])
      .optional()
      .describe(
        "本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ",
      ),
    group: z
      .string()
      .trim()
      .max(30)
      .optional()
      .describe(
        "targetIdの技能の種類。本人の技能の一覧は種類ごとにまとまって並ぶ。空なら種類を外す",
      ),
    order: z
      .array(id)
      .min(1)
      .optional()
      .describe(
        "本人の技能のIDを、一覧に出したい順に並べたもの。書かなかった技能は後ろに続く",
      ),
  })
  .strict();
export const ViewersResult = ViewersInput.omit({ requestId: true });
export const PlayResponse = z.record(z.string(), z.unknown());

const SkillRequestDice = z.object({
  success: z.boolean(),
  roll: z.int().optional(),
  setting: z
    .object({
      count: z.int().optional(),
      sides: z.int(),
      successThrough: z.int(),
    })
    .optional(),
});
export const SkillRequestResult = z.object({
  requestId: id,
  state: z.enum(["pending", "confirmed", "cancelled", "unresolved"]),
  phase: z
    .enum(["judging", "awaiting-commit", "settling", "unverified"])
    .optional(),
  commitId: id.optional(),
  outcome: SkillRequestDice.extend({
    proposals: z.array(SkillRequestDice).max(5).optional(),
  }).optional(),
  sp: z.object({
    reserved: z.int().nonnegative(),
    spent: z.int().nonnegative(),
    resetsAt: z.iso.datetime().optional(),
  }),
});
// 画面の「現在地」に出す、場所の系統の名前と今の環境の文（ADR-172）。
export const PlaceEnvironment = z.object({
  series: z.string(),
  text: z.string(),
});
// 画面に出す人物と、視点の人物から見えるプロフィールと状態。
const SceneCharacter = z.object({
  actorId: id,
  name: z.string(),
  icon: z.string().nullable(),
  count: count.optional(),
  instant: z.literal(true).optional(),
  profile: z.array(z.string()),
  states: z.array(z.string()),
});
export const SpectatingView = z.object({
  name: z.string(),
  scene: z
    .object({
      id,
      // 観戦対象の現在地の名前・隣接する場所・今の環境。
      place: z.string().optional(),
      neighbors: z.array(z.object({ id: z.string(), label: z.string() })),
      environment: PlaceEnvironment.optional(),
      entries: z.array(
        z.object({
          id: z.string(),
          at: z.iso.datetime().optional(),
          lines: z.array(
            z.object({ speaker: z.string().optional(), text: z.string() }),
          ),
        }),
      ),
      before: z.string().nullable(),
      // プレイ画面と同じく、手番の人物と手番が始まった時刻。
      turnActorId: id.nullable(),
      turnStartedAt: z.iso.datetime().optional(),
      // 観戦対象の視点で見える同席者のプロフィールと状態。
      characters: z.array(SceneCharacter),
    })
    .nullable(),
});
// 同じ場所にいる別のセッションの人物。nextを after に渡すと次の20人を読む。
export const PlacePeoplePage = z.object({
  people: z.array(SceneCharacter),
  next: id.nullable(),
});
// 同行NPCの持ち主が読む、残りSP・欲求・所持品・技能。ここにない項目は返さない（ADR-245）。
export const CompanionDetails = z.object({
  remainingSp: z.number(),
  // 世界で定義した欲求の全件。残り手番の記録がなければ remaining を省く。
  needs: z.array(
    z.object({
      label: z.string(),
      turns: z.number(),
      remaining: z.number().optional(),
    }),
  ),
  items: z.array(
    z.object({ id, label: z.string(), count: z.number().optional() }),
  ),
  skills: z.array(
    z.object({ id, name: z.string().optional(), text: z.string() }),
  ),
});
// 受領を承認する前に本人が読む、受け取る先ごとの空き枠と追加で必要な枠（#1863）。nullは不明。
export const ReceivingSlots = z.object({
  slots: z.array(
    z.object({
      storage: z.string().optional().describe("保管先の名前。手持ちなら省く"),
      free: z.number().nullable(),
      needed: z.number().nullable(),
    }),
  ),
});
export const WaitingCommand = z.object({ active: z.boolean() }).strict();
const TurnTransition = z.object({
  type: z.enum([
    "turn-ended",
    "turn-skipped",
    "session-left",
    "session-joined",
  ]),
  actorId: z.uuid(),
  name: z.string(),
  turn: z.number().int(),
  at: z.iso.datetime(),
  reason: z.enum(["leave", "finish"]).optional(),
  cause: z.literal("contact").optional(),
  publicActivity: z.boolean().optional(),
  passedTo: z.uuid().optional(),
  message: z.string(),
});
const TransitionRecord = z.object({
  id: z.string(),
  transition: TurnTransition,
});
export const ReceiptResult = z.object({
  applicationId: z.uuid(),
  outcome: z.enum(["accepted", "rejected", "expired", "cancelled"]),
  turn: z.number().int(),
  at: z.iso.datetime(),
  message: z.string(),
  code: z.string().optional(),
  rejectedBy: z.object({ actorId: z.uuid(), name: z.string() }).optional(),
  unanswered: z.array(z.uuid()).optional(),
});
const tradeLine = z.object({
  label: z.string(),
  count: z.union([count, z.literal("記録なし")]),
});
// 成立した売買1件。成立させた当事者だけが読む。記録から決まらない項目は「記録なし」とする。
export const TradeReceipt = z.object({
  at: z.iso.datetime().describe("成立時刻"),
  role: z.enum(["seller", "buyer"]).describe("照会した本人の側"),
  counterpart: z
    .string()
    .describe(
      "成立時の相手の名前。退会や停止の有無を確かめられない相手は「記録なし」",
    ),
  items: z.array(tradeLine).describe("品目と数量"),
  payment: z.array(tradeLine).describe("総額"),
  unitPrice: z.string().describe("総額÷数量。割り切れなければ「3個で銅貨×10」"),
});
export const TradeRequestResult = z.object({
  requestId: id,
  state: z.literal("accepted"),
  trade: TradeReceipt,
});
export const PlayRequestResult = z.union([
  TradeRequestResult,
  SkillRequestResult,
  z.object({
    requestId: id,
    state: z.enum(["receiving", ...ReceiptResult.shape.outcome.options]),
    receiptResult: ReceiptResult.optional(),
  }),
]);
export function playActionMessage(
  actionable: boolean,
  receiving: boolean,
  name?: string,
) {
  if (actionable) return receiving ? "受領判断が必要です" : "あなたの手番です";
  return `操作不要です${name ? `（${name}の手番中）` : ""}`;
}
export const WaitingStatus = z.object({
  state: z.enum(["inactive", "paused", "standby", "turn", "receiving"]),
  active: z.boolean(),
  connected: z.boolean(),
  viewerId: z.uuid(),
  actionable: z.boolean(),
  wakeKey: z.string().nullable(),
  noticeKey: z
    .string()
    .nullable()
    .optional()
    .describe("最新の未読の通知のID。未読がなければnull"),
  expiresAt: z.iso.datetime().optional(),
  sessionId: z.uuid().optional(),
  turn: z.number().int().optional(),
  stalled: z
    .string()
    .optional()
    .describe("同じやり取りの繰り返しが続き、場が進んでいないときの案内"),
  applicationId: z.uuid().optional(),
  deadline: z.iso.datetime().optional(),
  code: z.string().optional(),
});
const ReceiptRequest = z.object({
  applicationId: z.uuid(),
  senderId: z.uuid(),
  senderName: z.string().optional(),
  deadline: z.iso.datetime(),
});
// 同席の受領を読む経路が共通で返す形。本文・内容・変更は当事者にだけ返す。
export const ReceiptView = ReceiptRequest.extend({
  recipients: z.array(z.uuid()),
  awaitingYou: z.boolean(),
  progress: z
    .object({
      approved: z.number().int(),
      declined: z.number().int(),
      pending: z.number().int(),
    })
    .optional(),
  text: z.string().optional(),
  preview: z.array(z.string()).optional(),
  changes: Change.optional(),
});
export const WaitingContextStatus = WaitingStatus.extend({
  context: z
    .object({
      actorId: z.uuid().nullable(),
      name: z.string().optional(),
      phase: z.enum(["turn", "receiving", "waiting-for-return", "parked"]),
      recent: z.array(TransitionRecord).max(3),
      observations: z.array(z.string()).optional(),
      stealth: z.object({ placeId: z.uuid(), place: z.string() }).optional(),
      receiving: ReceiptView.optional(),
      receiptResult: ReceiptResult.optional(),
    })
    .optional(),
});
export const WaitingEvent = WaitingContextStatus.extend({
  progress: z
    .object({
      cursor: z.string(),
      actorId: z.uuid().nullable(),
      name: z.string().optional(),
      message: z.string().optional(),
      waitingForReturn: z
        .object({
          actorId: z.uuid(),
          name: z.string(),
          deadline: z.iso.datetime(),
          remainingSeconds: z.number().int(),
          message: z.string(),
        })
        .optional(),
      updates: z.array(TransitionRecord),
      receiptResults: z
        .array(
          z.object({
            id: z.string(),
            receiptResult: ReceiptResult,
          }),
        )
        .optional(),
    })
    .optional(),
});

export const PlayerReportInput = z.strictObject({
  ...request,
  text,
  law: ExtensionLaw.refine((law) => !law.free, {
    path: ["free"],
    message: "freeは運営者だけが指定できます。提案からは外してください",
  }).optional(),
});
export const PlayerReportStatus = z.object({
  date: z.string(),
  version: z.number().int(),
  dailyLimit: z.number().int(),
  turnsPerReport: z.number().int(),
  maxCharacters: z.number().int(),
  turns: z.number().int(),
  sent: z.number().int(),
  allowance: z.number().int(),
  available: z.number().int(),
  laws: z
    .object({
      items: z.array(
        z.object({ lawId: z.uuid(), revision: z.uuid(), law: ExtensionLaw }),
      ),
      next: z.uuid().nullable(),
    })
    .optional(),
});
export const PlayerReportReceipt = PlayerReportStatus.extend({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
});
// 運営からの連絡・プレイヤーからのメモと伝言と合流の申し出・フレンド登録の提案・ゲームの出来事。
export const NoticeCategory = z.enum([
  "operator",
  "message",
  "friend",
  "system",
]);
export const PlayerNotices = z.object({
  notices: z.array(
    z.object({
      id: z.uuid(),
      at: z.iso.datetime(),
      text: z.string(),
      unread: z.boolean(),
    }),
  ),
});
