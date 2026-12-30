import type { Change, PlayRequestReport } from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import type { Receipt, WorldStore } from "../world/store.js";
import type { ConsumptionOp } from "./gm-ops.js";
import type { ReadWithin } from "./observation.js";

type Report = z.infer<typeof PlayRequestReport>;
type Judged = NonNullable<Report["consumption"]> & {
  verdict: Report["checks"][number]["verdict"];
  reason?: NonNullable<Report["checks"][number]["reason"]>;
  basis: string;
};
/** 申請の行に残る、手当て・置き換えの選択と判定。 */
export type TreatmentRow = {
  /** 選択式で選んだ申請の種類。null は記録なし。 */
  template: string | null;
  /** 使い切る品を選んだ欄の数。null は選択の記録なし。 */
  chosen: number | null;
  /** 判定ごとの成否と消費の操作。null は判定の記録なし。 */
  parts: { success: boolean | null; ops: ConsumptionOp[] | null }[] | null;
};
/** 確定で減った品と個数。null は、減ったか手元を離れたが、個数を確かめられないもの。 */
export type Losses = Map<string, number | null>;
type Unread = "read-failed" | "truncated" | "not-recorded";
export type ConsumptionFacts = {
  row: TreatmentRow;
  /** 確定記録がなければ undefined。 */
  losses: Losses | Unread | undefined;
};

export const treats = (template: string | null) =>
  template === "treat" || template === "replace";
// 1つの申請が動かす品の数を大きく超える確定は、読み切らずに不明とする。
const limit = 200;

export async function readTreatment(
  db: Pick<pg.PoolClient, "query">,
  worldId: string,
  id: string,
): Promise<TreatmentRow> {
  const { rows } = await db.query<TreatmentRow>(
    `SELECT t.template,CASE WHEN jsonb_typeof(r.judgment->'picks')='object' THEN (SELECT count(*)::int FROM jsonb_object_keys(r.judgment->'picks') k WHERE k ~ '^material[0-9]*$') END AS chosen,
        CASE WHEN t.template IN ('treat','replace') THEN (SELECT jsonb_agg(jsonb_build_object(
          'success',CASE WHEN jsonb_typeof(p->'success')='boolean' THEN p->'success' END,
          'ops',CASE WHEN jsonb_typeof(o)='array' THEN o END))
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v->'proposals')='array' THEN v->'proposals'
            WHEN jsonb_typeof(v)='object' THEN jsonb_build_array(v) END) p
          CROSS JOIN LATERAL (SELECT coalesce(p#>'{setting,ops}',p->'ops') AS o) x) END AS parts
      FROM bot_request r CROSS JOIN LATERAL (SELECT r.judgment->>'template' AS template,
        coalesce(nullif(r.result->'outcome','null'),r.outcome) AS v) t
      WHERE r.world_id=$1 AND r.id=$2`,
    [worldId, id],
  );
  return rows[0]!;
}

/** 確定記録が指す改訂前の版と、終わった所持から、その確定だけで減った個数を読む。 */
export async function readLosses(
  store: Pick<WorldStore, "edges" | "itemsBefore">,
  graph: string,
  { changes, versions }: Pick<Receipt, "changes" | "versions">,
  within: ReadWithin,
): Promise<Losses | Unread> {
  const revisions = changes.revisions.filter((n) => n.kind === "existence");
  if (revisions.length + changes.endEdges.length > limit) return "truncated";
  const ended = changes.endEdges.length
    ? await within((config) => store.edges(graph, changes.endEdges, config))
    : new Map<string, Change["edges"][number]>();
  if (!ended) return "read-failed";
  // 終わった関係の記録がなければ、どの品が手元を離れたか分からない。
  if (changes.endEdges.some((id) => !ended.has(id))) return "not-recorded";
  const holds = (e: Change["edges"][number]) => e.kind === "has" && !e.role;
  const released = new Set(
    [...ended.values()].filter(holds).map(({ target }) => target),
  );
  const entries = [
    ...revisions.map(({ id }) => ({
      id,
      version: versions?.[`node:${id}`]?.before ?? null,
      revised: true,
    })),
    // 所持の終了だけでは品の版が進まず、確定記録にも残らない。品の今の記録を読む。
    ...[...released]
      .filter((id) => !revisions.some((n) => n.id === id))
      .map((id) => ({ id, version: null, revised: false })),
  ];
  const before = entries.length
    ? await within((config) => store.itemsBefore(graph, entries, config))
    : new Map<string, never>();
  if (!before) return "read-failed";
  const losses: Losses = new Map();
  let gained = false;
  for (const now of revisions) {
    const prior = before.get(now.id);
    const lost = prior && (prior.count ?? 1) - (now.count ?? 1);
    if (lost && lost < 0) gained = true;
    if (lost === undefined || released.has(now.id)) losses.set(now.id, null);
    else if (lost > 0) losses.set(now.id, lost);
    // 個数を変えずに呼称を改めた品は、使い切った後の残品かもしれない。
    else if (!lost && prior!.text !== now.text) losses.set(now.id, null);
  }
  for (const id of released)
    if (!losses.has(id))
      losses.set(
        id,
        // 持ち主が替わったか、ほかの束へ移ったかもしれない品は、使い切りと決めない。
        gained || changes.edges.some((e) => holds(e) && e.target === id)
          ? null
          : (before.get(id)?.count ?? null),
      );
  return losses;
}

