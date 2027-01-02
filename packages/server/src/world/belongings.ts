import { balance } from "../runtime/rules.js";
import { z } from "zod";
import {
  derivedId,
  itemDefinitionId,
  isRespawnHome,
  type Change,
  type WorldEdge,
  type WorldNode,
} from "./model.js";
import type {
  JudgmentPreview,
  Lease,
  WorldContext,
  WorldStore,
} from "./store.js";
import type { Dependency } from "./store.js";
import { directPlaces } from "./locations.js";
import {
  carryBonus,
  InventoryCapacityExceeded,
  inventoryStackKey,
  itemSlots,
  unitsPerSlot,
} from "./inventory.js";

// 物品・保管先・技能の事実はhasで表す。役割なしは物品を持つこと（持つ存在の物であること）、
// useは家・場所の保管先の登録、skillは技能。要約と持つ存在の一意性は確定処理が保つ。
// 所在地はlocate操作で同じ原子的確定を使い、statusのlocation記録として保存する。
export { BelongingOp } from "@gestaloka/contracts";
import { BelongingOp } from "@gestaloka/contracts";
export class BelongingRejected extends Error {}
export const stoneLabel = (name: string) => name + "の召喚石";
// 製作記録のうち、作った人が書いた性質・用途。工程と材料の記録は判定でだけ使い、読む人には性質だけを見せる（ADR-238）。
export const craftedProperty = (text?: string | null) =>
  /^製作記録。.*?性質・用途は「(.*?)」。(?:「[^\n]*?」から「[^\n]*?」が\d+個残る。)*(?:\n技能「.*)?$/s.exec(
    text ?? "",
  )?.[1];
// モデルは操作を1件ずつJSON文字列で返す。操作の形を応答スキーマへ並べると、
// 行動解決の構造化出力が文法の上限を超えるため、形は実行側で検証する。
export function belongingOps(texts: readonly string[]) {
  try {
    return z
      .array(BelongingOp)
      .parse(texts.map((text) => JSON.parse(text) as unknown));
  } catch (error) {
    throw new BelongingRejected(
      `操作の形式が不正です: ${error instanceof Error ? error.message : ""}`,
    );
  }
}

const LATEST = Number.MAX_SAFE_INTEGER;

// 物品を持つこと・保管先・技能・要約と所在地は、用途別の操作だけが記録・終了する。
// 自由な差分がそれらを含むかを、追加する関係と終了する関係から判定する。
export async function belongingEdges(
  context: WorldContext,
  changes: Change,
  ended: readonly WorldEdge[],
) {
  const kinds = new Map(changes.nodes.map((node) => [node.id, node.kind]));
  for (const edge of [...changes.edges, ...ended])
    if (
      (edge.kind === "has" &&
        (edge.role !== undefined ||
          (kinds.get(edge.target) ??
            (await context.node(edge.target))?.kind) === "existence")) ||
      (edge.kind === "status" &&
        edge.role === "content" &&
        edge.text === "location")
    )
      return true;
  return false;
}

// 所持の開始・終了と説明の改訂は別の出来事。最初の改訂から現物が持つ
// script に現在の本文を置く。所持の関係には取得時の文をそのまま残す。
export function addItemDefinition(
  changes: Change,
  item: string,
  text: string,
  at: number,
) {
  const id = itemDefinitionId(item);
  changes.nodes.push({ kind: "script", id, text });
  changes.edges.push({
    kind: "has",
    id: derivedId(id + ":has"),
    source: item,
    role: "summary",
    target: id,
    period: { from: at },
  });
}

async function revisedItems(context: WorldContext, ids: string[]) {
  const scripts = await context.nodes(ids.map(itemDefinitionId));
  return new Map(
    ids.flatMap((id) => {
      const script = scripts.get(itemDefinitionId(id));
      return script?.kind === "script" ? [[id, script.text] as const] : [];
    }),
  );
}

// 持ち主に見える文。改訂した説明、なければ成立時の文を使う。分けた品は分割元の成立時の文を引き継ぐ。
async function visibleTexts(context: WorldContext, ids: string[]) {
  const [definitions, first] = await Promise.all([
    revisedItems(context, ids),
    context.holdings(ids, true),
  ]);
  const origins = await context.edges(
    [...first.values()].flatMap((e) => e.splitDescription?.originEdge ?? []),
  );
  return new Map(
    ids.map((id) => {
      const edge = first.get(id),
        split = edge?.splitDescription;
      return [
        id,
        definitions.get(id) ??
          (split ? origins.get(split.originEdge ?? "") : edge)?.text,
      ] as const;
    }),
  );
}

// 分割元とその時点をたどる。ページごとに現在の所持と閲覧範囲を確認する。
export type DescriptionCursor = { source: string; at: number; after?: string };

