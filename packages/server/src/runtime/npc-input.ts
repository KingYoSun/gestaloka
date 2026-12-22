import { stablePrefix } from "../llm/prompt.js";
import { judgmentShortId as shortId } from "../world/judgment-semantic.js";
import type { ChatMessage } from "../llm/client.js";
import { recipientDecisions } from "./npc-recipient.js";
import type { z } from "zod";

type State = {
  relation: { text?: string | undefined; stateOrigin?: unknown };
};
export const isProfile = (state: State) =>
  !state.relation.text && !state.relation.stateOrigin;

export function npcSelf(material: unknown) {
  const { needs, ...source } = material as {
    states: State[];
    needs?: unknown;
  };
  const profile = source.states.filter(isProfile);
  return {
    profile,
    // 手番ごとに残りが減るので、変わりにくい持ち物などと分けて渡す。
    needs,
    roleplay: profile.length
      ? "profileにある今の本人を演じます。過去の自分の台詞は何を話し、何を約束したかの記録で、口調の見本ではありません。profileに話し方の記述があれば、呼びかけから本人らしい一人称と言葉遣いで自然に話します。相手との間で前にあったことを今の本人はどう受け止めるでしょうか。性格や相手との親しさが、何を気にかけ、何を言い、何を言わずにおくかに表れます。会話の途中なら、もう交わした挨拶や問いを繰り返さず、その先から話します。"
      : "",
    material: {
      ...source,
      states: source.states.filter((s) => !isProfile(s)),
    },
  };
}

type Value = null | boolean | number | string | Value[] | Fields;
type Fields = { [key: string]: Value };

// 再送の照合に使う入力には含めず、Metaへの送信時だけ直前の定義を参照する。
const beforeReply = Symbol();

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

  reselect(messages: ChatMessage[]): ChatMessage[] {
    return messages.map((message) => {
      if (message[stablePrefix] === undefined || message.role !== "user")
        return message;
      const turn = JSON.parse(message.content);
      let prior: string | undefined;
      if (this.replies) {
        // 同席者に伝える選択肢がなければ、追加の判断を求めず手番を渡す。
        if (turn.replyOnly || !this.replies.length) throw this;
        // 用件の手番では pass_turn が直前の文法にないので、従来の返信専用の文法を使う。
        if (
          turn.availableOperations.some(
            (op: { name: string }) => op.name === "pass_turn",
          )
        )
          prior = message.content;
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
      return {
        ...message,
        content: JSON.stringify(turn),
        [beforeReply]: prior,
      };
    });
  }
}
const uuid =
  /(?<![0-9a-f])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-f])/gi;
const encode = JSON.stringify;
const instructions =
  '{"$cols":列名,"$rows":行} は同じ項目を持つ一覧で、各行の値は列順に並ぶ。@と8桁の英数字はUUIDの短縮形。操作の参照にはUUIDか短縮形を使う。';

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
  message: ChatMessage & { [beforeReply]?: string },
  constrainRecipients = false,
  reusePrefix = false,
): {
  message: ChatMessage;
  recipientSchema: z.core.JSONSchema.JSONSchema | undefined;
  resolve: (raw: string) => string;
} {
  const prior = reusePrefix && constrainRecipients && message[beforeReply];
  const input = JSON.parse(prior || message.content);
  const decisions = constrainRecipients ? recipientDecisions(input) : undefined;
  const fields = { ...input, ...decisions?.input };
  const allowed = prior ? decisions?.replies : undefined;
  if (allowed) {
    fields.replyOnly = true;
    fields.reconsider =
      JSON.parse(message.content).reconsider +
      " 今回のdecision.choiceは" +
      allowed.join("、") +
      "のいずれかだけ。workJsonはnull。";
  }
  const pack = (value: object) => npcTurnPrompt(shortTurn(value));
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
      decisions
        ? decisions.decode(packed.resolve(raw), allowed)
        : packed.resolve(raw),
  };
}

function tables(value: Value): Value {
  if (!value || typeof value !== "object") return value;
  if (!Array.isArray(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, tables(child)]),
    );
  const rows = value.map(tables);
  const columns = Object.keys(rows[0] ?? {});
  if (
    !columns.length ||
    !rows.every(
      (row) =>
        row &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        Object.keys(row).join("\0") === columns.join("\0"),
    )
  )
    return rows;
  const table = {
    $cols: columns,
    $rows: rows.map((row) => Object.values(row as Fields)),
  };
  return encode(table).length < encode(rows).length ? table : rows;
}

// 世界と手番の種類が同じなら変わらない項目。入力の先頭に置き、原文のまま送る。
const commonKeys = [
  "premise",
  "criteria",
  "commandSchemaReadme",
  "schemaReadme",
  "commandSchema",
  "workRules",
  "workSchema",
  "sharedReadme",
];

