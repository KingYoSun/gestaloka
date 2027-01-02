import type { ItemOutcome, WorldEdge } from "@gestaloka/contracts";
import { actionExperience, type Change } from "../world/model.js";
import { withoutDrawCandidates, type WorldContext } from "../world/store.js";
import type { Plan, SeriesExchange, Session } from "./bot-play.js";
import { stateEffects, stateEffectText } from "./needs.js";
import { reservedStates, type ReservationSeed } from "./reservation-stages.js";

export type Receipt = NonNullable<Session["data"]["receiving"]>;

export function awaitingReceipt(receipt: Receipt, actor: string) {
  return receipt.recipients.includes(actor) && !receipt.decided.includes(actor);
}

export function receiptOwner(receipt: Receipt, viewer?: string) {
  return receipt.parallel && viewer && awaitingReceipt(receipt, viewer)
    ? viewer
    : receipt.recipients.find((id) => !receipt.decided.includes(id));
}

export function receivedAction({
  changes,
  recipients,
}: Pick<Plan, "changes" | "recipients">) {
  const event = changes.edges.find(
    (edge) => edge.kind === "happen" && edge.text === actionExperience,
  )?.target;
  if (
    event &&
    changes.edges.some(
      (edge) =>
        edge.kind === "effect" &&
        edge.source === event &&
        recipients.includes(edge.target),
    )
  )
    return changes.nodes.find((node) => node.id === event)?.text;
}

// 状態の申請で受領を却下した人に向けた、状態の付与・終了と出来事の記録を除く。
// GMの出来事の文は全員を名指しするので、受け取らなかった人を書き足す。
export async function withoutDeclined(
  context: WorldContext,
  changes: Change,
  declined: readonly string[],
): Promise<Change> {
  const out = new Set(declined);
  const person = (edge: WorldEdge) =>
    edge.kind === "effect" ? edge.target : edge.source;
  const dropped = new Set<string>();
  for (const edge of changes.edges)
    if (edge.kind === "status" && out.has(edge.source))
      dropped.add(edge.target);
  const ended = await Promise.all(
    changes.endEdges.map((id) => context.edge(id)),
  );
  for (const edge of ended)
    if (edge?.kind === "status" && out.has(edge.source))
      dropped.add(edge.target);
  const keep = (edge: WorldEdge | undefined) =>
    !edge ||
    !(
      ((edge.kind === "status" ||
        edge.kind === "effect" ||
        edge.kind === "see") &&
        out.has(person(edge))) ||
      dropped.has(edge.source) ||
      dropped.has(edge.target)
    );
  const event = changes.edges.find(
    (edge) => edge.kind === "happen" && edge.text === actionExperience,
  )?.target;
  const names = (
    await Promise.all(
      declined.map(async (id) => (await context.node(id))?.text),
    )
  ).join("・");
  return {
    nodes: changes.nodes.flatMap((node) =>
      dropped.has(node.id)
        ? []
        : node.id === event
          ? [
              {
                ...node,
                text: `${node.text}
${names}は受け取らなかった。`,
              },
            ]
          : [node],
    ),
    revisions: changes.revisions.filter((node) => !dropped.has(node.id)),
    edges: changes.edges.filter(keep),
    endEdges: changes.endEdges.filter((_, i) => keep(ended[i])),
  };
}

// 受領の内容を申請時に一度だけ読める形にする。どの経路の表示もこれを使う（ADR-117）。
export async function receiptPreview(plan: {
  changes: Change;
  recipients: string[];
  perRecipient?: true;
  items?: ItemOutcome[];
  seriesExchange?: SeriesExchange;
  reservation?: ReservationSeed;
  context: WorldContext;
  outcome?: unknown;
}) {
  const name = async (id: string | null) =>
    id ? ((await plan.context.node(id))?.text ?? id) : "置かれている場所";
  const action = receivedAction(plan);
  return [
    ...(action || plan.perRecipient
      ? [
          ...(action ? [action] : []),
          ...(await Promise.all(
            (
              await stateEffects(
                plan.context,
                plan.changes,
                plan.recipients,
                plan.outcome,
              )
            ).map(async (effect) =>
              stateEffectText(effect, await name(effect.actorId)),
            ),
          )),
        ]
      : []),
    ...[...plan.changes.nodes, ...plan.changes.revisions].flatMap((node) =>
      node.kind === "script" && node.type === "memo" ? [node.text] : [],
    ),
    // 承認で予約になる内容と、成立までに要るものを、受領の案内と確定の知らせに載せる（ADR-144）。
    ...(plan.reservation?.reserved
      ? [
          `後から成立する予約：${reservedStates(plan.reservation.reserved)
            .map((state) => state.text)
            .join(" / ")}`,
          ...(plan.reservation.waitMinutes
            ? [`かける時間：${plan.reservation.waitMinutes}分`]
            : []),
          ...(plan.reservation.condition
            ? [`成立の条件：${plan.reservation.condition.text}`]
            : []),
          ...(plan.reservation.needs ?? []).map(
            (item) =>
              `${item.usage === "action" ? "行動" : "材料"}：${item.label} × ${item.count}`,
          ),
        ]
      : []),
    ...(plan.seriesExchange
      ? [
          `${plan.seriesExchange.payment.label} × ${plan.seriesExchange.payment.count} / ${await name(plan.seriesExchange.payment.from)} → ${await name(plan.seriesExchange.payment.to)}`,
        ]
      : []),
    ...(await Promise.all(
      (plan.items ?? []).map(async (item) =>
        [
          `${item.label}${item.count ? ` × ${item.count}` : ""}`,
          item.holding
            ? `${await name(item.holding.fromId)} → ${await name(item.holding.toId)}`
            : item.consumed
              ? "消費"
              : "",
        ]
          .filter(Boolean)
          .join(" / "),
      ),
    )),
  ];
}

// 同席の受領を読む経路は、宛先・期限・判断の番と、当事者には本文と内容を同じ形で返す。
export function receiptView(r: Receipt, viewer: string, senderName?: string) {
  return {
    applicationId: r.id,
    senderId: r.sender,
    ...(senderName === undefined ? {} : { senderName }),
    recipients: r.recipients,
    deadline: r.deadline,
    awaitingYou: receiptOwner(r, viewer) === viewer,
    ...(r.parallel && r.sender === viewer
      ? {
          progress: {
            approved: r.decided.length - (r.declined?.length ?? 0),
            declined: r.declined?.length ?? 0,
            pending: r.recipients.length - r.decided.length,
          },
        }
      : {}),
    ...(r.sender === viewer || r.recipients.includes(viewer)
      ? {
          text: r.text,
          preview: r.preview ?? [],
          changes: {
            ...r.changes,
            nodes: r.changes.nodes.map(withoutDrawCandidates),
            revisions: r.changes.revisions.map(withoutDrawCandidates),
          },
        }
      : {}),
  };
}
