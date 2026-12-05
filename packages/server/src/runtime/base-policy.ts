import type { BasePolicy, Change, PlayCommand } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { AccessError } from "../http/access.js";
import type { BelongingOp } from "../world/belongings.js";
import { derivedId } from "../world/model.js";
import type { WorldContext, WorldStore } from "../world/store.js";
import { commitPlayChange, directChangeScope } from "./play-change-scope.js";

// 拠点の条件（ADR-143）。場所ごとに1件のscriptに持ち、許可・出禁の人物はそこからのstatus/aboutで表す。
type Db = Pick<pg.Pool, "query">;
const latest = Number.MAX_SAFE_INTEGER;
type Configure = Extract<
  z.infer<typeof PlayCommand>,
  { command: "base-configure" }
>;
export type BaseFee = {
  payer: string;
  placeId: string;
  itemId: string;
  label: string;
  count: number;
  registrants: string[];
};
const marks = { allow: "base-allow", ban: "base-ban" } as const;
const policyId = (place: string) => derivedId("base-policy:" + place);
function reject(code: string, message: string): never {
  throw new AccessError(409, code, message);
}

const registrants = async (context: WorldContext, place: string) =>
  (await context.relations(place, "has", "in", latest))
    .filter((edge) => edge.role === "use")
    .map((edge) => edge.source);

async function readPolicy(context: WorldContext, place: string) {
  const node = await context.node(policyId(place));
  if (node?.kind !== "script" || !node.basePolicy) return;
  const people = (
    await context.relations(node.id, "status", "out", latest)
  ).filter((edge) => edge.role === "about");
  const list = (mark: string) => people.filter((edge) => edge.text === mark);
  return {
    node,
    policy: node.basePolicy,
    allow: list(marks.allow),
    ban: list(marks.ban),
  };
}

const policyText = (name: string, { access, capacity, fee }: BasePolicy) =>
  [
    `「${name}」の拠点の条件。`,
    access === "invited" ? "許可された人物だけが入れる。" : "誰でも入れる。",
    capacity ? `定員${capacity}人。` : "",
    fee ? `入場料は「${fee.label}×${fee.count}」。` : "",
  ].join("");

// 内側から外側へ part-of をたどった場所。自身を含む。
async function enclosing(context: WorldContext, place?: string) {
  const seen = new Set<string>(place ? [place] : []);
  for (const id of seen) {
    if (seen.size > 64) break;
    for (const parent of await context.partParents(id, latest))
      seen.add(parent);
  }
  return seen;
}

