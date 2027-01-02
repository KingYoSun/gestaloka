import type {
  EvidenceEdit,
  EvidenceOption,
  ItemOutcome,
  PlaySelection,
  WorldEdge,
  WorldNode,
} from "@gestaloka/contracts";
import { stateNote } from "@gestaloka/contracts";
import type pg from "pg";
import { AccessError } from "../http/access-error.js";
import { actionExperience, derivedId, isRespawnHome } from "../world/model.js";
import { visibleTo, type readJudgmentScope } from "../world/belongings.js";
import { locationRecords } from "../world/locations.js";
import type { WorldContext } from "../world/store.js";
import type { ChoiceFacts, ChoiceOption } from "./choice-actions.js";
import { digest, evidenceRows } from "./choices.js";
import { readWithin } from "./observation.js";
import { editableStatus, notScenery } from "./status-changes.js";

const unread = () =>
  new AccessError(
    503,
    experienceUnavailable,
    "実演の記録を一時的に読み込めませんでした。選んだ内容は変えずに、時間をおいて同じ操作をやり直してください。申請を送った後なら、新しく申請し直さず、同じ要求を再送してください（CLIでは recover）。",
  );
type Notes = Pick<EvidenceOption, "category" | "tags" | "bookmarked">;

const fold = (value: string) => value.normalize("NFKC").toLowerCase();
const words = new Intl.Segmenter("ja", { granularity: "word" });
const tokens = (s: string) =>
  new Set(
    [...words.segment(fold(s))]
      .filter((x) => x.isWordLike && x.segment.length > 1)
      .map((x) => x.segment),
  );
const content = (e: EvidenceOption) => e.label + " " + (e.detail ?? "");

export async function saveNote(
  pool: Pick<pg.Pool, "query">,
  world: string,
  actor: string,
  edit: EvidenceEdit,
) {
  const patch = {
    tags: edit.tags && [...new Set(edit.tags)],
    category: edit.category,
    bookmarked: edit.bookmarked,
  };
  await pool.query(
    `INSERT INTO player_evidence(world_id,actor_id,record_id,notes)
     VALUES($1,$2,$3,jsonb_strip_nulls($4::jsonb))
     ON CONFLICT (world_id,actor_id,record_id) DO UPDATE SET notes=jsonb_strip_nulls(player_evidence.notes||$4::jsonb)`,
    [world, actor, edit.id, patch],
  );
}

type BookFacts = Pick<
  ChoiceFacts,
  "actor" | "items" | "skills" | "states" | "places"
>;

// 照合用の出所は表示・計量用の候補とは別に持つ。過去の記録に現在の状態を補わない。
export type EvidenceSource = {
  kind:
    | "item"
    | "skill"
    | "state"
    | "itemState"
    | "placeState"
    | "origin"
    | "observation"
    | "experience";
  subjectId: string;
  text: string;
  // 使用効果を除いた本文。状態の照合では、消費の申請で出る効果を今回の変化と比べない。
  plain?: string;
  at: number;
  until?: number;
  holderId?: string;
  observerId?: string;
  through?: number;
  // 保管先の登録だけに添える、記録の対象か、出来事の時に本人がいた場所。
  target?: Named;
  place?: Named;
};
type Named = { id: string; text?: string };

type CurrentState = { relation: WorldEdge; text: string };
type Current = {
  items: {
    id: string;
    since: number;
    basis: string | null;
    definition?: string | undefined;
  }[];
  skills: { id: string; since: number; text: string }[];
  states: CurrentState[];
  placeStates: CurrentState[];
};

type Belongings = NonNullable<
  ReturnType<Awaited<ReturnType<typeof readJudgmentScope>>["get"]>
>;
type PhysicalState = CurrentState & { id: string; relationId: string };

