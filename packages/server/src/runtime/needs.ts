import {
  buffMark,
  durationText,
  needMark,
  satisfiedMark,
  stateNote,
  type Change,
  type InstantProfile,
  type ItemUse,
  type Need,
  type WorldDice,
  type WorldEdge,
} from "@gestaloka/contracts";
import type { Driver } from "neo4j-driver";
import type pg from "pg";
import { directPlaces } from "../world/locations.js";
import { derivedId } from "../world/model.js";
import type { WorldContext, WorldStore } from "../world/store.js";
import { respawned } from "./death-policy.js";
import { passed, outcomes } from "./rules.js";
import { rollDice } from "./dice.js";
import { startedLifetime } from "./state-lifetime.js";
import { editableStatus } from "./status-changes.js";
import { commitPlayChange, directChangeScope } from "./play-change-scope.js";
import { recordRuntimeError } from "../../../../infra/production/monitor/runtime-log-client.mjs";

type Db = Pick<pg.Pool, "query">;

// 欲求と手番数つきの状態の残りを、人物ごとに持つ。行がない欲求は最大値から始める。
export const needTables = `CREATE TABLE IF NOT EXISTS bot_need (
  world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,key text NOT NULL,remaining integer NOT NULL,
  active boolean NOT NULL DEFAULT false,seen text NOT NULL DEFAULT '',
  PRIMARY KEY(world_id,actor_id,key));
  ALTER TABLE bot_npc ADD COLUMN IF NOT EXISTS summoned boolean NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS need_place (
  world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
  need_id text NOT NULL,place_id uuid NOT NULL,actor_id uuid NOT NULL,at bigint NOT NULL,
  PRIMARY KEY(world_id,need_id,place_id,actor_id));
  CREATE INDEX IF NOT EXISTS need_place_recent ON need_place(world_id,need_id,at DESC);`;

// 欲求を満たした場所の索引。確定した満たした記録と、そのときの本人の滞在先から作る（ADR-132）。
export async function recordNeedPlaces(
  db: Db,
  context: WorldContext,
  world: string,
  edges: readonly { kind: string; text?: string | undefined; source: string }[],
  at: number,
) {
  for (const edge of edges) {
    if (edge.kind !== "status" || !edge.text?.startsWith("satisfied:"))
      continue;
    for (const place of await directPlaces(context, edge.source, at))
      await db.query(
        `INSERT INTO need_place(world_id,need_id,place_id,actor_id,at) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(world_id,need_id,place_id,actor_id) DO UPDATE SET at=GREATEST(need_place.at,EXCLUDED.at)`,
        [world, edge.text.slice("satisfied:".length), place, edge.source, at],
      );
  }
}

// 索引を作る前に確定した満たした記録を、一度だけ索引へ取り込む。何度実行しても結果は同じ。
export async function backfillNeedPlaces(
  db: Db,
  driver: Driver,
  store: WorldStore,
  world: string,
  graph: string,
) {
  const session = driver.session({ defaultAccessMode: "READ" });
  try {
    const { records } = await session.run(
      `MATCH (p:WorldNode {worldId:$graph})-[s:status]->(:WorldNode {worldId:$graph})
       WHERE s.data CONTAINS '"text":"satisfied:' RETURN p.id AS actor,s.data AS data,s.validFrom AS at`,
      { graph },
    );
    const context = store.context(graph);
    for (const record of records)
      await recordNeedPlaces(
        db,
        context,
        world,
        [{ ...JSON.parse(record.get("data")), source: record.get("actor") }],
        Number(record.get("at")),
      );
    return records.length;
  } finally {
    await session.close();
  }
}

// 発生中の欲求ごとに、直近に二人以上が満たした場所を、人数の多い順に三か所まで。今いる場所は除く。
export async function needPlaces(
  db: Db,
  context: WorldContext,
  world: string,
  actor: string,
) {
  const here = await directPlaces(context, actor);
  const found = [];
  for (const need of await needStatus(db, context, world, actor)) {
    if (!need.active) continue;
    const { rows } = await db.query<{ place_id: string }>(
      `SELECT place_id FROM (SELECT place_id,at FROM need_place WHERE world_id=$1 AND need_id=$2 ORDER BY at DESC LIMIT 100) r
       WHERE NOT (place_id=ANY($3::uuid[])) GROUP BY place_id HAVING count(*)>=2 ORDER BY count(*) DESC,max(at) DESC LIMIT 3`,
      [world, need.id, here],
    );
    const places = [];
    for (const { place_id } of rows) {
      const node = await context.node(place_id);
      if (node?.kind === "existence")
        places.push({ id: place_id, name: node.text });
    }
    if (places.length) found.push({ label: need.label, places });
  }
  return found;
}