/** 保存した消費予定と、同じ要求の確定で減った個数を比べる。予定から消費数を補わない。 */
export function judgeConsumption(
  { row: { template, chosen, parts }, losses }: ConsumptionFacts,
  command: string | null,
  world: Report["request"]["world"],
  unsaved: "changing" | "not-recorded" | undefined,
): Judged {
  const none = { consumed: null, items: null };
  const unknown = (
    reason: NonNullable<Judged["reason"]>,
    basis: string,
    known: Pick<Judged, "consumed" | "items"> = none,
  ): Judged => ({ ...known, verdict: "unknown", reason, basis });
  if (
    template ? !treats(template) : command && !/^(oppose|update)$/.test(command)
  )
    return {
      ...none,
      verdict: "not-applicable",
      basis: "選択式の手当て・置き換えではない申請です",
    };
  if (!template)
    return unknown(
      unsaved ?? "not-recorded",
      "選択式の手当て・置き換えだったかの記録がありません",
    );
  const ops = (parts ?? []).flatMap(({ success, ops }) =>
    (ops ?? []).flatMap((op) =>
      op.id && op.label !== undefined && (op.op === "end" || op.op === "revise")
        ? [{ success, id: op.id, used: op.used ?? null }]
        : [],
    ),
  );
  const failed = !!parts?.length && parts.every((p) => p.success === false);
  // 判定に消費の操作がないだけでは、予定なしとしない。品を選ばなかった記録と合わせて決める。
  const planned =
    ops.length > 0 || (chosen === 0 && !!parts?.length) ? ops : null;
  const plan = !planned
    ? "消費予定の記録なし"
    : planned.length
      ? `消費予定は${planned.length}件`
      : "使い切る品の選択なし";
  const blank = {
    consumed: null,
    items:
      planned?.map(({ used }) => ({ planned: used, consumed: null })) ?? null,
  };
  if (!losses || typeof losses === "string")
    return unknown(
      typeof losses === "string"
        ? losses
        : world === "unavailable"
          ? "read-failed"
          : world === "pending"
            ? "changing"
            : "not-recorded",
      `${plan}。${
        losses === "truncated"
          ? "確定した変更が多く、読み切っていません"
          : losses === "not-recorded"
            ? "確定した変更のうち、終わった関係の記録が足りません"
            : losses || world === "unavailable"
              ? "世界の記録を読めませんでした"
              : "この申請の世界の確定記録がありません"
      }。消費数は分かりません`,
      blank,
    );
  if (!parts?.length || parts.some(({ success }) => success === null))
    return unknown(
      unsaved ?? "not-recorded",
      `${plan}。判定の成否の記録がなく、確定した変更を消費と結び付けられません`,
      blank,
    );
  // 減った個数と、成功なら予定した個数、失敗なら0が合うときだけ、消費数とする。
  const compared = ops.map(({ id, success, used }) => {
    const lost = losses.has(id) ? losses.get(id)! : 0;
    const expected = success ? used : 0;
    // 同じ品が2回出る予定は、減った個数を分けられない。
    const clear =
      lost !== null &&
      expected !== null &&
      ops.filter((op) => op.id === id).length === 1;
    return {
      planned: used,
      consumed: clear && lost === expected ? lost : null,
      differs: clear && lost !== expected,
    };
  });
  const known =
    planned && compared.map(({ planned, consumed }) => ({ planned, consumed }));
  const sure = compared.filter(({ consumed }) => consumed !== null).length;
  const other = [...losses.keys()].filter(
    (id) => !ops.some((op) => op.id === id),
  ).length;
  if (sure < ops.length || other)
    return {
      ...(compared.some(({ differs }) => differs)
        ? { verdict: "mismatch" as const }
        : { verdict: "unknown" as const, reason: "not-recorded" as const }),
      consumed: null,
      items: known,
      basis: `${plan}。同じ確定で消費数を確かめられた予定は${sure}件、予定にない所持の変更は${other}件です。合計は分かりません`,
    };
  // 失敗した申請は、予定の記録が足りなくても、確定に減った品がなければ消費なしと分かる。
  if (!failed && (chosen === null ? !ops.length : ops.length < chosen))
    return unknown(
      "not-recorded",
      `${plan}。使い切る品の選択と予定の記録がそろわないため、確かめられた分を合計とは示しません`,
      { consumed: null, items: known },
    );
  const consumed = (known ?? []).reduce((n, item) => n + item.consumed!, 0);
  return {
    consumed,
    items: known,
    verdict: "match",
    basis: `${plan}。${failed ? "判定は失敗し、" : ""}同じ要求の確定で減った個数は${consumed}`,
  };
}
