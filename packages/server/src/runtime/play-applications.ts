import type pg from "pg";
import type { z } from "zod";
import type {
  DeferredApplication,
  ExchangeOffer,
  ExchangeTerms,
  StockExchangeOffer,
  ItemOutcome,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { RuntimeControl } from "./control.js";
import { homeApprovalMs, type HomeRequest } from "./death-policy.js";
import {
  exchangeMessage,
  exchangeNoticeTable,
  exchangeParties,
  noticeInstantPurchase,
  noticeTrade,
  receiptParties,
  settledBeforeNotices,
  startTradeNotices,
  type TradeParty,
} from "./exchange-notice.js";
import { memoKind, type NoticeKind } from "./notice-category.js";
import { oldTradeNoticeIndexes } from "./old-trade-notice.js";
import {
  isTrade,
  tradeAlreadySettled,
  tradeResultRequired,
} from "./trade-party.js";
import { canReadTradeResponse, recoveredTradeItems } from "./trade-receipt.js";
import { NpcOrchestrator } from "./npc-orchestrator.js";
import { japanTime } from "./state-lifetime.js";
import { changeScope } from "../world/change-scope.js";
import {
  assertDirectChanges,
  receiptDecision,
  commitPlayChange,
  directChangeScope,
  PlayScopeConflict,
  type DirectChangeScope,
} from "./play-change-scope.js";
import {
  BelongingRejected,
  planBelongings,
  checkBelongingCapacity,
  type BelongingOp,
} from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import {
  actionExperience,
  atTime,
  derivedId,
  type Change,
} from "../world/model.js";
import {
  WorldConflict,
  FixedPlaceMovement,
  ReservedStock,
  type Dependency,
  type Receipt as WorldReceipt,
  type WorldContext,
  type WorldStore,
} from "../world/store.js";
import { defineSchema } from "../schema.js";

type Db = Pick<pg.Pool, "query">;
type World = { id: string; at: number };
type Offer = z.infer<typeof ExchangeOffer>;
type Stock = z.infer<typeof StockExchangeOffer>;
// 実物を指定しない品書き。受領のたびに品を作り、代価は売り手へ移る（ADR-154）。
export type Menu = Exclude<Offer, Stock>;
// 掲示板の品を照合するときは、要件と品の呼称に加えて現物の確定記録も照合する。
export type MaterialFit = {
  requirement: string;
  item: string;
  records?: {
    specification?: string;
    origin?: string;
    definition?: string;
    states?: string[];
    inherited?: string[];
  };
};
// 「AかB」と書いた要件には、全文のほか、どちらかの名前の品も合う。「名前：説明」の品は名前の部分でも照らす（ADR-193）。
export const named = (label: string, text: string) =>
  [label, ...label.split("か").map((part) => part.trim())].some(
    (part) => part === text || part === text.split("：")[0],
  );
const menuLimit = 24;
type HandoffOperation = Extract<BelongingOp, { type: "move" }>;
type HandoffItem = {
  itemId: string;
  label: string;
  seriesId: string | null;
  holderId: string | null;
  wholeCount?: number | null;
};
export type Handoff = { operations: HandoffOperation[]; items: HandoffItem[] };
type Share = {
  // 承認を求めずに届ける新しいメモ（ADR-210）。
  memo?: true;
  stateEnd?: { actorId: string; ids: string[] };
  respawnHomeActor?: string;
  text: string;
  preview: string[];
  changes: Change;
  at: number;
  dependencies: Dependency[];
  directScope?: DirectChangeScope;
  items?: ItemOutcome[];
  mergedItemIds?: readonly string[];
  handoff?: Handoff;
  handoffScope?: string;
  trade?: ReceiptTrade;
  // 本人の現物と相手の系列品の交換。承認の時点で代価を決める。
  seriesExchange?: unknown;
};
type Result = {
  applicationId: string;
  state:
    "pending" | "accepted" | "rejected" | "expired" | "withdrawn" | "changed";
  message: string;
  commitId?: string;
  items?: ItemOutcome[];
};
type Row = {
  id: string;
  world_id: string;
  sender: string;
  recipients: string[];
  approved: string[];
  deadline: Date | null;
  share: Share | null;
  offer: Offer | null;
  place: string | null;
  result: Result | null;
};
// 承認の時点で品と代価を決め直す交換（ADR-117、ADR-154）。
export type ReceiptTrade = {
  terms: {
    buyerId: string;
    itemLabel: string;
    count: number;
    paymentLabel?: string;
    paymentCount?: number;
    text?: string | undefined;
  };
  requireVisiblePayment?: boolean;
  buying?: boolean;
  // 申し出の時点で売り手が持っていた品。承認の時点でも手持ちから渡す。
  requireStock?: boolean;
  // 申し出の時点で選んだ現物。同じ呼称の品が増えても、先にこれを使う。
  sources?: string[];
  // 要求の成功で使い切る補助（ADR-202）。
  aids?: unknown;
};
export type ReplanInput = {
  id: string;
  sender: string;
  text: string;
  recipients: string[];
  handoff?: Handoff | undefined;
  trade?: ReceiptTrade | undefined;
  seriesExchange?: unknown;
  items?: ItemOutcome[] | undefined;
};
type ReplanHandoff = (input: ReplanInput & { deadline: string }) => Promise<{
  context: WorldContext;
  changes: Change;
  at: number;
  items?: ItemOutcome[] | undefined;
  mergedItemIds?: readonly string[] | undefined;
}>;
const latest = Number.MAX_SAFE_INTEGER;
const reject = (code: string, message: string): never => {
  throw new AccessError(409, code, message);
};

// 計画してから確定するまでに記録が変わった競合。読み直して計画し直せば通ることがある。
export const movedSincePlan = (error: unknown) =>
  error instanceof WorldConflict &&
  !(
    error instanceof FixedPlaceMovement ||
    error instanceof PlayScopeConflict ||
    error instanceof ReservedStock
  );

export function isHandoffOperation(op: BelongingOp): op is HandoffOperation {
  return op.type === "move";
}

export async function readHandoff(
  context: WorldContext,
  operations: HandoffOperation[],
  expected?: Handoff,
): Promise<Handoff> {
  const wholeItems = new Set(
    operations.filter((op) => op.count === undefined).map((op) => op.item),
  );
  const items = await Promise.all(
    [...new Set(operations.map((op) => op.item))].map(async (itemId) => {
      const node = await context.node(itemId);
      if (node?.kind !== "existence")
        throw new BelongingRejected("受け渡しの対象が見つかりません");
      const incoming = await context.relations(itemId, "has", "in", latest);
      return {
        itemId,
        label: node.text,
        seriesId: node.seriesId ?? null,
        holderId: incoming.find((e) => !e.role)?.source ?? null,
        ...(wholeItems.has(itemId) ? { wholeCount: node.count ?? null } : {}),
      };
    }),
  );
  if (expected) {
    for (const [index, item] of items.entries()) {
      const original = expected.items[index]!;
      if (item.label !== original.label || item.seriesId !== original.seriesId)
        throw new BelongingRejected("受け渡しの対象の呼称か系列が変わりました");
      if (item.holderId !== original.holderId)
        throw new BelongingRejected("受け渡しの対象の保持先が変わりました");
    }
  }
  return { operations, items };
}

export function recordActionExperience(
  changes: Change,
  request: string,
  actor: string,
  at: number,
  text: string,
  affected: readonly string[] = [],
) {
  const event = derivedId(`${request}:experience`);
  const period = { from: at };
  changes.nodes.push({ id: event, kind: "event", text, period });
  changes.edges.push(
    {
      id: derivedId(`${event}:happen`),
      kind: "happen",
      source: actor,
      target: event,
      text: actionExperience,
      period,
    },
    {
      id: derivedId(`${event}:see`),
      kind: "see",
      source: actor,
      target: event,
      period,
    },
  );
  for (const target of affected)
    changes.edges.push(
      {
        id: derivedId(event + ":effect:" + target),
        kind: "effect",
        source: event,
        target,
        period,
      },
      {
        id: derivedId(event + ":see:" + target),
        kind: "see",
        source: target,
        target: event,
        period,
      },
    );
  return event;
}

// 探索で見つけた場所と設計図で建てた場所に、見つけた人・建てた人を記述で残し、本人の経験にもする（ADR-152）。
export function addFounder(
  changes: Change,
  key: string,
  at: number,
  place: { id: string; text: string },
  person: string,
  role: "discoverer" | "builder",
) {
  const script = derivedId(`${key}:${role}`);
  const period = { from: at };
  changes.nodes.push({
    id: script,
    kind: "script",
    text:
      role === "discoverer"
        ? "この場所を最初に見つけた人物"
        : "この場所を建てた人物",
  });
  changes.edges.push(
    {
      id: derivedId(`${script}:content`),
      kind: "status",
      role: "content",
      source: place.id,
      target: script,
      period,
    },
    {
      id: derivedId(`${script}:about`),
      kind: "status",
      role: "about",
      text: role,
      source: script,
      target: person,
      period,
    },
  );
  return recordActionExperience(
    changes,
    key,
    person,
    at,
    role === "discoverer"
      ? `場所「${place.text}」を見つけた。`
      : `設計図で場所「${place.text}」を建てた。`,
  );
}

// 人物の間で渡した品を、確定した内容のまま当事者の経験に残す。
// 申請の根拠や売り込みの文は本人の申告なので、文に含めない。
// 判定に成功した作成は、GMの performed を行為の経験に残す（ADR-128）。
export async function recordItemExperience(
  context: WorldContext,
  changes: Change,
  request: string,
  actor: string,
  at: number,
  items: readonly ItemOutcome[],
  people: ReadonlySet<string>,
) {
  const key = `${request}:items`;
  const event = derivedId(`${key}:experience`);
  if (changes.nodes.some((node) => node.id === event)) return [];
  // 正本にノードを持たない出現個体は、相手としてだけ文に現れる。
  const parties = new Set<string>();
  const name = async (id: string) => {
    const node = await context.node(id);
    if (node) parties.add(id);
    return node?.text ?? "その場の相手";
  };
  await name(actor);
  const lines: string[] = [];
  for (const { label, count, holding, created } of items) {
    if (!holding) continue;
    const item = `「${label}${count ? `×${count}` : ""}」`;
    const { toId } = holding;
    // 会話で合意した売買では、売る品を承認のときに作って相手へ渡す。
    const fromId = created ? actor : holding.fromId;
    if (fromId && fromId !== toId && people.has(fromId) && people.has(toId))
      lines.push(
        `${await name(fromId)}が${await name(toId)}に${item}を渡した。`,
      );
  }
  // 申請者が出現個体なら、ノードのある相手の経験に残す。
  const [owner, ...others] = parties;
  if (!lines.length || !owner) return [];
  recordActionExperience(changes, key, owner, at, lines.join(""));
  for (const person of others)
    for (const kind of ["happen", "see"] as const)
      changes.edges.push({
        id: derivedId(`${event}:${kind}:${person}`),
        kind,
        source: person,
        target: event,
        ...(kind === "happen" ? { text: actionExperience } : {}),
        period: { from: at },
      });
  return [{ eventId: event, ids: items.map(({ itemId }) => itemId) }];
}

export async function itemOutcomeMessage(
  context: WorldContext,
  items: ItemOutcome[],
  viewer?: string,
  mergedItemIds?: readonly string[],
) {
  const name = async (id: string) =>
    id === viewer ? "あなた" : ((await context.node(id))?.text ?? id);
  // 作った品には移した元がない。誰かの持ち物から受け取ったと読めないよう、作ったことだけを示す。
  return (
    await Promise.all(
      items.map(async ({ itemId, label, count, holding, created }) =>
        !holding
          ? ""
          : (created
              ? `「${label}${count ? `×${count}` : ""}」を新しく作りました。`
              : holding.toId === viewer
                ? `「${label}」を手元に置きました。`
                : "") +
            (holding.toId === viewer
              ? ""
              : `「${label}」は${await name(holding.toId)}が持っています。`) +
            (!created && mergedItemIds?.includes(itemId)
              ? `「${label}」は同じ品の束にまとまりました。以後は品ID ${itemId} を使ってください。`
              : ""),
      ),
    )
  ).join("");
}

export class PlayApplications {
  constructor(
    private readonly pool: pg.Pool,
    private readonly store: WorldStore,
    private readonly now: () => Date,
  ) {}

  async setup() {
    await defineSchema(
      this.pool,
      `CREATE TABLE IF NOT EXISTS play_application (
      id uuid PRIMARY KEY REFERENCES bot_request(id),
      world_id uuid NOT NULL REFERENCES world_construction(id),
      sender uuid NOT NULL, recipients uuid[] NOT NULL DEFAULT '{}',
      approved uuid[] NOT NULL DEFAULT '{}',
      deadline timestamptz, share jsonb, offer jsonb, place uuid, result jsonb
    );
    ALTER TABLE play_application ADD COLUMN IF NOT EXISTS at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE play_application ADD COLUMN IF NOT EXISTS reminded boolean NOT NULL DEFAULT false;
    -- 受領を判断できなかった担当NPCと、そのときの担当・行動指針の版（#1743）。
    ALTER TABLE play_application ADD COLUMN IF NOT EXISTS undecided jsonb NOT NULL DEFAULT '{}';
    CREATE INDEX IF NOT EXISTS play_application_sent ON play_application(world_id,sender,at);
    CREATE INDEX IF NOT EXISTS play_application_sender ON play_application(world_id,sender) WHERE result IS NULL;
    CREATE INDEX IF NOT EXISTS play_application_recipients ON play_application USING gin(recipients) WHERE result IS NULL;
    CREATE INDEX IF NOT EXISTS play_application_place ON play_application(world_id,place) WHERE result IS NULL;
    CREATE INDEX IF NOT EXISTS play_application_deadline ON play_application(deadline) WHERE result IS NULL;
    ${exchangeNoticeTable}
    ${oldTradeNoticeIndexes}`,
    );
    await startTradeNotices(this.pool);
  }

  // 退会を消去した人物には、読む人がもういないので作らない（ADR-247）。
  async notice(
    db: Db,
    world: string,
    id: string,
    actors: string[],
    text: string,
    kind: NoticeKind = "system",
  ) {
    for (const actor of new Set(actors))
      await db.query(
        `WITH inserted AS (
           INSERT INTO player_notice (id,world_id,actor_id,created_at,text,kind)
           SELECT $1::uuid,$2::uuid,$3::uuid,$4::timestamptz,$5,$6
           WHERE EXISTS (SELECT 1 FROM world_access WHERE construction_id=$2 AND actor_id=$3)
              OR EXISTS (SELECT 1 FROM bot_npc WHERE world_id=$2 AND actor_id=$3)
           ON CONFLICT DO NOTHING RETURNING actor_id
         ) SELECT pg_notify('gestaloka_turn',$2::text||':'||actor_id::text) FROM inserted`,
        [
          derivedId(`application:${id}:${actor}`),
          world,
          actor,
          this.now(),
          text,
          kind,
        ],
      );
  }

  async send(
    db: Db,
    world: string,
    sender: string,
    id: string,
    deadline: string,
    recipients: string[],
    share: Share & { directScope: DirectChangeScope },
  ) {
    if (new Date(deadline) <= this.now())
      reject("APPLICATION_DEADLINE", "受領期限は未来の日時を指定してください");
    assertDirectChanges(share.directScope, share.changes);
    await db.query(
      "INSERT INTO play_application(id,world_id,sender,deadline,recipients,share,at) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        id,
        world,
        sender,
        deadline,
        recipients,
        {
          ...share,
          ...(share.handoff
            ? { handoffScope: changeScope(share.handoff) }
            : {}),
        },
        this.now(),
      ],
    );
    if (share.memo) return;
    await this.notice(
      db,
      world,
      `${id}:opened`,
      recipients,
      `受領依頼「${share.text}」（申請ID ${id}）があります。受領期限は${japanTime(deadline)}です。未決の申請を確認してください`,
    );
    await NpcOrchestrator.wake(db, world, recipients);
  }

  // ホームの申請を、登録者が後から判断できる受領依頼として送る（ADR-134）。
  homeRequest(db: Db, world: string, sender: string, id: string): HomeRequest {
    return (recipients, text, share) =>
      this.send(
        db,
        world,
        sender,
        id,
        new Date(this.now().getTime() + homeApprovalMs).toISOString(),
        recipients,
        { text, preview: [], ...share },
      );
  }

  // basis は判断する担当と行動指針の版。同じ条件で判断できなかった申請は選ばない。
  async nextReceipt(db: Db, world: string, actor: string, basis: string) {
    const { rows } = await db.query<{
      id: string;
      senderId: string;
      text: string;
    }>(
      `SELECT id,sender AS "senderId",share->>'text' AS text
       FROM play_application WHERE world_id=$1 AND recipients @> ARRAY[$2]::uuid[]
         AND NOT approved @> ARRAY[$2]::uuid[] AND share IS NOT NULL AND result IS NULL AND deadline>$3
         AND undecided->>($2::uuid)::text IS DISTINCT FROM $4
       ORDER BY deadline,id LIMIT 1`,
      [world, actor, this.now(), basis],
    );
    return rows[0];
  }

  // 申請は未決のまま、期限も変えずに残す（#1743）。
  async leaveUndecided(db: Db, id: string, actor: string, basis: string) {
    await db.query(
      "UPDATE play_application SET undecided=undecided||jsonb_build_object($2::text,$3::text) WHERE id=$1 AND result IS NULL",
      [id, actor, basis],
    );
  }

  async receiptContext(
    context: WorldContext,
    world: string,
    actor: string,
    ids: string[],
  ) {
    type Receipt = {
      id: string;
      senderId: string;
      excerpt: string;
    };
    const rows = ids.length
      ? (
          await this.pool.query<Receipt>(
            `SELECT id,sender AS "senderId",left(share->>'text',240) AS excerpt
       FROM play_application WHERE id=ANY($1::uuid[]) AND world_id=$2
         AND recipients @> ARRAY[$3]::uuid[] AND share IS NOT NULL`,
            [ids, world, actor],
          )
        ).rows
      : [];
    return new Map(
      await Promise.all(
        rows.map(
          async ({ id, senderId, excerpt }) =>
            [
              id,
              {
                senderId,
                senderName: (await context.node(senderId))?.text.slice(0, 96),
                excerpt,
              },
            ] as const,
        ),
      ),
    );
  }

  async list(db: Db, world: string, context: WorldContext, actor: string) {
    const { rows } = await db.query<Row>(
      `SELECT * FROM play_application WHERE world_id=$1 AND result IS NULL
       AND (sender=$2 OR recipients @> ARRAY[$2]::uuid[])
       AND (deadline IS NULL OR deadline>$3) ORDER BY deadline,id`,
      [world, actor, this.now()],
    );
    const applications: z.infer<typeof DeferredApplication>[] = [];
    const ownOffers: Offer[] = [];
    for (const row of rows) {
      if (row.offer) ownOffers.push(row.offer);
      if (row.share && row.deadline)
        applications.push({
          id: row.id,
          senderId: row.sender,
          senderName: (await context.node(row.sender))?.text ?? "申請者",
          text: row.share.text,
          deadline: row.deadline.toISOString(),
          awaitingYou:
            row.recipients.includes(actor) && !row.approved.includes(actor),
          preview: row.share.preview,
        });
    }
    return { applications, ownOffers };
  }

  async #finish(
    db: Db,
    row: Row,
    result: Omit<Result, "applicationId">,
    from?: string,
    // 成立した売買の当事者。申請の結果の文は明細を含み、後任も読めるので、本人と確かめられない側にも送らない。
    traders?: TradeParty[],
    recovered = false,
  ): Promise<Result> {
    const outcome = { applicationId: row.id, ...result };
    await db.query("UPDATE play_application SET result=$2 WHERE id=$1", [
      row.id,
      outcome,
    ]);
    if (row.share && from)
      await this.notice(
        db,
        row.world_id,
        `${row.id}:memo`,
        row.recipients,
        `${from}からメモが届きました。「${row.share.text}」（メモID ${row.share.changes.nodes[0]!.id}）`,
        await memoKind(db, row.world_id, row.sender),
      );
    else if (traders)
      await noticeTrade(db, row.world_id, row.id, traders, this.now());
    else if (row.share)
      await this.notice(
        db,
        row.world_id,
        `${row.id}:result`,
        [row.sender, ...row.recipients],
        `「${row.share.text}」（申請ID ${row.id}）。${result.message}`,
      );
    await NpcOrchestrator.event(
      db,
      row.world_id,
      "receipt",
      row.id,
      {
        outcome: result.state,
        ...(!recovered && {
          items: result.items,
          payment: (row.share?.seriesExchange as { payment?: unknown })
            ?.payment,
        }),
      },
      [row.sender, ...row.recipients],
      recovered ? (result.items ?? []) : undefined,
    );
    if (
      row.share &&
      result.state === "accepted" &&
      [...row.share.changes.nodes, ...row.share.changes.revisions].some(
        (node) => node.kind === "script" && node.type === "memo",
      )
    )
      await NpcOrchestrator.memoReceived(
        db,
        row.world_id,
        row.id,
        row.sender,
        row.recipients,
        row.share.text,
      );
    return outcome;
  }

  async #row(db: Db, world: string, id: string) {
    return (
      await db.query<Row>(
        "SELECT * FROM play_application WHERE id=$1 AND world_id=$2 FOR UPDATE",
        [id, world],
      )
    ).rows[0];
  }

  // 承認で成立する売買の当事者のうち、知らせてよい本人。世界の確定より前に求める。
  #traders(
    db: Db,
    { id, world_id, sender, share }: Row,
    approval?: TradeParty,
    settled?: { committedAt: string },
  ) {
    return receiptParties(
      db,
      world_id,
      {
        id,
        sender,
        trade: share?.trade,
        seriesExchange: share?.seriesExchange,
      },
      approval,
      settled,
    );
  }

  async #settled(db: Db, w: World, row: Row, receipt?: WorldReceipt | null) {
    if (row.result) return row.result;
    if (!row.share) return;
    const prior =
      receipt === undefined ? await this.store.receipt(w.id, row.id) : receipt;
    if (prior) return this.#recoverConfirmed(db, w, row, prior);
    if (row.deadline && row.deadline <= this.now())
      return this.#finish(db, row, {
        state: "expired",
        message: "受領期限が過ぎました",
      });
  }

  // 応答を作り直す要求は承認の根拠にしない。確定時の通知か、単件照会と同じ承認記録を使う。
  async #readTradeReceipt(graph: string, id: string) {
    return this.store.receipt(graph, id).catch(() => {
      const { code, message } = tradeResultRequired;
      return reject(code, message);
    });
  }

  async #settledForPlayer(
    db: Db,
    w: World,
    row: Row,
    actor: string,
    user: string | undefined,
    side: "buyer" | "seller",
  ) {
    if (
      !user ||
      !row.share ||
      !isTrade(row.share) ||
      (row.result && row.result.state !== "accepted")
    )
      return this.#settled(db, w, row);
    const prior = await this.#readTradeReceipt(w.id, row.id);
    const settled = await this.#settled(db, w, row, prior ?? null);
    if (settled?.state !== "accepted") return settled;
    if (!prior)
      return reject(tradeResultRequired.code, tradeResultRequired.message);
    const entitled = await canReadTradeResponse(
      db,
      { world: row.world_id, actor, user, id: row.id },
      prior.committedAt,
      side === "seller",
    );
    // 確定を読み直した結果は、後から送った承認の根拠にしない。
    // 本人の裏付けがなければ、後処理を保存してから断るための結果を返す。
    return entitled
      ? { ...settled, state: "confirmed" as const }
      : { state: "confirmed" as const, ...tradeAlreadySettled };
  }

  async checkSavedReceipt(
    db: Db,
    world: string,
    actor: string,
    id: string,
    user: string,
    side: "buyer" | "seller",
  ) {
    const {
      rows: [application],
    } = await db.query<{ graph: string; share: Share | null }>(
      `SELECT c.world_id AS graph,a.share FROM play_application a
       JOIN world_construction c ON c.id=a.world_id
       WHERE a.id=$1 AND a.world_id=$2 AND ${side === "seller" ? "a.sender=$3" : "$3=ANY(a.recipients)"}`,
      [id, world, actor],
    );
    if (!application?.share || !isTrade(application.share)) return;
    const prior = await this.#readTradeReceipt(application.graph, id);
    if (!prior)
      return reject(tradeResultRequired.code, tradeResultRequired.message);
    if (
      !(await canReadTradeResponse(
        db,
        { world, actor, user, id },
        prior.committedAt,
        side === "seller",
      ))
    )
      reject(tradeAlreadySettled.code, tradeAlreadySettled.message);
    return true;
  }

  // 本人の判断を待つ、時間差の申請の保存した内容。
  async awaiting(world: string, actor: string, id: string) {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM play_application WHERE world_id=$1 AND id=$2 AND result IS NULL
       AND deadline>$4 AND $3=ANY(recipients) AND NOT $3=ANY(approved)`,
      [world, id, actor, this.now()],
    );
    const row = rows[0];
    return row?.share
      ? { ...row.share, id, sender: row.sender, recipients: row.recipients }
      : undefined;
  }

  // 本人が受領する申し出が、世界で成立したか。受領者でない人には、成立の有無を見分けさせない。
  async received(world: string, graph: string, actor: string, id: string) {
    const { rowCount } = await this.pool.query(
      "SELECT 1 FROM play_application WHERE id=$1 AND world_id=$2 AND $3=ANY(recipients)",
      [id, world, actor],
    );
    return !!rowCount && !!(await this.store.receipt(graph, id));
  }

  async recoverTradeReceipt(
    db: Db,
    world: string,
    w: World,
    actor: string,
    receipt: WorldReceipt,
  ) {
    const row = await this.#row(db, world, receipt.commitId);
    if (!row?.share || !isTrade(row.share) || !row.recipients.includes(actor))
      return;
    return row.result ?? this.#recoverConfirmed(db, w, row, receipt);
  }

  async #recoverConfirmed(db: Db, w: World, row: Row, receipt: WorldReceipt) {
    const traders = await this.#traders(db, row, undefined, receipt);
    if (!row.share || !isTrade(row.share))
      return this.#confirmed(db, w, row, receipt.commitId, traders);
    const items = await recoveredTradeItems(this.store, w.id, receipt, {
      sender: row.sender,
      recipients: row.recipients,
      trade: row.share.trade,
      seriesExchange: row.share.seriesExchange,
    }).catch(() => []);
    return this.#confirmed(db, w, row, receipt.commitId, traders, items, true);
  }

  // 受け渡しは確定時に計画し直すので、物品の行き先はその計画の結果を示す。
  async #confirmed(
    db: Db,
    w: World,
    row: Row,
    commitId: string,
    traders: TradeParty[] | undefined,
    items = row.share?.items,
    recovered = false,
    mergedItemIds?: readonly string[],
  ) {
    const context = this.store.context(w.id),
      memo = row.share?.memo;
    return this.#finish(
      db,
      row,
      {
        state: "accepted",
        commitId,
        ...(items?.length || recovered ? { items: items ?? [] } : {}),
        message: items?.length
          ? await itemOutcomeMessage(context, items, undefined, mergedItemIds)
          : recovered
            ? "この売買はすでに成立しています。現在の所持品などで結果を確認してください"
            : memo
              ? "メモを届けました"
              : "全員が承認し、申請を確定しました",
      },
      memo && ((await context.node(row.sender))?.text ?? "ほかの人物"),
      traders,
      recovered,
    );
  }

  async receive(
    db: Db,
    world: string,
    w: World,
    actor: string,
    id: string,
    accept: boolean,
    replan: ReplanHandoff,
    approval?: { source: string; user: string },
  ) {
    const row = await this.#row(db, world, id);
    if (!row?.share || !row.recipients.includes(actor)) return;
    const share = row.share;
    const settledResult = () =>
      this.#settledForPlayer(db, w, row, actor, approval?.user, "buyer");
    const settled = await settledResult();
    if (settled) return settled;
    const decision = await receiptDecision(
      { ...share, recipients: row.recipients, decided: row.approved },
      { actor, accept },
      share.handoffScope
        ? [share.handoffScope, share.handoff ?? null]
        : undefined,
    );
    if (decision.state === "waiting") {
      await db.query("UPDATE play_application SET approved=$2 WHERE id=$1", [
        id,
        decision.decided,
      ]);
      return {
        applicationId: id,
        state: "pending",
        message: "ほかの受領者の判断を待っています",
      } satisfies Result;
    }
    if (decision.state === "rejected")
      return this.#finish(db, row, {
        state: "rejected",
        message: "受領者が申請を却下しました",
      });
    const storedScope = share.directScope ?? directChangeScope(share.changes);
    const traders = await this.#traders(
      db,
      row,
      approval && { actorId: actor, ...approval },
    );
    let items = share.items;
    let mergedItemIds: readonly string[] | undefined;
    // 受け渡しと交換は、承認の時点の状態で計画し直す。
    const replanned = !!(share.handoff ?? share.trade ?? share.seriesExchange);
    for (let attempt = 0; ; attempt++) {
      try {
        if (decision.state !== "ready") throw new PlayScopeConflict();
        const plan = replanned
          ? await replan({
              id,
              sender: row.sender,
              text: share.text,
              deadline: row.deadline!.toISOString(),
              recipients: row.recipients,
              handoff: share.handoff,
              trade: share.trade,
              seriesExchange: share.seriesExchange,
              items: share.items,
            })
          : {
              context: this.store.context(w.id, share.dependencies),
              changes: share.changes,
              at: Math.max(w.at, share.at),
              mergedItemIds: share.mergedItemIds,
            };
        const { context, changes, at } = plan;
        if (plan.items) items = plan.items;
        await commitPlayChange(
          this.store,
          await this.store.claim(w.id, id),
          context,
          {
            commitId: id,
            at,
            changes: atTime(changes, at, true),
            ...(share.stateEnd ? { stateEnd: share.stateEnd } : {}),
            ...(share.respawnHomeActor
              ? { respawnHomeActor: share.respawnHomeActor }
              : {}),
            playerAction: true,
          },
          replanned ? directChangeScope(changes) : storedScope,
          true,
        );
        mergedItemIds = plan.mergedItemIds;
        break;
      } catch (error) {
        if (replanned && movedSincePlan(error)) {
          const result = await settledResult();
          if (result) return result;
          if (attempt === 0) continue;
          reject(
            "WORLD_CHANGED",
            "受領処理中に状態が変わりました。同じ受領要求を再送してください",
          );
        }
        if (!(
          error instanceof WorldConflict ||
          (replanned &&
            (error instanceof BelongingRejected ||
              error instanceof AccessError))
        ))
          throw error;
        return this.#finish(db, row, {
          state: "changed",
          message:
            error instanceof BelongingRejected ||
            error instanceof AccessError ||
            !movedSincePlan(error)
              ? `${error.message.replace(/。$/, "")}。対象を確認して申請し直してください`
              : "申請時の前提が変わりました。対象を確認して申請し直してください",
        });
      }
    }
    return this.#confirmed(
      db,
      w,
      row,
      id,
      traders,
      items,
      false,
      mergedItemIds,
    );
  }

  async withdraw(
    db: Db,
    world: string,
    w: World,
    actor: string,
    id: string,
    user: string,
  ) {
    const row = await this.#row(db, world, id);
    if (row?.sender !== actor)
      return reject(
        "APPLICATION_NOT_FOUND",
        "本人が出した申請を指定してください",
      );
    return (
      (await this.#settledForPlayer(db, w, row, actor, user, "seller")) ??
      this.#finish(db, row, {
        state: "withdrawn",
        message: "申請を取り下げました",
      })
    );
  }

  async expire(world?: string) {
    await this.#remind(world);
    const { rows } = await this.pool.query<{
      id: string;
      world_id: string;
      graph_id: string;
    }>(
      `SELECT a.id,a.world_id,w.world_id AS graph_id FROM play_application a
       JOIN world_construction w ON w.id=a.world_id
       WHERE a.result IS NULL AND a.deadline<=$1 AND ($2::uuid IS NULL OR a.world_id=$2)
       ORDER BY a.deadline,a.id`,
      [this.now(), world ?? null],
    );
    for (const { id, world_id, graph_id } of rows) {
      if (
        !(await RuntimeControl.runWhenActive(this.pool, async (db) => {
          const row = await this.#row(db, world_id, id);
          if (row) await this.#settled(db, { id: graph_id, at: 0 }, row);
        }))
      )
        return;
    }
  }

  // 期限の24時間前（申請から期限まで48時間未満なら中間）に、申請者と未回答の受領者へ一度だけ知らせ直す（ADR-192）。
  async #remind(world?: string) {
    await RuntimeControl.runWhenActive(this.pool, async (db) => {
      const { rows } = await db.query<Row>(
        `UPDATE play_application SET reminded=true WHERE id IN (
           SELECT id FROM play_application WHERE result IS NULL AND share IS NOT NULL AND NOT reminded
           AND deadline>$1 AND deadline<=$1::timestamptz+interval '24 hours'
           AND deadline-LEAST(interval '24 hours',(deadline-at)/2)<=$1
           AND ($2::uuid IS NULL OR world_id=$2)
           ORDER BY deadline,id LIMIT 100 FOR UPDATE SKIP LOCKED
         ) RETURNING *`,
        [this.now(), world ?? null],
      );
      for (const row of rows) {
        const until = `「${row.share!.text}」（申請ID ${row.id}）の受領期限は${japanTime(row.deadline!.toISOString())}です。`;
        await this.notice(
          db,
          row.world_id,
          `${row.id}:remind`,
          [row.sender],
          `${until}それまでに受け取られなければ不成立になります。待たないときは申請を取り下げられます`,
        );
        await this.notice(
          db,
          row.world_id,
          `${row.id}:remind`,
          row.recipients.filter((actor) => !row.approved.includes(actor)),
          `${until}それまでに未決の申請から受け取るか断ってください`,
        );
      }
    });
  }

  async #held(
    context: WorldContext,
    itemId: string,
    holder: string,
    count: number,
  ) {
    const item = await context.node(itemId);
    if (
      item?.kind === "existence" &&
      (item.count ?? 1) >= count &&
      (await context.relations(itemId, "has", "in", latest)).some(
        (edge) => !edge.role && edge.source === holder,
      )
    )
      return item;
  }

  // 売り手が登録した保管先で、その場所にあるもの。品物は保管先が持つ物。
  async #stock(context: WorldContext, offer: Stock, place: string) {
    const storage = await context.relations(
      offer.storageId,
      "has",
      "in",
      latest,
    );
    if (
      storage.some((e) => e.role === "use" && e.source === offer.sellerId) &&
      (offer.storageId === place ||
        (await directPlaces(context, offer.storageId))[0] === place)
    )
      return this.#held(context, offer.itemId, offer.storageId, offer.count);
  }

  async offer(
    db: Db,
    world: string,
    context: WorldContext,
    sellerId: string,
    id: string,
    terms: z.infer<typeof ExchangeTerms>,
  ) {
    const place = (await directPlaces(context, sellerId))[0],
      offer: Stock = { ...terms, id, sellerId, itemLabel: "" },
      item = place && (await this.#stock(context, offer, place));
    if (!place || !item || !item.text.trim())
      return reject(
        "EXCHANGE_STOCK",
        "この場所で本人が登録した保管先と、そこにある在庫を指定してください",
      );
    offer.itemLabel = item.text;
    await context.validate();
    await this.publishOffer(db, world, place, offer);
    return offer;
  }

  async publishOffer(db: Db, world: string, place: string, offer: Offer) {
    await db.query(
      "INSERT INTO play_application(id,world_id,sender,offer,place) VALUES($1,$2,$3,$4,$5)",
      [offer.id, world, offer.sellerId, offer, place],
    );
  }

  // 品書きに載せる。同じ呼称は新しい条件に置き換え、売り手1人の上限では載せた時刻が最も古いものを外す。
  async listMenu(db: Db, world: string, context: WorldContext, menu: Menu) {
    const [place] = await directPlaces(context, menu.sellerId);
    if (!place) return;
    await db.query(
      `UPDATE play_application a SET result=jsonb_build_object('applicationId',a.id,'state','withdrawn','message','品書きを載せ替えました')
       FROM (SELECT id,offer->>'itemLabel'=$3 AS same,row_number() OVER (PARTITION BY offer->>'itemLabel'=$3 ORDER BY at DESC,id) AS n
         FROM play_application WHERE world_id=$1 AND sender=$2 AND result IS NULL AND offer ? 'createsItem') m
       WHERE a.id=m.id AND (m.same OR m.n>=$4)`,
      [world, menu.sellerId, menu.itemLabel, menuLimit],
    );
    await this.publishOffer(db, world, place, menu);
    return menu;
  }

  // 在庫の交換は保管先に実物がある間、品書きは売り手がその場所にいる間だけ受けられる。
  async #open(context: WorldContext, offer: Offer, place: string) {
    return "itemId" in offer
      ? (await this.#stock(context, offer, place))?.text === offer.itemLabel
      : (await directPlaces(context, offer.sellerId))[0] === place;
  }

  async offers(db: Db, world: string, context: WorldContext, actor: string) {
    const [place] = await directPlaces(context, actor);
    if (!place) return [];
    const { rows } = await db.query<{ offer: Offer }>(
      "SELECT offer FROM play_application WHERE world_id=$1 AND place=$2 AND result IS NULL ORDER BY id",
      [world, place],
    );
    const visible: Offer[] = [];
    for (const { offer } of rows)
      if (await this.#open(context, offer, place)) visible.push(offer);
    return visible;
  }

  // 系列のない条件の代価が呼称と合わないときに、判断モデルへ尋ねる組。ロックの前に読む。
  async paymentFit(world: string, w: World, id: string, paymentItemId: string) {
    const offer = (
      await this.pool.query<{ offer: Offer }>(
        "SELECT offer FROM play_application WHERE id=$1 AND world_id=$2 AND offer IS NOT NULL",
        [id, world],
      )
    ).rows[0]?.offer;
    const item = await this.store.context(w.id).node(paymentItemId);
    if (
      offer &&
      !offer.paymentSeriesId &&
      item?.kind === "existence" &&
      !named(offer.paymentLabel, item.text)
    )
      return { requirement: offer.paymentLabel, item: item.text };
  }

  async exchange(
    db: Db,
    world: string,
    w: World,
    buyer: string,
    user: string | undefined,
    request: string,
    id: string,
    paymentItemId: string,
    trade?: z.infer<typeof ExchangeOffer>,
    fit?: MaterialFit,
    confirmed?: WorldReceipt,
  ) {
    const row = trade ? undefined : await this.#row(db, world, id),
      offer = trade ?? row?.offer;
    if (!offer || (row && (!row.place || row.sender === buyer)))
      return reject(
        "EXCHANGE_NOT_AVAILABLE",
        "ここで受領できる交換を指定してください",
      );
    const context = this.store.context(w.id),
      prior = confirmed ?? (await this.store.receipt(w.id, request));
    const earlier = !!row && (await settledBeforeNotices(db, prior));
    const own = row
      ? await exchangeParties(
          db,
          world,
          { actorId: offer.sellerId, source: offer.id },
          { actorId: buyer, source: request, user: prior ? undefined : user },
          prior,
          earlier,
          "itemId" in offer,
        )
      : [];
    if (!prior) {
      if (
        row &&
        (row.result || (await directPlaces(context, buyer))[0] !== row.place)
      )
        return reject(
          "EXCHANGE_NOT_AVAILABLE",
          "交換条件を公開している場所で受領してください",
        );
      const item =
        "itemId" in offer
          ? await (row
              ? this.#stock(context, offer, row.place!)
              : this.#held(context, offer.itemId, offer.sellerId, offer.count))
          : undefined;
      if ("itemId" in offer && item?.text !== offer.itemLabel)
        return reject("EXCHANGE_STOCK", "売り手の在庫が変わりました");
      if (
        row &&
        !("itemId" in offer) &&
        !(await this.#open(context, offer, row.place!))
      )
        return reject(
          "EXCHANGE_NOT_AVAILABLE",
          "売り手がこの場所にいる間だけ受領できます",
        );
      const payment = await this.#held(
        context,
        paymentItemId,
        buyer,
        offer.paymentCount,
      );
      // 系列のない条件は、呼称か判断モデルが合うと答えた品で払える（ADR-191）。
      if (
        !payment ||
        (offer.paymentSeriesId
          ? payment.seriesId !== offer.paymentSeriesId
          : !named(offer.paymentLabel, payment.text) &&
            (fit?.requirement !== offer.paymentLabel ||
              fit.item !== payment.text))
      )
        return reject(
          "EXCHANGE_PAYMENT",
          offer.paymentSeriesId
            ? "提示された系列と個数を満たす、本人の手持ちの品を指定してください"
            : `「${offer.paymentLabel}」に当たり、個数を満たす本人の手持ちの品を指定してください`,
        );
      const basis = offer.text;
      const paymentUnits = payment.count ? { count: offer.paymentCount } : {};
      const ops: BelongingOp[] = [
        item
          ? {
              type: "move",
              item: item.id,
              from: offer.storageId,
              to: buyer,
              ...(item.count ? { count: offer.count } : {}),
              basis,
            }
          : {
              type: "create",
              label: offer.itemLabel,
              count: offer.count,
              holder: buyer,
              basis,
            },
        // 記録を持たない出現個体は品を持てないので、受け取った代価はなくなる。
        item || row
          ? {
              type: "move",
              item: payment.id,
              from: buyer,
              to: offer.storageId,
              ...paymentUnits,
              basis,
            }
          : { type: "consume", id: payment.id, ...paymentUnits },
      ];
      try {
        if (item) await context.assertMovable(item.id);
        await context.assertMovable(payment.id);
        const plan = await planBelongings(context, request, w.at, ops);
        await checkBelongingCapacity(
          context,
          request,
          plan.at,
          plan.changes,
          ops,
        );
        const experienceReferences = await recordItemExperience(
          this.store.context(w.id),
          plan.changes,
          request,
          buyer,
          plan.at,
          [
            {
              itemId: item?.id ?? derivedId(`${request}:0:node`),
              label: offer.itemLabel,
              count: offer.count,
              holding: { fromId: offer.sellerId, toId: buyer },
            },
            {
              itemId: payment.id,
              label: offer.paymentLabel,
              count: offer.paymentCount,
              holding: { fromId: buyer, toId: offer.sellerId },
            },
          ],
          new Set([offer.sellerId, buyer]),
        );
        const scope = directChangeScope(plan.changes);
        await commitPlayChange(
          this.store,
          await this.store.claim(w.id, request),
          context,
          {
            commitId: request,
            ...plan,
            experienceReferences,
            playerAction: true,
          },
          scope,
          true,
        );
      } catch (error) {
        if (!(
          error instanceof BelongingRejected || error instanceof WorldConflict
        ))
          throw error;
        return reject(
          "EXCHANGE_CHANGED",
          "交換に使う品の状態が変わりました。品物を確認し直してください",
        );
      }
    }
    const text = exchangeMessage(offer);
    // 成立時の本人を確かめられない側には知らせない。
    if (row) {
      await noticeTrade(db, world, request, own, this.now(), offer.id);
      if (earlier)
        await this.notice(db, world, `${request}:exchange`, [buyer], text);
    } else if (!prior && user) {
      await noticeInstantPurchase(db, world, buyer, request, user, this.now());
    }
    return {
      sellerId: offer.sellerId,
      result: {
        state: "accepted",
        commitId: request,
        offerId: id,
        message: text,
      },
    };
  }
}
