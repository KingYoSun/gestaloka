import { z } from "zod";
import type { Change } from "@gestaloka/contracts";
import type pg from "pg";
import { derivedId } from "../world/model.js";
import {
  factorMessages,
  recipientFactorMessages,
  type LearningFactor,
} from "./learning-factors.js";

import { ConsumptionOp, consumptionByItem } from "./gm-ops.js";

const ConsumingOps = z.array(ConsumptionOp).optional();
const DiceOutcome = z.object({
  success: z.boolean().optional(),
  roll: z.number().int(),
  setting: z.object({
    count: z.number().int().positive().optional(),
    sides: z.number().int(),
    successThrough: z.number().int(),
    fumble: z.object({ through: z.number().int() }).optional(),
    ops: ConsumingOps,
  }),
  text: z.string().optional(),
  opponentId: z.string().optional(),
  repeated: z.boolean().optional(),
  fumble: z.object({ roll: z.number().int(), success: z.boolean() }).optional(),
});

export function playedDice(
  outcome: unknown,
  text = "",
): z.infer<typeof DiceOutcome>[] {
  if (!outcome || typeof outcome !== "object") return [];
  const { proposals, contests } = outcome as Record<string, unknown>;
  if (Array.isArray(proposals)) return proposals.flatMap((p) => playedDice(p));
  if (Array.isArray(contests))
    return contests.flatMap((contest, i) =>
      playedDice(contest, `対抗判定 ${i + 1}`),
    );
  const { data } = DiceOutcome.safeParse(outcome);
  return data ? [{ ...data, text: data.text ?? text }] : [];
}

export function playDiceMessages(outcome: unknown): string[] {
  return playedDice(outcome).flatMap((data) => {
    const { roll, setting, text, success, repeated, fumble } = data;
    const { sides, successThrough } = setting;
    const scale =
      setting.count === undefined
        ? ` / ${sides}`
        : `（${setting.count}d${sides}）`;
    const label = text ? `「${text}」の判定` : "判定";
    const replay = repeated ? "（前回の結果）" : "";
    const messages = [
      `${label}${replay} 出目 ${roll}${scale}、成功は ${successThrough} 以下（${(success ?? roll <= successThrough) ? "成功" : "失敗"}）`,
    ];
    if (fumble && setting.fumble)
      messages.push(
        `ファンブル判定 出目 ${fumble.roll}${scale}、ファンブルは ${setting.fumble.through} 以下（${fumble.success ? "ファンブル" : "ファンブルなし"}）`,
      );
    return messages;
  });
}

const AppliedOutcome = z.object({
  success: z.literal(true),
  ops: ConsumingOps,
});

type Unused = Map<string, { label: string; remaining?: number }>;
function successfulOps(
  outcome: unknown,
  unused: Unused,
): z.infer<typeof ConsumptionOp>[] {
  const { proposals } = (outcome ?? {}) as { proposals?: unknown };
  if (Array.isArray(proposals))
    return proposals.flatMap((p) => successfulOps(p, unused));
  return (
    AppliedOutcome.safeParse(outcome).data?.ops ??
    playedDice(outcome).flatMap(({ roll, setting, success }) => {
      if (success ?? roll <= setting.successThrough) return setting.ops ?? [];
      // 失敗した案の操作は未適用。予定した消費数と消費後の数から当時の個数を戻す。
      for (const { op, id, label, used, count } of setting.ops ?? []) {
        if (!id || label === undefined || (op !== "end" && op !== "revise"))
          continue;
        unused.set(id, {
          label,
          ...(used !== undefined && { remaining: used + (count ?? 0) }),
        });
      }
      return [];
    })
  );
}

// 再送でも同じ残数を伝えるため、確定時の差分を読む。
export function consumedMessage(outcome: unknown, changes: Change) {
  const unused: Unused = new Map();
  const messages = consumptionByItem(successfulOps(outcome, unused)).map(
    ({ id, label, count: used, leaves }) => {
      const part = unused.delete(id) ? "成功した案で" : "";
      if (used === undefined)
        return `${part}「${label}」を使い${leaves ? `、「${leaves}」が残りました。` : "切りました。"}`;
      const rest = changes.revisions.find(
        (n) => n.id === id && n.text !== leaves,
      );
      const remaining = rest?.kind === "existence" ? (rest.count ?? 0) : 0;
      return `${part}「${label}」を${used}個使いました。残りは${remaining}個です。${leaves ? `「${leaves}」が残りました。` : ""}`;
    },
  );
  for (const { label, remaining } of unused.values()) {
    messages.push(
      `「${label}」は消費していません。${remaining === undefined ? "" : `残りは${remaining}個です。`}`,
    );
  }
  return messages.join("");
}