export async function readItemDescription(
  context: WorldContext,
  actor: string,
  item: string,
  now: number,
  cursor?: DescriptionCursor,
  note?: (edge: WorldEdge) => Promise<string>,
  // 本人がいる場所に置かれ、手が届く品（ADR-178）と、登録した保管先・今いる場所。持ち主でなくても読める。
  readable = false,
  readers: readonly string[] = [actor],
) {
  if (
    (!readable && (await context.holding(item))?.source !== actor) ||
    (await context.node(item))?.kind !== "existence"
  )
    return;
  const first = await context.holding(item, true);
  const definition = await context.node(itemDefinitionId(item));
  const states: string[] = [],
    inherited: string[] = [];
  let next: DescriptionCursor | undefined = cursor ?? { source: item, at: now };
  let remaining = 50;
  // 状態の少ない束でも、1ページで調べる分割元は一定数にする。
  for (let depth = 0; next && remaining && depth < 4; depth++) {
    const { source, at, after }: DescriptionCursor = next;
    // 場所の行き来の記述は、場所に付いた状態ではないので読まない。
    const edges = await context.relations(source, "status", "out", at, at, {
      after,
      limit: remaining + 1,
      omitRoutes: true,
    });
    const page = edges.slice(0, remaining);
    for (const edge of page) {
      if (
        edge.role !== "content" ||
        edge.text === "location" ||
        isRespawnHome(edge)
      )
        continue;
      const current = await context.node(edge.target);
      if (
        !current ||
        !readers.every((reader) => visibleTo(current, reader, true))
      )
        continue;
      const node =
        source === item ? current : await context.node(edge.target, at);
      if (
        current.kind === "script" &&
        !current.type &&
        !current.spawn &&
        node?.kind === "script" &&
        !node.type &&
        !node.spawn &&
        readers.every((reader) => visibleTo(node, reader, true))
      ) {
        if (source === item)
          states.push(node.text + ((await note?.(edge)) ?? ""));
        else inherited.push(node.text);
      }
    }
    if (edges.length > remaining) {
      next = { source, at, after: page.at(-1)!.id };
      break;
    }
    remaining -= edges.length;
    const start: WorldEdge | undefined =
      source === item ? first : await context.holding(source, true);
    next = start?.splitDescription
      ? { source: start.splitDescription.source, at: start.period.from }
      : undefined;
  }
  const origin = first?.splitDescription
    ? first.splitDescription.originEdge &&
      (await context.edge(first.splitDescription.originEdge))?.text
    : first?.text;
  await context.validate();
  return {
    origin: origin ?? null,
    ...(definition?.kind === "script" && { definition: definition.text }),
    states,
    inherited,
    next,
  };
}

// サーバーが動かす人物の手番に渡す、手持ちの品の本文の字数の上限。1品は書類1枚を
// 読み切れる長さ、1手番の合計は手番の入力(約20万字)を1割も増やさない長さにする。
export const itemTextLimit = 4000;
export const turnTextLimit = 12000;

// 持ち主が読める本文を、offset字目からlimit字まで返す。pageは状態の続きのページ。
// 残りがあれば、続きを読む位置をtruncatedとともに返す。
export async function readItemText(
  context: WorldContext,
  actor: string,
  item: string,
  now: number,
  limit = itemTextLimit,
  offset = 0,
  page = 0,
) {
  let description = await readItemDescription(context, actor, item, now);
  for (let i = 0; description && i < page; i++)
    description =
      description.next &&
      (await readItemDescription(context, actor, item, now, description.next));
  if (!description) return;
  let skip = offset,
    room = limit,
    length = 0;
  const take = (text: string) => {
    length += text.length;
    const part = text.slice(skip, skip + room);
    skip = Math.max(0, skip - text.length);
    room -= part.length;
    return part;
  };
  const origin = take(
    page ? "" : (description.definition ?? description.origin ?? ""),
  );
  const states = description.states.map(take).filter(Boolean);
  const inherited = description.inherited.map(take).filter(Boolean);
  if (!length && !description.next) return;
  const end = offset + limit - room;
  return {
    ...(origin ? { origin } : {}),
    states,
    inherited,
    ...(end < length
      ? { truncated: true as const, length, offset: end, page }
      : description.next
        ? { truncated: true as const, length, offset: 0, page: page + 1 }
        : {}),
  };
}

// 手持ちの品に本文を添える。新しく手にした品から、1手番の上限まで入れる。
export async function withItemTexts<T extends { id: string; since: number }>(
  context: WorldContext,
  actor: string,
  items: T[],
  now: number,
) {
  let room = turnTextLimit;
  const texts = new Map<string, object>();
  for (const { id } of [...items].sort((x, y) => y.since - x.since)) {
    const text = await readItemText(
      context,
      actor,
      id,
      now,
      Math.min(itemTextLimit, room),
    );
    if (!text) continue;
    room -= [text.origin ?? "", ...text.states, ...text.inherited].join(
      "",
    ).length;
    texts.set(id, text);
  }
  return items.map((item) =>
    texts.has(item.id) ? { ...item, text: texts.get(item.id) } : item,
  );
}

export type MoveDetails = Map<
  string,
  Map<string, { itemId: string; count: number; merged?: true }>
>;

