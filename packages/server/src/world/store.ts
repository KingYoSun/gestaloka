import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  int,
  type Driver,
  type ManagedTransaction,
  type QueryConfig,
} from "neo4j-driver";
import { z } from "zod";
import {
  InstallationPolicy,
  type CommandRestriction,
} from "@gestaloka/contracts";
import {
  semanticConfig,
  setupSemantic,
  indexSemanticExperience,
  indexSemanticJudgmentEdge,
  judgmentEdgeFilter,
  judgmentOpenEnd,
  judgmentKeyword,
  judgmentQueryVectors,
  judgmentReferenceFields,
  definitionProjection,
  indexedDefinition,
  judgmentShortId,
  judgmentTailNames,
  namedIn,
  scopedSemanticConfig,
  semanticJudgmentEdgeScores,
  semanticExperiences,
  setupJudgmentLookup,
  type StateExperienceHit,
  type JudgmentEdgeKind,
} from "./judgment-semantic.js";
import { visibleTo } from "./belongings.js";
import { exploreRouteLimit, routeEndpoints } from "./locations.js";
import {
  conditionAnchors,
  evaluateCondition,
  instantPlaceEdge,
} from "./conditions.js";
import {
  editBundle,
  InventoryBundleError,
  parseBundle,
  readBundle,
  type BundleCommand,
} from "./inventory-bundles.js";
import {
  attachedItems,
  defaultInventoryLimits,
  checkSkillChange,
  skillCapacityError,
  usedSkillSlots,
  initializeInventory,
  inventoryChange,
  inventoryStackKey,
  inventoryState,
  saveInventory,
  type InventoryLimits,
} from "./inventory.js";
import {
  Change,
  RelationKind,
  WorldEdge,
  WorldNode,
  checkGraph,
  connectionError,
  type CommitStock,
  bindingScripts,
  bindingPeriods,
  bindingError,
  normalizeChange,
  requestedChange,
  derivedId,
  isPlaceSeriesMembership,
  isRespawnHome,
  actionExperience,
  respawnHome,
  skillHeading,
  itemDefinitionId,
  summaryId,
  summaryText,
  type SummaryKind,
} from "./model.js";

export {
  Change,
  RelationKind,
  WorldEdge,
  WorldNode,
  BelongingRole,
  derivedId,
} from "./model.js";
type Direction = "in" | "out";
type InventoryActors = (worldId: string, ids: string[]) => Promise<Set<string>>;
export type Lease = { worldId: string; runId: string; generation: number };
// 確定がこの呼び出しで新しい控えを作ったか。前からある控えを返したときは false のまま（ADR-243）。
export type CommitWrite = { created: boolean };
export type Dependency = { key: string; version: number };
const storageBase = { storageId: z.uuid() };
const StorageEffect = z.discriminatedUnion("type", [
  z.object({
    ...storageBase,
    type: z.literal("install"),
    placeId: z.uuid(),
    managerId: z.uuid(),
    policy: InstallationPolicy,
  }),
  z.object({
    ...storageBase,
    type: z.literal("relocate"),
    placeId: z.uuid(),
    managerId: z.uuid(),
  }),
  z.object({
    ...storageBase,
    type: z.literal("post"),
    allocationIds: z.array(z.uuid()),
  }),
  z.object({
    ...storageBase,
    type: z.literal("withdraw"),
    allocationId: z.uuid(),
  }),
  z.object({
    ...storageBase,
    type: z.literal("claim"),
    allocationId: z.uuid(),
    sender: z.uuid(),
    receiver: z.uuid(),
    itemId: z.uuid(),
    label: z.string(),
    count: z.number().int().positive(),
    remaining: z.number().int().nonnegative(),
  }),
]);
export type StorageEffect = z.infer<typeof StorageEffect>;
export type PickupAllocation = {
  id: string;
  itemId: string;
  count: number;
  storageId: string;
  sender: string;
  recipient: string;
  label: string;
};
export type Receipt = {
  storageEffect?: StorageEffect;
  management?: { editorId: string; reason: string; requestHash: string };
  commitId: string;
  runId: string;
  at: number;
  committedAt: string;
  changes: Change;
  versions?: Record<string, { before: number; after: number }>;
};
export class WorldConflict extends Error {}
export class ReservedStock extends WorldConflict {}
// 判断に使った記録が、読んでから確定するまでに変わった。読み直せば判断し直せる。
export class ContextChanged extends WorldConflict {}
export class UnresolvedCondition extends WorldConflict {}
export class FixedPlaceMovement extends WorldConflict {
  constructor() {
    super("固定場所そのものの所在や所持先は変更できません");
  }
}
export const spUseProhibition = "system:sp-use-prohibited";
export const strictReview = "system:strict-review";
export function isStrictReview(edge: WorldEdge) {
  return (
    edge.kind === "status" &&
    edge.role === "content" &&
    edge.text === strictReview
  );
}
export function isSpUseProhibition(edge: WorldEdge) {
  return (
    edge.kind === "status" &&
    edge.role === "content" &&
    edge.text === spUseProhibition
  );
}
export const isProtectedStatus = (edge: WorldEdge) =>
  isSpUseProhibition(edge) || isStrictReview(edge);
const strictReviewAdminRequired = () =>
  new WorldConflict("厳格審査の状態は管理者だけが付与・変更できます");
const spUseProhibitionAdminRequired = () =>
  new WorldConflict("SP使用禁止の状態は管理者だけが付与・変更できます");
const respawnHomeCommandRequired = () =>
  new WorldConflict("ホームは専用の設定操作で変更してください");
export type ItemReservations = {
  add?: { id: string; itemId: string; count: number };
  allocations?: PickupAllocation[];
  release: string[];
  // release[0] から依頼の報酬を払う確定に付ける。品と、払う分に残りを足した個数が取り置きと合わなければ確定しない（#1747）。
  payment?: { itemId: string; count: number; remaining: number };
};
// 取り置き escrowId から報酬 count 個を払い、残り remaining 個を next へ置き直した記録（#1747）。
export type RewardPaid = NonNullable<ItemReservations["payment"]> & {
  escrowId: string;
  next?: string;
};

const nodeKey = (id: string) => `node:${id}`;
const placeKey = (id: string) => `fixed-place:${id}`;
const edgeKey = (id: string) => `edge:${id}`;
const restrictionSubject: Record<CommandRestriction, string> = {
  say: "restrictedSpeaker",
  move: "restrictedMover",
  "vehicle-travel": "restrictedVehicle",
};
// 関係の索引は種類ごとにある。種類を省いた照合は索引を使えず、世界中の関係を走査する。
const edgeById = `CALL () { ${RelationKind.options
  .map(
    (kind) =>
      `MATCH ()-[r:${kind} {worldId: $worldId, id: $id}]->() RETURN r.data AS data`,
  )
  .join(" UNION ALL ")} } RETURN data`;
const edgesById = `UNWIND $ids AS id CALL (id) { ${RelationKind.options
  .map(
    (kind) =>
      `MATCH ()-[r:${kind} {worldId:$worldId,id:id}]->() RETURN r.data AS data`,
  )
  .join(" UNION ALL ")} } RETURN data`;
const judgmentTextKey = '"text":"';
const evidenceKinds = ["status", "has"] as const;
type EvidenceCursor = `evidence-${JudgmentEdgeKind}`;
// 旧版が保存した抜粋の有無にかかわらず正本から先頭400文字を読む。JSONエスケープは1文字で最大6字。
const judgmentProjection = `WITH id,data,split(data,$textKey) AS fields
  WITH id,data,head(fields) AS prefix,
       CASE WHEN size(fields)>1 THEN substring(data,size(head(fields))+size($textKey)) ELSE '' END AS rest
  WITH id,data,prefix,rest,head(split(rest,'","')) AS first
  WITH id,data,prefix,rest,
       CASE WHEN first=rest THEN left(first,CASE WHEN size(first)>2 THEN size(first)-2 ELSE 0 END) ELSE first END AS text
  WITH id,data,prefix,rest,text,size(text)>400 AS long
  RETURN id,
    CASE WHEN long THEN null ELSE data END AS data,
    CASE WHEN long THEN prefix END AS prefix,
    CASE WHEN long THEN left(text,CASE WHEN left(text,400) CONTAINS '\\\\' THEN 2400 ELSE 401 END) END AS preview,
    CASE WHEN long THEN substring(rest,size(text)) END AS suffix`;

export type JudgmentPreview<T> = T & {
  judgmentTruncated?: true;
};
function parseJudgmentRecord<T extends object>(
  row: { get(key: string): unknown },
  schema: { parse(value: unknown): T },
): JudgmentPreview<T> {
  const data = row.get("data");
  if (typeof data === "string") return schema.parse(JSON.parse(data));
  const preview = row.get("preview") as string;
  const complete = /^(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-f]{4})){0,400}/iu.exec(
    preview,
  )![0];
  const value = schema.parse(
    JSON.parse(
      `${row.get("prefix")}${judgmentTextKey}${complete}${row.get("suffix")}`,
    ),
  );
  return complete === preview ? value : { ...value, judgmentTruncated: true };
}
export const relationKey = (
  id: string,
  kind: RelationKind,
  direction: Direction,
) => `relations:${id}:${kind}:${direction}`;
const routeKey = (id: string) => `routes:${id}`;
type CountChange = { countBefore: number; countAfter: number };
const experienceToken = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const placeNameKey = (name: string) => `place-name:${experienceToken(name)}`;
const experienceTime = (at: number) => String(at).padStart(16, "0");
const experienceWords = new Intl.Segmenter("ja", { granularity: "word" });
// 分かち書きで複合語の区切りが揺れる場合にも、隣り合う漢字で照合する。
export function experienceTerms(text: string, singleKanji = false) {
  const normalized = text.normalize("NFKC").toLowerCase();
  const terms = Array.from(experienceWords.segment(normalized))
    .filter(
      ({ isWordLike, segment }) =>
        isWordLike &&
        judgmentKeyword(segment) &&
        (segment.length > 1 ||
          (singleKanji && /^\p{Script=Han}$/u.test(segment))),
    )
    .map(({ segment }) => segment.replace(/(?<=\p{Script=Han})[ぁ-ん]+$/u, ""));
  for (const [word] of normalized.matchAll(/\p{Script=Han}{2,}/gu)) {
    const letters = Array.from(word);
    for (let i = 1; i < letters.length; i++)
      terms.push(letters[i - 1]! + letters[i]);
  }
  return Array.from(new Set(terms), experienceToken);
}

// 製作に使う所持関係は、埋め込みがなくても技能の見出し・取得経緯・現物を引けるようにする。
const holdingOwner = (world: string, holder: string, skill: boolean) =>
  experienceToken(`${world}:${holder}:${skill ? "skill" : "item"}`);

async function indexHoldings(
  tx: ManagedTransaction,
  targets: { worldId: string; id: string; stateOnly?: boolean }[],
  byEdge = false,
) {
  const { records } = await tx.run(
    `UNWIND $targets AS v
     ${byEdge ? "MATCH ()-[r:has {worldId:v.worldId,id:v.id}]->(n)" : "MATCH ()-[r:has]->(n:WorldNode {worldId:v.worldId,id:v.id})"}
     WHERE r.validTo IS NULL AND ${judgmentEdgeFilter("has", "r")}
       AND (r.role IS NULL OR NOT coalesce(v.stateOnly,false))
     SET r.judgmentSemanticLock=true REMOVE r.judgmentSemanticLock
     WITH r,n WHERE r.validTo IS NULL
     CALL (n) {
       OPTIONAL MATCH ()-[first:has]->(n) WHERE first.role IS NULL AND n.kind='existence'
       RETURN first.data AS origin ORDER BY first.validFrom,first.validTo LIMIT 1
     }
     CALL (n) {
       MATCH (n)-[st:status]->()
       WHERE n.kind='existence' AND st.role='content'
       RETURN max(coalesce(st.validTo,${judgmentOpenEnd})) AS stateUntil
     }
     RETURN r.worldId AS world, r.data AS edge, n.data AS node, origin, stateUntil, ${definitionProjection} AS definitions`,
    { targets },
  );
  if (records.length)
    await tx.run(
      `UNWIND $rows AS row
     MATCH ()-[r:has {worldId:row.world,id:row.id}]->()
     SET r += row.fields, r.judgmentSemanticThrough=${judgmentOpenEnd}`,
      {
        rows: records.map((row) => {
          const world: string = row.get("world"),
            edge: WorldEdge = JSON.parse(row.get("edge")),
            node: WorldNode = JSON.parse(row.get("node")),
            fields = judgmentReferenceFields(edge, node);
          const definition = indexedDefinition(node.id, row.get("definitions"));
          const origin = !definition && row.get("origin");
          return {
            world,
            id: edge.id,
            fields: {
              ...fields,
              judgmentOwner: holdingOwner(
                world,
                edge.source,
                edge.role === "skill",
              ),
              judgmentTerms: experienceTerms(
                [
                  fields.judgmentSemanticName,
                  node.text,
                  definition ?? edge.text,
                  origin && JSON.parse(origin).text,
                ].join("\n"),
                true,
              ).join(" "),
              judgmentStateUntil: row.get("stateUntil"),
              judgmentSemanticAnchor: edge.source,
            },
          };
        }),
      },
    );
}

function experienceIndexFields(
  world: string,
  actor: string,
  at: number,
  text: string,
) {
  return {
    experienceOwner: experienceToken(`${world}:${actor}`),
    experienceAt: experienceTime(at),
    experienceTerms: experienceTerms(text).join(" "),
  };
}
const experienceReference = (id: string) =>
  id.toLowerCase().replaceAll("-", "");
function experienceReferences(
  ids: Iterable<string>,
  nodes: ReadonlyMap<string, WorldNode>,
) {
  const refs = new Set<string>();
  for (const id of ids) {
    refs.add(`id${experienceReference(id)}`);
    const node = nodes.get(id);
    if (node?.kind === "existence" && node.seriesId)
      refs.add(`series${experienceReference(node.seriesId)}`);
  }
  return [...refs];
}
// A status already represented by its actor's action event must not be offered twice.
function representedStates(changes: Change) {
  const owners = new Map(
    changes.edges
      .filter((e) => e.kind === "happen" && e.text === actionExperience)
      .map((e) => [e.target, e.source]),
  );
  return new Map(
    changes.edges
      .filter(
        (e) =>
          e.kind === "status" && e.role === "about" && owners.has(e.target),
      )
      .map((e) => [e.source, owners.get(e.target)!]),
  );
}
const stateExperienceKey = (actor: string) => "state-experiences:" + actor;
function stateExperienceFields(
  world: string,
  actor: string,
  at: number,
  subject: WorldNode,
  state: WorldNode,
  prefix: "stateStart" | "stateEnd",
  requestId: string,
) {
  if (
    state.kind !== "script" ||
    state.spawn ||
    (subject.id !== actor &&
      (!visibleTo(state, actor, true) || !visibleTo(subject, actor, true)))
  )
    return {};
  const text = `${subject.text}で次の状態が${prefix === "stateStart" ? "成立" : "終了"}した。${state.text}`;
  return {
    semanticDue: 0,
    semanticClaim: null,
    [prefix + "Request"]: requestId,
    [prefix + "Owner"]: experienceToken(world + ":" + actor),
    [prefix + "At"]: experienceTime(at),
    [prefix + "Terms"]: experienceTerms(
      subject.text + " " + state.text,
      true,
    ).join(" "),
    [prefix + "Refs"]: experienceReferences(
      [subject.id],
      new Map([[subject.id, subject]]),
    ).join(" "),
    [prefix + "Text"]: text,
  };
}
const edgeKeys = (edge: WorldEdge) => [
  edgeKey(edge.id),
  relationKey(edge.source, edge.kind, "out"),
  relationKey(edge.target, edge.kind, "in"),
];
const observationKeys = (edge: WorldEdge) => [
  ...(edge.observation?.sourceIds ?? []).map((id) => `source:${id}`),
  ...(edge.observation?.pathIds ?? []).map(edgeKey),
];

// 直接の観測先と間接参照を同じ索引で引く。過去の観測が終わっても参照できる。
type ObservationReference = { observer: string; target: string };
const observationTargets = (edge: WorldEdge) => [
  ...new Set([edge.target, ...(edge.observation?.sourceIds ?? [])]),
];

async function indexObservationReferences(
  tx: ManagedTransaction,
  worldId: string,
  references: readonly ObservationReference[],
) {
  if (!references.length) return;
  await tx.run(
    `UNWIND $references AS r
     WITH DISTINCT r.observer AS observer,r.target AS target ORDER BY observer,target
     MERGE (:WorldObservationReference {worldId:$worldId,observer:observer,target:target})`,
    { worldId, references },
  );
}

async function version(tx: ManagedTransaction, worldId: string, key: string) {
  const result = await tx.run(
    "MATCH (g:WorldGuard {worldId: $worldId, key: $key}) RETURN g.version AS version",
    { worldId, key },
  );
  return Number(result.records[0]?.get("version") ?? 0);
}

async function lock(tx: ManagedTransaction, worldId: string, key: string) {
  const result = await tx.run(
    `MERGE (g:WorldGuard {worldId: $worldId, key: $key})
    ON CREATE SET g.version = 0
    SET g._lock = true REMOVE g._lock RETURN g.version AS version`,
    { worldId, key },
  );
  return Number(result.records[0]!.get("version"));
}

async function recordedLocations(
  tx: ManagedTransaction,
  worldId: string,
  actors: string[],
  at?: number,
) {
  const { records } = await tx.run(
    `UNWIND $actors AS id MATCH (:WorldNode {worldId:$world,id:id})-[c:status {role:'content'}]->()
     WHERE c.worldId=$world AND c.data CONTAINS $marker
       AND ($at IS NULL OR c.validFrom<=$at)
     RETURN id,max(c.validFrom) AS latest,max(coalesce(c.validTo,c.validFrom)) AS last,
       [x IN collect(c) WHERE x.validTo IS NULL OR ($at IS NOT NULL AND $at<x.validTo) | x.data] AS active`,
    { world: worldId, actors, marker: '"text":"location"', at: at ?? null },
  );
  return new Map(
    records.map((row) => [
      row.get("id") as string,
      {
        latest: Number(row.get("latest")),
        last: Number(row.get("last")),
        active: (row.get("active") as string[]).map((data) =>
          WorldEdge.parse(JSON.parse(data)),
        ),
      },
    ]),
  );
}

// 説明式の未選出候補は、検索・判定資料・受領の表示には渡さない。
export function withoutDrawCandidates(node: WorldNode): WorldNode {
  if (node.kind !== "script" || !node.drawCandidates) return node;
  const visible = { ...node };
  delete visible.drawCandidates;
  return visible;
}

export class WorldContext {
  readonly #dependencies = new Map<string, number>();
  readonly #histories = new Map<string, WorldEdge[]>();
  readonly #judgmentQueries = new Map<
    string,
    ReturnType<typeof judgmentQueryVectors>
  >();
  constructor(
    readonly driver: Driver,
    readonly worldId: string,
    dependencies: readonly Dependency[] = [],
    readonly drafts: readonly { at: number; changes: Change }[] = [],
    readonly inventoryActors: InventoryActors = async () => new Set(),
    // 指定すると、読み取りの取引をこの時間（ミリ秒）でDB側でも打ち切る。
    readonly timeout?: number,
  ) {
    z.uuid().parse(worldId);
    for (const dependency of dependencies)
      this.#dependencies.set(dependency.key, dependency.version);
  }
  get dependencies(): Dependency[] {
    return [...this.#dependencies].map(([key, version]) => ({ key, version }));
  }
  dependOn(saved: readonly Dependency[]) {
    for (const { key, version } of saved) {
      const current = this.#dependencies.get(key);
      if (current !== undefined && current !== version)
        throw new WorldConflict("保存済みの文脈が変わりました");
      this.#dependencies.set(key, version);
    }
  }

  async inventoryRead<T>(
    fn: (
      tx: ManagedTransaction,
      state: Awaited<ReturnType<typeof initializeInventory>>,
    ) => Promise<T>,
  ) {
    const session = this.driver.session();
    try {
      return await session.executeWrite(async (tx) => {
        await lock(tx, this.worldId, "inventory");
        return fn(tx, await initializeInventory(tx, this.worldId));
      });
    } finally {
      await session.close();
    }
  }

  async checkInventory(
    changes: Change,
    { readOnly = false, deferSkills = false } = {},
  ) {
    await this.inventoryLimits();
    const check = async (
      tx: ManagedTransaction,
      { enabled, limits }: Awaited<ReturnType<typeof initializeInventory>>,
    ) => {
      const gainsSkills =
        !deferSkills && changes.edges.some((edge) => edge.role === "skill");
      if (!enabled && !gainsSkills) return;
      const ended: WorldEdge[] = [];
      for (const id of changes.endEdges) {
        const { records } = await tx.run(edgeById, {
          worldId: this.worldId,
          id,
        });
        if (records[0])
          ended.push(WorldEdge.parse(JSON.parse(records[0].get("data"))));
      }
      if (gainsSkills)
        await checkSkillChange(
          tx,
          this.worldId,
          changes.edges,
          ended,
          limits.skillSlots,
        );
      if (!enabled) return;
      await inventoryChange(
        tx,
        this.worldId,
        changes,
        ended,
        (ids) => this.inventoryActors(this.worldId, ids),
        limits,
        true,
      );
    };
    if (!readOnly) return this.inventoryRead(check);
    await this.prepareInventory();
    const session = this.driver.session();
    try {
      await session.executeRead(async (tx) =>
        check(tx, await inventoryState(tx, this.worldId)),
      );
    } finally {
      await session.close();
    }
  }

  async inventorySettings() {
    return this.#read("inventory", (tx) => inventoryState(tx, this.worldId));
  }

  async inventoryLimits() {
    return (await this.inventorySettings()).limits;
  }

  async usedSkillSlots(holder: string) {
    return this.#read(relationKey(holder, "has", "out"), (tx) =>
      usedSkillSlots(tx, this.worldId, holder),
    );
  }

  async skillCapacityError(holder: string, delta = 1) {
    return skillCapacityError(
      holder,
      await this.usedSkillSlots(holder),
      (await this.inventoryLimits()).skillSlots,
      delta,
    );
  }