export async function worldNeeds(db: Db, world: string) {
  return (
    (
      await db.query<{ needs: Need[] }>(
        "SELECT needs FROM world_construction WHERE id=$1",
        [world],
      )
    ).rows[0]?.needs ?? []
  );
}

export const isNeedMark = (text: string | undefined) =>
  text === buffMark || !!text?.startsWith("need:");

export async function hasActiveNeed(
  db: Db,
  context: WorldContext,
  world: string,
  actor: string,
) {
  for (const need of await worldNeeds(db, world))
    if ((await context.marked(actor, "status", needMark(need.id))).length)
      return true;
  return false;
}

// 欲求の状態と、消費で付いた状態が解除される条件。
const needRelease = (need: Need) =>
  "「" + need.label + "」を満たす物品を消費する。";
const buffRelease = (turns: number) => "本人が手番を" + turns + "回終える。";

export const emptyNeedChange = (): Change => ({
  nodes: [],
  revisions: [],
  edges: [],
  endEdges: [],
});

function addMarked(
  changes: Change,
  key: string,
  person: string,
  at: number,
  mark: string,
  text: string,
  extra: { turns?: number; hidden?: boolean; release?: string } = {},
) {
  const state = derivedId(key);
  changes.nodes.push({
    id: state,
    kind: "script",
    text,
    ...(extra.hidden ? { viewers: [] } : {}),
  });
  changes.edges.push({
    id: derivedId(`${state}:content`),
    kind: "status",
    role: "content",
    text: mark,
    source: person,
    target: state,
    period: { from: at },
    ...(extra.turns ? { turns: extra.turns } : {}),
    ...(extra.release ? { release: extra.release } : {}),
  });
}

export type StateEffect = {
  actorId: string;
  change: "started" | "ended" | "satisfied";
  text: string;
  release?: string;
  turns?: number;
  lifetime?: string;
};
// 判定の結果でGMが状態の本文に添えた、続く時間の見込み（分）。
function estimatedMinutes(value: unknown, found = new Map<string, number>()) {
  if (Array.isArray(value)) for (const v of value) estimatedMinutes(v, found);
  else if (value && typeof value === "object") {
    const { text, minutes } = value as Record<string, unknown>;
    if (typeof text === "string" && typeof minutes === "number")
      found.set(text, minutes);
    for (const v of Object.values(value)) estimatedMinutes(v, found);
  }
  return found;
}
// 確定した差分のうち、同席する人物の状態の発生と終了。本人と同席者へ伝える。
// 読める範囲を狭めた状態は載せない。期限がGMの見込みより短い状態には、見込みを添える（#1131）。
export async function stateEffects(
  context: WorldContext,
  changes: Change,
  persons: readonly string[],
  outcome?: unknown,
) {
  const effects: StateEffect[] = [];
  const estimates = estimatedMinutes(outcome);
  const text = async (edge: WorldEdge) => {
    const node =
      changes.nodes.find((node) => node.id === edge.target) ??
      (await context.node(edge.target));
    return persons.includes(edge.source) &&
      node?.kind === "script" &&
      editableStatus(edge, node) &&
      (node.viewers ?? "all") === "all"
      ? node.text
      : undefined;
  };
  for (const id of changes.endEdges) {
    const edge = await context.edge(id);
    const ended = edge && (await text(edge));
    if (ended)
      effects.push({ actorId: edge.source, change: "ended", text: ended });
  }
  for (const edge of changes.edges) {
    // 満たした記録は本人の状態に出さないが、満たしたことと戻した量は伝える。
    if (persons.includes(edge.source) && edge.text?.startsWith("satisfied:")) {
      const node = changes.nodes.find((node) => node.id === edge.target);
      if (node?.kind === "script")
        effects.push({
          actorId: edge.source,
          change: "satisfied",
          text: node.text,
        });
      continue;
    }
    const started = await text(edge as WorldEdge);
    if (started) {
      const estimate = estimates.get(started);
      const length =
        edge.period.until === undefined
          ? undefined
          : Math.round((edge.period.until - edge.period.from) / 60000);
      const lifetime = [
        await startedLifetime(context, changes, edge),
        estimate && length !== undefined && length < estimate
          ? `GMの見込みは${durationText(estimate)}、期限までは${durationText(length)}`
          : "",
      ]
        .filter(Boolean)
        .join("。");
      effects.push({
        actorId: edge.source,
        change: "started",
        text: started,
        ...(edge.release ? { release: edge.release } : {}),
        ...(edge.turns ? { turns: edge.turns } : {}),
        ...(lifetime ? { lifetime } : {}),
      });
    }
  }
  return effects;
}
// 手番の記録に添える、発生と終了の文。
export const stateEffectText = (effect: StateEffect, name: string) =>
  effect.change === "ended"
    ? name + "の状態「" + effect.text + "」が終わりました。"
    : effect.change === "satisfied"
      ? name + "は" + effect.text
      : name +
        "に状態「" +
        effect.text +
        "」が発生しました" +
        stateNote(effect) +
        "。";