const OTHERS_MATERIAL =
  "他人の持ち物や、他人の保管先・店の在庫にある物は、申請文に取り出し方を書いても材料になりません。先に持ち主から受け取り（apply の direct で move の from に持ち主、to に本人を指定し、持ち主の受領を待つ。店の品は exchange で受領する）、そのIDをmaterialsに指定してください。";

// 出目のない案には、抽選を止めた条件か審査で返された理由が保存される。
export function unrolledReasons(
  outcome: unknown,
  recorded?: string[],
): string[] {
  if (!outcome || typeof outcome !== "object") return [];
  const p = outcome as Record<string, unknown>;
  if (Array.isArray(p.proposals))
    return p.proposals.flatMap((part) => unrolledReasons(part, recorded));
  if (
    p.success !== false ||
    p.roll !== undefined ||
    typeof p.reason !== "string"
  )
    return [];
  const proposal = p.text ? `「${p.text}」の案` : "この案";
  // 旧版の同じ案内が保存済みなら、履歴や再送に新しい文言を重ねない。
  const guide = (
    hint: string,
    previous = `${proposal}は振っていません。${hint}`,
  ) => [
    recorded?.includes(previous)
      ? previous
      : `${proposal}（抽選なし・0 SP） ${hint}`,
  ];
  if (p.reason === "MATERIAL_ID_REQUIRED" && !p.message) {
    const labels = z
      .array(z.string())
      .safeParse(p.unresolvedMaterialLabels).data;
    const missing = z.array(z.string()).safeParse(p.missingMaterialLabels).data;
    if (labels?.length && missing) {
      const ambiguous = labels.filter((label) => !missing.includes(label));
      const guidance = [];
      if (missing.length)
        guidance.push(
          `材料「${missing.join("」「")}」の候補が見つかりません。この案では、行動の前に用意しておく物品として判定しました。野の魚や草のように今回の行動でその場で得る物なら、どうやって得るかを申請文に書いてください。手持ち（search --kind self）の物や、現在地（search --kind surroundings）に置かれた物・発見物を使うなら、そのIDをmaterialsに指定してください。発見物は拾わずに指定できます。${OTHERS_MATERIAL}観察や会話で分かっただけの物と、まだどこにもない物は、物品として記録されていません。取得を申請してから加工を申請してください。観察で確かめた物なら、どこから取り出すかを取得の申請文に書きます。取得の申請では command に apply、action.type に generate、action.plans[].operation.type に create を指定してください。`,
        );
      if (ambiguous.length)
        guidance.push(
          `材料「${ambiguous.join("」「")}」には同名の候補が複数あります。使う物品のIDをmaterialsに指定してください。`,
        );
      return guide(guidance.join(""));
    }
    return guide(
      labels?.length
        ? `材料「${labels.join("」「")}」に使う物品を特定できません。使う物品のIDをmaterialsに指定するか、その材料を使う工程を申請文から外してください。`
        : "申請文からどの材料を使うのか読み取れません。使う材料を申請文に明記し、その物品のIDをmaterialsに指定してください。買う・仕入れる申請では、代価として払う品を申請文に書き、その物品のIDと個数をmaterialsに指定してください。",
    );
  }
  const shortages = z
    .array(
      z.object({
        id: z.string(),
        label: z.string().optional(),
        holder: z.string().optional(),
        required: z.number(),
        available: z.number(),
      }),
    )
    .safeParse(p.materialShortages).data;
  if (p.reason === "MATERIAL_SHORTAGE" && shortages?.length) {
    const lines = shortages.map((m) =>
      m.label === undefined
        ? `材料（ID: ${m.id}）は、使える物の中にありません。`
        : m.holder !== undefined
          ? `材料「${m.label}」は${m.holder}が持っていて、受け取るまで使えません。`
          : `材料「${m.label}」は${m.required}個必要ですが、使えるのは${m.available}個です。`,
    );
    return guide(
      lines.join("") +
        (shortages.some((m) => m.label === undefined)
          ? "その材料を申請文とmaterialsから外すか、使える物を用意してそのIDを指定してください。"
          : "申請文の個数を手元の数に合わせるか、足りない分を用意してから申請してください。"),
    );
  }
  if (typeof p.message === "string" && p.message.trim())
    return guide(
      p.message
        .trim()
        .replace(
          /(^|。)(?:抽選せず)?(?:SPは消費していません|0 SPです)。$/,
          "$1",
        ),
      `${p.text ? `「${p.text}」は` : "この申請は"}差し戻されました。${p.message}`,
    );
  const reasons: Record<string, [string, string]> = {
    MATERIAL_SHORTAGE: [
      "使える材料が足りません",
      "使える品と個数を確認してください。",
    ],
    SKILL_CAPACITY_EXCEEDED: [
      "技能の空き枠が足りません",
      "発展や統合に使う元技能を選んでください。",
    ],
    JUDGMENT_MATERIAL_LIMIT: [
      "判定に必要な資料が収まりません",
      "申請文や参照する記録を今回の手順に必要な分に絞ってください。",
    ],
  };
  const [reason, next] = reasons[p.reason] ?? [
    p.reason,
    "対象と手順を確認してください。",
  ];
  return guide(`${reason}。${next}`, `${proposal}は振っていません。${reason}`);
}