// 本人から読めると確かめた記録だけを受け取り、候補の材料と、由来の照合に使う今の本文を組み立てる。
export function bookMaterials(
  actor: string,
  current: Pick<Belongings, "items" | "skills"> & {
    states: PhysicalState[];
    placeStates: PhysicalState[];
  },
  held: ReadonlyMap<string, number>,
  placeNode: WorldNode | undefined,
) {
  const facts: BookFacts = {
    actor,
    items: current.items.map(
      ({ id, label, count, basis, use, carrySlots, seriesId }) => ({
        id,
        label,
        ...(seriesId && { seriesId }),
        before: count ?? 0,
        count: count ?? 1,
        reserved: held.get(id) ?? 0,
        detail: [
          basis,
          `所持数 ${count ?? 1}`,
          held.get(id) && `取り置き ${held.get(id)}`,
          use && JSON.stringify(use),
        ]
          .filter(Boolean)
          .join(" / "),
        ...(use && { use }),
        ...(carrySlots !== undefined && { carrySlots }),
      }),
    ),
    skills: current.skills.map(({ id, text, name }) => ({
      id,
      label: name || text,
      detail: text,
    })),
    states: current.states.map(({ relationId, text, relation }) => ({
      id: relationId,
      label: text,
      detail: stateNote(relation),
    })),
    places: placeNode
      ? [
          {
            id: placeNode.id,
            label: placeNode.text,
            states: current.placeStates
              .filter((s) => !notScenery.includes(s.relation.text ?? ""))
              .map((s) => ({ id: s.relationId, label: s.text })),
            detail: current.placeStates.map((s) => s.text).join("、"),
          },
        ]
      : [],
  };
  const definitions = new Map(
    current.skills.filter((s) => s.text.trim()).map((s) => [s.id, s.text]),
  );
  for (const item of current.items)
    if (item.definition?.trim()) definitions.set(item.id, item.definition);
  for (const { relation, text, id } of current.states)
    if (
      relation.stateOrigin?.actorId === actor &&
      editableStatus(relation, { id, kind: "script", text }) &&
      text.trim()
    )
      definitions.set(relation.id, text);
  return { facts, definitions };
}

function statusSource(
  kind: "state" | "itemState" | "placeState",
  edge: WorldEdge,
  text: string,
): EvidenceSource {
  return {
    kind,
    subjectId: edge.source,
    at: edge.period.from,
    ...(edge.period.until !== undefined && { until: edge.period.until }),
    text,
  };
}

// 直近の申請の履歴から確定記録との照合まで、実演の読み取りに使える時間の合計（ミリ秒）。旧CLIは一覧全体を15秒で打ち切るので、それより十分に短くする。
export const experienceTimeout = 3000;
export const experienceUnavailable = "EXPERIENCE_UNAVAILABLE";
// 照合する実演の範囲。selected は選んだ分だけを、選んだ記録に実演があり得るときだけ読む。
// all は一覧の全件を照合する。どちらも、読めなければ取得エラーにする。
// partial と skip は、読めない実演を除いた一覧に印を付けて返す。skip は読まずに印を付ける。
export type ExperienceScope = "selected" | "all" | "partial" | "skip";

