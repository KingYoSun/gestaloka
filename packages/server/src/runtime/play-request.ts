import type pg from "pg";
import type { z } from "zod";
import { PlayRequestReport, type MissingReason } from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { derivedId } from "../world/model.js";
import type { WorldStore } from "../world/store.js";
import type { EscrowedReward, Reward } from "./blueprints.js";
import { type DeliveryRecord, recoveredMessage } from "./bot-play.js";
import { readSnapshot, type ReadWithin } from "./observation.js";
import { rewardFreed } from "./reservation-outcomes.js";
import {
  type ConsumptionFacts,
  judgeConsumption,
  readLosses,
  readTreatment,
  treats,
} from "./request-consumption.js";
import { changingTrade, judgeTrade, readTradeRow } from "./request-trade.js";
import {
  readReservationTraces,
  type ReservationRecord,
} from "./reservation-trace.js";

type Report = z.infer<typeof PlayRequestReport>;
type Check = Report["checks"][number];
type Reason = z.infer<typeof MissingReason>;

/** 判定に使った対象と、結果を保存した回の支払い（ADR-243）。 */
export type JudgedTrace = Pick<
  ReservationRecord,
  "kind" | "candidates" | "selection" | "create" | "count" | "payment"
>;
const judgedTarget = (trace: JudgedTrace | undefined) =>
  trace?.candidates.find(({ number }) => number === trace.selection.number);
export type RequestRow = {
  id: string;
  command: string | null;
  actor_id: string;
  received_at: Date | null;
  state: string | null;
  recovered: boolean | null;
  commit_id: string | null;
  spent: number | null;
  charged: number;
  success: boolean | null;
  /** 設計図の着工と抽選器の設定・公開の、審査の合否。判定の表示だけに使う。 */
  reviewed: boolean | null;
  /** 応答か保存した判定に出目がある。抽選なしの成立は、回数を数えない。 */
  rolled: boolean;
  // 照合で選んだ番号。null は該当なし、-1 は記録なし。
  selected: number | null;
  arrival: boolean | null;
  /** 予約を作った応答に残る、取り置いた報酬の品と個数。 */
  deposit: { itemId?: string; remaining: number } | null;
  advanced: {
    counted: boolean;
    reservationId?: string;
    requirement?: number;
    provided?: number;
  } | null;
  provision: Provision | null;
  /** 取り下げの応答に残る、対象の予約。 */
  withdrawn: string | null;
  /** 発言の申請か。null は操作名の記録なし。 */
  say: boolean | null;
  /** 発言の申請に残る、登場の判定。発言でなければ null。 */
  appearance: {
    /** 登場を指定した発言だけが通る判定の受付か、選択式の登場の記録がある。 */
    designated: boolean;
    /** 選択式の申請が最後に断られた理由のコード。 */
    stop: string | null;
    /** 応答にある登場の数。null は記録なし。 */
    named: number | null;
    roll: {
      success: boolean | null;
      reason: string | null;
      rolled: boolean;
      repeated: boolean;
    } | null;
  } | null;
};
/** 予約への提供・取り下げ・中止の処理記録。処理の途中は意図を、終われば結果だけを残す。 */
type Provision = {
  reservationId: string;
  /** 処理の途中だけ残る、世界の確定ID。 */
  commit: string | null;
  conflict: boolean;
  /** この処理の確定で報酬を払った。 */
  paid: boolean;
  /** 処理した後の要件。null は、この処理で予約が終わったことを示す。 */
  requirements: { count: number; provided: number }[] | null;
  /** 設計図の進行形式。設計図の予約でなければ null。 */
  mode: string | null;
  /** まだ取り置かれている提供分。 */
  added: { requirement: number; count: number } | null;
};
type ReservationRow = {
  id: string;
  actor_id: string;
  requirements: { count: number; provided: number }[] | null;
  reward: Reward | null;
};
export type PlayRequestFacts = {
  worldId: string;
  id: string;
  request: RequestRow;
  reservations: ReservationRow[];
  /** 予約の終了を本人へ知らせた記録。returned は、解いたと伝えた報酬の個数。 */
  notices: {
    id: string;
    reward: DeliveryRecord["reward"] | null;
    returned: number | null;
  }[];
  /** この申請が作った予約の成立の確定が、報酬の取り置きも解いたか。成立の確定がなければ undefined。 */
  freed?: ReturnType<typeof rewardFreed> | undefined;
  /** 世界の取り置きの品。品の記録がなければ null。 */
  heldItems: Map<string, string | null>;
  /** 世界の確定記録と取り置き。読めなければ undefined。 */
  receipts: Set<string> | undefined;
  holds: Map<string, number> | undefined;
  /** 世界に確定した発言の出来事にある登場の数。出来事を確かめられなければ undefined。 */
  entered?: number | undefined;
  /** 登場の照合を応答へ足す。省けば、足す前の版と同じ項目だけを返す（#1775）。 */
  appearance?: true | undefined;
  /** 手当て・置き換えの消費の記録。省けば、照合を足さない（#1757）。 */
  consumption?: ConsumptionFacts | undefined;
  /** 処理中か、読んでいる間に記録が変わった。 */
  changing: boolean;
  trace?: JudgedTrace | undefined;
};

// 多段の予約は最大4段。次の段のIDは、前の段のIDから決まる。
const stages = (id: string) => {
  const ids = [id];
  while (ids.length < 4) ids.push(derivedId(ids.at(-1)! + ":next"));
  return ids;
};
const commits = (id: string) => ({
  arrival: derivedId(id + ":arrival"),
  release: derivedId(id + ":release"),
});

