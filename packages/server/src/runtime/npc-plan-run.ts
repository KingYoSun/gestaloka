import type pg from "pg";
import type { BotPlay, NpcChoice } from "./bot-play.js";
import type {
  NpcClaim,
  NpcOrchestrator,
  NpcTaskRow,
  NpcWork,
} from "./npc-orchestrator.js";
import type { z } from "zod";
import {
  type ItemUse,
  type Need,
  type NpcPlanStep,
  PlayerPlayCommand,
  type WorldApplication,
  applicationSp,
} from "@gestaloka/contracts";
import { type ReservationSeed, stageSeed } from "./reservation-stages.js";
import type { WorldContext } from "../world/store.js";
import type { ChoiceFacts } from "./choice-actions.js";
import type { readBelongings } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { type Change, derivedId } from "../world/model.js";
import { AccessError } from "../http/access-error.js";
import { RuntimeControl } from "./control.js";
import { needPlaces, needStatus, worldNeeds } from "./needs.js";

type Db = Pick<pg.Pool, "query">;
export type PlanActions = {
  bot: Pick<
    BotPlay,
    "pool" | "store" | "now" | "npcWork" | "world" | "search" | "submit"
  >;
  notice: typeof NpcOrchestrator.notice;
  submitNpc: (
    npc: NpcClaim & { user_id: string },
    command: z.infer<typeof PlayerPlayCommand>,
    choice: NpcChoice,
  ) => Promise<unknown>;
  reserve: (
    db: Db,
    world: string,
    actor: string,
    id: string,
    seed: ReservationSeed,
  ) => Promise<unknown>;
  namedPerson: (npc: NpcClaim, name: string) => Promise<string | undefined>;
  fullUse: (
    world: string,
    context: WorldContext,
    actor: string,
    node: { id: string; text: string },
    needs: readonly Need[],
    need: Need,
  ) => Promise<ItemUse | undefined>;
  localConsumables: (
    db: Db,
    world: string,
    context: WorldContext,
    actor: string,
    place: string,
    selected?: string,
    remote?: boolean,
  ) => Promise<ChoiceFacts["items"]>;
};
// 段取りの手順が使う、本人の手持ちと保管先の品（ADR-212）。
type Stock = { id: string; label: string; count?: number; seriesId?: string };
// 不在の相手への申請に、サーバーが付ける受領期限（ADR-154）。
export const absentReceiptMs = 7 * 86_400_000;
// 品を手放せる先として、今いる場所にある空きのある自分の保管先と今いる場所を挙げる。
export async function organizeTargets(
  context: WorldContext,
  actor: string,
  material: unknown,
) {
  const { storages } = (
    material as { belongings: Awaited<ReturnType<typeof readBelongings>> }
  ).belongings;
  const here = await directPlaces(context, actor);
  const found = [];
  for (const { id, label, capacity: room } of storages)
    if (
      room &&
      room.usedSlots < room.limitSlots &&
      (here.includes(id) ||
        (await directPlaces(context, id)).some((p) => here.includes(p)))
    )
      found.push({ id, label });
  const places = [];
  for (const id of here)
    if (!found.some((s) => s.id === id))
      places.push({ id, label: (await context.node(id))?.text ?? id });
  return { actorId: actor, storages: found, places };
}
// 消費の効果がまだ決まっていない品。召喚石と系列のある品は消費の効果を持たない。
export const undeterminedItem = (
  n: Extract<Change["nodes"][number], { kind: "existence" }>,
) => !n.use && !n.summons && !n.seriesId;
export const fullDose = (need: Need): ItemUse => ({
  satisfies: [need.id],
  restore: { [need.id]: need.turns },
});
// 一人の担当NPCが回復のために、1か所で1回に確かめる未定の品と欲求の組の上限。
const recoveryJudgmentLimit = 8;
// 担当NPCに渡す、操作が断られた理由。持ち枠の超過には、どの持ち主の枠かを添える。
export const refusalReason = (error: AccessError, actor: string) => {
  const holder = error.inventory?.capacity.holderId;
  return (
    error.message +
    (holder
      ? holder === actor
        ? "枠を超えるのは自分の手持ちです。"
        : `枠を超えるのは${holder}の持ち物です。`
      : "")
  );
};
// 同席者のいない場で、用件の段取りの次の手順を、判断を求めずに実行する（ADR-212）。
// 回復の用件の手順は、本人の状態から規則で決める。実行できない手順は、不足を相手に知らせて待つ。
export async function runPlan(
  actions: PlanActions,
  npc: NpcClaim & { user_id: string },
  task: NpcTaskRow,
  guard: { assignmentId: string; turnKey: string | null },
  orchestration: NpcWork,
  requestId: string,
  home?: { id: string; text: string },
) {
  const { bot } = actions;
  const { world_id, actor_id } = npc;
  const world = await bot.world(world_id);
  const context = bot.store.context(world.id);
  const self = await bot.search(world_id, actor_id, { kind: "self" });
  const { items, storages } = (
    self.material as {
      belongings: {
        items: Stock[];
        storages: { id: string; items: Stock[] }[];
      };
    }
  ).belongings;
  const stock = [
    ...items.map((item) => ({ item, from: actor_id })),
    ...storages.flatMap((s) => s.items.map((item) => ({ item, from: s.id }))),
  ];
  const index = task.plan?.next ?? 0;
  const step = task.recovery
    ? await recoveryStep(actions, npc, context, self.material, items, home)
    : task.plan?.steps[index];

  const send = (
    command: Record<string, unknown>,
    state: "ready" | "waiting" | "completed",
    note: string,
    extra: Partial<NpcWork> & { wait?: { kind: "time"; at: string } } = {},
    id = requestId,
  ) => {
    const { wait, ...work } = extra;
    return actions.submitNpc(
      npc,
      PlayerPlayCommand.parse({ ...command, requestId: id }),
      {
        ...guard,
        memory: {},
        // 手順ごとに手番を終えない。手番の数で進む欲求を、手順の数だけ進めない。
        endOnSuccess: false,
        orchestration: {
          ...orchestration,
          ...work,
          updates: {
            task: {
              action: "progress",
              taskId: task.id,
              expectedVersion: task.version,
              note,
              state,
              ...(wait && { wait }),
            },
          },
        },
      },
    );
  };
  const apply = (action: WorldApplication) => ({
    command: "apply",
    action,
    expectedSp: applicationSp(action),
    dependencies: [],
  });
  // 足りないものは用件の相手に一度だけ知らせ、相手からの到達か7日後まで待つ。
  const blocked = async (reason: string) => {
    if (task.counterpart_id && !task.recovery)
      await actions.notice(
        bot.pool,
        world_id,
        task.counterpart_id,
        derivedId(`npc-plan-blocked:${task.id}:${index}:${reason}`),
        `${(await context.node(actor_id))?.text ?? "担当人物"}の用件「${task.purpose}」は進められません。${reason}`,
      );
    await send(
      { command: "end-turn" },
      "waiting",
      reason,
      {
        wait: {
          kind: "time",
          at: new Date(+bot.now() + absentReceiptMs).toISOString(),
        },
      },
      derivedId(`${requestId}:blocked`),
    );
  };
  if (!step) {
    // 回復の用件に打つ手がなければ、進まなかった手番として1時間後に起きる。
    // 品を渡して終わる用件は、相手の受領で完了する。段取りを終えたら相手の到達を待つ。
    const handing = !task.recovery && task.proof?.kind === "item";
    await send(
      { command: "end-turn" },
      task.recovery ? "ready" : handing ? "waiting" : "completed",
      task.recovery ? "今は満たす手立てがない" : "段取りの手順を終えた",
      handing
        ? {
            wait: {
              kind: "time",
              at: new Date(+bot.now() + absentReceiptMs).toISOString(),
            },
          }
        : {},
    );
    return;
  }
  if (step.do === "apply")
    return void (await send(apply(step.action), "ready", step.note));
  const planStep = task.recovery ? {} : { planStep: index };
  try {
    if (step.do === "make") {
      // 段取りが書き直されれば同じ番号の手順も別の予約になるよう、用件の版で分ける。
      const id = derivedId(`npc-plan:${task.id}:${task.version}`);
      const [here] = await directPlaces(context, actor_id);
      const place = step.outcome.kind === "state";
      if (place && !here) return await blocked("今いる場所が分かりません。");
      const seed = stageSeed(
        id,
        world.at,
        {
          text: task.purpose,
          actor: actor_id,
          target: place ? here! : actor_id,
          placeId: here ?? null,
        },
        [
          {
            outcome: step.outcome,
            needs: step.needs,
            waitMinutes: step.minutes,
          },
        ],
        [],
      );
      // 手順を始めた記録と予約を同じ確定に入れ、同じ手順を二度始めない。
      await RuntimeControl.runWhenActive(bot.pool, async (db) => {
        if (await bot.npcWork.planned(db, task.id, index, id))
          await actions.reserve(db, world_id, actor_id, id, seed);
      });
      // 要る品は手持ちと保管先から出す。足りない分は相手に知らせ、その場に来た人も出せる。
      const short: string[] = [];
      for (const [requirement, need] of step.needs.entries()) {
        let left = need.count;
        for (const { item } of stock) {
          if (!left || item.label !== need.label) continue;
          const count = Math.min(left, item.count ?? 1);
          // 出せなかった品は、足りない分として知らせる。
          try {
            await bot.submit(
              world_id,
              actor_id,
              {
                command: "provide",
                reservationId: id,
                requirement,
                itemId: item.id,
                count,
                requestId: derivedId(`${id}:provide:${requirement}:${item.id}`),
              },
              npc.user_id,
              npc.assignment_id,
            );
            left -= count;
          } catch (error) {
            if (!(error instanceof AccessError)) throw error;
          }
        }
        if (left) short.push(`「${need.label}」があと${left}個`);
      }
      if (short.length && task.counterpart_id)
        await actions.notice(
          bot.pool,
          world_id,
          task.counterpart_id,
          derivedId(`npc-plan-short:${id}`),
          `${(await context.node(actor_id))?.text ?? "担当人物"}の用件「${task.purpose}」は、${short.join("、")}足りません。${here ? `「${(await context.node(here))?.text ?? "その場"}」で provide で出すと進みます。` : ""}`,
        );
      return;
    }
    if (step.do === "tell" || step.do === "give") {
      const to = await actions.namedPerson(npc, step.to);
      if (!to) return await blocked(`相手の「${step.to}」が見つかりません。`);
      if (step.do === "tell")
        return void (await send(
          {
            command: "memo",
            text: step.text,
            participants: [to],
            dependencies: [],
          },
          "ready",
          `「${step.to}」に伝えた`,
          planStep,
        ));
      // 一つの束で足りなければ、同じ呼称の束を合わせて渡す。
      const named = stock.filter(({ item }) => item.label === step.label);
      const whole = named.find(({ item }) => (item.count ?? 1) >= step.count);
      let left = step.count;
      const operations = (whole ? [whole] : named).flatMap(({ item, from }) => {
        const count = Math.min(left, item.count ?? 1);
        left -= count;
        return count
          ? [
              {
                type: "move" as const,
                item: item.id,
                from,
                to,
                ...(item.count !== undefined && { count }),
                basis: step.text,
              },
            ]
          : [];
      });
      if (left)
        return await blocked(
          `渡す品の「${step.label}」が${step.count}個そろっていません。`,
        );
      const currency =
        step.price &&
        items.find((i) => i.seriesId && i.label === step.price!.label);
      if (step.price && !currency)
        return await blocked(
          `代価の「${step.price.label}」と同じ系列の品が手持ちにありません。`,
        );
      return void (await send(
        apply({
          type: "direct",
          text: step.text,
          operations,
          ...(currency && {
            payment: {
              seriesId: currency.seriesId!,
              label: step.price!.label,
              from: to,
              to: actor_id,
              count: step.price!.count,
              basis: step.text,
            },
          }),
        }),
        "ready",
        `「${step.to}」に「${step.label}」を差し出した`,
        {
          ...planStep,
          ...(task.order_record && { orderAction: { kind: "receipt" } }),
        },
      ));
    }
    if (step.do === "offer") {
      // 掲示できるのは、今いる場所か、そこに設置した保管先の在庫（ADR-069）。
      const [here] = await directPlaces(context, actor_id);
      let held: (typeof stock)[number] | undefined;
      for (const entry of stock)
        if (
          entry.item.label === step.label &&
          (entry.item.count ?? 1) >= step.count &&
          (entry.from === here ||
            (entry.from !== actor_id &&
              (await directPlaces(context, entry.from))[0] === here))
        ) {
          held = entry;
          break;
        }
      if (!held)
        return await blocked(
          `今いる場所の保管先に「${step.label}」が${step.count}個ありません。`,
        );
      // 手元か保管先に同じ呼称の系列の品があれば、その系列で受ける。なければ呼称で受ける（ADR-191）。
      const series = stock.find(
        ({ item }) => item.seriesId && item.label === step.price.label,
      )?.item.seriesId;
      return void (await send(
        {
          command: "offer",
          storageId: held.from,
          itemId: held.item.id,
          count: step.count,
          ...(series && { paymentSeriesId: series }),
          paymentLabel: step.price.label,
          paymentCount: step.price.count,
          text: step.text,
        },
        "ready",
        `「${step.label}」を掲示した`,
        planStep,
      ));
    }
    if (step.do === "go") {
      return void (await send(
        apply({
          type: "direct",
          text: `${step.place}へ向かう`,
          operations: [
            {
              type: "locate",
              subjectId: actor_id,
              text: step.place,
              aboutIds: [],
            },
          ],
        }),
        "ready",
        `「${step.place}」へ移った`,
        planStep,
      ));
    }
    // 同じ呼称でも効果の違う品があるので、規則で選んだ品はその現物を使う。
    const used =
      "id" in step
        ? (step.id as string)
        : items.find((item) => item.label === step.label)?.id;
    if (!used) return await blocked(`使う品の「${step.label}」がありません。`);
    await send(
      apply({
        type: "direct",
        text: `${step.label}を使う`,
        operations: [
          {
            type: "consume",
            id: used,
            count: 1,
            onSelf: true,
            ...("use" in step && { use: step.use as ItemUse }),
          },
        ],
      }),
      "ready",
      `「${step.label}」を使った`,
      planStep,
    );
  } catch (error) {
    // 規則で断られた手順も、理由を知らせて待つ。担当・手番の変化は次の巡回でやり直す。
    if (
      !(error instanceof AccessError) ||
      [
        "NPC_WORK_CHANGED",
        "NPC_CHOICE_EXPIRED",
        "NPC_CONTROLLER_CHANGED",
      ].includes(error.code)
    )
      throw error;
    await bot.npcWork.discard(
      npc,
      requestId,
      error.code,
      refusalReason(error, actor_id),
    );
    await blocked(refusalReason(error, actor_id));
  }
}

