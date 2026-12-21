import { AccessError } from "../http/access-error.js";
import { decisionRequest, type DecisionQuestion } from "./decision-request.js";
import { fitsPacket, materialLimit, packetLimit, sizeOf } from "./selection.js";

type Row = Record<string, unknown>;
export type Review = {
  state: object;
  questions: Record<string, DecisionQuestion>;
  // 資料を分けて読んだ断片。回答が欠けたら照合できなかったものとして止める。
  fragment?: boolean;
  // 本人が選んだ記録1件の照会。この記録への回答を、設問ごとの最大値で残す先。
  scores?: Record<string, number>;
};

export function unresolved(): never {
  throw new AccessError(
    409,
    "JUDGMENT_UNAVAILABLE",
    "照合した資料から判断に必要な条件を確定できませんでした。抽選せず、SPも消費していません。",
  );
}

// 最後に残った長文だけを文の境で分ける。文自体が長ければ前後の文脈を重ねる。
function* excerpts(text: string, room: number) {
  const chars = Array.from(text);
  let start = 0;
  while (start < chars.length) {
    let end = start,
      boundary = start,
      bytes = 2;
    while (end < chars.length && (bytes += sizeOf(chars[end]) - 2) <= room) {
      if (/[。！？\n.!?]/u.test(chars[end]!)) boundary = end + 1;
      end++;
    }
    if (end === start) unresolved();
    if (end < chars.length && boundary > (start + end) / 2) end = boundary;
    yield chars.slice(start, end).join("");
    if (end === chars.length) break;
    start = end - Math.min(80, Math.floor((end - start) / 4));
  }
}

// まず丸ごとの記録を詰める。単独でも入らない子だけを再分割し、
// 行為、対象、所有者、関係などを兄弟の記録と切り離さない。
function* sections(value: unknown, room: number): Generator<unknown> {
  if (sizeOf(value) <= room) {
    yield value;
    return;
  }
  if (typeof value === "string") {
    yield* excerpts(value, room);
    return;
  }
  if (!value || typeof value !== "object") unresolved();
  const fixed: Row = {};
  const rest: [string, unknown][] = [];
  const entries = Object.entries(value);
  // 長い欄が一つなら比較相手を丸ごと残す。例として提供する品と要件がある。
  const long = entries.find(([, child]) => sizeOf(child) > room / 2);
  const single = long && sizeOf({ ...value, [long[0]]: undefined }) <= room / 2;
  for (const [key, child] of entries) {
    if (
      single
        ? key !== long[0]
        : /^(id|relationId|owner|node|label|name|actor|holder|target|subject|source|checks|attempt|action|text|current|count|kind|.*Id)$/.test(
            key,
          ) && sizeOf({ ...fixed, [key]: child }) <= room / 2
    )
      fixed[key] = child;
    else rest.push([key, child]);
  }
  // 配列を分ける場合だけ、元の添字をキーにする。states[i]等の参照をずらさない。
  let group: Row = {};
  const available = room - sizeOf(fixed);
  let used = 0;
  for (const [key, child] of rest) {
    const overhead = sizeOf(key) + 2;
    const bytes = overhead + sizeOf(child);
    if (used && used + bytes > available) {
      yield { ...fixed, ...group };
      group = {};
      used = 0;
    }
    if (bytes > available) {
      for (const part of sections(child, available - overhead))
        yield { ...fixed, [key]: part };
    } else {
      group[key] = child;
      used += bytes;
    }
  }
  if (used) yield { ...fixed, ...group };
}

// どのテンプレートでも、最終的な質問・参照短縮・JSONエスケープ込みで検査する。
export function bounded(model: string, review: Review): Review[] {
  const { state, questions } = review;
  const request = (qs: Review["questions"]) =>
    decisionRequest(model, state, qs);
  if (fitsPacket(request(questions))) return [review];
  const entries = Object.entries(questions);
  const splitQuestions = () => {
    const mid = Math.floor(entries.length / 2);
    return [entries.slice(0, mid), entries.slice(mid)].flatMap((group) => {
      let subset = state;
      // 履歴の比較は current と fN の指す過去の試みだけで完結する。
      if (group.every(([key]) => /^f\d+$/.test(key))) {
        for (const key of ["previous", "failed"]) {
          const history = (state as Row)[key] as Row | undefined;
          if (!history) continue;
          subset = {
            ...state,
            [key]: Object.fromEntries(group.map(([f]) => [f, history[f]])),
          };
        }
      }
      return bounded(model, {
        state: subset,
        questions: Object.fromEntries(group),
      });
    });
  };
  // 全資料が同時に読める限り質問だけを分ける。
  if (
    entries.length > 1 &&
    (fitsPacket(request({})) || entries.every(([k]) => /^f\d+$/.test(k)))
  )
    return splitQuestions();
  const space = packetLimit - sizeOf(decisionRequest(model, {}, questions));
  if (space < materialLimit && entries.length > 1) return splitQuestions();
  // 分割時は状態全体を資料枠内に収める。短縮前の値を使うので、別の断片で
  // UUID短縮が無効になっても余白が失われない。
  const parts: Review[] = [];
  for (const section of sections(
    JSON.parse(JSON.stringify(state)),
    Math.min(materialLimit, space),
  )) {
    if (!fitsPacket(decisionRequest(model, section, questions))) unresolved();
    parts.push({ state: section as object, questions, fragment: true });
  }
  return parts;
}
