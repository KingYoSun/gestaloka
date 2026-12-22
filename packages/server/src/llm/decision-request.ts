import { Tiktoken } from "js-tiktoken/lite";
import ranks from "js-tiktoken/ranks/o200k_base";
import { selection, fitsPacket } from "./selection.js";
export type DecisionQuestion = {
  instructions: string;
  criteria: { true: string; false: string };
};
export { fitsPacket as withinDecisionLimit };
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
  // 製作・習得の照合資料。どの設問を尋ねるかによらず、同じ形に縮める。
  const craft = !!state && typeof state === "object" && "rules" in state;
  if (!craft && !stateChange && !selection.getStore()) return state;
  if (state && typeof state === "object") {
    const source = "rules" in state ? state.rules : state;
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
  // 長い周辺資料の後で、照合する行為と変更案を質問の直前に並べる。
  if (
    selection.getStore() &&
    state &&
    typeof state === "object" &&
    "action" in state &&
    "changes" in state &&
    "proposal" in state
  ) {
    const { action, changes, proposal, ...context } = state;
    state = { ...context, action, changes, proposal };
  }
  const ids = new Map<string, string>();
  let keep = false;
  function visit(value: unknown, field: string): unknown {
    if (typeof value === "string") {
      if (
        ((selection.getStore() &&
          /^(?:actorId|observerId|targetId|fromId|toId|placeId|seriesId|stateTarget|endEdges|endStateIds|requestId|source|target|pointedItems|opponents|affected|mortal)$/.test(
            field,
          )) ||
          /^(?:id|actor|experiencedBy|about|holder|person|storage|consumeSkillIds|relationId)$/.test(
            field,
          ) ||
          (stateChange &&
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
      // 対抗の移動先はIDをキーにしている。対象や所在地と同じ対応表で置き換える。
      if (
        selection.getStore() &&
        questions.oppositionConflict &&
        field === "destinations" &&
        Object.keys(value).every((key) => uuid.test(key))
      )
        return Object.fromEntries(
          Object.entries(value).map(([k, v]) => [
            visit(k, "id") as string,
            visit(v, k),
          ]),
        );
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

let encoding: Tiktoken | undefined;

// 連結すると元と同じ階層のJSONになる。rules内の履歴や周囲の状況は境界の後ろに残す。
export function diceContent(state: unknown) {
  if (!state || typeof state !== "object") return;
  const data = state as Record<string, unknown>;
  const rules = data.rules as Record<string, unknown> | undefined;
  const keys = rules
    ? ["premise", "criteria", "skillCriteria", "fumble"]
    : "premise" in data
      ? ["premise", "criteria"]
      : ["records"];
  const source = rules ?? data;
  const shared = Object.fromEntries(
    keys.filter((k) => k in source).map((k) => [k, source[k]]),
  );
  const prefix = JSON.stringify(rules ? { rules: shared } : shared).slice(
    0,
    rules ? -2 : -1,
  );
  if (
    Buffer.byteLength(prefix) < 1024 ||
    (encoding ??= new Tiktoken(ranks)).encode(prefix, [], []).length < 1024
  )
    return;
  const ordered = rules ? { ...data, rules: { ...shared, ...rules } } : data;
  const text = JSON.stringify(
    rules ? { rules: ordered.rules, ...ordered } : { ...shared, ...data },
  );
  return [
    {
      type: "input_text",
      text: prefix,
      prompt_cache_breakpoint: { mode: "explicit" },
    },
    { type: "input_text", text: text.slice(prefix.length) },
  ];
}

export const openaiDecision = ({
  model,
  state,
  questions,
}: ReturnType<typeof decisionRequest>) => ({
  model,
  input: [{ role: "user", content: [{ type: "input_json", data: state }] }],
  questions: Object.entries(questions).map(
    ([name, { instructions, criteria }]) => ({
      type: "predicate",
      name,
      instructions: `${instructions}\ntrue: ${criteria.true}\nfalse: ${criteria.false}`,
    }),
  ),
  prompt_cache_options: { mode: "explicit" },
});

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
