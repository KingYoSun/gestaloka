import {
  ObservationRecord,
  applicationSp,
  ConversationOffer,
  CraftMaterials,
  ProductProposal,
  InstantNpcProposal,
  NpcAction,
  NpcPlan,
  type NpcPlanStep,
  PlaySearch,
  planOperations,
  ReservationStages,
  type NpcTaskChoice,
  type PlayerPlayCommand,
  type WorldApplication,
  WaitMinutes,
} from "@gestaloka/contracts";
import { z } from "zod";
import { canonical } from "../llm/prompt.js";
import type { ChoiceFacts } from "./choice-actions.js";
import { chosenCommand } from "./choices.js";
import { usedItem } from "./npc-history.js";
import type { Dependency } from "../world/store.js";
import type {
  NpcTaskRow,
  OrderAction,
  OrderRequest,
} from "./npc-orchestrator.js";

import {
  orderProductionStatus,
  type OrderProductionEvidence,
} from "./npc-task-result.js";

type JsonSchema = z.core.JSONSchema.JSONSchema;

// モデルへ示す形。書式の正規表現とサーバーが設定する項目は、応答の検証だけが使う。
export function promptSchema(
  type: z.ZodType,
  serverSet: string[] = [],
): JsonSchema {
  const trim = (value: unknown, omit = serverSet): unknown =>
    Array.isArray(value)
      ? value.map((item) => trim(item, omit))
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).flatMap(([key, item]) =>
              key === "$schema" ||
              omit.includes(key) ||
              (key === "pattern" && "format" in value)
                ? []
                : key === "pattern" &&
                    typeof item === "string" &&
                    item.endsWith("\\.directPlaceId$")
                  ? [
                      [
                        "description",
                        "存在のID、$actor、$target のいずれかに .directPlaceId を付ける",
                      ],
                    ]
                  : [
                      [
                        key,
                        key === "required" && Array.isArray(item)
                          ? item.filter((name) => !omit.includes(name))
                          : // aids の when は予約条件ではなく、補助を使い切る時点。
                            trim(
                              item,
                              key === "aids"
                                ? omit.filter((name) => name !== "when")
                                : omit,
                            ),
                      ],
                    ],
            ),
          )
        : value;
  const { $defs, ...schema } = trim(z.toJSONSchema(type)) as JsonSchema;
  if (!$defs) return schema;
  // 外した項目だけが参照していた定義は渡さない。
  const used: Record<string, JsonSchema> = {};
  const visit = (value: unknown) => {
    for (const [, key] of JSON.stringify(value).matchAll(
      /"#\/\$defs\/([^"]+)"/g,
    ))
      if (key && !(key in used) && $defs[key]) {
        used[key] = $defs[key] as JsonSchema;
        visit($defs[key]);
      }
  };
  visit(schema);
  return Object.keys(used).length ? { ...schema, $defs: used } : schema;
}

// JSON Schemaの子定義だけをたどり、propertiesの辞書、既定値、説明は置き換えない。
function commandSubschemas(
  schema: JsonSchema,
  visit: (child: JsonSchema) => JsonSchema,
): JsonSchema {
  const result = { ...schema };
  if (schema.properties)
    result.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, child]) => [
        key,
        typeof child === "boolean" ? child : visit(child),
      ]),
    );
  if (
    schema.items &&
    typeof schema.items === "object" &&
    !Array.isArray(schema.items)
  )
    result.items = visit(schema.items);
  for (const key of ["anyOf", "oneOf", "allOf"] as const)
    if (schema[key]) result[key] = schema[key].map(visit);
  return result;
}

// 同じ定義を一つにまとめる。NPCが返した操作の検証には元のZod定義を使う。
export function compactCommandSchema(schema: JsonSchema): JsonSchema {
  // 継続条件など、元からある再帰参照は展開せず、追加する定義と名前を分ける。
  const definitions: Record<string, JsonSchema> = {};
  let root = schema;
  let ordinal = 0;
  for (;;) {
    let key: string;
    do key = (++ordinal).toString(36);
    while (schema.$defs?.[key] !== undefined);
    const reference = { $ref: `#/$defs/${key}` };
    const referenceSize = JSON.stringify(reference).length;
    const candidates = new Map<string, { schema: JsonSchema; count: number }>();
    const collect = (child: JsonSchema) => {
      const text = JSON.stringify(child);
      if (!child.$ref && text.length > referenceSize + 2) {
        const candidate = candidates.get(text);
        if (candidate) candidate.count++;
        else candidates.set(text, { schema: child, count: 1 });
      }
      commandSubschemas(child, collect);
      return child;
    };
    commandSubschemas(root, collect);
    for (const definition of Object.values(definitions))
      commandSubschemas(definition, collect);

    let best: { text: string; schema: JsonSchema } | undefined;
    let saved = 7;
    for (const [text, candidate] of candidates) {
      const gain =
        candidate.count * (text.length - referenceSize) -
        (text.length + key.length + 4);
      if (gain > saved) {
        best = { text, schema: candidate.schema };
        saved = gain;
      }
    }
    if (!best)
      return Object.keys(definitions).length
        ? { ...root, $defs: { ...schema.$defs, ...definitions } }
        : root;

    const text = best.text;
    const replace = (child: JsonSchema): JsonSchema =>
      JSON.stringify(child) === text
        ? reference
        : commandSubschemas(child, replace);
    root = commandSubschemas(root, replace);
    for (const [name, definition] of Object.entries(definitions))
      definitions[name] = commandSubschemas(definition, replace);
    definitions[key] = best.schema;
  }
}

