import { stablePrefix } from "../llm/prompt.js";
import type { ChatMessage } from "../llm/client.js";
import { recipientDecisions } from "./npc-recipient.js";
import type { z } from "zod";

type State = {
  relation: { text?: string | undefined; stateOrigin?: unknown };
};
export const isProfile = (state: State) =>
  !state.relation.text && !state.relation.stateOrigin;

export function npcSelf(material: unknown) {
  const source = material as { states: State[] };
  const profile = source.states.filter(isProfile);
  return {
    profile,
    roleplay: profile.length
      ? "profileにある今の本人を演じます。過去の自分の台詞は何を話し、何を約束したかの記録で、口調の見本ではありません。profileに話し方の記述があれば、呼びかけから本人らしい一人称と言葉遣いで自然に話します。相手との間で前にあったことを今の本人はどう受け止めるでしょうか。性格や相手との親しさが、何を気にかけ、何を言い、何を言わずにおくかに表れます。会話の途中なら、もう交わした挨拶や問いを繰り返さず、その先から話します。"
      : "",
    material: profile.length
      ? { ...source, states: source.states.filter((s) => !isProfile(s)) }
      : source,
  };
}

type Value = null | boolean | number | string | Value[] | Fields;
type Fields = { [key: string]: Value };

// 断られた案はJSONを修復しても成立しない。元の手番の資料で操作を選び直す。
export class NpcRefusal extends Error {
  constructor(
    readonly code: string,
    readonly reason: string | undefined,
    readonly replies?: { name: string }[],
  ) {
    super(
      `同じ内容の操作は${code}で断られています${reason ? `（${reason}）` : ""}。`,
    );
  }

  reselect(messages: ChatMessage[]) {
    return messages.map((message) => {
      if (message[stablePrefix] === undefined || message.role !== "user")
        return message;
      const turn = JSON.parse(message.content);
      if (this.replies) {
        // 同席者に伝える選択肢がなければ、追加の判断を求めず手番を渡す。
        if (turn.replyOnly || !this.replies.length) throw this;
        turn.availableOperations = this.replies;
        turn.replyOnly = true;
        delete turn.commandSchema;
        delete turn.commandSchemaReadme;
        delete turn.workSchema;
        delete turn.workRules;
      }
      turn.reconsider =
        this.message +
        (this.replies
          ? "用件は未完了のまま残ります。同席者に状況を説明して相談するか、手番を渡してください。記帳はしません。"
          : "retryBlocked の操作を確かめ、対象・材料・個数などの条件を変えられるなら変え、難しければ別の操作を選び直してください。");
      return { ...message, content: JSON.stringify(turn) };
    });
  }
}
const uuid =
  /(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])/gi;
const alias = /~u([0-9]+)~/g;
const encode = JSON.stringify;
const instructions =
  '同じ入力内で {"$v":番号,"=":値} は値を登録し、{"$r":番号} はその値を指す。$cols は列名、$rows は列順に並べた各行。~u番号~ は末尾の inputIds の0始まりの番号。操作の参照には元のUUIDか対応する ~u番号~ を使う。';

export function npcMemosFirst(content: string) {
  const fields = JSON.parse(content) as Fields;
  if (fields.inputEncoding !== instructions || fields.memos === undefined)
    return undefined;
  const keys = Object.keys(fields);
  keys.splice(keys.indexOf("memos"), 1);
  const anchor = Object.hasOwn(fields, "actorId") ? "actorId" : "inputEncoding";
  keys.splice(keys.indexOf(anchor) + 1, 0, "memos");

  const definitions = new Map<number, Value>();
  const collect = (value: Value) => {
    if (!value || typeof value !== "object") return;
    if (!Array.isArray(value) && typeof value.$v === "number")
      definitions.set(value.$v, value["="]!);
    Object.values(value).forEach(collect);
  };
  collect(fields);
  // メモを動かすと、参照先の登録が後ろへ回る場合がある。最初の出現に登録を置く。
  const seen = new Set<number>();
  const order = (value: Value): Value => {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(order);
    const id = value.$v ?? value.$r;
    if (typeof id !== "number")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, order(v)]),
      );
    if (seen.has(id)) return { $r: id };
    seen.add(id);
    return { $v: id, "=": order(definitions.get(id)!) };
  };
  return encode(Object.fromEntries(keys.map((k) => [k, order(fields[k]!)])));
}