// 操作を差分へ変える。進行中のシーンは世界内の時点が互いにずれるため、終了・改訂する
// 記録より前の時点を指定された場合は、その記録の時点まで確定時点を進める。
export async function planBelongings(
  context: WorldContext,
  commitId: string,
  requestedAt: number,
  // leaves は、消費しても手元に残る品の呼称（ADR-177）。node は、成立時に決まった届く物品。
  ops: readonly (BelongingOp & {
    node?: WorldNode;
    leaves?: string;
  })[],
  destinations?: Map<string, string>,
  privateSource?: string,
  moveDetails?: MoveDetails,
) {
  const change: Change = { nodes: [], revisions: [], edges: [], endEdges: [] };
  const released = new Set<string>();
  let at = requestedAt;
  const incoming = async (target: string) =>
    (await context.relations(target, "has", "in", LATEST)).filter(
      (edge) => edge.role !== "summary",
    );
  const has = (
    key: string,
    source: string,
    target: string,
    role?: WorldEdge["role"],
    text?: string,
    splitDescription?: WorldEdge["splitDescription"],
  ) =>
    change.edges.push({
      id: derivedId(`${commitId}:${key}`),
      kind: "has",
      source,
      target,
      ...(role ? { role } : {}),
      ...(text ? { text } : {}),
      ...(splitDescription ? { splitDescription } : {}),
      period: { from: requestedAt },
    });
  const end = (edges: WorldEdge[]) => {
    at = Math.max(at, ...edges.map((edge) => edge.period.from));
    change.endEdges.push(...edges.map((edge) => edge.id));
    for (const edge of edges) if (!edge.role) released.add(edge.target);
  };
  // 同じ確定で改訂する物品・技能。個数の増減はここに重ね、ノードごとに一度だけ改訂する。
  const revised = new Map<string, WorldNode>();
  const current = async (id: string) =>
    revised.get(id) ?? (await context.node(id));
  const revise = async (node: WorldNode) => {
    at = Math.max(at, (await context.latestTime(node.id)) ?? 0);
    revised.set(node.id, node);
  };
  // 物品からcount個を取り分ける。全部を指すときはtrueを返し、物品そのものを扱わせる。
  const take = async (id: string, count: number | undefined) => {
    const node = await current(id);
    if (count === undefined) return true;
    const left =
      node?.kind === "existence" ? await balance(node.count ?? 1, count) : null;
    if (left === null || node?.kind !== "existence")
      throw new BelongingRejected("指定した個数の物品がありません");
    if (left === 0) return true;
    await revise({ ...node, count: left });
    return false;
  };
  let stackSize: number | undefined;
  // holderが持つ、itemと呼称と系列が同じ個数つきの物品。あれば、そこへ足して物品を増やさない。
  // describedを渡したときは、持ち主に見える文も同じ物品に限る（ADR-236）。
  const stackFor = async (
    item: WorldNode,
    holder: string,
    skip: ReadonlySet<string>,
    described?: { text: string | undefined },
  ) => {
    if (item.kind !== "existence" || !item.count) return;
    const standard = (stackSize ??= (await context.inventoryLimits())
      .unitsPerSlot);
    const key = inventoryStackKey(item, standard, holder);
    const same = (
      node: WorldNode,
    ): node is Extract<WorldNode, { kind: "existence" }> =>
      node.kind === "existence" &&
      !skip.has(node.id) &&
      inventoryStackKey(node, standard, holder) === key;
    for (const node of change.nodes) {
      const edge = change.edges.find(
        (edge) =>
          !edge.role && edge.target === node.id && edge.source === holder,
      );
      if (
        edge &&
        same(node) &&
        (!described ||
          described.text ===
            (partTexts.has(node.id) ? partTexts.get(node.id) : edge.text))
      )
        return node;
    }
    const matches = await context.mergeCandidates(holder, key!, [
      ...skip,
      ...released,
      ...revised.keys(),
    ]);
    const texts =
      described &&
      (await visibleTexts(context, [...matches, ...revised.keys()]));
    const alike = (id: string) =>
      !described || described.text === texts!.get(id);
    const match = matches.find(alike);
    const found = match && (await current(match));
    if (found) return same(found) ? found : undefined;
    for (const node of revised.values())
      if (
        same(node) &&
        alike(node.id) &&
        !released.has(node.id) &&
        !(await context.isBundled(node.id, holder)) &&
        (await incoming(node.id)).some(
          (edge) => !edge.role && edge.source === holder,
        )
      )
        return node;
  };
  // 束に個数を足す。個数のない品は1個と数える。同じ確定で作る物品なら、作る内容を差し替える。
  const grow = async (
    node: Extract<WorldNode, { kind: "existence" }>,
    count: number,
  ) => {
    const total = await balance(node.count ?? 1, count, true);
    if (total === null)
      throw new BelongingRejected("まとめた個数が扱える範囲を超えます");
    const grown = { ...node, count: total };
    const added = change.nodes.findIndex((made) => made.id === node.id);
    if (added >= 0) change.nodes[added] = grown;
    else await revise(grown);
    return grown.id;
  };
  // この確定で分ける取り分の、持ち主に見える文。所持の関係の文は受け渡しの経緯なので使えない。
  const partTexts = new Map<string, string | undefined>();
  // 移す物品の取り分。最後に差分へ変える。
  const parts: {
    key: string;
    item: string;
    count?: number;
    to: string;
    into?: string;
    basis: string;
  }[] = [];
  for (const [index, op] of ops.entries()) {
    if (
      op.type === "locate" &&
      ops
        .slice(index + 1)
        .some(
          (next) => next.type === "locate" && next.subjectId === op.subjectId,
        )
    )
      continue;
    switch (op.type) {
      case "locate": {
        const direct =
          op.directPlaceId ??
          (new Set(op.aboutIds).size === 1 ? op.aboutIds[0] : undefined);
        // 滞在先の決まらない所在では、道・探索・接触・ホームが使えない（ADR-041）。
        if (!direct)
          throw new BelongingRejected(
            `「${op.text}」がどの場所か決まっていません。記録にある場所のIDを1つ指定してください`,
          );
        // 直接の滞在先は、aboutIdsに書かれていなくても所在の参照に含める。
        const ids = [...new Set([...op.aboutIds, direct])];
        // 所在の本文は、直接の滞在先の呼び名にする。移動の申請の文は使わない。
        const text = (await context.node(direct))?.text ?? op.text;
        const { latest, last, active } = await context.locations(op.subjectId);
        at = Math.max(at, last);
        if (
          active.length === 1 &&
          active[0]!.period.from === latest &&
          (await context.node(active[0]!.target))?.text === text
        ) {
          const about = (
            await context.relations(active[0]!.target, "status", "out", LATEST)
          ).filter((e) => e.role === "about");
          if (
            JSON.stringify(about.map((e) => e.target).sort()) ===
              JSON.stringify(ids.sort()) &&
            about.find((e) => e.text === "direct-place")?.target === direct
          )
            break;
        }
        for (const edge of active) {
          end([edge]);
          end(
            (
              await context.relations(edge.target, "status", "out", LATEST)
            ).filter((e) => e.role === "about"),
          );
        }
        const node = derivedId(`${commitId}:${index}:node`);
        change.nodes.push({ id: node, kind: "script", text });
        change.edges.push({
          id: derivedId(`${node}:content`),
          kind: "status",
          role: "content",
          source: op.subjectId,
          target: node,
          text: "location",
          period: { from: at },
        });
        for (const target of ids)
          change.edges.push({
            id: derivedId(`${node}:${target}`),
            kind: "status",
            role: "about",
            source: node,
            target,
            ...(target === direct ? { text: "direct-place" } : {}),
            period: { from: at },
          });
        break;
      }
      case "create":
      case "learn": {
        const node = op.node?.id ?? derivedId(`${commitId}:${index}:node`);
        if (op.type === "learn") {
          for (const id of op.consumeSkillIds ?? []) {
            const skill = (await incoming(id)).find(
              (edge) => edge.source === op.person && edge.role === "skill",
            );
            if (!skill || change.endEdges.includes(skill.id))
              throw new BelongingRejected(
                "消費する元技能には、本人が現在習得している別々の技能を指定してください",
              );
            end([skill]);
          }
          // 本人が同じ本文の技能を持っていれば、新しく作らずその技能として扱う。
          if (
            await context.hasSkillText(
              op.person,
              op.text,
              change.endEdges,
              revised,
            )
          )
            break;
          change.nodes.push({
            id: node,
            kind: "script",
            text: op.text,
            ...(op.name ? { name: op.name } : {}),
            ...(op.consumeSkillIds?.length
              ? { derivedFromSkills: op.consumeSkillIds }
              : {}),
          });
          has(`${index}:skill`, op.person, node, "skill", op.basis);
          break;
        }
        change.nodes.push(
          op.node ?? {
            id: node,
            kind: "existence",
            text: op.label,
            ...(op.summons ? { summons: op.summons } : {}),
            ...(op.use ? { use: op.use } : {}),
            ...(op.carrySlots !== undefined && { carrySlots: op.carrySlots }),
            ...(op.count ? { count: op.count } : {}),
          },
        );
        has(`${index}:hold`, op.holder, node, undefined, op.basis);
        break;
      }
      case "move": {
        if (
          ((await incoming(op.item)).find((edge) => !edge.role)?.source ??
            null) !== op.from
        )
          throw new BelongingRejected("物品の現在の所在が指定と異なります");
        // 個数の省略を全部と読むと、一部のつもりの申請が束ごと移る（#746）。
        const stack = await current(op.item);
        if (
          op.count === undefined &&
          stack?.kind === "existence" &&
          (stack.count ?? 0) > 1
        )
          throw new BelongingRejected(
            `個数のある物品はcountを指定してください。全部なら${stack.count}です`,
          );
        // 同じ持ち主のもとにある、呼称と中身が同じ品へ重ねる（#1206、ADR-189）。
        if (op.into) {
          const standard = (stackSize ??= (await context.inventoryLimits())
            .unitsPerSlot);
          // 中に物を入れた品と、バンドルに入った品は重ねない。
          const contents = async (node: WorldNode | undefined) => {
            if (
              node?.kind !== "existence" ||
              (await context.isBundled(node.id, op.to)) ||
              (await context.relations(node.id, "has", "out", LATEST)).some(
                (edge) => !edge.role,
              )
            )
              return;
            const states = await context.relations(
              node.id,
              "status",
              "out",
              LATEST,
            );
            const texts = await context.nodes(states.map((e) => e.target));
            return JSON.stringify([
              inventoryStackKey({ ...node, count: 1 }, standard, op.to),
              states
                .map((e) => [e.role, e.text, texts.get(e.target)?.text])
                .sort(),
            ]);
          };
          const holder = (await incoming(op.into)).find(
            (edge) => !edge.role,
          )?.source;
          const same =
            op.from === op.to &&
            holder === op.to &&
            op.item !== op.into &&
            (await contents(stack));
          if (!same || same !== (await contents(await current(op.into))))
            throw new BelongingRejected(
              "まとめられるのは、同じ持ち主のもとにある、呼称と中身（状態・効果）が同じ品だけです。中に物を入れた品はまとめられません。保管先のバンドルに入った品は、外してからまとめてください",
            );
        }
        parts.push({
          key: `${index}:${op.item}`,
          item: op.item,
          ...((await take(op.item, op.count)) ? {} : { count: op.count! }),
          to: op.to,
          ...(op.into ? { into: op.into } : {}),
          basis: op.basis,
        });
        break;
      }
      case "grant":
      case "revoke": {
        const uses = (await incoming(op.storage)).filter(
          (edge) => edge.role === "use" && edge.source === op.person,
        );
        if (op.type === "revoke") end(uses);
        else if (!uses.length)
          has(`${index}:use`, op.person, op.storage, "use", op.basis);
        break;
      }
      case "update": {
        const node = await current(op.id),
          facts = await incoming(op.id);
        if (!node || !facts.length)
          throw new BelongingRejected("物品または技能が見つかりません");
        if (op.count && node.kind !== "existence")
          throw new BelongingRejected("個数は物品にだけ指定できます");
        await revise({
          ...node,
          ...(op.text ? { text: op.text } : {}),
          ...(op.count ? { count: op.count } : {}),
        } as WorldNode);
        if (!op.basis) break;
        const skills = facts.filter((edge) => edge.role === "skill");
        end(skills);
        for (const edge of skills)
          has(`${index}:${edge.source}`, edge.source, op.id, "skill", op.basis);
        break;
      }
      case "consume": {
        const node = await current(op.id);
        const whole = await take(op.id, op.count);
        // 消費しても残る品は、所持を終えずに呼称を改める。効果は次の消費で判定し直す。
        // 一部だけを消費したときは、残る品を同じ持ち主に新しく作る。
        // 持ち主が同じ呼称の個数つきの品を持っていれば、そこへ足す（#1138）。
        let kept = false;
        if (op.leaves && node?.kind === "existence") {
          const rest: WorldNode = whole
            ? { ...node, text: op.leaves }
            : {
                id: derivedId(`${commitId}:${op.id}:leaves`),
                kind: "existence",
                text: op.leaves,
                count: op.count!,
              };
          delete rest.use;
          const held = (await incoming(op.id)).find((edge) => !edge.role);
          const stack =
            held && (await stackFor(rest, held.source, new Set([op.id])));
          if (stack) {
            const mergedId = await grow(stack, rest.count!);
            destinations?.set(`${op.id}:leaves`, mergedId);
          } else if (whole) {
            await revise(rest);
            kept = true;
          } else {
            change.nodes.push(rest);
            if (held)
              has(
                `${op.id}:leaves`,
                held.source,
                rest.id,
                undefined,
                held.text,
              );
            else {
              // 発見物の一部を使った場合、残品も同じ期限まで同じ場所に残す。
              for (const edge of await context.relations(
                op.id,
                "status",
                "in",
                Date.now(),
                LATEST,
              ))
                if (edge.role === "about" && edge.text === "ground-item") {
                  at = Math.max(at, edge.period.from);
                  change.edges.push({
                    ...edge,
                    id: derivedId(`${commitId}:${edge.id}:leaves`),
                    target: rest.id,
                  });
                }
            }
          }
        }
        // 使い切った物は、持つ関係と、発見物として場所に残す関係を終える。
        if (whole && !kept)
          end([
            ...(await incoming(op.id)),
            ...(
              await context.relations(op.id, "status", "in", Date.now(), LATEST)
            ).filter((e) => e.role === "about" && e.text === "ground-item"),
          ]);
      }
    }
  }
  const moving = new Set(parts.map((part) => part.item));
  for (const part of parts) {
    const privatePayment = part.item === privateSource;
    const source = (await current(part.item))!,
      held = (await incoming(part.item)).filter((edge) => !edge.role),
      count =
        part.count ?? (source.kind === "existence" ? source.count : undefined);
    const recordDestination = (itemId: string, merged?: true) => {
      destinations?.set(part.item, itemId);
      if (!moveDetails) return;
      let recipients = moveDetails.get(part.item);
      if (!recipients) {
        recipients = new Map();
        moveDetails.set(part.item, recipients);
      }
      recipients.set(part.to, {
        itemId,
        count: (recipients.get(part.to)?.count ?? 0) + (count ?? 1),
        ...(merged && { merged }),
      });
    };
    if (part.into) {
      const into = (await current(part.into)) as Extract<
        WorldNode,
        { kind: "existence" }
      >;
      if (destinations || moveDetails)
        recordDestination(await grow(into, count ?? 1));
      if (!part.count) end(held);
      continue;
    }
    // 非公開の支払元の文は受け取り側に残らないので、受け渡しの文で照合する。
    // 系列品は1つずつ区別しないので、文を問わない。
    const described =
      source.kind === "existence" && source.seriesId
        ? undefined
        : {
            text: privatePayment
              ? part.basis
              : (await visibleTexts(context, [part.item])).get(part.item),
          };
    // 移った先に、呼称・系列・見える文が同じ個数つきの物品があれば、そこへ足して物品を増やさない。
    const stack =
      count && !(await context.isBundled(part.item, held[0]?.source))
        ? await stackFor(
            { ...source, count } as WorldNode,
            part.to,
            new Set([...moving, ...released]),
            described,
          )
        : undefined;
    if (stack) {
      const mergedId = await grow(stack, count!);
      recordDestination(mergedId, true);
      if (!part.count) end(await incoming(part.item));
    } else if (part.count || privatePayment) {
      // 非公開の支払元と受け取り側の物品は、全数が移るときも別のIDにする。
      const node = derivedId(`${commitId}:${part.key}:part`);
      if (described) partTexts.set(node, described.text);
      recordDestination(node);
      change.nodes.push({
        id: node,
        kind: "existence",
        text: source.text,
        ...(source.kind === "existence" && source.summons
          ? { summons: source.summons }
          : {}),
        ...(source.kind === "existence" && source.count ? { count } : {}),
        ...(source.kind === "existence" && source.seriesId
          ? { seriesId: source.seriesId }
          : {}),
        ...(source.kind === "existence" && source.unitsPerSlot !== undefined
          ? { unitsPerSlot: source.unitsPerSlot }
          : {}),
        ...(source.kind === "existence" && source.use
          ? { use: source.use }
          : {}),
      });
      const first = privatePayment
        ? undefined
        : await context.holding(part.item, true);
      if (!privatePayment) {
        const definition = await context.node(itemDefinitionId(part.item));
        if (definition?.kind === "script")
          addItemDefinition(change, node, definition.text, at);
      }
      has(
        `${part.key}:hold`,
        part.to,
        node,
        undefined,
        part.basis,
        privatePayment
          ? undefined
          : {
              source: part.item,
              originEdge: first?.splitDescription
                ? first.splitDescription.originEdge
                : (first?.id ?? null),
            },
      );
      if (!part.count) end(held);
    } else {
      recordDestination(part.item);
      end(held);
      has(`${part.key}:hold`, part.to, part.item, undefined, part.basis);
    }
  }
  change.revisions.push(...revised.values());
  for (const edge of change.edges) edge.period = { ...edge.period, from: at };
  return { at, changes: change };
}