/** 移動元を内側に含まない木へ入るときに、その木の条件を確かめ、払う入場料を返す。 */
export async function checkBaseEntry(
  db: Db,
  world: string,
  context: WorldContext,
  mover: string,
  from: string | undefined,
  to: string | undefined,
): Promise<BaseFee[]> {
  if (!to || from === to) return [];
  const outside = await enclosing(context, from);
  const fees: BaseFee[] = [];
  for (const place of await enclosing(context, to)) {
    if (outside.has(place)) continue;
    const base = await readPolicy(context, place);
    if (!base) continue;
    const holders = await registrants(context, place);
    if (holders.includes(mover)) continue;
    const name = (await context.node(place))?.text ?? "場所";
    const { access, capacity, fee } = base.policy;
    if (base.ban.some((edge) => edge.target === mover))
      reject("BASE_BANNED", `「${name}」への出入りを禁じられています`);
    if (
      access === "invited" &&
      !base.allow.some((edge) => edge.target === mover)
    )
      reject(
        "BASE_INVITED_ONLY",
        `「${name}」には、許可された人物しか入れません`,
      );
    if (capacity && place === to) {
      const present = (
        await context.locationSubjects(place, latest, { limit: capacity + 32 })
      ).filter((id) => id !== mover);
      const { rows } = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM (
           SELECT actor_id FROM world_controlled_actor WHERE world_id=$1 AND actor_id=ANY($2::uuid[])
           UNION SELECT actor_id FROM bot_npc WHERE world_id=$3 AND actor_id=ANY($2::uuid[])) people`,
        [context.worldId, present, world],
      );
      if (rows[0]!.n >= capacity)
        reject("BASE_FULL", `「${name}」は定員の${capacity}人に達しています`);
    }
    if (!fee) continue;
    const itemId = await context.paymentStack(
      mover,
      fee.seriesId,
      fee.label,
      fee.count,
    );
    if (!itemId)
      reject(
        "BASE_FEE_SHORT",
        `「${name}」へ入るには、入場料として手持ちの「${fee.label}×${fee.count}」が要ります`,
      );
    fees.push({
      payer: mover,
      placeId: place,
      itemId,
      label: fee.label,
      count: fee.count,
      registrants: holders,
    });
  }
  return fees;
}

export const feeMoves = (fees: readonly BaseFee[]): BelongingOp[] =>
  fees.map((fee) => ({
    type: "move",
    item: fee.itemId,
    from: fee.payer,
    to: fee.placeId,
    count: fee.count,
    basis: "入場料",
  }));

export async function feeNotices(
  context: WorldContext,
  request: string,
  fees: readonly BaseFee[],
) {
  const named = async (id: string) => (await context.node(id))?.text ?? "人物";
  const notices = [];
  for (const fee of fees) {
    const place = await named(fee.placeId),
      item = `「${fee.label}×${fee.count}」`;
    notices.push({
      actorId: fee.payer,
      id: derivedId(`${request}:base-fee:${fee.placeId}:${fee.payer}`),
      text: `「${place}」に入るため、入場料${item}を払いました。`,
    });
    const payer = await named(fee.payer);
    for (const actorId of fee.registrants)
      notices.push({
        actorId,
        id: derivedId(`${request}:base-fee:${fee.placeId}:${actorId}`),
        text: `${payer}が「${place}」に入り、入場料${item}が「${place}」に置かれました。`,
      });
  }
  return notices;
}

async function describe(context: WorldContext, place: string) {
  const base = await readPolicy(context, place);
  const people = async (edges: { target: string }[]) =>
    Promise.all(
      edges.map(async ({ target }) => ({
        actorId: target,
        name: (await context.node(target))?.text ?? "人物",
      })),
    );
  return {
    placeId: place,
    name: (await context.node(place))?.text ?? "場所",
    access: base?.policy.access ?? "open",
    ...(base?.policy.capacity && { capacity: base.policy.capacity }),
    ...(base?.policy.fee && { fee: base.policy.fee }),
    allow: await people(base?.allow ?? []),
    ban: await people(base?.ban ?? []),
  };
}

export async function configureBase(
  store: WorldStore,
  context: WorldContext,
  actor: string,
  input: Configure,
  at: number,
) {
  if (!(await store.receipt(context.worldId, input.requestId))) {
    const place = await context.node(input.placeId);
    if (
      place?.kind !== "existence" ||
      !(await registrants(context, input.placeId)).includes(actor)
    )
      reject(
        "BASE_REGISTRANT_REQUIRED",
        "拠点の条件を決められるのは、その場所を保管先に登録した人物だけです",
      );
    const current = await readPolicy(context, input.placeId);
    let fee = current?.policy.fee;
    if (input.fee === null) fee = undefined;
    else if (input.fee) {
      const item = await context.node(input.fee.itemId);
      if (
        item?.kind !== "existence" ||
        !item.seriesId ||
        (await context.holding(item.id))?.source !== actor
      )
        reject(
          "BASE_FEE_SERIES_REQUIRED",
          "入場料には、手持ちの系列のある品を指定してください",
        );
      fee = {
        seriesId: item.seriesId,
        label: item.text,
        count: input.fee.count,
      };
    }
    const capacity =
      input.capacity === undefined ? current?.policy.capacity : input.capacity;
    const policy: BasePolicy = {
      access: input.access ?? current?.policy.access ?? "open",
      ...(capacity && { capacity }),
      ...(fee && { fee }),
    };
    const node = {
      id: policyId(input.placeId),
      kind: "script" as const,
      type: "base-policy" as const,
      text: policyText(place.text, policy),
      basePolicy: policy,
    };
    const changes: Change = {
      nodes: current ? [] : [node],
      revisions: current ? [node] : [],
      edges: current
        ? []
        : [
            {
              id: derivedId(`${node.id}:content`),
              kind: "status",
              role: "content",
              text: "base-policy",
              source: input.placeId,
              target: node.id,
              period: { from: at },
            },
          ],
      endEdges: [],
    };
    for (const key of ["allow", "ban"] as const) {
      const wanted = input[key];
      if (!wanted) continue;
      const existing = current?.[key] ?? [];
      changes.endEdges.push(
        ...existing
          .filter((edge) => !wanted.includes(edge.target))
          .map((edge) => edge.id),
      );
      for (const person of new Set(wanted)) {
        if (existing.some((edge) => edge.target === person)) continue;
        if ((await context.node(person))?.kind !== "existence")
          reject("BASE_PERSON_NOT_FOUND", "指定した人物が見つかりません");
        changes.edges.push({
          id: derivedId(`${input.requestId}:${marks[key]}:${person}`),
          kind: "status",
          role: "about",
          text: marks[key],
          source: node.id,
          target: person,
          period: { from: at },
        });
      }
    }
    await commitPlayChange(
      store,
      await store.claim(context.worldId, input.requestId),
      context,
      { commitId: input.requestId, at, changes },
      directChangeScope(changes),
    );
  }
  return describe(store.context(context.worldId), input.placeId);
}
