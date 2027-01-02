import type { BasePolicy, Change, PlayCommand } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { AccessError } from "../http/access-error.js";
import type { BelongingOp } from "../world/belongings.js";
import { directPlaces } from "../world/locations.js";
import { derivedId } from "../world/model.js";
import type { WorldContext, WorldStore } from "../world/store.js";
import { isPermanentlyDead } from "./death-policy.js";
import { commitPlayChange, directChangeScope } from "./play-change-scope.js";

// 拠点の条件（ADR-143）。場所と設置した家具ごとに1件のscriptに持ち、許可・出禁の人物はそこからのstatus/aboutで表す。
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

export const registrants = async (context: WorldContext, place: string) =>
  (await context.relations(place, "has", "in", latest))
    .filter((edge) => edge.role === "use")
    .map((edge) => edge.source);

export async function readPolicy(context: WorldContext, place: string) {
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

const policyText = (
  name: string,
  { access, capacity, fee, pickup, consume }: BasePolicy,
) =>
  [
    `「${name}」の拠点の条件。`,
    access === "invited"
      ? "許可された人物だけが入れる。"
      : fee?.keep
        ? ""
        : "誰でも入れる。",
    capacity ? `定員${capacity}人。` : "",
    fee
      ? fee.keep
        ? `「${fee.label}×${fee.count}」を持つ人物だけが入れる。`
        : `入場料は「${fee.label}×${fee.count}」。`
      : "",
    pickup?.length
      ? `登録者以外も、${pickup.map((kind) => (kind === "public" ? "誰でも受け取れる形" : "受取人を決めた形")).join("か")}で品を預けられる。`
      : "",
    consume
      ? "登録者以外も、ここにいる間、置かれた品を自分のために使える。"
      : "",
  ].join("");

// 登録者でない人物が、出禁と招待制の条件を満たすかを確かめる。
type Base = Awaited<ReturnType<typeof readPolicy>>;
const banned = (base: Base, person: string) =>
  !!base?.ban.some((edge) => edge.target === person);
const uninvited = (base: Base, person: string) =>
  base?.policy.access === "invited" &&
  !base.allow.some((edge) => edge.target === person);
function admit(base: Base, person: string, name: string, use: string) {
  if (banned(base, person))
    reject("BASE_BANNED", `「${name}」への${use}を禁じられています`);
  if (uninvited(base, person))
    reject(
      "BASE_INVITED_ONLY",
      `「${name}」への${use}は、許可された人物だけができます`,
    );
}

/** 場所に置かれた品を、その場で自分のために使えるか。登録された保管先は、登録者が開いたときだけ他の人も使える（ADR-231）。 */
export async function usableStock(
  context: WorldContext,
  place: string,
  person: string,
) {
  const access = await context.storageAccess(place, person);
  if (!access.registered || access.allowed) return true;
  const base = await readPolicy(context, place);
  return (
    !!base?.policy.consume && !banned(base, person) && !uninvited(base, person)
  );
}

/** 登録者でない人物が手元の品を保管先へ預けるときに、受け取り枠と参加権を確かめる。 */
export async function checkDeposit(
  context: WorldContext,
  storage: string,
  person: string,
  kinds: readonly ("public" | "addressed")[],
) {
  if ((await registrants(context, storage)).includes(person)) return;
  const base = await readPolicy(context, storage);
  const name = (await context.node(storage))?.text ?? "保管先";
  if (!kinds.every((kind) => base?.policy.pickup?.includes(kind)))
    reject(
      "BASE_PICKUP_UNAVAILABLE",
      `「${name}」の受け取り枠では、その形で預けられません`,
    );
  admit(base, person, name, "預け入れ");
}

// 内側から外側へ part-of をたどった場所。自身を含み、known とその外側は含まない。
async function enclosing(
  context: WorldContext,
  place?: string,
  known: ReadonlySet<string> = new Set(),
) {
  const seen = new Set<string>(place && !known.has(place) ? [place] : []);
  for (const id of seen)
    for (const parent of await context.partParents(id, latest))
      if (!known.has(parent)) seen.add(parent);
  return seen;
}

/**
 * 共有伝言を読み書きできる、直接いる場所（ADR-244）。同乗やリスポーンのように入場の条件を確かめずに着くこともあるので、
 * 外側の場所も含め、数に上限を置かずに毎回確かめる。引かれる入場料と定員は入るときだけの条件なので見ない。
 */
export async function boardPlace(context: WorldContext, person: string) {
  if (await isPermanentlyDead(context, person))
    reject("ACTOR_DEAD", "この人物は死亡しています");
  const [here] = await directPlaces(context, person);
  if (!here || (await context.marked(here, "status", "vehicle")).length)
    reject(
      "BOARD_PLACE_REQUIRED",
      "共有伝言は、場所に直接いるときだけ使えます。乗り物からは降りてください",
    );
  for (const place of await enclosing(context, here)) {
    const base = await readPolicy(context, place);
    if (!base || (await registrants(context, place)).includes(person)) continue;
    const name = (await context.node(place))?.text ?? "場所";
    admit(base, person, name, "共有伝言の利用");
    const { fee } = base.policy;
    if (
      fee?.keep &&
      !(await context.paymentStack(person, fee.seriesId, fee.label, fee.count))
    )
      reject(
        "BASE_FEE_SHORT",
        `「${name}」で共有伝言を使うには、手持ちの「${fee.label}×${fee.count}」が要ります`,
      );
  }
  return { id: here, text: (await context.node(here))?.text ?? "場所" };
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
  const places = [...(await enclosing(context, to, outside))];
  // 条件のある場所をまとめて選び、入れ子が深くても場所ごとには読まない。
  const policies = await context.nodes(places.map(policyId));
  for (const place of places) {
    if (!policies.has(policyId(place))) continue;
    const base = await readPolicy(context, place);
    if (!base) continue;
    const holders = await registrants(context, place);
    if (holders.includes(mover)) continue;
    const name = (await context.node(place))?.text ?? "場所";
    const { capacity, fee } = base.policy;
    admit(base, mover, name, "出入り");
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
        `「${name}」へ入るには、${fee.keep ? "" : "入場料として"}手持ちの「${fee.label}×${fee.count}」が要ります`,
      );
    // 持っていれば入れる品は引かない。
    if (fee.keep) continue;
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
    pickup: base?.policy.pickup ?? [],
    consume: base?.policy.consume ?? false,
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
        "拠点の条件を決められるのは、その場所や家具を保管先に登録した人物だけです",
      );
    // 入場の条件は場所にだけ効く。
    if (
      (input.capacity || input.fee || input.consume) &&
      (await context.installation(input.placeId))
    )
      reject(
        "BASE_PLACE_ONLY",
        "人数・入場料・置かれた品の利用は場所にだけ決められます",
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
        ...(input.fee.keep && { keep: true }),
      };
    }
    const capacity =
      input.capacity === undefined ? current?.policy.capacity : input.capacity;
    const pickup = input.pickup ?? current?.policy.pickup;
    const consume = input.consume ?? current?.policy.consume;
    const policy: BasePolicy = {
      access: input.access ?? current?.policy.access ?? "open",
      ...(capacity && { capacity }),
      ...(fee && { fee }),
      ...(pickup?.length && { pickup: [...new Set(pickup)] }),
      ...(consume && { consume }),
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