export async function checkBelongingCapacity(
  context: WorldContext,
  requestId: string,
  at: number,
  changes: Change,
  operations: readonly BelongingOp[],
  deferSkills = false,
) {
  try {
    await context.checkInventory(changes, { deferSkills });
  } catch (error) {
    if (!(error instanceof InventoryCapacityExceeded)) throw error;
    const reaches = async (start: string) => {
      const seen = new Set<string>();
      let id: string | undefined = start;
      while (id && !seen.has(id)) {
        if (id === error.capacity.holderId) return true;
        seen.add(id);
        id = (await context.relations(id, "has", "in", LATEST)).find(
          (edge) => !edge.role,
        )?.source;
      }
      return false;
    };
    for (const [index, op] of operations.entries()) {
      if (op.type !== "move" && op.type !== "create" && op.type !== "update")
        continue;
      const itemId =
        op.type === "move"
          ? op.item
          : op.type === "update"
            ? op.id
            : derivedId(`${requestId}:${index}:node`);
      const item =
        op.type === "create" ? undefined : await context.node(itemId);
      const previousCount =
        op.type === "update" && item?.kind === "existence"
          ? (item.count ?? 0)
          : 0;
      const holder =
        op.type === "move"
          ? op.to
          : op.type === "create"
            ? op.holder
            : (await context.relations(itemId, "has", "in", LATEST)).find(
                (edge) => !edge.role,
              )?.source;
      const requestedCount =
        op.type === "update"
          ? (op.count ?? 0) - previousCount
          : (op.count ??
            (item?.kind === "existence" ? item.count : undefined) ??
            1);
      if (!holder || requestedCount <= 0 || !(await reaches(holder))) continue;
      let low = 0,
        high = requestedCount;
      const fits = async (count: number) => {
        const plan = await planBelongings(
          context,
          requestId,
          at,
          operations.map((other) =>
            other === op ? { ...op, count: previousCount + count } : other,
          ),
        );
        try {
          await context.checkInventory(plan.changes, { deferSkills });
          return true;
        } catch (failure) {
          if (!(failure instanceof InventoryCapacityExceeded)) throw failure;
          return false;
        }
      };
      while (high - low > 1) {
        const count = low + Math.floor((high - low) / 2);
        if (await fits(count)) low = count;
        else high = count;
      }
      if (
        op.type === "move" &&
        item?.kind === "existence" &&
        item.count &&
        op.from &&
        (await reaches(op.from))
      ) {
        const size = unitsPerSlot(
          item,
          (await context.inventoryLimits()).unitsPerSlot,
        );
        if (size !== "unlimited" && size > 1) {
          // 同じ保持者の中で分けると、移動前後の端数で合計枠が上下する。
          // 端数が変わる区間ごとに、指定数を下回る最大の候補を試す。
          const destinations = new Map<string, string>();
          const plan = await planBelongings(
            context,
            requestId,
            at,
            operations,
            destinations,
          );
          const dest = [...plan.changes.nodes, ...plan.changes.revisions].find(
            (n) => n.id === destinations.get(op.item),
          );
          const previous =
            dest?.kind === "existence" && dest.count
              ? dest.count - requestedCount
              : 0;
          const upper = requestedCount - 1;
          const remainders = [
            upper % size,
            0,
            size - 1,
            (item.count % size) - 1,
            size - (previous % size),
          ];
          const candidates = remainders
            .filter((r) => r >= 0 && r < size)
            .map((r) => {
              const inBlock = upper - (upper % size) + r;
              return inBlock <= upper ? inBlock : inBlock - size;
            });
          for (const count of [...new Set(candidates)].sort((a, b) => b - a))
            if (count > low && (await fits(count))) {
              low = count;
              break;
            }
        }
      }
      error.item = {
        itemId,
        requestedCount,
        maxAcceptableCount: low,
      };
      error.message = `${op.type === "create" ? op.label : (item?.text ?? "この品")}はあと${low}個まで持てます。`;
      break;
    }
    throw error;
  }
}