type ReasonRoll = {
  roll: number;
  setting: {
    thresholdBasis?: string | undefined;
    fumble?: { thresholdBasis?: string | undefined } | undefined;
    advantage?: readonly [number, number];
  };
  learningFactors?: LearningFactor[];
  diceFactors?: LearningFactor[];
};

export async function diceReasons(
  db: Pick<pg.Pool, "query">,
  requests: {
    id: string;
    command: string;
    text: string;
    outcome: unknown;
    creation_rolls: ReasonRoll[] | null;
    recipient?: string;
  }[],
) {
  const checks = requests.flatMap((request) => {
    const creation = request.creation_rolls?.filter(
      (roll) => roll.roll !== undefined,
    );
    return playedDice(request.outcome, request.text).map((die, i) => ({
      request: request.id,
      recipient: request.recipient,
      die,
      creation: creation?.[i],
      opposition:
        die.opponentId && request.command === "vehicle-request-control"
          ? derivedId(`${request.id}:vehicle-opposition:${die.opponentId}`)
          : request.command === "oppose" || request.command === "npc-action"
            ? request.id
            : undefined,
    }));
  });
  const ids = checks.flatMap(({ opposition }) =>
    opposition ? [opposition, derivedId(`${opposition}:stealth:action`)] : [],
  );
  const rows = ids.length
    ? (
        await db.query<{
          id: string;
          basis: string | null;
          fumble_basis: string | null;
          factors: LearningFactor[] | null;
        }>(
          "SELECT id,setting->>'thresholdBasis' AS basis,setting #>> '{fumble,thresholdBasis}' AS fumble_basis,factors FROM bot_dice WHERE id=ANY($1::uuid[])",
          [ids],
        )
      ).rows
    : [];
  const opposed = new Map(rows.map((row) => [row.id, row]));
  const results = new Map<
    string,
    {
      learningReasons?: string[];
      diceReasons?: string[];
      thresholdReasons?: string[];
    }
  >();
  for (const { request, die, creation, opposition, recipient } of checks) {
    const reasons = results.get(request) ?? {};
    const contest = opposition
      ? (opposed.get(opposition) ??
        opposed.get(derivedId(`${opposition}:stealth:action`)))
      : undefined;
    const field =
      !contest && creation?.learningFactors ? "learningReasons" : "diceReasons";
    const factors =
      contest?.factors ?? creation?.learningFactors ?? creation?.diceFactors;
    if (recipient) {
      const messages = recipientFactorMessages(factors, recipient);
      if (messages.length) results.set(request, { diceReasons: messages });
      continue;
    }
    const messages = (reasons[field] ??= []);
    // 対抗の申請文には実際に成立しなかった結果も書ける。履歴には出目の見出しを使う。
    const label = opposition && !die.opponentId ? "" : (die.text ?? "");
    const heading = label ? `「${label}」の` : "";
    const basis = (reasons.thresholdReasons ??= []);
    const unrecorded =
      "この判定を行った時点の記録には、上限を決めた理由が残っていません。";
    basis.push(
      `${heading}成功上限 ${die.setting.successThrough} の根拠：${contest?.basis ?? creation?.setting.thresholdBasis ?? unrecorded}`,
    );
    if (die.fumble?.success && die.setting.fumble)
      basis.push(
        `${heading}ファンブル上限 ${die.setting.fumble.through} の根拠：${contest?.fumble_basis ?? creation?.setting.fumble?.thresholdBasis ?? unrecorded}`,
      );
    if (creation?.setting.advantage)
      messages.push(
        `${heading}材料か60分以上の時間をかけた予約のため2回振り、出目 ${creation.setting.advantage.join(" と ")} の低い方を使いました`,
      );
    messages.push(
      ...factorMessages(label, factors, die.roll, die.setting.successThrough),
    );
    if (die.fumble?.success && die.setting.fumble)
      messages.push(
        ...factorMessages(
          label,
          factors,
          die.fumble.roll,
          die.setting.fumble.through,
          true,
        ),
      );
    results.set(request, reasons);
  }
  for (const request of requests) {
    if (request.recipient) continue;
    const refusals = unrolledReasons(request.outcome);
    if (refusals.length) {
      const reasons = results.get(request.id) ?? {};
      reasons.diceReasons = [...(reasons.diceReasons ?? []), ...refusals];
      results.set(request.id, reasons);
    }
  }
  return results;
}
