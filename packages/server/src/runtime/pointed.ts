import { AsyncLocalStorage } from "node:async_hooks";
import { visibleTo } from "../world/belongings.js";
import { actionExperience, derivedId } from "../world/model.js";
import type { WorldContext } from "../world/store.js";
import type { BotPlay } from "./bot-play.js";
import { recentWitnessedEntries } from "./recent-experience.js";
import { latest } from "./state-lifetime.js";
import { editableStatus, type StatusReview } from "./status-changes.js";

type Bot = Pick<BotPlay, "store" | "now" | "pool" | "current">;

// 1件の申請で、判定資料の起点として必ず届ける参照の数（ADR-202）。
const pointedLimit = 16;
const idPattern = /@[a-f0-9]{8}\b|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/g;

// 申請に添えられた、短縮IDと完全なIDの対応（ADR-202）。
export const shortReferences = new AsyncLocalStorage<Record<string, string>>();

// 見届けた成功のうち、本人の状態が実際に確定した記録を一つ照合する。
export async function confirmedStateAction(
  bot: Bot,
  world: string,
  actor: string,
  context: WorldContext,
  review: StatusReview,
  ending: boolean,
) {
  const from = ending
    ? (await context.edge(review.requestedEnds[0]!))!.period.from
    : 0;
  for (const e of await recentWitnessedEntries(
    bot.pool,
    world,
    actor,
    () => bot.current(world, actor),
    from,
  )) {
    const result = e.result as {
      commitId?: string;
      outcome?: { success?: boolean };
    };
    if (!result?.commitId || result.outcome?.success !== true) continue;
    const receipt = await bot.store.receipt(context.worldId, result.commitId);
    if (!receipt || receipt.at <= from) continue;
    const states = [];
    const ended = [];
    for (const id of receipt.changes.endEdges) {
      const edge = await context.edge(id);
      if (
        edge?.source !== actor ||
        edge.kind !== "status" ||
        edge.role !== "content"
      )
        continue;
      const before = await context.node(
        edge.target,
        Math.max(0, receipt.at - 1),
      );
      if (before && editableStatus(edge, before))
        ended.push({ relationId: id, text: before.text });
    }
    for (const node of [
      ...receipt.changes.nodes,
      ...receipt.changes.revisions,
    ]) {
      if (node.kind !== "script" || node.type || node.spawn) continue;
      const links = receipt.changes.revisions.includes(node)
        ? await context.relations(node.id, "status", "in", latest)
        : receipt.changes.edges.filter((e) => e.target === node.id);
      for (const edge of links) {
        if (
          edge.source !== actor ||
          !editableStatus(edge, node) ||
          (!ending && !review.scripts.includes(node.id))
        )
          continue;
        const current = await context.edge(edge.id);
        if (
          current &&
          current.period.until === undefined &&
          (await context.node(node.id))?.text === node.text
        )
          states.push({ relationId: edge.id, text: node.text });
      }
    }
    if (states.length || ended.length)
      return {
        at: receipt.at,
        commitId: receipt.commitId,
        ...(e.actorId === actor ? { action: e.input } : {}),
        states,
        ...(ended.length ? { ended } : {}),
      };
  }
}
// 申請がIDで指した記録を、種類を問わず判定資料の起点に解決する（ADR-202）。
// 状態は付いた先の存在を、過去の申請は確定した出来事と作った記録を起点にする。
export async function pointedRecords(
  bot: Bot,
  canSee: (
    db: Bot["pool"],
    world: string,
    context: WorldContext,
    viewer: string,
    target: string,
  ) => Promise<boolean>,
  world: string,
  context: WorldContext,
  actor: string,
  texts: readonly string[],
) {
  // 資料の読み取りは、確定の前提にしない。
  const read = bot.store.context(context.worldId),
    through = bot.now().getTime();
  const anchors = new Set<string>(),
    held = new Set<string>(),
    states = new Set<string>(),
    reasons = new Map<string, string>(),
    targets = new Map<string, string[]>();
  // 届いたかを確かめるIDを返す。本人に読めない記録は false、存在や状態でなければ undefined。
  const anchor = async (id: string) => {
    const edge = await read.edge(id);
    const node = await read.node(edge?.role === "content" ? edge.target : id);
    if (!node) return;
    // 出来事は起点にせず、経験の検索に任せる。
    if (node.kind === "event") return [node.id];
    let subject = node.id;
    if (node.kind === "script") {
      const holders = await read.relations(node.id, "has", "in", latest);
      if (holders.length) {
        if (!holders.some((e) => e.source === actor)) return false;
        if (holders.some((e) => e.source === actor && !e.role))
          anchors.add(node.id);
        return [node.id];
      }
      const state = (
        await read.relations(node.id, "status", "in", latest)
      ).find((e) => e.role === "content");
      if (!state) return;
      subject = state.source;
    }
    const holding = await read.holding(subject);
    const access = holding && (await read.storageAccess(holding.source, actor));
    if (
      !visibleTo(await read.node(subject), actor, true) ||
      (access?.registered && !access.allowed) ||
      !(await canSee(bot.pool, world, read, actor, subject))
    )
      return false;
    anchors.add(subject);
    if (subject !== node.id) states.add(node.id);
    if (holding?.source === actor) held.add(subject);
    return [node.id];
  };
  const refs = texts.map((text) => [
    ...new Set(text.toLowerCase().match(idPattern) ?? []),
  ]);
  const requests = texts.map((): string[] => []),
    events = texts.map(() => new Map<string, string>());
  for (const [index, list] of refs.entries()) {
    for (const ref of list.slice(pointedLimit))
      reasons.set(ref, `1件の申請で必ず届ける参照は${pointedLimit}件までです`);
    for (const ref of list.slice(0, pointedLimit)) {
      const short = ref.startsWith("@");
      // 短縮IDは、申請に添えられた対応で記録を引く。対応がなければ本人の過去の申請として探す。
      const full = short ? shortReferences.getStore()?.[ref] : ref;
      let found = full ? await anchor(full) : undefined;
      if (found === undefined) {
        const ids = full
          ? [full]
          : (
              await bot.pool.query<{ id: string }>(
                `SELECT id FROM bot_request WHERE world_id=$1 AND actor_id=$2 AND left(encode(sha256(decode(id::text,'escape')),'hex'),8)=$3`,
                [world, actor, ref.slice(1)],
              )
            ).rows.map((r) => r.id);
        const receipts = await bot.store.receipts(context.worldId, ids);
        for (const { commitId, changes, at } of receipts) {
          if (at > through) continue;
          requests[index]!.push(commitId);
          found = [...(found || []), commitId];
          for (const edge of changes.edges)
            if (
              edge.kind === "happen" &&
              edge.source === actor &&
              (edge.text === actionExperience ||
                (edge.target === derivedId(commitId + ":speech") &&
                  changes.nodes.some(
                    (n) =>
                      n.id === edge.target &&
                      n.kind === "event" &&
                      n.appearances?.length,
                  )))
            )
              events[index]!.set(edge.target, commitId);
          // 申請が作った記録のうち、本人が読めるものを起点に加える。
          for (const { id } of changes.nodes.slice(0, 4))
            found.push(...((await anchor(id)) || []));
        }
        if (!found)
          reasons.set(
            ref,
            ids.length
              ? "確定した記録が見つかりません。受領待ちのメモや申請は、確定するまで渡せません"
              : "短縮IDを記録に結べませんでした。CLIを更新するか、完全なIDで書いてください",
          );
      }
      if (found) targets.set(ref, found);
      else if (found === false) reasons.set(ref, "本人には読めない記録です");
    }
  }
  return { refs, anchors, held, states, reasons, targets, requests, events };
}