// 同じcommitIdの再送には保存済みの結果を返す。競合はWorldConflictとして呼出し側へ返る。
export async function changeBelongings(
  store: WorldStore,
  lease: Lease,
  input: {
    commitId: string;
    at: number;
    ops: unknown;
    nodes?: Change["nodes"];
    dependencies?: readonly Dependency[];
  },
) {
  const ops = z.array(BelongingOp).min(1).parse(input.ops);
  const prior = await store.receipt(lease.worldId, input.commitId);
  if (prior) return prior;
  const context = store.context(lease.worldId, input.dependencies),
    planned = await planBelongings(context, input.commitId, input.at, ops);
  if (input.nodes?.some((node) => node.kind === "existence" && node.summons))
    throw new BelongingRejected("召喚石は生成判定で作成してください");
  if (input.nodes?.some((node) => node.kind === "existence" && node.seriesId))
    throw new BelongingRejected("物品へ系列を付けるには管理者の確定が必要です");
  planned.changes.nodes.unshift(...(input.nodes ?? []));
  return store.commit(
    lease,
    context,
    {
      commitId: input.commitId,
      ...planned,
    },
    true,
  );
}

// 物品の呼称と、個数つきなら個数。
// 設定した閲覧範囲。省いた記録には出さない。
const shown = (node: WorldNode | undefined) =>
  node && "viewers" in node && node.viewers !== undefined
    ? { viewers: node.viewers }
    : {};
