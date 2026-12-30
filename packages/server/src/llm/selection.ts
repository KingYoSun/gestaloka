import { AsyncLocalStorage } from "node:async_hooks";
import { AccessError } from "../http/access-error.js";
import type { SelectionPreview } from "@gestaloka/contracts";
import type { EvidenceSource } from "../runtime/evidence.js";
import type { EndingState } from "../runtime/status-changes.js";
import type { CraftGoal } from "../runtime/blueprints.js";
import type { Proposal } from "../runtime/choice-actions.js";
import type { TreatmentSnapshot } from "../runtime/treatment.js";
import type { Dependency } from "../world/store.js";

// 申請が使った判断照会。reused は回答を借りた保存済みの呼出し。
export type DecisionCall = {
  id: string;
  role: string;
  hash: string;
  reused?: string;
  answers?: Record<string, number> | undefined;
};
// 進める要件の候補の番号（1始まり、なければ null）と、本人に示す理由。
export type AdvanceProgress = {
  advances: number | null;
  advancesBasis: string;
  reason?: never;
  message?: never;
};
export const packetLimit = 30 * 1024;
export const materialLimit = 24 * 1024;
export type Evidence = SelectionPreview["evidence"];
export type Selection = NonNullable<ReturnType<typeof selection.getStore>>;
// 申請ごとに隔離。見積もりと本送信で同じ資料・質問・シリアライズを使う。
export const selection = new AsyncLocalStorage<{
  template?: string;
  placeId?: string | undefined;
  at?: number;
  checkSource?: (...ids: string[]) => Promise<void | Dependency[]>;
  treatment?: TreatmentSnapshot | undefined;
  sources?: ReadonlyMap<string, EvidenceSource>;
  itemRecords?: ReadonlySet<string>;
  goal?: CraftGoal | undefined;
  proposal?: Proposal | undefined;
  stock?: ReadonlyMap<string, { count: number; reserved: number }> | undefined;
  stagesMaterials?:
    | {
        id: string;
        label: string;
        count: number;
        purpose?: "payment" | "source";
      }[]
    | undefined;
  selected?: readonly string[];
  ending?: EndingState[];
  // 終える状態がどれも本人の意思だけでやめられる。抽選せずに成立させる。
  waived?: boolean;
  // 使った本人に続く効果が、品の説明に書かれている（ADR-214）。
  lasts?: boolean;
  // 消費の照合で認めた回復量。選んだ量が明確に否定されれば、それより少ない。
  restored?: number;
  // 置かれた対象が、使っても減らない供給か。
  stays?: boolean;
  evidence: Evidence;
  actor: string;
  picks: Record<string, string>;
  declaration?: object | undefined;
  preview?: SelectionPreview;
  hash?: string;
  summary?: string | undefined;
  fields?: SelectionPreview["fields"];
  calls?: DecisionCall[];
  // 見積もりで照合した予約の候補（key）と結果。あれば、判定では一致を尋ねない（ADR-242）。
  // verdicts は、記録に残す候補ごとの一致（ADR-243）。
  advance?: {
    key: string;
    progress?: AdvanceProgress | undefined;
    verdicts?: Record<string, boolean | null> | undefined;
  };
}>();
// 照合に添える、申請者が選んだ根拠の原文。
export const selectedBasis = (plain = false) => {
  const { evidence = [], sources } = selection.getStore() ?? {};
  return evidence.flatMap(({ id }) => {
    const source = sources?.get(id);
    return source
      ? [{ kind: source.kind, text: (plain && source.plain) || source.text }]
      : [];
  });
};
export class Measured extends Error {}
export const measuring = () => selection.getStore()?.preview;
export const sizeOf = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
export function evidenceBytes(value: unknown) {
  const state = value as Record<string, unknown>;
  const data = Object.fromEntries(
    [
      "records",
      "nodes",
      "materials",
      "self",
      "items",
      "skills",
      "practice",
      "context",
      "storages",
      "basis",
      "basisDictionary",
      "evidence",
      "treatmentBasis",
      "treatmentWounds",
      "item",
      "requirement",
      "proof",
      "供給元",
      "習得済みの技能",
      "targets",
      "試みる工程",
      "消費する材料",
      "使う道具",
    ]
      .filter((k) => state[k] !== undefined)
      .map((k) => [k, state[k]]),
  );
  return sizeOf(data);
}
type Packet = { state: unknown };
// Jevの上限は1照会ごと。世界の資料や別照会の質問はプレイヤーの選択枠を使わない。
export function fitsPacket(request: Packet) {
  return (
    sizeOf(request) <= packetLimit &&
    (!selection.getStore() || evidenceBytes(request.state) <= materialLimit)
  );
}
function recordSize({ kind, id, label, detail }: Evidence[number]) {
  return sizeOf({ kind, id, label, detail });
}
export function measureSelection(scope: Selection) {
  const { preview, evidence, picks, declaration } = scope;
  const materialBytes =
    sizeOf(declaration ?? []) +
    evidence.reduce((sum, row) => sum + recordSize(row), 0);
  const usedBytes = sizeOf(picks) + materialBytes;
  if (preview) {
    Object.assign(preview, { usedBytes, materialBytes });
    for (const row of preview.evidence) {
      const bytes = recordSize(row);
      row.cost = { usedBytes: bytes, materialBytes: bytes };
    }
  }
  if (usedBytes > packetLimit || materialBytes > materialLimit) {
    if (preview) throw new Measured();
    limitError(usedBytes, materialBytes);
  }
}
export function measurePacket(request: Packet, extras: readonly Packet[] = []) {
  const scope = selection.getStore();
  if (!scope) return;
  measureSelection(scope);
  if (!fitsPacket(request) || !extras.every(fitsPacket))
    throw new AccessError(
      409,
      "JUDGMENT_MATERIAL_LIMIT",
      "サーバー側の照合資料が1回の上限を超えました。抽選せず、SPも消費していません。",
    );
  if (scope.preview) throw new Measured();
}
export function limitError(total?: number, material?: number): never {
  const size =
    total === undefined
      ? ""
      : `全体 ${total}/${packetLimit} B、資料 ${material}/${materialLimit} B。`;
  throw new AccessError(
    409,
    "JUDGMENT_MATERIAL_LIMIT",
    size +
      "選択内容が上限を超えました。補足や追加した指定を減らしてください。抽選前・0 SPです。",
  );
}

// 止まった照合が見ていた欄を、選択画面の名前と指定名で示す。連番の欄は先頭の名前で引く。
export function explain(
  found: boolean,
  subject: string,
  hint: string,
  slots: readonly string[],
  summary = selection.getStore()?.summary,
) {
  const scope = selection.getStore();
  if (!summary) return hint;
  const names = (scope?.fields ?? [])
    .filter(
      ({ slot, input }) =>
        (input || scope?.picks[slot]) &&
        slots.includes(slot.replace(/\d+$/, "")),
    )
    .map(({ slot, label }) => `「${label}」（${slot}）`);
  return (
    summary +
    "。" +
    (names.length ? "確かめた欄は" + names.join("、") + "です。" : "") +
    subject +
    (found ? "に合わない点があります。" : "を確かめきれませんでした。") +
    // 本文を書く欄のない申請では、申請者の記入漏れと断定しない。
    (!scope || scope.proposal || found
      ? hint
      : "選択の誤りは特定できていません。同じ選択の再送は不要です。")
  );
}
