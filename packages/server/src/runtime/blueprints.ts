import type pg from "pg";
import type { z } from "zod";
import type {
  BlueprintAction,
  BlueprintDraft,
  BlueprintProposal,
  BlueprintPublication,
  StockExchangeOffer,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { Measured } from "../llm/selection.js";
import { atTime, derivedId, type Change } from "../world/model.js";
import { addRoute, directPlaces } from "../world/locations.js";
import {
  planBelongings,
  readItemDescription,
  visibleTo,
  type BelongingOp,
} from "../world/belongings.js";
import {
  WorldConflict,
  type Dependency,
  type ItemReservations,
  type WorldStore,
} from "../world/store.js";
import { canonical } from "../llm/prompt.js";
import {
  addFounder,
  named,
  type MaterialFit,
  type PlayApplications,
} from "./play-applications.js";
import {
  commitPlayChange,
  directChangeScope,
  type DirectChangeScope,
} from "./play-change-scope.js";
import { deliverPickups } from "./storage-transfers.js";
import { InventoryCapacityExceeded } from "../world/inventory.js";
import { RuntimeControl } from "./control.js";
import { defineSchema } from "../schema.js";
import { drawEdge, drawEntry, drawSource } from "./draw.js";

type Db = Pick<pg.Pool, "query">;
type World = { id: string; at: number };
type Context = ReturnType<WorldStore["context"]>;
type Proposal = z.infer<typeof BlueprintProposal>;
type Publication = z.infer<typeof BlueprintPublication>;
type Draft = z.infer<typeof BlueprintDraft>;
type Offer = z.infer<typeof StockExchangeOffer>;
type Template = Publication &
  Partial<Pick<Draft, "instructions" | "materials" | "installation">> & {
    id: string;
    origin: string;
    author: string;
  };
type StoredTemplate = { data: Template; published: boolean; testers: string[] };
type Requirement = {
  label: string;
  count: number;
  // action は品ではなく、本人が結び付けた申請の成功で数える行動の回数（ADR-144）。
  usage: "consume" | "tool" | "stock" | "action";
  itemId?: string;
};
// 予約の材料の要件と提供済みの数（ADR-144）。
type Needed = Requirement & { provided: number };
export type CraftGoal = {
  id: string;
  label: string;
  detail: string;
  instruction: string;
  remaining: number;
  placeId: string;
  destinationId: string;
  destinationName: string;
};
type Quest = {
  id: string;
  author: string;
  template: Template;
  plan: Proposal;
  requirements: {
    build: Requirement[];
    open: Requirement[];
    craft?: Requirement[];
  };
  productId?: string;
  storageLimitSlots?: number;
  phase:
    "craft" | "draft" | "rejected" | "build" | "open" | "done" | "cancelled";
  consent: boolean;
  buildingId: string | null;
  contributors: string[];
  reason?: string;
  // 店主が退会し、着工・提供・開店を受け付けない（ADR-247）。
  keeperLeft?: true;
};
export type Contribution = {
  id: string;
  actor: string;
  heldBy: string;
  itemId: string;
  count: number;
  requirement: number;
};
// 依頼の報酬（ADR-190）。count は1回・1個あたりの個数、remaining は払っていない個数。
// 人物の依頼は依頼主の品を取り置く。heldBy は取り置いた所、escrowId は今の取り置きのID。
// 掲示板の依頼は取り置かず、払うときに生む（ADR-193）。
export type Reward = { count: number; label: string; remaining: number } & (
  | { itemId: string; heldBy: string; escrowId: string }
  | {
      minted: true;
      seriesId?: string;
      unitsPerSlot?: number | "unlimited";
    }
);
const usesStorage = async (context: Context, place: string, actor: string) =>
  (await context.relations(place, "has", "in", latest)).some(
    (edge) => edge.role === "use" && edge.source === actor,
  );
// 品が今ある所。人物か保管先。
export const itemHolder = async (context: Context, itemId: string) =>
  (await context.relations(itemId, "has", "in", latest)).find(
    (edge) => !edge.role,
  )?.source;
// 品のある所が、本人の手持ちか、本人が登録した保管先か。今いる場所は問わない。
export const ownHolder = async (
  context: Context,
  actor: string,
  holder: string | undefined,
): Promise<boolean> =>
  !!holder && (holder === actor || (await usesStorage(context, holder, actor)));
// 本人が今出せる品か。本人の手持ちか、本人が登録した保管先で今いる場所にあるもの。heldBy はその持ち主。
export async function itemInReach(
  context: Context,
  actor: string,
  here: string | undefined,
  itemId: string,
) {
  const heldBy = await itemHolder(context, itemId);
  if (!heldBy || !(await ownHolder(context, actor, heldBy)))
    return reason(
      "ITEM_ACCESS_REQUIRED",
      "本人の手持ち品か登録済みの保管先から品を選んでください",
    );
  if (
    heldBy !== actor &&
    heldBy !== here &&
    !(here && (await directPlaces(context, heldBy)).includes(here))
  )
    return reason(
      "ITEM_STORAGE_NOT_HERE",
      "この品を出せる保管先に移動してから提供してください",
    );
  return { heldBy };
}
export type EscrowedReward = Extract<Reward, { escrowId: string }>;
// 本人へ届く品（create と本人への move）を、手、本人が登録した保管先、本人のいる場所の順に、入る所へ届ける。
export async function deliveryPlan(
  context: Context,
  commitId: string,
  at: number,
  actor: string,
  operations: BelongingOp[],
  destinations = new Map<string, string>(),
) {
  const holders = [
    actor,
    ...(await context.relations(actor, "has", "out", latest))
      .filter((edge) => edge.role === "use")
      .map((edge) => edge.target),
    ...(await directPlaces(context, actor)),
  ];
  for (const holder of holders) {
    destinations.clear();
    const plan = await planBelongings(
      context,
      commitId,
      at,
      operations.map((op) =>
        op.type === "create"
          ? { ...op, holder }
          : op.type === "move" && op.to === actor
            ? { ...op, to: holder }
            : op,
      ),
      destinations,
    );
    try {
      await context.checkInventory(plan.changes, { readOnly: true });
      return plan;
    } catch (error) {
      if (
        !(error instanceof InventoryCapacityExceeded) ||
        holder === holders.at(-1)
      )
        throw error;
    }
  }
  throw new Error("届け先がありません");
}
// 残額を決められない予約を進めない理由。
export const rewardUnsettled =
  "報酬の残りを確かめられないため、個別の照合が終わるまでこの予約は進みません";
// 世界は読めたが、その予約に残る報酬を決められない（#1747）。世界の障害とは分け、その予約だけを止める。
export class RewardUnsettled extends WorldConflict {
  constructor() {
    super("報酬の残りを確かめられないため、予約を進めも取りやめもできません");
  }
}
// 払った後の報酬。取り置きの新しいIDは、前の取り置きと支払いの確定のIDから決まる。
const paidReward = <T extends Reward>(
  reward: T,
  commitId: string,
  units: number,
) => {
  const amount = Math.min(units * reward.count, reward.remaining);
  return {
    amount,
    reward: !amount
      ? reward
      : {
          ...reward,
          ...("escrowId" in reward && {
            escrowId: derivedId(`${reward.escrowId}:${commitId}`),
          }),
          remaining: reward.remaining - amount,
        },
  };
};
// 報酬を払う確定の計画。払った後の取り置きを、新しいIDで残りの個数だけ置き直す。ops は同じ確定で行う品の移動。
export async function rewardPayment(
  context: Context,
  commitId: string,
  at: number,
  reward: Reward,
  units: number,
  to: string,
  ops: BelongingOp[] = [],
) {
  const { amount, reward: left } = paidReward(reward, commitId, units);
  if ("minted" in reward) {
    // 系列品は、本人の手にある同じ系列・呼称の束を増やす。なければ新しく作る（ADR-193）。
    const stack =
      amount && reward.seriesId
        ? await context.paymentStack(to, reward.seriesId, reward.label, 1)
        : undefined;
    const held = stack ? await context.node(stack) : undefined;
    const plan = await deliveryPlan(context, commitId, at, to, [
      ...ops,
      ...(!amount
        ? []
        : held?.kind === "existence"
          ? [
              {
                type: "update" as const,
                id: held.id,
                count: (held.count ?? 1) + amount,
              },
            ]
          : [
              {
                type: "create" as const,
                label: reward.label,
                count: amount,
                holder: to,
                basis: "依頼の報酬",
              },
            ]),
    ]);
    const created = derivedId(`${commitId}:${ops.length}:node`);
    const { seriesId, unitsPerSlot } = reward;
    plan.changes.nodes = plan.changes.nodes.map((node) =>
      node.id === created && node.kind === "existence"
        ? {
            ...node,
            ...(seriesId && { seriesId }),
            ...(unitsPerSlot !== undefined && { unitsPerSlot }),
          }
        : node,
    );
    return {
      amount,
      changes: plan.changes,
      at: plan.at,
      reservations: { release: [] },
      reward: left,
    };
  }
  const { escrowId, remaining } = left as EscrowedReward;
  const plan = await deliveryPlan(context, commitId, at, to, [
    ...ops,
    ...(amount
      ? [
          {
            type: "move" as const,
            item: reward.itemId,
            from: reward.heldBy,
            to,
            count: amount,
            basis: "依頼の報酬",
          },
        ]
      : []),
  ]);
  return {
    amount,
    changes: plan.changes,
    at: plan.at,
    reservations: {
      release: amount ? [reward.escrowId] : [],
      ...(amount && {
        ...(remaining && {
          add: { id: escrowId, itemId: reward.itemId, count: remaining },
        }),
        payment: { itemId: reward.itemId, count: amount, remaining },
      }),
    },
    reward: left,
  };
}
export const rewardMessage = (reward: { label: string }, amount: number) =>
  amount ? `報酬の「${reward.label}」を${amount}個受け取りました。` : "";
// 材料を集めている予約。設計図の段階はクエストのIDを予約のIDにし、状態の予約は申請した場所で受け付ける。
// 依頼（reward のある予約）は、納めた品を依頼主へ渡し、その場で報酬を払う（ADR-190）。
type Materials = {
  id: string;
  requirements: Needed[];
  place: string | null;
  quest?: Quest;
  reward?: Reward;
  issuer?: string;
  // 成果を持たない依頼（掲示板の依頼、ADR-193）。品がそろうと予約を消す。
  commission?: { claimant: string | null; due: Date };
};
type Withdrawal = {
  requestId: string;
  command: "withdraw";
  contributionId: string;
};
type Reason = { code: string; message: string };
type Provide = Extract<BlueprintAction, { command: "provide" }>;
type ProvisionCheck = {
  maxCount: number;
  remaining?: number;
  totalCount?: number;
  reservedCount?: number;
  heldBy?: string;
  reason?: Reason;
  completionBlock?: Reason;
};
type Result =
  | { state: "conflict"; reason: string }
  | {
      reservation: string;
      quest?: Quest;
      requirements: Needed[] | null;
      paid?: string;
    };
type Mutation = {
  reservation: string;
  quest?: Quest;
  // 確定後の要件。null は予約を消す。
  requirements: Needed[] | null;
  commit: string;
  at: number;
  dependencies: Dependency[];
  changes: Change;
  directScope?: DirectChangeScope;
  reservations: ItemReservations;
  added?: Contribution;
  released: string[];
  offers: Offer[];
  notice?: { id: string; actors: string[]; text: string };
  // 依頼への納品で払った後の報酬の取り置きと、提供者への知らせ（ADR-190）。
  reward?: Reward;
  paid?: string;
};

const latest = Number.MAX_SAFE_INTEGER;
const reject = (message: string): never => {
  throw new AccessError(409, "BLUEPRINT_UNAVAILABLE", message);
};
const reason = (code: string, message: string): Reason => ({ code, message });
const action = (block?: Reason) =>
  block ? { allowed: false, reason: block } : { allowed: true };
const wrongPlace = reason(
  "QUEST_LOCATION_REQUIRED",
  "設計図に記載された現地へ移動してください",
);
const shopStorage = reason(
  "SHOP_STORAGE_REQUIRED",
  "店主にこの店を保管先として登録してもらってください",
);
const phaseBlock = reason(
  "QUEST_PHASE",
  "この段階ではこの操作を受け付けません。クエストの進捗を確認してください",
);
const keeperTitle = (template: Template) =>
  template.mode === "craft" ? "管理者" : "店主";
// 店主が退会した計画の本文。退会の受付が付けた印（withdrawal.mjs）か、有効な参加も担当NPCの登録もないことで見分ける。
const questData = `q.data||CASE WHEN q.data#>>'{template,mode}'='craft'
    OR EXISTS(SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id AND s.active
      WHERE a.construction_id=q.world AND a.role='player' AND a.actor_id=(q.data#>>'{plan,keeperId}')::uuid)
    OR EXISTS(SELECT 1 FROM bot_npc WHERE world_id=q.world AND actor_id=(q.data#>>'{plan,keeperId}')::uuid)
  THEN '{}' ELSE '{"keeperLeft":true}'::jsonb END`;
const keeperLeft = (quest: Quest) =>
  reason(
    "KEEPER_LEFT",
    `店主が退会したため、この設計図は${
      quest.phase === "draft"
        ? "着工できません。手続きは不要です"
        : "進められません。発案者が blueprint-cancel で中止すると、まだ使っていない材料が提供者に戻ります"
    }`,
  );
const startRestriction = (quest: Quest, actor: string) => {
  if (quest.phase !== "draft") return phaseBlock;
  if (actor !== quest.author)
    return reason("AUTHOR_REQUIRED", "発案者が着工を申請できます");
  if (quest.keeperLeft) return keeperLeft(quest);
  if (!quest.consent)
    return reason(
      "CONSENT_REQUIRED",
      `${keeperTitle(quest.template)}の同意を待ってください`,
    );
};
const missing = (items: Needed[]) =>
  items.reduce((sum, item) => sum + item.count - item.provided, 0);
const needed = (items: Requirement[] = []) =>
  items.map((item) => ({ ...item, provided: 0 }));
const local = (target: Materials, here: string | undefined) =>
  !!here &&
  (target.quest
    ? here === target.quest.plan.placeId || here === target.quest.buildingId
    : here === target.place);
// 取り置いた品を品ごとにまとめる。道具は使い終えて手元に残し、数で持つ品だけ個数を指定する。
async function used(
  context: Context,
  contributions: Contribution[],
  requirements: Requirement[],
) {
  const counts = new Map<string, Contribution>();
  for (const item of contributions)
    if (requirements[item.requirement]?.usage !== "tool")
      counts.set(item.itemId, {
        ...item,
        count: (counts.get(item.itemId)?.count ?? 0) + item.count,
      });
  const items = [];
  for (const item of counts.values()) {
    const current = await context.node(item.itemId);
    items.push({
      ...item,
      amount:
        current?.kind === "existence" && current.count
          ? { count: item.count }
          : {},
    });
  }
  return items;
}
// 状態の予約が成立するとき、取り置いた品を消費する操作（ADR-144）。
export const consumption = async (
  context: Context,
  contributions: Contribution[],
  requirements: Requirement[],
): Promise<BelongingOp[]> =>
  (await used(context, contributions, requirements)).map((item) => ({
    type: "consume",
    id: item.itemId,
    ...item.amount,
  }));

export const isBlueprint = (input: {
  command: string;
  contributionId?: string | undefined;
}): input is BlueprintAction | Withdrawal =>
  input.command.startsWith("blueprint-") ||
  input.command === "provide" ||
  !!input.contributionId;

export class Blueprints {
  constructor(
    private readonly pool: pg.Pool,
    private readonly store: WorldStore,
    private readonly applications: PlayApplications,
    private readonly now: () => Date,
    private readonly decide: (
      requestId: string,
      fit: MaterialFit,
    ) => Promise<number | undefined>,
  ) {}

  async setup() {
    await defineSchema(
      this.pool,
      `
      CREATE TABLE IF NOT EXISTS blueprint_template(
        id uuid PRIMARY KEY, origin uuid NOT NULL, mode text NOT NULL, version integer NOT NULL,
        data jsonb NOT NULL, published boolean NOT NULL DEFAULT true, testers uuid[] NOT NULL DEFAULT '{}');
      ALTER TABLE blueprint_template
        ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT true,
        ADD COLUMN IF NOT EXISTS testers uuid[] NOT NULL DEFAULT '{}',
        DROP CONSTRAINT IF EXISTS blueprint_template_origin_mode_version_key;
      CREATE INDEX IF NOT EXISTS blueprint_template_published ON blueprint_template(id) WHERE published;
      CREATE TABLE IF NOT EXISTS blueprint_quest(
        id uuid PRIMARY KEY, world uuid NOT NULL, place uuid NOT NULL, building uuid, data jsonb NOT NULL);
      CREATE INDEX IF NOT EXISTS blueprint_quest_place ON blueprint_quest(world,place,id);
      CREATE INDEX IF NOT EXISTS blueprint_quest_building ON blueprint_quest(world,building,id);
      -- 予約に取り置いた品（ADR-144）。予約を消すと一緒に消える。
      CREATE TABLE IF NOT EXISTS bot_reservation_contribution(
        id uuid PRIMARY KEY, reservation uuid NOT NULL REFERENCES bot_reservation(id) ON DELETE CASCADE, data jsonb NOT NULL);
      CREATE INDEX IF NOT EXISTS bot_reservation_contribution_reservation ON bot_reservation_contribution(reservation);
      -- 設計図の材料集めを、クエストのIDを持つ予約へ移す。
      DO $$ BEGIN
        IF to_regclass('blueprint_mutation') IS NOT NULL THEN
          ALTER TABLE blueprint_mutation RENAME COLUMN quest TO reservation;
          ALTER TABLE blueprint_mutation RENAME TO reservation_mutation;
          ALTER INDEX blueprint_pending RENAME TO reservation_pending;
        END IF;
        IF to_regclass('blueprint_contribution') IS NOT NULL THEN
          INSERT INTO bot_reservation(id,world_id,actor_id,due,text,quest_id,requirements,missing)
            SELECT q.id,q.world,(q.data->>'author')::uuid,now(),q.data->'plan'->>'description',q.id,r.requirements,r.missing
            FROM blueprint_quest q, LATERAL (
              SELECT jsonb_agg(e||jsonb_build_object('provided',p) ORDER BY n) AS requirements,sum((e->>'count')::int-p) AS missing
              FROM jsonb_array_elements(q.data->'requirements'->(q.data->>'phase')) WITH ORDINALITY t(e,n),
                LATERAL (SELECT COALESCE((q.data->'totals'->>(n::int-1))::int,0) AS p) v) r
            WHERE q.data->>'phase' IN ('build','open','craft') ON CONFLICT (id) DO NOTHING;
          INSERT INTO bot_reservation_contribution SELECT id,quest,data FROM blueprint_contribution;
          UPDATE blueprint_quest SET data=data-'totals';
          DROP TABLE blueprint_contribution;
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS reservation_mutation(
        request uuid PRIMARY KEY, world uuid NOT NULL, reservation uuid NOT NULL,
        mutation jsonb, result jsonb);
      CREATE UNIQUE INDEX IF NOT EXISTS reservation_pending ON reservation_mutation(world,reservation) WHERE mutation IS NOT NULL;
      -- 受け取り枠は拠点の条件へ移した（ADR-143）。テンプレートには移設の可否だけを残す。
      UPDATE blueprint_template SET data=data#-'{installation,pickup}' WHERE data->'installation' ? 'pickup';
      UPDATE blueprint_quest SET data=data#-'{template,installation,pickup}' WHERE data->'template'->'installation' ? 'pickup';
      UPDATE reservation_mutation SET mutation=mutation#-'{quest,template,installation,pickup}'
        WHERE mutation->'quest'->'template'->'installation' ? 'pickup';`,
    );
  }

  private async saveTemplate(
    db: Db,
    world: string,
    w: World,
    id: string,
    input: Omit<Template, "id" | "origin" | "author">,
    published: boolean,
    testers: string[],
  ) {
    const author = await this.store.context(w.id).node(input.authorId);
    if (author?.kind !== "existence")
      return reject("発祥の世界にいる原案者を指定してください");
    const template: Template = {
      ...input,
      id,
      origin: world,
      author: author.text,
    };
    await db.query(
      "INSERT INTO blueprint_template(id,origin,mode,version,data,published,testers) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
      [id, world, input.mode, input.version, template, published, testers],
    );
    const stored = (
      await db.query<StoredTemplate>(
        "SELECT data,published,testers FROM blueprint_template WHERE id=$1",
        [id],
      )
    ).rows[0]!;
    if (
      canonical({ ...stored.data, author: author.text }) !==
        canonical(template) ||
      canonical(stored.testers) !== canonical(testers)
    )
      return reject(
        "テンプレートの内容を変える場合は別の版番号を指定してください",
      );
    return stored;
  }

  async createDraft(db: Db, world: string, w: World, input: Draft) {
    const { testerIds, ...definition } = input;
    const testers = [...new Set(testerIds)].sort();
    if (
      testers.length &&
      (
        await db.query(
          "SELECT actor_id FROM world_controlled_actor WHERE world_id=$1 AND actor_id=ANY($2::uuid[])",
          [w.id, testers],
        )
      ).rowCount !== testers.length
    )
      return reject("発祥の世界で操作できる人物を試遊者に指定してください");
    const id = derivedId(
      `blueprint-draft:${canonical([world, input.authorId, input.mode, input.name, input.version])}`,
    );
    const stored = await this.saveTemplate(
      db,
      world,
      w,
      id,
      definition,
      false,
      testers,
    );
    return {
      ...stored.data,
      testerIds: stored.testers,
      state: stored.published ? "published" : "draft",
    };
  }

  async publish(
    db: Db,
    world: string,
    w: World,
    input: Publication | { templateId: string },
  ) {
    if ("mode" in input && input.mode === "craft")
      return reject(
        "製作の材料と利用条件を下書きで設定してから、その版のIDを公開してください",
      );
    const template =
      "templateId" in input
        ? (
            await db.query<{ data: Template }>(
              "UPDATE blueprint_template SET published=true WHERE id=$1 AND origin=$2 RETURNING data",
              [input.templateId, world],
            )
          ).rows[0]?.data
        : (
            await this.saveTemplate(
              db,
              world,
              w,
              derivedId(
                `blueprint-template:${world}:${input.mode}:${input.version}`,
              ),
              input,
              true,
              [],
            )
          ).data;
    if (!template)
      return reject("発祥の世界で作成したテンプレートIDを指定してください");
    await this.applications.notice(
      db,
      world,
      `blueprint-author:${world}:${template.authorId}`,
      [template.authorId],
      `「${template.name}」の公開により、遊び方の原案者として記録されました`,
    );
    return template;
  }

  private async read(db: Db, world: string, id: string, lock = false) {
    const { rows } = await db.query<{
      data: Quest;
      requirements: Needed[] | null;
    }>(
      `SELECT ${questData} AS data,r.requirements FROM blueprint_quest q LEFT JOIN bot_reservation r ON r.id=q.id
       WHERE q.world=$1 AND q.id=$2${lock ? " FOR UPDATE OF q" : ""}`,
      [world, id],
    );
    const row = rows[0] ?? reject("設計図が見つかりません");
    return { quest: row.data, requirements: row.requirements ?? [] };
  }

  private async materials(
    db: Db,
    world: string,
    id: string,
  ): Promise<Materials | undefined> {
    const row = (
      await db.query<{
        requirements: Needed[];
        place_id: string | null;
        quest: Quest | null;
        reward: Reward | null;
        actor_id: string;
        bare: boolean;
        claimant: string | null;
        due: Date;
      }>(
        `SELECT r.requirements,r.place_id,${questData} AS quest,r.reward,r.actor_id,r.claimant,r.due,
          (r.quest_id IS NULL AND r.changes IS NULL AND r.operations IS NULL AND r.stages IS NULL) AS bare FROM bot_reservation r
        LEFT JOIN blueprint_quest q ON q.id=r.quest_id
        WHERE r.id=$1 AND r.world_id=$2 AND r.requirements IS NOT NULL`,
        [id, world],
      )
    ).rows[0];
    return (
      row && {
        id,
        requirements: row.requirements,
        place: row.place_id,
        ...(row.quest && { quest: row.quest }),
        ...(row.reward && { reward: row.reward, issuer: row.actor_id }),
        ...(row.bare && {
          commission: { claimant: row.claimant, due: row.due },
        }),
      }
    );
  }

  // 掲示板で受注できる依頼は世界ごとに本人1件。要件番号は除外前の順序を保つ。
  async craftGoals(
    world: string,
    actor: string,
    selected?: string,
    db: Db = this.pool,
  ): Promise<CraftGoal[]> {
    const { rows } = await db.query<{
      id: string;
      graph: string;
      place_id: string;
      destination: string;
      text: string;
      due: Date;
      requirements: Needed[];
    }>(
      `SELECT r.id,c.world_id AS graph,r.place_id,r.target_ids[1] AS destination,r.text,r.due,r.requirements
       FROM bot_reservation r JOIN world_construction c ON c.id=r.world_id
       WHERE r.world_id=$1 AND r.claimant=$2 AND r.due>$3 AND r.requirements IS NOT NULL
       AND r.reward IS NOT NULL AND r.changes IS NULL AND r.operations IS NULL AND r.stages IS NULL AND r.quest_id IS NULL`,
      [world, actor, this.now()],
    );
    const order = rows[0];
    if (!order?.place_id || !order.destination) return [];
    const sites = await this.store
      .context(order.graph)
      .nodes([order.place_id, order.destination]);
    const board = sites.get(order.place_id);
    const destination = sites.get(order.destination);
    const site =
      board && visibleTo(board, actor, true) ? board.text : "受注した掲示板";
    return order.requirements.flatMap((need, index) => {
      const id = derivedId(`craft-goal:${order.id}:${index}`);
      const remaining = need.count - need.provided;
      if (
        need.itemId ||
        need.usage === "action" ||
        remaining <= 0 ||
        (selected && id !== selected)
      )
        return [];
      return [
        {
          id,
          label: need.label,
          detail: `受注中の依頼「${order.text}」。未納${remaining}/${need.count}個。納品先「${site}」。期限 ${order.due.toISOString()}`,
          instruction: order.text,
          remaining,
          placeId: order.place_id,
          destinationId: order.destination,
          destinationName:
            destination && visibleTo(destination, actor, true)
              ? destination.text
              : "",
        },
      ];
    });
  }

  async recheckCraftGoal(
    db: Db,
    world: string,
    actor: string,
    goal: CraftGoal,
  ) {
    const [current] = await this.craftGoals(world, actor, goal.id, db);
    if (!current || canonical(current) !== canonical(goal))
      throw new AccessError(
        409,
        "CHOICE_CHANGED",
        "依頼の受注状況、期限、要件または未納数が変わりました。現在の候補を確認してください。",
      );
  }

  // 予約に取り置いた品。actor を指定すると本人の分だけを返す。
  async contributions(db: Db, reservation: string, actor?: string) {
    const { rows } = await db.query<{ data: Contribution }>(
      "SELECT data FROM bot_reservation_contribution WHERE reservation=$1 AND ($2::text IS NULL OR data->>'actor'=$2) ORDER BY id",
      [reservation, actor ?? null],
    );
    return rows.map(({ data }) => data);
  }

  // 保存済みの予定で上書きしても、その後に付いた店主の退会の印は残す。
  private async write(db: Db, quest: Quest) {
    await db.query(
      `UPDATE blueprint_quest SET data=$2::jsonb||CASE WHEN data ? 'keeperLeft' THEN '{"keeperLeft":true}' ELSE '{}' END::jsonb,building=$3 WHERE id=$1`,
      [quest.id, quest, quest.buildingId],
    );
  }

  private view(quest: Quest, actor: string, requirements: Needed[]) {
    const next = quest.keeperLeft
      ? requirements.length && actor === quest.author
        ? "blueprint-cancel"
        : null
      : quest.phase === "draft"
        ? !quest.consent && actor === quest.plan.keeperId
          ? "blueprint-consent"
          : quest.consent && actor === quest.author
            ? "blueprint-start"
            : null
        : requirements.length
          ? "provide"
          : null;
    return {
      quest,
      ...(requirements.length && { reservationId: quest.id }),
      requirements: requirements.map((item, index) => ({ ...item, index })),
      next,
    };
  }

  private result(result: Result, actor: string) {
    if ("state" in result) return result;
    const requirements = result.requirements ?? [];
    return result.quest
      ? this.view(result.quest, actor, requirements)
      : {
          reservationId: result.reservation,
          requirements: requirements.map((item, index) => ({
            ...item,
            index,
          })),
          missing: missing(requirements),
          ...(result.paid && { paid: result.paid }),
        };
  }

  private async validatePlace(w: World, quest: Quest, actor: string) {
    const context = this.store.context(w.id);
    if (!(await directPlaces(context, actor)).includes(quest.plan.placeId))
      return reject(wrongPlace.message);
    const site = await this.inspectSite(
      context,
      quest,
      quest.plan.product ? "craft" : quest.plan.building ? "build" : "open",
    );
    if (site.issue) return reject(site.issue.message);
    return { context, place: site.place };
  }

  private async inspectSite(
    context: Context,
    quest: Quest,
    phase: "build" | "open" | "craft",
  ) {
    const id =
      phase === "open"
        ? (quest.buildingId ?? quest.plan.placeId)
        : quest.plan.placeId;
    const place = await context.node(id);
    if (place?.kind !== "existence")
      return {
        issue: reason(
          "QUEST_PLACE_CHANGED",
          "設計図の対象の場所を確認してください",
        ),
      };
    if (
      phase === "open" &&
      !(await usesStorage(context, id, quest.plan.keeperId))
    )
      return { issue: shopStorage };
    if (
      phase === "build" &&
      (await context.routePlace(quest.plan.building!.label))
    )
      return {
        issue: reason(
          "BUILDING_NAME_TAKEN",
          "同じ名前の場所があります。建屋には別の名前を指定してください",
        ),
      };
    return { place };
  }

  async prepareStart(world: string, w: World, actor: string, id: string) {
    const { quest } = await this.read(this.pool, world, id);
    const block = startRestriction(quest, actor);
    if (block)
      return reject(
        quest.keeperLeft
          ? block.message
          : `${keeperTitle(quest.template)}が同意した設計図を発案者が申請してください`,
      );
    const { context, place } = await this.validatePlace(w, quest, actor);
    return {
      quest,
      context,
      place: place.text,
      keeper: (await context.node(quest.plan.keeperId))?.text,
    };
  }

  // 予約の行へ保存する前に止まった、納品・取り下げと報酬の支払いを反映する。残額を決められなければ false を返す。
  async pending(db: Db, world: string, w: World, reservation: string) {
    await this.finish(db, world, w, reservation);
    return this.settlePayments(db, world, w, reservation);
  }
  // 報酬の残りを決められない予約。行も世界も変えずに調べ、抽選の前に止める（#1747）。
  async unsettled(world: string, w: World, reservations: string[]) {
    const read = async (ids: string[]) =>
      (
        await this.pool.query<{
          id: string;
          reward: EscrowedReward;
          last: boolean;
        }>(
          `SELECT id,reward,coalesce(jsonb_array_length(stages),0)=0 AS last FROM bot_reservation r
           WHERE id=ANY($2::uuid[]) AND reward ? 'escrowId' AND (reward->>'remaining')::int>0
             AND NOT EXISTS (SELECT 1 FROM reservation_mutation WHERE world=$1 AND reservation=r.id AND mutation IS NOT NULL)`,
          [world, ids],
        )
      ).rows;
    const unknown = (
      await Promise.all(
        (await read(reservations)).map(async ({ id, reward, last }) =>
          (await this.remainder(w, id, reward, last))
            ? []
            : [{ id, escrowId: reward.escrowId }],
        ),
      )
    ).flat();
    if (!unknown.length) return new Set<string>();
    // 読む間に進んだ支払い・納品・成立を、決められないとは扱わない。
    const now = new Map(
      (await read(unknown.map(({ id }) => id))).map((row) => [
        row.id,
        row.reward.escrowId,
      ]),
    );
    return new Set(
      unknown
        .filter(({ id, escrowId }) => now.get(id) === escrowId)
        .map(({ id }) => id),
    );
  }
  // 世界の取り置きと支払いの記録から決まる、今の残額。決められなければ undefined。
  private async remainder(
    w: World,
    reservation: string,
    reward: EscrowedReward,
    last: boolean,
    unrecorded?: string,
  ) {
    // 残額の根拠にするのは、品と個数も合う取り置きだけ。IDだけが合うもの（false）は、取り置きがない（undefined）ことにしない。
    const kept = ({ escrowId, itemId, remaining }: EscrowedReward) =>
      this.store.holdMatches(w.id, { id: escrowId, itemId, count: remaining });
    let known = await kept(reward);
    let settled = reward;
    while (settled.remaining && known === undefined) {
      const paid = await this.store.rewardPaid(w.id, {
        escrowId: settled.escrowId,
      });
      let next: EscrowedReward | undefined;
      if (paid?.itemId === reward.itemId)
        next = {
          ...settled,
          escrowId: paid.next ?? settled.escrowId,
          remaining: paid.remaining,
        };
      else if (unrecorded) {
        // 記録がなくても、一部払いなら、新しい取り置きのIDが前のIDと支払いの確定から決まる。その取り置きが残るときだけ採る。
        const { reward: left } = paidReward(settled, unrecorded, 1);
        if (left.remaining && (await kept(left)) !== undefined) next = left;
      }
      if (!next) break;
      settled = next;
      if (settled.remaining) known = await kept(settled);
    }
    if (known === false) return undefined;
    if (settled.remaining && !known) {
      // 取り置きを解くのは、支払い、取りやめ、最後の段の成立だけ。後の2つが解いていれば、行の残額が解いた個数になる。
      const ended = await this.store.receiptIds(
        w.id,
        [":release", ...(last ? [":arrival"] : [])].map((end) =>
          derivedId(reservation + end),
        ),
      );
      // どちらもなければ、残りが1回分でも決めない。記録を始める前の全額払いの控えからは、どの取り置きを解いたかが分からない。
      if (!ended.length) return undefined;
    }
    return settled;
  }
  // 予約の残額と取り置き先を、世界で確定した支払いに合わせる（#1747）。今の取り置きから、支払いの記録を順にたどる。
  // 残額を決められなければ行を変えずに false を返す。世界を読めなければ、その失敗を投げる。
  // unrecorded は、支払いの記録を始める前の版が確定した支払い。
  async settlePayments(
    db: Db,
    world: string,
    w: World,
    reservation: string,
    unrecorded?: string,
  ) {
    const read = async () => {
      const row = (
        await db.query<{ reward: Reward | null; last: boolean }>(
          "SELECT reward,coalesce(jsonb_array_length(stages),0)=0 AS last FROM bot_reservation WHERE id=$1 FOR UPDATE",
          [reservation],
        )
      ).rows[0];
      const reward = row?.reward;
      return reward?.remaining && "escrowId" in reward
        ? { reward, last: row!.last }
        : undefined;
    };
    let row = await read();
    if (!row) return true;
    const { escrowId, itemId, remaining } = row.reward;
    if (
      (await this.store.holdMatches(w.id, {
        id: escrowId,
        itemId,
        count: remaining,
      })) === undefined
    ) {
      // 途中の納品は、止まった行動より先に確定している。
      await this.finish(db, world, w, reservation);
      row = await read();
      if (!row) return true;
    }
    const { reward, last } = row;
    const settled = await this.remainder(
      w,
      reservation,
      reward,
      last,
      unrecorded,
    );
    if (!settled) return false;
    if (settled !== reward)
      await db.query("UPDATE bot_reservation SET reward=$2 WHERE id=$1", [
        reservation,
        JSON.stringify(settled),
      ]);
    return true;
  }
  // 止まった申請が前に払った報酬を、結果を保存して計画を消す前に、払った予約の残額へ反映する（#1747）。
  // 支払いの記録がなければ、候補それぞれを世界の取り置きと照合する。
  async settlePayer(
    db: Db,
    world: string,
    w: World,
    request: string,
    candidates: string[],
  ) {
    const commitId = derivedId(request + ":reward");
    if (!(await this.store.receiptIds(w.id, [commitId])).length) return;
    const paid = await this.store.rewardPaid(w.id, { commitId });
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM bot_reservation WHERE id=ANY($2::uuid[]) AND world_id=$1
       UNION SELECT id FROM bot_reservation WHERE reward->>'escrowId'=$3 AND world_id=$1 ORDER BY id`,
      [world, candidates, paid?.escrowId ?? null],
    );
    for (const { id } of rows)
      await this.settlePayments(db, world, w, id, paid ? undefined : commitId);
  }
  // 予約に残る、意図だけを保存した納品か取り下げを確定する。
  private async finish(db: Db, world: string, w: World, reservation: string) {
    // 期限の巡回と互いに待ち合わないよう、予約の行を先に取る。
    const { rowCount: kept } = await db.query(
      "SELECT 1 FROM bot_reservation WHERE id=$1 FOR UPDATE",
      [reservation],
    );
    const { rows } = await db.query<{ request: string; mutation: Mutation }>(
      "SELECT request,mutation FROM reservation_mutation WHERE world=$1 AND reservation=$2 AND mutation IS NOT NULL FOR UPDATE",
      [world, reservation],
    );
    const pending = rows[0];
    if (!pending) return;
    const { request, mutation } = pending;
    const {
      quest,
      requirements,
      commit,
      changes,
      reservations,
      dependencies,
      at,
      added,
      released,
      offers,
      notice,
    } = mutation;
    let result: Result = {
      reservation,
      ...(quest && { quest }),
      requirements,
      ...(mutation.paid && { paid: mutation.paid }),
    };
    // 退会の受付と同じ行を先に押さえ、世界の確定と出品の前後を決める。
    const left =
      quest && (await this.read(db, world, reservation, true)).quest.keeperLeft;
    const confirmed = !!(await this.store.receipt(w.id, commit));
    // 掲示板の依頼は取り置かず、納めたときに払うので対象にしない。
    const refused =
      added &&
      !quest &&
      !(mutation.reward && "minted" in mutation.reward) &&
      // 意図を保存してから確定するまでの間に、取り下げや期限の巡回で予約が終わることがある（#1753）。
      (!kept || (await this.cancelled(w.id, reservation))) &&
      (!confirmed || !released.includes(added.id));
    if (refused && confirmed) await this.returnHold(w, added.id);
    try {
      if (refused)
        throw new WorldConflict(
          "予約が先に終わっていたため、納品を取りやめました。品は取り置かれていません",
        );
      if (left && added && !confirmed)
        throw new WorldConflict(keeperLeft(quest).message);
      if (!confirmed)
        await commitPlayChange(
          this.store,
          await this.store.claim(w.id, commit),
          this.store.context(w.id, dependencies),
          {
            commitId: commit,
            at,
            changes,
            playerAction: true,
            ...(quest?.productId &&
            quest.template.installation &&
            changes.nodes.some((n) => n.id === quest.productId)
              ? {
                  storageEffect: {
                    type: "install" as const,
                    storageId: quest.productId,
                    placeId: quest.plan.placeId,
                    managerId: quest.plan.keeperId,
                    policy: quest.template.installation,
                  },
                }
              : {}),
            ...(quest?.buildingId &&
            changes.nodes.some((n) => n.id === quest.buildingId)
              ? { newFixedPlaces: [quest.buildingId] }
              : {}),
          },
          mutation.directScope ?? directChangeScope(changes),
          true,
          reservations,
        );
    } catch (error) {
      if (!(
        error instanceof WorldConflict ||
        error instanceof InventoryCapacityExceeded
      ))
        throw error;
      result = {
        state: "conflict",
        reason: error.message,
        ...(error instanceof InventoryCapacityExceeded
          ? {
              code: "INVENTORY_CAPACITY_EXCEEDED",
              capacity: error.capacity,
            }
          : {}),
      };
    }
    if (!("state" in result)) {
      if (added && !released.includes(added.id))
        await db.query(
          "INSERT INTO bot_reservation_contribution VALUES($1,$2,$3)",
          [added.id, reservation, added],
        );
      if (released.length)
        await db.query(
          "DELETE FROM bot_reservation_contribution WHERE reservation=$1 AND id=ANY($2::uuid[])",
          [reservation, released],
        );
      await (requirements
        ? db.query(
            "UPDATE bot_reservation SET requirements=$2,missing=$3,reward=COALESCE($4,reward) WHERE id=$1",
            [
              reservation,
              JSON.stringify(requirements),
              missing(requirements),
              mutation.reward ? JSON.stringify(mutation.reward) : null,
            ],
          )
        : db.query(
            `WITH done AS (DELETE FROM bot_reservation WHERE id=$1 RETURNING *)
          INSERT INTO commission_cooldown SELECT world_id,place_id,actor_id,target_ids[1],$2::timestamptz+interval '6 hours'
          FROM done WHERE claimant IS NOT NULL`,
            [reservation, this.now()],
          ));
      for (const offer of left ? [] : offers) {
        await db.query(
          "INSERT INTO bot_request(id,actor_id,world_id,hash) VALUES($1,$2,$3,$4)",
          [offer.id, offer.sellerId, world, request],
        );
        await this.applications.publishOffer(db, world, offer.storageId, offer);
      }
      if (quest) await this.write(db, quest);
      if (notice)
        await this.applications.notice(
          db,
          world,
          notice.id,
          notice.actors,
          notice.text,
        );
    }
    await db.query(
      "UPDATE reservation_mutation SET mutation=NULL,result=$2 WHERE request=$1",
      [request, result],
    );
  }

  // 取りやめが世界で確定した予約は、通知の保存に失敗して行が残っていても成立しない。
  private async cancelled(world: string, reservation: string) {
    return !!(await this.store.receipt(
      world,
      derivedId(reservation + ":release"),
    ));
  }
  // 世界だけで確定していた納品の取り置きを解く。ほかの納品と報酬には触れない。
  private async returnHold(w: World, id: string) {
    const commit = derivedId(id + ":return");
    if (!(await this.store.holds(w.id, [id])).size) return;
    const changes: Change = {
      nodes: [],
      revisions: [],
      edges: [],
      endEdges: [],
    };
    await commitPlayChange(
      this.store,
      await this.store.claim(w.id, commit),
      this.store.context(w.id),
      { commitId: commit, at: w.at, changes, playerAction: true },
      directChangeScope(changes),
      true,
      { release: [id] },
    );
  }

  async recover(world?: string) {
    await deliverPickups(this.pool, this.store, this.applications, world);
    const { rows } = await this.pool.query<{
      world: string;
      reservation: string;
      graph: string;
      at: string;
    }>(
      `SELECT m.world,m.reservation,w.world_id AS graph,w.at FROM reservation_mutation m
      JOIN world_construction w ON w.id=m.world WHERE m.mutation IS NOT NULL
      AND ($1::uuid IS NULL OR m.world=$1) ORDER BY m.request LIMIT 20`,
      [world ?? null],
    );
    for (const row of rows) {
      if (
        !(await RuntimeControl.runWhenActive(this.pool, async (db) => {
          await db.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,225))",
            [row.world],
          );
          await this.pending(
            db,
            row.world,
            { id: row.graph, at: Number(row.at) },
            row.reservation,
          );
        }))
      )
        return;
    }
  }

  async command(
    db: pg.PoolClient,
    world: string,
    w: World,
    actor: string,
    input: BlueprintAction | Withdrawal,
    startBlock: () => Promise<Reason | undefined>,
    decision?: {
      accepted: boolean;
      reason: string;
      storageLimitSlots?: number | undefined;
      dependencies: Dependency[];
    },
    fit?: MaterialFit,
  ) {
    if (input.command === "blueprint-templates") {
      const { rows } = await db.query<{ data: Template }>(
        "SELECT data FROM blueprint_template WHERE published AND ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 21",
        [input.after ?? null],
      );
      return {
        templates: rows.slice(0, 20).map(({ data }) => ({
          ...data,
          effect: {
            build: "入店と保管",
            open: "在庫と公開交換",
            "build-and-open": "入店・保管の後に公開交換",
            craft: data.installation
              ? [
                  "保管先を製作・設置",
                  ...(data.installation.relocatable
                    ? ["管理者による移設"]
                    : []),
                  "掲示と預け入れによる無償受領",
                ].join("、")
              : "物品を製作して受け取る",
          }[data.mode],
        })),
        next: rows[20] ? rows[19]!.data.id : null,
        proposal:
          "play の blueprint-propose で設計図を記入できます。選択肢にない遊び方は report で提案できます。",
      };
    }
    const context = this.store.context(w.id);
    const [here] = await directPlaces(context, actor);
    if (input.command === "blueprint-list") {
      const { rows } = await db.query<{
        data: Quest;
        requirements: Needed[] | null;
      }>(
        `SELECT ${questData} AS data,r.requirements FROM blueprint_quest q LEFT JOIN bot_reservation r ON r.id=q.id
        WHERE q.world=$1 AND (q.place=$2 OR q.building=$2)
        AND q.data->>'phase' NOT IN ('draft','rejected')
        AND (q.data->>'phase' <> 'cancelled' OR q.building IS NOT NULL)
        AND ($3::uuid IS NULL OR q.id>$3) ORDER BY q.id LIMIT 21`,
        [world, here ?? null, input.after ?? null],
      );
      return {
        quests: rows
          .slice(0, 20)
          .map(({ data, requirements }) =>
            this.view(data, actor, requirements ?? []),
          ),
        next: rows[20] ? rows[19]!.data.id : null,
      };
    }
    if (input.command === "blueprint-propose") {
      const { plan } = input;
      const record = (
        await db.query<StoredTemplate>(
          "SELECT data,published,testers FROM blueprint_template WHERE id=$1",
          [plan.templateId],
        )
      ).rows[0];
      if (
        !record ||
        (!record.published &&
          (record.data.origin !== world ||
            (record.data.authorId !== actor &&
              !record.testers.includes(actor))))
      )
        return reject("利用できるテンプレートを指定してください");
      const template = record.data;
      if (
        !!(plan.building || template.installation) !== !!plan.storageLimitSlots
      )
        return reject(
          "建屋か保管先を設置する設計図にだけ、希望の保管枠数を plan.storageLimitSlots に指定してください",
        );
      const materials = template.materials ?? plan.building?.materials;
      if (
        plan.building &&
        (!materials ||
          (template.materials &&
            plan.building.materials &&
            canonical(plan.building.materials) !==
              canonical(template.materials)))
      )
        return reject("建築の材料をテンプレートで確認してください");

      if (
        !template ||
        !!plan.product !== (template.mode === "craft") ||
        !!plan.building !==
          (template.mode === "build" || template.mode === "build-and-open") ||
        !!plan.shop !==
          (template.mode === "open" || template.mode === "build-and-open") ||
        (template.mode === "craft" && !materials?.length) ||
        new Set(plan.shop?.stock.map((item) => item.itemId)).size !==
          (plan.shop?.stock.length ?? 0)
      )
        return reject(
          "選んだテンプレートの進行形式に必要な情報を記入してください",
        );
      const { labelSourceId, drawSourceId } = plan.product ?? {};
      for (const id of [labelSourceId, drawSourceId]) {
        if (!id) continue;
        const table = (await drawSource(context, id))?.drawTable;
        if (
          table?.managerId !== actor ||
          (id === labelSourceId &&
            (template.installation ||
              table.price ||
              table.entries.some(({ result }) => result.kind !== "item")))
        )
          return reject(
            id === labelSourceId
              ? "完成品の名前には、自分が管理し、候補が物品だけで代価のない公開済みの固定表を指定してください。設置する製作には指定できません"
              : "完成品に付ける抽選には、自分が管理する公開済みの固定表を指定してください",
          );
      }
      if (
        !(
          await db.query(
            "SELECT 1 FROM world_controlled_actor WHERE world_id=$1 AND actor_id=$2",
            [w.id, plan.keeperId],
          )
        ).rowCount
      )
        return reject(
          `この世界で操作される人物を${keeperTitle(template)}に指定してください`,
        );
      const open: Requirement[] = [];
      for (const terms of plan.shop?.stock ?? []) {
        const item = await context.node(terms.itemId);
        if (
          item?.kind !== "existence" ||
          terms.stockCount > (item.count ?? 1) ||
          terms.count > terms.stockCount
        )
          return reject(
            "実在する初期在庫と、在庫数以下の交換個数を指定してください",
          );
        open.push({
          label: item.text,
          count: terms.stockCount,
          itemId: item.id,
          usage: "stock",
        });
      }
      const quest: Quest = {
        id: input.requestId,
        author: actor,
        template,
        plan,
        requirements:
          template.mode === "craft"
            ? { build: [], open: [], craft: materials! }
            : { build: materials ?? [], open },
        phase: "draft",
        consent: plan.keeperId === actor,
        buildingId: null,
        contributors: [],
      };
      await this.validatePlace(w, quest, actor);
      await db.query(
        "INSERT INTO blueprint_quest(id,world,place,data) VALUES($1,$2,$3,$4)",
        [quest.id, world, plan.placeId, quest],
      );
      if (!quest.consent)
        await this.applications.notice(
          db,
          world,
          quest.id,
          [plan.keeperId],
          `${keeperTitle(template)}になる同意を求められています。設計図 ${quest.id} を blueprint-show で確認できます`,
        );
      return this.view(quest, actor, []);
    }
    // 材料の提供と取り下げは予約を、ほかの操作はクエストを起点にする。クエストの予約のIDはクエストのID（ADR-144）。
    const withdrawn =
      input.command === "withdraw"
        ? (
            await db.query<{ reservation: string; data: Contribution }>(
              "SELECT reservation,data FROM bot_reservation_contribution WHERE id=$1",
              [input.contributionId],
            )
          ).rows[0]
        : undefined;
    const reservation =
      input.command === "provide"
        ? input.reservationId
        : input.command === "withdraw"
          ? withdrawn?.reservation
          : input.questId;
    const settled =
      !reservation || (await this.pending(db, world, w, reservation));
    const saved = (
      await db.query<{ result: Result }>(
        "SELECT result FROM reservation_mutation WHERE request=$1",
        [input.requestId],
      )
    ).rows[0]?.result;
    if (saved) return this.result(saved, actor);
    if (input.command === "provide") {
      if (!settled)
        reject(
          `${rewardUnsettled}。納品は受け付けていません。品は手元に残っています`,
        );
      const target =
        (await this.materials(db, world, input.reservationId)) ??
        reject("材料を集めている予約を指定してください");
      return this.change(
        db,
        world,
        w,
        context,
        actor,
        input.requestId,
        target,
        {
          added: await this.provision(
            context,
            target,
            local(target, here) ? here : undefined,
            actor,
            input,
            fit,
          ),
        },
      );
    }
    if (input.command === "withdraw") {
      const target =
        withdrawn?.data.actor === actor &&
        (await this.materials(db, world, withdrawn.reservation));
      if (!target)
        return reject("自分が提供した未確定の取り置きを指定してください");
      return this.change(
        db,
        world,
        w,
        context,
        actor,
        input.requestId,
        target,
        {
          withdrawn: withdrawn.data,
        },
      );
    }
    const { quest, requirements } = await this.read(
      db,
      world,
      input.questId,
      input.command === "blueprint-start",
    );
    const member = actor === quest.author || actor === quest.plan.keeperId;
    const isLocal = here === quest.plan.placeId || here === quest.buildingId;
    if (input.command === "blueprint-show") {
      if (
        !member &&
        (!isLocal || quest.phase === "draft" || quest.phase === "rejected")
      )
        return reject("クエストの場所で確認してください");
      const contributions = requirements.length
        ? await this.contributions(db, quest.id, actor)
        : [];
      return {
        ...(await this.show(
          context,
          quest,
          requirements,
          actor,
          here,
          isLocal,
          contributions.length > 0,
          startBlock,
        )),
        contributions,
      };
    }
    if (input.command === "blueprint-consent") {
      if (quest.phase !== "draft" || quest.plan.keeperId !== actor)
        return reject(
          `${keeperTitle(quest.template)}に指定された人物だけが着工前に同意できます`,
        );
      quest.consent = true;
      await this.write(db, quest);
      return this.view(quest, actor, requirements);
    }
    if (input.command === "blueprint-start") {
      if (!decision || startRestriction(quest, actor))
        return reject(
          quest.keeperLeft
            ? keeperLeft(quest).message
            : "この設計図は着工できません",
        );
      await this.validatePlace(w, quest, actor);
      await this.store.context(w.id, decision.dependencies).validate();
      quest.reason = decision.reason;
      if (
        decision.accepted &&
        (quest.plan.building || quest.template.installation)
      )
        quest.storageLimitSlots =
          decision.storageLimitSlots ??
          (
            await this.store
              .context(w.id, decision.dependencies)
              .inventoryLimits()
          ).storageSlots;
      quest.phase = !decision.accepted
        ? "rejected"
        : quest.plan.product
          ? "craft"
          : quest.plan.building
            ? "build"
            : "open";
      if (decision.accepted && quest.template.mode === "open")
        quest.buildingId = quest.plan.placeId;
      await this.write(db, quest);
      // 採用された段階の材料集めを予約として作る。
      const next =
        quest.phase === "rejected"
          ? []
          : needed(quest.requirements[quest.phase]);
      if (next.length)
        await db.query(
          "INSERT INTO bot_reservation(id,world_id,actor_id,due,text,quest_id,requirements,missing) VALUES($1,$2,$3,now(),$4,$1,$5,$6)",
          [
            quest.id,
            world,
            quest.author,
            quest.plan.description,
            JSON.stringify(next),
            missing(next),
          ],
        );
      return this.view(quest, actor, next);
    }
    if (!requirements.length)
      return reject("材料を集めているクエストを指定してください");
    if (!member)
      return reject(`発案者または${keeperTitle(quest.template)}が中止できます`);
    quest.phase = "cancelled";
    return this.change(
      db,
      world,
      w,
      context,
      actor,
      input.requestId,
      { id: quest.id, requirements, place: null, quest },
      {},
    );
  }

  // provide の事前確認。その品から今出せる数と出せない理由を返す（ADR-144）。
  async quote(
    db: Db,
    world: string,
    w: World,
    actor: string,
    input: Provide,
    fit?: MaterialFit,
  ) {
    const target =
      (await this.materials(db, world, input.reservationId)) ??
      reject("材料を集めている予約を指定してください");
    const context = this.store.context(w.id);
    const [here] = await directPlaces(context, actor);
    return this.inspectProvision(
      context,
      target,
      actor,
      local(target, here) ? here : undefined,
      input,
      fit,
    );
  }

  private needsClaim(target: Materials, actor: string) {
    const claim = target.commission;
    return claim && (claim.claimant !== actor || claim.due <= this.now());
  }

  private async closed(world: string, target: Materials) {
    return (
      !target.quest &&
      !target.commission &&
      (await this.cancelled(world, target.id))
    );
  }

  // 依頼文の推奨工程は必須条件にしない。要件自体に仕様がある場合は同名でも照合する。
  private async materialFit(
    context: Context,
    actor: string,
    target: Materials,
    requirement: Requirement,
    item: { id: string; text: string },
  ): Promise<MaterialFit | undefined> {
    const specification =
      target.commission &&
      !requirement.itemId &&
      requirement.label.split("：").slice(1).join("：").trim();
    if (!specification && named(requirement.label, item.text)) return;
    const names = { requirement: requirement.label, item: item.text };
    if (!target.commission) return names;
    // 改名や受け渡しの際の説明を、成立時の経緯として扱わない。
    const description = await readItemDescription(
      context,
      actor,
      item.id,
      +this.now(),
      undefined,
      undefined,
      true,
    );
    const { definition, origin, states, inherited } =
      description ?? reject("提供する品の記録が変わりました");
    return {
      ...names,
      records: {
        ...(specification && { specification }),
        ...(definition && { definition }),
        ...(origin && origin !== definition && { origin }),
        ...(states.length && { states }),
        ...(inherited.length && { inherited }),
      },
    };
  }

  // 適合の意味判断はロックを取る前に済ませ、確定時には照合した正本と一致するかを調べる。
  async fitInput(world: string, w: World, actor: string, input: Provide) {
    const target = await this.materials(this.pool, world, input.reservationId);
    if (
      !target ||
      target.quest?.keeperLeft ||
      this.needsClaim(target, actor) ||
      (await this.closed(w.id, target))
    )
      return;
    const requirement = target.requirements[input.requirement];
    if (
      !requirement ||
      requirement.itemId ||
      requirement.usage === "action" ||
      requirement.provided >= requirement.count
    )
      return;
    const context = this.store.context(w.id);
    if (target.commission) {
      const [here] = await directPlaces(context, actor);
      if (
        !local(target, here) ||
        "code" in (await itemInReach(context, actor, here, input.itemId))
      )
        return;
    }
    const item = await context.node(input.itemId);
    if (item?.kind === "existence")
      return this.materialFit(context, actor, target, requirement, item);
  }

  // 計画の残る提供を、保存した内容の結果で返すか。false なら、要求IDの確定記録で成立か取り消しかを決める（#1861）。
  async settleProvided(db: Db, world: string, w: World, request: string) {
    const read = async () =>
      (
        await db.query<{
          reservation: string;
          commit: string | null;
          result: Result | null;
          staged: boolean;
        }>(
          `SELECT reservation,mutation->>'commit' AS commit,result,
             EXISTS(SELECT 1 FROM blueprint_quest WHERE id=reservation) AS staged
           FROM reservation_mutation WHERE request=$1`,
          [request],
        )
      ).rows[0];
    const confirmed = !!(await this.store.receipt(w.id, request));
    let saved = await read();
    // 要求IDで確定する提供は、確定の前なら取り消せる。ほかは回収が確定させるので、先に同じ処理で決着させる。
    if (saved?.commit && (confirmed || saved.commit !== request)) {
      await this.pending(db, world, w, saved.reservation);
      saved = await read();
    }
    if (!saved?.result) return false;
    if (!("state" in saved.result)) return !confirmed;
    // 段階を完成させる提供は別のIDで確定を試みるので、要求IDでは試みた記録が残らない。
    return (
      confirmed || (saved.staged && !(await this.store.claimed(w.id, request)))
    );
  }

  // 世界で成立した提供か。後処理の前は保存した内容の確定記録で、後は結果で見分ける。
  // 計画の残る提供は、不成立でも決着していれば、その結果を返せる。
  async provided(db: Db, world: string, request: string, planned: boolean) {
    const saved = (
      await db.query<{ commit: string | null; result: Result | null }>(
        "SELECT mutation->>'commit' AS commit,result FROM reservation_mutation WHERE request=$1",
        [request],
      )
    ).rows[0];
    return (
      !!saved &&
      (saved.result
        ? planned || !("state" in saved.result)
        : !!(await this.store.receipt(world, saved.commit!)))
    );
  }

  async fit(world: string, w: World, actor: string, input: Provide) {
    const fit = await this.fitInput(world, w, actor, input);
    if (fit) return this.ask(input.requestId, fit);
  }

  // 適合が0.80以上なら、確定時に照合する資料を返す。
  async ask(requestId: string, fit: MaterialFit) {
    const score = await this.decide(requestId, fit).catch((e) => {
      if (
        e instanceof Measured ||
        (e instanceof AccessError &&
          (e.code === "JUDGMENT_MATERIAL_LIMIT" ||
            e.code === "JUDGMENT_UNAVAILABLE"))
      )
        throw e;
      return 0;
    });
    return (score ?? 0) >= 0.8 ? fit : undefined;
  }

  // 取り置きの追加・取り下げと、クエストの段階の完成・中止を、意図を保存してから確定する。
  private async change(
    db: pg.PoolClient,
    world: string,
    w: World,
    context: Context,
    actor: string,
    request: string,
    target: Materials,
    { added, withdrawn }: { added?: Contribution; withdrawn?: Contribution },
  ) {
    const quest = target.quest;
    const requirements = target.requirements.map((item) => ({ ...item }));
    if (added) requirements[added.requirement]!.provided += added.count;
    if (withdrawn)
      requirements[withdrawn.requirement]!.provided -= withdrawn.count;
    const cancelled = quest?.phase === "cancelled";
    // 状態の予約は、ほかの契機と合わせて予約の確定で成立させる。
    const complete = !!quest && !cancelled && !missing(requirements);
    const released =
      complete || cancelled
        ? await this.contributions(db, target.id)
        : withdrawn
          ? [withdrawn]
          : [];
    const phase = quest?.phase as "build" | "open" | "craft";
    const commit = complete
      ? derivedId(`blueprint:${quest!.id}:${phase}`)
      : request;
    // 依頼に納めた品は報酬を取り置いた所へ移し、その場で報酬を払う。取り置きは残さない（ADR-190）。
    const paid =
      added && target.reward
        ? await rewardPayment(
            context,
            commit,
            w.at,
            target.reward,
            actor === target.issuer ? 0 : added.count,
            actor,
            // 払うときに生む報酬の依頼は、納めた品を世界から除く（ADR-193）。
            "minted" in target.reward
              ? [{ type: "consume", id: added.itemId, count: added.count }]
              : added.heldBy === target.reward.heldBy
                ? []
                : [
                    {
                      type: "move",
                      item: added.itemId,
                      from: added.heldBy,
                      to: target.reward.heldBy,
                      count: added.count,
                      basis: "依頼に納めた品",
                    },
                  ],
          )
        : undefined;
    const plan = paid
      ? { changes: paid.changes, at: paid.at, offers: [] }
      : complete
        ? await this.planStage(context, w, quest!, phase, commit, [
            ...released,
            ...(added ? [added] : []),
          ])
        : {
            changes: { nodes: [], revisions: [], edges: [], endEdges: [] },
            at: w.at,
            offers: [],
          };
    await context.checkInventory(plan.changes);
    const mutation: Mutation = {
      ...plan,
      reservation: target.id,
      ...(quest && { quest }),
      requirements:
        cancelled || (target.commission && !missing(requirements))
          ? null
          : !complete
            ? requirements
            : quest!.phase === "open"
              ? needed(quest!.requirements.open)
              : null,
      commit,
      dependencies: context.dependencies,
      directScope: directChangeScope(plan.changes),
      reservations: paid
        ? paid.reservations
        : {
            release: released.map((item) => item.id),
            ...(added && !complete
              ? {
                  add: {
                    id: added.id,
                    itemId: added.itemId,
                    count: added.count,
                  },
                }
              : {}),
          },
      released: [
        ...released.map((item) => item.id),
        ...((complete || paid) && added ? [added.id] : []),
      ],
      ...(added ? { added } : {}),
      ...(paid && {
        reward: paid.reward,
        paid: rewardMessage(target.reward!, paid.amount),
      }),
    };
    await db.query(
      "INSERT INTO reservation_mutation(request,world,reservation,mutation) VALUES($1,$2,$3,$4)",
      [request, world, target.id, mutation],
    );
    // 意図を先に保存し、グラフの確定後にSQL側だけを再開できるようにする。
    await db.query("COMMIT");
    await db.query("BEGIN");
    await db.query("SELECT id FROM bot_request WHERE id=$1 FOR UPDATE", [
      request,
    ]);
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,225))", [
      world,
    ]);
    await this.pending(db, world, w, target.id);
    const done = (
      await db.query<{ result: Result }>(
        "SELECT result FROM reservation_mutation WHERE request=$1",
        [request],
      )
    ).rows[0]!.result;
    return this.result(done, actor);
  }

  private async show(
    context: Context,
    quest: Quest,
    requirements: Needed[],
    actor: string,
    here: string | undefined,
    isLocal: boolean,
    hasContributions: boolean,
    startBlock: () => Promise<Reason | undefined>,
  ) {
    const view = this.view(quest, actor, requirements);
    const draft = quest.phase === "draft";
    const collecting = requirements.length > 0;
    const consent = !draft
      ? phaseBlock
      : actor !== quest.plan.keeperId
        ? reason(
            "KEEPER_REQUIRED",
            `${keeperTitle(quest.template)}に指定された人物が同意できます`,
          )
        : quest.consent
          ? reason(
              "CONSENT_ALREADY_GIVEN",
              `${keeperTitle(quest.template)}の同意を受け付け済みです`,
            )
          : undefined;
    let start = startRestriction(quest, actor);
    if (!start)
      start =
        here !== quest.plan.placeId
          ? wrongPlace
          : ((
              await this.inspectSite(
                context,
                quest,
                quest.plan.product
                  ? "craft"
                  : quest.plan.building
                    ? "build"
                    : "open",
              )
            ).issue ?? (await startBlock()));

    const place = async (id: string) => ({
      id,
      label: (await context.node(id))?.text ?? id,
    });
    const contributionPlaces = [];
    for (const id of new Set([
      quest.plan.placeId,
      ...(quest.buildingId ? [quest.buildingId] : []),
    ]))
      contributionPlaces.push(await place(id));
    const current = here ? await place(here) : null;
    await context.validate();
    return {
      ...view,
      location: { current, contributionPlaces },
      actions: {
        "blueprint-consent": action(consent),
        "blueprint-start": action(start),
        // 品ごとに出せる数は provide の事前確認（--quote）で確かめる。
        provide: action(
          !collecting
            ? phaseBlock
            : quest.keeperLeft
              ? keeperLeft(quest)
              : isLocal
                ? undefined
                : wrongPlace,
        ),
        withdraw: action(
          !collecting
            ? phaseBlock
            : hasContributions
              ? undefined
              : reason(
                  "NO_CONTRIBUTIONS",
                  "取り下げられる本人の取り置きがありません",
                ),
        ),
        "blueprint-cancel": action(
          !collecting
            ? phaseBlock
            : actor === quest.author || actor === quest.plan.keeperId
              ? undefined
              : reason(
                  "CANCEL_AUTHORITY_REQUIRED",
                  `発案者または${keeperTitle(quest.template)}が中止できます`,
                ),
        ),
      },
    };
  }

  private async inspectProvision(
    context: Context,
    target: Materials,
    actor: string,
    here: string | undefined,
    { requirement: index, itemId }: Provide,
    fit?: MaterialFit,
  ): Promise<ProvisionCheck> {
    if (this.needsClaim(target, actor))
      return {
        maxCount: 0,
        reason: reason(
          "COMMISSION_REQUIRED",
          "掲示板で start --reservation を使って受注した期限内の依頼にだけ納品できます",
        ),
      };
    if (target.quest?.keeperLeft)
      return { maxCount: 0, reason: keeperLeft(target.quest) };
    const requirement = target.requirements[index];
    if (!here)
      return {
        maxCount: 0,
        reason: target.quest
          ? wrongPlace
          : reason(
              "RESERVATION_LOCATION_REQUIRED",
              "状態を申請した場所へ移動してください",
            ),
      };
    if (await this.closed(context.worldId, target))
      return {
        maxCount: 0,
        reason: reason(
          "RESERVATION_ENDED",
          "この予約は取りやめが確定しているため、納品できません。品は取り置かれていません",
        ),
      };
    if (!requirement)
      return {
        maxCount: 0,
        reason: reason(
          "REQUIREMENT_REQUIRED",
          "requirements にある要件の番号を指定してください",
        ),
      };
    if (requirement.usage === "action")
      return {
        maxCount: 0,
        reason: reason(
          "ACTION_REQUIREMENT",
          "行動の回数で数える要件は品では満たせません。予約の対象を選び、要件に合う行動を申請すると数えます",
        ),
      };
    const remaining = requirement.count - requirement.provided;
    if (remaining === 0)
      return {
        maxCount: 0,
        remaining,
        reason: reason("REQUIREMENT_FILLED", "この品は必要数に達しています"),
      };

    const mismatch = reason("ITEM_MISMATCH", "要件に合う品を指定してください");
    if (requirement.itemId && requirement.itemId !== itemId)
      return { maxCount: 0, remaining, reason: mismatch };
    const holding = await itemInReach(context, actor, here, itemId);
    if ("code" in holding) return { maxCount: 0, remaining, reason: holding };

    const item = await context.node(itemId);
    if (item?.kind !== "existence")
      return { maxCount: 0, remaining, reason: mismatch };
    const check = await this.materialFit(
      context,
      actor,
      target,
      requirement,
      item,
    );
    if (check && (!fit || canonical(check) !== canonical(fit)))
      return { maxCount: 0, remaining, reason: mismatch };
    const totalCount = item.count ?? 1;
    const reservedCount = await context.reserved(itemId);
    const capacity = Math.min(totalCount - reservedCount, remaining);
    const finishes =
      capacity === remaining &&
      target.requirements.every(
        (other, i) => i === index || other.provided === other.count,
      );
    const completionBlock =
      finishes && target.quest
        ? (
            await this.inspectSite(
              context,
              target.quest,
              target.quest.phase as "build" | "open" | "craft",
            )
          ).issue
        : undefined;
    // 完成条件が不足している間は、必要数の1個手前まで取り置ける。
    const maxCount = Math.max(0, capacity - (completionBlock ? 1 : 0));
    const issue =
      maxCount > 0
        ? undefined
        : (completionBlock ??
          reason(
            "ITEM_RESERVED",
            "取り置きのない分がありません。取り置きの状況を確認してください",
          ));
    return {
      remaining,
      totalCount,
      reservedCount,
      maxCount,
      heldBy: holding.heldBy,
      ...(issue ? { reason: issue } : {}),
      ...(completionBlock ? { completionBlock } : {}),
    };
  }

  private async provision(
    context: Context,
    target: Materials,
    here: string | undefined,
    actor: string,
    input: Provide,
    fit?: MaterialFit,
  ): Promise<Contribution> {
    const check = await this.inspectProvision(
      context,
      target,
      actor,
      here,
      input,
      fit,
    );
    if (input.count > check.maxCount || !check.heldBy)
      return reject(
        check.reason?.message ??
          check.completionBlock?.message ??
          `この品は${check.maxCount}個まで提供できます。提供する数量を確認してください`,
      );
    return {
      id: input.requestId,
      actor,
      itemId: input.itemId,
      heldBy: check.heldBy,
      count: input.count,
      requirement: input.requirement,
    };
  }

  private async planStage(
    context: Context,
    w: World,
    quest: Quest,
    phase: "build" | "open" | "craft",
    request: string,
    completion: Contribution[],
  ) {
    const ops: BelongingOp[] = [];
    const offers: Offer[] = [];
    const destinations = new Map<string, string>();
    const source = quest.plan.placeId;
    const basis = quest.plan.description;
    for (const item of await used(
      context,
      completion,
      quest.requirements[phase] ?? [],
    )) {
      if (phase !== "open")
        ops.push({ type: "consume", id: item.itemId, ...item.amount });
      else if (item.heldBy !== quest.buildingId) {
        await context.assertMovable(item.itemId);
        ops.push({
          type: "move",
          item: item.itemId,
          from: item.heldBy,
          to: quest.buildingId!,
          basis,
          ...item.amount,
        });
      }
    }
    if (phase === "craft") {
      const product = (quest.productId = derivedId(
        `blueprint:${quest.id}:product`,
      ));
      if (quest.template.installation) {
        ops.push(
          {
            type: "locate",
            subjectId: product,
            text: basis,
            aboutIds: [source],
          },
          {
            type: "grant",
            person: quest.plan.keeperId,
            storage: product,
            basis,
          },
        );
      }
    }
    const plan = await planBelongings(
      context,
      request,
      w.at,
      ops,
      destinations,
    );
    const { changes, at } = plan;
    for (const item of completion)
      if (
        !(await context.relations(item.itemId, "has", "in", latest)).some(
          (edge) => !edge.role && edge.source === item.heldBy,
        )
      )
        return reject("取り置いた品の所在を確認できません");
    quest.contributors = [
      ...new Set([
        ...quest.contributors,
        ...completion.map((item) => item.actor),
      ]),
    ];
    if (phase === "craft") {
      const id = quest.productId!;
      const { label, labelSourceId, drawSourceId } = quest.plan.product!;
      // 名前を引く表を指定した製作は、完成時に一度だけ引く。結果は確定の意図と一緒に保存される。
      const table = labelSourceId
        ? (await drawSource(context, labelSourceId))?.drawTable
        : undefined;
      const drawn = table ? (await drawEntry(table)).result : undefined;
      const text = label ?? (drawn?.kind === "item" ? drawn.label : undefined);
      if (!text) return reject("完成品の名前を引く固定表を確認してください");
      const shared = drawSourceId
        ? await drawSource(context, drawSourceId)
        : undefined;
      if (shared) changes.edges.push(drawEdge(id, shared.id, at));
      changes.nodes.push({
        id,
        kind: "existence",
        text,
        ...(quest.template.installation
          ? {
              storageLimitSlots:
                quest.storageLimitSlots ??
                (await context.inventoryLimits()).storageSlots,
            }
          : {}),
      });
      if (!quest.template.installation)
        changes.edges.push({
          id: derivedId(request + ":hold"),
          kind: "has",
          source: quest.plan.keeperId,
          target: id,
          text: basis,
          period: { from: at },
        });
    } else if (phase === "build") {
      const from = await context.node(source);
      const id = derivedId(`blueprint:${quest.id}:building`);
      const building = quest.plan.building!;
      if (!from) return reject("建設地を確認してください");
      addRoute(
        changes,
        quest.id,
        at,
        from,
        { id, text: building.label },
        basis,
      );
      const node = changes.nodes.find((node) => node.id === id);
      if (node?.kind === "existence")
        node.storageLimitSlots =
          quest.storageLimitSlots ??
          (await context.inventoryLimits()).storageSlots;
      changes.edges.push({
        id: derivedId(`blueprint:${quest.id}:storage`),
        kind: "has",
        role: "use",
        source: quest.plan.keeperId,
        target: id,
        text: basis,
        period: { from: at },
      });
      addFounder(
        changes,
        `blueprint:${quest.id}:build`,
        at,
        { id, text: building.label },
        quest.author,
        "builder",
      );
      quest.buildingId = id;
    } else {
      for (const { stockCount, ...item } of quest.plan.shop!.stock) {
        const id = destinations.get(item.itemId) ?? item.itemId;
        const label = quest.requirements.open.find(
          (requirement) => requirement.itemId === item.itemId,
        )!.label;
        offers.push({
          ...item,
          id: derivedId(`blueprint:${quest.id}:offer:${item.itemId}`),
          sellerId: quest.plan.keeperId,
          storageId: quest.buildingId!,
          itemId: id,
          itemLabel: label,
        });
        void stockCount;
      }
    }
    quest.phase = phase === "build" && quest.plan.shop ? "open" : "done";
    return {
      changes: atTime(changes, at),
      at,
      offers,
      notice: {
        id: `blueprint:${quest.id}:${phase}`,
        actors: [quest.author, quest.plan.keeperId, ...quest.contributors],
        text: `${phase === "craft" ? "製作が完了しました" : phase === "build" ? "建築が完了しました" : "店が開店しました"}。${phase === "craft" ? "物品" : "場所"} ${quest.productId ?? quest.buildingId}。設計図 ${quest.id}`,
      },
    };
  }
}