// 回復の用件の次の手順。欲求は手持ちの品か今いる場所に置かれた品で満たす。効果の記録がある品を先に使い、
// なければ効果が未定の品を、製作時と同じ照合で確かめて使う（ADR-229）。
// どちらもなければ、満たした記録のある場所のうち合う品が置かれた所へ、それもなければ記録のある場所へ移る。
// 欲求がなく手が満杯なら用件に結び付かない品を今いる場所の保管先へ預け、ホームを離れていればホームへ戻る。
async function recoveryStep(
  actions: PlanActions,
  npc: NpcClaim,
  context: WorldContext,
  material: unknown,
  items: Stock[],
  home?: { id: string; text: string },
): Promise<
  | (Extract<NpcPlanStep, { do: "use" }> & {
      id: string;
      use?: ItemUse;
    })
  | { do: "apply"; action: WorldApplication; note: string }
  | undefined
> {
  const { bot } = actions;
  const { world_id, actor_id } = npc;
  const go = (id: string, name: string) => ({
    do: "apply" as const,
    note: `「${name}」へ移った`,
    action: {
      type: "direct" as const,
      text: `${name}へ向かう`,
      operations: [
        {
          type: "locate" as const,
          subjectId: actor_id,
          text: name,
          aboutIds: [id],
        },
      ],
    },
  });
  // 未完了の用件の品と段取りに出てくる品。預けず、効果が未定なら使わない。
  const tied = new Set(
    (
      await bot.pool.query<{ label: string }>(
        `SELECT proof->>'label' AS label FROM npc_task WHERE world_id=$1 AND actor_id=$2 AND state IN ('ready','waiting') AND proof->>'kind'='item'
           UNION SELECT coalesce(step->>'label',need->>'label') FROM npc_task t, jsonb_array_elements(t.plan->'steps') step
             LEFT JOIN LATERAL jsonb_array_elements(step->'needs') need ON true
             WHERE t.world_id=$1 AND t.actor_id=$2 AND t.state IN ('ready','waiting')`,
        [world_id, actor_id],
      )
    ).rows.map((row) => row.label),
  );
  const [needs, status] = await Promise.all([
    worldNeeds(bot.pool, world_id),
    needStatus(bot.pool, context, world_id, actor_id),
  ]);
  const active = needs.filter(({ id }) =>
    status.some((need) => need.active && need.id === id),
  );
  if (active.length) {
    const recorded = async (stock: { id: string; label: string }[]) => {
      const nodes = await context.nodes(stock.map(({ id }) => id));
      const item = stock.find(({ id }) => {
        const node = nodes.get(id);
        return (
          node?.kind === "existence" &&
          node.use?.satisfies.some((need) => active.some((n) => n.id === need))
        );
      });
      return item && { do: "use" as const, id: item.id, label: item.label };
    };
    // 照合の数は置かれた品の数に比例させない。上限を超える分は、1時間ごとに選び直して順に確かめる。
    const judged = async (stock: { id: string; label: string }[]) => {
      const nodes = await context.nodes(stock.map(({ id }) => id));
      const hour = Math.floor(+bot.now() / 3600000);
      const asked = stock
        .flatMap(({ id, label }) => {
          const node = nodes.get(id);
          return node?.kind === "existence" &&
            undeterminedItem(node) &&
            !tied.has(label)
            ? active.map((need) => ({
                node,
                need,
                order: derivedId(`${hour}:${id}:${need.id}`),
              }))
            : [];
        })
        .sort((a, b) => a.order.localeCompare(b.order))
        .slice(0, recoveryJudgmentLimit);
      const uses = await Promise.all(
        asked.map(({ node, need }) =>
          actions.fullUse(world_id, context, actor_id, node, needs, need),
        ),
      );
      const found = asked[uses.findIndex(Boolean)];
      return (
        found && {
          do: "use" as const,
          id: found.node.id,
          label: found.node.text,
          // 確定時も同じ照合を使うので、答えは保存済みのものになる。
          use: fullDose(found.need),
        }
      );
    };
    // 置かれた品の候補はプレイヤーの消費と同じ（ADR-165）。
    const placed = async (place: string, remote = false) =>
      (
        await actions.localConsumables(
          bot.pool,
          world_id,
          context,
          actor_id,
          place,
          undefined,
          remote,
        )
      ).filter((item) => item.count > (item.reserved ?? 0));
    const [here] = await directPlaces(context, actor_id);
    const stock = here ? await placed(here) : [];
    const use =
      (await recorded(items)) ??
      (await recorded(stock)) ??
      (await judged(items)) ??
      (await judged(stock));
    if (use) return use;
    // 行き先の候補に合う品が置かれていれば、そこへ向かう。
    const [found] = await needPlaces(bot.pool, context, world_id, actor_id);
    const stocks = await Promise.all(
      (found?.places ?? []).map(async (place) => ({
        place,
        stock: await placed(place.id, true),
      })),
    );
    for (const usable of [recorded, judged])
      for (const { place, stock } of stocks)
        if (await usable(stock)) return go(place.id, place.name);
    // 二人以上が満たした場所に着いた後は、別の場所へ移り続けない。
    const arrived = (
      await bot.pool.query(
        `SELECT 1 FROM need_place WHERE world_id=$1 AND need_id=ANY($2::text[]) AND place_id=ANY($3::uuid[])
           GROUP BY need_id,place_id HAVING count(*)>=2 LIMIT 1`,
        [
          world_id,
          active.map((need) => need.id),
          await directPlaces(context, actor_id),
        ],
      )
    ).rowCount;
    const place = arrived ? undefined : found?.places[0];
    return place && go(place.id, place.name);
  }
  if (home) return go(home.id, home.text);
  const [storage] = (await organizeTargets(context, actor_id, material))
    .storages;
  if (!storage) return;
  const loose = items.find((item) => !item.seriesId && !tied.has(item.label));
  return (
    loose && {
      do: "apply",
      note: `「${loose.label}」を「${storage.label}」へ預けた`,
      action: {
        type: "direct",
        text: "手持ちの品を整理して手を空ける",
        operations: [
          {
            type: "move",
            item: loose.id,
            from: actor_id,
            to: storage.id,
            basis: "手を空けるために預ける",
          },
        ],
      },
    }
  );
}