// 現れた個体に、欲求ごとに一度だけ抽選して状態を付ける。
export async function rollAppearanceNeeds(
  changes: Change,
  key: string,
  person: string,
  at: number,
  needs: readonly Need[],
  dice: WorldDice,
) {
  for (const need of needs)
    if (await passed(rollDice(dice), need.instantThrough))
      addMarked(
        changes,
        `${key}:need:${need.id}`,
        person,
        at,
        needMark(need.id),
        need.text,
        { release: needRelease(need) },
      );
}

// 現れた個体の同席者への構え。友好なら状態を付けない。状態が続くあいだだけ、個体の手番の指示文に指示を添える。
export const dispositions = {
  hostile: {
    mark: "disposition:hostile",
    text: "同席する者を敵とみなし、襲いかかろうとしている。",
    release: "敵意を解く働きかけや出来事がある。",
    instruction:
      "今のあなたは同席する者に敵対しています。この状態が続くあいだは、同席する人物から一人を選んで襲いかかり、effectに相手のIDと、成功したとき相手に残る傷や状態を指定してください。威嚇や身構えだけで手番を終えないでください。",
  },
  wary: {
    mark: "disposition:wary",
    text: "同席する者を警戒し、近づけば追い払おうとしている。",
    release: "警戒を解く働きかけや出来事がある。",
    instruction:
      "今のあなたは同席する者を警戒しています。近づく者、触れようとする者、刺激する者には、effectに相手のIDを指定して追い払うか反撃してください。相手が距離を保っていれば、威嚇や様子見にとどめてかまいません。",
  },
} as const;
// 対抗を受けた個体が応じる一手に添える指示。攻撃かどうかは個体が判断する（ADR-183）。
export const opposedInstruction =
  "直前に同席者があなたへ対抗行動を取りました。それがあなたを傷つける、捕らえる、奪うなどの攻撃なら、逃げるか反撃するかを選んでください。反撃するなら、textに結果を書かず、effectにその相手のIDと、成功したとき相手に残る傷や状態を指定します。effectのない反撃は相手に何も起こしません。あなたが受け入れた働きかけや害のない働きかけなら、これまでどおり一手を選んでください。";
// 出現時の設定の基準で、構えを一度だけ抽選する。
export async function rollAppearanceDisposition(
  changes: Change,
  key: string,
  person: string,
  at: number,
  profile: InstantProfile | undefined,
  dice: WorldDice,
) {
  const { hostileThrough = -1, waryThrough = -1 } = profile ?? {};
  const roll = rollDice(dice);
  const [hostile, wary] = await outcomes(roll, hostileThrough, waryThrough);
  const kind = hostile ? "hostile" : wary ? "wary" : null;
  if (!kind) return;
  const { mark, text, release } = dispositions[kind];
  addMarked(changes, `${key}:disposition`, person, at, mark, text, {
    release,
  });
}

// 物品が欲求のカウンタを戻す手番数。満たさない欲求は0。
const restoreTurns = (use: ItemUse, need: Need) =>
  use.satisfies.includes(need.id)
    ? Math.min(need.turns, use.restore?.[need.id] ?? need.turns)
    : 0;
// 消費した本人に何か作用するか。
export const itemActs = (use: ItemUse, needs: readonly Need[]) =>
  !!use.buff || needs.some((need) => restoreTurns(use, need) > 0);

