export type DecisionQuestion = {
  instructions: string;
  criteria: { true: string; false: string };
};
export const withinDecisionLimit = (
  request: ReturnType<typeof decisionRequest>,
) => Buffer.byteLength(JSON.stringify(request)) <= 30 * 1024;
// 照会内でだけ同一の現物・人物を同じ番号で参照する。
// 自由文にIDや既存の短縮表記があれば、そこからの参照も含めて元の表記を保つ。
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const reference =
  /@(?:\d|[0-9a-f]{8})|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

// 同じ文でも別の見出しに属すれば条件が違う。連続する同一段落だけをまとめる。
function worldText(value: string) {
  const separator = value.includes("\r\n") ? "\r\n\r\n" : "\n\n";
  return value
    .split(separator)
    .filter((p, i, rows) => !p || rows[i - 1] !== p)
    .join(separator);
}
export function decisionState(
  state: unknown,
  questions: Record<string, DecisionQuestion>,
) {
  const stateChange =
    questions.stateConflict &&
    state &&
    typeof state === "object" &&
    "stateTarget" in state;
  if (
    !questions.materialConflict &&
    !questions.observationConflict &&
    !stateChange
  )
    return state;
  if (state && typeof state === "object") {
    const source =
      questions.materialConflict && "rules" in state ? state.rules : state;
    if (source && typeof source === "object") {
      let rules = source;
      for (const key of ["premise", "criteria", "skillCriteria"] as const) {
        const value = (source as Record<string, unknown>)[key];
        if (typeof value !== "string") continue;
        const selected = worldText(value);
        if (value !== selected) rules = { ...rules, [key]: selected };
      }
      if (rules !== source)
        state = source === state ? rules : { ...state, rules };
    }
  }
  const ids = new Map<string, string>();
  let keep = false;
  function visit(value: unknown, field: string): unknown {
    if (typeof value === "string") {
      if (
        (/^(?:id|actor|experiencedBy|about|holder|person|storage|consumeSkillIds|relationId)$/.test(
          field,
        ) ||
          ((questions.observationConflict || stateChange) &&
            /^(?:actorId|observerId|targetId|seriesId)$/.test(field)) ||
          (stateChange &&
            /^(?:stateTarget|endEdges|endStateIds|requestId|source|target|pointedItems)$/.test(
              field,
            ))) &&
        uuid.test(value)
      ) {
        if (!ids.has(value)) ids.set(value, "@" + (ids.size + 1));
        return ids.get(value);
      }
      if (reference.test(value)) keep = true;
    } else if (Array.isArray(value)) {
      return value.map((item) => visit(item, field));
    } else if (value && typeof value === "object") {
      // recentAttempts など、人物IDをキーとする記録は対応を保つ。
      if (Object.keys(value).some((key) => reference.test(key))) keep = true;
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, visit(v, k)]),
      );
    }
    return value;
  }
  const short = visit(state, "");
  return keep || !ids.size ? state : short;
}

export function decisionRequest(
  model: string,
  state: unknown,
  questions: Record<string, DecisionQuestion>,
) {
  return {
    model,
    state: decisionState(state, questions),
    questions: Object.fromEntries(
      Object.entries(questions).map(([key, q]) => [
        key,
        { type: "noul", ...q },
      ]),
    ),
  };
}
