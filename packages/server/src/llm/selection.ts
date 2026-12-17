import { AsyncLocalStorage } from "node:async_hooks";
import { AccessError } from "../http/access-error.js";
import type { SelectionPreview } from "@gestaloka/contracts";

export const packetLimit = 30 * 1024;
export const materialLimit = 24 * 1024;
export type Evidence = SelectionPreview["evidence"];
// 申請ごとに隔離。見積もりと本送信で同じ資料・質問・シリアライズを使う。
export const selection = new AsyncLocalStorage<{
  evidence: Evidence;
  mandatory?: string[];
  actor: string;
  picks: Record<string, string>;
  smallest?: { usedBytes: number; materialBytes: number } | undefined;
  preview?: SelectionPreview;
  quoteCosts?: (model: string) => void;
  hash?: string;
  summary?: string | undefined;
}>();
export class Measured extends Error {}
export const measuring = () => selection.getStore()?.preview;
export const sizeOf = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
export function evidenceBytes(value: unknown) {
  const state = value as Record<string, unknown>;
  const data = Object.fromEntries(
    [
      "nodes",
      "materials",
      "self",
      "items",
      "skills",
      "practice",
      "context",
      "storages",
      "basisDictionary",
      "evidence",
      "item",
      "requirement",
    ]
      .filter((k) => state[k] !== undefined)
      .map((k) => [k, state[k]]),
  );
  return sizeOf(data);
}
type Packet = { state: unknown };
function packetUsage(request: Packet, extras: readonly Packet[]) {
  let usedBytes = sizeOf(request);
  let materialBytes = evidenceBytes(request.state);
  for (const part of extras) {
    usedBytes += sizeOf(part);
    materialBytes += evidenceBytes(part.state);
  }
  return { usedBytes, materialBytes };
}
export function fitsPacket(request: Packet, mandatory: readonly Packet[] = []) {
  const scope = selection.getStore();
  if (!scope) return sizeOf(request) <= packetLimit;
  const { usedBytes, materialBytes } = packetUsage(request, mandatory);
  const fits = usedBytes <= packetLimit && materialBytes <= materialLimit;
  if (
    !fits &&
    scope.preview &&
    (!scope.smallest || scope.smallest.usedBytes > usedBytes)
  )
    scope.smallest = { usedBytes, materialBytes };
  return fits;
}
export function measurePacket(request: Packet, extras: readonly Packet[] = []) {
  const scope = selection.getStore();
  if (!scope) return;
  let { usedBytes, materialBytes } = packetUsage(request, extras);
  // 加点のない照合でも、明示した参考資料は申請の容量に含める。
  if (!extras.length && scope.evidence.length) {
    const bytes = sizeOf(scope.evidence);
    usedBytes += bytes;
    materialBytes += bytes;
  }
  if (scope.preview) {
    scope.preview.usedBytes = Math.max(scope.preview.usedBytes, usedBytes);
    scope.preview.materialBytes = Math.max(
      scope.preview.materialBytes,
      materialBytes,
    );
    throw new Measured();
  }
  if (usedBytes > packetLimit || materialBytes > materialLimit)
    limitError(usedBytes, materialBytes);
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
      "判定資料が上限を超えました。任意の根拠を減らすか、必須資料だけで超える場合は運営に報告してください。抽選前・0 SPです。",
  );
}

// 具体的な不一致が分からないときは、利用者の記入漏れと断定しない。
export function incomplete(subject: string, fallback: string) {
  const scope = selection.getStore();
  if (!scope?.summary) return fallback;
  return `${scope.summary}。照合できなかった点は「${subject}」です。選択の誤りは特定できていません。同じ選択の再送や本文の書き直しは不要です。`;
}