const labelled = (node: WorldNode | undefined) => ({
  label: node?.text ?? "",
  ...(node?.kind === "existence" && node.summons
    ? { summons: node.summons }
    : {}),
  ...(node?.kind === "existence" && node.count ? { count: node.count } : {}),
  ...(node?.kind === "existence" && node.use ? { use: node.use } : {}),
  ...(node?.kind === "existence" && node.carrySlots !== undefined
    ? { carrySlots: node.carrySlots }
    : {}),
  ...(node?.kind === "existence" && node.seriesId
    ? { seriesId: node.seriesId }
    : {}),
  ...shown(node),
});

const judgmentDetail = (
  node?: JudgmentPreview<WorldNode>,
  edge?: JudgmentPreview<WorldEdge>,
) => ({
  ...(node ? { judgmentNodeId: node.id } : {}),
  ...(edge ? { judgmentEdgeId: edge.id } : {}),
  ...(node?.judgmentTruncated || edge?.judgmentTruncated
    ? { judgmentTruncated: true as const }
    : {}),
});

const itemFact = (
  node: JudgmentPreview<WorldNode>,
  edge: JudgmentPreview<WorldEdge>,
  ground = false,
  preview = false,
  definition?: string,
) => ({
  id: node.id,
  ...labelled(node),
  ...(ground ? { ground: true as const } : {}),
  basis: ground ? null : (definition ?? edge.text ?? null),
  since: edge.period.from,
  ...(preview
    ? judgmentDetail(node, ground || definition ? undefined : edge)
    : {}),
});

const skillFact = (
  edge: JudgmentPreview<WorldEdge>,
  node: JudgmentPreview<WorldNode> | undefined,
  preview = false,
) => ({
  id: edge.target,
  text: node?.text ?? "",
  ...(node?.kind === "script" && node.name ? { name: node.name } : {}),
  ...shown(node),
  basis: edge.text ?? null,
  since: edge.period.from,
  ...(preview ? judgmentDetail(node, edge) : {}),
});