const query = PlaySearch;
// self と surroundings は手番の入力に毎回入る。確認に選ぶと同じ資料の読み直しになる。
// 帳面の絞り込みは、伝える相手と問いからサーバーが決めるので、選択肢には出さない（ADR-205）。
const inspectable = z.union(
  query.options
    .filter((q) => !["self", "surroundings"].includes(q.shape.kind.value))
    .map((q) =>
      q.shape.kind.value === "memos"
        ? z.strictObject({ kind: q.shape.kind })
        : q,
    ),
);
const message = z.string().trim().min(1);
const mode = z.enum(["voice", "nonverbal"]);
const task = z.object({ question: message, recipient: z.uuid(), query });
export type NpcTask = z.infer<typeof task>;
export type NpcRead = NpcTask & {
  readId: string;
  dependencies: Dependency[];
  materialHash: string;
  reused?: boolean;
};
export type NpcReport = NpcRead & {
  answer: string;
  mode: z.infer<typeof mode>;
  recordId: string;
};
type Decision = {
  action: object;
  endOnSuccess: boolean;
  passTo?: string | undefined;
  inspect?: NpcTask;
  reuseRead?: NpcRead;
  // 代価のない申し出は、手持ちの品を相手へ渡すだけの受け渡しになる。
  offer?: Pick<
    z.infer<typeof ConversationOffer>,
    "buyerId" | "itemLabel" | "count"
  > &
    Partial<z.infer<typeof ConversationOffer>> & {
      personal?: boolean | undefined;
      // 渡すときに相手へ伝える言葉。申請文の前に添える。
      text?: string | undefined;
    };
  // 買い取りは、出現個体の buy と同じく、代価を品として相手の品と入れ替える申し出にする（ADR-182）。
  buying?: true;
  // 品書きに載せる品と代価（ADR-154）。
  menu?: Omit<z.infer<typeof ConversationOffer>, "buyerId">;
  recipient?: string;
  reportReadId?: string;
  task?: z.infer<typeof NpcTaskChoice>;
  orderAction?: OrderAction;
  readItem?: { itemId: string; offset: number; page: number };
};
const item = z.object({
  id: z.uuid(),
  label: message,
  count: z.int().positive().optional(),
  seriesId: z.uuid().optional(),
});
const supplies = z.object({
  belongings: z.object({
    items: z.array(item),
    storages: z.array(z.object({ id: z.uuid(), items: z.array(item) })),
    capacity: z.object({ usedSlots: z.int(), limitSlots: z.int() }).optional(),
  }),
});
const carried = z.object({
  subjects: z.array(z.object({ id: z.uuid(), held: z.array(item) })),
});
export function orderStatus(
  row: NpcTaskRow,
  evidence?: OrderProductionEvidence,
  failed: string[] = [],
) {
  const book = row.order_record!;
  const label = row.proof?.kind === "item" ? row.proof.label : row.purpose;
  if (!book.acceptedAt)
    return `「${label}」は条件を示した段階です。注文としてはまだ引き受けておらず、用意も始めていません。`;
  if (book.receipt?.confirmation)
    return `「${label}」の注文は、注文主が持つ「${book.receipt.label}」を充てて済んでいます。`;
  if (book.receipt?.itemId)
    return `「${label}」は用意を終え、注文主が受け取りました。${book.receipt.paid ? `引き換えに代価の「${book.receipt.paid.label}」×${book.receipt.paid.count}も受け取り済みです。` : ""}`;
  if (row.state === "cancelled")
    return `「${label}」の注文は取り消されています。`;
  if (book.receipt?.outcome === "pending")
    return `「${label}」は用意済みで、注文主の受領を待っています。`;
  if (book.receipt)
    return `「${label}」は用意済みですが、前回の引き渡しは成立しませんでした。`;
  if (book.production?.outcome === "failed")
    return `${orderProductionStatus(label, book.production, evidence)}${failed.includes(book.production.requestId) ? "この手番の判定で失敗したので、作り直しは次の手番で選べます。" : ""}延期や中止を持ちかける前に、判定の有利・不利（diceReasons・thresholdReasons）から、申請の内容を変える、技能を身につける、補助の品や消耗品を作る、場所を変えるといった改善を考えます。`;
  if (book.production)
    return orderProductionStatus(label, book.production, evidence);
  return `「${label}」は受注済みです。用意できた記録はまだありません。`;
}

function orderProgress(
  row: NpcTaskRow,
  note: string,
  state: "ready" | "completed" = "ready",
): z.infer<typeof NpcTaskChoice> {
  return {
    action: "progress",
    taskId: row.id,
    expectedVersion: row.version,
    note,
    state,
  };
}

// A raw world_command goes through the same bookkeeping as the order operations.
export function bindOrderStep(
  rows: NpcTaskRow[],
  input: z.infer<typeof PlayerPlayCommand>,
  self: unknown,
): (Pick<Decision, "orderAction" | "task"> & { id: string })[] {
  if (input.command !== "apply") return [];
  const matches: (Pick<Decision, "orderAction" | "task"> & { id: string })[] =
    [];
  const action = input.action;
  const own = supplies.safeParse(self).data?.belongings;
  for (const row of rows) {
    const proof = row.proof;
    if (!row.order_record || row.state !== "ready" || proof?.kind !== "item")
      continue;
    const made = row.order_record.production?.itemId;
    const stocked = [
      ...(own?.items ?? []),
      ...(own?.storages ?? []).flatMap((s) => s.items),
    ];
    // 注文の品は本人の手元か、本人が登録した保管先に作る。
    const holders = [row.actor_id, ...(own?.storages ?? []).map((s) => s.id)];
    let placed: string | undefined;
    const make =
      !made &&
      action.type === "generate" &&
      "plans" in action &&
      action.plans.find((plan) =>
        planOperations(plan).some((o) => {
          const hit =
            o.type === "create" &&
            holders.includes(o.holder) &&
            o.label === proof.label &&
            (o.count ?? 1) >= (proof.count ?? 1);
          if (hit) placed = o.holder;
          return hit;
        }),
      );
    const handoff =
      action.type === "direct" &&
      action.operations.find(
        (o) =>
          o.type === "move" &&
          o.to === proof.toId &&
          // 用意の記録がなくても、同じ呼称の自分の品は注文の品として渡せる（ADR-154）。
          (o.item === made ||
            stocked.find((i) => i.id === o.item)?.label === proof.label),
      );
    if (!make && !handoff) continue;
    // An omitted move count means the whole stack. Bind that count to the
    // submitted move so the receipt proves how many left the NPC's hands.
    if (handoff && handoff.type === "move" && handoff.count === undefined) {
      const held = stocked.find((i) => i.id === handoff.item);
      if (held?.count !== undefined) handoff.count = held.count;
    }
    matches.push({
      id: row.id,
      orderAction: make
        ? {
            kind: "production",
            ...(placed && placed !== row.actor_id && { holderId: placed }),
          }
        : { kind: "receipt" },
      task: orderProgress(
        row,
        make ? make.text : "注文の現物を引き渡す",
        make ? "ready" : "completed",
      ),
    });
  }
  return matches;
}
const pass = (): Decision => ({
  action: { command: "end-turn" },
  endOnSuccess: true,
});
const worldCommand = z.object({
  endOnSuccess: z.boolean(),
  action: z.record(z.string(), z.unknown()),
});

