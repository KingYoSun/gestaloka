import { z } from "zod";
import type { Change } from "@gestaloka/contracts";

// 現物を減らす操作には、呼称と減る個数が付く。
const ConsumingOps = z
  .array(
    z.object({
      op: z.string().optional(),
      id: z.string().optional(),
      label: z.string().optional(),
      used: z.number().optional(),
      leaves: z.string().optional(),
    }),
  )
  .optional();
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

// 出目の有無を問わず、成功した案の消費を現物ごとに合算する。
// 再送でも同じ残数を伝えるため、確定時の差分を読む。
export function consumedMessage(outcome: unknown, changes: Change) {
  const { proposals, success } = (outcome ?? {}) as {
    proposals?: unknown;
    success?: boolean;
  };
  if (success === false) return "";
  const ops = [
    ...playedDice(outcome)
      .filter(
        ({ roll, setting, success }) =>
          success ?? roll <= setting.successThrough,
      )
      .flatMap(({ setting }) => setting.ops ?? []),
    ...(Array.isArray(proposals) ? proposals : [outcome]).flatMap(
      (p) => AppliedOutcome.safeParse(p).data?.ops ?? [],
    ),
  ];
  const materials = new Map<string, (typeof ops)[number]>();
  for (const op of ops) {
    if (!op.id || !op.label || (op.op !== "end" && op.op !== "revise"))
      continue;
    const prior = materials.get(op.id);
    if (prior?.used && op.used) {
      prior.used += op.used;
      prior.leaves ??= op.leaves;
    } else materials.set(op.id, op);
  }
  return [...materials.values()]
    .map(({ id, label, used, leaves }) => {
      if (used === undefined)
        return `「${label}」を使い${leaves ? `、「${leaves}」が残りました。` : "切りました。"}`;
      const rest = changes.revisions.find(
        (n) => n.id === id && n.text !== leaves,
      );
      const remaining = rest?.kind === "existence" ? (rest.count ?? 0) : 0;
      return `「${label}」を${used}個使いました。残りは${remaining}個です。${leaves ? `「${leaves}」が残りました。` : ""}`;
    })
    .join("");
}

const OTHERS_MATERIAL =
  "他人の持ち物や、他人の保管先・店の在庫にある物は、申請文に取り出し方を書いても材料になりません。先に持ち主から受け取り（apply の direct で move の from に持ち主、to に本人を指定し、持ち主の受領を待つ。店の品は exchange で受領する）、そのIDをmaterialsに指定してください。";

// 出目のない案には、抽選を止めた条件か審査で返された理由が保存される。
export function unrolledReasons(outcome: unknown): string[] {
  if (!outcome || typeof outcome !== "object") return [];
  const p = outcome as Record<string, unknown>;
  if (Array.isArray(p.proposals)) return p.proposals.flatMap(unrolledReasons);
  if (
    p.success !== false ||
    p.roll !== undefined ||
    typeof p.reason !== "string"
  )
    return [];
  const proposal = p.text ? `「${p.text}」の案` : "この案";
  if (p.reason === "MATERIAL_ID_REQUIRED") {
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
      return [`${proposal}は振っていません。${guidance.join("")}`];
    }
    return [
      labels?.length
        ? `${proposal}は振っていません。材料「${labels.join("」「")}」に使う物品を特定できません。使う物品のIDをmaterialsに指定するか、その材料を使う工程を申請文から外してください。`
        : `${proposal}は振っていません。申請文からどの材料を使うのか読み取れません。使う材料を申請文に明記し、その物品のIDをmaterialsに指定してください。買う・仕入れる申請では、代価として払う品を申請文に書き、その物品のIDと個数をmaterialsに指定してください。`,
    ];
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
    return [
      `${proposal}は振っていません。${lines.join("")}${shortages.some((m) => m.label === undefined) ? "その材料を申請文とmaterialsから外すか、使える物を用意してそのIDを指定してください。" : "申請文の個数を手元の数に合わせるか、足りない分を用意してから申請してください。"}`,
    ];
  }
  if (typeof p.message === "string" && p.message.trim())
    return [
      `${p.text ? `「${p.text}」は` : "この申請は"}差し戻されました。${p.message}`,
    ];
  const reasons: Record<string, string> = {
    MATERIAL_SHORTAGE: "使える材料が足りません",
    SKILL_CAPACITY_EXCEEDED: "技能の空き枠が足りません",
    JUDGMENT_MATERIAL_LIMIT: "判定に必要な資料が収まりません",
  };
  return [`${proposal}は振っていません。${reasons[p.reason] ?? p.reason}`];
}