/** 世界の確定ID。設計図の段階を完成させた提供だけは、要求IDでなく段階のIDで確定する。 */
export const committed = ({
  id,
  command,
  commit_id,
  provision,
}: RequestRow) => {
  if (!provision) return commit_id ?? id;
  const { commit, conflict, mode, requirements, reservationId } = provision;
  if (commit) return commit;
  // 加えた個数が残る提供は途中のもの。要件が消えるか次の段階の0個に替わるのは、完成させた提供だけ。
  if (
    command !== "provide" ||
    conflict ||
    !mode ||
    requirements?.some(({ provided }) => provided)
  )
    return id;
  const phase =
    requirements || mode === "build"
      ? "build"
      : mode === "craft"
        ? "craft"
        : "open";
  return derivedId(`blueprint:${reservationId}:${phase}`);
};

export const requestState = ({
  state,
  recovered,
  provision,
}: RequestRow): Report["request"]["state"] =>
  state === null
    ? "unfinished"
    : state === "receiving" || state === "pending"
      ? "receiving"
      : state === "cancelled"
        ? "cancelled"
        : state === "conflict" || provision?.conflict
          ? "conflict"
          : recovered
            ? "recovered"
            : "completed";

export async function readRequestRows(
  db: Pick<pg.PoolClient, "query">,
  worldId: string,
  ids: string[],
) {
  const { rows } = await db.query<RequestRow>(
    `SELECT r.id,r.command,r.actor_id,r.received_at,
        CASE WHEN r.result IS NOT NULL THEN coalesce(r.result->>'state','saved') END AS state,
        starts_with(r.result#>>'{action,message}',$3) AS recovered,r.result->>'commitId' AS commit_id,
        (r.result->>'spentSp')::int AS spent,CASE WHEN r.sp_user IS NULL THEN 0 ELSE r.sp_amount END AS charged,
        CASE WHEN jsonb_typeof(o.v->'success')='boolean' THEN (o.v->>'success')::boolean END AS success,coalesce(o.v ? 'roll',false) AS rolled,
        CASE WHEN r.command IN ('blueprint-start','draw-configure','draw-table-publish') AND jsonb_typeof(o.v->'accepted')='boolean' THEN (o.v->>'accepted')::boolean END AS reviewed,
        CASE jsonb_typeof(o.a) WHEN 'number' THEN (o.a#>>'{}')::int WHEN 'null' THEN NULL ELSE -1 END AS selected,
        r.result->'arrival' IS NOT NULL AS arrival,r.result#>'{arrival,reward}' AS deposit,r.result->'advanced' AS advanced,
        CASE WHEN r.command='withdraw' THEN r.result->>'reservationId' END AS withdrawn,
        s.say,CASE WHEN s.say THEN jsonb_build_object(
          'designated',r.prepared_turn IS NOT NULL OR coalesce(r.judgment->>'template'='appear',false),
          'stop',r.judgment#>>'{stop,code}',
          'named',CASE WHEN jsonb_typeof(r.result->'instantNpcs')='array' THEN jsonb_array_length(r.result->'instantNpcs') END,
          'roll',CASE WHEN jsonb_typeof(s.roll)='object' THEN jsonb_build_object('success',s.roll->'success','reason',s.roll->>'reason',
            'rolled',s.roll ? 'roll','repeated',coalesce(s.roll->'repeated'='true',false)) END) END AS appearance,
        CASE WHEN m.request IS NOT NULL THEN jsonb_build_object('reservationId',m.reservation,'commit',m.mutation->'commit',
          'conflict',coalesce(m.result->>'state'='conflict',false),'paid',coalesce(m.result ? 'paid',false),
          'requirements',m.result->'requirements','mode',m.result#>'{quest,template,mode}',
          'added',CASE WHEN c.id IS NOT NULL THEN jsonb_build_object('requirement',c.data->'requirement','count',c.data->'count') END) END AS provision
      FROM bot_request r LEFT JOIN reservation_mutation m ON m.request=r.id AND m.world=r.world_id
      LEFT JOIN bot_reservation_contribution c ON c.id=r.id AND c.reservation=m.reservation CROSS JOIN LATERAL (SELECT v,CASE WHEN jsonb_typeof(v#>'{setting,advances}')='array' THEN v#>'{setting,advances,0}' ELSE v#>'{setting,advances}' END AS a
        FROM (SELECT coalesce(r.result->'outcome',r.outcome) AS v) x) o
      CROSS JOIN LATERAL (SELECT coalesce(r.command,r.result#>>'{action,command}')='say' AS say,
        -- 手番の終了後に回収した応答には判定が残らない。出目と同時に保存した判定で補う。
        coalesce(nullif(r.result->'outcome','null'),r.creation_rolls->0) AS roll) s
      WHERE r.world_id=$1 AND r.id=ANY($2::uuid[])`,
    [worldId, ids, recoveredMessage],
  );
  return rows;
}

