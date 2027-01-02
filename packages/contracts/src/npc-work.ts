import { z } from "zod";

const text = z.string().trim().min(1);
const id = z.uuid();
const version = z.number().int().nonnegative().safe();
// consultation は廃止した相談の用件で、過去の記録を読むためだけに残す（ADR-154）。
export const NpcTaskKind = z.enum([
  "work",
  "procurement",
  "consultation",
  "instruction",
]);
export const NpcTaskState = z.enum([
  "ready",
  "waiting",
  "completed",
  "cancelled",
]);
// 用件の作成時に指定できる待機は時刻だけ。
const timeWait = (at = z.iso.datetime()) =>
  z
    .strictObject({
      kind: z.literal("time"),
      at,
      scheduled: z.boolean().optional(),
    })
    .describe(
      "決めた時刻まで後回しにする。作業日や毎月の期日など、その時刻より前には始めない場合はscheduled:true。相手との接触で早く再開してよい場合はscheduled:false。",
    );
export const NpcTaskWait = timeWait();
// モデルが指定した時刻は保存前にUTCへそろえる。
const npcTimeWait = timeWait(
  z.iso
    .datetime({ offset: true })
    .overwrite((at) => new Date(at).toISOString()),
);
export const NpcTaskProof = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("item"),
    toId: id,
    label: text,
    count: z.number().int().positive().safe().optional(),
  }),
  z.strictObject({ kind: z.literal("report"), toId: id }),
]);
const amount = z.number().int().positive().safe();
const named = { label: text.max(40), count: amount.max(999) };
// 用件の段取り（ADR-212）。同席者のいない場では、担当NPCは判断せず、次の手順をサーバーが実行する。
export const NpcPlanStep = z.discriminatedUnion("do", [
  z
    .strictObject({
      do: z.literal("make"),
      outcome: z.strictObject({
        kind: z.enum(["item", "state"]),
        text: text.max(240),
        count: amount.max(999).optional(),
      }),
      needs: z
        .array(z.strictObject({ ...named, count: amount.max(20) }))
        .max(3)
        .default([]),
      minutes: z.int().min(1).max(360),
    })
    .describe(
      "品を作る・仕入れる（kind:item、textに呼称、countに個数）か、今いる場所の状態を変える（kind:state、textに変わった後の状態）。needsは要る品の呼称と個数で、手持ちと保管先から出す。足りない分は相手に知らされ、その場に来た人も出せる。そろってminutesが過ぎると成立し、needsの品は消費される。",
    ),
  z
    .strictObject({
      do: z.literal("give"),
      to: text,
      ...named,
      price: z.strictObject(named).optional(),
      text,
    })
    .describe(
      "手持ちか保管先の品を相手に差し出す。toは相手の名前、textは添える言葉。priceは引き換えに受け取る代価で、自分の手持ちにある系列の品の呼称で書く。相手が受け取ると移る。",
    ),
  z
    .strictObject({
      do: z.literal("offer"),
      ...named,
      price: z.strictObject(named),
      text,
    })
    .describe(
      "今いる場所の、自分が登録した保管先にある品を、代価と引き換えに掲示する。labelとcountは1回に渡す品と個数、priceは1回に受け取る代価の呼称と個数、textは掲示の文。掲示は自分が離れた後も残り、在庫がある間、その場に来た人が会話なしで引き換えられる。受け取った代価は同じ保管先に入る。保管先に置いた通貨を品にして、priceに欲しい品の呼称を書けば、買い取りになる。",
    ),
  z
    .strictObject({ do: z.literal("tell"), to: text, text })
    .describe("相手にメモで伝える。toは相手の名前、textは伝える文。"),
  z
    .strictObject({ do: z.literal("go"), place: text })
    .describe("場所へ移る。placeは、今いる場所から行ける場所かホームの名前。"),
  z
    .strictObject({ do: z.literal("use"), label: text.max(40) })
    .describe("手持ちの品を1つ自分に使う。"),
]);
export type NpcPlanStep = z.infer<typeof NpcPlanStep>;
export const NpcPlan = z
  .array(NpcPlanStep)
  .min(1)
  .max(8)
  .describe(
    "この用件を、同席者がいなくなった後に進める手順。上から順に1つずつ実行される。同席者のいない間は判断の機会がなく、ここに書いた手順だけが進む。planがnullの用件は、同席者のいない間は進まない。書き直すと最初の手順からやり直す。",
  );
