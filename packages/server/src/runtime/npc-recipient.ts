import type { z } from "zod";

type Schema = z.core.JSONSchema.JSONSchema;
type Operation = { name: string; description: string; parameters: Schema };
type Turn = {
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
  const other = ["recall"];
  const availableOperations = operations
    .map((op) => {
      const field = fields[op.name];
      if (!field) {
        other.push(op.name);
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
      const args = Object.fromEntries(
        Object.entries(props).map(([key, schema]): [string, Schema] => {
          // 通常の操作検証は値の範囲と形式を引き続き照合する。
          if (typeof schema !== "object" || !schema.type)
            throw new Error(`操作引数の型がありません: ${op.name}.${key}`);
          const basic: Schema = schema.enum
            ? { type: schema.type, enum: schema.enum }
            : { type: schema.type };
          return [
            key,
            required.includes(key)
              ? basic
              : { anyOf: [basic, { type: "null" }] },
          ];
        }),
      );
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
          args: Object.keys(args),
        });
      };
      if (speaking) {
        bind("communicate:continue", "発言して手番を続ける", {
          endOnSuccess: false,
        });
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
      if (choices.length)
        branches.push(
          object({
            choice: strings(choices.map((c) => c.choice)),
            args: object(args),
          }),
        );
      return {
        name: op.name,
        description: op.description,
        choices,
        parameters: {
          ...op.parameters,
          properties: props,
          required: required.filter((k) => k in props),
        },
      };
    })
    .filter((op) => !("choices" in op) || op.choices.length > 0);
  branches.push(
    object({ choice: strings(other), argsJson: { type: "string" } }),
  );
  const schema = object({
    decision: { anyOf: branches },
    workJson: { anyOf: [{ type: "string" }, { type: "null" }] },
  });
  return {
    schema,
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
    decode(raw: string) {
      const { decision, workJson } = JSON.parse(raw);
      const binding = bindings.get(decision.choice);
      const args = binding ? decision.args : JSON.parse(decision.argsJson);
      if (!binding && !other.includes(decision.choice))
        throw new Error("提示した操作を選んでください");
      if (binding && Object.keys(args).some((k) => !binding.args.includes(k)))
        throw new Error("選択肢以外の引数を指定できません");
      if (decision.choice === "recall") return JSON.stringify({ recall: args });
      return JSON.stringify({
        operation: binding?.operation ?? decision.choice,
        args: binding
          ? {
              ...Object.fromEntries(
                Object.entries(args).filter(([, v]) => v !== null),
              ),
              ...binding.fixed,
            }
          : args,
        ...(workJson != null && { work: JSON.parse(workJson) }),
      });
    },
  };
}
