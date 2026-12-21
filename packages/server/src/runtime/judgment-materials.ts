import {
  judgmentTailNames,
  judgmentKeyword,
  namedIn,
  judgmentShortId as shortId,
} from "../world/judgment-semantic.js";
import { skillHeading } from "../world/model.js";
import { selection } from "../llm/selection.js";

type RecordValue = Record<string, unknown>;
type Request = {
  text: string;
  craft?: { learners: readonly string[] };
  effect?: unknown;
  subjects?: readonly string[];
  opponents?: readonly string[];
  // 現在地が同じだけの経験と、状態変更・観察の対象を直接指す経験を分ける。
  targets?: readonly string[];
  requiredIds?: ReadonlySet<string>;
  // 本人の実績を裏付けに使う判定（技能の習得・発展など）。
  practiceWorld?: string;
  // 申請文がIDで指した記録（ADR-202）。
  pointed?: ReadonlySet<string>;
};
export type JudgmentSelection = {
  request: Request;
  requiredIds: ReadonlySet<string>;
  ranks?: ReadonlyMap<string, number> | undefined;
  fixed?: number;
};
type BasisField = "basis" | "held" | "origin";
type Candidate = {
  kind: "root" | "state" | "skill" | "item" | "storage" | "basis";
  owner: string;
  evidence: unknown;
  ids: string[];
  name: string;
  parent?: Candidate;
  basisField?: BasisField;
  supplements?: Candidate[];
};
type HoldingGroups = Map<Candidate, Candidate[]>;

const bytes = (data: unknown) =>
  Buffer.byteLength(JSON.stringify(data) ?? "null");
const record = (value: unknown): RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
const string = (value: unknown) => (typeof value === "string" ? value : "");
const array = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
export { shortId, normalize as normalizeMaterialText };

// 品名またはIDが一度だけ現れた場合に、その直後の数を読む。単位や消費の有無は判定しない。
export function mentionedCount(body: string, name: string) {
  const tail = body.split(name);
  const quantity =
    tail.length === 2 &&
    /^\s*(?:×|x|を)?\s*([0-9]+)(?![0-9.,])/u.exec(tail[1]!);
  return quantity ? Number(quantity[1]) : undefined;
}

function setBasis(value: unknown, field: BasisField, basis: unknown) {
  const data = record(value);
  return field === "basis"
    ? { ...data, basis }
    : { ...data, [field]: { ...record(data[field]), basis } };
}