const taskContents = {
  purpose: text,
  terms: text.optional(),
  completion: text,
  proof: NpcTaskProof.optional(),
  counterpartId: id.optional(),
  parentId: id.optional(),
  wait: NpcTaskWait.optional(),
};
const progress = z.strictObject({
  action: z.literal("progress"),
  taskId: id,
  expectedVersion: version,
  note: text,
  state: NpcTaskState,
  wait: NpcTaskWait.optional(),
  plan: NpcPlan.optional(),
});
// 担当NPCは用件の人物をIDで書かず、名前で指す。報告先・渡す先は用件の相手で、サーバーが保存の前にIDへ結ぶ（ADR-195）。
export const NpcTaskChoice = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    kind: z.enum(["work", "procurement"]),
    purpose: text,
    terms: text.optional(),
    completion: text,
    proof: z
      .discriminatedUnion("kind", [
        NpcTaskProof.options[0].omit({ toId: true }),
        NpcTaskProof.options[1].omit({ toId: true }),
      ])
      .optional()
      .describe("完了の証拠。報告や品を受け取るのは用件の相手。"),
    parentId: id.optional(),
    wait: npcTimeWait.optional(),
    plan: NpcPlan.optional(),
    counterpartName: text
      .optional()
      .describe(
        "用件の相手の名前。プレイヤーの人物と担当NPCから、同じ名前の1人か、名前を含む1人に結ぶ。1人に決まらなければ用件は作られない。proofがあるときは必須。",
      ),
  }),
  progress.extend({
    wait: z
      .union([
        npcTimeWait,
        z
          .strictObject({ kind: z.literal("counterpart") })
          .describe("tellで伝えた相手の返事や行動を待つ。"),
      ])
      .optional(),
  }),
]);
export const NpcTaskCommand = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("instruct"),
    ...taskContents,
    plan: NpcPlan.optional(),
  }),
  z.strictObject({
    action: z.literal("restore"),
    ...taskContents,
    existing: z
      .strictObject({ taskId: id, expectedVersion: version })
      .optional(),
    wait: z.strictObject({
      kind: z.enum(["visit", "reply", "receipt", "task"]),
      id,
    }),
  }),
  progress.extend({ managementRequestId: id.optional() }),
  z.strictObject({
    action: z.literal("reconcile"),
    taskId: id,
    expectedVersion: version,
    state: z.enum(["completed", "cancelled"]),
    note: text,
    source: text,
  }),
]);

export const NpcMemoryQuery = z.strictObject({
  id: id.optional(),
  version: version.optional(),
  book: text.optional(),
  label: text.optional(),
  referenceId: id.optional(),
  after: id.optional(),
});
export const NpcMemoryEntry = z.strictObject({
  book: text,
  label: text,
  text,
  fields: z.record(z.string(), z.string()).optional(),
  references: z.array(id).optional(),
  links: z.array(id).optional(),
});
export const NpcMemoryChange = NpcMemoryEntry.extend({
  id: id.optional(),
  expectedVersion: version.optional(),
});
export const NpcMemoryChoice = NpcMemoryChange.extend({
  appendToTask: z
    .union([id, z.literal("created")])
    .optional()
    .describe(
      "同じ案件の記録を追記する元の用件ID。今回一緒に作る用件ならcreated。",
    ),
  source: z.enum(["observed", "heard", "inferred", "action"]),
  recordId: z.string().regex(/^\d+$/).optional(),
});
export const NpcGuidelines = z.array(
  z.strictObject({ when: text, consider: text }),
);
