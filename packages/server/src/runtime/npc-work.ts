import {
  applicationSp,
  ConversationOffer,
  PlaySearch,
  type NpcTaskChoice,
  type PlayerPlayCommand,
  type WorldApplication,
} from "@gestaloka/contracts";
import { z } from "zod";
import { canonical } from "../llm/prompt.js";
import type { Dependency } from "../world/store.js";
import type {
  NpcTaskRow,
  OrderAction,
  OrderRequest,
} from "./npc-orchestrator.js";

// モデルへ示す形。書式の正規表現とサーバーが設定する項目は、応答の検証だけが使う。
export function promptSchema(
  type: z.ZodType,
  serverSet: string[] = [],
): unknown {
  const trim = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(trim)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).flatMap(([key, item]) =>
              key === "$schema" ||
              serverSet.includes(key) ||
              (key === "pattern" && "format" in value)
                ? []
                : [
                    [
                      key,
                      key === "required" && Array.isArray(item)
                        ? item.filter((name) => !serverSet.includes(name))
                        : trim(item),
                    ],
                  ],
            ),
          )
        : value;
  return trim(z.toJSONSchema(type));
}

// seek is an adjudicated action. It has no material to read back to a recipient.
const query = z.union(
  PlaySearch.options.filter((q) => q.shape.kind.value !== "seek"),
);
// self と surroundings は手番の入力に毎回入る。確認に選ぶと同じ資料の読み直しになる。
const inspectable = z.union(
  query.options.filter(
    (q) => !["self", "surroundings"].includes(q.shape.kind.value),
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
  offer?: z.infer<typeof ConversationOffer>;
  recipient?: string;
  reportReadId?: string;
  task?: z.infer<typeof NpcTaskChoice>;
  orderAction?: OrderAction;
  orderRead?: { id: string; version: number };
  orderLookup?: { customerId: string; itemLabel: string };
  readItem?: { itemId: string; offset: number; page: number };
};
const item = z.object({
  id: z.uuid(),
  label: message,
  count: z.int().positive().optional(),
});
const supplies = z.object({
  belongings: z.object({
    items: z.array(item),
    storages: z.array(z.object({ id: z.uuid(), items: z.array(item) })),
  }),
});
const carried = z.object({
  subjects: z.array(z.object({ id: z.uuid(), held: z.array(item) })),
});
export function orderStatus(row: NpcTaskRow) {
  const book = row.order_record!;
  const label = row.proof?.kind === "item" ? row.proof.label : row.purpose;
  if (book.receipt?.confirmation)
    return `「${label}」の注文は、注文主が持つ「${book.receipt.label}」を充てて済んでいます。`;
  if (book.receipt?.itemId)
    return `「${label}」は用意を終え、注文主が受け取りました。`;
  if (row.state === "cancelled")
    return `「${label}」の注文は取り消されています。`;
  if (book.receipt?.outcome === "pending")
    return `「${label}」は用意済みで、注文主の受領を待っています。`;
  if (book.receipt)
    return `「${label}」は用意済みですが、前回の引き渡しは成立しませんでした。`;
  if (book.production?.itemId)
    return `「${label}」は用意済みです。注文主の受領はまだ確認されていません。`;
  if (book.production?.outcome === "pending")
    return `「${label}」は手配済みで、到着を待っています。`;
  if (book.production)
    return `「${label}」を用意しようとしましたが、現物は確認できていません。`;
  return `「${label}」は受注済みです。用意できた記録はまだありません。`;
}

export function orderReport(row: NpcTaskRow) {
  const production = row.order_record?.production;
  const status = orderStatus(row);
  return production?.itemId && production.method
    ? `${status}\n記録には「${production.method}」とあります。`
    : status;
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
  row: NpcTaskRow | undefined,
  input: z.infer<typeof PlayerPlayCommand>,
  self: unknown,
): Pick<Decision, "orderAction" | "task"> | undefined {
  const proof = row?.proof;
  if (
    !row?.order_record ||
    row.state !== "ready" ||
    proof?.kind !== "item" ||
    input.command !== "apply"
  )
    return;
  const action = input.action;
  const make =
    !row.order_record.production?.itemId &&
    action.type === "generate" &&
    "plans" in action &&
    action.plans.find(
      ({ operation: o }) =>
        o.type === "create" &&
        o.holder === row.actor_id &&
        o.label === proof.label &&
        (o.count ?? 1) >= (proof.count ?? 1),
    );
  const handoff =
    action.type === "direct" &&
    action.operations.find(
      (o) =>
        o.type === "move" &&
        o.from === row.actor_id &&
        o.to === proof.toId &&
        o.item === row.order_record?.production?.itemId,
    );
  if (!make && !handoff) return;
  // An omitted move count means the whole stack. Bind that count to the
  // submitted move so the receipt proves how many left the NPC's hands.
  if (handoff && handoff.type === "move" && handoff.count === undefined) {
    const held = supplies
      .safeParse(self)
      .data?.belongings.items.find((i) => i.id === handoff.item);
    if (held?.count !== undefined) handoff.count = held.count;
  }
  return {
    orderAction: { kind: make ? "production" : "receipt" },
    task: orderProgress(
      row,
      make ? make.text : "注文の現物を引き渡す",
      make ? "ready" : "completed",
    ),
  };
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
    selected?: NpcTaskRow | undefined;
    recent: NpcTaskRow[];
    self: unknown;
    nearby: unknown;
    requests: OrderRequest[];
  },
  truncatedItems: string[] = [],
  alone = false,
  home?: { actorId: string; placeId: string; name: string },
  offered: string[] = [],
) {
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
    if (orders?.requests.length) {
      add(
        "accept_order",
        "相手が注文した品を用意して後で本人に渡すと引き受ける。自分で作る品にも、仕入れて渡す品にも使う。受諾の返答と注文の記帳を同時に確定する。条件を尋ねる、断る場合はcommunicate。",
        z.object({
          requestRef: z
            .enum(orders.requests.map((r) => r.ref))
            .describe("依頼を受けた相手の発言の参照番号"),
          itemLabel: message.describe(
            "注文で呼ばれた納品物の名前。仕上げ等の条件はtermsに書く。",
          ),
          count: z.int().positive().optional(),
          terms: message.describe(
            "相手と合意した材料、費用、仕上げ、受け渡しなどの条件",
          ),
          text: message.describe("相手に伝える本人の受諾の言葉"),
          mode: mode.optional(),
        }),
        ({ requestRef, itemLabel, count, terms, text, mode }) => {
          const request = orders.requests.find((r) => r.ref === requestRef)!;
          return {
            action: { command: "say", text, mode: mode ?? "voice" },
            endOnSuccess: true,
            orderAction: { kind: "accept", request },
            task: {
              action: "create",
              kind: "work",
              purpose: `${itemLabel}を用意する`,
              terms,
              completion: "注文主が現物を受領する",
              counterpartId: request.customerId,
              proof: {
                kind: "item",
                toId: request.customerId,
                label: itemLabel,
                ...(count && { count }),
              },
            },
          };
        },
      );
      add(
        "quote_order",
        "記録にない品を頼まれた・尋ねられたときに、注文として引き受けられる条件を相手に示す。値段と届くまでの目安は本人が決める。用意できるかは引き受けた後の手配で決まるので、見込みとして伝える。相手が頼むと答えたらaccept_orderで引き受ける。",
        z.object({
          text: message.describe(
            "相手に伝える本人の言葉。値段、届くまでの目安、受け渡しの条件を入れる。",
          ),
          mode: mode.optional(),
        }),
        ({ text, mode }) => ({
          action: { command: "say", text, mode: mode ?? "voice" },
          endOnSuccess: true,
        }),
      );
    }
    const selected = orders?.selected;
    const proof = selected?.proof;
    if (
      orders &&
      selected?.order_record &&
      proof?.kind === "item" &&
      selected.state === "ready"
    ) {
      const inventory = supplies.safeParse(orders.self).data?.belongings;
      const apply = (action: WorldApplication) => ({
        command: "apply",
        action,
        expectedSp: applicationSp(action),
        dependencies: [],
      });
      const made = selected.order_record.production?.itemId;
      if (!made && inventory) {
        const stock = inventory.storages.flatMap((store) =>
          store.items.map((i) => ({ ...i, holder: store.id })),
        );
        add(
          "craft_order",
          "引き受けた品を実際に用意する。作るなら作り方、仕入れるなら仕入れ方をmethodに書く。用意できたかは判定で決まる。材料を使うなら手持ち・自分の保管先から選び、使わなければ空にする。保管先の材料は必要な個数を先に取り出す。",
          z.object({
            method: message,
            materials: z.array(
              z.object({ id: z.uuid(), count: z.int().positive().optional() }),
            ),
            waitMinutes: z
              .int()
              .positive()
              .optional()
              .describe("作る・届くのに時間がかかる場合の分数"),
          }),
          ({ method, materials, waitMinutes }) => {
            const missing = materials.filter(
              (m) =>
                !inventory.items.some(
                  (i) => i.id === m.id && (i.count ?? 1) >= (m.count ?? 1),
                ),
            );
            const take = missing.map((m) => {
              const source = stock.find(
                (i) => i.id === m.id && (i.count ?? 1) >= (m.count ?? 1),
              );
              if (!source)
                throw new Error("使える材料と数量を指定してください");
              return {
                type: "move" as const,
                item: m.id,
                from: source.holder,
                to: orders.actor,
                ...(source.count !== undefined && { count: m.count ?? 1 }),
                basis: `${proof.label}の材料として取り出す`,
              };
            });
            if (take.length)
              return {
                endOnSuccess: false,
                task: orderProgress(selected, method),
                action: apply({
                  type: "direct",
                  text: `${proof.label}の用意に使う材料を取り出す`,
                  operations: take,
                }),
              };
            return {
              endOnSuccess: false,
              action: apply({
                type: "generate",
                ...(waitMinutes && { waitMinutes }),
                plans: [
                  {
                    text: method,
                    materials,
                    operation: {
                      type: "create",
                      holder: orders.actor,
                      label: proof.label,
                      basis: method,
                      ...(proof.count && { count: proof.count }),
                    },
                  },
                ],
              }),
            };
          },
        );
      }
      const finished = inventory?.items.find(
        (i) => i.id === made && (i.count ?? 1) >= (proof.count ?? 1),
      );
      if (finished && buyers.includes(proof.toId))
        add(
          "handoff_order",
          "用意できた注文の現物を本人に差し出し、受領判断を求める。",
          z.object({
            text: message.describe(
              "相手へ品を差し出す本人の言葉・身振り。受領は相手が決める。",
            ),
          }),
          ({ text }) => ({
            endOnSuccess: true,
            action: apply({
              type: "direct",
              text: `${text}\n${orderStatus(selected)}`,
              operations: [
                {
                  type: "move",
                  item: finished.id,
                  from: orders.actor,
                  to: proof.toId,
                  ...(finished.count !== undefined && {
                    count: proof.count ?? 1,
                  }),
                  basis: selected.terms ?? selected.purpose,
                },
              ],
            }),
          }),
        );
    }
    // 注文主が自分の手元に持つ品を、本人の発言を根拠に注文へ充てる。
    const people = carried.safeParse(orders?.nearby).data?.subjects ?? [];
    const settleable = (orders?.recent ?? []).flatMap((row) => {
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
    if (orders?.recent.length) {
      add(
        "report_order",
        "注文主から品の用意・受領を尋ねられたときに、確定記録を返す。一覧にない品を尋ねられたら注文主と品名で過去の記録を引く。",
        z.union([
          z.object({ orderId: z.enum(orders.recent.map((t) => t.id)) }),
          z.object({ customerId: z.enum(buyers), itemLabel: message }),
        ]),
        (key) => {
          const row =
            "orderId" in key
              ? orders.recent.find((t) => t.id === key.orderId)
              : undefined;
          return {
            endOnSuccess: true,
            ...(row && { orderRead: { id: row.id, version: row.version } }),
            ...("itemLabel" in key && { orderLookup: key }),
            action: {
              command: "say",
              text: row
                ? orderReport(row)
                : "その品名の用意・受領の記録を確認できませんでした。",
            },
          };
        },
      );
    }
    if (earlier && !pending && recheck)
      add(
        "recheck_for_recipient",
        recheck === "changed"
          ? "前回の確認からの変化が、元の問いへの答えや相手の今の判断に関わるときに、内容を調べる。"
          : "届いた再依頼を引き受け、同じ相手のために最新の結果を調べる。",
        z.object({ question: message.optional() }),
        (v) => ({
          inspect: task.parse({
            ...earlier,
            question: v.question ?? earlier.question,
          }),
          action: { command: "search", query: earlier.query },
          endOnSuccess: false,
        }),
      );
    const offerInspection = () => {
      if (pending || !peers.length) return;
      add(
        "inspect_and_reply",
        earlier
          ? "新しい相手か、追加の問いのために調べる。別の根拠が必要なら検索対象を変える。同じ資料を選んだ場合は、前に読めた範囲で新しい問いに答える。"
          : "引き受けた確認を実行する。知りたいこと、調べる対象と、結果を伝える相手のIDを選ぶ。",
        task.extend({ recipient: z.enum(peers), query: inspectable }),
        (v) => {
          const prior =
            earlier?.recipient === v.recipient &&
            canonical(earlier.query) === canonical(v.query) &&
            !recheck
              ? earlier
              : undefined;
          if (prior && !followup) return pass();
          const inspect = task.parse(v);
          return {
            action: { command: "search", query: v.query },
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
    if (buyers.length)
      add(
        "offer_exchange",
        "買い手とその場で合意した品と代価を申し出る。paymentLabelには買い手の手持ちの品の呼称を指定する。買い手が受領すると品を用意して交換が成立する。在庫の現物には保管先を指定する通常のofferを使う。",
        ConversationOffer.extend({ buyerId: z.enum(buyers) }),
        (offer) => ({
          offer,
          action: { command: "say", text: offer.itemLabel, mode: "nonverbal" },
          endOnSuccess: true,
        }),
      );
    // 申し出は相手が受けて成立する。売り手が品を取り出して渡す手順はないので、受けるよう伝えて待つ。
    if (offered.length)
      add(
        "await_acceptance",
        "pendingOffersに出してある申し出について、相手に本人の言葉で伝えて手番を渡す。申し出は相手が受けた時点で成立し、品は代価と引き換えに相手へ渡る。手元にない品は相手が受けたときに用意されるので、今の記録になくてよい。取り出す・手渡す・記録を確かめる手順は要らない。条件を変えるときはoffer_exchangeで新しく申し出る。",
        z.object({
          buyerId: z.enum(offered),
          text: message.describe("相手に実際に伝える本人の言葉"),
        }),
        ({ buyerId, text }) => ({
          action: { command: "say", text },
          endOnSuccess: true,
          passTo: buyerId,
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
    } else if (!alone)
      add(
        "communicate",
        "手元の情報で返事をする、尋ねる、断る、または身振りで伝える。品物を作る・仕入れると引き受ける返答はaccept_orderで記帳する。予告だけでは調べたことにならない。",
        z.object({
          text: message,
          mode,
          endOnSuccess: z.boolean(),
          ...(peers.length > 0 && {
            passTurnTo: z
              .enum(peers)
              .describe(
                "特定の同席者一人に向けた質問または回答で手番を終え、次にその相手の手番にしたいときの相手のID。endOnSuccessがtrueのときに働き、間の同席者の手番は飛ぶ。省略すれば手番順のまま進む。",
              )
              .optional(),
          }),
        }),
        (v) => ({
          action: { command: "say", text: v.text, mode: v.mode },
          endOnSuccess: v.endOnSuccess,
          passTo: (v as { passTurnTo?: string }).passTurnTo,
        }),
      );
    if (peers.length)
      add(
        "oppose_person",
        "同席者が抵抗し得る行為を試み、結果を判定にかける。成立した場合に相手に起こる状態を指定する。",
        z.object({
          endOnSuccess: z.boolean(),
          targetId: z.enum(peers),
          text: message.describe(
            "自分が試みる行為。相手の反応や判定は決めない。",
          ),
          description: message.describe("成功した場合に相手に生じる状態。"),
          replacesStateId: z.uuid().optional(),
        }),
        ({ targetId, text, description, replacesStateId, ...choice }) => {
          const action = {
            type: "oppose" as const,
            targetId,
            text,
            description,
            replacesStateId,
          };
          return {
            ...choice,
            action: {
              command: "apply",
              action,
              expectedSp: applicationSp(action),
              dependencies: [],
            },
          };
        },
      );
    if (home)
      add(
        "return_home",
        `同席者がいなくなった。自分のホーム（status.home、${home.name}）へ戻る。ここに残るならpass_turn。`,
        z.object({}),
        () => {
          const action: WorldApplication = {
            type: "direct",
            text: `${home.name}へ戻る`,
            operations: [
              {
                type: "locate",
                subjectId: home.actorId,
                text: home.name,
                aboutIds: [home.placeId],
              },
            ],
          };
          return {
            action: {
              command: "apply",
              action,
              expectedSp: applicationSp(action),
              dependencies: [],
            },
            endOnSuccess: true,
          };
        },
      );
    if (peers.length)
      add(
        "examine",
        "その場にある物、手持ちの品、同席者を自分の目で見て、記録にまだない今の様子を確かめる。分かることは判定で決まり、結果を見てから返事や次の操作を選べる。",
        z.object({
          targetId: z.uuid().describe("見る対象のID"),
          text: message.describe(
            "何をどう見て、何を確かめたいか。結果は書かない。",
          ),
        }),
        (v) => {
          const action = { type: "observe" as const, ...v };
          return {
            action: {
              command: "apply",
              action,
              expectedSp: applicationSp(action),
              dependencies: [],
            },
            endOnSuccess: false,
          };
        },
      );
    // 渡すと約束した自分の品が記録になければ、通常の物品生成の判定で手元に用意する。
    if (peers.length && orders)
      add(
        "bring_own_item",
        "自分の暮らしや仕事に当然あるが、手持ちにまだ記録されていない品を、相手に渡す・預ける・見せる前に手元へ用意する。品がどこにあり、どう持ってくるかをmethodに書く。用意できたかは判定で決まり、結果を見てから返事や次の操作を選べる。相手の注文で作る・仕入れる品はaccept_orderで引き受ける。",
        z.object({
          itemLabel: message,
          count: z.int().positive().optional(),
          method: message.describe("品がどこにあり、どう手元へ持ってくるか"),
        }),
        ({ itemLabel, count, method }) => {
          const action: WorldApplication = {
            type: "generate",
            plans: [
              {
                text: method,
                materials: [],
                operation: {
                  type: "create",
                  holder: orders.actor,
                  label: itemLabel,
                  basis: method,
                  ...(count && { count }),
                },
              },
            ],
          };
          return {
            action: {
              command: "apply",
              action,
              expectedSp: applicationSp(action),
              dependencies: [],
            },
            endOnSuccess: false,
          };
        },
      );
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
    "commandSchemaの任意の操作を選ぶ。actionがそのコマンドで、requestIdはサーバーが設定する。",
    worldCommand,
    (v) => v,
  );
  return {
    availableOperations: Array.from(operations, ([name, op]) => ({
      name,
      description: op.description,
      parameters: promptSchema(op.parameters),
    })),
    read(value: unknown): Decision | undefined {
      if (!value || typeof value !== "object" || "command" in value)
        return undefined;
      if (!("operation" in value)) return worldCommand.parse(value); // saved pre-operation plans
      const op = operations.get(z.string().parse(value.operation));
      if (!op) throw new Error("この手番で選べる操作を指定してください");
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

// 選択肢のどれにも合わない入力は、種別の合う選択肢の指摘に置き換え、モデルが書いた応答の中の場所を示す。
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