// 先に置いたキーの位置は、後から同じ値を展開しても変わらない。
function first(fields: Fields, keys: string[]): Fields {
  return Object.fromEntries(
    [...keys, ...Object.keys(fields)]
      .filter((k) => Object.hasOwn(fields, k))
      .map((k) => [k, fields[k]!]),
  );
}

// メモ検索では同じ記録が相手・類似度・新着の複数の経路から届く。
// 報告当時と現在は混ぜず、片方の中で全項目が一致する行だけをまとめる。
function memoReport(fields: Fields) {
  const report = fields.completedWork as Fields | undefined;
  if (!report?.alreadyDelivered || (report.query as Fields)?.kind !== "memos")
    return;
  const change = (report.changes as Fields[] | undefined)?.find(
    (c) => c.field === "material",
  );
  if (!change) return;
  const texts = new Map(
    ((fields.memos ?? []) as Fields[]).map((m) => [
      m.id,
      (m.共有当時の記録 as Fields)?.["当時のメモ本文（引用）"],
    ]),
  );
  const people = new Map<string, number>();
  for (const side of ["before", "after"]) {
    const seen = new Set<string>();
    change[side] = (change[side] as Fields[]).filter((memo) => {
      const row = encode(memo);
      if (seen.has(row)) return false;
      seen.add(row);
      if (memo.text && texts.get(memo.id) === memo.text) delete memo.text;
      if (!Array.isArray(memo.participants)) return true;
      const key = encode(memo.participants);
      if (!people.has(key)) people.set(key, people.size);
      memo.participants = people.get(key)!;
      return true;
    });
  }
  report.参加者一覧 = [...people.keys()].map((key) => JSON.parse(key));
  report.読み方 =
    "省略したtextはmemosの同じidの共有当時の記録にある本文。participantsの番号は参加者一覧の添字（0始まり）。";
  const { afterReport, recheckRequest, ...stable } = report;
  return { stable, afterReport, recheckRequest };
}

// UUIDの短縮形は出現順によらず、その値だけから決める。
export function npcTurnPrompt(input: object) {
  const raw = encode(input);
  const fields = JSON.parse(raw) as Fields;
  const stable = encode(
    Object.fromEntries(
      commonKeys.flatMap((key) =>
        Object.hasOwn(fields, key) ? [[key, fields[key]!]] : [],
      ),
    ),
  );
  // 応答文法・宛先・再送用入力はそのままに、送信用のコピーだけを並べる。
  const self = fields.self as { material?: Fields } | undefined;
  if (self?.material)
    self.material = first(self.material, [
      "node",
      "interpretations",
      "belongings",
    ]);
  const options: Value[] = [];
  const rest: Fields = {};
  const report = memoReport(fields);
  for (const [key, value] of Object.entries(fields)) {
    if (commonKeys.includes(key)) continue;
    if (report && (key === "self" || key === "completedWork"))
      rest.completedWork ??= report.stable;
    if (report && key === "completedWork") {
      if (report.afterReport) rest.afterReport = report.afterReport;
      if (report.recheckRequest) rest.recheckRequest = report.recheckRequest;
      continue;
    }
    if (key === "self" && fields.availableOperations)
      rest.availableOperations ??= fields.availableOperations;
    if (key === "availableOperations") {
      rest.availableOperations = JSON.parse(
        JSON.stringify(value, (k, v) =>
          (k === "choices" || k === "enum") && Array.isArray(v)
            ? { $options: options.push(v) - 1 }
            : v,
        ),
      );
      if (options.length) rest.operationOptions = options;
    } else rest[key] = value;
  }
  const ids = new Map<string, string>();
  const turn = encode({
    inputEncoding:
      instructions +
      (options.length
        ? ' 操作の {"$options":n} は operationOptions[n] の候補一覧（0始まり）を表す。'
        : ""),
    ...(tables(
      first(rest, ["actorId", "origin", "profile", "guidelines"]),
    ) as Fields),
  }).replace(uuid, (id) => {
    const short = shortId(id);
    // 発言などに元からある同じ表記は、返答で書き換えない。
    if (!ids.has(short) && !raw.includes(short)) ids.set(short, id);
    return ids.get(short) === id ? short : id;
  });
  const prefix = stable === "{}" ? "{" : stable.slice(0, -1) + ",";
  return {
    message: {
      role: "user" as const,
      content: prefix + turn.slice(1),
      [stablePrefix]: prefix.length,
    },
    resolve: (response: string) =>
      response.replace(
        /@[0-9a-f]{8}(?![0-9a-f])/g,
        (short) => ids.get(short) ?? short,
      ),
  };
}