// 判定の起点に限定して関係をまとめて読む。保管先の中身を読むのは登録者と明示された保管先だけ。
export async function readJudgmentScope(
  context: WorldContext,
  subjects: readonly string[],
  places: readonly string[],
  storageOwners: readonly string[],
  storageIds: readonly string[] = [],
  preview = false,
  read = (ids: Iterable<string>, kind: "has" | "status", at: number) =>
    context.outgoingRelations(ids, kind, at, at, preview),
) {
  const roots = [...new Set([...subjects, ...places, ...storageIds])];
  const [holdings, placeStates] = await Promise.all([
    read(roots, "has", LATEST),
    read(places, "status", LATEST),
  ]);
  const registered = new Map(
    storageOwners.map((id) => [
      id,
      (holdings.get(id) ?? []).filter((edge) => edge.role === "use"),
    ]),
  );
  const groundStates = [...placeStates.values()].flatMap((edges) =>
    edges
      .filter((edge) => edge.role === "content" && edge.text === "ground")
      .map((edge) => edge.target),
  );
  const [storageHeld, placements] = await Promise.all([
    read(
      [...registered.values()]
        .flat()
        .map((edge) => edge.target)
        .filter((id) => !holdings.has(id)),
      "has",
      LATEST,
    ),
    // 期限のある発見物は、期限の前だけ読む。
    read(groundStates, "status", Date.now()),
  ]);
  for (const [storage, edges] of storageHeld) holdings.set(storage, edges);
  const ground = [...placements.values()].flat();
  const nodes = await context.nodes(
    [
      ...[...holdings.values()]
        .flat()
        .filter(
          (edge) => !edge.role || edge.role === "use" || edge.role === "skill",
        )
        .map((edge) => edge.target),
      ...ground
        .filter((edge) => edge.role === "about" && edge.text === "ground-item")
        .map((edge) => edge.target),
    ],
    preview,
  );
  // 品に書かれた内容は、成立時の持つ関係の文にある。出し入れや受け渡しで今の関係が替わった品には、
  // 移動の回数によらず成立時の1件を添える（#1321）。場所にある品は外から中身が見えるとは限らないので、
  // 人物の手持ちと、本人が使える保管先の中身に限る。
  const readable = new Set([
    ...subjects,
    ...storageIds,
    ...[...registered.values()].flat().map((edge) => edge.target),
  ]);
  const readableItems = [...readable]
    .flatMap((id) => holdings.get(id) ?? [])
    .filter((e) => !e.role && nodes.get(e.target)?.kind === "existence")
    .map((e) => e.target);
  const definitions = await revisedItems(context, readableItems);
  const origins = await context.holdings(
    readableItems.filter((id) => !definitions.has(id)),
    true,
    preview,
  );
  // 分割した現物は、受け渡しではなく分割元の成立時の本文を短縮対象にする。
  const sources = preview
    ? undefined
    : await context.edges(
        [...origins.values()].flatMap(
          (e) => e.splitDescription?.originEdge ?? [],
        ),
      );
  const items = (
    edges: readonly JudgmentPreview<WorldEdge>[],
    onGround = false,
  ) =>
    edges.flatMap((edge) => {
      const node = nodes.get(edge.target);
      const initial = origins.get(edge.target);
      const first =
        sources && initial?.splitDescription
          ? initial.splitDescription.originEdge
            ? sources.get(initial.splitDescription.originEdge)
            : undefined
          : initial;
      const definition = definitions.get(edge.target);
      return node?.kind === "existence"
        ? [
            {
              ...itemFact(node, edge, onGround, preview, definition),
              ...(!preview && { definition: definition ?? first?.text }),
              ...(preview && first?.text && first.id !== edge.id
                ? {
                    origin: {
                      basis: first.text,
                      since: first.period.from,
                      ...judgmentDetail(undefined, first),
                    },
                  }
                : {}),
            },
          ]
        : [];
    });
  const owned = (id: string) =>
    items((holdings.get(id) ?? []).filter((edge) => !edge.role));
  for (const edges of holdings.values())
    edges.sort(
      (a, b) => a.period.from - b.period.from || a.id.localeCompare(b.id),
    );
  return new Map(
    roots.map((id) => {
      const here = (placeStates.get(id) ?? [])
        .filter((edge) => edge.role === "content" && edge.text === "ground")
        .flatMap((edge) => placements.get(edge.target) ?? [])
        .filter((edge) => edge.role === "about" && edge.text === "ground-item");
      return [
        id,
        {
          items: [
            ...new Map(
              [...items(here, true), ...owned(id)].map((row) => [row.id, row]),
            ).values(),
          ],
          storages: (registered.get(id) ?? []).map(({ target }) => {
            const node = nodes.get(target);
            return {
              id: target,
              ...labelled(node),
              items: owned(target),
              ...(preview ? judgmentDetail(node) : {}),
            };
          }),
          skills: (holdings.get(id) ?? [])
            .filter((edge) => edge.role === "skill")
            .map((edge) => skillFact(edge, nodes.get(edge.target), preview)),
        },
      ];
    }),
  );
}

function itemUsage(
  node: Extract<WorldNode, { kind: "existence" }>,
  standard: number,
  contentsSlots: number,
) {
  const slots = itemSlots(node, standard);
  return {
    slots,
    totalSlots: slots + contentsSlots,
    ...(node.count ? { unitsPerSlot: unitsPerSlot(node, standard) } : {}),
  };
}