/** 読み取った記録を項目ごとに比べる。記録のない項目は推定せず、理由を付けて unknown にする。 */
export function comparePlayRequest(
  facts: PlayRequestFacts,
): Omit<Report, "observedAt"> {
  const { id, request, receipts, holds, trace } = facts;
  const { advanced, provision, withdrawn } = request;
  const checks: Check[] = [];
  const add = (
    item: Check["item"],
    verdict: Exclude<Check["verdict"], "unknown"> | Reason,
    basis: string,
    reservationId?: string,
  ) => {
    const known =
      verdict === "match" ||
      verdict === "mismatch" ||
      verdict === "not-applicable";
    // 処理の途中では、書き終えていない記録を食い違いと見なさない。
    const reason = !known
      ? verdict
      : verdict === "mismatch" && facts.changing
        ? "changing"
        : undefined;
    checks.push({
      item,
      ...(reservationId && { reservationId }),
      verdict: reason ? "unknown" : (verdict as Check["verdict"]),
      ...(reason && { reason }),
      basis:
        reason === "changing"
          ? `読み取った時点では、${basis}。処理中または照会中に記録が変わったため、この項目が不一致かどうかは判断できません`
          : basis,
    });
  };
  const saved = request.state !== null;
  // 断られたか止まった申請は、結果が空のまま残る。処理中の印がなければ、処理の途中とは示さない。
  const unsaved = facts.changing ? "changing" : "not-recorded";
  const unsavedText = `申請の結果は保存されていません${facts.changing ? "" : "。処理中の印もありません"}`;
  const recovered = !!request.recovered;
  const receipted = (commit: string) =>
    !receipts
      ? "unavailable"
      : receipts.has(commit)
        ? "present"
        : facts.changing
          ? "pending"
          : "absent";
  const unread = "世界の記録を読めませんでした";
  const commit = committed(request);
  const world = receipted(commit);
  const state = requestState(request);
  const waiting = state === "receiving";
  const failed = request.state === "conflict" || !!provision?.conflict;
  const provides = request.command === "provide" && !!provision;
  const escrowed = receipts?.has(derivedId(id + ":escrow-commit"));
  const paid = provision
    ? "not-separate"
    : receipted(derivedId(id + ":reward"));
  const savedRun = provision?.paid
    ? "same-commit"
    : (trace?.payment.savedRun ?? "unrecorded");
  const payer = provision?.paid
    ? provision.reservationId
    : (trace?.payment.from ?? null);

  const row = new Map(facts.reservations.map((r) => [r.id, r]));
  const notices = new Map(facts.notices.map((notice) => [notice.id, notice]));
  const follow = (root: string) => {
    const ids = stages(root);
    const current = ids.find((stage) => row.has(stage));
    const last = ids.findLast(
      (stage) =>
        notices.has(derivedId(stage + ":notice")) ||
        Object.values(commits(stage)).some((commit) => receipts?.has(commit)),
    );
    const state: Report["reservations"][number]["state"] = current
      ? current === root
        ? "active"
        : "advanced"
      : !last
        ? // この申請の処理で終わった予約。ほかの申請が終わらせた予約は推定しない。
          provision?.reservationId === root &&
          !failed &&
          saved &&
          !provision.requirements
          ? provides
            ? "fulfilled"
            : "released"
          : "unknown"
        : receipts?.has(commits(last).release)
          ? "released"
          : receipts?.has(commits(last).arrival)
            ? "fulfilled"
            : "ended";
    return { current: current ? row.get(current)! : undefined, last, state };
  };

  // 申請の結果と、世界の確定。
  if (!saved)
    add(
      "result",
      unsaved,
      world === "present"
        ? request.command === null
          ? "世界の確定記録があります。コマンドの記録がなく、未保存の申請結果が今後保存されるかは分かりません"
          : `世界の確定記録があります。申請結果は未保存です。同じ要求ID・同じ内容での再送${provision ? "" : "や、手番終了後の精算"}で保存される場合があります。今回が対象かどうかは、この照会では分かりません`
        : unsavedText,
    );
  else if (!receipts) add("result", "read-failed", unread);
  else if (waiting)
    add(
      "result",
      "not-applicable",
      world === "present"
        ? "相手が承認し、世界に確定しています。申請の結果は承認待ちのまま残ります"
        : "相手の承認待ちで終わった申請です。承認の確定記録はありません",
    );
  else if (request.state === "cancelled")
    add(
      "result",
      world === "present" ? "mismatch" : "match",
      `申請は取り消し、世界の確定記録は${world === "present" ? "あり" : "なし"}`,
    );
  else if (failed) {
    // 世界だけで確定していた納品は、予約が先に終わっていれば、取り置きを解いて取りやめる（#1753）。
    const returned = provides && receipts.has(derivedId(id + ":return"));
    add(
      "result",
      world === "present" && !returned ? "mismatch" : "match",
      returned
        ? "予約が先に終わっていたため納品を取りやめ、先に確定していた取り置きを解いた記録があります"
        : `申請は記録の競合で確定せずに終わり、世界の確定記録は${world === "present" ? "あり" : "なし"}`,
    );
  } else if (withdrawn && !provision) {
    const left = row.get(withdrawn);
    const released = receipts.has(commits(withdrawn).release);
    // 取り下げより先に成立していれば、応答も成立になる（#1753）。直す前の応答には、食い違いが残る。
    const settled = request.state === "accepted";
    const [verdict, basis] = receipts.has(commits(withdrawn).arrival)
      ? ([
          settled ? "match" : "mismatch",
          "世界では予約の成立が確定済みです",
        ] as const)
      : left
        ? !released && left.reward && "minted" in left.reward
          ? (["not-applicable", "依頼の辞退で、予約は残ります"] as const)
          : (["mismatch", "予約の行が残っています"] as const)
        : released
          ? ([
              "match",
              "予約の解除は世界に確定済みです。どの申請が解除したかの記録はありません",
            ] as const)
          : notices.has(derivedId(withdrawn + ":notice"))
            ? ([
                "not-applicable",
                "予約は終わり、世界に解除の確定はありません。解く取り置きがなければ、確定は作られません",
              ] as const)
            : ([
                "removed",
                "予約の行も、終了や解除の記録も残っていません",
              ] as const);
    add(
      "result",
      verdict,
      `応答は${settled ? "成立" : "取り下げ"}済みです。${basis}`,
      withdrawn,
    );
  } else if (request.commit_id || provision)
    add(
      "result",
      receipts.has(commit) ? "match" : "mismatch",
      `${provision && commit !== id ? "この提供で設計図の段階が完成し、段階" : "申請は確定済み、世界"}の確定記録は${receipts.has(commit) ? "あり" : "なし"}`,
    );
  else if (receipts.has(id))
    add(
      "result",
      "match",
      "応答に確定IDはなく、要求IDの確定記録が世界にあります",
    );
  else
    add(
      "result",
      "not-applicable",
      "応答にも世界にも、確定の記録がない申請です",
    );

  // 応答のSPと、日次枠に計上したSP。
  if (!saved)
    add("sp", unsaved, `計上済みのSPは${request.charged}。応答は未保存です`);
  else if (request.spent === null)
    add("sp", "not-recorded", `応答にSPの記録がなく、計上は${request.charged}`);
  else
    add(
      "sp",
      request.spent === request.charged ? "match" : "mismatch",
      `応答は${request.spent}、計上は${request.charged}`,
    );

  // 判定の対象と、実際に数えた予約。
  const target = judgedTarget(trace);
  const counted =
    advanced?.counted && advanced.reservationId
      ? {
          reservationId: advanced.reservationId,
          requirement: advanced.requirement!,
        }
      : undefined;
  const place = (at: { reservationId: string; requirement: number }) =>
    `予約${at.reservationId}の要件${at.requirement}`;
  // 応答にも対応の記録にも加算の有無がなければ、数えていないとは示さない。
  const unclear =
    !advanced && !provision && trace?.count.status !== "not_counted";
  const unclearText = "回数を数えたかの記録がありません";
  if (!saved) add("counted", unsaved, unsavedText);
  else if (provision)
    add(
      "counted",
      "not-applicable",
      `判定のない申請です。対象は、申請で指定した予約${provision.reservationId}`,
    );
  else if (counted)
    add(
      "counted",
      !target
        ? "not-recorded"
        : target.reservationId === counted.reservationId &&
            target.requirement === counted.requirement
          ? "match"
          : "mismatch",
      `${place(counted)}に加算しました。${target ? `判定の対象は${place(target)}` : "この判定に使った候補を確認できず、判定の対象と一致するかは不明です"}`,
      counted.reservationId,
    );
  else if (unclear) add("counted", "not-recorded", unclearText);
  else if (
    !recovered ||
    !request.success ||
    request.selected === null ||
    // 作る申請でも、別の予約を対象に指定していれば回数を数える。
    (trace && !trace.candidates.length && trace.selection.number === null)
  )
    add("counted", "not-applicable", "この申請で進んだ予約の回数はありません");
  else if (!request.rolled)
    add(
      "counted",
      "not-applicable",
      "ダイスで判定せずに成立した申請で、回数を数える対象ではありません",
    );
  // 指定や作る判定だけでは、数えるはずだったとしない。照合で一致した番号が応答に要る。
  else if (request.selected < 1)
    add(
      "counted",
      "not-recorded",
      "手番の終了後に回収した申請で、照合で一致した候補の番号が応答にありません",
    );
  else if (world !== "present")
    add(
      "counted",
      receipts ? unsaved : "read-failed",
      `応答には判定の成功と確定結果の回収が残っていますが、今の世界の確定記録は${receipts ? "確かめられません" : "読めませんでした"}`,
    );
  else
    add(
      "counted",
      "mismatch",
      `応答に、照合で候補${request.selected}番${target ? `（${place(target)}）` : ""}に一致し、ダイス判定に成功した記録があります。世界の確定記録もありますが、手番の終了後の回収では回数を数えていません`,
    );

  // 応答の回数と、予約に残る回数。
  const given = provision && row.get(provision.reservationId);
  const total = (items: { provided: number }[] | null | undefined) =>
    items?.reduce((sum, { provided }) => sum + provided, 0) ?? 0;
  if (saved && provides && !failed) {
    const { added, requirements } = provision;
    const now = given?.requirements;
    if (added)
      add(
        "progress",
        (now?.[added.requirement]?.provided ?? 0) >= added.count
          ? "match"
          : "mismatch",
        `要件${added.requirement}へ${added.count}個を提供し、予約の記録は${now?.[added.requirement]?.provided ?? 0}個`,
        provision.reservationId,
      );
    // 報酬のある予約に納めた品は取り下げられず、提供済みの数は減らない。
    else if (now && given.reward && requirements)
      add(
        "progress",
        requirements.every(
          ({ provided }, index) => (now[index]?.provided ?? 0) >= provided,
        )
          ? "match"
          : "mismatch",
        `提供後の応答は計${total(requirements)}、予約の記録は計${total(now)}。この提供で加えた個数の記録は残っていません`,
        provision.reservationId,
      );
    else
      add(
        "progress",
        "removed",
        "提供分の取り置きは、完成・成立・取り下げ・中止で終わるか、作られていません。加えた個数の記録は残っていません",
        provision.reservationId,
      );
  } else if (!counted)
    add(
      "progress",
      !saved ? unsaved : unclear ? "not-recorded" : "not-applicable",
      !saved ? unsavedText : unclear ? unclearText : "数えた予約がありません",
    );
  else {
    const now = row.get(counted.reservationId)?.requirements?.[
      counted.requirement
    ];
    const provided = advanced!.provided ?? 0;
    add(
      "progress",
      now
        ? now.provided >= provided
          ? "match"
          : "mismatch"
        : receipts
          ? "removed"
          : "read-failed",
      now
        ? `応答は${provided}回、予約の記録は${now.provided}/${now.count}回`
        : `応答は${provided}回。この段の予約は終わり、回数の記録は残っていません`,
      counted.reservationId,
    );
  }

  // 支払い。結果を保存した回の処理と、世界側の控えは別の事実として示す。
  const runs = {
    "same-commit": "提供と同じ確定で払った",
    created: "払った",
    reused: "支払い済みの控えを使った",
    failed: "払えなかった",
    empty: "残額がなく払わなかった",
    none: "支払い処理なし",
    unrecorded: "記録なし",
  };
  const sources = {
    "not-separate": "作らない経路",
    present: "あり",
    absent: "なし",
    pending: "未確認（処理の途中）",
    unavailable: "読み取れず",
  };
  const ledger = `申請結果を保存した回の支払いは「${runs[savedRun]}」、世界の控えは${sources[paid]}`;
  const reservation = given ?? (counted && row.get(counted.reservationId));
  if (!saved) add("payment", unsaved, `${ledger}。${unsavedText}`);
  else if (provision && (!provides || failed || provision.mode))
    add(
      "payment",
      "not-applicable",
      `${ledger}。${failed ? "確定しなかった申請です" : provides ? "設計図の材料に報酬はありません" : "報酬を払わない申請です"}`,
    );
  else if (provision?.paid)
    add(
      "payment",
      !receipts ? "read-failed" : receipts.has(commit) ? "match" : "mismatch",
      `${ledger}。提供の処理記録に予約${provision.reservationId}の報酬の支払いがあり、その確定記録は${!receipts ? "読み取れず" : receipts.has(commit) ? "あり" : "なし"}`,
      provision.reservationId,
    );
  else if (paid === "unavailable") add("payment", "read-failed", ledger);
  else if (paid === "pending") add("payment", "changing", ledger);
  else if (paid === "present") {
    const elsewhere = counted && ["failed", "empty", "none"].includes(savedRun);
    add(
      "payment",
      elsewhere || unclear ? "not-recorded" : counted ? "match" : "mismatch",
      elsewhere
        ? `${ledger}。同じ要求の別の実行が払っていますが、どの予約から払ったかの記録はありません`
        : unclear
          ? `${ledger}。${unclearText}`
          : `${ledger}。${counted ? "回数も数えています" : "回数は数えていません"}${payer ? "" : "。どの予約から払ったかは不明です"}`,
    );
  } else if (!counted && !provision)
    add(
      "payment",
      unclear ? "not-recorded" : "not-applicable",
      `${ledger}。${unclear ? unclearText : "数えた予約がありません"}`,
    );
  else if (savedRun === "none" || savedRun === "empty")
    add("payment", "not-applicable", ledger);
  else if (savedRun !== "unrecorded") add("payment", "mismatch", ledger);
  else if (!reservation)
    add(
      "payment",
      "removed",
      `${ledger}。予約の行が残っておらず、報酬があったか分かりません`,
    );
  else if (!reservation.reward || reservation.actor_id === request.actor_id)
    add(
      "payment",
      "not-applicable",
      `${ledger}。報酬のない予約か、依頼した本人の行動です`,
    );
  else if (!reservation.reward.remaining)
    add(
      "payment",
      "not-recorded",
      `${ledger}。残額は0で、数えたときに残っていたかの記録はありません`,
    );
  else
    add(
      "payment",
      "mismatch",
      `${ledger}。数えた予約には、払っていない報酬が${reservation.reward.remaining}個残っています`,
    );

  // 判定の対象と、支払い元の予約。支払い元は、直接の記録がなければ推定しない。
  if (provision)
    add(
      "payer",
      saved ? "not-applicable" : unsaved,
      `判定のない申請です。${payer ? `支払い元は、提供の処理記録にある予約${payer}` : "支払いの記録はありません"}`,
    );
  else if (paid === "present")
    add(
      "payer",
      !payer || !target
        ? "not-recorded"
        : payer === target.reservationId
          ? "match"
          : "mismatch",
      `支払い元は${payer ? `予約${payer}` : "直接の記録がなく、分かりません"}。判定の対象は${target ? `予約${target.reservationId}` : "確認できません"}`,
    );
  else
    add(
      "payer",
      paid === "absent"
        ? "not-applicable"
        : paid === "pending"
          ? "changing"
          : "read-failed",
      `世界の支払いの控えは${sources[paid]}`,
    );

  // この申請が作った予約。
  const made = follow(id);
  const planned = !!trace?.create;
  const creates =
    request.arrival ||
    // 承認か回収で終わった申請の応答には、作った予約が残らない。作る判定や世界の確定だけでは作ったとせず、予約の記録で見る。
    ((waiting || recovered) && made.state !== "unknown");
  const lost = recovered && ((request.success && planned) || escrowed);
  if (!saved) add("reservation", unsaved, unsavedText);
  else if (!creates && !lost)
    if ((recovered || waiting) && !receipts)
      add("reservation", "read-failed", unread);
    else if (recovered && request.success)
      add(
        "reservation",
        "not-recorded",
        "手番の終了後に回収した申請で、予約を作る申請だったという記録も、作った予約の記録もありません",
      );
    else if (waiting && world === "absent")
      add(
        "reservation",
        "not-applicable",
        "承認の確定記録も、この申請が作った予約の記録もありません",
      );
    else if (waiting && (request.command ?? "update") === "update")
      add(
        "reservation",
        unsaved,
        `この申請が作った予約の記録はありません。${planned ? "予約を作る申請として受け付けています" : "予約を伴う申請だったかの記録もありません"}`,
      );
    else
      add(
        "reservation",
        "not-applicable",
        planned
          ? "予約を作る申請ですが、応答に作った予約はありません"
          : trace && trace.kind !== "missing"
            ? "予約を作らない申請です"
            : "応答に作った予約はありません。予約を作る申請だったかの記録もありません",
      );
  else if (made.state !== "unknown")
    add(
      "reservation",
      "match",
      made.current
        ? "作った予約が残っています"
        : "作った予約は、成立か取りやめで終わっています",
      id,
    );
  else if (!receipts) add("reservation", "read-failed", unread, id);
  else if (lost && !escrowed && world !== "present")
    add(
      "reservation",
      unsaved,
      "応答には予約を作る判定の成功と確定結果の回収が残っていますが、今の世界の確定記録と、作った予約の記録は確かめられません",
      id,
    );
  else if (lost)
    add(
      "reservation",
      "mismatch",
      `${escrowed ? "報酬の取り置き" : "予約を作る判定"}は世界に確定しましたが、予約が作られた記録がありません`,
      id,
    );
  else
    add(
      "reservation",
      "removed",
      "申請は予約を作っていますが、予約の行と終了の記録がどちらも残っていません",
      id,
    );

  const roles = new Map<
    string,
    Report["reservations"][number]["roles"][number][]
  >();
  for (const [role, root] of [
    ["created", creates ? id : undefined],
    ["target", target?.reservationId],
    ["counted", counted?.reservationId],
    ["specified", provision?.reservationId ?? withdrawn],
  ] as const)
    if (root) roles.set(root, [...(roles.get(root) ?? []), role]);

  // 予約に残る報酬と、世界の取り置き。
  const rewarded = facts.reservations.filter(
    (r) => r.reward && "escrowId" in r.reward,
  );
  for (const { id: at, reward } of rewarded) {
    const { escrowId, itemId, remaining } = reward as EscrowedReward;
    const held = holds?.get(escrowId) ?? 0;
    // 個数が合っても、同じ品とは限らない。取り置きがなければ、比べる品もない。
    const heldItem = facts.heldItems.get(escrowId);
    const unsure = holds?.has(escrowId) && !(heldItem && itemId);
    const other = !!heldItem && !!itemId && heldItem !== itemId;
    const settled = Object.values(commits(at)).some((commit) =>
      receipts?.has(commit),
    );
    add(
      "escrow",
      !holds
        ? "read-failed"
        : unsure
          ? "not-recorded"
          : held !== remaining || other
            ? "mismatch"
            : "match",
      holds
        ? `予約の残額は${remaining}個、世界の取り置きは${held}個${other ? "。取り置きの品が、予約の報酬の品と違います" : unsure ? "。取り置きか予約に品の記録がなく、同じ品かを確かめられません" : ""}${settled ? "。世界では予約の成立か解除が確定済みで、予約の行が残っています" : ""}${at !== id && paid === "present" && !payer ? "。この申請の報酬をこの予約から払ったかは不明です" : ""}`
        : unread,
      at,
    );
  }
  if (saved && escrowed && !made.current)
    if (!holds) add("escrow", "read-failed", unread, id);
    else if (holds.has(derivedId(id + ":escrow")))
      add(
        "escrow",
        "mismatch",
        `予約がないのに、最初の取り置きが${holds.get(derivedId(id + ":escrow"))}個残っています`,
        id,
      );
    else if (!made.last)
      add(
        "escrow",
        "removed",
        "最初の取り置きは世界になく、解いたか払ったかを示す予約の記録も残っていません",
        id,
      );
  // 終わった予約の、払わなかった報酬。取り置きがないことを返却の根拠にせず、解いた確定と、終えた処理の記録で示す。
  const ended = new Set<string>();
  for (const root of new Set([
    ...(saved && escrowed ? [id] : []),
    ...roles.keys(),
  ])) {
    const { current, last } = follow(root);
    if (current || !last || ended.has(last)) continue;
    ended.add(last);
    const notice = notices.get(derivedId(last + ":notice"));
    const { reward = null, returned = null } = notice ?? {};
    const own = root === id;
    // 報酬を取り置いた予約だけを扱う。ほかの申請が作った予約は、支払い元か、終えた処理の記録で分かるものに限る。
    if (
      own
        ? !escrowed ||
          checks.some((c) => c.item === "escrow" && c.reservationId === id)
        : !reward && returned === null && (provision || payer !== root)
    )
      continue;
    const { arrival, release } = commits(last);
    const freed = own ? facts.freed : undefined;
    const by = receipts?.has(release)
      ? "取りやめ"
      : receipts?.has(arrival) && (reward === "released" || freed === true)
        ? "成立"
        : undefined;
    if (reward === "none" || (notice && !reward && !by && freed === false)) {
      if (own)
        add(
          "escrow",
          "match",
          "予約は終わり、払わずに残った報酬はありません",
          id,
        );
    } else if (!receipts) add("escrow", "read-failed", unread, root);
    else if (!by)
      add(
        "escrow",
        !notice || reward === "released" || reward === "carried"
          ? "removed"
          : typeof freed === "string"
            ? freed
            : "not-recorded",
        "予約は終わりましたが、払わなかった報酬の取り置きを解いたと確かめられる記録がありません",
        root,
      );
    else {
      const deposit = own ? request.deposit?.remaining : undefined;
      add(
        "escrow",
        returned === null
          ? notice
            ? "not-recorded"
            : "removed"
          : deposit !== undefined && returned > deposit
            ? "mismatch"
            : "match",
        `予約は終わり、払わなかった報酬の取り置きを、${by}と同じ確定で解いています。解いた個数は${returned === null ? "記録がなく、分かりません" : `、通知の記録で${returned}個`}${deposit === undefined ? "" : `。予約を作ったときの取り置きは${deposit}個`}`,
        root,
      );
    }
  }
  // 提供した品の取り置き。IDは要求IDと同じ。
  if (provides) {
    const { added } = provision;
    const held = holds?.get(id);
    const show = (count: number | undefined) =>
      count === undefined ? "なし" : `${count}個`;
    add(
      "provision",
      !saved
        ? unsaved
        : !holds
          ? "read-failed"
          : held === added?.count
            ? "match"
            : "mismatch",
      holds
        ? `提供分の取り置きは、予約の記録が${show(added?.count)}、世界が${show(held)}`
        : unread,
      provision.reservationId,
    );
  }
  if (!checks.some(({ item }) => item === "escrow"))
    if (paid === "present" && !counted)
      add(
        "escrow",
        saved ? "not-recorded" : unsaved,
        "報酬は払われていますが、どの予約の取り置きから払ったかの記録がなく、比べられません",
      );
    else
      add(
        "escrow",
        receipts ? "not-applicable" : "read-failed",
        receipts ? "取り置きのある予約がありません" : unread,
      );

  // 登場の判定と、世界に確定した登場。発言の確定とは分けて示す（#1775）。
  const kept = request.appearance;
  const roll = kept?.roll;
  // 登場を指定した申請か。undefined は記録がなく分からない。
  const designated =
    request.say === null
      ? undefined
      : !kept
        ? false
        : kept.designated || roll || kept.named
          ? true
          : kept.named === 0
            ? false
            : undefined;
  const draw: NonNullable<Report["appearance"]>["draw"] =
    designated === false
      ? "not-applicable"
      : roll?.repeated
        ? "reused"
        : roll?.rolled && roll.success !== null
          ? roll.success
            ? "won"
            : "lost"
          : roll?.success === false && roll.reason
            ? "stopped"
            : "unknown";
  const code =
    draw === "stopped" ? roll!.reason : saved ? null : (kept?.stop ?? null);
  // 理由がコードでなければ、文を返さず記録なしとする。
  const stop = code && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : null;
  const speech =
    designated === false ? "not-applicable" : kept ? world : "unknown";
  const entry =
    speech !== "present"
      ? speech
      : facts.entered === undefined
        ? "unknown"
        : facts.entered
          ? "present"
          : "absent";
  const undrawn =
    draw === "unknown" ? (saved ? "not-recorded" : unsaved) : undefined;
  const unseen = {
    present: undefined,
    absent: undefined,
    "not-applicable": undefined,
    pending: "changing",
    unavailable: "read-failed",
    unknown: "not-recorded",
  } as const;
  const lacking: [string, Reason | undefined][] = [
    ["draw", undrawn],
    [
      "stop",
      stop
        ? undefined
        : draw === "stopped"
          ? "not-recorded"
          : saved
            ? undefined
            : undrawn,
    ],
    ["speech", unseen[speech]],
    ["entry", unseen[entry]],
  ];
  if (facts.appearance && request.say !== false) {
    const named = kept?.named ?? 0;
    const entered = entry === "present" ? facts.entered : 0;
    const cancelled = request.state === "cancelled";
    const known = cancelled || !undrawn;
    const drawn = {
      stopped: "抽選の前に停止",
      won: "今回の抽選で成功",
      lost: "今回の抽選で失敗",
      reused: "過去の失敗の結果を再利用",
      unknown: "記録なし",
      "not-applicable": "対象外",
    };
    const answered =
      typeof kept?.named === "number" ? `${named}体` : "記録なし";
    const settled =
      entry === "present"
        ? `${entered}体`
        : entry === "unknown" || entry === "not-applicable"
          ? "不明"
          : sources[entry];
    const facing = `抽選は「${drawn[draw]}」、応答の登場は${answered}、世界の登場は${settled}`;
    if (designated === false)
      add("appearance", "not-applicable", "登場を指定していない発言です");
    else if (!designated)
      add(
        "appearance",
        saved ? "not-recorded" : unsaved,
        `${saved ? "" : `${unsavedText}。`}登場を指定した申請だったかの記録がありません`,
      );
    else if (!saved)
      add(
        "appearance",
        unsaved,
        `${facing}。${unsavedText}${undrawn && !facts.changing ? "。断られた申請は抽選の記録も消えるので、抽選まで進んだかは分かりません" : ""}`,
      );
    else if (unseen[entry]) add("appearance", unseen[entry], facing);
    else if (
      named !== entered ||
      (known && (draw === "won" && !cancelled) !== !!entered)
    )
      add(
        "appearance",
        "mismatch",
        `${facing}${recovered && entered ? "。手番の終了後の回収では、登場した個体をその場に加えていません" : ""}`,
      );
    else
      add(
        "appearance",
        known ? "match" : "not-recorded",
        `${facing}${cancelled ? "。確定の前に取り消した申請です" : ""}`,
      );
  }

  let consumption: Report["consumption"];
  if (facts.consumption) {
    const { verdict, reason, basis, ...counts } = judgeConsumption(
      facts.consumption,
      {
        command: request.command,
        world,
        attributed: commit === id,
        pending: facts.changing || !saved ? unsaved : undefined,
      },
    );
    consumption = counts;
    add(
      "consumption",
      reason ?? (verdict as Exclude<typeof verdict, "unknown">),
      basis,
    );
  }

  const verdict = request.success ?? request.reviewed;
  return {
    completeness:
      receipts && holds && facts.consumption?.losses !== "read-failed"
        ? "complete"
        : "partial",
    missing: [
      ...checks.flatMap(({ item, reservationId, reason }) =>
        reason
          ? [
              {
                item: reservationId ? `${item}:${reservationId}` : item,
                reason,
              },
            ]
          : [],
      ),
      ...lacking.flatMap(([item, reason]) =>
        facts.appearance && reason
          ? [{ item: `appearance.${item}`, reason }]
          : [],
      ),
    ],
    worldId: facts.worldId,
    requestId: id,
    request: {
      command: request.command,
      receivedAt: request.received_at?.toISOString() ?? null,
      state,
      judgment:
        provision || withdrawn
          ? "none"
          : verdict === null
            ? "unknown"
            : verdict
              ? "success"
              : "failure",
      trace: trace?.kind ?? "missing",
      ...(request.selected !== -1 && { selected: request.selected }),
      world,
    },
    ...(facts.appearance && {
      appearance: {
        draw,
        stop,
        speech,
        entry,
        sp: { reported: request.spent, charged: request.charged },
      },
    }),
    ...(consumption && { consumption }),
    payment: { savedRun, receipt: paid, from: payer },
    reservations: [...roles].map(([reservationId, roles]) => {
      const { current, state } = follow(reservationId);
      const reward = current?.reward;
      return {
        reservationId,
        roles,
        state,
        currentId: current?.id ?? null,
        requirements: (current?.requirements ?? []).map(
          ({ count, provided }) => ({ count, provided }),
        ),
        reward: reward
          ? {
              each: reward.count,
              remaining: reward.remaining,
              held:
                holds && "escrowId" in reward
                  ? (holds.get(reward.escrowId) ?? 0)
                  : null,
            }
          : null,
      };
    }),
    checks,
  };
}