// The same table supplies the model contract and the server decoder. All
// operations still go through the normal command schema and submission path.
export function npcOperations(
  peers: string[],
  receiving: boolean,
  pending?: NpcRead,
  earlier?: NpcRead,
  recheck?: "changed" | "requested",
  records: string[] = [],
  followup = false,
  buyers: string[] = [],
  orders?: {
    actor: string;
    rows: NpcTaskRow[];
    self: unknown;
    nearby: unknown;
    requests: OrderRequest[];
    failed: string[];
  },
  truncatedItems: string[] = [],
  home?: { actorId: string; placeId: string; name: string },
  recovery?: {
    actorId: string;
    needs: { label: string; places: { id: string; name: string }[] }[];
  },
  organize?: {
    actorId: string;
    storages: { id: string; label: string }[];
    places: { id: string; label: string }[];
  },
  // 本人が立てたか本人を対象にした予約のうち、行動の回数が残っている要件（ADR-144）。
  growth?: {
    actorId: string;
    // 今いる場所。依頼は場所を対象に出せる（ADR-190）。
    placeId?: string | undefined;
    open: { reservationId: string; requirement: number; label: string }[];
  },
  // 相手がこの場にいない用件の手番。reach は、この場にいなくても届けられる用件の相手（ADR-154）。
  // unread は、この用件で先に送った伝言をまだ読んでいない相手。読まれるまで tell の宛先にしない。
  errand?: { reach: string[]; unread?: string[] | undefined },
  // 今いる場所がホームと違うとき、その場所と今のホームの名前。
  settle?: { place: string; home?: string | undefined },
  // 欲求のある世界で、本人が今使える品と現在地の供給の候補。プレイヤーの選択と同じもの（ADR-214）。
  usable?: ChoiceFacts,
) {
  // 伝える・渡す・交換を申し出る相手。同席していない用件の相手にも、後で受け取れる申請として届く。
  const partners = [...new Set([...buyers, ...(errand?.reach ?? [])])];
  const operations = new Map<
    string,
    {
      description: string;
      parameters: z.ZodType;
      decode: (args: unknown) => Decision;
    }
  >();
  function add<T extends z.ZodType>(
    name: string,
    description: string,
    parameters: T,
    decode: (args: z.output<T>) => Decision,
    advertised: z.ZodType = parameters,
  ) {
    operations.set(name, {
      description,
      parameters: advertised,
      decode: (value) => decode(parameters.parse(value)),
    });
  }
  if (!receiving) {
    if (orders) {
      // 見積もりと受諾は、同じ注文の段階として同じ形で記帳する。
      const place = (
        kind: "accept" | "quote",
        requests: OrderRequest[],
        description: string,
        terms: string,
        words: string,
      ) =>
        requests.length &&
        add(
          `${kind}_order`,
          description,
          z.object({
            orders: z
              .array(
                z.object({
                  requestRef: z
                    .enum(requests.map((r) => r.ref))
                    .describe("依頼を受けた相手の発言の参照番号"),
                  itemLabel: message.describe(
                    "注文で呼ばれた納品物の名前。仕上げ等の条件はtermsに書く。",
                  ),
                  count: z.int().positive().optional(),
                  terms: message.describe(terms),
                  // 引き受けた後は判断の機会がないので、用意から受け渡しまでを段取りに書かせる（ADR-212）。
                  ...(kind === "accept" && {
                    plan: NpcPlan.describe(
                      "この注文を、相手がいなくなった後に進める手順。品を用意するmakeと、できた品を注文主に差し出すgiveを順に書く。品が手元にあればgiveだけでよい。同席者のいない間は判断の機会がなく、ここに書いた手順だけが進む。",
                    ),
                  }),
                }),
              )
              .min(1),
            text: message.describe(words),
            mode: mode.optional(),
          }),
          ({ orders: placed, text, mode }) => ({
            action: { command: "say", text, mode: mode ?? "voice" },
            endOnSuccess: true,
            orderAction: {
              kind,
              orders: placed.map(({ requestRef, ...order }) => ({
                request: requests.find((r) => r.ref === requestRef)!,
                ...(order as typeof order & { plan?: NpcPlanStep[] }),
              })),
            },
          }),
        );
      // 条件を示した注文と渡し終えていない注文は、新しい発言がなくても元の依頼を指して引き受け直せる。
      const revisable = orders.rows.flatMap(({ order_record: book, state }) =>
        book &&
        (!book.acceptedAt || (state !== "completed" && state !== "cancelled"))
          ? [book.request]
          : [],
      );
      place(
        "accept",
        [
          ...new Map(
            [...orders.requests, ...revisable].map((r) => [r.ref, r]),
          ).values(),
        ],
        "相手が注文した品を用意して後で本人に渡すと引き受ける。自分で作る品にも、仕入れて渡す品にも使う。受諾の返答と注文の記帳を同時に確定する。引き受ける注文が複数の相手や品に分かれていれば、ordersに一つずつ入れてまとめて引き受けられる。引き受けた後に値段や納期などの条件を変えると伝えるときは、元の依頼を指して同じ品名で入れ直すと条件が書き換わる。条件を尋ねる、断る場合はcommunicate。",
        "相手と合意した材料、費用、仕上げ、受け渡しなどの条件",
        "相手に伝える本人の受諾の言葉",
      );
      place(
        "quote",
        orders.requests,
        "記録にない品を頼まれた・尋ねられたときに、注文として引き受けられる条件を相手に示す。値段と届くまでの目安は本人が決める。用意できるかは引き受けた後の手配で決まるので、見込みとして伝える。相手が頼むと答えたらaccept_orderで引き受ける。",
        "相手に示す材料、費用、仕上げ、受け渡しなどの条件",
        "相手に伝える本人の言葉。値段、届くまでの目安、受け渡しの条件を入れる。",
      );
    }
    const open = (orders?.rows ?? []).flatMap((row) =>
      row.order_record && row.state === "ready" && row.proof?.kind === "item"
        ? [{ row, proof: row.proof, made: row.order_record.production?.itemId }]
        : [],
    );
    const inventory = supplies.safeParse(orders?.self).data?.belongings;
    const apply = (action: WorldApplication) => ({
      command: "apply",
      action,
      expectedSp: applicationSp(action),
      dependencies: [],
    });
    // 予約に向けた行動は、その行動を行う操作で回数を進める。同じ行動を数えるためだけに重ねて申請しない（ADR-144、#1129）。
    const growthList = growth?.open
      .map(({ label }, index) => `${index + 1}: ${label}。`)
      .join("");
    const growthNumber = growth?.open.length
      ? {
          growth: z
            .int()
            .min(1)
            .max(growth.open.length)
            .optional()
            .describe(
              `この行動で進めたい予約の番号。${growthList}要件に合う行動が判定に成功したときだけ1回と数える。予約と結び付かない行動には付けない`,
            ),
        }
      : {};
    const advancing = (command: ReturnType<typeof apply>, args: object) => {
      const number = (args as { growth?: number }).growth;
      const open = number && growth?.open[number - 1];
      return open
        ? {
            ...command,
            advances: {
              reservationId: open.reservationId,
              requirement: open.requirement,
            },
          }
        : command;
    };
    // 注文の品と記録にない自分の品は、同じ物品生成として申請する。
    const make = (
      label: string,
      count: number | undefined,
      {
        method,
        materials = [],
        product,
      }: {
        method: string;
        materials?: z.infer<typeof CraftMaterials>;
        product?: z.infer<typeof ProductProposal> | undefined;
      },
      waitMinutes?: number,
      holder = orders!.actor,
    ) =>
      apply({
        type: "generate",
        ...(waitMinutes && { waitMinutes }),
        plans: [
          {
            text: method,
            materials,
            operation: {
              type: "create",
              ...product,
              holder,
              label,
              basis: method,
              ...(count && { count }),
            },
          },
        ],
      });
    // 同じ手番で判定に失敗した注文は、次の手番まで作り直しを選ばせない。
    const unmade = open.filter(
      (o) =>
        !o.made &&
        !orders!.failed.includes(
          o.row.order_record?.production?.requestId ?? "",
        ),
    );
    const materials = CraftMaterials.unwrap().describe(
      "手持ちか、今いる場所の自分の保管先にある品。材料と代価のIDと個数を書く。本人の手元に用意する場合と到着を予約する場合、代価にpurpose:paymentを付ける。不要なら空にする",
    );
    const product = ProductProposal.optional().describe(
      "手元に用意する品や到着を予約する品の消費効果・携行枠の案。召喚石には呼び出す個体名を指定する",
    );
    if (orders && inventory && unmade.length)
      add(
        "prepare_item",
        "引き受けた注文の品を自分の手元に用意する。作るなら作り方、仕入れるなら仕入れ方と払う品をmethodに書く。用意できたかは判定で決まり、結果を見てから返事や次の操作を選べる。methodに書く材料が手持ちにも今いる場所にある自分の保管先にもなければ、先にbring_own_itemで手元へ用意する。手持ちが満杯なら、品は今いる場所の自分の保管先に置かれる。",
        z.object({
          orderId: z.enum(unmade.map((o) => o.row.id)),
          method: message,
          materials,
          product,
          waitMinutes: WaitMinutes.optional().describe(
            "作る・届くのに時間がかかる場合の分数。360分（6時間）まで",
          ),
          ...growthNumber,
        }),
        (v) => {
          const { label, count } = unmade.find(
            (o) => o.row.id === v.orderId,
          )!.proof;
          return {
            endOnSuccess: false,
            action: advancing(
              make(
                label,
                count,
                v,
                v.waitMinutes,
                // 手持ちが満杯なら、今いる場所の自分の保管先に作る。
                organize?.storages[0]?.id,
              ),
              v,
            ),
          };
        },
      );
    // 注文の品は、用意の記録がなくても、手元か自分の保管先にある同じ呼称の品で渡せる（ADR-154）。
    const stock = [
      ...(inventory?.items ?? []).map((item) => ({
        item,
        from: orders!.actor,
      })),
      ...(inventory?.storages ?? []).flatMap((s) =>
        s.items.map((item) => ({ item, from: s.id })),
      ),
    ];
    const finished = open.flatMap((o) => {
      const held = stock.filter(
        ({ item }) =>
          (item.id === o.made || item.label === o.proof.label) &&
          (item.count ?? 1) >= (o.proof.count ?? 1),
      );
      const found = held.find(({ item }) => item.id === o.made) ?? held[0];
      return found ? [{ ...o, ...found }] : [];
    });
    // 受け渡しに添えられる代価は、自分の手持ちにある系列の品と同じ系列に限る。
    const currencies = (inventory?.items ?? []).filter((i) => i.seriesId);
    if (finished.length) {
      const handoff = z.object({
        orderId: z.enum(finished.map((o) => o.row.id)),
        text: message.describe(
          "相手へ品を差し出す本人の言葉・身振り。受領は相手が決める。承認で移る代価は、この操作で添えた代価だけ。代金に触れるときは、添えた代価と食い違わせない。",
        ),
        payment: z
          .object({ label: message, count: z.int().positive() })
          .optional()
          .describe(
            "受け渡しと引き換えに受け取る代価。注文主が承認すると、品と代価が一度に移り、この代価の分は支払い済みになる。代価を受け取り済みのとき、後で受け取るときは省く。labelには自分の手持ちにある系列の品の呼称を指定する。",
          ),
      });
      add(
        "handoff_order",
        "注文の品が手元か自分の保管先にあれば、注文主に差し出し、受領判断を求める。用意した記録がなくても、同じ呼称の品が必要な数だけあれば差し出せる。注文主がこの場にいなくても差し出せ、注文主があとで受け取ると品が移り、注文が完了する。",
        handoff,
        ({ orderId, text, payment }) => {
          const currency =
            payment && currencies.find((c) => c.label === payment.label);
          if (payment && !currency)
            throw new Error(
              "代価には、自分の手持ちにある系列の品の呼称を指定してください",
            );
          const { row, proof, item, from } = finished.find(
            (o) => o.row.id === orderId,
          )!;
          // 受け取った品に残る経緯は、差し出したときの言葉にする。注文の条件は用意の前の約束で、見込みや内訳を含む。
          return {
            endOnSuccess: true,
            action: apply({
              type: "direct",
              text: `${text}
${orderStatus(row)}`,
              operations: [
                {
                  type: "move",
                  item: item.id,
                  from,
                  to: proof.toId,
                  ...(item.count !== undefined && { count: proof.count ?? 1 }),
                  basis: text,
                },
              ],
              ...(payment && {
                payment: {
                  seriesId: currency!.seriesId!,
                  label: payment.label,
                  from: proof.toId,
                  to: row.actor_id,
                  count: payment.count,
                  basis: text,
                },
              }),
            }),
          };
        },
        currencies.length ? handoff : handoff.omit({ payment: true }),
      );
    }
    // 注文主が自分の手元に持つ品を、本人の発言を根拠に注文へ充てる。
    const people = carried.safeParse(orders?.nearby).data?.subjects ?? [];
    const settleable = (orders?.rows ?? []).flatMap((row) => {
      const proof = row.proof;
      if (
        !row.order_record ||
        row.order_record.receipt?.itemId ||
        proof?.kind !== "item" ||
        (row.state !== "ready" && row.state !== "waiting")
      )
        return [];
      const held = (
        people.find((p) => p.id === row.counterpart_id)?.held ?? []
      ).filter((i) => (i.count ?? 1) >= (proof.count ?? 1));
      const said = orders!.requests.filter(
        (r) => r.customerId === row.counterpart_id,
      );
      return held.length && said.length ? [{ row, held, said }] : [];
    });
    if (settleable.length)
      add(
        "settle_order",
        "注文主が、自分の持つ品で注文を済ませると答えたときに、その発言と品を指して注文を完了として記帳する。答えをまだ聞いていなければcommunicateで尋ねる。",
        z.object({
          orderId: z.enum(settleable.map((s) => s.row.id)),
          requestRef: z
            .enum(settleable.flatMap((s) => s.said.map((r) => r.ref)))
            .describe("注文を済ませると答えた注文主の発言の参照番号"),
          itemId: z
            .enum(settleable.flatMap((s) => s.held.map((i) => i.id)))
            .describe("注文に充てる、注文主が持つ品"),
          text: message.describe("注文主に伝える本人の言葉"),
          mode: mode.optional(),
        }),
        ({ orderId, requestRef, itemId, text, mode }) => {
          const { row, held, said } = settleable.find(
            (s) => s.row.id === orderId,
          )!;
          const request = said.find((r) => r.ref === requestRef);
          const item = held.find((i) => i.id === itemId);
          if (!request || !item)
            throw new Error("注文主の発言と、注文主が持つ品を指定してください");
          return {
            action: { command: "say", text, mode: mode ?? "voice" },
            endOnSuccess: true,
            orderAction: { kind: "settle", request, item },
            task: orderProgress(
              row,
              `注文主が持つ「${item.label}」を注文に充てる`,
              "completed",
            ),
          };
        },
      );
    if (earlier && !pending && recheck)
      add(
        "recheck_for_recipient",
        recheck === "changed"
          ? "前回の確認からの変化が、元の問いへの答えや相手の今の判断に関わるときに、内容を調べる。"
          : "届いた再依頼を引き受け、同じ相手のために最新の結果を調べる。",
        z.object({ question: message.optional() }),
        (v) => {
          // 帳面は問いに近いメモへ絞って読むので、問いが変われば検索の文も新しい問いにする。
          const question = v.question ?? earlier.question;
          const query =
            earlier.query.kind === "memos"
              ? { ...earlier.query, text: question }
              : earlier.query;
          return {
            inspect: task.parse({ ...earlier, question, query }),
            action: { command: "search", query },
            endOnSuccess: false,
          };
        },
      );
    const offerInspection = () => {
      if (pending || !peers.length) return;
      add(
        "inspect_and_reply",
        earlier
          ? "新しい相手か、追加の問いのために、確定済みの記録を調べる。記録にまだない今の様子は分からない。別の根拠が必要なら検索対象を変える。同じ資料を選んだ場合は、前に読めた範囲で新しい問いに答える。"
          : "引き受けた確認を、確定済みの記録を調べて実行する。記録にまだない今の様子は分からない。知りたいこと、調べる対象と、結果を伝える相手のIDを選ぶ。",
        task.extend({ recipient: z.enum(peers), query: inspectable }),
        (v) => {
          // 帳面は、伝える相手と交わしたメモと、問いに近いメモへ絞って読む。問いが変われば読み直す。
          const query =
            v.query.kind === "memos"
              ? { ...v.query, targetId: v.recipient, text: v.question }
              : v.query;
          const prior =
            earlier?.recipient === v.recipient &&
            canonical(earlier.query) === canonical(query) &&
            !recheck
              ? earlier
              : undefined;
          if (prior && !followup) return pass();
          const inspect = task.parse({ ...v, query });
          return {
            action: { command: "search", query },
            ...(prior
              ? {
                  reuseRead: {
                    ...inspect,
                    readId: prior.readId,
                    dependencies: prior.dependencies,
                    materialHash: prior.materialHash,
                    reused: true,
                  },
                }
              : { inspect }),
            endOnSuccess: false,
          };
        },
      );
    };
    if (!earlier) offerInspection();
    if (partners.length) {
      add(
        "offer_exchange",
        "自分が売り手として、買い手と合意した品と代価の交換を申し出る。自分が買う側ならbuy_exchangeを使う。売るかどうかと値段は売り手の自分が決める。記録や控えで確かめられないことは、決める前に待つ理由にならない。棚や奥から取り出して渡す品も、取り出す前に申し出てよい。paymentLabelには買い手の手持ちの品の呼称を指定する。買い手に受領判断が届き、承認されると品が買い手へ、代価が自分へ移る。買い手がこの場にいなくても申し出られ、買い手があとで承認すると移る。手持ちにない品はそのとき用意し、売れた条件は品書きに載って、ほかの人も会話なしで同じ条件で買える。店に並べる在庫には保管先を指定する通常のofferを使う。",
        ConversationOffer.extend({
          buyerId: z.enum(partners),
          personal: z
            .boolean()
            .optional()
            .describe("この相手だけの条件で売り、品書きに載せないときにtrue。"),
        }),
        (offer) => ({
          offer,
          action: { command: "say", text: offer.itemLabel, mode: "nonverbal" },
          endOnSuccess: true,
        }),
      );
      add(
        "buy_exchange",
        "相手が手持ちに持っている品を、代価を払って買い取ると申し出る。paymentLabelには自分の手持ちの品の呼称を指定する。相手に受領判断が届き、承認されると品が自分へ、代価が相手へ移る。相手がまだ持っていない品（これから作る料理、棚や奥から出す品など）は買い取れないので、communicateで売ってほしいと頼み、相手からの申し出を待つ。",
        ConversationOffer.omit({ buyerId: true }).extend({
          sellerId: z.enum(partners),
        }),
        ({ sellerId, itemLabel, count, paymentLabel, paymentCount }) => ({
          offer: {
            buyerId: sellerId,
            itemLabel: paymentLabel,
            count: paymentCount,
            paymentLabel: itemLabel,
            paymentCount: count,
          },
          buying: true,
          action: { command: "say", text: itemLabel, mode: "nonverbal" },
          endOnSuccess: true,
        }),
      );
      add(
        "hand_over",
        "手元の品や代金を相手に渡す。見返りは求めない。渡すと決まった品や代金は、渡すと伝えるだけでは相手に届かないので、この操作で渡す。textに、渡す理由や内訳など相手に伝える言葉を添えられる。相手に受領判断が届き、承認されると相手へ移る。相手がこの場にいなくても申請でき、相手があとで受け取ると移る。",
        z.object({
          to: z.enum(partners),
          itemLabel: message.describe("渡す手持ちの品の呼称"),
          count: z.int().positive(),
          text: message.optional().describe("渡すときに相手へ伝える言葉"),
        }),
        ({ to, itemLabel, count, text }) => ({
          offer: { buyerId: to, itemLabel, count, text },
          action: { command: "say", text: itemLabel, mode: "nonverbal" },
          endOnSuccess: true,
        }),
      );
    }
    const tellable = errand?.reach.filter((id) => !errand.unread?.includes(id));
    if (tellable?.length)
      add(
        "tell",
        "用件の相手に、伝える・尋ねる・答える。相手がこの場にいなくても届き、相手はあとで読んで返事ができる。会うのを待たずに使う。用件の相手でない人物には、その人物を相手にした子の用件を、伝える手順のplanを添えてwork.taskで作ると届けられる。渡すと決まった品や代金があるときは、tellで予告せず、hand_overに言葉を添えて渡す。",
        z.object({ to: z.enum(tellable), text: message }),
        ({ to, text }) => ({
          action: {
            command: "memo",
            text,
            participants: [to],
            dependencies: [],
          },
          endOnSuccess: true,
        }),
      );
    if (pending) {
      const text = message.describe(
        "相手に実際に伝える本人の言葉または身振り。根拠で分かったこと、確認の限界、必要なら自分の提案を、場面と人物の口調に合わせて伝える。",
      );
      const report = z.object({
        finding: records.length
          ? z
              .array(z.number().int().min(1).max(records.length))
              .describe(
                "答えの根拠として伝えるreportRecordsの番号。該当する記録がなければ空配列。",
              )
          : message.describe(
              "今回読めた資料が直接示すことと、確かめられた範囲。",
            ),
        judgment: z
          .object({
            condition: message
              .nullable()
              .describe(
                "提案に関わる未確認の条件を、仮定や確認事項として一文で伝える。条件なしで勧められる一手ならnull。",
              ),
            proposal: message.describe(
              "この結果を受けて、自分なら取る一手。資料にない事実や可否を断定せず、提案として書く。",
            ),
          })
          .nullable()
          .describe("自分の見立て。付け加える提案がなければnull。"),
        mode,
      });
      add(
        "report_and_pass",
        "確認結果を本人の言葉で相手に伝えて、手番を渡す。",
        report.extend({ text: text.optional() }),
        (v) => {
          // Saved model responses from before the public text field can be replayed.
          const finding =
            typeof v.finding === "string"
              ? v.finding
              : v.finding.length
                ? `記録には${[...new Set(v.finding)].map((index) => `「${records[index - 1]}」`).join("、")}とあります。`
                : "今回読んだ記録では答えを確認できませんでした。";
          const judgment = v.judgment
            ? [v.judgment.condition, v.judgment.proposal]
                .filter(Boolean)
                .join("\n")
            : undefined;
          return {
            recipient: pending.recipient,
            reportReadId: pending.readId,
            action: {
              command: "say",
              text:
                v.text ??
                (judgment
                  ? `${finding}\n私の見立てでは、${judgment}`
                  : finding),
              mode: v.mode,
            },
            endOnSuccess: true,
          };
        },
        report.extend({ text }),
      );
    } else if (peers.length)
      add(
        "communicate",
        "手元の情報で返事をする、尋ねる、断る、または身振りで伝える。品物を作る・仕入れると引き受ける返答と、引き受けた注文の値段や納期を変える返答はaccept_orderで記帳する。予告だけでは調べたことにならない。",
        z.object({
          text: message,
          mode,
          endOnSuccess: z.boolean(),
          passTurnTo: z
            .enum(peers)
            .describe(
              "特定の同席者一人に向けた質問または回答で手番を終え、次にその相手の手番にしたいときの相手のID。endOnSuccessがtrueのときに働き、間の同席者の手番は飛ぶ。省略すれば手番順のまま進む。",
            )
            .optional()
            .catch(undefined),
        }),
        (v) => ({
          action: { command: "say", text: v.text, mode: v.mode },
          endOnSuccess: v.endOnSuccess,
          passTo: v.passTurnTo,
        }),
      );
    if (!pending)
      add(
        "call_out",
        "その場で見かけたのに、nearbyに人物として載っていない人や動物（店の手伝い、通りがかりの住民など）に声をかけて、この場に呼び込む。名前で知っている人物は呼び込めない。nearbyに載っていればworld_commandのcontactで合流し、載っていなければその人のいる場所へ移る。話す・取引するには、先に同席者にする。呼び込みは判定され、SPを1使う。",
        z.object({
          text: message.describe("相手への声かけ"),
          mode,
          callees: z
            .array(InstantNpcProposal)
            .min(1)
            .describe(
              "呼び込む相手を見た目や役目で30字までの呼び名にする。持ち物があればname、descriptionに呼び名と人物像、itemsに品ごとの呼称と個数を指定する。",
            ),
        }),
        (v) => ({
          action: {
            command: "say",
            text: v.text,
            mode: v.mode,
            instantNpcs: v.callees,
          },
          endOnSuccess: false,
        }),
      );
    if (peers.length)
      add(
        "oppose_person",
        "同席者が抵抗し得る行為を試み、結果を判定にかける。descriptionには相手に起こる状態を指定する。期限、解除条件、制限や移動を伴うときは、同じ相手のeffectsに添える。判定が確定すると手番が終わり、次は相手の手番になる。",
        NpcAction.shape.effect
          .unwrap()
          .omit({ state: true, revisions: true })
          .extend({
            targetId: z.enum(peers),
            text: message.describe(
              "自分が試みる行為。相手の反応や判定は決めない。",
            ),
            description: message.describe("成功した場合に相手に生じる状態。"),
          }),
        (proposal) => {
          const action = { type: "oppose" as const, ...proposal };
          return {
            endOnSuccess: true,
            action: {
              command: "apply",
              action,
              expectedSp: applicationSp(action),
              dependencies: [],
            },
          };
        },
      );
    // 本人を知っている場所へ向かわせる。IDがなければ、サーバーが名前から場所の記録に結ぶ。
    const goTo = (
      actorId: string,
      placeId: string | undefined,
      name: string,
      text: string,
    ) => {
      const action: WorldApplication = {
        type: "direct",
        text,
        operations: [
          {
            type: "locate",
            subjectId: actorId,
            text: name,
            aboutIds: placeId ? [placeId] : [],
          },
        ],
      };
      return {
        action: {
          command: "apply" as const,
          action,
          expectedSp: applicationSp(action),
          dependencies: [],
        },
        endOnSuccess: true,
      };
    };
    if (orders)
      add(
        "go_to",
        "名前を知っている場所へ移る。来てほしい、行ってほしいと頼まれて応じるときも使う。nearby.routesに載っていない場所でも、場所の記録があれば移れる。まだ記録のない場所への道を見つけるときだけ、world_commandのexploreを使う。移ると手番が終わる。",
        z.object({
          place: message.describe("場所の名前。記録やメモにある呼び方で書く。"),
          text: message
            .describe("同席者がいれば、立ち去る前にかける言葉。")
            .nullish(),
        }),
        ({ place, text }) =>
          goTo(
            orders.actor,
            undefined,
            place,
            `${text ? `「${text}」と声をかけ、` : ""}${place}へ向かう`,
          ),
      );
    if (home)
      add(
        "return_home",
        `ほかに進める用件がないままホームを離れている。自分のホーム（status.home、${home.name}）へ戻る。出先で過ごすなら、ほかの操作かpass_turnを選ぶ。`,
        z.object({
          text: message
            .describe("同席者がいれば、立ち去る前にかける言葉。")
            .nullish(),
        }),
        ({ text }) =>
          goTo(
            home.actorId,
            home.placeId,
            home.name,
            `${text ? `「${text}」と声をかけ、` : ""}${home.name}へ戻る`,
          ),
      );
    const needPlaces = new Map(
      recovery?.needs.flatMap(({ places }) =>
        places.map(({ id, name }) => [id, name]),
      ),
    );
    if (recovery && needPlaces.size)
      add(
        "seek_need_place",
        `発生中の欲求を、ほかの人たちがよく満たしている場所へ向かう。${recovery.needs
          .map(
            ({ label, places }) =>
              `${label}: ${places.map((p) => p.name).join("、")}。`,
          )
          .join("")}着いたら、その場の人や品から満たす手立てを探す。`,
        z.object({
          placeId: z
            .enum([...needPlaces.keys()] as [string, ...string[]])
            .describe("向かう場所のID"),
        }),
        ({ placeId }) => {
          const name = needPlaces.get(placeId)!;
          return goTo(recovery.actorId, placeId, name, `${name}へ向かう`);
        },
      );
    if (usable)
      add(
        "consume_item",
        "手持ちの品、今いる場所に置かれた品、今いる場所に備わる飲み水などを、自分のために食べる・飲む・使う。品は一つ減り、場所に備わるものは減らない。置かれた品は拾わずに使える。売り物は先に取引する。記録から確かめられる量までしか回復しない。できたかは判定で決まり、結果を見てから次の操作を選べる。",
        z.object({
          item: z
            .uuid()
            .describe(
              "使う品のID。備わるものを使うなら、今いる場所のID（self.material.locationsのdirectPlaceId）",
            ),
          source: message
            .optional()
            .describe(
              "今いる場所を選んだときだけ指定する。飲み水を飲むならdrink、食事をとるならeat、備え付けのものを使うならuse、場所の説明にあるほかの供給ならその名前",
            ),
          need: z
            .enum(usable.needs.map((n) => n.label) as [string, ...string[]])
            .optional()
            .describe("満たす欲求。効果が決まっている品では省ける"),
          restore: z
            .enum(["1", "10", "25", "50", "100"])
            .optional()
            .describe(
              "一回分の量に見合う回復の割合（%）。ごく少量1、ひと口10、一人前25、十分な量50、満量100。効果が決まっている品では省ける",
            ),
          leaves: message
            .optional()
            .describe(
              "使った後に手元へ残る品。空き容器ならcontainer、同じ品の残りならpart、ほかは手持ちの品の名前。何も残らなければ省く",
            ),
          text: message
            .optional()
            .describe("品を使うときの本人の様子や言葉。場所のものでは使わない"),
        }),
        ({ text, ...picks }) => {
          const action = chosenCommand(usable, picks);
          // 場所の供給では申請文も判定に渡るので、本人の描写を混ぜない。
          if (
            text &&
            action.command === "apply" &&
            action.action.type === "direct" &&
            usedItem(action)?.count
          )
            action.action.text = text + action.action.text;
          return { action, endOnSuccess: false };
        },
      );
    if (peers.length)
      add(
        "examine",
        "今いる場所、道でつながる隣の場所、その場にある物、手持ちの品、同席者を自分の目で調べ、記録に残っている説明・記載・状態・物と個数を読む。記録に無いことは分からない。結果を見てから返事や次の操作を選べる。",
        z.object({
          targetId: z.uuid().describe("見る対象のID"),
          text: message.describe("見るときの本人の様子。結果には影響しない"),
          record: ObservationRecord.optional().describe(
            "読む記録の種類。description は説明、states は記載・中身・付いた状態、items はそこにある物と個数。省くと全部",
          ),
        }),
        (v) => ({
          action: { command: "observe", ...v, dependencies: [] },
          endOnSuccess: false,
        }),
      );
    if (growth && peers.length)
      add(
        "start_growth",
        "教える、鍛える、手当てを続けるなど、行動を重ねて身に付く技能や変わる状態の段取りを提案する。口約束だけでは相手の技能や状態は変わらない。予約できるかは判定で決まり、同席者が対象なら相手の承認で予約になる。予約ができたらcontinue_growthで行動を重ねる。運搬・配達・買い出し・手伝いを頼みたいときは、自分か今いる場所を対象にrewardを付けると依頼になり、居合わせた人が要件を満たすたび、手持ちか保管先の品から報酬を払う。",
        z.object({
          targetId: z
            .enum([
              growth.actorId,
              ...peers,
              ...(growth.placeId ? [growth.placeId] : []),
            ])
            .describe(
              "技能が身に付く人物、状態が変わる人物か場所のID。自分でもよい",
            ),
          kind: z
            .enum(["skill", "state"])
            .describe("身に付くのが技能ならskill、状態ならstate"),
          text: message.describe("何をどう重ねていくか。結果は書かない。"),
          result: message.describe(
            "育った先で身に付く技能、または残る状態の文",
          ),
          stages: ReservationStages.describe(
            '2〜4段。それぞれの成果をoutcomeに、必要な行動と回数（by:"action"）や品と個数をneedsに書く。待つ時間はwaitMinutes、成立条件はwhenに条件文と対応する式を添える。各段に少なくとも一つ要件を付ける',
          ),
          reward: z
            .object({
              itemId: z
                .uuid()
                .describe("報酬に出す、手持ちか今いる場所の保管先にある品のID"),
              count: z
                .number()
                .int()
                .positive()
                .describe("行動1回・品1個あたりに払う個数"),
            })
            .optional()
            .describe(
              "依頼の報酬。自分か今いる場所を対象にしたときだけ付けられる",
            ),
        }),
        ({ targetId, kind, text, result, stages, reward }) => ({
          action: apply(
            kind === "skill"
              ? {
                  type: "generate",
                  growth: true,
                  stages,
                  ...(reward && { reward }),
                  plans: [
                    {
                      text,
                      materials: [],
                      operation: {
                        type: "learn",
                        person: targetId,
                        text: result,
                        basis: text,
                      },
                    },
                  ],
                }
              : {
                  type: "state",
                  targetId,
                  text,
                  description: result,
                  growth: true,
                  stages,
                  ...(reward && { reward }),
                },
          ),
          endOnSuccess: false,
        }),
      );
    if (growth?.open.length)
      add(
        "continue_growth",
        `予約に向けた行動を1回行う。${growthList}指定した要件に合う行動が判定に成功したときだけ1回と数える。稽古や世話の約束だけでは進まない。品を用意する行動ならprepare_item・bring_own_itemのgrowthに番号を付け、同じ行動をここで重ねて申請しない。`,
        z.object({
          growth: z
            .int()
            .min(1)
            .max(growth.open.length)
            .describe("進める予約の番号"),
          text: message.describe("今回、実際に行う行動。行動だけなら240字以内"),
          trace: message
            .optional()
            .describe("行動のあと、自分に残る状態。行動だけで終わるときは省く"),
        }),
        (v) => ({
          action: advancing(
            apply({
              type: "state",
              targetId: growth.actorId,
              text: v.text,
              description: v.trace ?? v.text,
              ...(!v.trace && {
                performed: v.text,
                effects: [{ targetId: growth.actorId, states: [] }],
              }),
            }),
            v,
          ),
          endOnSuccess: false,
        }),
      );
    // 同席者がいなくても、未用意の注文があれば、その材料を先に用意できる。
    if (orders && (peers.length || unmade.length))
      add(
        "bring_own_item",
        "自分の暮らしや仕事に当然あるが、手持ちにまだ記録されていない品を、相手に渡す・預ける・見せる前や、注文の品の材料に使う前に、手元へ用意する。品がどこにあり、どう持ってくるかをmethodに書く。買って手に入れるなら、払う品もmethodに書く。用意できたかは判定で決まり、結果を見てから返事や次の操作を選べる。相手の注文で作る・仕入れる品はaccept_orderで引き受ける。",
        z.object({
          itemLabel: message,
          count: z.int().positive().optional(),
          method: message.describe("品がどこにあり、どう手元へ持ってくるか"),
          materials: materials.optional(),
          product,
          ...growthNumber,
        }),
        (v) => ({
          action: advancing(make(v.itemLabel, v.count, v), v),
          endOnSuccess: false,
        }),
      );
    const loose = inventory?.items ?? [];
    if (organize && loose.length) {
      const destinations: string[] = [
        ...organize.storages.map((p) => p.id),
        ...organize.places.map((p) => p.id),
        "discard",
      ];
      add(
        "organize_items",
        "手持ちが持ち枠（belongings.capacity）の上限に達している。手が満杯のままだと、作った品・買う品・受け取る品が手元に入らず、製作・購入・受け取りが断られる。すぐには使わない品を手から離して空きを作る。品ごとに、自分の保管先へ預ける・今いる場所に置く・使わずに捨てる、のどれかを選ぶ。保管先の品は、そこにいれば製作の材料にそのまま使える。置いた品は自分の物でなくなる。",
        z.object({
          items: z
            .array(
              z.object({
                label: z
                  .enum([...new Set(loose.map((i) => i.label))] as [
                    string,
                    ...string[],
                  ])
                  .describe("手放す品の名前。同じ名前の品はまとめて選ぶ"),
                count: z
                  .int()
                  .positive()
                  .describe(
                    "手放す数。個数のある品は個数、同じ名前の品が複数あれば何点か",
                  ),
                to: z
                  .enum(destinations as [string, ...string[]])
                  .describe(
                    [
                      ...organize.storages.map(
                        (p) => `${p.label}へ預けるならそのID`,
                      ),
                      ...organize.places.map(
                        (p) => `${p.label}に置くならそのID`,
                      ),
                      "捨てるならdiscard",
                    ].join("、"),
                  ),
              }),
            )
            .min(1),
        }),
        ({ items }) => {
          // 同じ名前の品を行き先ごとに分けても、同じ品を二度手放さない。
          const used = new Map<string, number>();
          return {
            action: apply({
              type: "direct",
              text: "手持ちの品を整理して手を空ける",
              operations: items.flatMap(({ label, count, to }) => {
                let rest = count;
                return loose.flatMap(
                  (
                    held,
                  ): Extract<
                    WorldApplication,
                    { type: "direct" }
                  >["operations"] => {
                    const left = (held.count ?? 1) - (used.get(held.id) ?? 0);
                    if (held.label !== label || rest <= 0 || left <= 0)
                      return [];
                    const part = Math.min(rest, left);
                    rest -= part;
                    used.set(held.id, (used.get(held.id) ?? 0) + part);
                    const counted = held.count !== undefined && { count: part };
                    return to === "discard"
                      ? [
                          {
                            type: "consume" as const,
                            id: held.id,
                            ...counted,
                            discard: true as const,
                          },
                        ]
                      : [
                          {
                            type: "move" as const,
                            item: held.id,
                            from: organize.actorId,
                            to,
                            ...counted,
                            basis: organize.storages.some((p) => p.id === to)
                              ? "手を空けるために預ける"
                              : "手を空けるために置く",
                          },
                        ];
                  },
                );
              }),
            }),
            endOnSuccess: false,
          };
        },
      );
    }
    // 相手がこの場にいない用件の手番では、手番を渡すだけの選択肢と、
    // 会話で住むと決まった場所を本人のホームにする操作（#1182）を示さない。
    if (!errand) {
      if (settle)
        add(
          "set_home",
          `今いる場所（${settle.place}）を自分のホーム（status.home、今は${settle.home ?? "未登録"}）にする。住み込みや転居、部屋を借りるなどで、これからここで暮らすと決めたときに選ぶ。選んだ後も同じ手番で相手に話せる。泊まる・訪ねる・休む・物を置くだけなら選ばない。この場所を保管先に登録している人がいれば、その人の承認を経てホームが切り替わる。`,
          z.object({}),
          () => ({ action: { command: "home-set" }, endOnSuccess: false }),
        );
      add(
        "list_menu",
        "売る品を品書きに載せる。載せた品は、自分がこの場所にいる間、ほかの人が会話なしで買える。買われるたびに品が用意されて買い手へ、代価が自分へ移るので、手元に在庫がなくても載せられる。paymentLabelには、自分の手持ちにある代価の品の呼称を指定する。同じ呼称の品は新しい条件に置き換わる。載せた品書きはownOffersにあり、やめるときはworld_commandのwithdrawにそのidをapplicationIdとして指定する。",
        ConversationOffer.omit({ buyerId: true }),
        (menu) => ({
          menu,
          action: { command: "say", text: menu.itemLabel, mode: "nonverbal" },
          endOnSuccess: false,
        }),
      );
    }
    add(
      "pass_turn",
      "応じることや自分から行うことがなければ、無言で手番を渡す。",
      z.object({}),
      pass,
    );
    if (earlier) offerInspection();
  }
  if (truncatedItems.length)
    add(
      "read_item_text",
      "手持ちの品のtextにtruncatedがあるとき、続きを読む。offsetとpageにはそのtextの値を指定する。読んだ内容はitemTextに入り、世界は変わらず、手番も使わない。",
      z.object({
        itemId: z.enum(truncatedItems),
        offset: z.int().min(0),
        page: z.int().min(0).max(20),
      }),
      (readItem) => ({
        readItem,
        action: {},
        endOnSuccess: false,
      }),
    );
  add(
    "world_command",
    "commandSchemaの任意の操作を選ぶ。actionがそのコマンドで、requestIdはサーバーが設定する。" +
      (receiving
        ? "receiveのapplicationIdもサーバーが設定する。承認して確定するのはreceiving.previewとchangesの内容だけで、receiving.textは申請者の言い分として確定しない。"
        : ""),
    worldCommand,
    (v) => {
      // 申請の種類がコマンドの位置に来たときも、案はそのまま通常の apply で検証する。
      const { command, ...fields } = v.action;
      if (
        receiving ||
        command !== "generate" ||
        !("plans" in fields) ||
        "type" in fields
      )
        return v;
      return {
        ...v,
        action: { command: "apply", action: { type: command, ...fields } },
      };
    },
  );
  const all = Array.from(operations, ([name, op]) => ({
    name,
    description: op.description,
    parameters: promptSchema(op.parameters),
  }));
  // 同じ拒否が続いたときだけ、用件の相手が不在でも同席者への相談と手番渡しを選べる。
  const replies =
    peers.length && operations.has("communicate")
      ? all.filter(({ name }) => name === "communicate" || name === "pass_turn")
      : [];
  const availableOperations = errand
    ? all.filter(({ name }) => name !== "pass_turn")
    : all;
  return {
    availableOperations,
    replies,
    read(value: unknown, replyOnly = false): Decision | undefined {
      if (!value || typeof value !== "object" || "command" in value)
        return undefined;
      if (!("operation" in value)) return worldCommand.parse(value); // saved pre-operation plans
      const op = operations.get(z.string().parse(value.operation));
      if (
        !op ||
        !(replyOnly ? replies : availableOperations).some(
          ({ name }) => name === value.operation,
        )
      )
        throw new Error("この手番で選べる操作を指定してください");
      return op.decode("args" in value ? value.args : value);
    },
  };
}

// Compare only material that was visible to the NPC at each read. Lists, including
// material that is itself a list, carry only their removed and added items. Items
// whose id is in `witnessed` came from commits the NPC already saw in its scene.
export function visibleMaterialChanges(
  material: unknown,
  latest: unknown,
  witnessed: ReadonlySet<unknown> = new Set(),
): { field: string; before: unknown; after: unknown }[] {
  const fields = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { material: value };
  const before = fields(material),
    after = fields(latest);
  const unseen = (item: unknown) =>
    !witnessed.has((item as { id?: unknown } | null)?.id);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].flatMap((field) => {
    const old = before[field];
    const current = after[field];
    if (canonical(old) === canonical(current)) return [];
    if (Array.isArray(old) && Array.isArray(current)) {
      const oldKeys = new Set(old.map(canonical));
      const currentKeys = new Set(current.map(canonical));
      const removed = old.filter(
        (item) => !currentKeys.has(canonical(item)) && unseen(item),
      );
      const added = current.filter(
        (item) => !oldKeys.has(canonical(item)) && unseen(item),
      );
      return removed.length || added.length
        ? [{ field, before: removed, after: added }]
        : [];
    }
    return [{ field, before: old, after: current }];
  });
}