export async function readInventoryContents(
  context: WorldContext,
  actor: string,
  container: string,
  after?: string,
  states?: (id: string) => Promise<string[]>,
) {
  const page = await context.inventoryContents(actor, container, after);
  if (!page) return;
  return {
    items: await Promise.all(
      page.items.map(async ({ node, contentsSlots }) => ({
        id: node.id,
        label: node.text,
        ...(node.count ? { count: node.count } : {}),
        ...itemUsage(node, page.limits.unitsPerSlot, contentsSlots),
        ...(page.isBundle && states ? { states: await states(node.id) } : {}),
      })),
    ),
    next: page.next,
  };
}

// 本人以外の参加者が読めるか。範囲を省いた記録は、種類ごとの既定(open)に従う。
export const visibleTo = (
  node: WorldNode | undefined,
  viewer: string,
  open: boolean,
) => {
  const viewers = node && "viewers" in node ? node.viewers : undefined;
  return viewers === undefined
    ? open
    : viewers === "all" || viewers.includes(viewer);
};

// その場にいる相手が手にしている物。保管先の中身は外から見えないものとして含めない。
// viewerを渡すと、その参加者が読める物だけを返す。
export async function heldItems(
  context: WorldContext,
  holder: string,
  at = LATEST,
  viewer?: string | readonly string[],
  preview = false,
) {
  const held = (await context.relations(holder, "has", "out", at)).filter(
    (edge) => !edge.role,
  );
  if (
    !held.length ||
    (await context.relations(holder, "has", "in", at)).some(
      (edge) => edge.role === "use",
    )
  )
    return [];
  const nodes =
    at === LATEST
      ? await context.nodes(
          held.map(({ target }) => target),
          preview,
        )
      : undefined;
  const items = [];
  for (const edge of held) {
    const node = nodes
      ? nodes.get(edge.target)
      : await context.node(edge.target, at);
    if (
      node?.kind === "existence" &&
      [viewer ?? []].flat().every((id) => visibleTo(node, id, true))
    )
      items.push({
        id: edge.target,
        ...labelled(node),
        ...(preview ? judgmentDetail(node) : {}),
      });
  }
  return items;
}

// 取得は関係を読むだけで、観測や世界内の出来事を追加しない。
// viewerを渡すと、その参加者が読める物・保管先・技能だけを返す。
export async function readBelongings(
  context: WorldContext,
  subject: string,
  at = LATEST,
  viewer?: string,
  includeCapacity = !viewer && at === LATEST,
) {
  const limits = includeCapacity ? await context.inventoryLimits() : undefined;
  const facts = async (
    holder: string,
    role: WorldEdge["role"],
    loose = false,
  ) =>
    (loose
      ? await context.looseStorageItems(holder)
      : (await context.relations(holder, "has", "out", at)).filter(
          (edge) => edge.role === role,
        )
    )
      // 成立した順に並べる。
      .sort(
        (x, y) => x.period.from - y.period.from || x.id.localeCompare(y.id),
      );
  // 現在の読み取りでは、関係の先を1回でまとめて読む。件数ぶんの往復をしない。
  const targets = async (edges: WorldEdge[]) => {
    const nodes =
      at === LATEST
        ? await context.nodes(edges.map(({ target }) => target))
        : undefined;
    return async (id: string) =>
      nodes ? nodes.get(id) : await context.node(id, at);
  };
  const contents = async (holder: string, storage = false) => {
    const held = [];
    const edges = await facts(holder, undefined, storage && !!limits);
    const target = await targets(edges);
    for (const edge of edges) {
      const node = await target(edge.target);
      if (
        node?.kind !== "existence" ||
        (viewer && !visibleTo(node, viewer, true))
      )
        continue;
      held.push({ node, edge });
    }
    const definitions =
      at === LATEST
        ? await revisedItems(
            context,
            held.map((x) => x.node.id),
          )
        : undefined;
    const totals = limits
      ? await context.inventorySlotTotals(holder, [
          holder,
          ...held.map(({ node }) => node.id),
        ])
      : undefined;
    return {
      items: held.map(({ node, edge }) => ({
        ...itemFact(
          node,
          edge,
          false,
          false,
          definitions?.get(node.id) ?? craftedProperty(edge.text),
        ),
        ...(limits
          ? itemUsage(node, limits.unitsPerSlot, totals?.get(node.id) ?? 0)
          : {}),
      })),
      usedSlots: totals?.get(holder) ?? 0,
    };
  };
  // 登録した保管先。中身はどこからでも読める。
  const storages = [];
  const uses = await facts(subject, "use");
  const places =
    limits && uses.length ? await directPlaces(context, subject) : [];
  const used = await targets(uses);
  for (const edge of uses) {
    const node = await used(edge.target);
    if (viewer && !visibleTo(node, viewer, false)) continue;
    const { items, usedSlots } = await contents(edge.target, true);
    storages.push({
      id: edge.target,
      label: node?.text ?? "",
      ...shown(node),
      items,
      ...(!limits
        ? {}
        : {
            bundles: await context.inventoryBundles(edge.target),
            bundleLimitSlots: limits.bundleSlots,
            organizeHere: places.includes(edge.target),
            capacity: {
              usedSlots,
              limitSlots:
                node?.kind === "existence"
                  ? (node.storageLimitSlots ?? limits.storageSlots)
                  : limits.storageSlots,
            },
          }),
    });
  }
  const skills = [];
  const learned = await facts(subject, "skill");
  const skill = await targets(learned);
  for (const edge of learned) {
    const node = await skill(edge.target);
    if (viewer && !visibleTo(node, viewer, false)) continue;
    skills.push(skillFact(edge, node));
  }
  const { items, usedSlots } = await contents(subject);
  const attached = limits ? await context.attachedItems(subject) : [];
  return {
    items,
    storages,
    skills,
    ...(!limits
      ? {}
      : {
          capacity: {
            usedSlots,
            // 身に付けた品の枠数を足す（ADR-200）。
            limitSlots: limits.carrySlots + carryBonus(attached, limits),
            attachedCount: attached.length,
            attachLimit: limits.attachSlots,
          },
          skillCapacity: {
            usedSlots: skills.length,
            limitSlots: limits.skillSlots,
          },
        }),
  };
}