/** 記録を書き換えずに読む。グラフを挟んで前後に読み、変わっていれば処理の途中として扱う。 */
export async function readPlayRequest(
  pool: Pick<pg.Pool, "connect">,
  store: Pick<
    WorldStore,
    "receipts" | "heldItems" | "edges" | "itemsBefore" | "itemVersions"
  >,
  worldId: string,
  id: string,
  source: { observedAt: string; graph: string | null; within: ReadWithin },
  {
    appearance,
    consumption,
    trade,
  }: {
    appearance?: true | undefined;
    consumption?: true | undefined;
    trade?: true | undefined;
  } = {},
): Promise<Report> {
  // 対応の記録に添える世界の控えは、取引の外で先に読んだものを渡す。
  const read = (receipts: Awaited<ReturnType<WorldStore["receipts"]>> = []) =>
    readSnapshot(pool, async (db) => {
      const request = (await readRequestRows(db, worldId, [id]))[0];
      if (!request)
        throw new AccessError(
          404,
          "PLAY_REQUEST_NOT_FOUND",
          "この世界に申請の記録がありません",
        );
      const trace = (
        await readReservationTraces(
          db,
          { receipts: async () => receipts },
          worldId,
          [id],
        )
      ).get(id);
      const roots = [
        id,
        judgedTarget(trace)?.reservationId,
        request.advanced?.reservationId,
        request.provision?.reservationId,
        request.withdrawn,
      ];
      const ids = [
        ...new Set(roots.flatMap((root) => (root ? stages(root) : []))),
      ];
      return {
        ids,
        request,
        trace,
        treatment: consumption && (await readTreatment(db, worldId, id)),
        trade: trade && (await readTradeRow(db, worldId, id)),
        reservations: (
          await db.query<ReservationRow>(
            "SELECT id,actor_id,requirements,reward FROM bot_reservation WHERE world_id=$1 AND id=ANY($2::uuid[]) ORDER BY id",
            [worldId, ids],
          )
        ).rows,
        notices: (
          await db.query<PlayRequestFacts["notices"][number]>(
            // 個数は、利用者の文が入らないシステムの固定の末尾から読む。
            `SELECT id,delivery->>'reward' AS reward,substring(text from '」([0-9]+)個の取り置きを解きました。(?:search で確かめられます)?$')::float8 AS returned
              FROM player_notice WHERE world_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
            [worldId, ids.map((at) => derivedId(at + ":notice"))],
          )
        ).rows,
        // 世界の書き込みは、この鍵のロックの中で確定する。待たずに、持ち主がいるかだけを見る。
        // 予約への提供は、途中で止まるとロックを放しても処理の記録が残り、後で再開する。
        // モデルの判定を待つ間もロックを放すので、判定中の印を見る。
        locked: (
          await db.query<{ locked: boolean }>(
            `SELECT EXISTS(SELECT 1 FROM pg_locks,hashtextextended($1,225) AS key WHERE locktype='advisory' AND granted AND mode='ExclusiveLock'
              AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
              AND classid=((key>>32)&4294967295)::oid AND objid=(key&4294967295)::oid AND objsubid=1)
              OR EXISTS(SELECT 1 FROM reservation_mutation WHERE world=$1::uuid AND reservation=ANY($2::uuid[]) AND mutation IS NOT NULL)
              OR EXISTS(SELECT 1 FROM bot_adjudication WHERE world_id=$1::uuid AND request_id=$3 AND expires_at>clock_timestamp()) AS locked`,
            [worldId, ids, id],
          )
        ).rows[0]!.locked,
      };
    });
  const before = await read();
  // 取り置きを先に読む。解いた後に読めば、続けて読む確定記録で処理の途中と分かる。
  const held =
    source.graph === null
      ? undefined
      : await source.within((config) =>
          store.heldItems(
            source.graph!,
            [
              id,
              derivedId(id + ":escrow"),
              ...before.reservations.flatMap(({ reward }) =>
                reward && "escrowId" in reward ? [reward.escrowId] : [],
              ),
            ],
            config,
          ),
        );
  const holds = held && new Map(held.map(({ id, count }) => [id, count]));
  const receipts =
    source.graph === null
      ? undefined
      : await source.within((config) =>
          store.receipts(
            source.graph!,
            [
              id,
              committed(before.request),
              derivedId(id + ":escrow-commit"),
              derivedId(id + ":return"),
              derivedId(id + ":reward"),
              ...before.ids.flatMap((at) => Object.values(commits(at))),
            ],
            config,
          ),
        );
  const speech = receipts
    ?.find(({ commitId }) => commitId === id)
    ?.changes.nodes.find((node) => node.id === derivedId(id + ":speech"));
  // 成立と同じ確定で報酬の取り置きも解いたか。終えた関係の相手は、確定記録だけで決まらないときに読む。
  const arrival = stages(id)
    .flatMap(
      (stage) =>
        receipts?.filter((r) => r.commitId === commits(stage).arrival) ?? [],
    )
    .at(-1);
  const itemId = before.request.deposit?.itemId;
  let freed = arrival && rewardFreed(arrival, itemId, new Map());
  if (itemId && typeof freed === "string" && arrival!.changes.endEdges.length) {
    const edges = await source.within((config) =>
      store.edges(source.graph!, arrival!.changes.endEdges, config),
    );
    freed = edges ? rewardFreed(arrival!, itemId, edges) : "read-failed";
  }
  const committedAs = receipts?.find(
    ({ commitId }) => commitId === id && commitId === committed(before.request),
  );
  const losses =
    before.treatment && treats(before.treatment.template) && committedAs
      ? await readLosses(store, source.graph!, committedAs, source.within)
      : undefined;
  const tradeResult =
    before.trade &&
    (await judgeTrade(
      store,
      source.graph,
      id,
      before.trade,
      receipts?.find(({ commitId }) => commitId === id),
      source.within,
      !receipts,
    ));
  const after = await read(receipts);
  const unchanged = (facts: typeof before) =>
    JSON.stringify({ ...facts, trace: undefined });
  const changing =
    before.locked || after.locked || unchanged(before) !== unchanged(after);
  const report = comparePlayRequest({
    worldId,
    id,
    request: before.request,
    reservations: before.reservations,
    notices: before.notices,
    freed,
    heldItems: new Map(held?.map(({ id, itemId }) => [id, itemId])),
    receipts: receipts && new Set(receipts.map((r) => r.commitId)),
    holds,
    entered:
      speech?.kind === "event" ? (speech.appearances?.length ?? 0) : undefined,
    changing,
    trace: after.trace,
    appearance,
    consumption: before.treatment && { row: before.treatment, losses },
  });
  const evidence = tradeResult && (changing ? changingTrade() : tradeResult);
  return PlayRequestReport.parse({
    observedAt: source.observedAt,
    ...report,
    ...(evidence && {
      trade: evidence.trade,
      completeness: evidence.missing.length ? "partial" : report.completeness,
      missing: [...report.missing, ...evidence.missing],
    }),
  });
}