// 本人が消費した物品の効果を、同じ差分に加える。remaining は欲求のカウンタを持つ人物の今の残りで、
// 戻した後の値に書き換える。満たした記録の turns に戻した後の値を持たせ、次に数えるときに使う。
export async function applyItemUse(
  context: WorldContext,
  changes: Change,
  key: string,
  person: string,
  at: number,
  use: ItemUse,
  needs: readonly Need[],
  remaining?: Map<string, number>,
  // 本人が選んだ効果案。認めた量がこれより少なければ、本人に伝える。
  chosen?: ItemUse,
) {
  for (const need of needs) {
    const turns = restoreTurns(use, need);
    if (!turns) continue;
    const hoped = chosen?.restore?.[need.id] ?? 0;
    for (const mark of [needMark(need.id), satisfiedMark(need.id)])
      for (const edge of await context.marked(person, "status", mark))
        if (!changes.endEdges.includes(edge.id)) changes.endEdges.push(edge.id);
    const before = remaining?.get(need.id) ?? need.turns;
    const after = Math.min(need.turns, before + turns);
    remaining?.set(need.id, after);
    addMarked(
      changes,
      `${key}:satisfied:${need.id}`,
      person,
      at,
      satisfiedMark(need.id),
      (remaining
        ? `「${need.label}」を満たした（+${after - before}、残り${after}/${need.turns}）。`
        : `「${need.label}」を満たした。`) +
        (turns < hoped
          ? `この品で戻せるのは＋${turns}までで、選んだ＋${hoped}には足りなかった。`
          : ""),
      { hidden: true, turns: after },
    );
  }
  if (use.buff)
    addMarked(changes, `${key}:buff`, person, at, buffMark, use.buff.text, {
      turns: use.buff.turns,
      release: buffRelease(use.buff.turns),
    });
}

// seen は、最後に数えた「満たした記録」と復帰の記録。世界の時点は進まないことがあるので、関係のIDで比べる。
type Row = { key: string; remaining: number; active: boolean; seen: string };

export async function commitNeedChange(
  store: WorldStore,
  graph: string,
  context: WorldContext,
  commitId: string,
  at: number,
  changes: Change,
) {
  if (await store.receipt(graph, commitId)) return;
  await commitPlayChange(
    store,
    await store.claim(graph, commitId),
    context,
    { commitId, at, changes },
    directChangeScope(changes),
    true,
  );
}

// 手番を終えた人物の欲求のカウンタと、手番数つきの状態を進める。
// グラフの確定に失敗しても手番は進め、発生と終了は次の手番でやり直す。
export async function endTurnNeeds(
  db: Db,
  store: WorldStore,
  input: {
    world: string;
    graph: string;
    actor: string;
    at: number;
    turnKey: string;
    dice: () => Promise<WorldDice>;
    // 出現個体と召喚個体は欲求のカウンタを持たず、手番数つきの状態だけを進める。
    buffsOnly: () => Promise<boolean>;
  },
) {
  const { world, graph, actor, at } = input;
  const defined = await worldNeeds(db, world);
  const rows = new Map(
    (
      await db.query<Row>(
        "SELECT key,remaining,active,seen FROM bot_need WHERE world_id=$1 AND actor_id=$2 FOR UPDATE",
        [world, actor],
      )
    ).rows.map((row) => [row.key, row]),
  );
  // 欲求を定義していない世界では、グラフを読まない。
  if (!defined.length && !rows.size) return [];
  const needs = (await input.buffsOnly()) ? [] : defined;
  const dice = needs.length ? await input.dice() : undefined;
  const context = store.context(graph);
  const buffs = (await context.marked(actor, "status", buffMark)).filter(
    (edge) => edge.turns,
  );
  const changes = emptyNeedChange();
  const next = new Map<
    string,
    { remaining: number; active: boolean; seen: string }
  >();
  const onsets = new Set<string>();
  let reported: StateEffect[] = [];
  const current = await needStates(context, actor, needs, rows);
  for (const need of needs) {
    const { remaining, active, reset, seen } = current.get(need.id)!;
    if (active || reset) {
      next.set(need.id, { remaining, active, seen });
      continue;
    }
    const left = Math.max(0, remaining - 1);
    next.set(need.id, { remaining: left, active: false, seen });
    if (
      await passed(rollDice(dice!), left ? need.through : need.throughAtZero)
    ) {
      onsets.add(need.id);
      addMarked(
        changes,
        `${input.turnKey}:${actor}:need:${need.id}`,
        actor,
        at,
        needMark(need.id),
        need.text,
        { release: needRelease(need) },
      );
    }
  }
  for (const edge of buffs) {
    const key = `buff:${edge.id}`;
    const left = (rows.get(key)?.remaining ?? edge.turns!) - 1;
    if (left > 0) next.set(key, { remaining: left, active: true, seen: "" });
    else changes.endEdges.push(edge.id);
  }
  if (changes.edges.length || changes.endEdges.length)
    try {
      await commitNeedChange(
        store,
        graph,
        context,
        derivedId(`${input.turnKey}:${actor}:needs`),
        at,
        changes,
      );
      for (const id of onsets) next.get(id)!.active = true;
      reported = await stateEffects(context, changes, [actor]);
    } catch (error) {
      recordRuntimeError("end_turn_needs", "internal_error", { world });
      console.error("欲求の状態の確定に失敗", world, actor, error);
      for (const edge of buffs)
        if (changes.endEdges.includes(edge.id))
          next.set(`buff:${edge.id}`, {
            remaining: 1,
            active: true,
            seen: "",
          });
    }
  await db.query(
    "DELETE FROM bot_need WHERE world_id=$1 AND actor_id=$2 AND NOT (key=ANY($3::text[]))",
    [world, actor, [...next.keys()]],
  );
  for (const [key, row] of next)
    await db.query(
      `INSERT INTO bot_need(world_id,actor_id,key,remaining,active,seen) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT(world_id,actor_id,key) DO UPDATE SET remaining=$4,active=$5,seen=$6`,
      [world, actor, key, row.remaining, row.active, row.seen],
    );
  return reported;
}