function materialRows(materials: unknown[]) {
  const candidates: Candidate[] = [];
  const rows = materials.map((value) => {
    const fact = record(value);
    const node = record(fact.node);
    const owner = string(node.id) || string(fact.id);
    const row = (
      kind: Candidate["kind"],
      evidence: unknown,
      parent?: Candidate,
      basisField?: BasisField,
    ): Candidate => {
      const data = record(evidence);
      const ids = [
        data.id,
        data.relationId,
        record(data.node).id,
        data.experienceRequest,
      ]
        .map(string)
        .filter(Boolean);
      const name =
        string(data.name) ||
        string(data.label) ||
        string(record(data.node).name);
      const title =
        kind === "skill" ? skillHeading(string(data.text))?.[1] : "";
      const fields: BasisField[] =
        kind === "root"
          ? ["held", "origin"]
          : kind === "item"
            ? ["basis", "origin"]
            : kind === "skill"
              ? ["basis"]
              : [];
      const notes = fields.flatMap((field) => {
        const basis =
          field === "basis" ? data.basis : record(data[field]).basis;
        return string(basis) || string(record(basis).preview)
          ? [{ field, basis }]
          : [];
      });
      const candidate: Candidate = {
        kind,
        owner,
        evidence: notes.reduce<unknown>(
          (value, { field }) => setBasis(value, field, null),
          evidence,
        ),
        ids,
        name: normalize(
          name ||
            title ||
            // 出来事や状態の記録の本文は名前として照合しない。
            (kind === "root" && node.kind === "existence"
              ? string(node.text)
              : ""),
        ),
        ...(parent ? { parent } : {}),
        ...(basisField ? { basisField } : {}),
      };
      candidates.push(candidate);
      if (notes.length)
        candidate.supplements = notes.map(({ field, basis }) =>
          row("basis", basis, candidate, field),
        );
      return candidate;
    };
    const belongings = record(fact.belongings);
    const root = row(
      "root",
      owner
        ? {
            ...fact,
            ...(Array.isArray(fact.states) ? { states: [] } : {}),
            ...(typeof fact.omittedStates === "number"
              ? {
                  omittedStates: fact.omittedStates + array(fact.states).length,
                }
              : {}),
            ...(fact.belongings
              ? {
                  belongings: {
                    ...belongings,
                    items: [],
                    skills: [],
                    storages: [],
                  },
                }
              : {}),
          }
        : value,
    );
    const states = array(fact.states).map((state) => row("state", state, root));
    const skills = array(belongings.skills).map((skill) =>
      row("skill", skill, root),
    );
    const items = array(belongings.items).map((item) =>
      row("item", item, root),
    );
    const storages = array(belongings.storages).map((value) => {
      const { items, ...header } = record(value);
      const storage = row("storage", { ...header, items: [] }, root);
      const stock = array(items).map((value) => row("item", value, storage));
      return { storage, stock };
    });
    return { root, states, belongings, items, skills, storages };
  });
  const pack = (selected: ReadonlySet<Candidate>) => {
    const explain = (row: Candidate) =>
      row.supplements?.reduce(
        (value, note) =>
          selected.has(note)
            ? setBasis(value, note.basisField!, note.evidence)
            : value,
        row.evidence,
      ) ?? row.evidence;
    const keep = (rows: Candidate[]) =>
      rows.filter((row) => selected.has(row)).map(explain);
    return rows.flatMap(
      ({ root, states, belongings, items, skills, storages }) => {
        if (!selected.has(root)) return [];
        const value = explain(root);
        const fact = record(value);
        if (!Object.hasOwn(fact, "node")) return [value];
        const keptStates = keep(states);
        return [
          {
            ...fact,
            ...(Array.isArray(fact.states) ? { states: keptStates } : {}),
            ...(typeof fact.omittedStates === "number"
              ? { omittedStates: fact.omittedStates - keptStates.length }
              : {}),
            ...(fact.belongings
              ? {
                  belongings: {
                    ...belongings,
                    items: keep(items),
                    skills: keep(skills),
                    storages: storages.flatMap(({ storage, stock }) => {
                      return selected.has(storage)
                        ? [{ ...record(storage.evidence), items: keep(stock) }]
                        : [];
                    }),
                  },
                }
              : {}),
          },
        ];
      },
    );
  };
  return { candidates, pack };
}

function sameHoldings(candidates: Candidate[]) {
  const byHolding = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const { parent } = candidate;
    if (candidate.kind !== "item" || !parent) continue;
    const item = record(candidate.evidence);
    const holder =
      parent.kind === "storage"
        ? string(record(parent.evidence).id)
        : parent.kind === "root"
          ? candidate.owner
          : "";
    if (
      !holder ||
      item.ground ||
      !string(item.id) ||
      !string(item.judgmentEdgeId)
    )
      continue;
    // Both read paths must carry the same holding, preview, and version.
    const key = JSON.stringify([
      holder,
      item,
      candidate.supplements?.map((c) => c.evidence),
    ]);
    const matching = byHolding.get(key);
    if (matching) matching.push(candidate);
    else byHolding.set(key, [candidate]);
  }

  const groups: HoldingGroups = new Map();
  for (const items of byHolding.values()) {
    if (items.length < 2) continue;
    for (const item of items) groups.set(item, items);
    for (const field of ["basis", "origin"]) {
      const notes = items.flatMap(
        (item) => item.supplements?.filter((c) => c.basisField === field) ?? [],
      );
      for (const note of notes) groups.set(note, notes);
    }
  }
  return groups;
}

function withParents(candidates: Iterable<Candidate>, groups?: HoldingGroups) {
  const selected = new Set(candidates);
  for (const candidate of selected) {
    for (const row of groups?.get(candidate) ?? []) selected.add(row);
    if (candidate.parent) selected.add(candidate.parent);
  }
  return selected;
}

function rootOf(candidate: Candidate): Candidate {
  return candidate.parent ? rootOf(candidate.parent) : candidate;
}

