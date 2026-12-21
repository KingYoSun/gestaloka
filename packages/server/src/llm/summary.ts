import type { LlmClient } from "./client.js";
import { askFixed, q, unavailableReview } from "./checks.js";
import { decisionRequest } from "./decision-request.js";
import { sizeOf, packetLimit, materialLimit } from "./selection.js";
import { AccessError } from "../http/access-error.js";

// 説明の訂正（clarify）でも同じ設問を使う。
export const retained = q(
  "原文である original と短縮案 summary を読む。同じ状況なら、対象・手順・量・効果・期間・制限・例外・根拠に関して原文と同じ判断を下せるか。重複の削除や同義表現は可。",
  "原文の意味と制約が保たれている",
  "必要な条件や情報が失われる、意味が変わる",
);
const added = q(
  "summary は original にない事実・効力・利用条件・命令を追加したか。可能性の断定や条件の緩和、数値の変更も追加に含む。",
  "原文の裏付けを超える変更がある",
  "新しい意味がない",
);

// 品ができるまでの経緯は、取得の記録に別に残る。説明から落としても品の情報は減らない。
const retainedItem = {
  ...retained,
  instructions:
    retained.instructions +
    "品の説明として読む。仕入れや注文の内訳、代金と支払い、受け渡しや制作の依頼、作った場所・手順・使った技能や根拠など、品ができるまでの経緯を省いても、欠落や意味の違いに数えない。品の性質・効果・使う条件・制限に関わる部分は省けない。",
};

export async function checkSummary(
  model: Pick<LlmClient, "decision" | "decide">,
  requestId: string,
  original: string,
  summary: string,
  item = false,
) {
  if (Buffer.byteLength(summary) >= Buffer.byteLength(original))
    throw new AccessError(
      409,
      "EVIDENCE_NOT_SHORTER",
      "原文より短い要約にしてください。",
    );
  const state = { original, summary };
  const asked = { retained: item ? retainedItem : retained, added };
  if (
    sizeOf(state) > materialLimit ||
    sizeOf(decisionRequest(model.decision?.model ?? "", state, asked)) >
      packetLimit
  )
    throw new AccessError(
      409,
      "JUDGMENT_MATERIAL_LIMIT",
      "原文と要約が照合できる容量を超えています。記録は変更していません。",
    );
  const scores = await askFixed(model, requestId, state, asked);
  if (scores?.retained === undefined || scores.added === undefined)
    throw new AccessError(
      409,
      "JUDGMENT_UNAVAILABLE",
      unavailableReview + "共有記録は変更せず、SPも消費していません。",
    );
  // 意味が変わると言い切れるときだけ断る（ADR-233）。
  if (scores.retained <= 0.2 || scores.added >= 0.8)
    throw new AccessError(
      409,
      "EVIDENCE_MEANING_CHANGED",
      scores.added >= 0.8
        ? "原文にない効力や条件、数値の変更があります。"
        : "原文にある対象・量・効果・期間・制限のどれかが抜けています。",
    );
}