// BOOKの閲覧も申請も、現在本人からたどれる記録で候補を組み立て直す。整理情報は参照権を与えない。
export async function researchChoices(
  pool: pg.Pool,
  world: string,
  ctx: WorldContext,
  at: number,
  input: Pick<PlaySelection, "evidence" | "picks" | "research"> & {
    template?: string;
  },
  facts: BookFacts,
  // 直近の申請の履歴から挙げた実演。遅れや失敗を、確定記録との照合と同じに扱う。
  recent: () => Promise<Map<string, ChoiceOption>>,
  definitions: Map<string, string>,
  browse: boolean,
  current: Current,
  // 実演の照合だけに使う文脈。遅れや失敗を、ほかの候補の読み取りへ広げない。
  proof: WorldContext,
  scope: ExperienceScope,
) {
  const { actor, items, skills, states, places } = facts;
  const search = input.research;
  const experience = new Map<string, ChoiceOption>();
  const own = new Map([...items, ...skills, ...states].map((e) => [e.id, e]));
  const records = new Map<string, ChoiceOption>();
  const sources = new Map<string, EvidenceSource>();
  const links = new Map<string, string[]>();
  const where = places[0];
  for (const entry of where?.states ?? []) {
    records.set(entry.id, {
      id: entry.id,
      label: where!.label + "の状況",
      detail: entry.label,
    });
    links.set(entry.id, [where!.id]);
  }
  const requested = new Set(input.evidence);
  if (search?.relatedTo) requested.add(search.relatedTo);
  const notes = new Map<string, Notes>();
  const list = async (ids: string[]) => {
    const { rows } = await pool.query<{ record_id: string; notes: Notes }>(
      `SELECT record_id,notes FROM player_evidence WHERE world_id=$1 AND actor_id=$2 AND record_id=ANY($3::uuid[])`,
      [world, actor, ids],
    );
    for (const r of rows) notes.set(r.record_id, r.notes);
  };
  const filter =
    search && (search.bookmarked || search.category || search.tag)
      ? search
      : undefined;
  // ブックマークには通常の候補一覧から外れた過去の記録もある。参照先をページ単位で再確認する。
  const limit = 50;
  let more: string | undefined;
  if (filter || browse) {
    const { rows } = await pool.query<{ record_id: string; notes: Notes }>(
      `SELECT record_id,notes FROM player_evidence WHERE world_id=$1 AND actor_id=$2
    AND ($3::uuid IS NULL OR record_id>$3) AND notes @> $4::jsonb ORDER BY record_id LIMIT $5`,
      [
        world,
        actor,
        search?.after ?? null,
        {
          bookmarked: filter?.bookmarked || undefined,
          category: filter?.category,
          tags: filter?.tag ? [filter.tag] : undefined,
        },
        limit + 1,
      ],
    );
    if (rows.length > limit) more = rows[limit - 1]!.record_id;
    for (const row of rows.slice(0, limit)) {
      requested.add(row.record_id);
      notes.set(row.record_id, row.notes);
    }
  }
  const products = new Map<string, ChoiceOption>();
  const making = input.template === "craft" || input.template === "consume";
  if (making) {
    // 初期候補は従来どおり直近32要求で手元にできた品。購入なども含む。
    const { rows } = await pool.query<{ items: ItemOutcome[] }>(
      "SELECT result->'items' AS items FROM (SELECT result FROM bot_request WHERE world_id=$1 AND actor_id=$2 ORDER BY received_at DESC LIMIT 32) r WHERE jsonb_typeof(result->'items')='array'",
      [world, actor],
    );
    for (const { items } of rows)
      for (const i of items)
        if (i.created && i.holding?.toId === actor)
          products.set(i.itemId, {
            id: i.itemId,
            label: i.label,
            detail: "本人が以前に作った品",
          });
  }
  if (input.template === "craft" || !input.template) {
    // 検索語は提出時には届かない。目標と保存した記録は同じ品IDで本人の成功履歴を引き直す。
    const ids = new Set(
      [...requested].filter((id) => !own.has(id) && !records.has(id)),
    );
    if (input.picks.product) ids.add(input.picks.product);
    const probes = [
      ...[...ids].map((itemId) => ({ itemId })),
      ...(search?.query && (!search.kind || search.kind === "record")
        ? [{ label: search.query }]
        : []),
    ];
    if (probes.length) {
      const { rows } = await pool.query<{
        id: string;
        label: string;
        received_at: Date | null;
        request_id: string;
      }>(
        `SELECT product.* FROM jsonb_array_elements($3::jsonb) AS p(probe)
         CROSS JOIN LATERAL (
           SELECT i->>'itemId' AS id,i->>'label' AS label,b.received_at,b.id AS request_id
           FROM bot_request b CROSS JOIN LATERAL jsonb_array_elements(b.result->'items') AS x(i)
           WHERE b.world_id=$1 AND b.actor_id=$2 AND b.command='update'
             AND b.result->>'state'='accepted' AND b.result->>'commitId' IS NOT NULL
             AND b.outcome->>'success'='true' AND jsonb_typeof(b.outcome->'roll')='number'
             AND jsonb_typeof(b.result->'items')='array'
             AND b.result->'items' @> jsonb_build_array(probe) AND i @> probe
             AND (probe ? 'itemId' OR $4::text IS NULL OR i->>'itemId'>$4)
           ORDER BY i->>'itemId' LIMIT $5
         ) AS product`,
        [
          world,
          actor,
          JSON.stringify(
            probes.map((p) => ({
              ...p,
              created: true,
              holding: { toId: actor },
            })),
          ),
          browse ? (search?.after ?? null) : null,
          limit + 1,
        ],
      );
      for (const { id, label, received_at, request_id } of rows) {
        const product = {
          id,
          label,
          detail:
            "本人の製作記録" +
            (received_at ? `（申請 ${received_at.toISOString()}）` : ""),
        };
        products.set(id, product);
        // 現物と同じID。手持ちの定義を上書きせず、製作目標を実演や加点の資料にはしない。
        if (own.has(id)) continue;
        records.set(id, product);
        links.set(id, [derivedId(request_id + ":experience")]);
      }
    }
  }
  const held = new Map(items.map((i) => [i.id, i]));
  const observation = (edge: WorldEdge) => {
    const detail = edge.text || edge.observation?.aspect;
    if (!detail) return;
    records.set(edge.id, { id: edge.id, label: "本人が観測した記録", detail });
    links.set(edge.id, [edge.target, ...(edge.observation?.sourceIds ?? [])]);
    sources.set(edge.id, {
      kind: "observation",
      observerId: actor,
      subjectId: edge.target,
      at: edge.period.from,
      ...(edge.observation && { through: edge.observation.through }),
      text: detail,
    });
  };
  const itemState = async (edge: WorldEdge) => {
    const parent = held.get(edge.source);
    if (
      !parent ||
      edge.kind !== "status" ||
      edge.role !== "content" ||
      edge.text === "location" ||
      isRespawnHome(edge) ||
      edge.period.from > at ||
      (edge.period.until !== undefined && edge.period.until <= at)
    )
      return;
    const node = await ctx.node(edge.target);
    if (
      node?.kind !== "script" ||
      node.type ||
      node.spawn ||
      !visibleTo(node, actor, true)
    )
      return;
    records.set(edge.id, {
      id: edge.id,
      label: parent.label + "の状態",
      detail: node.text + stateNote(edge),
    });
    links.set(edge.id, [parent.id]);
    sources.set(edge.id, {
      ...statusSource("itemState", edge, node.text + stateNote(edge)),
      holderId: actor,
    });
  };
  const origin = async (item: ChoiceOption) => {
    const first = await ctx.holding(item.id, true);
    if (
      !first?.text ||
      item.detail?.startsWith(first.text) ||
      definitions.get(item.id) !== first.text
    )
      return;
    records.set(first.id, {
      id: first.id,
      label: item.label + "の由来",
      detail: first.text,
    });
    links.set(first.id, [item.id]);
    sources.set(first.id, {
      kind: "origin",
      subjectId: item.id,
      at: first.period.from,
      text: first.text,
    });
  };
  // 照合できなかった実演のID。無効と確定したものと区別し、本人が選んだ分の案内にだけ使う。
  const pending = new Set<string>();
  let unavailable = scope === "skip";
  let left = experienceTimeout;
  const readProof = async <T>(read: () => Promise<T>) => {
    if (unavailable) return;
    const started = Date.now();
    const result = await readWithin(read(), left);
    left -= Date.now() - started;
    unavailable = result === undefined;
    if (unavailable && (scope === "all" || scope === "selected"))
      throw unread();
    return result;
  };
  // 本人が読める確定した出来事だけを実演の候補に残す。
  // 記録がない、読めない、本人のものでない、は区別せずに外す。
  const confirm = async (ids: Iterable<string>) => {
    const wanted = [...new Set(ids)].filter((id) => !sources.has(id));
    if (!wanted.length) return;
    const found = await readProof(() =>
      Promise.all([
        proof.nodes(wanted),
        proof.outgoingRelations(wanted, "happen", at, at, false, "in"),
      ]),
    );
    for (const id of wanted) {
      const entry = experience.get(id);
      experience.delete(id);
      own.delete(id);
      if (!found) {
        pending.add(id);
        continue;
      }
      const node = found[0].get(id);
      const owner = found[1]
        .get(id)
        ?.find((e) => e.source === actor && e.text === actionExperience);
      if (
        node?.kind !== "event" ||
        node.period.from > at ||
        node.appearances?.length ||
        !visibleTo(node, actor, true) ||
        !owner
      )
        continue;
      // 同席者も観察結果を受け取るが、観察した本人の実演とは区別する。
      const witnessed = owner.id === derivedId(id + ":happen:" + actor);
      sources.set(id, {
        kind: witnessed ? "observation" : "experience",
        subjectId: id,
        at: node.period.from,
        ...(witnessed ? { observerId: actor } : { holderId: actor }),
        text: node.text,
      });
      const row = entry ?? { id, label: "本人の実演", detail: node.text };
      experience.set(id, row);
      own.set(id, row);
    }
  };
  const unknown = [...requested].filter(
    (id) => !own.has(id) && !records.has(id),
  );
  const edges = await ctx.edges(unknown);
  // 残りの指定は、実演のIDかもしれない。
  const events = unknown.filter((id) => !edges.has(id));
  if (scope !== "selected" || events.length)
    for (const [id, entry] of (await readProof(recent)) ?? [])
      if (scope !== "selected" || events.includes(id))
        experience.set(id, entry);
  await confirm([...experience.keys(), ...events]);
  for (const id of requested) {
    if (own.has(id) || records.has(id)) continue;
    const edge = edges.get(id);
    if (!edge) continue;
    if (edge.kind === "see" && edge.source === actor && edge.period.from <= at)
      observation(edge);
    else if (edge.kind === "status") await itemState(edge);
    else if (edge.kind === "has" && held.has(edge.target))
      await origin(held.get(edge.target)!);
  }
  const anchor = search?.relatedTo;
  const source = anchor && (own.get(anchor) ?? records.get(anchor));
  if (anchor && !source)
    throw pending.has(anchor)
      ? unread()
      : new AccessError(
          409,
          "EVIDENCE_UNAVAILABLE",
          "調べる起点が見つかりません。本人が読める候補を選び直してください。",
        );
  const focus = source
    ? [source]
    : Object.values(input.picks).flatMap((id) => own.get(id) ?? []);
  const related = new Set(
    focus.flatMap((e) => [e.id, ...(links.get(e.id) ?? [])]),
  );
  if (search) {
    for (const item of focus.filter((e) => held.has(e.id))) {
      await origin(item);
      for (const edge of await ctx.relations(item.id, "status", "out", at, at))
        await itemState(edge);
    }
    const query = search.query ?? focus.map(content).join(" ");
    if (query || focus.length) {
      const found = await readProof(() =>
        proof.relevantExperiences(
          actor,
          at,
          query,
          focus.map((e) => e.id),
        ),
      );
      const hits = found?.filter((hit) => !hit.state) ?? [];
      await confirm(hits.map(({ id }) => id).filter((id) => !own.has(id)));
      for (const hit of hits) {
        if (hit.sharedReferences.length)
          links.set(
            hit.id,
            hit.sharedReferences.map((r) => r.id),
          );
      }
    }
    if (!filter && (!search.kind || search.kind === "record")) {
      if (search.query) {
        const history = await ctx.sceneObservations(actor, at, search.query);
        for (const { edge } of history.items) observation(edge);
      }
      for (const edge of await ctx.historyPage(
        actor,
        "see",
        at,
        undefined,
        undefined,
        anchor,
      ))
        observation(edge);
    }
  }
  await list(
    filter
      ? [...input.evidence, ...Object.values(input.picks)].filter(
          (id) => own.has(id) || records.has(id),
        )
      : [...own.keys(), ...records.keys()],
  );
  const experiences = [...experience.values()],
    extra = [...records.values()];
  return {
    experiences,
    records: extra,
    products: [...products.values()],
    pending,
    display,
    sourcesFor,
  };
  async function sourcesFor(selected: readonly ChoiceOption[]) {
    const ids = new Set(selected.map((e) => e.id));
    for (const { id, since, basis, definition } of current.items) {
      if (!ids.has(id)) continue;
      const item = held.get(id)!;
      // 受け渡しの経緯は品の性質の裏付けにしない。由来は別に選ぶ。
      const plain = [
        item.label,
        basis === definition && basis,
        `所持数 ${item.count}`,
        item.reserved && `取り置き ${item.reserved}`,
      ]
        .filter(Boolean)
        .join(" / ");
      sources.set(id, {
        kind: "item",
        subjectId: id,
        holderId: actor,
        at: since,
        text: plain,
        ...(item.use && {
          plain,
          text: plain + " / " + JSON.stringify(item.use),
        }),
      });
    }
    for (const { id, since, text } of current.skills)
      if (ids.has(id))
        sources.set(id, {
          kind: "skill",
          subjectId: id,
          holderId: actor,
          at: since,
          text,
        });
    for (const { relation, text } of current.states)
      if (ids.has(relation.id))
        sources.set(
          relation.id,
          statusSource("state", relation, text + stateNote(relation)),
        );
    for (const { relation, text } of current.placeStates)
      if (ids.has(relation.id))
        sources.set(relation.id, statusSource("placeState", relation, text));
    const result = new Map<string, EvidenceSource>();
    for (const id of ids) {
      const source = sources.get(id);
      if (source)
        result.set(
          id,
          input.picks.product === "grant"
            ? { ...source, ...(await subject(id, source)) }
            : source,
        );
    }
    return result;
  }
  // 出来事の正本は対象を持たないので、その時に本人がいた場所で示す。移動と同じ時点なら、どちらの場所かは決めない。
  // 名前は本人が今読めるものだけを添える。
  async function subject(id: string, { kind, subjectId, at }: EvidenceSource) {
    const event =
      subjectId === id && (kind === "experience" || kind === "observation");
    const [location] = event ? await locationRecords(ctx, actor, at) : [];
    const target = event
      ? location && location.at < at && location.directPlaceId
      : subjectId;
    if (!target) return;
    const node = await ctx.node(target);
    const named = {
      id: target,
      ...(node?.kind === "existence" &&
        visibleTo(node, actor, true) && { text: node.text }),
    };
    return event ? { place: named } : { target: named };
  }
  function display(
    rows: EvidenceOption[] = evidenceRows(facts, experiences, extra),
    selected: readonly ChoiceOption[] = [],
    mandatory: string[] = [],
  ) {
    const chosen = new Set(selected.map((x) => x.id));
    const context = tokens(focus.map(content).join(" "));
    const matches = rows.flatMap((raw) => {
      // BOOKでは通常候補と保存済みの候補をID順に合流し、未読の整理情報を飛び越えない。
      if (
        browse &&
        ((search?.after && raw.id <= search.after) || (more && raw.id > more))
      )
        return [];
      const meta = notes.get(raw.id);
      const required = mandatory.includes(raw.id);
      const summarizableText = definitions.get(raw.id);
      const e: EvidenceOption = {
        ...raw,
        ...meta,
        sourceVersion: digest([raw, summarizableText]),
        ...(summarizableText && { summarizableText }),
        ...(required && { required }),
      };
      const pinned = chosen.has(e.id);
      if (!pinned && filter && !notes.has(e.id)) return [];
      if (
        !pinned &&
        search &&
        ((search.kind && e.kind !== search.kind) ||
          (search.bookmarked && !e.bookmarked) ||
          (search.tag && !e.tags?.includes(search.tag)) ||
          (search.category && e.category !== search.category) ||
          (search.query &&
            !fold(
              [content(e), e.category, ...(e.tags ?? [])].join(" "),
            ).includes(fold(search.query))))
      )
        return [];
      const direct =
        related.has(e.id) || links.get(e.id)?.some((id) => related.has(id));
      const score = context.size
        ? [...tokens(content(e))].filter((w) => context.has(w)).length
        : 0;
      if (!pinned && anchor && ((!direct && !score) || e.id === anchor))
        return [];
      if (direct || score)
        e.reason = direct
          ? "選んだ対象に結び付く記録"
          : "説明に共通する語がある記録";
      return [{ e, rank: direct ? Number.MAX_SAFE_INTEGER : score, pinned }];
    });
    const sorted = matches.sort(
      (a, b) => (!browse && b.rank - a.rank) || a.e.id.localeCompare(b.e.id),
    );
    const rest = sorted.filter((r) => !r.pinned);
    const offset =
      !browse && !filter && search?.after
        ? rest.findIndex((x) => x.e.id === search.after) + 1
        : 0;
    if (!browse && !filter && search?.after && !offset)
      throw unavailable
        ? unread()
        : new AccessError(
            409,
            "CHOICE_CHANGED",
            "一覧が変わりました。先頭から検索し直してください。",
          );
    const page = search ? rest.slice(offset, offset + limit) : rest;
    const next = offset + page.length < rest.length ? page.at(-1)!.e.id : more;
    return {
      items: [...sorted.filter((r) => r.pinned), ...page].map((r) => r.e),
      ...(next && { next }),
      ...(unavailable && { experienceState: "unavailable" as const }),
    };
  }
}