// compactCommandSchema が付けた36進数の参照だけを展開し、名前付きの再帰条件は残す。
function sharedArguments(defs: Fields, operations: Fields[]) {
  const expand = (value: Value, path: string[]): Value =>
    JSON.parse(encode(value), (_, child) => {
      const key = /^#\/\$defs\/([0-9a-z]+)$/.exec(child?.$ref)?.[1];
      return key &&
        Object.keys(child).length === 1 &&
        defs[key] &&
        !path.includes(key)
        ? expand(defs[key]!, [...path, key])
        : child;
    });
  const names = new Map(
    Object.entries(defs).map(([name, schema]) => [
      encode(expand(schema, [name])),
      name,
    ]),
  );
  const availableOperations = operations.map((op) => ({
    ...op,
    parameters: JSON.parse(
      encode(op.parameters, (_, value) => {
        const name =
          value && typeof value === "object" && names.get(encode(value));
        return name ? { $c: name } : value;
      }),
    ),
  }));
  return {
    availableOperations,
    sharedReadme:
      '操作の引数にある {"$c":キー} は commandSchema.$defs の同じキーの定義を参照する。',
  };
}

const schemaReadme =
  '型の略記は文字列。"UUID"はUUID形式の文字列、"text"は長さ1以上の文字列。"$object"の値は追加項目不可のオブジェクトの各項目で、末尾に ? があれば任意、それ以外は必須。"$ref"は同じスキーマの定義を指す。';
const scalar = new Map(
  ["number", "string", "boolean", "null", "integer"].map((type) => [
    encode({ type }),
    type,
  ]),
);
scalar.set(encode({ type: "string", format: "uuid" }), "UUID");
scalar.set(encode({ type: "string", minLength: 1 }), "text");

// 値や説明文はたどらず、スキーマの位置だけを略記する。
function shortSchema(schema: Value): Value {
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return schema;
  const name = scalar.get(encode(schema));
  if (name) return name;
  const result = { ...schema };
  for (const key of ["properties", "$defs"]) {
    const dict = schema[key];
    if (dict && typeof dict === "object")
      result[key] = Object.fromEntries(
        Object.entries(dict).map(([k, v]) => [k, shortSchema(v)]),
      );
  }
  for (const key of [
    "items",
    "anyOf",
    "oneOf",
    "allOf",
    "prefixItems",
    "additionalProperties",
    "propertyNames",
    "not",
  ]) {
    const part = schema[key];
    if (part)
      result[key] = Array.isArray(part)
        ? part.map(shortSchema)
        : shortSchema(part);
  }
  const { type, properties, required, additionalProperties, ...rest } = result;
  if (
    type !== "object" ||
    additionalProperties !== false ||
    !properties ||
    typeof properties !== "object"
  )
    return result;
  const keys = Object.keys(properties);
  const must = Array.isArray(required) ? required : [];
  if (
    keys.some((key) => key.endsWith("?")) ||
    (required && !must.length) ||
    encode(keys.filter((key) => must.includes(key))) !== encode(must)
  )
    return result;
  return {
    $object: Object.fromEntries(
      Object.entries(properties).map(([key, v]) => [
        must.includes(key) ? key : key + "?",
        v,
      ]),
    ),
    ...rest,
  };
}

function shortTurn(input: object) {
  const fields = { ...input } as Fields;
  for (const key of ["commandSchema", "workSchema"])
    if (fields[key]) fields[key] = shortSchema(fields[key]);
  if (Array.isArray(fields.availableOperations))
    fields.availableOperations = (fields.availableOperations as Fields[]).map(
      (op) => ({
        ...op,
        parameters: shortSchema(op.parameters!),
      }),
    );
  fields.schemaReadme = schemaReadme;
  return encode(fields).length < encode(input).length ? fields : input;
}

export function prepareNpcTurn(
  message: ChatMessage,
  constrainRecipients = false,
): {
  message: ChatMessage;
  recipientSchema: z.core.JSONSchema.JSONSchema | undefined;
  resolve: (raw: string) => string;
} {
  const offset = message[stablePrefix]!;
  const firstContact = /^"([0-9a-f-]{36})"/i.exec(
    message.content.slice(offset),
  )?.[1];
  const input = JSON.parse(message.content);
  const { premise, workRules, workSchema, commandSchema, ...turn } =
    input as Fields;
  const common = { premise, workRules, workSchema, commandSchema };
  const decisions = constrainRecipients ? recipientDecisions(input) : undefined;
  const fields = { ...common, ...turn, ...decisions?.input };
  const pack = (value: object) =>
    npcTurnPrompt(shortTurn(value), Object.keys(common), firstContact);
  let packed = pack(fields);
  // 宛先と応答文法を決めてから、送信する引数だけを短くする。
  const defs = input.commandSchema?.$defs;
  const operations =
    decisions?.input.availableOperations ?? input.availableOperations;
  if (defs && operations?.length) {
    const shared = pack({ ...fields, ...sharedArguments(defs, operations) });
    if (shared.message.content.length < packed.message.content.length)
      packed = shared;
  }
  return {
    message: packed.message,
    recipientSchema: decisions?.schema,
    resolve: (raw: string) =>
      decisions ? decisions.decode(packed.resolve(raw)) : packed.resolve(raw),
  };
}