// 欲求ごとの現在の残り。発生中は止まった値、状態が終わった後と満たした後は最大値になる。
async function needStates(
  context: WorldContext,
  actor: string,
  needs: readonly Need[],
  rows: ReadonlyMap<string, Pick<Row, "remaining" | "active" | "seen">>,
) {
  const ids = async (mark: string) =>
    (await context.marked(actor, "status", mark)).map((edge) => edge.id);
  const respawn = needs.length ? await ids(respawned) : [];
  const states = new Map<
    string,
    { remaining: number; active: boolean; reset: boolean; seen: string }
  >();
  for (const need of needs) {
    const row = rows.get(need.id);
    const remaining = Math.min(row?.remaining ?? need.turns, need.turns);
    const counted = (row?.seen ?? "").split(",");
    const satisfied = await context.marked(
      actor,
      "status",
      satisfiedMark(need.id),
    );
    const seen = [...satisfied.map((edge) => edge.id), ...respawn].join();
    if ((await ids(needMark(need.id))).length) {
      states.set(need.id, { remaining, active: true, reset: false, seen });
      continue;
    }
    const reset = !!row?.active || seen !== (row?.seen ?? "");
    // まだ数えていない消費は、満たした記録が持つ戻した後の値にする。復帰と、値のない旧い記録は最大値。
    const meal = respawn.some((id) => !counted.includes(id))
      ? undefined
      : satisfied.find((edge) => !counted.includes(edge.id))?.turns;
    states.set(need.id, {
      remaining: reset ? Math.min(meal ?? need.turns, need.turns) : remaining,
      active: false,
      reset,
      seen,
    });
  }
  return states;
}

async function needRows(db: Db, world: string, actor: string) {
  const { rows } = await db.query<Row>(
    "SELECT key,remaining,active,seen FROM bot_need WHERE world_id=$1 AND actor_id=$2",
    [world, actor],
  );
  return new Map(rows.map((row) => [row.key, row]));
}

// 本人検索に出す、欲求ごとの残り手番。
export async function needStatus(
  db: Db,
  context: WorldContext,
  world: string,
  actor: string,
  rows?: ReadonlyMap<string, Row>,
) {
  const needs = await worldNeeds(db, world);
  if (!needs.length) return [];
  const states = await needStates(
    context,
    actor,
    needs,
    rows ?? (await needRows(db, world, actor)),
  );
  return needs.map(({ id, label, turns }) => {
    const { remaining, active } = states.get(id)!;
    return { id, label, turns, remaining, active };
  });
}

// 同行NPCの持ち主に見せる残り手番。数えた行がない欲求は、最大値と見なさずに残りを省く（ADR-245）。
// 行の有無と残りは同じ読み取りで決める。別々に読むと、間に行が消えたとき最大値を残りとして返す。
export async function companionNeeds(
  db: Db,
  context: WorldContext,
  world: string,
  npc: string,
) {
  const rows = await needRows(db, world, npc);
  return (await needStatus(db, context, world, npc, rows)).map(
    ({ id, label, turns, remaining }) => ({
      label,
      turns,
      ...(rows.has(id) && { remaining }),
    }),
  );
}
