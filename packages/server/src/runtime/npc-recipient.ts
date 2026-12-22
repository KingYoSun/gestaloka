import type { z } from "zod";

type Schema = z.core.JSONSchema.JSONSchema;
type Operation = { name: string; description: string; parameters: Schema };
type Turn = {
  replyOnly?: boolean;
  availableOperations?: Operation[];
  normalPassTo?: string;
  status?: { characters?: { actorId: string; name: string }[] };
  tasks?: {
    names?: { id: string; name: string }[];
    selected?: { counterpartId?: string };
  };
  customerStatements?: { customerId: string }[];
};
const fields: Record<string, string> = {
  communicate: "passTurnTo",
  hand_over: "to",
  tell: "to",
  offer_exchange: "buyerId",
  buy_exchange: "sellerId",
  oppose_person: "targetId",
};
const object = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const strings = (values: string[]): Schema => ({
  type: "string",
  enum: values,
});

// 操作定義にある候補から、モデルに提示する選択肢、生成文法、UUIDへの復元表を同時に作る。
export function recipientDecisions(turn: Turn) {
  const operations = turn.availableOperations;
  if (!operations) return;
  const people = new Map<string, string>();
  const names = new Map(turn.tasks?.names?.map((p) => [p.id, p.name]));
  for (const p of turn.status?.characters ?? []) names.set(p.actorId, p.name);
  const bindings = new Map<
    string,
    { operation: string; fixed: Record<string, unknown>; args: string[] }
  >();
  const branches: Schema[] = [];
  const jsonChoices = turn.replyOnly ? [] : ["recall"];
  const availableOperations = operations
    .map((op) => {
      const field = fields[op.name];
      if (!field) {
        jsonChoices.push(op.name);
        return op;
      }
      const props = { ...op.parameters.properties };
      const recipient = props[field];
      const ids =
        typeof recipient === "object"
          ? (recipient.enum ?? [recipient.const]).filter(
              (id): id is string => typeof id === "string",
            )
          : [];
      delete props[field];
      const speaking = op.name === "communicate";
      if (speaking) delete props.endOnSuccess;
      const required = op.parameters.required ?? [];
      // 配列やオブジェクトは型名だけでは厳格な出力文法にならない。
      // 宛先は同じ選択肢に固定し、残りの引数をまとめて通常の操作検証に渡す。
      const args: Record<string, Schema> = {};
      let argsJson = false;
      for (const [key, schema] of Object.entries(props)) {
        if (
          typeof schema !== "object" ||
          typeof schema.type !== "string" ||
          schema.type === "array" ||
          schema.type === "object"
        ) {
          argsJson = true;
          break;
        }
        const basic: Schema = schema.enum
          ? { type: schema.type, enum: schema.enum }
          : { type: schema.type };
        args[key] = required.includes(key)
          ? basic
          : { anyOf: [basic, { type: "null" }] };
      }
      const choices: { choice: string; meaning: string }[] = [];
      const bind = (
        choice: string,
        meaning: string,
        fixed: Record<string, unknown>,
      ) => {
        choices.push({ choice, meaning });
        bindings.set(choice, {
          operation: op.name,
          fixed,
          args: Object.keys(props),
        });
      };
      if (speaking) {
        if (!turn.replyOnly)
          bind(
            "communicate:continue",
            "発言に続けて、同じ手番で行う別の操作を決めている",
            { endOnSuccess: false },
          );
        bind("communicate:next", "発言して通常順に進む", {
          endOnSuccess: true,
        });
      }
      for (const id of ids) {
        if (speaking && id === turn.normalPassTo) continue;
        const ref = people.get(id) ?? `p${people.size + 1}`;
        people.set(id, ref);
        bind(
          !speaking && ids.length === 1 ? op.name : `${op.name}:${ref}`,
          speaking ? `${ref}に手番を渡す` : `${ref}を相手にする`,
          { [field]: id, ...(speaking && { endOnSuccess: true }) },
        );
      }
      const values = choices.map((c) => c.choice);
      if (argsJson) jsonChoices.push(...values);
      else if (choices.length)
        branches.push(
          object({
            choice: strings(values),
            args: object(args),
          }),
        );
      return {
        name: op.name,
        description: op.description,
        choices,
        ...(argsJson && { argsJson: true }),
        parameters: {
          ...op.parameters,
          properties: props,
          required: required.filter((k) => k in props),
        },
      };
    })
    .filter((op) => !("choices" in op) || op.choices.length > 0);
  if (jsonChoices.length)
    branches.push(
      object({ choice: strings(jsonChoices), argsJson: { type: "string" } }),
    );
  const schema = object({
    decision: { anyOf: branches },
    workJson: turn.replyOnly
      ? { type: "null" }
      : { anyOf: [{ type: "string" }, { type: "null" }] },
  });
  return {
    schema,
    get replies() {
      return [...bindings]
        .filter(
          ([, b]) => b.operation === "communicate" && b.fixed.endOnSuccess,
        )
        .map(([name]) => name)
        .concat("pass_turn");
    },
    input: {
      availableOperations,
      recipients: [...people].map(([id, ref]) => ({
        ref,
        id,
        name: names.get(id),
        ...(turn.tasks?.selected?.counterpartId === id && {
          taskCounterpart: true,
        }),
        ...(turn.customerStatements?.some((s) => s.customerId === id) && {
          customer: true,
        }),
      })),
    },
    decode(raw: string, allowed?: string[]) {
      const { decision, workJson } = JSON.parse(raw);
      if (allowed && (!allowed.includes(decision.choice) || workJson !== null))
        throw new Error(
          "発言か手番渡しだけを選び、workJsonはnullにしてください",
        );
      const binding = bindings.get(decision.choice);
      const json = jsonChoices.includes(decision.choice);
      if (!binding && !json) throw new Error("提示した操作を選んでください");
      const args = json ? JSON.parse(decision.argsJson) : decision.args;
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("操作の引数はオブジェクトで指定してください");
      if (binding && Object.keys(args).some((k) => !binding.args.includes(k)))
        throw new Error("選択肢以外の引数を指定できません");
      if (decision.choice === "recall") return JSON.stringify({ recall: args });
      return JSON.stringify({
        operation: binding?.operation ?? decision.choice,
        args: binding
          ? {
              ...(json
                ? args
                : Object.fromEntries(
                    Object.entries(args).filter(([, v]) => v !== null),
                  )),
              ...binding.fixed,
            }
          : args,
        ...(workJson != null && { work: JSON.parse(workJson) }),
      });
    },
  };
}
