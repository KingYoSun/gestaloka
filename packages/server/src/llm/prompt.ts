import type { ChatMessage } from "./client.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };
// The original bytes remain in sourceMessages; only the provider input uses references.
export function compact(
  value: Json,
  indices = new Map<string, string>(),
  used = new Set<string>(),
): Json {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const record = (v: Json): v is Schema =>
    !!v &&
    !Array.isArray(v) &&
    typeof v === "object" &&
    "id" in v &&
    "kind" in v &&
    ("source" in v ||
      ["existence", "script", "event"].includes(String(v.kind)));
  const visit = (v: Json) => {
    const key = JSON.stringify(v);
    if (record(v)) {
      if (seen.has(key) || indices.has(key)) return;
      seen.add(key);
    }
    if (typeof v === "string" && key.length >= 80)
      counts.set(key, (counts.get(key) ?? 0) + 1);
    if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === "object") Object.values(v).forEach(visit);
  };
  visit(value);
  const values: Record<string, Json> = {};
  let referenced = false;
  const children = (v: Json): Json =>
    Array.isArray(v)
      ? v.map(encode)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)]))
        : v;
  const encode = (v: Json): Json => {
    const key = JSON.stringify(v);
    if (!record(v) && !indices.has(key) && (counts.get(key) ?? 0) < 2)
      return children(v);
    referenced = true;
    let index = indices.get(key);
    if (index === undefined) {
      const id = record(v) ? String(v.id) : undefined;
      index = id
        ? used.has(id)
          ? `${id}@${indices.size}`
          : id
        : `text:${indices.size}`;
      if (id) used.add(id);
      indices.set(key, index);
      values[index] = null;
      values[index] = children(v);
    }
    return { $ref: index };
  };
  const context = children(value);
  const packed = { values, context };
  return referenced ? packed : value;
}

// Bind identity keys already required by the caller; Zod retains the other checks.
export function outputSchema(
  schema: Record<string, unknown>,
  keys?: string[],
  textMinimums = false,
): Schema {
  const convert = (s: Schema): Schema => {
    if (
      keys &&
      s.type === "object" &&
      s.additionalProperties &&
      typeof s.additionalProperties === "object" &&
      (s.propertyNames as Schema | undefined)?.format === "uuid"
    )
      return {
        type: "object",
        properties: Object.fromEntries(
          keys.map((id) => [id, convert(s.additionalProperties as Schema)]),
        ),
        required: keys,
        additionalProperties: false,
      };
    const converted = Object.fromEntries(
      Object.entries(s).flatMap<[string, Json]>(([key, value]) => {
        if (
          [
            "$schema",
            "minimum",
            "maximum",
            "exclusiveMinimum",
            "exclusiveMaximum",
            "multipleOf",
            "maxLength",
            "maxItems",
            "propertyNames",
          ].includes(key)
        )
          return [];
        if (key === "minLength" && !textMinimums) return [];
        if (key === "pattern" && s.format === "uuid") return [];
        if (key === "minItems" && Number(value) > 1) return [[key, 1]];
        if (["properties", "$defs", "definitions"].includes(key))
          return [
            [
              key,
              Object.fromEntries(
                Object.entries(value as Schema).map(([k, v]) => [
                  k,
                  convert(v as Schema),
                ]),
              ),
            ],
          ];
        if (Array.isArray(value))
          return [
            [
              key === "oneOf" ? "anyOf" : key,
              value.map((v) =>
                v && typeof v === "object" ? convert(v as Schema) : v,
              ),
            ],
          ];
        return [
          [
            key,
            value && typeof value === "object"
              ? convert(value as Schema)
              : value,
          ],
        ];
      }),
    );
    if (converted.properties) {
      const properties = converted.properties as Schema;
      if (
        "aspect" in properties &&
        "origin" in properties &&
        "evidence" in properties
      ) {
        delete properties.evidence;
        converted.required = ((converted.required as string[]) ?? []).filter(
          (key) => key !== "evidence",
        );
      }
      const metadata = Object.keys(converted.properties).filter(
        (key) => key === "information" || key === "synopsisInformation",
      );
      if (metadata.length)
        converted.required = [
          ...new Set([
            ...((converted.required as string[]) ?? []),
            ...metadata,
          ]),
        ];
    }
    return converted;
  };
  return convert(schema as Schema);
}

