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
/**
 * 確定で減った品と個数。null は、減ったか手元を離れたが、個数を確かめられないもの。
 * ended は所持が終わった品。個数は確定記録の版で裏付けられないので、予定との不一致の根拠にしない。
 */
export type Losses = Map<string, { count: number | null; ended?: true }>;
type Unread = "read-failed" | "not-recorded";
export type ConsumptionFacts = {
  row: TreatmentRow;
  /** 確定記録がなければ undefined。 */
  losses: Losses | Unread | undefined;
};

export const treats = (template: string | null) =>
  template === "treat" || template === "replace";

export async function readTreatment(
  db: Pick<pg.PoolClient, "query">,
  worldId: string,
  id: string,
): Promise<TreatmentRow> {
  const { rows } = await db.query<
    Omit<TreatmentRow, "chosen"> & { picked: string[] | null }
  >(
    `SELECT t.template,CASE WHEN jsonb_typeof(r.judgment->'picks')='object' THEN array(SELECT jsonb_object_keys(r.judgment->'picks')) END AS picked,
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
  const { picked, ...row } = rows[0]!;
  return {
    ...row,
    // 必ず選ぶ状態がない記録は、選択が欠けているので、品を選ばなかった裏付けにしない。
    chosen: picked?.includes("state")
      ? picked.filter((slot) => /^material\d*$/.test(slot)).length
      : null,
  };
}

/** 確定記録が指す改訂前の版と、終わった所持から、その確定だけで減った個数を読む。 */
export async function readLosses(
  store: Pick<WorldStore, "edges" | "itemsBefore">,
  graph: string,
  { at, changes, versions }: Pick<Receipt, "at" | "changes" | "versions">,
  within: ReadWithin,
): Promise<Losses | Unread> {
  const revisions = changes.revisions.filter((n) => n.kind === "existence");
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
  const revised = new Set(revisions.map(({ id }) => id));
  const entries = [
    ...revisions.map(({ id }) => ({
      id,
      version: versions?.[`node:${id}`]?.before ?? null,
      unchangedSince: null,
    })),
    // 所持の終了だけでは品の版が進まず、確定記録にも残らない。確定と同じ時刻か、その後に改訂された品は読まない。
    ...[...released]
      .filter((id) => !revised.has(id))
      .map((id) => ({ id, version: null, unchangedSince: at })),
  ];
  const before = entries.length
    ? await within((config) => store.itemsBefore(graph, entries, config))
    : new Map<string, never>();
  if (!before) return "read-failed";
  // 同じ確定で取り分け・移転・残品の元になった品は、減った分をすべて消費とは言えない。
  const moved = new Set<string>();
  // どの品から移ったか分からない増加や新しい品があれば、どの品の減少も消費と区別できない。
  let blurred = false;
  const created = new Map(changes.nodes.map((n) => [n.id, n.kind]));
  for (const e of changes.edges) {
    if (!holds(e) && !(e.role === "about" && e.text === "ground-item"))
      continue;
    const kind = created.get(e.target);
    if (e.splitDescription) moved.add(e.splitDescription.source);
    else if (!kind) moved.add(e.target);
    else if (kind === "existence") blurred = true;
  }
  const left = revisions.map((now) => {
    const prior = before.get(now.id);
    return {
      now,
      lost: prior && (prior.count ?? 1) - (now.count ?? 1),
      renamed: !!prior && prior.text !== now.text,
    };
  });
  // 改訂前を読めない品は、同じ呼称の品から移った分で増えたかもしれない。
  const unread = new Set(
    left.flatMap(({ now, lost }) => (lost === undefined ? [now.text] : [])),
  );
  blurred ||= left.some(({ lost }) => lost !== undefined && lost < 0);
  const losses: Losses = new Map();
  for (const { now, lost, renamed } of left)
    // 個数を変えずに呼称を改めた品は、使い切った後の残品かもしれない。
    if (lost === undefined || lost > 0 || renamed || released.has(now.id))
      losses.set(now.id, {
        count:
          !lost ||
          renamed ||
          blurred ||
          moved.has(now.id) ||
          released.has(now.id) ||
          unread.has(now.text)
            ? null
            : lost,
      });
  for (const id of released)
    if (!losses.has(id)) {
      const prior = before.get(id);
      losses.set(id, {
        ended: true,
        count:
          !prior || blurred || moved.has(id) || unread.has(prior.text)
            ? null
            : (prior.count ?? null),
      });
    }
  return losses;
}

/** 保存した消費予定と、同じ要求の確定で減った個数を比べる。予定から消費数を補わない。 */
export function judgeConsumption(
  { row: { template, chosen, parts }, losses }: ConsumptionFacts,
  {
    command,
    world,
    attributed,
    pending,
  }: {
    command: string | null;
    world: Report["request"]["world"];
    /** 応答の確定IDが要求IDと食い違わないか。 */
    attributed: boolean;
    /** 結果が未保存か、照会中に記録が変わった。 */
    pending: "changing" | "not-recorded" | undefined;
  },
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
      pending ?? "not-recorded",
      "選択式の手当て・置き換えだったかの記録がありません",
    );
  const ops = (parts ?? []).flatMap(({ success, ops }) =>
    (ops ?? []).flatMap((op) =>
      op.id && op.label !== undefined && (op.op === "end" || op.op === "revise")
        ? [{ success, id: op.id, used: op.used ?? null }]
        : [],
    ),
  );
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
  const lacking = (
    reason: NonNullable<Judged["reason"]>,
    basis: string,
  ): Judged =>
    unknown(reason, `${plan}。${basis}。消費数は分かりません`, blank);
  if (losses === "read-failed" || world === "unavailable")
    return lacking("read-failed", "世界の記録を読めませんでした");
  if (pending)
    return lacking(
      pending,
      pending === "changing"
        ? "処理中か、照会中に記録が変わりました"
        : "申請の結果は未保存です",
    );
  if (!attributed)
    return lacking(
      "not-recorded",
      "応答の確定IDが要求IDと違い、この申請の消費か確かめられません",
    );
  if (losses === "not-recorded")
    return lacking(
      "not-recorded",
      "確定した変更のうち、終わった関係の記録が足りません",
    );
  if (!losses)
    return lacking("not-recorded", "この申請の世界の確定記録がありません");
  if (!parts?.length || parts.some(({ success }) => success === null))
    return lacking("not-recorded", "判定の成否の記録がありません");
  // 減った個数と、成功なら予定した個数、失敗なら0が合うときだけ、消費数とする。
  const times = new Map<string, number>();
  for (const { id } of ops) times.set(id, (times.get(id) ?? 0) + 1);
  const compared = ops.map(({ id, success, used }) => {
    const { count: lost, ended } = losses.get(id) ?? { count: 0 };
    const expected = success ? used : 0;
    // 同じ品が2回出る予定は、減った個数を分けられない。
    const clear = lost !== null && expected !== null && times.get(id) === 1;
    return {
      planned: used,
      // 選択の記録がなければ、減っていないことを0とは示さない。
      consumed:
        clear && lost === expected && (lost || chosen !== null) ? lost : null,
      differs: clear && !ended && lost !== expected,
    };
  });
  const known =
    planned && compared.map(({ planned, consumed }) => ({ planned, consumed }));
  const sure = compared.filter(({ consumed }) => consumed !== null).length;
  const other = [...losses.keys()].filter((id) => !times.has(id)).length;
  if (sure < ops.length || other)
    return {
      ...(compared.some(({ differs }) => differs)
        ? { verdict: "mismatch" as const }
        : { verdict: "unknown" as const, reason: "not-recorded" as const }),
      consumed: null,
      items: known,
      basis: `${plan}。同じ確定で消費数を確かめられた予定は${sure}件、予定にない所持の変更は${other}件です。合計は分かりません`,
    };
  if (!known || ops.length !== chosen)
    return unknown(
      "not-recorded",
      `${plan}。${chosen === null ? "使い切る品の選択の記録がありません" : `選んだ品の記録は${chosen}件で、保存した予定と数が合いません`}。合計は分かりません`,
      { consumed: null, items: known },
    );
  const consumed = known.reduce((n, item) => n + item.consumed!, 0);
  return {
    consumed,
    items: known,
    verdict: "match",
    basis: `${plan}。同じ要求の確定で減った個数は${consumed}`,
  };
}
