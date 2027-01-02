import type { ViewersInput } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { AccessError } from "../http/access-error.js";
import { readBelongings } from "../world/belongings.js";
import type { Change } from "../world/model.js";
import type { WorldContext } from "../world/store.js";
import { RuntimeControl } from "./control.js";
import {
  directChangeScope,
  type DirectChangeScope,
} from "./play-change-scope.js";
import { acquireWorldLock } from "./world-lock.js";

type Db = Pick<pg.Pool, "query">;
const latest = Number.MAX_SAFE_INTEGER;
type SkillPlace = { id: string; group?: string };
// 本人が保存した順に並べ、保存していない技能は習得した順で後ろに続ける。
// 種類を付けた技能は、その種類が最初に現れた位置にまとめる(ADR-167)。
export function arrangeSkills<T extends { id: string }>(
  skills: readonly T[],
  layout: readonly SkillPlace[],
) {
  const saved = new Map(layout.map((place, i) => [place.id, { ...place, i }]));
  const ordered = skills
    .map((skill, i) => ({
      skill,
      rank: saved.get(skill.id)?.i ?? layout.length + i,
      group: saved.get(skill.id)?.group,
    }))
    .sort((a, b) => a.rank - b.rank);
  const groups = [...new Set(ordered.map(({ group }) => group))];
  return ordered
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group))
    .map(({ skill, group }): T & { group?: string } =>
      group ? { ...skill, group } : skill,
    );
}
export async function readSkillLayout(db: Db, world: string, actor: string) {
  return (
    (
      await db.query<{ skills: SkillPlace[] }>(
        "SELECT skills FROM skill_layout WHERE world_id=$1 AND actor_id=$2",
        [world, actor],
      )
    ).rows[0]?.skills ?? []
  );
}

// 本人の物・保管先・技能・状態について、ほかの参加者が読める範囲を決める。
// 本人の技能の一覧の並びと種類もここで決める。世界内の行動ではなく、判定も手番も使わない。
export async function saveViewerSettings(
  pool: pg.Pool,
  world: string,
  actor: string,
  { requestId, ...input }: z.infer<typeof ViewersInput>,
  play: {
    // 世界を読み、生きている人物かを確かめる。
    open(
      db: Db,
    ): Promise<{ w: { id: string; at: number }; context: WorldContext }>;
    commit(
      world: string,
      requestId: string,
      plan: { context: WorldContext; at: number; changes: Change },
      scope: DirectChangeScope,
    ): Promise<unknown>;
  },
) {
  if (
    input.order
      ? input.targetId || input.viewers || input.group !== undefined
      : !input.targetId ||
        (input.viewers === undefined && input.group === undefined)
  )
    throw new AccessError(
      409,
      "VIEWERS_SETTING_REQUIRED",
      "対象と読める相手か種類、または技能の並びだけを指定してください",
    );
  return RuntimeControl.withActiveRuntime(pool, async (db) => {
    if (input.viewers !== undefined) await acquireWorldLock(db, world);
    const { w, context } = await play.open(db);
    let layout: SkillPlace[] | undefined;
    if (input.order || input.group !== undefined) {
      const skills = arrangeSkills(
        (await readBelongings(context, actor, latest, undefined, false)).skills,
        await readSkillLayout(db, world, actor),
      );
      const ids = input.order ?? [input.targetId!];
      if (
        new Set(ids).size < ids.length ||
        ids.some((id) => !skills.some((skill) => skill.id === id))
      )
        throw new AccessError(
          409,
          "SKILL_REQUIRED",
          "本人が習得している技能を重複なく指定してください",
        );
      layout = (
        input.order
          ? [
              ...ids.map((id) => skills.find((skill) => skill.id === id)!),
              ...skills.filter((skill) => !ids.includes(skill.id)),
            ]
          : skills.map((skill) =>
              skill.id === input.targetId
                ? { ...skill, group: input.group }
                : skill,
            )
      ).map(({ id, group }) => (group ? { id, group } : { id }));
    }
    const viewers = input.viewers;
    if (viewers !== undefined) {
      const node = await context.node(input.targetId!);
      if (
        !node ||
        node.kind === "event" ||
        ![
          ...(await context.relations(actor, "has", "out", latest)),
          ...(await context.relations(actor, "status", "out", latest)),
        ].some((e) => e.target === node.id && e.role !== "about")
      )
        throw new AccessError(
          409,
          "VIEW_TARGET_REQUIRED",
          "本人の物・保管先・技能・状態を指定してください",
        );
      if (viewers !== "all")
        for (const id of viewers)
          if ((await context.node(id))?.kind !== "existence")
            throw new AccessError(
              409,
              "VIEWER_NOT_FOUND",
              "読める相手には人物を指定してください",
            );
      const changes = {
        nodes: [],
        revisions: [{ ...node, viewers }],
        edges: [],
        endEdges: [],
      };
      const scope = directChangeScope(changes);
      await play.commit(w.id, requestId, { context, at: w.at, changes }, scope);
    }
    if (layout)
      await db.query(
        `INSERT INTO skill_layout(world_id,actor_id,skills) VALUES($1,$2,$3)
           ON CONFLICT (world_id,actor_id) DO UPDATE SET skills=excluded.skills`,
        [world, actor, JSON.stringify(layout)],
      );
    return input;
  });
}