export function parseOutput(content: string): unknown {
  let text = content
    .trim()
    .replace(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/, "$1");
  try {
    return JSON.parse(text);
  } catch (error) {
    // 閉じ括弧の数え違いだけを直す。全体を閉じたあとに項目が続けばその閉じ括弧を外し、
    // 閉じ括弧だけが残れば捨てる。ほかの文字が前後にある応答は直さない。
    for (;;) {
      let depth = 0,
        quoted = false,
        escaped = false,
        end = -1;
      for (let i = 0; i < text.length && end < 0; i++) {
        const character = text[i]!;
        if (quoted) {
          if (escaped) escaped = false;
          else if (character === "\\") escaped = true;
          else if (character === '"') quoted = false;
        } else if (character === '"') quoted = true;
        else if ("{[".includes(character)) depth++;
        else if ("}]".includes(character) && --depth === 0) end = i;
      }
      const rest = end < 0 ? "?" : text.slice(end + 1);
      if (/^\s*,/.test(rest)) text = text.slice(0, end) + rest;
      else if (/^[\s}\]]*$/.test(rest))
        return JSON.parse(text.slice(0, end + 1));
      else throw error;
    }
  }
}

/** Stateful across fragments; only JSON's four layout characters count. */
export function outsideJsonWhitespace() {
  let quoted = false,
    escaped = false;
  return (character: string) => {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else {
      if (character === '"') quoted = true;
      return " \t\r\n".includes(character);
    }
    return false;
  };
}

// Keep every string and token, including unfinished JSON; only collapse layout.
export function compactJsonWhitespace(content: string): string {
  const outside = outsideJsonWhitespace();
  let result = "";
  for (const character of content) {
    if (outside(character)) {
      if (!result.endsWith(" ")) result += " ";
    } else {
      result += character;
    }
  }
  return result;
}

// Strict endpoints require every property. Optional values use null for absence
// and {value: ...} for presence, preserving an explicitly supplied null.
export function strictOutput(schema: Schema) {
  const encode = (s: Schema): Schema => {
    const result = Object.fromEntries(
      Object.entries(s)
        .filter(([key]) => key !== "default")
        .map(([key, value]) => [
          key,
          key === "properties"
            ? Object.fromEntries(
                Object.entries(value as Schema).map(([name, child]) => [
                  name,
                  ((s.required as string[] | undefined) ?? []).includes(name)
                    ? encode(child as Schema)
                    : {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: { value: encode(child as Schema) },
                            required: ["value"],
                            additionalProperties: false,
                          },
                        ],
                      },
                ]),
              )
            : ["anyOf", "oneOf"].includes(key)
              ? (value as Schema[]).map(encode)
              : value && typeof value === "object" && !Array.isArray(value)
                ? encode(value as Schema)
                : value,
        ]),
    ) as Schema;
    if (s.properties) result.required = Object.keys(s.properties as Schema);
    return result;
  };
  const branches = (s: Schema): Schema[] =>
    s.anyOf ? (s.anyOf as Schema[]).flatMap(branches) : [s];
  const decode = (value: Json, s: Schema, path = "$response"): Json => {
    if (s.anyOf) {
      const branch = branches(s).find((candidate) =>
        candidate.type === "object"
          ? value !== null &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.keys(value).every(
              (key) => key in (candidate.properties as Schema),
            ) &&
            ((candidate.required as string[] | undefined) ?? []).every(
              (key) => key in value,
            ) &&
            Object.entries(candidate.properties as Schema).every(
              ([key, property]) =>
                !("const" in (property as Schema)) ||
                (!((candidate.required as string[] | undefined) ?? []).includes(
                  key,
                ) &&
                  (!Object.hasOwn(value, key) || value[key] === null)) ||
                (((candidate.required as string[] | undefined) ?? []).includes(
                  key,
                )
                  ? value[key]
                  : (value[key] as Schema | undefined)?.value) ===
                  (property as Schema).const,
            )
          : candidate.enum
            ? (candidate.enum as Json[]).includes(value)
            : candidate.type === "null"
              ? value === null
              : candidate.type === "array"
                ? Array.isArray(value)
                : candidate.type === "integer"
                  ? Number.isInteger(value)
                  : typeof value === candidate.type,
      );
      if (!branch) throw new Error(`構造化応答の分岐を確認できません: ${path}`);
      return decode(value, branch, path);
    }
    if (Array.isArray(value) && s.items)
      return value.map((item, index) =>
        decode(item, s.items as Schema, `${path}[${index}]`),
      );
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !s.properties
    )
      return value;
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        const child = (s.properties as Schema)[key] as Schema;
        if (!child)
          throw new Error(`構造化応答に未知の項目があります: ${path}.${key}`);
        if (((s.required as string[] | undefined) ?? []).includes(key))
          return [[key, decode(item, child, `${path}.${key}`)]];
        if (item === null) return [];
        if (
          typeof item !== "object" ||
          Array.isArray(item) ||
          !("value" in item)
        )
          throw new Error(`任意項目の値を確認できません: ${path}.${key}`);
        return [[key, decode(item.value, child, `${path}.${key}`)]];
      }),
    );
  };
  return {
    schema: {
      type: "object",
      properties: { response: encode(schema) },
      required: ["response"],
      additionalProperties: false,
    },
    decode: (value: unknown) =>
      decode((value as { response: Json }).response, schema),
  };
}