function shareValues(fields: Fields, nextReference: () => number): Fields {
  const interned = new Map<string, number>();
  const entries: { value: Value; children: number[]; count: number }[] = [];
  function index(value: Value): number {
    const children =
      value && typeof value === "object" ? Object.values(value).map(index) : [];
    const key = encode(
      Array.isArray(value)
        ? [0, children]
        : value && typeof value === "object"
          ? [1, Object.keys(value), children]
          : [2, value],
    );
    const known = interned.get(key);
    if (known !== undefined) {
      entries[known]!.count++;
      return known;
    }
    const id = entries.length;
    interned.set(key, id);
    entries.push({ value, children, count: 1 });
    return id;
  }
  const roots = Object.entries(fields).map(
    ([key, value]) => [key, index(value)] as const,
  );
  const references = new Map<number, number>();
  function write(id: number): Value {
    const ref = references.get(id);
    if (ref !== undefined) return { $r: ref };
    const { value, children, count } = entries[id]!;
    let packed = value;
    if (Array.isArray(value)) {
      const rows = children.map(write);
      const first = rows[0];
      packed = rows;
      if (
        rows.length > 1 &&
        first &&
        typeof first === "object" &&
        !Array.isArray(first)
      ) {
        const columns = Object.keys(first);
        if (
          columns.length &&
          columns.every((key) => !key.startsWith("$")) &&
          rows.every(
            (row) =>
              row &&
              typeof row === "object" &&
              !Array.isArray(row) &&
              Object.keys(row).join("\0") === columns.join("\0"),
          )
        ) {
          const table = {
            $cols: columns,
            $rows: rows.map((row) => Object.values(row as Fields)),
          };
          if (encode(table).length < encode(rows).length) packed = table;
        }
      }
    } else if (value && typeof value === "object") {
      packed = Object.fromEntries(
        Object.keys(value).map((key, i) => [key, write(children[i]!)]),
      );
    }
    if (count < 2 || encode(packed).length <= 48) return packed;
    const next = nextReference();
    references.set(id, next);
    return { $v: next, "=": packed };
  }
  return Object.fromEntries(roots.map(([key, id]) => [key, write(id)]));
}

export function npcTurnPrompt(
  input: object,
  fixedKeys: readonly string[],
  firstContact?: string,
) {
  const raw = encode(input);
  const fields = JSON.parse(raw) as Fields;
  const stable = Object.fromEntries(
    fixedKeys.flatMap((key) =>
      Object.hasOwn(fields, key) ? [[key, fields[key]!]] : [],
    ),
  );
  const boundary = (prefix: string) => {
    const contact = firstContact ? prefix.indexOf(encode(firstContact)) : -1;
    return contact < 0 ? prefix.length - 1 : contact;
  };
  const plain = {
    role: "user" as const,
    content: raw,
    [stablePrefix]: boundary(encode(stable)),
  };
  const original = { message: plain, resolve: (response: string) => response };
  if (
    /"(?:\$v|\$r|\$cols|\$rows|inputIds|inputEncoding)"\s*:|~u[0-9]+~/.test(raw)
  )
    return original;

  // 共通部分の各項目は独立に読める形を保ち、参照は手番ごとの部分で共有する。
  const rest = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !fixedKeys.includes(key)),
  );
  if (!Object.keys(stable).length || !Object.keys(rest).length) return original;
  let index = 0;
  const nextReference = () => index++;
  const sharedPrefix = encode(
    Object.assign(
      {},
      ...Object.entries(stable).map(([key, value]) =>
        shareValues({ [key]: value }, nextReference),
      ),
    ),
  );
  const shared = encode(shareValues(rest, nextReference));
  const counts = new Map<string, number>();
  for (const [id] of shared.matchAll(uuid))
    counts.set(id, (counts.get(id) ?? 0) + 1);
  const ids = [...counts].filter(([, n]) => n >= 2).map(([id]) => id);
  const aliases = new Map(ids.map((id, i) => [id, `~u${i}~`]));
  const content =
    sharedPrefix.slice(0, -1) +
    `,"inputEncoding":${encode(instructions)},` +
    shared.replace(uuid, (id) => aliases.get(id) ?? id).slice(1, -1) +
    `${ids.length ? `,"inputIds":${encode(ids)}` : ""}}`;
  if (content.length >= raw.length) return original;
  return {
    message: { ...plain, content, [stablePrefix]: boundary(sharedPrefix) },
    resolve: (response: string) =>
      response.replace(alias, (token, i: string) => ids[Number(i)] ?? token),
  };
}
