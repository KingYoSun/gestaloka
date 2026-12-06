import type {
  NpcTaskChoice as TaskSchema,
  PlayerPlayCommand as CommandSchema,
} from "@gestaloka/contracts";
import type { z } from "zod";
type NpcTaskChoice = z.infer<typeof TaskSchema>;
type PlayerPlayCommand = z.infer<typeof CommandSchema>;
import type { ConversationTask } from "./npc-conversation-task.js";
import type { NpcTaskRow, OrderAction } from "./npc-orchestrator.js";
import { bindOrderStep } from "./npc-work.js";

type Plan = {
  task?: NpcTaskChoice | undefined;
  orderAction?: OrderAction | undefined;
};
type Item = { id: string; label?: string; count?: number };

export function attributeConversationAction(input: {
  action: PlayerPlayCommand;
  actor: string;
  peers: string[];
  orders: NpcTaskRow[];
  selected: NpcTaskRow | undefined;
  observedTask: NpcTaskRow | undefined;
  candidates: ConversationTask[];
  proposed: NpcTaskChoice | undefined;
  ref: string | undefined;
  plan: Plan | undefined;
  incoming: boolean;
  self: unknown;
  items: Item[];
  conversation: boolean;
}) {
  const {
    action,
    actor,
    peers,
    orders,
    selected,
    observedTask,
    candidates,
    proposed,
    ref,
    plan,
    incoming,
    self,
    items,
    conversation,
  } = input;
  const orderSteps = bindOrderStep(orders, action, self);
  if (!conversation || selected?.demanded_at) {
    const order =
      orderSteps.find((step) => step.id === selected?.id) ?? orderSteps[0];
    const progress = plan?.task ?? order?.task;
    const orderAction = plan?.orderAction ?? order?.orderAction;
    const separateOrder =
      selected?.demanded_at &&
      progress?.action === "progress" &&
      progress.taskId !== selected.id &&
      orderAction &&
      !("orders" in orderAction);
    return {
      action,
      binding: selected,
      task: separateOrder ? proposed : (progress ?? proposed),
      ...(separateOrder && { orderProgress: progress }),
      orderAction,
    };
  }

  const named = candidates.filter((candidate) => candidate.match !== "similar");
  const cited = named.find(
    (candidate) =>
      ref &&
      candidate.ref === ref &&
      proposed &&
      proposed.action !== "create" &&
      candidate.row.id === proposed.taskId,
  );
  const decide = <T extends { id: string }>(rows: T[]) => {
    if (rows.length === 1) return rows[0];
    if (
      cited &&
      rows.filter((row) =>
        named.some(
          (candidate) =>
            candidate.ref === cited.ref && candidate.row.id === row.id,
        ),
      ).length === 1
    )
      return rows.find((row) => row.id === cited.row.id);
    const explicit = rows.filter((row) =>
      named.some((candidate) => candidate.row.id === row.id),
    );
    return explicit.length === 1 ? explicit[0] : undefined;
  };
  const order = decide(orderSteps);
  const planned = plan?.task;
  const plannedOrder =
    planned?.action === "progress"
      ? orders.find((row) => row.id === planned.taskId)
      : undefined;
  const moves =
    action.command === "apply" && action.action.type === "direct"
      ? action.action.operations.flatMap((op) =>
          op.type === "move" && op.from === actor ? [op] : [],
        )
      : [];
  const moveCandidates = (
    incoming
      ? named.map((candidate) => candidate.row)
      : selected
        ? [selected]
        : []
  ).filter((row) => {
    if (
      !moves.length ||
      !row.counterpart_id ||
      row.order_record ||
      row.proof?.kind === "report"
    )
      return false;
    const proof = row.proof;
    if (!moves.every((move) => move.to === (proof?.toId ?? row.counterpart_id)))
      return false;
    if (!proof) return true;
    const moved = moves.map((move) => ({
      move,
      item: items.find((item) => item.id === move.item),
    }));
    return (
      moved.every(({ item }) => item?.label === proof.label) &&
      moved.reduce(
        (total, { move, item }) => total + (move.count ?? item?.count ?? 1),
        0,
      ) === (proof.count ?? 1)
    );
  });
  const move = decide(moveCandidates);
  if (
    (!plannedOrder && !order && orderSteps.length > 1) ||
    (!move && moveCandidates.length > 1)
  )
    return {
      action: {
        command: "say" as const,
        mode: "voice" as const,
        instantNpcs: [],
        text: "相手と品は分かりました。どの用件か、名前を教えてください。",
        requestId: action.requestId,
      },
      binding: undefined,
      task: undefined,
      orderAction: undefined,
    };

  let binding =
    plannedOrder ?? orders.find((row) => row.id === order?.id) ?? move;
  let task = planned ?? order?.task ?? proposed;
  const taskId = task?.action === "create" ? task.parentId : task?.taskId;
  const explicit =
    cited?.row ??
    (taskId === observedTask?.id ? observedTask : undefined) ??
    (!incoming && taskId === selected?.id ? selected : undefined);
  if (task?.action === "progress" && !planned && !order) {
    const report =
      explicit?.proof?.kind === "report" &&
      (action.command === "say" || (action.command === "observe" && cited)) &&
      peers.includes(explicit.proof.toId);
    if (!binding && (report || !incoming)) binding = explicit;
    task =
      binding?.id === task.taskId
        ? { ...task, expectedVersion: binding.version }
        : undefined;
  }
  if (taskId && (task?.action === "consult" || task?.action === "create")) {
    if (taskId === (explicit ?? binding)?.id) binding ??= explicit;
    else task = undefined;
  }
  return {
    action,
    binding,
    task,
    orderAction: plan?.orderAction ?? order?.orderAction,
  };
}