/** 呼び出しごとに変わらない、本文の先頭の文字数。その末尾を書込境界にする。 */
export const stablePrefix = Symbol.for("gestaloka.stablePrefix");
type PromptBlock = { type: "text"; text: string; cacheBoundary?: true };
type PromptMessage = {
  role: ChatMessage["role"];
  content: string | PromptBlock[];
};
export type PreparedPrompt = {
  system: PromptBlock[];
  messages: PromptMessage[];
  format: { type: "json_schema"; schema: Schema } | undefined;
};

export function preparePrompt(
  messages: ChatMessage[],
  structured = true,
  cacheOnly = false,
  graphReferences = true,
  textMinimums = false,
): PreparedPrompt {
  const parsed = messages.map((m) => {
    try {
      return m.role === "user" ? (JSON.parse(m.content) as Schema) : undefined;
    } catch {
      return undefined;
    }
  });
  const schema = parsed.findLast((v) => v?.responseSchema)?.responseSchema as
    Schema | undefined;
  if (!schema && !cacheOnly)
    return {
      system: messages
        .filter((m) => m.role === "system")
        .map((m) => ({
          type: "text" as const,
          text: m.content,
          cacheBoundary: true as const,
        })),
      messages: messages
        .filter((m) => m.role !== "system")
        .map((m) => {
          const stable = m[stablePrefix];
          return stable
            ? {
                role: m.role,
                content: [
                  {
                    type: "text" as const,
                    text: m.content.slice(0, stable),
                    cacheBoundary: true as const,
                  },
                  { type: "text" as const, text: m.content.slice(stable) },
                ],
              }
            : m;
        }),
      format: undefined,
    };
  const request = parsed.find((v) => v?.request)?.request as Schema | undefined;
  const keys = Array.isArray(request?.intentions)
    ? request.intentions.map((v) => String((v as Schema).actorId))
    : undefined;
  const table = new Map<string, string>();
  const used = new Set<string>();
  const graphInput =
    graphReferences && parsed.some((v) => v?.initialContext !== undefined);
  const prepared = messages.flatMap<PromptMessage>((m, i) => {
    if (m.role === "system") return [];
    const input = parsed[i];
    if (!input || Array.isArray(input) || typeof input !== "object") return [m];
    const {
      background,
      sceneHistory,
      observerId,
      interpretations,
      observations,
      initialContext,
      controlledActorIds,
      ...current
    } = input;
    if (graphReferences || structured || current.responseSchema !== schema)
      delete current.responseSchema;
    const parts: Json[] = [];
    if (initialContext !== undefined)
      parts.push({
        initialContext,
        ...(controlledActorIds === undefined ? {} : { controlledActorIds }),
      });
    else if (controlledActorIds !== undefined)
      current.controlledActorIds = controlledActorIds;
    if (background !== undefined) parts.push({ background });
    if (observerId !== undefined)
      parts.push({
        observerId,
        ...(interpretations === undefined ? {} : { interpretations }),
      });
    for (const [key, history] of [
      ["sceneHistory", sceneHistory],
      ["observations", observations],
    ] as const)
      if (Array.isArray(history)) {
        if (!history.length) parts.push({ [key]: [] });
        for (const event of history) parts.push({ [key]: [event] });
      }
    const stable = parts.length;
    if (interpretations !== undefined && observerId === undefined)
      current.interpretations = interpretations;
    if (Object.keys(current).length) parts.push(current);
    const definitions: { value: Schema; stable: boolean }[] = [];
    const fields = new Map<string, { value: Json; stable: boolean }>();
    let framed = false;
    for (const [index, part] of parts.entries()) {
      const packed = graphInput
        ? (compact(part, table, used) as Schema)
        : (part as Schema);
      let context = packed;
      if ("values" in packed && "context" in packed) {
        framed = true;
        context = packed.context as Schema;
        if (Object.keys(packed.values as Schema).length)
          definitions.push({
            value: packed.values as Schema,
            stable: index < stable,
          });
      }
      for (const [key, value] of Object.entries(context)) {
        const previous = fields.get(key);
        fields.set(key, {
          value:
            previous && Array.isArray(previous.value) && Array.isArray(value)
              ? [...previous.value, ...value]
              : value,
          stable: index < stable,
        });
      }
    }
    const content: PromptBlock[] = [];
    const append = (text: string) => content.push({ type: "text", text });
    const mark = () => {
      if (content.length) content[content.length - 1]!.cacheBoundary = true;
    };
    if (framed) {
      append('{"records":{');
      const lastStable = definitions.map((d) => d.stable).lastIndexOf(true);
      definitions.forEach((definition, index) => {
        append(
          (index ? "," : "") + JSON.stringify(definition.value).slice(1, -1),
        );
        if (index === lastStable) mark();
      });
      append("},");
    } else append("{");
    const entries = [...fields.entries()],
      lastStable = entries.map(([, field]) => field.stable).lastIndexOf(true);
    entries.forEach(([key, field], index) => {
      const prefix = (index ? "," : "") + JSON.stringify(key) + ":";
      const value = field.value;
      if (
        ["sceneHistory", "observations"].includes(key) &&
        Array.isArray(value)
      ) {
        append(prefix + "[");
        value.forEach((event, item) =>
          append((item ? "," : "") + JSON.stringify(event)),
        );
        if (field.stable && (index === 0 || index === lastStable)) mark();
        append("]");
      } else {
        append(prefix + JSON.stringify(value));
        if (field.stable && (index === 0 || index === lastStable)) mark();
      }
    });
    append("}");
    return [{ role: m.role, content }];
  });
  const system =
    messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n") +
    (table.size
      ? '\nrecordsは同じ要求内で追記するノード・関係・文章の共有表です。{"$ref":キー}はrecordsの同じキーへ展開して読みます。'
      : "");

  return {
    system: [
      {
        type: "text" as const,
        text:
          system +
          (!structured && schema && graphReferences
            ? "\nresponseSchema=" +
              JSON.stringify(outputSchema(schema, keys, textMinimums))
            : ""),
        cacheBoundary: true as const,
      },
    ],
    messages: prepared,
    format:
      structured && schema
        ? {
            type: "json_schema",
            schema: outputSchema(schema, keys, textMinimums),
          }
        : undefined,
  };
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