function requiredRows(
  candidates: Candidate[],
  request: Request,
  requiredIds: ReadonlySet<string>,
) {
  const input = normalize(
    `${request.text}\n${JSON.stringify(request.effect) ?? ""}`,
  );
  const words = new Set(
    input.match(
      /@[a-f0-9]{8}\b|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gu,
    ),
  );
  // 名前が同じ資料と、名前の後ろ側だけで当たった資料は、持ち主ごとに資料の並び順で上限まで必須にする（ADR-173）。
  const counts = new Map<string, number>();
  const pinned = withParents(
    candidates.filter(({ ids, name, kind, owner }) => {
      if (
        kind === "root" &&
        (!owner ||
          request.subjects?.includes(owner) ||
          (!request.subjects && !request.requiredIds))
      )
        return true;
      if (
        ids.some(
          (id) =>
            requiredIds.has(id) ||
            request.requiredIds?.has(id) ||
            words.has(id) ||
            words.has(shortId(id)),
        )
      )
        return true;
      if (
        request.craft &&
        kind === "item" &&
        name.length === 1 &&
        normalize(request.text).includes(name)
      )
        return true;
      const found = namedIn(name, input);
      if (!found) return false;
      const key = `${kind === "root" ? "" : owner}\n${found === true ? name : ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return counts.get(key)! <= judgmentTailNames;
    }),
  );
  for (const candidate of candidates) {
    if (
      pinned.has(rootOf(candidate)) &&
      (array(record(candidate.evidence).commandRestrictions).length > 0 ||
        record(candidate.evidence).judgmentLocation === true)
    )
      pinned.add(candidate);
  }
  // 申請が指した記録に付いた状態と、必須になった技能・物品の名前を本文に含む主体の状態は、
  // 持ち主ごとに資料の並び順で上限まで必須にする（ADR-202）。
  const names = [...pinned].flatMap(({ kind, name }) =>
    (kind === "skill" || kind === "item") && name.length > 1 ? [name] : [],
  );
  const kept = new Map<string, number>();
  for (const candidate of candidates) {
    const { kind, owner, evidence } = candidate;
    if (kind !== "state" || pinned.has(candidate)) continue;
    const text = normalize(string(record(record(evidence).node).text));
    if (
      !request.pointed?.has(owner) &&
      !(
        request.subjects?.includes(owner) &&
        names.some((name) => text.includes(name))
      )
    )
      continue;
    kept.set(owner, (kept.get(owner) ?? 0) + 1);
    if (kept.get(owner)! <= judgmentTailNames) pinned.add(candidate);
  }
  return withParents(pinned);
}

const searchWords = new Intl.Segmenter("ja", { granularity: "word" });

function shortlist(
  candidates: Candidate[],
  request: Request,
  pinned: Set<Candidate>,
  groups: HoldingGroups,
  ranks?: ReadonlyMap<string, number>,
) {
  const effect = record(request.effect);
  // 観察対象の持ち物のうち、閲覧確認を通って別行にも載った品には成立時の文がある。
  const focus = new Set(request.targets);
  if (request.targets) {
    for (const c of candidates) {
      if (
        c.kind === "item" &&
        c.parent?.kind === "root" &&
        request.targets.includes(c.owner)
      )
        focus.add(string(record(c.evidence).id));
    }
  }
  const nodes = [...array(effect.nodes), ...array(effect.revisions)];
  const withState = new Set(
    candidates.filter((c) => c.kind === "state").map((c) => c.owner),
  );
  // 保管先を指す申請ではその中身も候補にする。現在地であるだけでは全品を採らない。
  const namedStores = new Set(
    request.craft
      ? candidates.filter(
          (c) =>
            c.kind === "storage" &&
            ((c.name && normalize(request.text).includes(c.name)) ||
              c.ids.some(
                (id) =>
                  request.text.includes(id) ||
                  request.text.includes(shortId(id)),
              )),
        )
      : [],
  );
  const materialNames = new Set(
    request.craft
      ? [...pinned]
          .filter((c) => c.kind === "item" && c.name)
          .map((c) => c.name)
      : [],
  );
  const input = [
    request.text,
    ...materialNames,
    string(effect.state),
    ...[...nodes, ...array(effect.edges)].map((value) =>
      string(record(value).text),
    ),
  ].join("\n");
  const named = new Set(
    [
      ...nodes.map((value) => string(record(value).text)),
      ...candidates
        .filter((candidate) =>
          candidate.ids.some((id) => request.requiredIds?.has(id)),
        )
        .map(({ name }) => name),
    ].flatMap((text) =>
      Array.from(searchWords.segment(normalize(text)))
        .filter(
          ({ isWordLike, segment }) =>
            isWordLike && /^\p{Script=Han}$/u.test(segment),
        )
        .map(({ segment }) => segment),
    ),
  );
  const words = [
    ...new Set(
      Array.from(searchWords.segment(normalize(input)))
        .filter(
          ({ isWordLike, segment }) =>
            isWordLike &&
            judgmentKeyword(segment) &&
            (segment.length > 1 || named.has(segment)),
        )
        .map(({ segment }) => segment),
    ),
  ].slice(0, 64);
  return candidates
    .flatMap((candidate, position) => {
      if (pinned.has(candidate)) return [];
      const row =
        candidate.parent && candidate.kind === "basis"
          ? candidate.parent
          : candidate;
      const data = record(row.evidence);
      const shared = array(data.sharedReferences);
      const direct =
        shared.some(
          (ref) =>
            record(ref).match === "sameId" &&
            (!request.targets ||
              focus.has(string(record(ref).id)) ||
              request.requiredIds?.has(string(record(ref).id)) ||
              request.pointed?.has(string(record(ref).id))),
        ) ||
        array(data.about).some(
          (id) => typeof id === "string" && request.requiredIds?.has(id),
        ) ||
        (row.kind === "state" &&
          [effect.targetId].flat().includes(row.owner)) ||
        (focus.has(row.owner) &&
          row.kind !== "storage" &&
          row.parent?.kind !== "storage");
      const material =
        request.craft &&
        row.kind === "item" &&
        ((row.parent && namedStores.has(row.parent)) ||
          (row.parent?.kind === "root" &&
            request.craft.learners.includes(row.owner)) ||
          data.judgmentTruncated === true ||
          materialNames.has(row.name) ||
          row.ids.some((id) => withState.has(id)));
      // 相手の手持ちの品は抵抗に関わり得る。語が一致しなくても、枠が余れば残す。
      const opposing =
        row.kind === "item" &&
        row.parent?.kind === "root" &&
        request.opponents?.includes(row.owner);
      const series = shared.some((ref) => record(ref).match === "sameSeries");
      const text = normalize(JSON.stringify(candidate.evidence));
      const matches = words.filter((word) => text.includes(word)).length;
      const similarity = Math.max(
        0,
        ...row.ids.map((id) => ranks?.get(id) ?? 0),
      );
      const experience = !!data.experiencedBy || !!data.confirmedAction;
      const evidence =
        experience &&
        (!request.targets ||
          !shared.length ||
          data.experienceRequest ||
          shared.some((ref) => record(ref).countBefore !== undefined));
      const state = candidate.kind === "state";
      const note =
        candidate.kind === "basis" &&
        (pinned.has(row) || (!request.craft && groups.has(row)));
      if (
        !direct &&
        !material &&
        !opposing &&
        !series &&
        !matches &&
        !similarity &&
        !state &&
        !note &&
        !evidence &&
        row.kind !== "skill" &&
        (request.craft || !groups.has(row))
      )
        return [];
      // 自由文の状態は申請に書かれていない不利な条件も含めて先に試す。
      // 確定経験の同点では、当該案の検索結果の並びを保つ。
      return [
        {
          candidate,
          tier: state ? 3 : note ? 2 : experience ? 1 : 0,
          link: direct ? 2 : series ? 1 : 0,
          matches,
          similarity,
          order: experience ? position : 0,
          key: [row.owner, row.kind, ...row.ids, candidate.basisField].join(
            ":",
          ),
        },
      ];
    })
    .sort(
      (a, b) =>
        b.tier - a.tier ||
        b.link - a.link ||
        b.matches - a.matches ||
        b.similarity - a.similarity ||
        a.order - b.order ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
}

export async function selectJudgmentMaterials({
  materials,
  requiredIds,
  requests,
  ranks,
  wholeFiltered = false,
  experiences = [],
  budget = 24 * 1024,
  measure = bytes,
  onFiltered,
  hydrate,
  previewComplete = !hydrate,
}: {
  materials: unknown[];
  requiredIds: ReadonlySet<string>;
  requests: readonly Request[];
  ranks?: ReadonlyMap<string, number>;
  wholeFiltered?: boolean;
  experiences?: readonly unknown[][];
  budget?: number;
  measure?: (
    materials: unknown[],
    requestIndex: number,
    filtered: boolean,
    requiredOnly?: boolean,
  ) => number;
  onFiltered?: (requestIndex: number) => void;
  hydrate?: (materials: unknown[], requestIndex: number) => Promise<unknown[]>;
  previewComplete?: boolean;
}): Promise<(unknown[] | undefined)[]> {
  const packets = [];
  for (const [i, request] of requests.entries()) {
    const all = experiences[i]?.length
      ? [...materials, ...experiences[i]!]
      : materials;
    const restore = async (
      packet: unknown[],
      filtered: boolean,
      requiredOnly = false,
    ) => {
      const full = hydrate ? await hydrate(packet, i) : packet;
      return measure(full, i, filtered, requiredOnly) <= budget
        ? full
        : undefined;
    };
    const player = selection.getStore()?.actor;
    if (player) {
      // 必須の対象・手段、当事者の現状と相手の抵抗だけ。本文の語や余った容量で補わない。
      const ids = new Set([
        ...requiredIds,
        ...(request.subjects ?? []),
        ...(request.targets ?? []),
        ...(request.requiredIds ?? []),
        ...(request.pointed ?? []),
      ]);
      const { candidates, pack } = materialRows(all);
      const fixed = withParents(
        candidates.filter(
          (c) =>
            c.ids.some((id) => ids.has(id)) ||
            (c.kind === "root" &&
              (!c.owner ||
                record(c.evidence).holder === player ||
                record(c.evidence).experienceRequest)) ||
            (c.parent?.kind === "root" &&
              request.opponents?.includes(c.owner) &&
              (c.kind === "item" || c.kind === "skill")),
        ),
        sameHoldings(candidates),
      );
      for (const row of fixed) {
        if (row.ids.some((id) => ids.has(id)))
          for (const note of row.supplements ?? []) fixed.add(note);
      }
      for (const row of candidates)
        if (row.kind === "state" && row.parent && fixed.has(row.parent))
          fixed.add(row);
      packets.push(await restore(pack(fixed), true, true));
      continue;
    }
    if (
      !request.craft &&
      !request.targets &&
      previewComplete &&
      !wholeFiltered &&
      !ranks?.size &&
      measure(all, i, false) <= budget
    ) {
      const packet = await restore(all, false);
      if (packet) {
        packets.push(packet);
        continue;
      }
    }
    const { candidates, pack } = materialRows(all);
    const groups = sameHoldings(candidates);
    const pinned = withParents(
      requiredRows(candidates, request, requiredIds),
      groups,
    );
    // 必須行は一括で照合する。省略のない候補は選別を終えてから一度だけ正本を読む。
    const fit = async (rows: Set<Candidate>) => {
      const packet = pack(rows);
      if (measure(packet, i, true, rows === pinned) > budget) return;
      return previewComplete ? packet : restore(packet, true, rows === pinned);
    };
    const ranked = shortlist(candidates, request, pinned, groups, ranks);
    if (request.craft && previewComplete && !wholeFiltered && !ranks?.size) {
      // 枠に余裕がある場合も、製作に無関係な手持ちと現場の品を取り除く。
      const selected = withParents(
        [...pinned, ...ranked.map((c) => c.candidate)],
        groups,
      );
      const preview = await fit(selected);
      const complete = preview && (await restore(preview, true));
      if (complete) {
        packets.push(complete);
        continue;
      }
    }
    let chosen = pinned;
    let packet = await fit(chosen);
    if (packet) {
      for (const { candidate } of ranked) {
        if (chosen.has(candidate)) continue;
        const next = withParents([...chosen, candidate], groups);
        const trial = await fit(next);
        if (!trial) continue;
        chosen = next;
        packet = trial;
      }
      if (previewComplete) packet = await restore(packet, true);
      if (packet) onFiltered?.(i);
    }
    packets.push(packet);
  }
  return packets;
}