  // 本人が直接持って身に付けている品。
  async attachedItems(holder: string) {
    await this.prepareInventory();
    return this.#read(relationKey(holder, "status", "out"), (tx) =>
      attachedItems(tx, this.worldId, holder),
    );
  }

  async inventorySlots(id: string) {
    return (await this.inventorySlotTotals(id, [id])).get(id) ?? 0;
  }

  async inventorySlotTotals(holder: string, ids: string[]) {
    await this.prepareInventory();
    return this.#read(`inventory:${holder}`, async (tx) => {
      const { records } = await tx.run(
        `UNWIND $ids AS id MATCH (n:WorldNode {worldId:$worldId,id:id})
         RETURN id,coalesce(n.inventorySlots,0) -
           CASE WHEN id=$holder THEN coalesce(n.inventoryDiscount,0) ELSE 0 END AS slots`,
        { worldId: this.worldId, holder, ids },
      );
      return new Map(
        records.map((r) => [r.get("id") as string, Number(r.get("slots"))]),
      );
    });
  }

  async inventoryBundles(storage: string) {
    return this.#read(`inventory:${storage}`, async (tx) => {
      const { records } = await tx.run(
        `MATCH (b:InventoryBundle {worldId:$worldId,storageId:$storage})
         RETURN b {.id,.storageId,.label,.normalSlots,.itemCount} AS bundle ORDER BY b.id`,
        { worldId: this.worldId, storage },
      );
      return records.map((row) => ({
        ...parseBundle(row.get("bundle")),
        slots: 1,
      }));
    });
  }

  async looseStorageItems(storage: string) {
    await this.prepareInventory();
    return this.#read(relationKey(storage, "has", "out"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode {worldId:$worldId,inventoryLooseHolder:$storage})
         USING INDEX n:WorldNode(worldId,inventoryLooseHolder)
         MATCH (:WorldNode {worldId:$worldId,id:$storage})-[r:has]->(n)
         WHERE r.role IS NULL AND r.validTo IS NULL
         RETURN r.data AS data`,
        { worldId: this.worldId, storage },
      );
      return records.map((row) => WorldEdge.parse(JSON.parse(row.get("data"))));
    });
  }

  async isBundled(id: string, holder?: string) {
    if (!holder) return false;
    return this.#read(`inventory:${holder}`, async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode {worldId:$worldId,id:$id})
         RETURN n.inventoryBundleId IS NOT NULL AS bundled`,
        { worldId: this.worldId, id },
      );
      return Boolean(records[0]?.get("bundled"));
    });
  }

  async editInventoryBundle(
    actor: string,
    input: BundleCommand,
    here: boolean,
  ) {
    return this.inventoryRead(async (tx, { limits, enabled }) =>
      editBundle(tx, this.worldId, actor, input, limits, enabled, async () => {
        if (!here)
          throw new InventoryBundleError(
            "保管先へ移動してから整理してください",
          );
        for (const { key, version } of [...this.dependencies].sort((a, b) =>
          a.key.localeCompare(b.key),
        ))
          if ((await lock(tx, this.worldId, key)) !== version)
            throw new WorldConflict("整理する前に本人の所在地が変わりました");
      }),
    );
  }

  async inventoryContents(actor: string, container: string, after?: string) {
    return this.inventoryRead(async (tx, { limits }) => {
      const worldId = this.worldId;
      const bundle = await readBundle(tx, worldId, container, actor);
      const seen = new Set<string>();
      let within = container;
      let allowed = !!bundle;
      while (!allowed && !seen.has(within)) {
        seen.add(within);
        const { records } = await tx.run(
          `MATCH (n:WorldNode {worldId:$worldId,id:$within})
           MATCH (p:WorldNode {worldId:$worldId,id:n.inventoryHolder})
           RETURN p.id AS parent, EXISTS {
             MATCH (:WorldNode {worldId:$worldId,id:$actor})-[u:has {role:'use'}]->(p)
             WHERE u.validTo IS NULL
           } AS registered`,
          { worldId, within, actor },
        );
        const row = records[0];
        if (!row) return;
        within = row.get("parent") as string;
        allowed = within === actor || row.get("registered");
      }
      if (!allowed) return;
      const key = bundle ? "inventoryBundleId" : "inventoryHolder";
      const pageSize = 50;
      // 複合索引の順で読み、残りの品を並べ替えずにページ末尾で止める。
      const { records: page } = await tx.run(
        `MATCH (n:WorldNode {worldId:$worldId,${key}:$container})
         USING INDEX n:WorldNode(worldId,${key},id)
         WHERE n.id > $after
         WITH n ORDER BY n.worldId,n.${key},n.id LIMIT $limit
         RETURN n.data AS data,coalesce(n.inventorySlots,0) AS slots`,
        { worldId, container, after: after ?? "", limit: int(pageSize + 1) },
      );
      const items = page.slice(0, pageSize).map((r) => ({
        node: WorldNode.parse(JSON.parse(r.get("data"))) as Extract<
          WorldNode,
          { kind: "existence" }
        >,
        contentsSlots: Number(r.get("slots")),
      }));
      return {
        items,
        next: page.length > pageSize ? items.at(-1)!.node.id : null,
        limits,
        isBundle: !!bundle,
      };
    });
  }

  // 呼称が同じ束が場所に積み上がっても、1回に照合する件数を一定にする（ADR-236）。
  async mergeCandidates(holder: string, key: string, exclude: string[]) {
    await this.prepareInventory();
    return this.#read(relationKey(holder, "has", "out"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode {worldId:$worldId,inventoryStackKey:$key})
         WHERE NOT n.id IN $exclude
         AND NOT EXISTS { MATCH (:InventoryBundle {worldId:$worldId,id:n.inventoryBundleId,storageId:$holder}) }
         RETURN n.id AS id ORDER BY n.id LIMIT 50`,
        { worldId: this.worldId, key, exclude, holder },
      );
      return records.map((row) => row.get("id") as string);
    });
  }

  async prepareInventory() {
    const { records } = await this.driver.executeQuery(
      `MATCH (g:WorldGuard {worldId:$worldId,key:'inventory'})
       WHERE NOT coalesce(g.inventoryReady,false) AND g.inventoryHolderIndexed AND g.inventoryBundlesIndexed
         AND g.inventoryCacheUnits=coalesce(g.inventoryUnitsPerSlot,$defaultUnits) RETURN g.key`,
      {
        worldId: this.worldId,
        defaultUnits: defaultInventoryLimits.unitsPerSlot,
      },
      { routing: "READ" },
    );
    if (!records.length) await this.inventoryRead(async () => {});
  }

  async validate() {
    if (!this.#dependencies.size) return;
    const session = this.driver.session();
    try {
      await session.executeRead(async (tx) => {
        const changed = await tx.run(
          `UNWIND $dependencies AS d
          OPTIONAL MATCH (g:WorldGuard {worldId:$worldId,key:d.key})
          WITH d,g WHERE coalesce(g.version,0) <> d.version RETURN d.key LIMIT 1`,
          { worldId: this.worldId, dependencies: this.dependencies },
        );
        if (changed.records.length)
          throw new WorldConflict("保存済みの文脈が変わりました");
      });
    } finally {
      await session.close();
    }
  }

  get #readConfig() {
    return this.timeout === undefined ? undefined : { timeout: this.timeout };
  }

  async #read<T>(
    key: string,
    query: (tx: ManagedTransaction, revision: number) => Promise<T>,
  ) {
    const session = this.driver.session();
    try {
      return await session.executeRead(async (tx) => {
        // Capture the revision before the data read; a concurrent write then invalidates the context.
        const revision = await version(tx, this.worldId, key);
        const data = await query(tx, revision);
        const prior = this.#dependencies.get(key);
        if (prior !== undefined && prior !== revision)
          throw new WorldConflict("文脈の取得中に依存が変わりました");
        this.#dependencies.set(key, revision);
        return data;
      }, this.#readConfig);
    } finally {
      await session.close();
    }
  }

  async #readMany<T>(
    keys: readonly string[],
    query: (tx: ManagedTransaction) => Promise<T>,
  ) {
    const session = this.driver.session();
    try {
      return await session.executeRead(async (tx) => {
        const { records } = await tx.run(
          `UNWIND $keys AS key
           OPTIONAL MATCH (g:WorldGuard {worldId:$worldId,key:key})
           RETURN key,coalesce(g.version,0) AS version`,
          { worldId: this.worldId, keys },
        );
        const data = await query(tx);
        this.dependOn(
          records.map((row) => ({
            key: row.get("key") as string,
            version: Number(row.get("version")),
          })),
        );
        return data;
      }, this.#readConfig);
    } finally {
      await session.close();
    }
  }

  async nodes(ids: Iterable<string>, preview = false) {
    const wanted = new Set(ids);
    if (!wanted.size) return new Map<string, JudgmentPreview<WorldNode>>();
    const stored = await this.#readMany(
      [...wanted].map(nodeKey),
      async (tx) => {
        const { records } = await tx.run(
          `UNWIND $ids AS id MATCH (n:WorldNode {worldId:$worldId,id:id})
           WHERE n.skillSummaryUntil IS NULL
           WITH id,n.data AS data ${preview ? judgmentProjection : "RETURN data"}`,
          { worldId: this.worldId, ids: [...wanted], textKey: judgmentTextKey },
        );
        return new Map<string, JudgmentPreview<WorldNode>>(
          records.map((row) => {
            const node = parseJudgmentRecord(row, WorldNode);
            return [node.id, withoutDrawCandidates(node)];
          }),
        );
      },
    );
    for (const draft of this.drafts)
      for (const node of draft.changes.nodes)
        if (wanted.has(node.id) && !stored.has(node.id))
          stored.set(node.id, withoutDrawCandidates(node));
    return stored;
  }

  async edges(ids: Iterable<string>) {
    const wanted = new Set(ids);
    if (!wanted.size) return new Map<string, WorldEdge>();
    const stored = await this.#readMany(
      [...wanted].map(edgeKey),
      async (tx) => {
        const { records } = await tx.run(edgesById, {
          worldId: this.worldId,
          ids: [...wanted],
        });
        return new Map<string, WorldEdge>(
          records.map((row) => {
            const edge = WorldEdge.parse(JSON.parse(row.get("data")));
            return [edge.id, edge];
          }),
        );
      },
    );
    for (const draft of this.drafts)
      for (const edge of draft.changes.edges)
        if (wanted.has(edge.id) && !stored.has(edge.id))
          stored.set(edge.id, edge);
    return stored;
  }

  // 複数の記録の関係を1回で読む。向きを指定しなければ、そこから出る関係を返す。
  async outgoingRelations(
    ids: Iterable<string>,
    kind: RelationKind,
    at: number,
    through: number = at,
    preview = false,
    direction: Direction = "out",
    page?: {
      limit: number;
      role: WorldEdge["role"];
      withoutTexts: readonly string[];
    },
  ) {
    const bySubject = new Map<string, JudgmentPreview<WorldEdge>[]>(
      [...ids].map((id) => [id, []]),
    );
    if (!bySubject.size) return bySubject;
    RelationKind.parse(kind);
    const subjects = [...bySubject.keys()];
    const accepts = (edge: WorldEdge) =>
      edge.period.from <= through &&
      (edge.period.until === undefined || at < edge.period.until) &&
      (!page ||
        (edge.role === page.role &&
          !page.withoutTexts.includes(edge.text ?? "")));
    await this.#readMany(
      subjects.map((id) => relationKey(id, kind, direction)),
      async (tx) => {
        const pattern =
          direction === "out" ? `(n)-[r:${kind}]->()` : `(n)<-[r:${kind}]-()`;
        const match = `MATCH ${pattern} WHERE r.worldId=$worldId AND r.validFrom<=$through
          AND (r.validTo IS NULL OR $at<r.validTo)`;
        const { records } = await tx.run(
          `UNWIND $subjects AS id MATCH (n:WorldNode {worldId:$worldId,id:id})
           ${
             page
               ? `CALL (n) {
             ${match} AND r.role=$role AND NONE(x IN $withoutTexts WHERE r.data CONTAINS x)
             RETURN r ORDER BY r.id LIMIT $limit
           }`
               : match
           }
           WITH id,r.data AS data ${preview && kind === "has" ? judgmentProjection : "RETURN id,data"}`,
          {
            worldId: this.worldId,
            subjects,
            at,
            through,
            textKey: judgmentTextKey,
            ...(page && {
              role: page.role,
              withoutTexts: page.withoutTexts.map(
                (text) => '"text":' + JSON.stringify(text),
              ),
              limit: int(page.limit),
            }),
          },
        );
        for (const row of records)
          bySubject
            .get(row.get("id"))!
            .push(parseJudgmentRecord(row, WorldEdge));
      },
    );
    for (const [id, edges] of bySubject)
      bySubject.set(
        id,
        this.#merge(
          edges,
          id,
          kind,
          direction,
          accepts,
          (a, b) => a.id.localeCompare(b.id),
          page?.limit,
        ),
      );
    return bySubject;
  }

  async scopedJudgmentEdges(
    ids: readonly string[],
    kind: JudgmentEdgeKind,
    texts: readonly string[],
    at: number,
    refs: readonly string[],
    craft?: { learners: readonly string[]; lookup?: readonly string[] },
  ): Promise<
    | {
        edges: Map<string, JudgmentPreview<WorldEdge>[]>;
        ranked: boolean;
        similarities?: ReadonlyMap<string, number>;
      }
    | undefined
  > {
    const world = this.worldId;
    const config = scopedSemanticConfig();
    const holdings = kind === "has" && craft;
    const anchors = [...new Set(ids)];
    const bySubject = new Map<string, JudgmentPreview<WorldEdge>[]>(
      anchors.map((id) => [id, []]),
    );
    if (!config && !holdings) return;
    if (!anchors.length) return { edges: bySubject, ranked: false };
    const dependencies = anchors.flatMap((id) => [
      relationKey(id, kind, "out"),
      ...(kind === "status" ? [`source:${id}`] : []),
    ]);
    const scope = { world, at, anchors, revision: config?.revision ?? "" };
    const frontier =
      config &&
      (await this.#readMany(dependencies, async (tx) => {
        const { records } = await tx.run(
          `MATCH (cursor:WorldJudgmentExcerptCursor)
         WHERE cursor.kind IN $cursors AND cursor.done AND cursor.revision=$revision
         RETURN NOT EXISTS {
           UNWIND $anchors AS anchor
           MATCH ()-[r:${kind}]->() USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticThrough,judgmentSemanticDue)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor
             AND r.judgmentSemanticThrough>$at
             AND r.judgmentSemanticDue IS NOT NULL
             AND r.validFrom<=$at AND (r.validTo IS NULL OR $at<r.validTo)
         } AS ready LIMIT 1`,
          {
            ...scope,
            cursors: [`evidence-${kind}`, `evidence-${kind}:${world}`],
          },
        );
        if (!records[0]?.get("ready")) return;
        // Small anchors retain the current direct path and need no encoder call.
        const small = await tx.run(
          `UNWIND $anchors AS anchor CALL (anchor) {
           MATCH ()-[r:${kind}]->() USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticThrough)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor
             AND r.judgmentSemanticThrough>$at
             AND r.validFrom<=$at AND (r.validTo IS NULL OR $at<r.validTo)
           WITH r LIMIT 21 RETURN r.id AS id
         } RETURN id LIMIT 21`,
          scope,
        );
        return small.records.map((row) => row.get("id") as string);
      }));
    if (!frontier && !holdings) return;
    let candidates = frontier ?? [];
    let similarities: ReadonlyMap<string, number> | undefined;
    const lookup = (holdings && holdings.lookup) || texts;
    const normalized = lookup.map((text) =>
      text.normalize("NFKC").toLowerCase(),
    );
    const exact = [
      ...new Set([
        ...refs,
        ...normalized.flatMap(
          (text) =>
            text.match(
              /@[a-f0-9]{8}\b|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gu,
            ) ?? [],
        ),
      ]),
    ];
    const prefixes = new Set<string>();
    for (const text of normalized) {
      const characters = [...text];
      for (const [i, character] of characters.entries()) {
        prefixes.add(character);
        if (characters[i + 1]) prefixes.add(character + characters[i + 1]);
      }
    }
    const ranked = !frontier || frontier.length > 20;
    if (ranked && frontier && config) {
      const key = JSON.stringify([config.revision, texts]);
      let pending = this.#judgmentQueries.get(key);
      if (!pending) {
        pending = judgmentQueryVectors(config, texts);
        this.#judgmentQueries.set(key, pending);
      }
      const queries = await pending;
      if (queries?.length)
        similarities = await semanticJudgmentEdgeScores(
          this.driver,
          config,
          world,
          kind,
          anchors,
          at,
          queries,
        );
      if (!similarities && !holdings) return;
      candidates = [...(similarities?.keys() ?? [])];
      if (holdings) candidates = candidates.slice(0, 20);
    }
    await this.#readMany(dependencies, async (tx) => {
      if (holdings && ranked) {
        // 語に出ない技能の応用も残す。意味索引の準備中や通信失敗時は直近の技能で補う。
        const terms = experienceTerms(lookup.join("\n"), true).slice(0, 64);
        const queries = terms.length
          ? anchors.flatMap((anchor) =>
              [true, false].map(
                (skill) =>
                  `+judgmentOwner:${holdingOwner(world, anchor, skill)} +judgmentTerms:(${terms.join(" OR ")})`,
              ),
            )
          : [];
        const storages = (
          await tx.run(
            `UNWIND $anchors AS anchor MATCH (n:WorldNode {worldId:$world,id:anchor})
           WHERE EXISTS {MATCH ()-[use:has {role:'use'}]->(n) WHERE use.validTo IS NULL}
           RETURN n.data AS node`,
            scope,
          )
        ).records.flatMap((row) => {
          const n: WorldNode = JSON.parse(row.get("node"));
          const name = n.text.normalize("NFKC").toLowerCase().trim();
          return normalized.some(
            (text) =>
              text.includes(n.id) ||
              text.includes(judgmentShortId(n.id)) ||
              (name && text.includes(name)),
          )
            ? [n.id]
            : [];
        });
        const extra = await tx.run(
          `UNWIND $queries AS query
           CALL db.index.fulltext.queryRelationships("WorldEdge_has_judgment",query,{limit:8})
           YIELD relationship RETURN relationship.id AS id
           UNION ALL
           UNWIND $recent AS owner CALL (owner) {
             MATCH ()-[r:has]->() USING RANGE INDEX r:has(judgmentOwner,validFrom,id)
             WHERE r.judgmentOwner=owner AND r.validFrom<=$at AND r.id IS NOT NULL
             RETURN r.id AS id ORDER BY r.judgmentOwner DESC,r.validFrom DESC,r.id DESC LIMIT 8
           } RETURN id
           UNION ALL
           UNWIND $anchors AS anchor MATCH ()-[r:has]->()
           USING RANGE INDEX r:has(worldId,judgmentSemanticAnchor,judgmentStateUntil)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentStateUntil>$now
           RETURN r.id AS id
           UNION ALL
           UNWIND $storages AS holder MATCH (:WorldNode {worldId:$world,id:holder})-[r:has]->()
           WHERE r.role IS NULL AND r.validTo IS NULL RETURN r.id AS id`,
          {
            ...scope,
            now: Date.now(),
            queries,
            storages,
            recent: similarities?.size
              ? []
              : anchors.flatMap((anchor) => [
                  holdingOwner(world, anchor, true),
                  ...(holdings.learners.includes(anchor)
                    ? [holdingOwner(world, anchor, false)]
                    : []),
                ]),
          },
        );
        for (const row of extra.records) candidates.push(row.get("id"));
      }
      // 名前の先頭2字か末尾2字が申請文に現れる関係を索引で絞り、申請文が名前を指すかは namedIn で決める。
      // 後ろ側だけで当たり、意味の近さの上位にも無い関係は、起点ごとに新しい順で上限まで読む（ADR-173）。
      const rows = (
        await tx.run(
          `CALL () {
             UNWIND $anchors AS anchor
             MATCH ()-[r:${kind}]->()
             USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticPrefix,judgmentSemanticThrough)
             WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentSemanticPrefix IN $prefixes
               AND r.judgmentSemanticSuffix IN $prefixes
               AND r.judgmentSemanticThrough>$at
             RETURN r
             UNION
             UNWIND $anchors AS anchor
             MATCH ()-[r:${kind}]->()
             USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticSuffix,judgmentSemanticThrough)
             WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentSemanticSuffix IN $suffixes
               AND r.judgmentSemanticThrough>$at
             RETURN r
           }
           RETURN r.id AS id,r.judgmentSemanticName AS name,r.judgmentSemanticAnchor AS anchor
           ORDER BY r.validFrom DESC,r.id`,
          {
            ...scope,
            prefixes: [...prefixes],
            suffixes: [...prefixes].filter(
              (part) =>
                [...part].length === 2 && !/^\p{scx=Hira}+$/u.test(part),
            ),
          },
        )
      ).records.map((row) => row.toObject() as Record<string, string>);
      const known = new Set(candidates),
        tails = new Map<string, number>();
      const named = rows.flatMap(({ id, name, anchor }) => {
        const found = normalized.map((text) => namedIn(name!, text));
        if (
          found.includes(true) ||
          (holdings &&
            name?.length === 1 &&
            normalized.some((text) => text.includes(name)))
        )
          return [id!];
        if (!found.includes("tail") || known.has(id!)) return [];
        tails.set(anchor!, (tails.get(anchor!) ?? 0) + 1);
        return tails.get(anchor!)! <= judgmentTailNames ? [id!] : [];
      });
      const { records } = await tx.run(
        `CALL () {
           UNWIND $edgeIds AS id
           MATCH ()-[r:${kind} {worldId:$world,id:id}]->() RETURN r
           UNION
           UNWIND $exact AS id
           MATCH ()-[r:${kind}]->(:WorldNode {worldId:$world,id:id}) RETURN r
           UNION
           UNWIND $anchors AS anchor
           MATCH ()-[r:${kind}]->()
           USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticFixed,judgmentSemanticThrough)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentSemanticFixed=true
             AND r.judgmentSemanticThrough>$at
           RETURN r
           UNION
           UNWIND $anchors AS anchor
           MATCH ()-[r:${kind}]->()
           USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticShortEdge,judgmentSemanticThrough)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentSemanticShortEdge IN $short
             AND r.judgmentSemanticThrough>$at
           RETURN r
           UNION
           UNWIND $anchors AS anchor
           MATCH ()-[r:${kind}]->()
           USING RANGE INDEX r:${kind}(worldId,judgmentSemanticAnchor,judgmentSemanticShortNode,judgmentSemanticThrough)
           WHERE r.worldId=$world AND r.judgmentSemanticAnchor=anchor AND r.judgmentSemanticShortNode IN $short
             AND r.judgmentSemanticThrough>$at
           RETURN r
         }
         MATCH (s:WorldNode)-[r]->()
         WHERE s.id IN $anchors AND r.worldId=$world AND ${judgmentEdgeFilter(kind, "r")}
           AND r.validFrom<=$at AND (r.validTo IS NULL OR $at<r.validTo)
         WITH s.id AS id,r.data AS data ${kind === "has" ? judgmentProjection : "RETURN id,data"}`,
        {
          ...scope,
          edgeIds: [...new Set([...candidates, ...exact, ...named])],
          exact,
          short: exact.filter((id) => id.startsWith("@")),
          textKey: judgmentTextKey,
        },
      );
      for (const row of records)
        bySubject.get(row.get("id"))!.push(parseJudgmentRecord(row, WorldEdge));
    });
    const order = new Map(candidates.map((id, rank) => [id, rank]));
    for (const [id, edges] of bySubject)
      bySubject.set(
        id,
        this.#merge(
          edges,
          id,
          kind,
          "out",
          (edge) =>
            edge.period.from <= at &&
            (edge.period.until === undefined || at < edge.period.until),
          (a, b) =>
            (ranked ? (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1) : 0) ||
            a.id.localeCompare(b.id),
        ),
      );
    return {
      edges: bySubject,
      ranked,
      ...(similarities ? { similarities } : {}),
    };
  }

  async node(id: string, at?: number): Promise<WorldNode | undefined> {
    const node = await this.#readNode(id, at);
    return node && withoutDrawCandidates(node);
  }

  async drawCandidates(id: string) {
    const node = await this.#readNode(id);
    return node?.kind === "script" ? node.drawCandidates : undefined;
  }

  async #readNode(id: string, at?: number): Promise<WorldNode | undefined> {
    z.uuid().parse(id);
    if (at !== undefined) z.number().int().nonnegative().safe().parse(at);
    const stored = await this.#read(nodeKey(id), async (tx) => {
      const result = await tx.run(
        `MATCH (n:WorldNode {worldId: $worldId, id: $id})
         WHERE ($at IS NULL OR n.knownFrom <= $at)
         AND (n.skillSummaryUntil IS NULL OR $at < n.skillSummaryUntil)
         RETURN n.data AS data
         UNION ALL
         MATCH (r:WorldRevision {worldId: $worldId, nodeId: $id})
         WHERE $at IS NOT NULL AND r.knownFrom <= $at AND $at < r.knownUntil RETURN r.data AS data`,
        { worldId: this.worldId, id, at: at ?? null },
      );
      return result.records[0]
        ? WorldNode.parse(JSON.parse(result.records[0].get("data")))
        : undefined;
    });
    // A scene can commit a status interval that starts before its script was stored.
    // Resolve that interval to the original text, never a later revision.
    if (
      !stored &&
      at !== undefined &&
      (await this.relations(id, "status", "in", at)).some(
        (edge) => edge.role === "content",
      )
    ) {
      const original = await this.#read(nodeKey(id), async (tx) => {
        const result = await tx.run(
          `MATCH (n:WorldNode {worldId:$worldId,id:$id,kind:'script'})
           WHERE n.skillSummaryUntil IS NULL
           OPTIONAL MATCH (r:WorldRevision {worldId:$worldId,nodeId:$id})
           RETURN coalesce(r.data,n.data) AS data ORDER BY r.version LIMIT 1`,
          { worldId: this.worldId, id },
        );
        return result.records[0]?.get("data") as string | undefined;
      });
      if (original) return WorldNode.parse(JSON.parse(original));
    }
    return (
      stored ??
      this.drafts
        .filter((d) => at === undefined || d.at <= at)
        .flatMap((d) => d.changes.nodes)
        .find((n) => n.id === id)
    );
  }

  async edge(id: string): Promise<WorldEdge | undefined> {
    z.uuid().parse(id);
    const stored = await this.#read(edgeKey(id), async (tx) => {
      const result = await tx.run(edgeById, { worldId: this.worldId, id });
      return result.records[0]
        ? WorldEdge.parse(JSON.parse(result.records[0].get("data")))
        : undefined;
    });
    return (
      stored ??
      this.drafts.flatMap((d) => d.changes.edges).find((e) => e.id === id)
    );
  }

  async spUseProhibitedUntil(actor: string, at: number) {
    return this.#systemStatusUntil(actor, at, "spSubject");
  }

  async strictReviewUntil(actor: string, at: number) {
    return this.#systemStatusUntil(actor, at, "reviewSubject");
  }

  async #systemStatusUntil(
    actor: string,
    at: number,
    field: "spSubject" | "reviewSubject",
  ) {
    z.uuid().parse(actor);
    z.number().int().nonnegative().safe().parse(at);
    return this.#read(relationKey(actor, "status", "out"), async (tx) => {
      // 複合索引の順で期限が最も遅い有効な関係を1件だけ読む。
      const { records } = await tx.run(
        `MATCH ()-[r:status]->()
         USING INDEX r:status(worldId,${field},validTo)
         WHERE r.worldId=$worldId AND r.${field}=$actor AND r.validTo>$at AND r.validFrom<=$at
         WITH r ORDER BY r.worldId DESC,r.${field} DESC,r.validTo DESC LIMIT 1
         RETURN r.validTo AS until`,
        { worldId: this.worldId, actor, at },
      );
      return records[0] ? Number(records[0].get("until")) : undefined;
    });
  }

  async commandRestriction(
    actor: string,
    command: CommandRestriction,
    at: number,
  ) {
    const subject = restrictionSubject[command];
    const ended = this.drafts.flatMap(({ changes }) => changes.endEdges);
    const edges = await this.#read(
      relationKey(actor, "status", "out"),
      async (tx) => {
        const { records } = await tx.run(
          `MATCH ()-[r:status]->()
         USING INDEX r:status(worldId,${subject},restrictionUntil)
         WHERE r.worldId=$worldId AND r.${subject}=$actor AND r.restrictionUntil>$at
           AND r.validFrom<=$at AND NOT r.id IN $ended
         WITH r ORDER BY r.worldId DESC,r.${subject} DESC,r.restrictionUntil DESC LIMIT 1
         RETURN r.data AS data`,
          { worldId: this.worldId, actor, at, ended },
        );
        return records.map((r) => WorldEdge.parse(JSON.parse(r.get("data"))));
      },
    );
    return this.#merge(
      edges,
      actor,
      "status",
      "out",
      (edge) =>
        !!edge.commandRestrictions?.includes(command) &&
        edge.period.from <= at &&
        (edge.period.until ?? Infinity) > at &&
        !ended.includes(edge.id),
      (a, b) =>
        (b.period.until ?? Number.MAX_SAFE_INTEGER) -
        (a.period.until ?? Number.MAX_SAFE_INTEGER),
      1,
    )[0];
  }

  async latestTime(id: string) {
    const stored = await this.#read(nodeKey(id), async (tx) => {
      const result = await tx.run(
        "MATCH (n:WorldNode {worldId:$worldId,id:$id}) RETURN n.knownFrom AS at",
        { worldId: this.worldId, id },
      );
      return result.records[0]
        ? Number(result.records[0].get("at"))
        : undefined;
    });
    return (
      stored ??
      this.drafts.find((d) => d.changes.nodes.some((n) => n.id === id))?.at
    );
  }

  #merge(
    edges: WorldEdge[],
    id: string,
    kind: RelationKind,
    direction: Direction,
    accepts: (edge: WorldEdge) => boolean,
    compare: (a: WorldEdge, b: WorldEdge) => number,
    limit?: number,
  ) {
    return [
      ...new Map(
        [
          ...this.drafts
            .flatMap((d) => d.changes.edges)
            .filter(
              (e) =>
                e.kind === kind &&
                (direction === "out" ? e.source : e.target) === id &&
                accepts(e),
            ),
          ...edges,
        ].map((e) => [e.id, e]),
      ).values(),
    ]
      .sort(compare)
      .slice(0, limit);
  }

  // 行き来の記述(route)で結ばれている場所のうち、同じ呼び名のもの。申請の可否の確認に使い、依存版には含めない。
  async routePlace(name: string) {
    // 呼び名の一致はTEXT索引で引き、世界中の存在を走査しない。
    const result = await this.driver.executeQuery(
      `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
       WHERE n.data CONTAINS $name AND n.worldId=$world AND n.kind='existence'
       MATCH (n)-[r:status {role:'content'}]->(:WorldNode)
       WHERE r.data CONTAINS $marker AND r.validTo IS NULL
       RETURN DISTINCT n.id AS id,n.data AS data ORDER BY id`,
      {
        world: this.worldId,
        marker: '"text":"route"',
        name: JSON.stringify(name),
      },
    );
    return result.records
      .find((r) => JSON.parse(r.get("data")).text === name)
      ?.get("id") as string | undefined;
  }

  // 呼称に名前を含む存在のIDと呼称。上限を超えて見つかれば、読み切れないので undefined を返す。依存版には含めない。
  async namedExistences(name: string, limit: number, exact = false) {
    // 呼称の一致はTEXT索引で引き、世界中の存在を走査しない。exactは呼称の全体が一致する存在だけを引く。
    const result = await this.driver.executeQuery(
      `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
       WHERE n.data CONTAINS $name AND n.worldId=$world AND n.kind='existence'
       RETURN n.id AS id,n.data AS data LIMIT $limit`,
      {
        world: this.worldId,
        name: exact
          ? '"text":' + JSON.stringify(name)
          : JSON.stringify(name).slice(1, -1),
        limit: int(limit + 1),
      },
    );
    if (result.records.length > limit) return;
    return result.records.flatMap((r) => {
      const { text } = JSON.parse(r.get("data")) as { text: string };
      return text.includes(name) ? [{ id: r.get("id") as string, text }] : [];
    });
  }

  // 同じ呼称の物と、その置き場所（ADR-219）。同じ人が最初に得て場所に置かれている物を先に、新しく置いた順で返す。
  async counterparts(id: string, label: string, limit: number) {
    // 呼称の一致はTEXT索引で引き、置いた人の持ち物や履歴を走査しない。
    const first = (item: string, owner: string) =>
      `CALL (${item}) { MATCH (o:WorldNode)-[h:has]->(${item}) WHERE h.role IS NULL
         RETURN o.id AS ${owner} ORDER BY h.validFrom,h.validTo LIMIT 1 }`;
    const result = await this.driver.executeQuery(
      `MATCH (item:WorldNode {worldId:$world,id:$id}) ${first("item", "owner")}
       MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
       WHERE n.data CONTAINS $label AND n.worldId=$world AND n.kind='existence' AND n.id<>$id
       MATCH (p:WorldNode)-[r:has]->(n) WHERE r.role IS NULL AND r.validTo IS NULL
       ${first("n", "other")}
       WITH n,p,r,other=owner AS sameOwner,coalesce(p.fixedPlace,false) OR EXISTS {
         MATCH ()-[a:status {role:'about'}]->(p) WHERE a.data CONTAINS '"text":"direct-place"' } AS placed
       RETURN n.id AS id,p.id AS placeId,sameOwner,placed
       ORDER BY sameOwner AND placed DESC,r.validFrom DESC,n.id LIMIT $limit`,
      {
        world: this.worldId,
        id,
        label: '"text":' + JSON.stringify(label),
        limit: int(limit),
      },
      { routing: "READ" },
    );
    return result.records.map((r) => ({
      id: r.get("id") as string,
      placeId: r.get("placeId") as string,
      sameOwner: r.get("sameOwner") as boolean,
      placed: r.get("placed") as boolean,
    }));
  }

  // 保持者が直接持つ、呼称が同じ系列品のID。申請の可否の確認に使い、依存版には含めない。
  async heldSeriesItem(holder: string, label: string) {
    // 呼称の一致はTEXT索引で引き、保持者の持ち物を走査しない。
    const result = await this.driver.executeQuery(
      `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
       WHERE n.data CONTAINS $label AND n.worldId=$world AND n.kind='existence'
         AND n.data CONTAINS '"seriesId"'
       MATCH (:WorldNode {worldId:$world,id:$holder})-[r:has]->(n)
       WHERE r.role IS NULL AND r.validTo IS NULL
       RETURN n.id AS id,n.data AS data ORDER BY id`,
      { world: this.worldId, holder, label: JSON.stringify(label) },
    );
    return result.records
      .find((r) => JSON.parse(r.get("data")).text === label)
      ?.get("id") as string | undefined;
  }

  async paymentStack(
    holder: string,
    seriesId: string,
    label: string,
    count: number,
  ) {
    return this.#read(relationKey(holder, "has", "out"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
         WHERE n.data CONTAINS $series AND n.worldId=$world AND n.kind='existence'
           AND n.data CONTAINS $label
         MATCH (:WorldNode {worldId:$world,id:$holder})-[h:has]->(n)
         WHERE h.role IS NULL AND h.validTo IS NULL
         WITH n, split(n.data, '"count":')[1] AS quantity
         WHERE coalesce(toInteger(split(split(quantity, ',')[0], '}')[0]), 1) >= $count
         RETURN n.id AS id LIMIT 1`,
        {
          world: this.worldId,
          holder,
          series: '"seriesId":' + JSON.stringify(seriesId),
          label: '"text":' + JSON.stringify(label),
          count: int(count),
        },
      );
      return records[0]?.get("id") as string | undefined;
    });
  }

  // 指定した存在のうち、呼称が名前のどれかを含むものの呼称。1回でまとめて読む。
  async named(ids: string[], names: string[]) {
    const result = await this.driver.executeQuery(
      `UNWIND $ids AS id MATCH (n:WorldNode {worldId:$world,id:id})
       WHERE any(name IN $names WHERE n.data CONTAINS name) RETURN n.data AS data`,
      {
        world: this.worldId,
        ids,
        names: names.map((name) => JSON.stringify(name).slice(1, -1)),
      },
    );
    return result.records
      .map((r) => JSON.parse(r.get("data")) as { id: string; text: string })
      .filter(({ text }) => names.some((name) => text.includes(name)));
  }

  async locationSubjects(
    place: string,
    at = Number.MAX_SAFE_INTEGER,
    direct?: { after?: string | undefined; limit: number },
  ) {
    z.uuid().parse(place);
    return this.#read(relationKey(place, "status", "in"), async (tx) => {
      const result = await tx.run(
        `MATCH (p:WorldNode {worldId:$world,id:$place})<-[a:status {role:'about'}]-(s:WorldNode)<-[c:status {role:'content'}]-(n:WorldNode)
        WHERE c.data CONTAINS $marker AND c.validFrom<=$at AND (c.validTo IS NULL OR $at<c.validTo)
        AND a.validFrom<=$at AND (a.validTo IS NULL OR $at<a.validTo)
        AND (NOT $direct OR a.data CONTAINS '"text":"direct-place"')
        AND ($after IS NULL OR n.id>$after)
        RETURN DISTINCT n.id AS id ${direct ? (direct.limit === 1 && !direct.after ? "LIMIT $limit" : "ORDER BY id LIMIT $limit") : ""}`,
        {
          world: this.worldId,
          place,
          at,
          marker: '"text":"location"',
          direct: !!direct,
          after: direct?.after ?? null,
          limit: int(direct?.limit ?? 21),
        },
      );
      return result.records.map((r) => r.get("id") as string);
    });
  }
  // 主体の最初の所在記録。世界内の同じ時点に重なった記録は、記録された順で区別する。
  async firstLocation(actor: string) {
    z.uuid().parse(actor);
    return this.#read(relationKey(actor, "status", "out"), async (tx) => {
      const result = await tx.run(
        `MATCH (:WorldNode {worldId:$world,id:$actor})-[c:status {role:'content'}]->(s:WorldNode)
        WHERE c.data CONTAINS $marker
        RETURN s.id AS id ORDER BY c.validFrom,s.recordedAt,s.id LIMIT 1`,
        { world: this.worldId, actor, marker: '"text":"location"' },
      );
      return result.records[0]?.get("id") as string | undefined;
    });
  }
  // 主体の有効な所在記録と、所在記録の最新の始点・最後の時点。終わった記録はDBの中で集計だけに使い、
  // 移動を重ねても読み出す量を有効な記録の数に保つ。
  async locations(actor: string, at?: number) {
    return (await this.locationsOf([actor], at)).get(actor)!;
  }
  async locationsOf(actors: Iterable<string>, at?: number) {
    const ids = [...new Set(actors)];
    z.array(z.uuid()).parse(ids);
    const stored = ids.length
      ? await this.#readMany(
          ids.map((id) => relationKey(id, "status", "out")),
          (tx) => recordedLocations(tx, this.worldId, ids, at),
        )
      : new Map<string, never>();
    return new Map(
      ids.map((id) => [id, this.#withDraftLocations(id, stored.get(id), at)]),
    );
  }
  #withDraftLocations(
    actor: string,
    stored: { latest: number; last: number; active: WorldEdge[] } | undefined,
    at?: number,
  ) {
    const drafts = this.drafts
      .flatMap((d) => d.changes.edges)
      .filter(
        (e) =>
          e.kind === "status" &&
          e.source === actor &&
          e.role === "content" &&
          e.text === "location" &&
          (at === undefined || e.period.from <= at),
      );
    const times = drafts.flatMap((e) => [e.period.from, e.period.until ?? 0]);
    return {
      latest: Math.max(
        stored?.latest ?? -1,
        ...drafts.map((e) => e.period.from),
      ),
      last: Math.max(stored?.last ?? 0, ...times),
      active: [
        ...new Map(
          [
            ...drafts.filter(
              (e) =>
                e.period.until === undefined ||
                (at !== undefined && at < e.period.until),
            ),
            ...(stored?.active ?? []),
          ].map((e) => [e.id, e]),
        ).values(),
      ],
    };
  }
  async assertMovable(id: string) {
    const fixed = await this.#read(placeKey(id), async (tx) => {
      const result = await tx.run(
        "MATCH (n:WorldNode {worldId:$world,id:$id}) RETURN n.fixedPlace AS fixed, n:InstalledStorage AS installed",
        { world: this.worldId, id },
      );
      const row = result.records[0];
      if (row?.get("installed"))
        throw new WorldConflict(
          "設置済み保管先の移動には管理者の移設操作を使ってください",
        );
      return row?.get("fixed") === true;
    });
    if (fixed) throw new FixedPlaceMovement();
  }

  // 主体から記述への有効なcontentのうち、名目が一致するもの。絞り込みはDBの中で行い、ほかの関係を読み出さない。
  async marked(id: string, kind: "status" | "interpret", text: string) {
    return (await this.markedOf([id], kind, text)).get(id)!;
  }
  async markedOf(
    subjects: Iterable<string>,
    kind: "status" | "interpret",
    text: string,
  ) {
    const ids = [...new Set(subjects)];
    z.array(z.uuid()).parse(ids);
    const stored = ids.length
      ? await this.#readMany(
          ids.map((id) => relationKey(id, kind, "out")),
          async (tx) =>
            (
              await tx.run(
                `UNWIND $ids AS id MATCH (:WorldNode {worldId:$world,id:id})-[c:${kind} {role:'content'}]->()
          WHERE c.worldId=$world AND c.validTo IS NULL AND c.data CONTAINS $marker RETURN c.data AS data`,
                {
                  world: this.worldId,
                  ids,
                  marker: JSON.stringify({ text }).slice(1, -1),
                },
              )
            ).records.map((r) => WorldEdge.parse(JSON.parse(r.get("data")))),
        )
      : [];
    return new Map(
      ids.map((id) => [
        id,
        this.#merge(
          stored.filter((e) => e.source === id),
          id,
          kind,
          "out",
          (e) =>
            e.role === "content" &&
            e.text === text &&
            e.period.until === undefined,
          (a, b) => a.id.localeCompare(b.id),
        ).filter((e) => e.text === text),
      ]),
    );
  }
  // 現在の所持関係。first の場合は、既に終了したものも含めて成立時の1件を読む。
  async holding(id: string, first = false, preview = false) {
    return (await this.holdings([id], first, preview)).get(id);
  }
  async holdings(items: string[], first = false, preview = false) {
    const ids = [...new Set(items)];
    if (!ids.length) return new Map<string, JudgmentPreview<WorldEdge>>();
    return this.#readMany(
      ids.map((id) => relationKey(id, "has", "in")),
      async (tx) => {
        const { records } = await tx.run(
          `UNWIND $ids AS id
         CALL (id) {
           MATCH ()-[h:has]->(:WorldNode {worldId:$world,id:id})
           WHERE h.role IS NULL AND ($first OR h.validTo IS NULL)
           RETURN h.data AS data ORDER BY h.validFrom,h.validTo LIMIT 1
         }
         ${preview ? judgmentProjection : "RETURN id,data"}`,
          { world: this.worldId, ids, first, textKey: judgmentTextKey },
        );
        return new Map(
          records.map((row) => [
            row.get("id") as string,
            parseJudgmentRecord(row, WorldEdge),
          ]),
        );
      },
    );
  }
  // 習得している技能を、索引で新しい順に1人64件まで読む。判定の参照なので、確定の前提にはしない。
  async heldSkills(holders: readonly string[]) {
    const { records } = await this.driver.executeQuery(
      `UNWIND $owners AS owner CALL (owner) {
         MATCH ()-[r:has]->(n) USING RANGE INDEX r:has(judgmentOwner,validFrom,id)
         WHERE r.judgmentOwner=owner AND r.validFrom<=$at AND r.id IS NOT NULL
           AND (r.validTo IS NULL OR $at<r.validTo)
         RETURN n.data AS data
         ORDER BY r.judgmentOwner DESC,r.validFrom DESC,r.id DESC LIMIT 64
       } RETURN data`,
      {
        at: Date.now(),
        owners: holders.map((id) => holdingOwner(this.worldId, id, true)),
      },
    );
    return records.map((row) => {
      const { name, text } = JSON.parse(row.get("data")) as {
        name?: string;
        text: string;
      };
      return { name: name || (skillHeading(text)?.[1] ?? text), text };
    });
  }
  async hasSkillText(
    holder: string,
    text: string,
    ending: string[],
    revised: Map<string, WorldNode>,
  ) {
    const stored = await this.#read(
      relationKey(holder, "has", "out"),
      async (tx) => {
        const result = await tx.run(
          `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
         WHERE n.data CONTAINS $fragment AND n.worldId=$world AND n.kind='script'
         MATCH (:WorldNode {worldId:$world,id:$holder})-[h:has {role:'skill'}]->(n)
         WHERE h.validTo IS NULL AND NOT h.id IN $ending AND NOT n.id IN $revised
         RETURN n.data AS data`,
          {
            world: this.worldId,
            holder,
            fragment: '"text":' + JSON.stringify(text),
            ending,
            revised: [...revised.keys()],
          },
        );
        return result.records.some(
          (row) => JSON.parse(row.get("data")).text === text,
        );
      },
    );
    if (stored) return true;
    for (const [id, node] of revised)
      if (
        node.text === text &&
        (await this.relations(id, "has", "in", Number.MAX_SAFE_INTEGER)).some(
          (edge) =>
            edge.source === holder &&
            edge.role === "skill" &&
            !ending.includes(edge.id),
        )
      )
        return true;
    for (const draft of this.drafts)
      for (const edge of draft.changes.edges)
        if (
          edge.source === holder &&
          edge.kind === "has" &&
          edge.role === "skill" &&
          edge.period.until === undefined &&
          !ending.includes(edge.id) &&
          (revised.get(edge.target) ?? (await this.node(edge.target)))?.text ===
            text
        )
          return true;
    return false;
  }

  // 自由入力の呼称を現物に結び付ける。1件に決めたいときは、2件あれば曖昧なのでそれ以上は読まない。
  // 数が限られるときは、preferの現物から先に選ぶ。
  async materialIds(
    holder: string,
    label: string,
    limit = 2,
    prefer: string[] = [],
  ) {
    return this.#read(relationKey(holder, "has", "out"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
         WHERE n.worldId=$world AND n.kind='existence' AND n.data CONTAINS $text
         MATCH (:WorldNode {worldId:$world,id:$holder})-[h:has]->(n)
         WHERE h.validTo IS NULL AND h.role IS NULL
         WITH DISTINCT n.id AS id ORDER BY NOT id IN $prefer LIMIT $limit RETURN id`,
        {
          world: this.worldId,
          holder,
          text: '"text":' + JSON.stringify(label),
          limit: int(limit),
          prefer,
        },
      );
      return records.map((row) => row.get("id") as string);
    });
  }
  // 発見物は「呼称：説明」で記録される。候補が複数なら先頭を自動で選ばない。
  async groundMaterialIds(
    place: string,
    label: string | undefined,
    at: number,
    limit = 2,
  ) {
    return this.#read(relationKey(place, "status", "out"), async (tx) => {
      const text = label === undefined ? "" : '"text":' + JSON.stringify(label);
      const ground =
        "MATCH (:WorldNode {worldId:$world,id:$place})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(n)";
      const { records } = await tx.run(
        `${
          label === undefined
            ? ground
            : `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
             WHERE n.worldId=$world AND n.kind='existence' AND n.data CONTAINS $prefix
               AND (n.data CONTAINS $text OR n.data CONTAINS $described)
             ${ground}`
        }
         WHERE c.data CONTAINS '"text":"ground"' AND a.data CONTAINS '"text":"ground-item"'
           AND c.validTo IS NULL AND a.validFrom <= $at AND (a.validTo IS NULL OR a.validTo > $at)
            ${label === undefined ? "AND n:WorldNode AND n.worldId=$world AND n.kind='existence'" : ""}
          RETURN DISTINCT n.id AS id ${label === undefined ? "ORDER BY id" : ""} LIMIT $limit`,
        {
          world: this.worldId,
          place,
          at,
          text,
          prefix: text.slice(0, -1),
          described: text.slice(0, -1) + "：",
          limit: int(limit),
        },
      );
      return records.map((row) => row.get("id") as string);
    });
  }
  async locatedItemIds(place: string, label: string, at: number, since = at) {
    return this.#read(relationKey(place, "status", "in"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
         WHERE n.worldId=$world AND n.kind='existence' AND n.data CONTAINS $text
         MATCH (p:WorldNode {worldId:$world,id:$place})
         WHERE EXISTS {
           MATCH (n)-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(p)
           WHERE c.data CONTAINS '"text":"location"' AND a.data CONTAINS '"text":"direct-place"'
             AND c.validFrom<=$at AND a.validFrom<=$at
             AND (c.validTo IS NULL OR (c.validTo>$since AND c.validTo>a.validFrom))
             AND (a.validTo IS NULL OR (a.validTo>$since AND a.validTo>c.validFrom))
         }
         RETURN n.id AS id LIMIT 2`,
        {
          world: this.worldId,
          place,
          text: '"text":' + JSON.stringify(label),
          at,
          since,
        },
      );
      return records.map((row) => row.get("id") as string);
    });
  }
  async storageAccess(id: string, actor: string) {
    return this.#read(relationKey(id, "has", "in"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (s:WorldNode {worldId:$world,id:$id})
         RETURN EXISTS { MATCH ()-[h:has {role:'use'}]->(s) WHERE h.validTo IS NULL } AS registered,
           EXISTS { MATCH (:WorldNode {worldId:$world,id:$actor})-[h:has {role:'use'}]->(s)
                    WHERE h.validTo IS NULL } AS allowed`,
        { world: this.worldId, id, actor },
      );
      return {
        registered: records[0]?.get("registered") === true,
        allowed: records[0]?.get("allowed") === true,
      };
    });
  }
  async routesBetween(from: string, to: string) {
    return (await this.routeConnections([from], [to])).map(
      ({ routeId }) => routeId,
    );
  }
  // 求められた能力のうち、今の本人が満たすもの。認めた手段（means）を伴う記録は、その技能・状態・品を持つ間だけ数える。
  async capabilities(mover: string, required: string[], at: number) {
    return this.#readMany(
      [relationKey(mover, "status", "out"), relationKey(mover, "has", "out")],
      async (tx) => {
        const { records } = await tx.run(
          `MATCH (m:WorldNode {worldId:$world,id:$mover})-[c:status {role:'content'}]->(s)-[a:status {role:'about'}]->(r:WorldNode)
           WHERE c.validTo IS NULL AND c.data CONTAINS '"text":"capability"'
             AND a.validTo IS NULL AND r.id IN $required
           OPTIONAL MATCH (s)-[b:status {role:'about'}]->(x:WorldNode) WHERE b.data CONTAINS '"text":"means"'
           WITH m,r,x WHERE x IS NULL OR EXISTS {
             MATCH (m)-[h:has|status]->(x)
             WHERE h.validFrom <= $at AND (h.validTo IS NULL OR $at < h.validTo)
           }
           RETURN DISTINCT r.id AS id`,
          { world: this.worldId, mover, required, at },
        );
        return new Set(records.map((r) => r.get("id") as string));
      },
    );
  }
  // 場所の一覧から道1本で着く、まだ見ていない場所。申請の可否の確認に使い、依存版には含めない。上限を超えたら返さない。
  async routeSteps(from: string[], seen: string[]) {
    const { records } = await this.driver.executeQuery(
      `UNWIND $from AS id
       MATCH (:WorldNode {worldId:$world,id:id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(x:WorldNode)
       WHERE c.validTo IS NULL AND c.data CONTAINS '"text":"route"'
         AND a.validTo IS NULL AND NOT a.data CONTAINS '"text":"route-requires"'
         AND NOT x.id IN $seen
       RETURN DISTINCT id,x.id AS to LIMIT 1001`,
      { world: this.worldId, from, seen },
    );
    return records.length > 1000
      ? undefined
      : records.map((r) => [r.get("id"), r.get("to")] as [string, string]);
  }
  // 場所の一覧と道でつながる、まだ見ていない場所。open は、そこから通行の条件なしで入れるか。
  // 場所には滞在の記録も集まるので、着く側の場所からはたどらず、IDで照合する。
  async routeEntrances(places: string[], seen: string[]) {
    const { records } = await this.driver.executeQuery(
      `UNWIND $places AS id
       MATCH (p:WorldNode {worldId:$world,id:id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(x:WorldNode)
       WHERE c.validTo IS NULL AND c.data CONTAINS '"text":"route"'
         AND a.validTo IS NULL AND NOT a.data CONTAINS '"text":"route-requires"'
         AND NOT x.id IN $seen
       WITH DISTINCT p,x
       RETURN x.id AS id, x.data AS data, max(EXISTS {
         MATCH (x)-[d:status {role:'content'}]->(s)
         WHERE d.validTo IS NULL AND d.data CONTAINS '"text":"route"'
           AND EXISTS {
             MATCH (s)-[b:status {role:'about'}]->(y) WHERE b.validTo IS NULL AND y.id=p.id
           }
           AND NOT EXISTS {
             MATCH (s)-[r:status {role:'about'}]->()
             WHERE r.validTo IS NULL AND r.data CONTAINS '"text":"route-requires"'
           }
       }) AS open ORDER BY id`,
      { world: this.worldId, places, seen },
    );
    return records.map((r) => ({
      id: r.get("id") as string,
      label: (JSON.parse(r.get("data") as string) as { text: string }).text,
      open: r.get("open") as boolean,
    }));
  }
  // 探索は上限に達した時点で読み終える。他の判定の候補は従来どおりID順の8件。
  async routeNeighbors(id: string, to?: string, limit?: number) {
    const key = limit ? routeKey(id) : relationKey(id, "status", "out");
    return this.#read(key, async (tx) => {
      const { records } = await tx.run(
        `MATCH (:WorldNode {worldId:$world,id:$id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(x:WorldNode)
         WHERE c.validTo IS NULL AND c.data CONTAINS '"text":"route"'
           AND a.validTo IS NULL AND NOT a.data CONTAINS '"text":"route-requires"' AND x.id <> $id
             AND ($to IS NULL OR x.id=$to)
         WITH DISTINCT x.id AS id, x.data AS data ${limit ? "LIMIT $limit" : "ORDER BY id LIMIT 8"}
         RETURN id, data ORDER BY id`,
        { world: this.worldId, id, to: to ?? null, limit: int(limit ?? 8) },
      );
      return records.map((r) => ({
        id: r.get("id") as string,
        label: (JSON.parse(r.get("data") as string) as { text: string }).text,
      }));
    });
  }
  // 探索で追加できる道を調べる。道が複数あっても同じ相手を一度だけ数える。
  async fullRoutePlaces(ids: string[]) {
    if (!ids.length) return new Set<string>();
    return this.#readMany(ids.map(routeKey), async (tx) => {
      const { records } = await tx.run(
        `UNWIND $ids AS id
         CALL (id) {
           MATCH (:WorldNode {worldId:$world,id:id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(x:WorldNode)
           WHERE c.validTo IS NULL AND c.data CONTAINS '"text":"route"'
             AND a.validTo IS NULL AND NOT a.data CONTAINS '"text":"route-requires"' AND x.id <> id
           WITH DISTINCT x.id AS target LIMIT $limit
           RETURN count(*) AS n
         }
         WITH id,n WHERE n = $limit RETURN id`,
        { world: this.worldId, ids, limit: int(exploreRouteLimit) },
      );
      return new Set(records.map((r) => r.get("id") as string));
    });
  }
  // 移設先の照合と同じ場所の根拠を使い、設置物を拠点から除く。
  async registeredBasePlaces(ids: readonly string[]) {
    if (!ids.length) return new Set<string>();
    return this.#readMany(
      ids.flatMap((id) => [
        placeKey(id),
        relationKey(id, "has", "in"),
        relationKey(id, "status", "in"),
        relationKey(id, "status", "out"),
      ]),
      async (tx) => {
        const { records } = await tx.run(
          `UNWIND $ids AS id
         MATCH (n:WorldNode {worldId:$world,id:id,kind:'existence'})
         WHERE NOT n:InstalledStorage AND (n.fixedPlace OR (
           NOT EXISTS { MATCH ()-[h:has]->(n) WHERE h.validTo IS NULL AND h.role IS NULL }
           AND (EXISTS {
             MATCH (n)-[r:status {role:'content'}]->()
             WHERE r.validTo IS NULL AND r.data CONTAINS '"text":"route"'
           } OR EXISTS {
             MATCH (n)<-[a:status {role:'about'}]-()<- [c:status {role:'content'}]-()
             WHERE a.data CONTAINS '"text":"direct-place"' AND c.data CONTAINS '"text":"location"'
           })
         ))
         RETURN id`,
          { world: this.worldId, ids },
        );
        return new Set(records.map((row) => row.get("id") as string));
      },
    );
  }

  // 近隣の候補にない呼称でも、登録済みか所在に使われた同名の場所を見つける。
  async namedPlaces(label: string) {
    const { records } = await this.driver.executeQuery(
      `MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
       WHERE n.worldId=$world AND n.kind='existence' AND n.data CONTAINS $text
         AND (n.fixedPlace OR EXISTS {
           MATCH ()-[a:status {role:'about'}]->(n)
           WHERE a.data CONTAINS '"text":"direct-place"'
         })
       RETURN n.id AS id LIMIT 2`,
      { world: this.worldId, text: '"text":' + JSON.stringify(label) },
    );
    return records.map((row) => row.get("id") as string);
  }

  async mentionedPlaces(text: string, limit: number) {
    const labels = new Set<string>();
    for (const phrase of text
      .slice(0, 1600)
      .replace(/[「」『』]/g, "")
      .split(/[。！？、，,.!?\n]/)) {
      const words = [...experienceWords.segment(phrase)].filter(
        (word) => word.isWordLike,
      );
      for (const [start, word] of words.entries())
        for (const end of words.slice(start, start + 6)) {
          const label = phrase.slice(
            word.index,
            end.index + end.segment.length,
          );
          if (label.length >= 2) labels.add(label);
        }
    }
    if (!labels.size) return [];
    const { records } = await this.driver.executeQuery(
      `UNWIND $labels AS label
       CALL (label) {
         WITH '"text":' + label AS name
         MATCH (n:WorldNode) USING TEXT INDEX n:WorldNode(data)
         WHERE n.worldId=$world AND n.kind='existence' AND n.data CONTAINS name
           AND (n.fixedPlace OR EXISTS {
             MATCH (n)-[r:status {role:'content'}]->(:WorldNode)
             WHERE r.validTo IS NULL AND r.data CONTAINS '"text":"route"'
           })
         RETURN n.id AS id LIMIT 2
       }
       RETURN id, max(size(label)) AS specificity ORDER BY specificity DESC, id LIMIT $limit`,
      {
        world: this.worldId,
        labels: [...labels].map((label) => JSON.stringify(label)),
        limit: int(limit),
      },
    );
    return records.map((row) => row.get("id") as string);
  }

  async routeConnections(
    sources: readonly string[],
    targets:
      | readonly string[]
      | {
          name: string;
          after?: { target: string; routeId: string } | undefined;
        },
    at?: number,
  ) {
    const named = "name" in targets ? targets : undefined;
    const keys = sources.map(routeKey);
    if (named) keys.push(placeNameKey(named.name));
    return this.#readMany(keys, async (tx) => {
      const { records } = await tx.run(
        `${
          named
            ? `MATCH (destination:WorldNode) USING TEXT INDEX destination:WorldNode(data)
               WHERE destination.worldId=$world AND destination.kind='existence'
                 AND destination.data CONTAINS $name`
            : `UNWIND $targets AS id
               MATCH (destination:WorldNode {worldId:$world,id:id})`
        }
         UNWIND $sources AS source
         WITH source,destination,destination.id AS target WHERE $at IS NULL OR source<>destination.id
         MATCH (:WorldNode {worldId:$world,id:source})-[c:status {role:'content'}]->(s:WorldNode)
           -[a:status {role:'about'}]->(destination)
         WHERE c.data CONTAINS '"text":"route"' AND NOT a.data CONTAINS '"text":"route-requires"'
           AND ($afterTarget IS NULL OR target>$afterTarget OR (target=$afterTarget AND s.id>$afterRoute))
           AND all(r IN [c,a] WHERE ($at IS NULL AND r.validTo IS NULL)
              OR (r.validFrom <= $at AND (r.validTo IS NULL OR $at < r.validTo)))
         RETURN DISTINCT source,target,s.id AS script, ${
           at === undefined
             ? "false AS hasRequirements"
             : `EXISTS {
               MATCH (s)-[r:status {role:'about'}]->()
               WHERE r.data CONTAINS '"text":"route-requires"'
                 AND r.validFrom <= $at AND (r.validTo IS NULL OR $at < r.validTo)
             } AS hasRequirements ORDER BY source,target,script LIMIT $limit`
         }`,
        {
          world: this.worldId,
          sources,
          targets: named ? [] : targets,
          name: named ? '"text":' + JSON.stringify(named.name) : null,
          afterTarget: named?.after?.target ?? null,
          afterRoute: named?.after?.routeId ?? null,
          limit: int(named ? 13 : 12),
          at: at ?? null,
        },
      );
      return records.map((r) => ({
        source: r.get("source") as string,
        target: r.get("target") as string,
        routeId: r.get("script") as string,
        hasRequirements: r.get("hasRequirements") as boolean,
      }));
    });
  }
  // 場所の説明が part-of で指す親。説明や about の変更は source キーを更新する。
  async partParents(id: string, at: number) {
    return this.#read(`source:${id}`, async (tx) => {
      const { records } = await tx.run(
        `MATCH (:WorldNode {worldId:$world,id:$id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(p:WorldNode {worldId:$world,kind:'existence'})
         WHERE c.validFrom <= $at AND (c.validTo IS NULL OR $at < c.validTo)
           AND a.validFrom <= $at AND (a.validTo IS NULL OR $at < a.validTo)
           AND a.data CONTAINS '"text":"part-of"'
         RETURN DISTINCT p.id AS id`,
        { world: this.worldId, id, at },
      );
      return records.map((r) => r.get("id") as string);
    });
  }

  // 一部の場所(part-of)で結ばれた場所。接続元の一部として探索された場所と、その接続元を互いに返す。
  async partPlaces(id: string) {
    const read = (direction: "out" | "in", pattern: string) =>
      this.#read(relationKey(id, "status", direction), async (tx) => {
        const { records } = await tx.run(
          `MATCH ${pattern}
           WHERE c.validTo IS NULL AND a.validTo IS NULL AND a.data CONTAINS '"text":"part-of"'
           RETURN DISTINCT x.id AS id ORDER BY id LIMIT 8`,
          { world: this.worldId, id },
        );
        return records.map((r) => r.get("id") as string);
      });
    return [
      ...(await read(
        "out",
        "(:WorldNode {worldId:$world,id:$id})-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(x:WorldNode)",
      )),
      ...(await read(
        "in",
        "(x:WorldNode)-[c:status {role:'content'}]->()-[a:status {role:'about'}]->(:WorldNode {worldId:$world,id:$id})",
      )),
    ];
  }
  async vehiclesAt(place: string, actor: string, after?: string) {
    return this.#read(relationKey(place, "status", "in"), async (tx) => {
      const { records } = await tx.run(
        `MATCH (p:WorldNode {worldId:$world,id:$place})
         CALL (p) {
           MATCH (p)<-[a:status {role:'about'}]-()<- [c:status {role:'content'}]-(v)
           WHERE a.validTo IS NULL AND a.data CONTAINS '"text":"direct-place"'
             AND c.validTo IS NULL AND c.data CONTAINS '"text":"location"'
             AND NOT EXISTS { MATCH ()-[h:has]->(v) WHERE h.role IS NULL AND h.validTo IS NULL }
           RETURN v
           UNION
           UNWIND [p.id,$actor] AS holder
           MATCH path=(:WorldNode {worldId:$world,id:holder})-[:has*1..]->(v)
           WHERE all(h IN relationships(path) WHERE h.validTo IS NULL AND h.role IS NULL)
             AND none(s IN nodes(path)[0..-1] WHERE
               EXISTS { MATCH ()-[u:has {role:'use'}]->(s) WHERE u.validTo IS NULL }
               AND NOT EXISTS { MATCH (:WorldNode {worldId:$world,id:$actor})-[u:has {role:'use'}]->(s) WHERE u.validTo IS NULL })
           RETURN v
         }
         WITH DISTINCT v WHERE v.id>$after AND EXISTS {
           MATCH (v)-[mark:status {role:'content'}]->()
           WHERE mark.validTo IS NULL AND mark.data CONTAINS '"text":"vehicle"'
         }
         RETURN v.id AS id ORDER BY id LIMIT 21`,
        { world: this.worldId, place, actor, after: after ?? "" },
      );
      return records.map((r) => r.get("id") as string);
    });
  }
  async reservedItems(items: string[]) {
    if (!items.length) return new Map<string, number>();
    return this.#readMany(
      items.map((id) => relationKey(id, "has", "in")),
      async (tx) => {
        const { records } = await tx.run(
          `UNWIND $items AS id MATCH (r:WorldItemReservation {worldId:$worldId,itemId:id})
         RETURN id,sum(r.quantity) AS quantity`,
          { worldId: this.worldId, items },
        );
        return new Map(
          records.map((r) => [
            r.get("id") as string,
            Number(r.get("quantity")),
          ]),
        );
      },
    );
  }
  async reserved(itemId: string) {
    return (await this.reservedItems([itemId])).get(itemId) ?? 0;
  }

  async installation(id: string) {
    return this.#read(placeKey(id), async (tx) => {
      const { records } = await tx.run(
        "MATCH (n:WorldNode:InstalledStorage {worldId:$world,id:$id}) RETURN n.manager AS manager,n.place AS place,n.policy AS policy",
        { world: this.worldId, id },
      );
      const row = records[0];
      return (
        row && {
          manager: row.get("manager") as string,
          place: row.get("place") as string,
          policy: InstallationPolicy.parse(JSON.parse(row.get("policy"))),
        }
      );
    });
  }

  async relations(
    id: string,
    kind: RelationKind,
    direction: Direction,
    at: number,
    through: number = at,
    page?: {
      after?: string | undefined;
      limit: number;
      withoutText?: string | undefined;
      omitRoutes?: boolean;
      role?: WorldEdge["role"];
    },
  ): Promise<WorldEdge[]> {
    z.uuid().parse(id);
    RelationKind.parse(kind);
    z.enum(["in", "out"]).parse(direction);
    z.number().int().nonnegative().safe().parse(at);
    z.number().int().min(at).safe().parse(through);
    const stored = await this.#read(
      relationKey(id, kind, direction),
      async (tx) => {
        const pattern =
          direction === "out" ? `(n)-[r:${kind}]->()` : `(n)<-[r:${kind}]-()`;
        const result = await tx.run(
          `MATCH (n:WorldNode {worldId: $worldId, id: $id})
        MATCH ${pattern} WHERE r.worldId = $worldId AND r.validFrom <= $through
        AND (r.validTo IS NULL OR $at < r.validTo) AND ($after IS NULL OR r.id>$after)
        AND ($role IS NULL OR r.role=$role) AND ($withoutText IS NULL OR NOT r.data CONTAINS $withoutText)
        AND (NOT $omitRoutes OR NOT (coalesce(r.role,'')='content' AND r.data CONTAINS '"text":"route"'))
        RETURN r.data AS data ORDER BY r.id ${page ? "LIMIT $limit" : ""}`,
          {
            worldId: this.worldId,
            id,
            at,
            through,
            after: page?.after ?? null,
            role: page?.role ?? null,
            omitRoutes: page?.omitRoutes ?? false,
            withoutText:
              page?.withoutText === undefined
                ? null
                : '"text":' + JSON.stringify(page.withoutText),
            limit: int(page?.limit ?? 51),
          },
        );
        return result.records.map((row) =>
          WorldEdge.parse(JSON.parse(row.get("data"))),
        );
      },
    );
    return this.#merge(
      stored,
      id,
      kind,
      direction,
      (e) =>
        e.period.from <= through &&
        (e.period.until === undefined || at < e.period.until) &&
        (!page?.after || e.id > page.after) &&
        (!page?.role || e.role === page.role) &&
        (!page?.omitRoutes || e.role !== "content" || e.text !== "route") &&
        (page?.withoutText === undefined || e.text !== page.withoutText),
      (a, b) => a.id.localeCompare(b.id),
      page?.limit,
    );
  }

  async history(
    id: string,
    kind: RelationKind,
    direction: Direction,
    through: number,
    from = 0,
    page?: { after?: { from: number; id: string } | undefined; limit: number },
  ): Promise<WorldEdge[]> {
    z.uuid().parse(id);
    RelationKind.parse(kind);
    z.enum(["in", "out"]).parse(direction);
    z.number().int().nonnegative().safe().parse(from);
    z.number().int().min(from).safe().parse(through);
    const cacheKey = JSON.stringify([id, kind, direction, through, from, page]);
    const stored = await this.#read(
      relationKey(id, kind, direction),
      async (tx) => {
        const cached = this.#histories.get(cacheKey);
        if (cached) return cached;
        const pattern =
          direction === "out" ? `(n)-[r:${kind}]->()` : `(n)<-[r:${kind}]-()`;
        const result = await tx.run(
          `MATCH(n:WorldNode {worldId:$worldId,id:$id}) MATCH ${pattern}
        WHERE r.worldId=$worldId AND r.validFrom>=$from AND r.validFrom<=$through
        AND ($after IS NULL OR r.validFrom>$after OR (r.validFrom=$after AND r.id>$cursor))
        RETURN r.data AS data ORDER BY r.validFrom,r.id ${page ? "LIMIT $limit" : ""}`,
          {
            worldId: this.worldId,
            id,
            from,
            through,
            after: page?.after?.from ?? null,
            cursor: page?.after?.id ?? null,
            limit: int(page?.limit ?? 51),
          },
        );
        const edges = result.records.map((row) =>
          WorldEdge.parse(JSON.parse(row.get("data"))),
        );
        this.#histories.set(cacheKey, edges);
        return edges;
      },
    );
    return this.#merge(
      stored,
      id,
      kind,
      direction,
      (e) =>
        e.period.from >= from &&
        e.period.from <= through &&
        (!page?.after ||
          e.period.from > page.after.from ||
          (e.period.from === page.after.from && e.id > page.after.id)),
      (a, b) => a.period.from - b.period.from || a.id.localeCompare(b.id),
      page?.limit,
    );
  }

  async observedReferences(observer: string, targets: readonly string[]) {
    if (!targets.length) return new Set<string>();
    const worldId = this.worldId;
    const key = relationKey(observer, "see", "out");
    const { found, pending } = await this.#read(key, async (tx, revision) => {
      const state = await tx.run(
        `MATCH (g:WorldGuard {worldId:$worldId,key:$key})
         RETURN coalesce(g.observationReferenceVersion,0)=$revision AS ready,
                g.observationReferencePending AS queued`,
        { worldId, key, revision: int(revision) },
      );
      const { records } = await tx.run(
        `UNWIND $targets AS target
         MATCH (:WorldObservationReference {worldId:$worldId,observer:$observer,target:target})
         RETURN target`,
        { worldId, observer, targets },
      );
      const matches = new Set(
        records.map((row) => row.get("target") as string),
      );
      if (revision === 0 || state.records[0]?.get("ready"))
        return { found: matches, pending: false };
      const pending = !state.records[0]?.get("queued");
      if (matches.size === new Set(targets).size)
        return { found: matches, pending };
      // 旧APIの追記は元の観測を索引で絞って照合する。補完と履歴本文の取得は巡回に任せる。
      const { records: legacy } = await tx.run(
        `UNWIND $missing AS target
         WITH target,'"' + target + '"' AS needle
         CALL (target,needle) {
           CALL db.index.fulltext.queryRelationships('WorldEdge_see_scoped_references',$scope + needle) YIELD relationship AS r
           WITH r,target,needle
           WHERE r.worldId=$worldId AND startNode(r).id=$observer
             AND (endNode(r).id=target OR needle IN split(split(split(r.data,'"sourceIds":[')[1],']')[0],','))
           RETURN r LIMIT 1
         }
         RETURN target`,
        {
          worldId,
          observer,
          // WorldEdgeの保存順は kind, source, target。観測本文中の単独UUIDは観測者の条件にしない。
          scope: `worldId:"${worldId}" AND data:"kind see source ${observer} target" AND data:`,
          missing: targets.filter((id) => !matches.has(id)),
        },
      );
      for (const row of legacy) matches.add(row.get("target") as string);
      return { found: matches, pending };
    });
    if (pending)
      await this.driver.executeQuery(
        `MATCH (g:WorldGuard {worldId:$worldId,key:$key})
         SET g._lock=true REMOVE g._lock
         SET g.observationReferencePending =
           CASE WHEN g.version<>coalesce(g.observationReferenceVersion,0) THEN true ELSE null END`,
        { worldId, key },
      );
    return found;
  }

  async relevantExperiences(
    actor: string,
    through: number,
    text: string,
    referenceIds: readonly string[] = [],
    practiceRequests?: readonly string[],
  ) {
    const terms = experienceTerms(text).slice(0, 64);
    const stateTerms = experienceTerms(text, true).slice(0, 64);
    const ids = [...new Set(referenceIds)].filter((id) => id !== actor);
    const nodes = await this.nodes(ids, true);
    const refs = experienceReferences(ids, nodes);
    if (
      !terms.length &&
      !stateTerms.length &&
      !refs.length &&
      !practiceRequests
    )
      return [];
    const owner = experienceToken(`${this.worldId}:${actor}`);
    const searches = ["experience", "stateStart", "stateEnd"].flatMap(
      (prefix) => {
        const scope = `+${prefix}Owner:${owner} +${prefix}At:[0000000000000000 TO ${experienceTime(through)}]`;
        return (
          [
            ["Refs", refs],
            ["Terms", prefix === "experience" ? terms : stateTerms],
          ] as const
        ).flatMap(([field, tokens]) => {
          if (!tokens.length) return [];
          const index =
            prefix === "experience"
              ? field === "Refs"
                ? "WorldEdge_happen_experience_refs"
                : "WorldEdge_happen_experience_search"
              : "WorldEdge_status_experience";
          return [
            {
              index,
              prefix,
              query: `${scope} +${prefix}${field}:(${tokens.join(" OR ")})`,
            },
          ];
        });
      },
    );
    const matches = await this.#readMany(
      [relationKey(actor, "happen", "out"), stateExperienceKey(actor)],
      async (tx) => {
        const lookups = [
          `UNWIND $searches AS search
          CALL db.index.fulltext.queryRelationships(search.index, search.query, {limit: 8})
          YIELD relationship RETURN relationship, search.prefix AS prefix`,
        ];
        if (practiceRequests) {
          for (const p of ["stateStart", "stateEnd"]) {
            lookups.push(`MATCH ()-[r:status]->() USING INDEX r:status(${p}Owner,${p}At,id)
              WHERE r.${p}Owner=$owner AND r.${p}At<=$at AND r.id IS NOT NULL
              WITH r ORDER BY r.${p}Owner DESC,r.${p}At DESC,r.id DESC LIMIT 8 RETURN r AS relationship,'${p}' AS prefix`);
            if (practiceRequests.length)
              lookups.push(`UNWIND $requests AS id
              CALL (id) { MATCH ()-[r:status]->() USING INDEX r:status(${p}Owner,${p}Request) WHERE r.${p}Owner=$owner AND r.${p}Request=id
                AND r.${p}At<=$at RETURN r ORDER BY r.id LIMIT 8 } RETURN r AS relationship,'${p}' AS prefix`);
          }
        }
        const result = await tx.run(
          `CALL () { ${lookups.join(" UNION ALL ")} }
           RETURN DISTINCT endNode(relationship).id AS id, relationship[prefix+'Refs'] AS refs,
           relationship.experienceCounts AS counts,
           CASE WHEN prefix <> 'experience' THEN {ref:'experience:'+prefix+':'+relationship.id,
             text:relationship[prefix+'Text'],requestId:relationship[prefix+'Request'],subjectId:startNode(relationship).id} END AS state
           ORDER BY coalesce(state.ref,id)`,
          {
            searches,
            owner,
            at: experienceTime(through),
            requests: practiceRequests ?? [],
          },
        );
        return result.records.map((row) => {
          const indexed = new Set(
            (row.get("refs") as string | null)?.split(" "),
          );
          const counts: Record<string, CountChange> = JSON.parse(
            row.get("counts") ?? "{}",
          );
          const sharedReferences = ids.flatMap((id) => {
            const [identity, series] = experienceReferences([id], nodes);
            const match = indexed.has(identity!)
              ? "sameId"
              : series && indexed.has(series)
                ? "sameSeries"
                : undefined;
            return match
              ? [
                  {
                    id,
                    match,
                    label: nodes.get(id)?.text.slice(0, 120),
                    ...(match === "sameId" && counts[id]),
                  },
                ]
              : [];
          });
          return {
            id: row.get("id") as string,
            sharedReferences,
            ...(row.get("state")
              ? {
                  state: row.get("state") as StateExperienceHit["state"],
                }
              : {}),
          };
        });
      },
    );
    return matches.filter(await this.#experienceVisibility(actor, matches));
  }

  // Both retrieval paths check current visibility of the historical state and its subject.
  async #experienceVisibility(
    actor: string,
    hits: (string | { id: string; state?: StateExperienceHit["state"] })[],
  ) {
    const subjects = await this.nodes(
      hits.flatMap((hit) =>
        typeof hit !== "string" && hit.state
          ? [hit.id, hit.state.subjectId]
          : [],
      ),
      true,
    );
    return (hit: (typeof hits)[number]) =>
      typeof hit === "string" ||
      !hit.state ||
      hit.state.subjectId === actor ||
      (visibleTo(subjects.get(hit.id), actor, true) &&
        visibleTo(subjects.get(hit.state.subjectId), actor, true));
  }

  async supplementalExperiences(actor: string, at: number, texts: string[][]) {
    const config = semanticConfig();
    if (!config) return texts.map((): string[] => []);
    await this.#readMany(
      [relationKey(actor, "happen", "out"), stateExperienceKey(actor)],
      async () => undefined,
    );
    const matches = await semanticExperiences(
      this.driver,
      config,
      this.worldId,
      experienceToken(this.worldId + ":" + actor),
      at,
      texts,
    );
    const readable = await this.#experienceVisibility(actor, matches.flat());
    return matches.map((rows) => rows.filter(readable));
  }

  async historyPage(
    id: string,
    kind: "see" | "interpret",
    through: number,
    before?: { from: number; id: string },
    after?: { from: number; id: string },
    // 指定した存在のIDを含む関係だけを読む。文字列の一致なので、正確な照合は呼び出し側で行う。
    about?: string,
    limit = 51,
  ) {
    z.uuid().parse(id);
    z.enum(["see", "interpret"]).parse(kind);
    const mention = about && JSON.stringify(about);
    const cursor = after ?? before,
      order = after ? "ASC" : "DESC",
      compare = after ? ">" : "<";
    const stored = await this.#read(
      relationKey(id, kind, "out"),
      async (tx) => {
        const result = await tx.run(
          `MATCH(n:WorldNode {worldId:$worldId,id:$id})-[r:${kind}]->()
         WHERE r.worldId=$worldId AND r.validFrom<=$through
         AND ($before IS NULL OR r.validFrom${compare}$before OR (r.validFrom=$before AND r.id${compare}$cursor))
         AND ($mention IS NULL OR r.data CONTAINS $mention)
         RETURN r.data AS data ORDER BY r.validFrom ${order},r.id ${order} LIMIT $limit`,
          {
            worldId: this.worldId,
            id,
            through,
            before: cursor?.from ?? null,
            cursor: cursor?.id ?? null,
            mention: mention || null,
            limit: int(limit),
          },
        );
        return result.records.map((row) =>
          WorldEdge.parse(JSON.parse(row.get("data"))),
        );
      },
    );
    return this.#merge(
      stored,
      id,
      kind,
      "out",
      (e) =>
        e.period.from <= through &&
        (!mention || JSON.stringify(e).includes(mention)) &&
        (!cursor ||
          (after
            ? e.period.from > cursor.from ||
              (e.period.from === cursor.from && e.id > cursor.id)
            : e.period.from < cursor.from ||
              (e.period.from === cursor.from && e.id < cursor.id))),
      (a, b) =>
        (after ? 1 : -1) *
        (a.period.from - b.period.from || a.id.localeCompare(b.id)),
      limit,
    );
  }

  private async observationState(edge: WorldEdge, through: number) {
    const basis = edge.observation;
    let sourceChanged: boolean | null = basis?.versions ? false : null;
    for (const [key, old] of Object.entries(basis?.versions ?? {})) {
      const current = await this.#read(key, async (_tx, revision) => revision);
      if (current !== old) sourceChanged = true;
    }
    return {
      sourceChanged,
      timeAdvanced: basis === undefined || through > basis.through,
    };
  }
  // One excerpt per observed target. Raw records remain addressable by edge ID;
  // specifying a target pages its evidence rather than unfolding every target.
  async sceneObservations(
    observer: string,
    through: number,
    purpose: string,
    offset = 0,
    target?: string,
    from = 0,
  ) {
    const terms = [
      ...new Set(
        [
          ...new Intl.Segmenter(undefined, { granularity: "word" }).segment(
            purpose.toLowerCase(),
          ),
        ]
          .filter((word) => word.isWordLike && word.segment.length > 1)
          .map((word) => word.segment),
      ),
    ];
    const drafts = this.drafts
      .flatMap((d) => d.changes.edges)
      .filter(
        (e) =>
          e.kind === "see" &&
          e.source === observer &&
          e.period.from >= from &&
          e.period.from <= through &&
          (!target || e.target === target),
      )
      .map((e) => ({
        id: e.id,
        target: e.target,
        at: e.period.from,
        data: JSON.stringify(e),
      }));
    const pageSize = 12;
    const rows = await this.#read(
      relationKey(observer, "see", "out"),
      async (tx) => {
        const r = await tx.run(
          `CALL () {
        MATCH (:WorldNode {worldId:$worldId,id:$observer})-[r:see]->(t)
        WHERE r.validFrom >= $from AND r.validFrom <= $through AND ($target IS NULL OR t.id=$target)
        RETURN r.id AS id,t.id AS target,r.validFrom AS at,r.data AS data
        UNION ALL
        UNWIND $drafts AS e
        WITH e WHERE NOT EXISTS { MATCH (:WorldNode {worldId:$worldId,id:$observer})-[r:see {id:e.id}]->() }
        RETURN e.id AS id,e.target AS target,e.at AS at,e.data AS data
      }
      WITH data,id,target,at, size([term IN $terms WHERE toLower(data) CONTAINS term]) AS score
      ORDER BY score DESC, at DESC, id
      WITH target, CASE WHEN $target IS NULL THEN target ELSE id END AS groupId,
           head(collect(data)) AS representative, max(score) AS relevance, min(at) AS firstAt,max(at) AS lastAt,count(*) AS count
      RETURN target,representative,firstAt,lastAt,count ORDER BY relevance DESC,lastAt DESC,groupId SKIP $offset LIMIT $limit`,
          {
            worldId: this.worldId,
            observer,
            through,
            from,
            target: target ?? null,
            drafts,
            terms,
            offset: int(offset),
            limit: int(pageSize + 1),
          },
        );
        return r.records;
      },
    );
    const items = [];
    for (const row of rows.slice(0, pageSize)) {
      const edge = WorldEdge.parse(JSON.parse(row.get("representative")));
      items.push({
        edge,
        count: Number(row.get("count")),
        firstAt: Number(row.get("firstAt")),
        lastAt: Number(row.get("lastAt")),
        ...(await this.observationState(edge, through)),
      });
    }
    return { items, next: rows.length > pageSize ? offset + pageSize : null };
  }

  // 起点から近い順に12ノードまでたどり、各ノードの到達作用と状態も12件までにする。
  // 続きはrelationsのページ照会で取得する。
  async effects(id: string, from: number, through: number) {
    const pending = [id],
      visited = new Set<string>(),
      page = { limit: 12 };
    const result = [];
    while (pending.length && result.length < page.limit) {
      const current = pending.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      const incoming = await this.relations(
        current,
        "effect",
        "in",
        from,
        through,
        page,
      );
      result.push({
        id: current,
        node: await this.node(current, through),
        states: await this.relations(
          current,
          "status",
          "out",
          from,
          through,
          page,
        ),
        incoming,
      });
      pending.push(...incoming.map((edge) => edge.source));
    }
    return result;
  }
}

export class WorldStore {
  #maintainJudgmentEvidence = false;
  readonly #drafts = new AsyncLocalStorage<{
    worldId: string;
    drafts: readonly { at: number; changes: Change }[];
  }>();
  constructor(
    readonly driver: Driver,
    readonly inventoryActors?: InventoryActors,
  ) {}

  async setup() {
    for (const [label, field] of [
      ["WorldNode", "id"],
      ["WorldGuard", "key"],
      ["WorldRun", "runId"],
      ["WorldReceipt", "commitId"],
      ["WorldItemReservation", "id"],
      ["InventoryBundle", "id"],
    ]) {
      await this.driver.executeQuery(
        `CREATE CONSTRAINT ${label}_identity IF NOT EXISTS FOR (n:${label}) REQUIRE (n.worldId, n.${field}) IS UNIQUE`,
      );
    }
    await this.driver.executeQuery(
      "CREATE CONSTRAINT WorldObservationReference_identity IF NOT EXISTS FOR (n:WorldObservationReference) REQUIRE (n.worldId,n.observer,n.target) IS UNIQUE",
    );
    await this.driver.executeQuery(
      "CREATE CONSTRAINT WorldRevision_identity IF NOT EXISTS FOR (n:WorldRevision) REQUIRE (n.worldId, n.nodeId, n.version) IS UNIQUE",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldItemReservation_by_item IF NOT EXISTS FOR (r:WorldItemReservation) ON (r.worldId, r.itemId)",
    );
    for (const index of [
      "FOR (n:InstalledStorage) ON (n.worldId,n.place,n.id)",
      "FOR (n:WorldItemReservation) ON (n.worldId,n.storageId,n.recipient,n.id)",
      "FOR (n:WorldItemReservation) ON (n.worldId,n.storageId,n.sender,n.id)",
      "FOR (n:WorldPickup) ON (n.worldId,n.storageId,n.sender,n.commitId)",
      "FOR (n:WorldPickup) ON (n.worldId,n.storageId,n.receiver,n.commitId)",
      "FOR (n:WorldPickup) ON (n.noticePending)",
      "FOR (n:WorldPickup) ON (n.worldId,n.noticePending)",
      "FOR (n:WorldRewardPayment) ON (n.worldId,n.rewardEscrow)",
      "FOR (n:WorldNode) ON (n.worldId,n.inventoryStackKey)",
      "FOR (n:WorldNode) ON (n.worldId,n.inventoryHolder,n.id)",
      "FOR (n:WorldNode) ON (n.worldId,n.inventoryBundleId,n.id)",
      "FOR (n:WorldNode) ON (n.worldId,n.inventoryLooseHolder)",
      "FOR (b:InventoryBundle) ON (b.worldId,b.storageId,b.id)",
      "FOR (r:InventoryBundleRequest) ON (r.worldId,r.actor,r.id)",
    ])
      await this.driver.executeQuery("CREATE INDEX IF NOT EXISTS " + index);
    // 受け取り枠は拠点の条件へ移した（ADR-143）。設置済みの家具には移設の可否だけを残す。
    await this.driver.executeQuery(
      `MATCH (n:InstalledStorage) WHERE n.policy CONTAINS '"pickup"'
       SET n.policy = CASE WHEN n.policy CONTAINS '"relocatable":true' THEN '{"relocatable":true}' ELSE '{"relocatable":false}' END`,
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldReceipt_delivery IF NOT EXISTS FOR (n:WorldReceipt) ON (n.worldId, n.pendingDelivery)",
    );
    for (const kind of RelationKind.options)
      await this.driver.executeQuery(
        `CREATE INDEX WorldEdge_${kind}_identity IF NOT EXISTS FOR ()-[r:${kind}]-() ON (r.worldId, r.id)`,
      );
    await this.driver.executeQuery(
      "CREATE FULLTEXT INDEX WorldEdge_happen_experience_search IF NOT EXISTS FOR ()-[r:happen]-() ON EACH [r.experienceOwner,r.experienceAt,r.experienceTerms]",
    );
    await this.driver.executeQuery(
      "CREATE FULLTEXT INDEX WorldEdge_happen_experience_refs IF NOT EXISTS FOR ()-[r:happen]-() ON EACH [r.experienceOwner,r.experienceAt,r.experienceRefs]",
    );
    await this.driver.executeQuery(
      "CREATE TEXT INDEX WorldNode_data IF NOT EXISTS FOR (n:WorldNode) ON (n.data)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldEdge_has_role IF NOT EXISTS FOR ()-[r:has]-() ON (r.role)",
    );
    await setupJudgmentLookup(this.driver, "has");
    for (const index of [
      "FULLTEXT INDEX WorldEdge_has_judgment IF NOT EXISTS FOR ()-[r:has]-() ON EACH [r.judgmentOwner,r.judgmentTerms]",
      "INDEX IF NOT EXISTS FOR ()-[r:has]-() ON (r.judgmentOwner,r.validFrom,r.id)",
      "INDEX IF NOT EXISTS FOR ()-[r:has]-() ON (r.worldId,r.judgmentSemanticAnchor,r.judgmentStateUntil)",
    ])
      await this.driver.executeQuery("CREATE " + index);
    await this.driver.executeQuery(
      "CREATE CONSTRAINT WorldJudgmentExcerptCursor_identity IF NOT EXISTS FOR (n:WorldJudgmentExcerptCursor) REQUIRE n.kind IS UNIQUE",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldEdge_status_sp_subject IF NOT EXISTS FOR ()-[r:status]-() ON (r.worldId,r.spSubject,r.validTo)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldEdge_status_review_subject IF NOT EXISTS FOR ()-[r:status]-() ON (r.worldId,r.reviewSubject,r.validTo)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldEdge_required_subject IF NOT EXISTS FOR ()-[r:required]-() ON (r.worldId,r.requiredSubject,r.requiredUntil)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldReservationReady_id IF NOT EXISTS FOR (m:WorldReservationReady) ON (m.id)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldReservationReady_at IF NOT EXISTS FOR (m:WorldReservationReady) ON (m.at)",
    );
    for (const subject of Object.values(restrictionSubject)) {
      await this.driver.executeQuery(
        `CREATE INDEX IF NOT EXISTS FOR ()-[r:status]-() ON (r.worldId,r.${subject},r.restrictionUntil)`,
      );
    }
    await this.driver.executeQuery(
      "CREATE FULLTEXT INDEX WorldEdge_status_experience IF NOT EXISTS FOR ()-[r:status]-() ON EACH [r.stateStartOwner,r.stateStartAt,r.stateStartRefs,r.stateStartTerms,r.stateEndOwner,r.stateEndAt,r.stateEndRefs,r.stateEndTerms]",
    );
    for (const prefix of ["stateStart", "stateEnd"]) {
      for (const field of [`r.${prefix}At,r.id`, `r.${prefix}Request`]) {
        await this.driver.executeQuery(
          `CREATE INDEX IF NOT EXISTS FOR ()-[r:status]-() ON (r.${prefix}Owner,${field})`,
        );
      }
    }
    if (semanticConfig()) {
      await setupSemantic(this.driver);
      this.#maintainJudgmentEvidence = true;
    } else {
      // Configuration can resume with the same model revision. Keep an
      // initialized index up to date through writes while the encoder is off.
      const previous = await this.driver.executeQuery(
        "MATCH (c:WorldJudgmentExcerptCursor) WHERE c.kind STARTS WITH 'evidence-' RETURN c.kind LIMIT 1",
      );
      this.#maintainJudgmentEvidence = previous.records.length !== 0;
    }
    // 同名確認は索引を指定して引くので、作成中の索引を使わせない。
    await this.driver.executeQuery(
      "CREATE FULLTEXT INDEX WorldEdge_see_scoped_references IF NOT EXISTS FOR ()-[r:see]-() ON EACH [r.worldId,r.data]",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldGuard_observation_reference_pending IF NOT EXISTS FOR (g:WorldGuard) ON (g.observationReferencePending)",
    );
    await this.driver.executeQuery(
      "CREATE INDEX WorldGuard_observation_reference_pending_world IF NOT EXISTS FOR (g:WorldGuard) ON (g.worldId,g.observationReferencePending)",
    );
    await this.driver.executeQuery("CALL db.awaitIndexes(300)");
    await this.#replaceExperienceIndex();
    await this.#indexExperienceTargets();
    await this.#indexStateOrigins();
    // ADR-072: 物品を持つ関係は役割なしのhas。旧版が役割holdで記録した関係を書き換える。
    await this.driver.executeQuery(
      `MATCH ()-[r:has {role:'hold'}]->() SET r.role = null, r.data = replace(r.data, ',"role":"hold"', '')`,
    );
    await this.#retireSkillSummaries();
    const session = this.driver.session();
    try {
      for (;;) {
        const done = await session.executeWrite((tx) =>
          this.#backfillJudgmentIndex(tx, "holdings", undefined, "1"),
        );
        if (done) break;
      }
    } finally {
      await session.close();
    }
  }

  async #retireSkillSummaries() {
    const { records } = await this.driver.executeQuery(
      `MATCH (s:WorldNode)-[r:has {role:'summary'}]->(n:WorldNode)
       WHERE r.validTo IS NULL
       RETURN s.worldId AS worldId,s.id AS holder,n.id AS id,r.id AS edgeId`,
    );
    const session = this.driver.session();
    try {
      for (const row of records) {
        const { worldId, holder, id, edgeId } = row.toObject() as {
          worldId: string;
          holder: string;
          id: string;
          edgeId: string;
        };
        if (id !== summaryId(holder, "skill")) continue;
        await session.executeWrite(async (tx) => {
          await lock(tx, worldId, "inventory");
          const keys = [
            nodeKey(id),
            edgeKey(edgeId),
            relationKey(holder, "has", "out"),
            relationKey(id, "has", "in"),
          ].sort();
          for (const key of keys) await lock(tx, worldId, key);
          const found = await tx.run(
            `MATCH (s:WorldNode {worldId:$worldId,id:$holder})-[r:has {id:$edgeId}]->(n:WorldNode {worldId:$worldId,id:$id})
             WHERE r.validTo IS NULL
             RETURN r.data AS data,n.knownFrom AS knownFrom`,
            { worldId, holder, id, edgeId },
          );
          if (!found.records.length) return;
          const record = found.records[0]!;
          const edge = WorldEdge.parse(JSON.parse(record.get("data")));
          const until = Math.max(
            Date.now(),
            edge.period.from,
            Number(record.get("knownFrom")),
          );
          const data = JSON.stringify({
            ...edge,
            period: { ...edge.period, until },
          });
          await tx.run(
            `MATCH (s:WorldNode {worldId:$worldId,id:$holder})-[r:has {id:$edgeId}]->(n:WorldNode {worldId:$worldId,id:$id})
             SET s.skillSlots=coalesce(s.skillSlots,n.skillSlots,COUNT {
               (s)-[skill:has {role:'skill'}]->() WHERE skill.validTo IS NULL
             }), r.validTo=$until, r.data=$data, n.skillSummaryUntil=$until
             REMOVE n.skillSlots`,
            { worldId, holder, id, edgeId, until: int(until), data },
          );
          await tx.run(
            `UNWIND $keys AS key MATCH (g:WorldGuard {worldId:$worldId,key:key}) SET g.version=g.version+1`,
            { worldId, keys },
          );
        });
      }
    } finally {
      await session.close();
    }
  }

  // 既存の観測者を1回に1区切りだけ補完待ちへ登録する。未登録の観測者も、参照を読まれた時点で補完待ちになる。
  async #queueObservers(
    tx: ManagedTransaction,
    cursor: { cursorWorld: string; cursorKey: string },
    after: string,
    world: string,
  ) {
    const limit = 2048;
    if (!after)
      world =
        (
          await tx.run(
            `MATCH (g:WorldGuard) WHERE g.worldId>$world AND g.key IS NOT NULL
             RETURN g.worldId AS world ORDER BY g.worldId,g.key LIMIT 1`,
            { world },
          )
        ).records[0]?.get("world") ?? "";
    let last = "";
    if (world) {
      // 複合索引と同じ順序にし、世界の残りを読み切る前に止める。
      const { records } = await tx.run(
        `MATCH (g:WorldGuard {worldId:$world}) WHERE g.key>$after
         WITH g ORDER BY g.worldId,g.key LIMIT $limit
         FOREACH (_ IN CASE WHEN g.key ENDS WITH ':see:out' AND
           g.version<>coalesce(g.observationReferenceVersion,0) THEN [1] ELSE [] END |
           SET g.observationReferencePending=true)
         WITH max(g.key) AS last,count(*) AS size
         RETURN CASE WHEN size=$limit THEN last ELSE '' END AS last`,
        { world, after, limit: int(limit) },
      );
      last = records[0]!.get("last");
    }
    await tx.run(
      `MATCH (g:WorldGuard {worldId:$cursorWorld,key:$cursorKey})
       SET g.queueWorld=$world,g.queueAfter=$last,g.queued=$queued`,
      { ...cursor, world, last, queued: !world },
    );
  }

  async backfillObservationReferences() {
    const batchSize = 64;
    const referenceLimit = 128;
    const cursorWorld = "00000000-0000-0000-0000-000000000000";
    const cursorKey = "observation-reference-backfill";
    const cursor = { cursorWorld, cursorKey };
    const session = this.driver.session();
    try {
      const job = await session.executeWrite(async (tx) => {
        const version = await lock(tx, cursorWorld, cursorKey);
        const { records: saved } = await tx.run(
          `MATCH (g:WorldGuard {worldId:$cursorWorld,key:$cursorKey})
           RETURN g.world AS worldId,g.observers AS observers,g.versions AS versions,
                  g.after AS after,coalesce(g.offset,0) AS offset,
                  coalesce(g.queued,false) AS queued,
                  coalesce(g.queueWorld,'') AS queueWorld,coalesce(g.queueAfter,'') AS queueAfter`,
          cursor,
        );
        const active = saved[0]!;
        if (!active.get("queued"))
          await this.#queueObservers(
            tx,
            cursor,
            active.get("queueAfter"),
            active.get("queueWorld"),
          );
        if (active.get("worldId"))
          return {
            version,
            worldId: active.get("worldId") as string,
            observers: active.get("observers") as string[],
            versions: (active.get("versions") as unknown[]).map(Number),
            after: active.get("after") as string | null,
            offset: Number(active.get("offset")),
          };

        // 同じ世界の観測者をまとめ、走査開始前にそれぞれの版を固定する。
        const { records: pending } = await tx.run(
          `MATCH (g:WorldGuard {observationReferencePending:true})
           WHERE g.version>coalesce(g.observationReferenceVersion,0)
           WITH g.worldId AS worldId LIMIT 1
           CALL (worldId) {
             MATCH (g:WorldGuard {worldId:worldId,observationReferencePending:true})
             WHERE g.version>coalesce(g.observationReferenceVersion,0)
             WITH g LIMIT 64
             RETURN collect(split(g.key,':')[1]) AS observers,collect(g.version) AS versions
           }
           RETURN worldId,observers,versions`,
        );
        const row = pending[0];
        if (!row?.get("observers").length) return;
        const worldId = row.get("worldId") as string;
        const observers = row.get("observers") as string[];
        const versions = (row.get("versions") as unknown[]).map(Number);
        await tx.run(
          `MATCH (g:WorldGuard {worldId:$cursorWorld,key:$cursorKey})
           SET g.world=$worldId,g.observers=$observers,g.versions=$versions,g.version=g.version+1`,
          {
            ...cursor,
            worldId,
            observers,
            versions: versions.map((value) => int(value)),
          },
        );
        return {
          version: version + 1,
          worldId,
          observers,
          versions,
          after: null,
          offset: 0,
        };
      });
      if (!job) return;

      // 複合索引と同じ順序にし、本文を読む前に関係64件で止める。
      const records = await session.executeRead(
        async (tx) =>
          (
            await tx.run(
              `MATCH ()-[r:see]->() USING RANGE INDEX r:see(worldId,id)
           WHERE r.worldId=$worldId AND r.id>$after
           WITH r ORDER BY r.worldId,r.id LIMIT $limit
           RETURN r.id AS id,
                  CASE WHEN startNode(r).id IN $observers THEN r.data ELSE null END AS data`,
              {
                worldId: job.worldId,
                observers: job.observers,
                after: job.after ?? "",
                limit: int(batchSize),
              },
            )
          ).records,
      );
      let next = job.after;
      let offset = job.offset;
      let complete = records.length < batchSize;
      const references: ObservationReference[] = [];
      for (const row of records) {
        const data = row.get("data") as string | null;
        if (data === null) {
          next = row.get("id");
          continue;
        }
        const edge = WorldEdge.parse(JSON.parse(data));
        const targets = observationTargets(edge);
        const selected = targets.slice(
          offset,
          offset + referenceLimit - references.length,
        );
        references.push(
          ...selected.map((target) => ({ observer: edge.source, target })),
        );
        if (offset + selected.length < targets.length) {
          offset += selected.length;
          complete = false;
          break;
        }
        next = edge.id;
        offset = 0;
      }
      await session.executeWrite(async (tx) => {
        if ((await lock(tx, cursorWorld, cursorKey)) !== job.version) return;
        if (complete) {
          // 通常の観測確定と同じ順に版を押さえ、索引に反映された版だけを確定する。
          const members = job.observers.map((observer, i) => ({
            key: relationKey(observer, "see", "out"),
            revision: int(job.versions[i]!),
          }));
          await tx.run(
            `UNWIND $members AS member MATCH (g:WorldGuard {worldId:$worldId,key:member.key})
             WITH g,member ORDER BY g.key
             SET g._lock=true REMOVE g._lock
             WITH g, CASE
               WHEN coalesce(g.observationReferenceVersion,0)>=g.version THEN g.version
               WHEN g.observationReferenceTail[0]<=member.revision
                 AND g.observationReferenceTail[1]=g.version THEN g.version
               ELSE member.revision END AS complete
             SET g.observationReferenceVersion=complete,
                 g.observationReferencePending=CASE WHEN g.version>complete THEN true ELSE null END,
                 g.observationReferenceTail=CASE WHEN g.version>complete THEN g.observationReferenceTail ELSE null END`,
            { worldId: job.worldId, members },
          );
        }
        await indexObservationReferences(tx, job.worldId, references);
        if (complete)
          await tx.run(
            `MATCH (g:WorldGuard {worldId:$cursorWorld,key:$cursorKey})
             SET g.version=g.version+1
             REMOVE g.world,g.observers,g.versions,g.after,g.offset`,
            cursor,
          );
        else
          await tx.run(
            `MATCH (g:WorldGuard {worldId:$cursorWorld,key:$cursorKey})
             SET g.version=g.version+1,g.after=$next,g.offset=$offset`,
            { ...cursor, next, offset },
          );
      });
    } finally {
      await session.close();
    }
  }

  // Resume the one-time scan at the indexed (world, edge) key. Older closures
  // do not identify their author; only backfill the creation documented by its receipt.
  async #indexStateOrigins() {
    const cursorWorld = "00000000-0000-0000-0000-000000000000",
      key = "migration:state-experiences";
    const session = this.driver.session();
    try {
      for (;;) {
        const done = await session.executeWrite(async (tx) => {
          if ((await lock(tx, cursorWorld, key)) > 0) return true;
          const cursor = (
            await tx.run(
              "MATCH (g:WorldGuard {worldId:$cursorWorld,key:$key}) RETURN coalesce(g.world,'') AS world,coalesce(g.edge,'') AS edge",
              { cursorWorld, key },
            )
          ).records[0]!;
          let world = cursor.get("world") as string;
          const edge = cursor.get("edge") as string;
          if (!edge) {
            const next = await tx.run(
              "MATCH ()-[r:status]->() WHERE r.worldId>$world AND r.id IS NOT NULL RETURN r.worldId AS world ORDER BY r.worldId,r.id LIMIT 1",
              { world },
            );
            world = next.records[0]?.get("world") ?? "";
          }
          let last = "";
          if (world) {
            const page = await tx.run(
              `MATCH (s)-[r:status {worldId:$world}]->() WHERE r.id>$edge
              WITH r,s ORDER BY r.id LIMIT 128 RETURN r.id AS id,r.data AS data,s.data AS subject,r.stateStartOwner AS indexed ORDER BY id`,
              { world, edge },
            );
            last =
              page.records.length === 128 ? page.records.at(-1)!.get("id") : "";
            const pending = page.records.flatMap((row) => {
              const state = WorldEdge.parse(JSON.parse(row.get("data")));
              return state.stateOrigin && !row.get("indexed")
                ? [
                    {
                      id: state.id,
                      node: state.target,
                      request: state.stateOrigin.requestId,
                      actor: state.stateOrigin.actorId,
                      subject: JSON.parse(row.get("subject")) as WorldNode,
                    },
                  ]
                : [];
            });
            if (pending.length) {
              const receipts = await tx.run(
                "UNWIND $ids AS id MATCH(r:WorldReceipt {worldId:$world,commitId:id}) RETURN id,r.data AS data",
                { world, ids: [...new Set(pending.map((v) => v.request))] },
              );
              const byId = new Map(
                receipts.records.map((r) => [
                  r.get("id"),
                  JSON.parse(r.get("data")) as Receipt,
                ]),
              );
              const updates = pending.flatMap((v) => {
                const rec = byId.get(v.request);
                const state = rec?.changes.nodes.find((n) => n.id === v.node);
                if (
                  !rec ||
                  !state ||
                  representedStates(rec.changes).get(v.node) === v.actor
                )
                  return [];
                return [
                  {
                    id: v.id,
                    actor: v.actor,
                    fields: stateExperienceFields(
                      world,
                      v.actor,
                      rec.at,
                      v.subject,
                      state,
                      "stateStart",
                      v.request,
                    ),
                  },
                ];
              });
              if (updates.length)
                await tx.run(
                  `UNWIND $updates AS v MATCH ()-[r:status {worldId:$world,id:v.id}]->() SET r += v.fields
                   WITH DISTINCT v.actor AS actor ORDER BY actor
                   MERGE (g:WorldGuard {worldId:$world,key:'state-experiences:'+actor}) SET g.version=coalesce(g.version,0)+1`,
                  { world, updates },
                );
            }
          }
          await tx.run(
            "MATCH(g:WorldGuard {worldId:$cursorWorld,key:$key}) SET g.world=$world,g.edge=$last,g.version=$version",
            { cursorWorld, key, world, last, version: world ? 0 : 1 },
          );
          return !world;
        });
        if (done) return;
      }
    } finally {
      await session.close();
    }
  }
  async #indexExperienceTargets() {
    const worldId = "00000000-0000-0000-0000-000000000000";
    const key = "migration:experience-targets";
    const session = this.driver.session();
    try {
      for (;;) {
        const finished = await session.executeWrite(async (tx) => {
          if ((await lock(tx, worldId, key)) > 0) return true;
          const { records } = await tx.run(
            `MATCH (actor)-[r:happen]->(event)
             WHERE r.experienceOwner IS NOT NULL AND r.experienceRefs IS NULL
             WITH actor,r,event LIMIT 128
             OPTIONAL MATCH (event)-[:effect]->(target)
             WHERE target <> actor
             WITH r,collect(DISTINCT 'id'+replace(toLower(target.id),'-','')) AS refs
             SET r.experienceRefs=reduce(s='', ref IN refs | s+' '+ref)
             RETURN count(r) AS updated`,
          );
          if (Number(records[0]?.get("updated")) >= 128) return false;
          await tx.run(
            "MATCH (g:WorldGuard {worldId:$worldId,key:$key}) SET g.version=1",
            { worldId, key },
          );
          return true;
        });
        if (finished) return;
      }
    } finally {
      await session.close();
    }
  }

  async #replaceExperienceIndex() {
    const { records } = await this.driver.executeQuery(
      "SHOW INDEXES YIELD name WHERE name='WorldEdge_happen_experience_key' RETURN name",
    );
    if (!records.length) return;
    const session = this.driver.session();
    try {
      for (;;) {
        const count = await session.executeWrite(async (tx) => {
          const { records } = await tx.run(
            `MATCH (actor)-[r:happen]->(event)
             WHERE r.experienceKey IS NOT NULL
             RETURN r.worldId AS world,r.id AS id,actor.id AS actor,r.validFrom AS at,event.data AS event LIMIT 128`,
          );
          if (records.length)
            await tx.run(
              `UNWIND $rows AS row MATCH ()-[r:happen {worldId:row.world,id:row.id}]->()
               SET r += row.fields REMOVE r.experienceKey`,
              {
                rows: records.map((row) => ({
                  world: row.get("world"),
                  id: row.get("id"),
                  fields: experienceIndexFields(
                    row.get("world"),
                    row.get("actor"),
                    Number(row.get("at")),
                    WorldNode.parse(JSON.parse(row.get("event"))).text,
                  ),
                })),
              },
            );
          return records.length;
        });
        if (count < 128) break;
      }
    } finally {
      await session.close();
    }
    await this.driver.executeQuery(
      "DROP INDEX WorldEdge_happen_experience_key IF EXISTS",
    );
  }

  // 旧記録は順序つきID索引から一定件数ずつ進め、同じ更新で位置と登録結果を保存する。
  async #backfillJudgmentIndex(
    tx: ManagedTransaction,
    kind: "experience" | "state-experience" | "holdings" | EvidenceCursor,
    scope: string | undefined,
    revision: string,
  ) {
    const key = [kind, scope].filter(Boolean).join(":");
    const cursor = (
      await tx.run(
        `MERGE (cursor:WorldJudgmentExcerptCursor {kind:$key})
         ON CREATE SET cursor.lastWorldId=$scope,cursor.id='',cursor.done=false
         SET cursor.lock=true REMOVE cursor.lock
         FOREACH (_ IN CASE WHEN coalesce(cursor.revision,'')<>$revision THEN [1] ELSE [] END |
           SET cursor.revision=$revision,cursor.lastWorldId=$scope,cursor.id='',cursor.done=false)
         RETURN cursor.lastWorldId AS worldId,cursor.id AS id,cursor.done AS done`,
        { key, scope: scope ?? "", revision },
      )
    ).records[0]!;
    if (cursor.get("done")) return true;
    const worldId: string = cursor.get("worldId");
    const id: string = cursor.get("id");
    const evidence = evidenceKinds.find((edge) => kind === `evidence-${edge}`);
    const holdings = kind === "holdings";
    const edge =
      evidence ??
      (holdings ? "has" : kind === "experience" ? "happen" : "status");
    const eligible = evidence
      ? `${judgmentEdgeFilter(evidence, "v")} AND (v.validTo IS NULL OR v.validTo>$now)
         AND coalesce(v.judgmentSemanticRevision,'')<>$revision
         AND (v.judgmentSemanticDue IS NULL OR v.judgmentSemanticThrough IS NULL)`
      : `${edge === "happen" ? "v.experienceOwner IS NOT NULL" : "(v.stateStartOwner IS NOT NULL OR v.stateEndOwner IS NOT NULL)"} AND coalesce(v.semanticRevision,'')<>$revision AND v.semanticDue IS NULL`;
    const enqueue = evidence
      ? `SET v.judgmentSemanticDue=0,v.judgmentSemanticAnchor=startNode(v).id,
             v.judgmentSemanticThrough=coalesce(v.validTo,${judgmentOpenEnd})
         REMOVE v.judgmentSemanticClaim`
      : "SET v.semanticDue=0";
    const page = async (same: boolean, limit: number) =>
      (
        await tx.run(
          `MATCH ()-[v:${edge}]->() USING INDEX v:${edge}(worldId,id)
         WHERE ${same ? "v.worldId=$worldId AND v.id>$id" : "v.worldId>$worldId AND v.id IS NOT NULL"}
         WITH v ORDER BY v.worldId,v.id LIMIT $limit
         ${holdings ? "" : `FOREACH (_ IN CASE WHEN ${eligible} THEN [1] ELSE [] END | ${enqueue})`}
         RETURN v.worldId AS worldId,v.id AS id ORDER BY worldId,id`,
          {
            worldId,
            id,
            limit: int(limit),
            revision,
            now: Date.now(),
          },
        )
      ).records;
    const limit = 64;
    const rows = worldId ? await page(true, limit) : [];
    if (!scope && rows.length < limit)
      rows.push(...(await page(false, limit - rows.length)));
    if (holdings && rows.length)
      await indexHoldings(
        tx,
        rows.map((row) => ({ worldId: row.get("worldId"), id: row.get("id") })),
        true,
      );
    const last = rows.at(-1);
    await tx.run(
      `MATCH (cursor:WorldJudgmentExcerptCursor {kind:$key})
       SET cursor.lastWorldId=$worldId,cursor.id=$id,cursor.done=$done`,
      {
        key,
        worldId: last?.get("worldId") ?? worldId,
        id: last?.get("id") ?? id,
        done: rows.length < limit,
      },
    );
    return rows.length < limit;
  }

  async indexJudgmentExperience(worldId?: string) {
    const config = semanticConfig();
    if (!config) return;
    const session = this.driver.session();
    try {
      await session.executeWrite(async (tx) => {
        for (const kind of ["experience", "state-experience"] as const)
          await this.#backfillJudgmentIndex(tx, kind, worldId, config.revision);
      });
    } finally {
      await session.close();
    }
    for (const kind of ["happen", "status"] as const)
      await indexSemanticExperience(this.driver, config, worldId, kind);
  }

  async indexScopedJudgmentEdges(worldId?: string) {
    const config = scopedSemanticConfig();
    if (!config) return;
    const session = this.driver.session();
    try {
      await session.executeWrite(async (tx) => {
        for (const kind of evidenceKinds)
          await this.#backfillJudgmentIndex(
            tx,
            `evidence-${kind}`,
            worldId,
            config.revision,
          );
      });
    } finally {
      await session.close();
    }
    for (const kind of evidenceKinds)
      await indexSemanticJudgmentEdge(this.driver, config, kind, worldId);
  }

  context(
    worldId: string,
    dependencies: readonly Dependency[] = [],
    timeout?: number,
  ) {
    const scope = this.#drafts.getStore();
    return new WorldContext(
      this.driver,
      worldId,
      dependencies,
      scope?.worldId === worldId ? scope.drafts : [],
      this.inventoryActors,
      timeout,
    );
  }

  async configureInventory(
    worldId: string,
    enabled?: boolean,
    limits?: { [K in keyof InventoryLimits]?: number | undefined },
  ) {
    return this.context(worldId).inventoryRead(async (tx, state) => {
      const next = {
        skillSlots: limits?.skillSlots ?? state.limits.skillSlots,
        carrySlots: limits?.carrySlots ?? state.limits.carrySlots,
        storageSlots: limits?.storageSlots ?? state.limits.storageSlots,
        bundleSlots: limits?.bundleSlots ?? state.limits.bundleSlots,
        unitsPerSlot: limits?.unitsPerSlot ?? state.limits.unitsPerSlot,
        attachSlots: limits?.attachSlots ?? state.limits.attachSlots,
        attachCarrySlots:
          limits?.attachCarrySlots ?? state.limits.attachCarrySlots,
      };
      const active = enabled ?? state.enabled;
      const changed =
        active !== state.enabled ||
        (Object.keys(next) as (keyof InventoryLimits)[]).some(
          (key) => next[key] !== state.limits[key],
        );
      if (!changed && !limits) return state;
      await tx.run(
        `MATCH (g:WorldGuard {worldId:$worldId,key:'inventory'})
         SET g.inventoryEnabled=$enabled, g.inventoryCarrySlots=$carrySlots,
          g.inventoryStorageSlots=$storageSlots, g.inventoryUnitsPerSlot=$unitsPerSlot,
          g.inventoryBundleSlots=$bundleSlots,g.skillSlots=$skillSlots,
          g.inventoryAttachSlots=$attachSlots,g.inventoryAttachCarrySlots=$attachCarrySlots,
          g.version=g.version+$versionIncrease`,
        {
          worldId,
          enabled: active,
          ...next,
          versionIncrease: int(changed ? 1 : 0),
        },
      );
      return initializeInventory(tx, worldId);
    });
  }

  /** 管理者による一度の移行。候補の抽出は通常のプレイ・起動から呼び出さない。 */
  async protectExistingPlaces(
    worldId: string,
    actors: readonly string[],
    reviewed: { fixed: readonly string[]; movable: readonly string[] },
    apply = false,
  ) {
    const session = this.driver.session();
    const classify = async (tx: ManagedTransaction) => {
      const raw = await tx.run(
        `MATCH (p:WorldNode {worldId:$worldId,kind:'existence'})-[r:status {role:'content'}]->(s:WorldNode {kind:'script'})
         WHERE r.validTo IS NULL AND r.data CONTAINS '"text":"route"'
         WITH s, collect(r.data) AS contents
         OPTIONAL MATCH (s)-[a:status {role:'about'}]->(:WorldNode)
         WHERE a.validTo IS NULL
         RETURN contents, collect(a.data) AS about`,
        { worldId },
      );
      const endpoints = routeEndpoints(
        raw.records.flatMap((r) =>
          [...r.get("contents"), ...r.get("about")].map((data) =>
            WorldEdge.parse(JSON.parse(data)),
          ),
        ),
      );
      const movable = new Set(reviewed.movable);
      const fixed = new Set(reviewed.fixed);
      if (reviewed.fixed.some((id) => movable.has(id)))
        throw new Error("固定と移動可の判定が重複しています");
      const controlled = new Set(actors);
      let automatic = 0,
        ambiguous = 0;
      const ids = [...new Set([...endpoints, ...fixed, ...movable])].sort();
      // プレイヤーの確定と同じ順で印をロックしてから、現在の所持先を照合する。
      if (apply) for (const id of ids) await lock(tx, worldId, placeKey(id));
      const rows = await tx.run(
        `UNWIND $ids AS id OPTIONAL MATCH (n:WorldNode {worldId:$worldId,id:id,kind:'existence'})
         RETURN id,n.id IS NOT NULL AS found,coalesce(n.fixedPlace,false) AS fixed,
           EXISTS { MATCH (:WorldNode {kind:'existence'})-[h:has]->(n) WHERE h.role IS NULL AND h.validTo IS NULL } AS held`,
        { worldId, ids },
      );
      const mark = [];
      for (const r of rows.records) {
        const id: string = r.get("id");
        if (!r.get("found"))
          throw new Error(`判定対象が世界にありません: ${id}`);
        if (movable.has(id)) {
          if (r.get("fixed"))
            throw new Error(`固定済みの場所が移動可に指定されています: ${id}`);
          continue;
        }
        if (!fixed.has(id)) {
          if (controlled.has(id) || r.get("held")) {
            ambiguous++;
            continue;
          }
          automatic++;
        }
        if (!r.get("fixed")) mark.push(id);
      }
      const added = mark.length;
      if (apply && added)
        await tx.run(
          `UNWIND $mark AS id MATCH (n:WorldNode {worldId:$worldId,id:id}),
         (g:WorldGuard {worldId:$worldId,key:'fixed-place:'+id})
         SET n.fixedPlace=true,g.version=g.version+1`,
          { worldId, mark },
        );
      return {
        automatic,
        ambiguous,
        reviewedFixed: fixed.size,
        reviewedMovable: movable.size,
        added,
        applied: apply,
      };
    };
    try {
      return await (apply
        ? session.executeWrite(classify)
        : session.executeRead(classify));
    } finally {
      await session.close();
    }
  }

  withDrafts<T>(
    worldId: string,
    drafts: readonly { at: number; changes: Change }[],
    work: () => Promise<T>,
  ) {
    return this.#drafts.run({ worldId, drafts }, work);
  }

  // 自分の観測か解釈を持つ存在。見聞きし判断する主体を、種別の登録なしに関係から導く。
  async observers(worldId: string): Promise<WorldNode[]> {
    const result = await this.driver.executeQuery(
      `MATCH (n:WorldNode {worldId:$worldId,kind:'existence'})
       WHERE EXISTS { (n)-[r:see|interpret]->() WHERE r.worldId=$worldId }
       RETURN n.data AS data`,
      { worldId },
    );
    return result.records.map((row) =>
      WorldNode.parse(JSON.parse(row.get("data"))),
    );
  }

  async claim(worldId: string, runId: string): Promise<Lease> {
    z.uuid().parse(worldId);
    z.uuid().parse(runId);
    const result = await this.driver.executeQuery(
      `MERGE (r:WorldRun {worldId: $worldId, runId: $runId})
      ON CREATE SET r.generation = 0 SET r.generation = r.generation + 1 RETURN r.generation AS generation`,
      { worldId, runId },
    );
    return {
      worldId,
      runId,
      generation: Number(result.records[0]!.get("generation")),
    };
  }

  async receipt(
    worldId: string,
    commitId: string,
  ): Promise<Receipt | undefined> {
    return (await this.receipts(worldId, [commitId]))[0];
  }

  /**
   * failed を渡すと、読めない控えと、本文の commitId が取得元のキーと違う控えを、1件ずつ渡して結果から除く。
   * 渡さなければ、読めない控えが1件でもあれば失敗する。問い合わせの失敗は、どちらでも投げる。
   */
  async receipts(
    worldId: string,
    commitIds: string[],
    config: QueryConfig = {},
    failed?: (commitId: string, error: unknown) => void,
  ): Promise<Receipt[]> {
    const { records } = await this.driver.executeQuery(
      "UNWIND $commitIds AS commitId MATCH (r:WorldReceipt {worldId: $worldId, commitId: commitId}) RETURN commitId, r.data AS data",
      { worldId, commitIds },
      config,
    );
    if (!failed)
      return records.map((r) => JSON.parse(r.get("data")) as Receipt);
    return records.flatMap((r) => {
      const commitId = r.get("commitId") as string;
      try {
        const receipt = JSON.parse(r.get("data")) as Receipt | null;
        if (receipt?.commitId !== commitId)
          throw new Error("確定の控えの本文が、取得元のキーと一致しません");
        return [receipt];
      } catch (error) {
        failed(commitId, error);
        return [];
      }
    });
  }

  /** 取り置きのIDごとの個数。 */
  async holds(worldId: string, ids: string[], config: QueryConfig = {}) {
    const held = await this.heldItems(worldId, ids, config);
    return new Map(held.map(({ id, count }) => [id, count]));
  }

  /** 取り置きの品と個数。解いたか、ない取り置きは含めない。品の記録がなければ null。 */
  async heldItems(worldId: string, ids: string[], config: QueryConfig = {}) {
    const { records } = await this.driver.executeQuery(
      "UNWIND $ids AS id MATCH (r:WorldItemReservation {worldId:$worldId,id:id}) RETURN r.id AS id,r.itemId AS itemId,toFloat(r.quantity) AS count",
      { worldId, ids },
      config,
    );
    return records.map(
      (r) =>
        r.toObject() as { id: string; itemId: string | null; count: number },
    );
  }

  /**
   * version を渡した品は、その版の改訂前の記録。source を渡した品は、改訂と関係の変更で進む版がその値のままの、今の記録。
   * どちらも見つからない品は含めない。
   */
  async itemsBefore(
    worldId: string,
    entries: {
      id: string;
      version: number | null;
      source: number | null;
    }[],
    config: QueryConfig = {},
  ) {
    return (await this.itemVersions(worldId, entries, config)).before;
  }

  /** 現在のデータや所持先は、確定直後の版と一致する場合だけ返す。 */
  async itemVersions(
    worldId: string,
    entries: {
      id: string;
      version: number | null;
      source: number | null;
      holderSource?: number;
    }[],
    config: QueryConfig,
  ) {
    const { records } = await this.driver.executeQuery(
      `UNWIND $entries AS e
       OPTIONAL MATCH (r:WorldRevision {worldId:$worldId,nodeId:e.id,version:e.version})
       OPTIONAL MATCH (n:WorldNode {worldId:$worldId,id:e.id})
       WHERE e.source IS NOT NULL OR e.holderSource IS NOT NULL
       WITH e,r.data AS prior,n.data AS current,n.inventoryHolder AS holder
       OPTIONAL MATCH (g:WorldGuard {worldId:$worldId,key:'source:'+e.id})
       WHERE e.source IS NOT NULL OR e.holderSource IS NOT NULL
       RETURN e.id AS id,
         CASE WHEN e.source IS NULL THEN prior WHEN g.version=e.source THEN coalesce(prior,current) END AS data,
         CASE WHEN g.version=e.holderSource THEN holder END AS holder`,
      { worldId, entries },
      config,
    );
    const before = new Map<string, Extract<WorldNode, { kind: "existence" }>>();
    const holders = new Map<string, string>();
    for (const row of records) {
      const data = row.get("data");
      if (data) {
        const node = WorldNode.parse(JSON.parse(data));
        if (node.kind === "existence") before.set(node.id, node);
      }
      // 所持先の索引は、所持関係の変更と同じ取引で更新する。
      const holder = row.get("holder");
      if (holder) holders.set(row.get("id"), holder);
    }
    return { before, holders };
  }

  /** 取り置き1件の品と個数が、指定したものと合うか。取り置きがなければ undefined。 */
  async holdMatches(
    worldId: string,
    hold: { id: string; itemId: string; count: number },
  ) {
    const { records } = await this.driver.executeQuery(
      "MATCH (r:WorldItemReservation {worldId:$worldId,id:$id}) RETURN r.itemId=$itemId AND r.quantity=$count AS matches",
      { worldId, ...hold },
    );
    return records[0] && records[0].get("matches") === true;
  }

  /** 報酬の支払いの記録。確定の控えの内部の属性で、控えの一覧には出ない。記録を始める前の支払いにはない。 */
  async rewardPaid(
    worldId: string,
    by: { escrowId: string } | { commitId: string },
  ) {
    const { records } = await this.driver.executeQuery(
      "escrowId" in by
        ? "MATCH (r:WorldRewardPayment {worldId:$worldId,rewardEscrow:$escrowId}) RETURN r.rewardPaid AS paid"
        : "MATCH (r:WorldReceipt {worldId:$worldId,commitId:$commitId}) WHERE r:WorldRewardPayment RETURN r.rewardPaid AS paid",
      { worldId, ...by },
    );
    return records[0] && (JSON.parse(records[0].get("paid")) as RewardPaid);
  }

  // 確定したかだけを確かめ、内容を読まない。
  async receiptIds(
    worldId: string,
    commitIds: string[],
    config: QueryConfig = {},
  ) {
    const { records } = await this.driver.executeQuery(
      "UNWIND $commitIds AS commitId MATCH (r:WorldReceipt {worldId: $worldId, commitId: commitId}) RETURN r.commitId AS id",
      { worldId, commitIds },
      config,
    );
    return records.map((row) => row.get("id") as string);
  }

  /** 終わったものを含む関係を、IDでまとめて読む。 */
  async edges(worldId: string, ids: string[], config: QueryConfig = {}) {
    const { records } = await this.driver.executeQuery(
      edgesById,
      { worldId, ids },
      config,
    );
    return new Map(
      records.map((r) => {
        const edge = WorldEdge.parse(JSON.parse(r.get("data")));
        return [edge.id, edge];
      }),
    );
  }

  // 取消と確定は同じ要求のロックで順序を決める。undefined は未確定、null は取消を示す。
  async creationResolution(worldId: string, commitId: string, cancel: boolean) {
    const session = this.driver.session();
    try {
      return await session.executeWrite(async (tx) => {
        await lock(tx, worldId, `commit:${commitId}`);
        const params = { worldId, commitId };
        const receipt = (
          await tx.run(
            "MATCH (r:WorldReceipt {worldId:$worldId,commitId:$commitId}) RETURN r.data AS data",
            params,
          )
        ).records[0];
        if (receipt) return JSON.parse(receipt.get("data")) as Receipt;
        const run = await tx.run(
          cancel
            ? "MERGE (r:WorldRun {worldId:$worldId,runId:$commitId}) ON CREATE SET r.generation=0 SET r.cancelled=true RETURN r.cancelled AS cancelled"
            : "MATCH (r:WorldRun {worldId:$worldId,runId:$commitId}) RETURN r.cancelled AS cancelled",
          params,
        );
        return run.records[0]?.get("cancelled") === true ? null : undefined;
      });
    } finally {
      await session.close();
    }
  }

  async pendingReceipts(worldId: string): Promise<Receipt[]> {
    const key = "delivery:initialized";
    const initialized = await this.driver.executeQuery(
      "MATCH(g:WorldGuard {worldId:$worldId,key:$key}) RETURN g.version AS version",
      { worldId, key },
    );
    if (!initialized.records.length) {
      const session = this.driver.session();
      try {
        await session.executeWrite(async (tx) => {
          if ((await lock(tx, worldId, key)) !== 0) return;
          await tx.run(
            "MATCH(r:WorldReceipt {worldId:$worldId}) WHERE r.pendingDelivery IS NULL SET r.pendingDelivery=true",
            { worldId },
          );
          await tx.run(
            "MATCH(g:WorldGuard {worldId:$worldId,key:$key}) SET g.version=1",
            { worldId, key },
          );
        });
      } finally {
        await session.close();
      }
    }
    const result = await this.driver.executeQuery(
      "MATCH(r:WorldReceipt {worldId:$worldId,pendingDelivery:true}) RETURN r.data AS data ORDER BY r.commitId LIMIT 50",
      { worldId },
    );
    return result.records.map((r) => JSON.parse(r.get("data")) as Receipt);
  }

  async ackReceipt(worldId: string, commitId: string) {
    await this.driver.executeQuery(
      "MATCH(r:WorldReceipt {worldId:$worldId,commitId:$commitId}) SET r.pendingDelivery=false",
      { worldId, commitId },
    );
  }

  // 成立の条件がそろった予約（ADR-144）。印は予約を終えるときに消す。
  // at は読む順で、新しい順に読む。確定を断られた予約の印は負の値にし、ほかの印の後に断られた順で並べる（#1746）。
  // 条件がそろった時刻は、そのとき readyAt に移す。
  async readyReservations(id?: string, config: QueryConfig = {}) {
    return (await this.readyReservationMarks(id, config)).map(
      (mark) => mark.id,
    );
  }
  async readyReservationMarks(id?: string, config: QueryConfig = {}) {
    const { records } = await this.driver.executeQuery(
      `MATCH (m:WorldReservationReady) WHERE ${id ? "m.id=$id" : "m.at IS NOT NULL"} RETURN m.id AS id,coalesce(m.readyAt,m.at) AS at ORDER BY m.at DESC LIMIT 200`,
      { id: id ?? null },
      config,
    );
    return records.map((row) => ({
      id: row.get("id") as string,
      at: Number(row.get("at")),
    }));
  }

  async deferReservationReady(id: string, at: number) {
    await this.driver.executeQuery(
      "MATCH (m:WorldReservationReady {id:$id}) SET m.readyAt=coalesce(m.readyAt,m.at),m.at=-$at",
      { id, at },
    );
  }

  async clearReservationReady(id: string) {
    await this.driver.executeQuery(
      "MATCH (m:WorldReservationReady {id:$id}) DELETE m",
      { id },
    );
  }

  async #conditionEnds(
    tx: ManagedTransaction,
    worldId: string,
    at: number,
    changes: Change,
    ended: WorldEdge[],
    dependencies: Dependency[],
  ) {
    const endedIds = new Set(changes.endEdges);
    const added = new Map(changes.edges.map((edge) => [edge.id, edge]));
    const guards = new Map<string, Promise<number>>();
    const guard = async (key: string) => {
      if (!guards.has(key)) {
        guards.set(key, version(tx, worldId, key));
        dependencies.push({ key, version: await guards.get(key)! });
      } else await guards.get(key);
    };
    const guardAll = async (keys: string[]) => {
      const unseen = [...new Set(keys)].filter((key) => !guards.has(key));
      if (!unseen.length) return;
      const { records } = await tx.run(
        `UNWIND $keys AS key
         OPTIONAL MATCH (g:WorldGuard {worldId:$worldId,key:key})
         RETURN key,coalesce(g.version,0) AS version`,
        { worldId, keys: unseen },
      );
      for (const row of records) {
        const key = row.get("key") as string;
        const revision = Number(row.get("version"));
        guards.set(key, Promise.resolve(revision));
        dependencies.push({ key, version: revision });
      }
    };
    const active = (edge: WorldEdge) =>
      !endedIds.has(edge.id) &&
      edge.period.from <= at &&
      at < (edge.period.until ?? Infinity);
    const readEdge = async (id: string) => {
      if (added.has(id)) return added.get(id);
      await guard(edgeKey(id));
      const { records } = await tx.run(edgeById, { worldId, id });
      return records[0] && WorldEdge.parse(JSON.parse(records[0].get("data")));
    };
    const relations = async (
      id: string,
      kind: RelationKind,
      direction: Direction,
      role?: WorldEdge["role"] | null,
      text?: string,
      opposite?: string,
      first = false,
      named?: string,
    ) => {
      await guard(relationKey(id, kind, direction));
      const other = (edge: WorldEdge) =>
        direction === "out" ? edge.target : edge.source;
      // 接続先の呼称・本文は、この確定で作る・改めるノードを先に読む。
      const isNamed = async (edge: WorldEdge, stored?: string) => {
        const node =
          [...changes.revisions, ...changes.nodes].find(
            (node) => node.id === other(edge),
          ) ??
          WorldNode.parse(
            JSON.parse(
              stored ??
                (
                  await tx.run(
                    "MATCH (m:WorldNode {worldId:$worldId,id:$id}) RETURN m.data AS data",
                    { worldId, id: other(edge) },
                  )
                ).records[0]!.get("data"),
            ),
          );
        return node.text.includes(named!);
      };
      let staged = [...added.values()].filter(
        (edge) =>
          edge.kind === kind &&
          (direction === "out" ? edge.source : edge.target) === id &&
          (opposite === undefined ||
            (direction === "out" ? edge.target : edge.source) === opposite) &&
          (role === undefined || (edge.role ?? null) === role) &&
          (text === undefined || edge.text === text) &&
          active(edge),
      );
      if (named !== undefined) {
        const kept: WorldEdge[] = [];
        for (const edge of staged) if (await isNamed(edge)) kept.push(edge);
        staged = kept;
      }
      if (first && staged.length) return [staged[0]!];
      const endpoint =
        opposite === undefined
          ? "(m)"
          : "(m:WorldNode {worldId:$worldId,id:$opposite})";
      const pattern =
        direction === "out"
          ? `(n)-[r:${kind}]->${endpoint}`
          : `(n)<-[r:${kind}]-${endpoint}`;
      const { records } = await tx.run(
        `MATCH (n:WorldNode {worldId:$worldId,id:$id})
         MATCH ${pattern} WHERE r.worldId=$worldId
           AND r.validFrom<=$at AND (r.validTo IS NULL OR $at<r.validTo)
           AND NOT r.id IN $ended
           AND ($anyRole OR r.role=$role OR (r.role IS NULL AND $role IS NULL))
           AND ($marker IS NULL OR r.data CONTAINS $marker)
           AND ($named IS NULL OR m.data CONTAINS $named)
         RETURN r.data AS data, m.data AS other${first && named === undefined ? " LIMIT 1" : ""}`,
        {
          worldId,
          at,
          id,
          opposite: opposite ?? null,
          ended: [...endedIds],
          anyRole: role === undefined,
          role: role ?? null,
          marker: text === undefined ? null : `"text":${JSON.stringify(text)}`,
          // 保存したJSONの中の文字列として粗く絞り、下で呼称・本文だけを照合する。
          named:
            named === undefined ? null : JSON.stringify(named).slice(1, -1),
        },
      );
      const stored: WorldEdge[] = [];
      for (const row of records) {
        const edge = WorldEdge.parse(JSON.parse(row.get("data")));
        if (named === undefined || (await isNamed(edge, row.get("other"))))
          stored.push(edge);
      }
      return [...stored, ...staged];
    };
    const instantLocation = async (actor: string) => {
      const edge = await readEdge(instantPlaceEdge(actor));
      return edge?.kind === "effect" && edge.text === "instant-place"
        ? edge
        : undefined;
    };
    const reader = {
      activeEdge: async (id: string) => {
        const edge = await readEdge(id);
        return edge && active(edge) ? edge : undefined;
      },
      hasActiveRelation: async (
        id: string,
        kind: RelationKind,
        direction: Direction,
        role: WorldEdge["role"] | null,
        text: string | undefined,
        opposite: string | undefined,
        named: string | undefined,
      ) =>
        (
          await relations(
            id,
            kind,
            direction,
            role,
            text,
            opposite,
            true,
            named,
          )
        ).length > 0,
      directPlace: async (actor: string) => {
        const instant = await instantLocation(actor);
        if (instant && active(instant)) return instant.target;
        await guard(relationKey(actor, "status", "out"));
        const before = (await recordedLocations(tx, worldId, [actor], at)).get(
          actor,
        );
        const newLocations = changes.edges.filter(
          (edge) =>
            edge.kind === "status" &&
            edge.role === "content" &&
            edge.text === "location" &&
            edge.source === actor &&
            edge.period.from <= at,
        );
        const latest = Math.max(
          before?.latest ?? -1,
          ...newLocations.map((edge) => edge.period.from),
        );
        const places = new Set<string | undefined>();
        for (const location of [
          ...(before?.active ?? []),
          ...newLocations,
        ].filter((edge) => edge.period.from === latest && active(edge))) {
          const direct = await relations(
            location.target,
            "status",
            "out",
            "about",
            "direct-place",
          );
          places.add(direct.length === 1 ? direct[0]!.target : undefined);
        }
        if (instant && !places.size) return null;
        return places.size === 1 ? [...places][0] : undefined;
      },
    };
    type Condition = Extract<WorldNode, { kind: "condition" }>;
    const fresh = changes.nodes.filter(
      (node): node is Condition => node.kind === "condition",
    );
    const states = new Set<string>();
    const newConditions = new Map(fresh.map((node) => [node.id, node]));
    const pending = new Map(newConditions);
    for (const condition of fresh) {
      // 予約の成立の条件は、状態を持たず、期限まで関係の変化を待つ（ADR-144）。
      const state = condition.reservationId
        ? undefined
        : added.get(condition.stateId!);
      if (
        !condition.reservationId &&
        (!state ||
          state.kind !== "status" ||
          state.role !== "content" ||
          state.text === "location" ||
          isRespawnHome(state) ||
          isPlaceSeriesMembership(state) ||
          isProtectedStatus(state) ||
          !active(state) ||
          states.has(state.id))
      )
        throw new UnresolvedCondition(
          "継続条件には新しい状態を一件指定してください",
        );
      if (state) states.add(state.id);
      const { edgeIds, nodeIds } = conditionAnchors(condition.expression);
      for (const id of edgeIds) {
        const fact = await readEdge(id);
        if (!fact) throw new UnresolvedCondition("条件の関係が見つかりません");
        nodeIds.push(fact.source, fact.target);
      }
      const require = (source: string, target: string) => {
        const edge: WorldEdge = {
          id: derivedId(`required:${source}:${target}`),
          kind: "required",
          source,
          target,
          period: state ? state.period : { from: at, until: condition.until },
        };
        added.set(edge.id, edge);
        changes.edges.push(edge);
      };
      if (state) require(state.target, condition.id);
      const anchors = new Set<string>();
      for (const id of new Set(nodeIds))
        anchors.add((await instantLocation(id))?.source ?? id);
      for (const anchor of anchors) require(condition.id, anchor);
    }
    const changed = new Set(changes.revisions.map((node) => node.id));
    const markLocation = async (actor: string) => {
      changed.add(actor);
      // 昇格前の継続条件は、個体の出現イベントを起点に再評価する。
      const instant = await instantLocation(actor);
      if (instant) changed.add(instant.source);
    };
    const mark = async (edge: WorldEdge) => {
      if (edge.kind === "required") return;
      changed.add(edge.source);
      changed.add(edge.target);
      if (
        edge.kind === "status" &&
        edge.role === "content" &&
        edge.text === "location"
      )
        await markLocation(edge.source);
      if (
        edge.kind === "status" &&
        edge.role === "about" &&
        edge.text === "direct-place"
      )
        for (const owner of await relations(
          edge.source,
          "status",
          "in",
          "content",
          "location",
        ))
          await markLocation(owner.source);
    };
    for (const edge of [...changes.edges, ...ended]) await mark(edge);
    const close = (edge: WorldEdge) => {
      endedIds.add(edge.id);
      ended.push(edge);
      changes.endEdges.push(edge.id);
    };
    while (changed.size || pending.size) {
      if (changed.size) {
        const owners = ended
          .filter(
            (edge) =>
              edge.kind === "status" &&
              edge.role === "content" &&
              changed.has(edge.target),
          )
          .map((edge) => edge.target);
        await guardAll([
          ...[...changed].map((id) => relationKey(id, "required", "in")),
          ...owners.map((id) => relationKey(id, "required", "out")),
        ]);
        const { records } = await tx.run(
          `UNWIND $anchors AS id
           MATCH (s:WorldNode)-[r:required]->(t:WorldNode)
           USING INDEX r:required(worldId,requiredSubject,requiredUntil)
           WHERE r.worldId=$worldId AND r.requiredSubject=id AND r.requiredUntil>$at
             AND r.validFrom<=$at AND NOT r.id IN $ended
             AND (s.kind='condition' OR id IN $owners)
           WITH CASE WHEN s.kind='condition' THEN s ELSE t END AS condition
           RETURN DISTINCT condition.data AS data`,
          { worldId, at, anchors: [...changed], owners, ended: [...endedIds] },
        );
        for (const row of records) {
          const node = WorldNode.parse(JSON.parse(row.get("data")));
          if (node.kind === "condition") pending.set(node.id, node);
        }
        for (const edge of added.values()) {
          if (edge.kind !== "required" || !changed.has(edge.target)) continue;
          const condition = newConditions.get(edge.source);
          if (condition) pending.set(condition.id, condition);
        }
      }
      changed.clear();
      for (const [id, condition] of pending) {
        if (condition.reservationId) {
          if ((await evaluateCondition(condition.expression, reader)) !== true)
            continue;
          // 成り立った予約に印を付け、巡回が確定する。条件の関係はここで終える。
          await tx.run(
            "MERGE (m:WorldReservationReady {worldId:$worldId,id:$id}) ON CREATE SET m.at=$at",
            { worldId, id: condition.reservationId, at },
          );
          if (newConditions.has(id))
            changes.edges = changes.edges.filter(
              (edge) => edge.kind !== "required" || edge.source !== id,
            );
          else
            for (const relation of await relations(id, "required", "out"))
              close(relation);
          continue;
        }
        const state = await readEdge(condition.stateId!);
        const current = state && active(state);
        const result =
          current && (await evaluateCondition(condition.expression, reader));
        if (states.has(condition.stateId!) && result !== true)
          throw new UnresolvedCondition("状態の継続条件が成立していません");
        if (current && result !== false) continue;
        if (state && current) {
          close(state);
          await mark(state);
        }
        for (const direction of ["in", "out"] as const)
          for (const relation of await relations(id, "required", direction))
            close(relation);
      }
      pending.clear();
    }
  }

  async commit(
    lease: Lease,
    context: WorldContext,
    input: {
      commitId: string;
      at: number;
      changes: unknown;
      playerAction?: boolean;
      newFixedPlaces?: string[];
      storageEffect?: StorageEffect;
      management?: { editorId: string; reason: string; requestHash: string };
      seriesGrants?: string[];
      instantProfileSnapshot?: boolean;
      spUseProhibitionGrants?: string[];
      respawnHomeActor?: string;
      stateEnd?: { actorId: string; ids: string[] };
      experienceReferences?: { eventId: string; ids: string[] }[];
    },
    fromBelongingOperations = false,
    reservations?: ItemReservations,
    write?: CommitWrite,
  ): Promise<Receipt> {
    const parsed = z
      .object({
        commitId: z.uuid(),
        at: z.number().int().nonnegative().safe(),
        changes: Change,
        playerAction: z.boolean().optional(),
        newFixedPlaces: z.array(z.uuid()).optional(),
        storageEffect: StorageEffect.optional(),
        management: z
          .object({
            editorId: z.uuid(),
            reason: z.string().trim().min(1),
            requestHash: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict()
          .optional(),
        seriesGrants: z.array(z.uuid()).optional(),
        instantProfileSnapshot: z.boolean().optional(),
        spUseProhibitionGrants: z.array(z.uuid()).optional(),
        respawnHomeActor: z.uuid().optional(),
        stateEnd: z
          .object({ actorId: z.uuid(), ids: z.array(z.uuid()) })
          .optional(),
        experienceReferences: z
          .array(
            z.strictObject({
              eventId: z.uuid(),
              ids: z.array(z.uuid()),
            }),
          )
          .optional(),
      })
      .strict()
      .parse(input);
    const { commitId, at } = parsed;
    const submitted = normalizeChange(parsed.changes, at);
    if (
      !parsed.management &&
      ((!parsed.instantProfileSnapshot &&
        submitted.nodes.some(
          (node) => node.kind === "script" && node.instantProfile,
        )) ||
        submitted.revisions.some(
          (node) => node.kind === "script" && node.instantProfile,
        ) ||
        submitted.edges.some(
          (edge) =>
            edge.kind === "status" &&
            edge.role === "about" &&
            edge.text === "spawn-profile",
        ))
    )
      throw new WorldConflict("出現時の設定は管理者が登録してください");
    if (
      submitted.edges.some((edge) => edge.kind === "required") ||
      submitted.revisions.some((node) => node.kind === "condition")
    )
      throw new WorldConflict("状態の継続条件は状態と一緒に確定してください");
    const canChangeHome = (actor: string) =>
      parsed.management || parsed.respawnHomeActor === actor;
    for (const edge of submitted.edges)
      if (isRespawnHome(edge) && !canChangeHome(edge.source))
        throw respawnHomeCommandRequired();
    for (const edge of submitted.edges.filter(isProtectedStatus)) {
      if (isStrictReview(edge)) {
        if (!parsed.management) throw strictReviewAdminRequired();
        const script = submitted.nodes.find((n) => n.id === edge.target);
        if (
          script?.kind !== "script" ||
          !Array.isArray(script.viewers) ||
          script.viewers.length !== 1 ||
          script.viewers[0] !== edge.source ||
          edge.turns !== undefined
        )
          throw new WorldConflict(
            "厳格審査には本人だけが読める新しい記述を指定してください",
          );
      } else if (
        !parsed.management &&
        !parsed.spUseProhibitionGrants?.includes(edge.id)
      )
        throw spUseProhibitionAdminRequired();
      if (
        edge.period.until === undefined ||
        edge.period.until <= edge.period.from ||
        Number.isNaN(new Date(edge.period.until).getTime())
      )
        throw new WorldConflict(
          isStrictReview(edge)
            ? "厳格審査の状態には期限を指定してください"
            : "SP使用禁止の状態には期限を指定してください",
        );
    }
    if (
      !parsed.management &&
      !fromBelongingOperations &&
      submitted.nodes.some((node) => node.kind === "existence" && node.summons)
    )
      throw new WorldConflict("召喚石は物品の生成判定で作成してください");
    if (
      !parsed.management &&
      !fromBelongingOperations &&
      submitted.nodes.some(
        (node) =>
          node.kind === "existence" &&
          !parsed.seriesGrants?.includes(node.id) &&
          (node.seriesId ||
            node.unitsPerSlot !== undefined ||
            node.storageLimitSlots !== undefined ||
            node.commissionLimit !== undefined),
      )
    )
      throw new WorldConflict(
        "新しい物品へ系列を付けるには管理者の確定が必要です",
      );
    if (!parsed.management) {
      const memberships = submitted.edges.filter(isPlaceSeriesMembership);
      if (
        memberships.some(
          (edge) => !parsed.newFixedPlaces?.includes(edge.source),
        ) ||
        submitted.nodes.some(
          (node) =>
            node.kind === "script" &&
            node.type === "place-series" &&
            !memberships.some((edge) => edge.target === node.id),
        )
      )
        throw new WorldConflict("場所の系統と所属は探索で記録してください");
      if (
        submitted.nodes.some(
          (node) => node.kind === "script" && node.environment,
        )
      )
        throw new WorldConflict("環境の適用には管理者の確定が必要です");
    }
    if (lease.worldId !== context.worldId)
      throw new Error("異なる世界の文脈は確定できません");
    const { worldId, runId, generation } = lease;
    const hashRequest = (fixedPlaces?: readonly string[]) =>
      createHash("sha256")
        .update(
          JSON.stringify({
            runId,
            at,
            changes: requestedChange(submitted, at),
            ...(fixedPlaces?.length ? { newFixedPlaces: fixedPlaces } : {}),
            ...(reservations
              ? { reservations: { ...reservations, payment: undefined } }
              : {}),
            ...(parsed.storageEffect
              ? { storageEffect: parsed.storageEffect }
              : {}),
            ...(parsed.management ? { management: parsed.management } : {}),
            ...(parsed.stateEnd ? { stateEnd: parsed.stateEnd } : {}),
            ...(parsed.experienceReferences?.length
              ? { experienceReferences: parsed.experienceReferences }
              : {}),
          }),
        )
        .digest("hex");
    const hash = hashRequest(parsed.newFixedPlaces);
    const session = this.driver.session();
    try {
      return await session.executeWrite(async (tx) => {
        // ドライバーが試し直すと、前の試行が控えを作っていることがある。
        if (write) write.created = false;
        await lock(tx, worldId, `commit:${commitId}`);
        const prior = await tx.run(
          "MATCH (r:WorldReceipt {worldId: $worldId, commitId: $commitId}) RETURN r.hash AS hash, r.data AS data,r.placePolicy AS placePolicy",
          { worldId, commitId },
        );
        if (prior.records[0]) {
          // 旧版の確定を再送した場合も、当時と同じ入力であることを照合する。
          const expected =
            !prior.records[0].get("placePolicy") &&
            parsed.newFixedPlaces?.length
              ? hashRequest()
              : hash;
          if (prior.records[0].get("hash") !== expected)
            throw new WorldConflict(
              "同じcommitIdに異なる確定内容は対応させられません",
            );
          return JSON.parse(prior.records[0].get("data")) as Receipt;
        }
        const fence = await tx.run(
          `MATCH (r:WorldRun {worldId: $worldId, runId: $runId})
          SET r._lock = true REMOVE r._lock RETURN r.generation AS generation,r.cancelled AS cancelled`,
          { worldId, runId },
        );
        if (fence.records[0]?.get("cancelled") === true)
          throw new WorldConflict("この要求は取り消されています");
        if (
          !fence.records[0] ||
          Number(fence.records[0].get("generation")) !== generation
        )
          throw new WorldConflict("古い実行試行からは確定できません");
        const changes: Change = {
          ...submitted,
          edges: [...submitted.edges],
          endEdges: [...submitted.endEdges],
        };
        const dependencies = context.dependencies;
        const changedNames = new Set(
          changes.nodes
            .filter((node) => node.kind === "existence")
            .map((node) => placeNameKey(node.text)),
        );
        const revised: { node: WorldNode; knownFrom: number }[] = [];
        const decreases = new Map<string, CountChange>();
        for (const node of changes.revisions) {
          dependencies.push({
            key: nodeKey(node.id),
            version: await version(tx, worldId, nodeKey(node.id)),
          });
          const result = await tx.run(
            "MATCH (n:WorldNode {worldId: $worldId, id: $id}) RETURN n.data AS data, n.knownFrom AS knownFrom",
            { worldId, id: node.id },
          );
          const row = result.records[0];
          if (
            !row ||
            WorldNode.parse(JSON.parse(row.get("data"))).kind !== node.kind ||
            at < Number(row.get("knownFrom"))
          )
            throw new WorldConflict(
              "同一性・種別・既存の記録履歴を維持できない改訂です",
            );
          const original = WorldNode.parse(JSON.parse(row.get("data")));
          if (node.kind === "existence" && node.text !== original.text) {
            changedNames.add(placeNameKey(original.text));
            changedNames.add(placeNameKey(node.text));
          }
          if (
            !parsed.management &&
            original.kind === "script" &&
            original.instantProfile
          )
            throw new WorldConflict("出現時の設定は管理者が登録してください");
          if (
            original.kind === "script" &&
            node.kind === "script" &&
            (original.type === "place-series" ||
              node.type === "place-series") &&
            (node.type !== original.type || node.text !== original.text)
          )
            throw new WorldConflict("場所の系統の同一性を変える改訂です");
          if (
            !parsed.management &&
            original.kind === "script" &&
            node.kind === "script" &&
            node.environment !== original.environment
          )
            throw new WorldConflict("環境の適用には管理者の確定が必要です");
          if (
            !parsed.management &&
            node.kind === "existence" &&
            original.kind === "existence"
          ) {
            if (original.count && node.count && node.count < original.count)
              decreases.set(node.id, {
                countBefore: original.count,
                countAfter: node.count,
              });
            if (node.summons !== undefined && node.summons !== original.summons)
              throw new WorldConflict("召喚石の対象は変更できません");
            if (original.summons) node.summons = original.summons;
            // 消費の効果は、未定義の物品に実行側が一度だけ定義する。
            // 消費して残った品へ呼称が改まったときだけ外し、次の消費で判定し直す（ADR-177）。
            if (original.use && node.text !== original.use.leaves)
              node.use = original.use;
            // 身に付けたときの枠数も、実行側が一度だけ決める（ADR-200）。
            if (original.carrySlots !== undefined)
              node.carrySlots = original.carrySlots;
            if (
              node.seriesId !== undefined &&
              node.seriesId !== original.seriesId
            )
              throw new WorldConflict(
                "物品の系列の変更には管理者の確定が必要です",
              );
            if (original.seriesId) {
              if (
                !fromBelongingOperations &&
                (node.count ?? 0) > (original.count ?? 0)
              )
                throw new WorldConflict(
                  "系列のある物品の個数を増やすには管理者の確定が必要です",
                );
              node.seriesId = original.seriesId;
            }
            if (
              node.unitsPerSlot !== undefined &&
              node.unitsPerSlot !== original.unitsPerSlot
            )
              throw new WorldConflict(
                "1枠あたりの個数の変更には管理者の確定が必要です",
              );
            node.unitsPerSlot = original.unitsPerSlot;
            node.commissionLimit = original.commissionLimit;
            if (original.storageLimitSlots !== undefined)
              node.storageLimitSlots = original.storageLimitSlots;
            if (
              !fromBelongingOperations &&
              node.storageLimitSlots !== original.storageLimitSlots
            )
              throw new WorldConflict(
                "保管枠の設定には保管先の登録または管理者の確定が必要です",
              );
          }
          revised.push({
            node: original,
            knownFrom: Number(row.get("knownFrom")),
          });
        }
        const ended: WorldEdge[] = [];
        for (const id of changes.endEdges) {
          dependencies.push({
            key: edgeKey(id),
            version: await version(tx, worldId, edgeKey(id)),
          });
          const result = await tx.run(edgeById, { worldId, id });
          const edge = result.records[0]
            ? WorldEdge.parse(JSON.parse(result.records[0].get("data")))
            : undefined;
          if (
            !edge ||
            (edge.period.until ?? Infinity) <= at ||
            at < edge.period.from
          )
            throw new WorldConflict("終了対象の関係が有効ではありません");
          if (!parsed.management && isPlaceSeriesMembership(edge))
            throw new WorldConflict(
              "場所の系統への所属は通常の状態として終了できません",
            );
          if (!parsed.management && isSpUseProhibition(edge))
            throw spUseProhibitionAdminRequired();
          if (!parsed.management && isStrictReview(edge))
            throw strictReviewAdminRequired();
          if (isRespawnHome(edge) && !canChangeHome(edge.source))
            throw respawnHomeCommandRequired();
          if (edge.kind === "required")
            throw new WorldConflict("継続条件は状態の終了時に終了します");
          ended.push(edge);
        }
        await this.#conditionEnds(
          tx,
          worldId,
          at,
          changes,
          ended,
          dependencies,
        );
        const inventoryTouched =
          changes.revisions.some((node) => node.kind === "existence") ||
          [...changes.edges, ...ended].some((edge) => edge.kind === "has");
        let inventorySettings:
          Awaited<ReturnType<typeof initializeInventory>> | undefined;
        let skillCounts: Awaited<ReturnType<typeof checkSkillChange>> = [];
        if (inventoryTouched) {
          await lock(tx, worldId, "inventory");
          inventorySettings = await initializeInventory(tx, worldId);
          skillCounts = await checkSkillChange(
            tx,
            worldId,
            changes.edges,
            ended,
            inventorySettings.limits.skillSlots,
          );
        }
        // 持つ物品と登録した保管先の要約を同じ確定で更新する。
        const summaries = new Map<
          string,
          { role: SummaryKind; edge: WorldEdge }
        >();
        const kinds = new Map(
          changes.nodes.map((node) => [node.id, node.kind]),
        );
        const kindOf = async (id: string) =>
          kinds.get(id) ??
          (
            await tx.run(
              "MATCH (n:WorldNode {worldId:$worldId,id:$id}) RETURN n.kind AS kind",
              { worldId, id },
            )
          ).records[0]?.get("kind");
        // 役割なしのhasは、存在へ向くときだけ物品を持つことを表す。
        const held = async (edge: WorldEdge) =>
          edge.kind === "has" &&
          edge.role === undefined &&
          (await kindOf(edge.target)) === "existence";
        const summarize = (subject: string, value: unknown) => {
          const role: SummaryKind | undefined =
            value === "hold" || value === "use" ? value : undefined;
          if (!role) return;
          const target = summaryId(subject, role);
          summaries.set(target, {
            role,
            edge: {
              id: derivedId(`${target}:has`),
              kind: "has",
              source: subject,
              target,
              role: "summary",
              period: { from: at },
            },
          });
        };
        for (const edge of [...changes.edges, ...ended])
          if (edge.kind === "has")
            summarize(edge.source, (await held(edge)) ? "hold" : edge.role);
        const revisedItems = new Set(
          changes.edges
            .filter(
              (e) =>
                e.kind === "has" &&
                e.role === "summary" &&
                e.target === itemDefinitionId(e.source),
            )
            .map((e) => e.source),
        );
        const changedHolderKeys = new Set<string>();
        for (const [index, node] of changes.revisions.entries()) {
          const key = relationKey(node.id, "has", "in");
          dependencies.push({ key, version: await version(tx, worldId, key) });
          const holders = await tx.run(
            `MATCH(s:WorldNode)-[r:has {worldId:$worldId}]->(t:WorldNode {worldId:$worldId,id:$id})
            WHERE r.validTo IS NULL AND (r.role IN ['use','skill','summary'] OR (r.role IS NULL AND t.kind='existence'))
            RETURN s.id AS subject,r.role AS role`,
            { worldId, id: node.id },
          );
          for (const row of holders.records) {
            const role = row.get("role") ?? "hold";
            if (
              role === "summary" &&
              node.id === itemDefinitionId(row.get("subject"))
            )
              revisedItems.add(row.get("subject"));
            summarize(row.get("subject"), role);
            if (role === "skill")
              changedHolderKeys.add(
                relationKey(row.get("subject"), "has", "out"),
              );
            const prior = revised[index]!.node;
            const holder = row.get("subject") as string;
            if (
              role === "hold" &&
              node.kind === "existence" &&
              prior.kind === "existence" &&
              inventorySettings &&
              inventoryStackKey(
                prior,
                inventorySettings.limits.unitsPerSlot,
                holder,
              ) !==
                inventoryStackKey(
                  node,
                  inventorySettings.limits.unitsPerSlot,
                  holder,
                )
            )
              changedHolderKeys.add(relationKey(holder, "has", "out"));
          }
        }
        const releasing = reservations?.release.length
          ? (
              await tx.run(
                "UNWIND $ids AS id MATCH (r:WorldItemReservation {worldId:$worldId,id:id}) RETURN r.itemId AS item,toFloat(r.quantity) AS count",
                { worldId, ids: reservations.release },
              )
            ).records.map((row) => ({
              itemId: row.get("item") as string,
              count: row.get("count") as number,
            }))
          : [];
        const additions = [
          ...(reservations?.add ? [reservations.add] : []),
          ...(reservations?.allocations ?? []),
        ];
        const reservedItems = [...releasing, ...additions].map((a) => a.itemId);
        if (releasing.length !== (reservations?.release.length ?? 0))
          throw new WorldConflict("取り置きはすでに解放されています");
        const payment = reservations?.payment;
        if (
          payment &&
          (releasing[0]?.itemId !== payment.itemId ||
            releasing[0].count !== payment.count + payment.remaining)
        )
          throw new WorldConflict("報酬の取り置きが、予約の残額と合いません");
        const endIds = new Set(parsed.stateEnd?.ids);
        const endedStates = ended.filter(
          (e) =>
            endIds.has(e.id) && e.kind === "status" && e.role === "content",
        );
        const represented = representedStates(changes);
        const endEvents = new Set(
          changes.edges
            .filter(
              (e) =>
                e.kind === "happen" &&
                e.source === parsed.stateEnd?.actorId &&
                e.text === actionExperience,
            )
            .map((e) => e.target),
        );
        const endedByEvent = new Set(
          changes.edges
            .filter((e) => e.kind === "effect" && endEvents.has(e.source))
            .map((e) => e.target),
        );
        const touched = new Set([
          ...changedNames,
          ...changedHolderKeys,
          ...(parsed.storageEffect?.type === "install" ||
          parsed.storageEffect?.type === "relocate"
            ? [placeKey(parsed.storageEffect.storageId)]
            : []),
          ...reservedItems.map((id) => relationKey(id, "has", "in")),
          ...changes.nodes.map((node) => nodeKey(node.id)),
          ...changes.revisions.map((node) => nodeKey(node.id)),
          ...changes.edges.flatMap((e) =>
            e.stateOrigin ? [stateExperienceKey(e.stateOrigin.actorId)] : [],
          ),
          ...(endedStates.length && parsed.stateEnd
            ? [stateExperienceKey(parsed.stateEnd.actorId)]
            : []),
          ...changes.edges.flatMap(edgeKeys),
          ...ended.flatMap(edgeKeys),
          ...[...summaries.values()].flatMap(({ edge }) => [
            nodeKey(edge.target),
            ...edgeKeys(edge),
          ]),
        ]);
        const sourceIds = new Set(
          [...changes.nodes, ...changes.revisions].map((node) => node.id),
        );
        for (const edge of [...changes.edges, ...ended]) {
          if (
            edge.kind === "status" &&
            edge.role === "content" &&
            edge.text === "route"
          )
            touched.add(routeKey(edge.source));
          if (edge.kind !== "see" && edge.kind !== "interpret") {
            sourceIds.add(edge.source);
            sourceIds.add(edge.target);
          }
        }
        const movementTargets = new Set<string>();
        const changedStorageUsers = new Set<string>();
        const changedAbout = new Set<string>();
        if (parsed.playerAction) {
          for (const edge of [...changes.edges, ...ended]) {
            if (edge.kind === "has" && !edge.role)
              movementTargets.add(edge.target);
            if (edge.kind === "has" && edge.role === "use")
              changedStorageUsers.add(edge.target);
            if (
              edge.kind === "status" &&
              edge.role === "content" &&
              edge.text === "location"
            )
              movementTargets.add(edge.source);
            if (edge.kind === "status" && edge.role === "about")
              changedAbout.add(edge.source);
          }
        }
        const changedScripts = new Set([
          ...changes.revisions
            .filter((node) => node.kind === "script")
            .map((node) => node.id),
          ...[...changes.edges, ...ended]
            .filter((edge) => edge.kind === "status" && edge.role === "about")
            .map((edge) => edge.source),
        ]);
        for (const id of changedScripts) {
          const key = relationKey(id, "status", "in");
          dependencies.push({ key, version: await version(tx, worldId, key) });
          const owners = await tx.run(
            `MATCH (s:WorldNode {worldId:$worldId,id:$id})
            OPTIONAL MATCH (o:WorldNode)-[r:status {worldId:$worldId}]->(s)
            WHERE o.worldId=$worldId AND o.kind='existence' AND r.validFrom<=$at AND (r.validTo IS NULL OR $at<r.validTo)
            RETURN DISTINCT o.id AS id,r.data CONTAINS '"text":"location"' AS location,
              r.role='content' AND r.data CONTAINS $home AS respawnHome,
              r.role='content' AND r.data CONTAINS '"text":"route"' AS route,
              s.spUseProhibition AS spUseProhibition, s.reviewSubject AS reviewSubject`,
            {
              worldId,
              id,
              at,
              home: JSON.stringify({ text: respawnHome }).slice(1, -1),
            },
          );
          for (const owner of owners.records) {
            if (!parsed.management && owner.get("spUseProhibition"))
              throw spUseProhibitionAdminRequired();
            if (!parsed.management && owner.get("reviewSubject"))
              throw strictReviewAdminRequired();
            if (!owner.get("id")) continue;
            if (owner.get("respawnHome") && !canChangeHome(owner.get("id")))
              throw respawnHomeCommandRequired();
            sourceIds.add(owner.get("id"));
            if (owner.get("route")) touched.add(routeKey(owner.get("id")));
            if (changedAbout.has(id) && owner.get("location"))
              movementTargets.add(owner.get("id"));
          }
        }
        for (const edge of changes.edges)
          if (
            edge.kind === "status" &&
            edge.role === "content" &&
            changedScripts.has(edge.target)
          )
            sourceIds.add(edge.source);
        for (const id of sourceIds) touched.add(`source:${id}`);
        // 場所から系統へcontentを加えても、既存のaboutの主体は変わらない。
        const bindings = bindingScripts([
          ...changes.edges.filter((edge) => !isPlaceSeriesMembership(edge)),
          ...ended,
        ]);
        const keys = [
          ...new Set([
            ...touched,
            ...[...movementTargets].map(placeKey),
            ...[...changedStorageUsers].map(placeKey),
            ...dependencies.map((dependency) => dependency.key),
            ...changes.edges.flatMap(observationKeys),
            ...bindings.flatMap((binding) => [
              relationKey(binding.id, binding.kind, "in"),
              relationKey(binding.id, binding.kind, "out"),
            ]),
          ]),
        ].sort();
        const versions = new Map<string, number>();
        for (const key of keys) versions.set(key, await lock(tx, worldId, key));
        if (
          movementTargets.size &&
          (
            await tx.run(
              "UNWIND $ids AS id MATCH (n:WorldNode {worldId:$worldId,id:id}) WHERE n.fixedPlace RETURN id LIMIT 1",
              { worldId, ids: [...movementTargets] },
            )
          ).records.length
        )
          throw new FixedPlaceMovement();
        const installedTargets = [
          ...new Set([...movementTargets, ...changedStorageUsers]),
        ];
        if (
          installedTargets.length &&
          (
            await tx.run(
              "UNWIND $ids AS id MATCH (n:WorldNode:InstalledStorage {worldId:$worldId,id:id}) WHERE $allowed IS NULL OR id <> $allowed RETURN id LIMIT 1",
              {
                worldId,
                ids: installedTargets,
                allowed:
                  parsed.storageEffect?.type === "relocate"
                    ? parsed.storageEffect.storageId
                    : null,
              },
            )
          ).records.length
        )
          throw new WorldConflict(
            "設置済み保管先の登録を確認してください。移動には管理者の移設操作を使ってください",
          );
        for (const dependency of dependencies) {
          if (versions.get(dependency.key) !== dependency.version)
            throw new ContextChanged("判断に使用した文脈が変わりました");
        }
        const moving = new Set(
          ended
            .filter((edge) => edge.kind === "has" && !edge.role)
            .map((edge) => edge.target),
        );
        const revisions = new Map(
          changes.revisions
            .filter((node) => node.kind === "existence")
            .map((node) => [node.id, node]),
        );
        const changedItems = new Set([
          ...revisions.keys(),
          ...moving,
          ...reservedItems,
        ]);
        const stock: CommitStock[] = [];
        if (changedItems.size) {
          const { records } = await tx.run(
            `UNWIND $ids AS id
             MATCH (n:WorldNode {worldId:$worldId,id:id,kind:'existence'})
             OPTIONAL MATCH (r:WorldItemReservation {worldId:$worldId,itemId:id})
             WHERE NOT r.id IN $ending
             RETURN id,n.data AS data,sum(r.quantity) AS reserved`,
            {
              ids: [...changedItems],
              worldId,
              ending: reservations?.release ?? [],
            },
          );
          for (const row of records) {
            const id: string = row.get("id");
            const held = Number(row.get("reserved"));
            const added = additions
              .filter((a) => a.itemId === id)
              .map((a) => a.count);
            if (!held && !added.length) continue;
            const before = WorldNode.parse(JSON.parse(row.get("data")));
            const after = revisions.get(id) ?? before;
            stock.push({
              held,
              added,
              count: after.kind === "existence" ? (after.count ?? 1) : 0,
              before: before.text,
              after: after.text,
              moving: moving.has(id),
            });
          }
        }
        // 変更が触れる接続先と期間だけを読み、確定後の状態を組み立てる。
        const endpointIds = [
          ...new Set([
            ...(parsed.experienceReferences ?? []).flatMap(({ ids }) => ids),
            ...endedStates.flatMap((e) => [e.source, e.target]),
            ...changes.edges.flatMap((edge) => [
              edge.source,
              edge.target,
              ...(edge.observation?.sourceIds ?? []),
            ]),
          ]),
        ];
        const endpoints = await tx.run(
          "MATCH (n:WorldNode) WHERE n.worldId = $worldId AND n.id IN $ids RETURN n.id AS id, n.data AS data",
          { worldId, ids: endpointIds },
        );
        const nodes = new Map(
          endpoints.records.map((row) => [
            row.get("id") as string,
            WorldNode.parse(JSON.parse(row.get("data"))),
          ]),
        );
        for (const node of [...changes.nodes, ...changes.revisions])
          nodes.set(node.id, node);
        const ending = new Set(changes.endEdges);
        const periods = [];
        for (const binding of bindings) {
          const result = await tx.run(
            `MATCH(s:WorldNode {worldId:$worldId,id:$id})-[r:${binding.kind}]-(n:WorldNode)
            WHERE r.worldId=$worldId RETURN DISTINCT r.data AS data`,
            { worldId, id: binding.id },
          );
          const edges = result.records.map((record) => {
            const edge = WorldEdge.parse(JSON.parse(record.get("data")));
            if (ending.has(edge.id)) edge.period.until = at;
            return edge;
          });
          periods.push(
            bindingPeriods(
              binding.kind,
              binding.id,
              edges.concat(changes.edges),
            ),
          );
        }
        // 同じ確定の規則は一括で評価する。エラーは従来の検査位置で返す。
        const graph = await checkGraph(
          [
            ...changes.nodes.map((node) => versions.get(nodeKey(node.id))!),
            ...changes.edges.map((edge) => versions.get(edgeKey(edge.id))!),
          ],
          stock,
          changes.edges,
          nodes,
          periods,
        );
        if (!graph.fresh)
          throw new WorldConflict("同じ同一性を重複作成できません");
        if (!graph.protectedStock)
          throw new ReservedStock(
            "取り置き分が含まれています。取り置きされていない分だけ使えます",
          );
        if (reservations?.release.length)
          await tx.run(
            "UNWIND $ids AS id MATCH (r:WorldItemReservation {worldId:$worldId,id:id}) DELETE r",
            { worldId, ids: reservations.release },
          );
        if (additions.length)
          await tx.run(
            "UNWIND $entries AS entry CREATE (r:WorldItemReservation) SET r=entry,r.worldId=$worldId",
            {
              worldId,
              entries: additions.map(({ count, ...entry }) => ({
                ...entry,
                quantity: int(count),
              })),
            },
          );
        const inventory =
          inventorySettings &&
          (await inventoryChange(
            tx,
            worldId,
            changes,
            ended,
            (ids) => context.inventoryActors(worldId, ids),
            inventorySettings.limits,
            inventorySettings.enabled && !parsed.management,
          ));
        const fixedPlaces = new Set(parsed.newFixedPlaces);
        const createNode = (node: WorldNode) =>
          tx.run(
            `CREATE (n:WorldNode {worldId: $worldId, id: $id, kind: $kind, data: $data, knownFrom: $at, recordedAt: datetime()})
             SET n.fixedPlace=$fixed`,
            {
              worldId,
              id: node.id,
              kind: node.kind,
              fixed:
                node.kind === "existence" && fixedPlaces.has(node.id)
                  ? true
                  : null,
              data: JSON.stringify(node),
              at,
            },
          );
        const reviseNode = async (
          prior: { node: WorldNode; knownFrom: number },
          node: WorldNode,
          at: number,
        ) => {
          await tx.run(
            "CREATE (:WorldRevision {worldId: $worldId, nodeId: $id, version: $version, data: $data, knownFrom: $from, knownUntil: $at, recordedAt: datetime()})",
            {
              worldId,
              id: node.id,
              version: versions.get(nodeKey(node.id)),
              data: JSON.stringify(prior.node),
              from: prior.knownFrom,
              at,
            },
          );
          await tx.run(
            `MATCH (n:WorldNode {worldId: $worldId, id: $id})
             SET n.data=$data,n.knownFrom=$at`,
            {
              worldId,
              id: node.id,
              data: JSON.stringify(node),
              at,
            },
          );
          if (node.kind === "event")
            await tx.run(
              `MATCH ()-[r:happen]->(:WorldNode {worldId:$worldId,id:$id})
               WHERE r.experienceOwner IS NOT NULL
               SET r.experienceTerms=$terms, r.semanticDue=0 REMOVE r.semanticClaim`,
              {
                worldId,
                id: node.id,
                terms: experienceTerms(node.text).join(" "),
              },
            );
          if (this.#maintainJudgmentEvidence)
            for (const kind of evidenceKinds)
              await tx.run(
                `MATCH (s)-[r:${kind}]->(:WorldNode {worldId:$worldId,id:$id})
                 WHERE ${judgmentEdgeFilter(kind, "r")} AND (r.validTo IS NULL OR r.validTo>$at)
                 SET r.judgmentSemanticDue=0,r.judgmentSemanticAnchor=s.id,
                     r.judgmentSemanticThrough=coalesce(r.validTo,${judgmentOpenEnd})
                 REMOVE r.judgmentSemanticClaim`,
                { worldId, id: node.id, at },
              );
        };
        const createEdge = (edge: WorldEdge, requiredSubject?: string) =>
          tx.run(
            `MATCH (s:WorldNode {worldId: $worldId, id: $source}), (t:WorldNode {worldId: $worldId, id: $target})
            CREATE (s)-[r:${edge.kind} {worldId: $worldId, id: $id, data: $data, validFrom: $from}]->(t)
            ${(edge.kind === "happen" && edge.text === actionExperience) || edge.stateOrigin ? "SET r += $experience" : ""}
             SET r.role = $role
             ${
               this.#maintainJudgmentEvidence &&
               (edge.kind === "has" || edge.kind === "status")
                 ? `FOREACH (_ IN CASE WHEN ${judgmentEdgeFilter(edge.kind, "r")}
                    AND ($until IS NULL OR $until>$now) THEN [1] ELSE [] END |
                    SET r.judgmentSemanticDue=0,r.judgmentSemanticAnchor=s.id,
                        r.judgmentSemanticThrough=coalesce($until,${judgmentOpenEnd}))`
                 : ""
             }
             SET r.validTo = $until${isSpUseProhibition(edge) ? ", r.spSubject = $source, t.spUseProhibition = true" : ""}${isStrictReview(edge) ? ", r.reviewSubject = $source, t.reviewSubject = $source" : ""}${requiredSubject ? ", r.requiredSubject = $requiredSubject, r.requiredUntil = $restrictionUntil" : ""}${edge.commandRestrictions?.length ? ", r.restrictionUntil = $restrictionUntil" + edge.commandRestrictions.map((command) => `, r.${restrictionSubject[command]} = $source`).join("") : ""}`,
            {
              worldId,
              source: edge.source,
              target: edge.target,
              id: edge.id,
              data: JSON.stringify(edge),
              from: edge.period.from,
              until: edge.period.until ?? null,
              now: Date.now(),
              restrictionUntil: edge.period.until ?? Number.MAX_SAFE_INTEGER,
              role: edge.role ?? null,
              experience:
                edge.kind === "happen" && edge.text === actionExperience
                  ? {
                      semanticDue: 0,
                      ...experienceIndexFields(
                        worldId,
                        edge.source,
                        edge.period.from,
                        nodes.get(edge.target)!.text,
                      ),
                      ...indexReferences(edge),
                    }
                  : edge.stateOrigin &&
                      represented.get(edge.target) !== edge.stateOrigin.actorId
                    ? stateExperienceFields(
                        worldId,
                        edge.stateOrigin.actorId,
                        at,
                        nodes.get(edge.source)!,
                        nodes.get(edge.target)!,
                        "stateStart",
                        edge.stateOrigin.requestId,
                      )
                    : {},
              requiredSubject: requiredSubject ?? null,
            },
          );
        for (const node of changes.nodes) await createNode(node);
        const storageEffect = parsed.storageEffect;
        if (storageEffect?.type === "install") {
          if (
            !changes.nodes.some(
              (n) => n.kind === "existence" && n.id === storageEffect.storageId,
            )
          )
            throw new WorldConflict("新規の物品を設置してください");
          await tx.run(
            "MATCH(n:WorldNode {worldId:$worldId,id:$storageId}) SET n:InstalledStorage,n.place=$placeId,n.manager=$managerId,n.policy=$policy",
            {
              worldId,
              ...storageEffect,
              policy: JSON.stringify(storageEffect.policy),
            },
          );
        } else if (storageEffect?.type === "relocate") {
          const moved = await tx.run(
            "MATCH(n:WorldNode:InstalledStorage {worldId:$worldId,id:$storageId,manager:$managerId}) WHERE NOT coalesce(n.fixedPlace,false) SET n.place=$placeId RETURN n.id",
            { worldId, ...storageEffect },
          );
          if (!moved.records.length)
            throw new WorldConflict("保管先の移設権限がありません");
        }
        for (const [index, node] of changes.revisions.entries())
          await reviseNode(revised[index]!, node, at);
        const experienceByEvent = new Map<string, string[]>();
        for (const { eventId, ids } of parsed.experienceReferences ?? [])
          experienceByEvent.set(eventId, ids);
        for (const edge of changes.edges)
          if (edge.kind === "effect")
            experienceByEvent.set(edge.source, [
              ...(experienceByEvent.get(edge.source) ?? []),
              edge.target,
            ]);
        // 数量は同じ確定の改訂前後から取る。後の補充や消費で過去の残数を変えない。
        const indexReferences = (edge: WorldEdge) => {
          const ids = (experienceByEvent.get(edge.target) ?? []).filter(
            (id) => id !== edge.source,
          );
          const counts = ids
            .filter((id) => decreases.has(id))
            .map((id) => [id, decreases.get(id)]);
          return {
            experienceRefs: experienceReferences(ids, nodes).join(" "),
            ...(counts.length && {
              experienceCounts: JSON.stringify(Object.fromEntries(counts)),
            }),
          };
        };
        for (const [index, edge] of changes.edges.entries()) {
          const source = nodes.get(edge.source),
            target = nodes.get(edge.target);
          if (!source || !target)
            throw new Error("同じ世界の接続先が見つかりません");
          if (graph.invalidEdge === index) throw connectionError(edge);
          const requiredSubject =
            source.kind === "condition" ? edge.target : edge.source;
          await createEdge(
            edge,
            edge.kind === "required" ? requiredSubject : undefined,
          );
        }
        for (const edge of ended) {
          const endOrigin =
            endIds.has(edge.id) &&
            edge.kind === "status" &&
            edge.role === "content"
              ? parsed.stateEnd
              : undefined;
          const data = JSON.stringify({
            ...edge,
            period: { ...edge.period, until: at },
          });
          await tx.run(
            `MATCH ()-[r:${edge.kind} {worldId: $worldId, id: $id}]->() SET r.validTo = $at, r.data = $data${endOrigin ? ", r += $endExperience" : ""}${edge.kind === "required" ? ", r.requiredUntil = $at" : ""}${edge.commandRestrictions?.length ? ", r.restrictionUntil = $at" : ""}
             ${edge.kind === "has" ? "REMOVE r.judgmentOwner, r.judgmentTerms SET r.judgmentSemanticThrough=$at" : ""}
             ${
               this.#maintainJudgmentEvidence &&
               (edge.kind === "has" || edge.kind === "status")
                 ? `SET r.judgmentSemanticThrough=$at
                  WITH r WHERE r.validTo<=$now
                  REMOVE r.judgmentSemanticDue,r.judgmentSemanticClaim,r.judgmentSemanticAnchor
                  WITH r MATCH (p:WorldJudgmentPassage {worldId:r.worldId,edge:r.id}) DELETE p`
                 : ""
             }`,
            {
              worldId,
              id: edge.id,
              at,
              data,
              now: Date.now(),
              endExperience: endOrigin
                ? {
                    stateEndActorId: endOrigin.actorId,
                    stateEndRequest: commitId,
                    ...(!endedByEvent.has(edge.source) &&
                      stateExperienceFields(
                        worldId,
                        endOrigin.actorId,
                        at,
                        nodes.get(edge.source)!,
                        nodes.get(edge.target)!,
                        "stateEnd",
                        commitId,
                      )),
                  }
                : {},
            },
          );
        }
        // 件数のみの改訂は検索語を変えない。状態の増減は所持品に限って反映する。
        const updatedHoldings = new Map<string, boolean>();
        for (const e of [...changes.edges, ...ended])
          if (e.kind === "status" && e.role === "content")
            updatedHoldings.set(e.source, true);
        for (const e of changes.edges)
          if (e.kind === "has") updatedHoldings.set(e.target, false);
        for (const [i, node] of changes.revisions.entries()) {
          const prior = revised[i]!.node;
          if (
            node.text !== prior.text ||
            (node.kind === "script" &&
              prior.kind === "script" &&
              node.name !== prior.name)
          )
            updatedHoldings.set(node.id, false);
        }
        for (const id of revisedItems) updatedHoldings.set(id, false);
        if (this.#maintainJudgmentEvidence && revisedItems.size)
          await tx.run(
            `UNWIND $ids AS id MATCH ()-[h:has]->(:WorldNode {worldId:$worldId,id:id})
             WHERE h.role IS NULL AND h.validTo IS NULL
             SET h.judgmentSemanticDue=0 REMOVE h.judgmentSemanticClaim`,
            { worldId, ids: [...revisedItems] },
          );
        if (updatedHoldings.size)
          await indexHoldings(
            tx,
            Array.from(updatedHoldings, ([id, stateOnly]) => ({
              worldId,
              id,
              stateOnly,
            })),
          );
        if (inventory) {
          await saveInventory(tx, worldId, inventory);
          await tx.run(
            `UNWIND $keys AS key MERGE (g:WorldGuard {worldId:$worldId,key:key})
             SET g.version=coalesce(g.version,0)+1`,
            {
              worldId,
              keys: [...inventory.slots.keys()].map((id) => `inventory:${id}`),
            },
          );
        }
        for (const edge of changes.edges) {
          if (!(await held(edge))) continue;
          const open = await tx.run(
            `MATCH()-[r:has {worldId:$worldId}]->(:WorldNode {worldId:$worldId,id:$id})
            WHERE r.validTo IS NULL AND r.role IS NULL RETURN count(r) AS count`,
            { worldId, id: edge.target },
          );
          if (Number(open.records[0]!.get("count")) > 1)
            throw new Error("同じ物品の所在を同時に複数成立させられません");
        }
        for (const id of new Set(
          changes.edges
            .filter(
              (e) =>
                e.kind === "status" &&
                e.role === "content" &&
                e.text === "operator",
            )
            .map((e) => e.source),
        )) {
          const { records } = await tx.run(
            `MATCH (:WorldNode {worldId:$worldId,id:$id})-[r:status {role:'content'}]->()
             WHERE r.validTo IS NULL AND r.data CONTAINS '"text":"operator"'
             RETURN count(r) AS count`,
            { worldId, id },
          );
          if (Number(records[0]!.get("count")) > 1)
            throw new WorldConflict(
              "乗り物の専用操縦権は同時に一つだけ有効です",
            );
        }
        const derived = { nodes: [], revisions: [], edges: [] } as Pick<
          Change,
          "nodes" | "revisions" | "edges"
        >;
        for (const [id, { role, edge }] of summaries) {
          const targets = await tx.run(
            `MATCH(:WorldNode {worldId:$worldId,id:$subject})-[r:has {worldId:$worldId}]->(t:WorldNode)
            WHERE r.validTo IS NULL AND ($role='hold' AND r.role IS NULL AND t.kind='existence' OR r.role=$role)
            RETURN t.data AS data ORDER BY r.validFrom,r.id`,
            { worldId, subject: edge.source, role },
          );
          const node: WorldNode = {
            id,
            kind: "script",
            text: summaryText(
              role,
              targets.records.map((row) =>
                WorldNode.parse(JSON.parse(row.get("data"))),
              ),
            ),
          };
          const stored = await tx.run(
            "MATCH (n:WorldNode {worldId: $worldId, id: $id}) RETURN n.data AS data, n.knownFrom AS knownFrom",
            { worldId, id },
          );
          const row = stored.records[0];
          if (!row) {
            await createNode(node);
            await createEdge(edge);
            derived.nodes.push(node);
            derived.edges.push(edge);
          } else {
            const prior = {
              node: WorldNode.parse(JSON.parse(row.get("data"))),
              knownFrom: Number(row.get("knownFrom")),
            };
            if (prior.node.text !== node.text) {
              // 要約は最新の確定状態を表す。以前より前の時点の確定でも記録時点は戻さない。
              await reviseNode(prior, node, Math.max(at, prior.knownFrom));
              derived.revisions.push(node);
            }
          }
        }
        if (skillCounts.length)
          await tx.run(
            `UNWIND $counts AS count MATCH (s:WorldNode {worldId:$worldId,id:count.holder})
             SET s.skillSlots=count.used`,
            { worldId, counts: skillCounts },
          );
        for (const key of touched) {
          await tx.run(
            "MATCH (g:WorldGuard {worldId: $worldId, key: $key}) SET g.version = g.version + 1",
            { worldId, key },
          );
        }
        const canonicalEdges = [...derived.edges];
        for (const edge of changes.edges) {
          if (!edge.observation) {
            canonicalEdges.push(edge);
            continue;
          }
          if (edge.observation.sourceIds.some((id) => !nodes.has(id)))
            throw new Error("観測元が同じ世界に存在しません");
          const paths = edge.observation.pathIds;
          if (paths.length) {
            const found = await tx.run(
              "MATCH(:WorldNode {worldId:$worldId})-[r:effect {worldId:$worldId}]->() WHERE r.id IN $ids RETURN r.id AS id",
              { worldId, ids: paths },
            );
            if (
              new Set(found.records.map((record) => record.get("id"))).size !==
              paths.length
            )
              throw new Error("観測した作用経路が同じ世界に存在しません");
          }
          const snapshot = Object.fromEntries(
            observationKeys(edge).map((key) => [
              key,
              versions.get(key)! + (touched.has(key) ? 1 : 0),
            ]),
          );
          const canonical = {
            ...edge,
            observation: { ...edge.observation, versions: snapshot },
          };
          await tx.run(
            "MATCH(:WorldNode {worldId:$worldId,id:$source})-[r {worldId:$worldId,id:$id}]->() SET r.data=$data",
            {
              worldId,
              source: edge.source,
              id: edge.id,
              data: JSON.stringify(canonical),
            },
          );
          canonicalEdges.push(canonical);
        }
        if (graph.invalidBinding) {
          const [index, issue] = graph.invalidBinding;
          const binding = bindings[index]!;
          throw bindingError(binding.kind, binding.id, issue);
        }
        await indexObservationReferences(
          tx,
          worldId,
          canonicalEdges.flatMap((edge) =>
            edge.kind === "see"
              ? observationTargets(edge).map((target) => ({
                  observer: edge.source,
                  target,
                }))
              : [],
          ),
        );
        const observations = [
          ...new Set(
            [...canonicalEdges, ...ended]
              .filter((edge) => edge.kind === "see")
              .map((edge) => relationKey(edge.source, "see", "out")),
          ),
        ].filter((key) => touched.has(key));
        if (observations.length)
          // 旧版が先に書いた分が残っていれば、新しい書き込みだけで補完済みにしない。
          await tx.run(
            `UNWIND $observations AS key MATCH (g:WorldGuard {worldId:$worldId,key:key})
             WITH g,coalesce(g.observationReferenceVersion,0)=g.version-1 AS caughtUp
             SET g.observationReferenceVersion=CASE WHEN caughtUp THEN g.version ELSE g.observationReferenceVersion END,
                 g.observationReferenceTail=CASE
                   WHEN caughtUp THEN null
                   WHEN g.observationReferenceTail[1]=g.version-1 THEN [g.observationReferenceTail[0],g.version]
                   ELSE [g.version-1,g.version] END`,
            { worldId, observations },
          );
        const receipt: Receipt = {
          ...(storageEffect ? { storageEffect } : {}),
          commitId,
          runId,
          at,
          committedAt: new Date().toISOString(),
          changes: {
            nodes: [...changes.nodes, ...derived.nodes],
            revisions: [...changes.revisions, ...derived.revisions],
            edges: canonicalEdges,
            endEdges: changes.endEdges,
          },
          versions: Object.fromEntries(
            [...touched].map((key) => [
              key,
              {
                before: versions.get(key)!,
                after: versions.get(key)! + 1,
              },
            ]),
          ),
          ...(parsed.management ? { management: parsed.management } : {}),
        };
        await tx.run(
          "CREATE (:WorldReceipt {worldId: $worldId, commitId: $commitId, hash: $hash, data: $data,pendingDelivery:true,placePolicy:true})",
          { worldId, commitId, hash, data: JSON.stringify(receipt) },
        );
        if (storageEffect?.type === "claim")
          await tx.run(
            "MATCH(r:WorldReceipt {worldId:$worldId,commitId:$commitId}) SET r:WorldPickup,r.noticePending=true,r.storageId=$storageId,r.sender=$sender,r.receiver=$receiver,r.pickup=$pickup",
            {
              worldId,
              commitId,
              ...storageEffect,
              pickup: JSON.stringify({
                ...storageEffect,
                at: receipt.committedAt,
                commitId,
              }),
            },
          );
        if (payment) {
          const [escrowId] = reservations.release;
          await tx.run(
            "MATCH(r:WorldReceipt {worldId:$worldId,commitId:$commitId}) SET r:WorldRewardPayment,r.rewardEscrow=$escrowId,r.rewardPaid=$paid",
            {
              worldId,
              commitId,
              escrowId,
              paid: JSON.stringify({
                ...payment,
                escrowId,
                next: reservations.add?.id,
              }),
            },
          );
        }
        if (write) write.created = true;
        return receipt;
      });
    } finally {
      await session.close();
    }
  }
}
