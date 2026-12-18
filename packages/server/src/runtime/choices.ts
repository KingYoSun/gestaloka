import { createHash } from "node:crypto";
import {
  PlayerPlayCommand,
  requiredTemplate,
  type PlaySelection,
  type SelectionPreview,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { canonical } from "../llm/prompt.js";
import { materialLimit, packetLimit } from "../llm/selection.js";
import {
  choiceAction,
  type ChoiceFacts,
  type ChoiceOption,
  type PickChoice,
} from "./choice-actions.js";

export const digest = (v: unknown) =>
  createHash("sha256").update(canonical(v)).digest("hex");
export function evidenceRows(
  facts: Pick<ChoiceFacts, "items" | "skills" | "states">,
  experience: ChoiceOption[],
  records: ChoiceOption[],
) {
  const entries = <K extends string>(kind: K, rows: ChoiceOption[]) =>
    rows.map(({ id, label, detail }) => ({
      kind,
      id,
      label,
      ...(detail && { detail }),
    }));
  return [
    ...entries("skill", facts.skills),
    ...entries("item", facts.items),
    ...entries("state", facts.states),
    ...entries("experience", experience),
    ...entries("record", records),
  ];
}

export function choices(
  input: PlaySelection,
  facts: ChoiceFacts,
  experience: ChoiceOption[],
  records: ChoiceOption[] = [],
) {
  const fields: SelectionPreview["fields"] = [];
  const pick: PickChoice = (slot, label, rows, optional = false) => {
    const options = rows.map(({ id, label, detail }) => ({
      id,
      label,
      ...(detail && { detail }),
    }));
    fields.push({ slot, label, options, optional });
    const id = input.picks[slot];
    if (!id) return;
    const found = rows.find((x) => x.id === id);
    if (!found)
      throw new AccessError(
        409,
        "CHOICE_CHANGED",
        `${label}（${slot}）に ${id} はありません。現在の候補から選び直してください。`,
      );
    return found;
  };
  if (
    input.direct &&
    (input.template !== "direct" ||
      input.requestId !== input.direct.requestId ||
      requiredTemplate(input.direct) !== "direct")
  )
    throw new AccessError(
      400,
      "CHOICE_REQUIRED",
      "この操作のテンプレートから選んでください。",
    );
  const generated = input.direct ?? choiceAction(facts, pick);
  const law = facts.laws.find((entry) => entry.id === input.picks.law)?.law;
  if (law?.requireSkill)
    pick("lawSkill", "法則の条件を満たす技能", facts.skills);
  if (law?.requireMaterial)
    pick(
      "lawMaterial",
      "法則に必要な手持ちの材料",
      facts.items.filter((i) => i.count > (i.reserved ?? 0)),
    );
  if (!generated && !fields.length)
    throw new AccessError(
      409,
      "CHOICE_UNAVAILABLE",
      `${input.template} の候補がありません。場所と使用できる記録を確認してください。`,
    );
  const unexpected = Object.keys(input.picks).filter(
    (k) => !fields.some((f) => f.slot === k),
  );
  if (unexpected.length)
    throw new AccessError(
      400,
      "CHOICE_CONFLICT",
      `この選択と併用できない指定があります。外す項目は ${unexpected.join("、")} です。`,
    );
  const evidence = evidenceRows(facts, experience, records);
  const selected = input.evidence.map((id, i) => {
    if (input.evidence.indexOf(id) !== i)
      throw new AccessError(
        400,
        "EVIDENCE_DUPLICATE",
        `根拠 ${id} が重複しています。`,
      );
    const entry = evidence.find((e) => e.id === id);
    if (!entry)
      throw new AccessError(
        409,
        "EVIDENCE_UNAVAILABLE",
        `根拠 ${id} は現在使える候補にありません。候補を取得し直してください。`,
      );
    return entry;
  });
  // 材料などはそれを手段として選択した時点で明示済み。観察対象・完成品は除く。
  const mandatory = new Set<string>();
  for (const [slot, id] of Object.entries(input.picks)) {
    if (!(
      /^(lawSkill|lawMaterial|skill|means|tool|material[0-9]*)$/.test(slot) ||
      (input.template === "learn" && slot === "subject") ||
      (input.template === "state" && slot === "effect")
    ))
      continue;
    const row = evidence.find((e) => e.id === id);
    if (row) mandatory.add(id);
    if (row && !selected.includes(row)) selected.push(row);
  }
  // 任意の根拠は集合。材料の消費順や段階の順序は申請のまま残す。
  selected.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
  const preview: SelectionPreview = {
    fields,
    evidence,
    ready: false,
    usedBytes: 0,
    limitBytes: packetLimit,
    materialBytes: 0,
    materialLimitBytes: materialLimit,
  };
  if (input.template === "craft")
    fields.sort(
      (a, b) => Number(b.slot === "product") - Number(a.slot === "product"),
    );
  const missing = fields.find(
    (field) => !field.optional && !input.picks[field.slot],
  );
  if (!generated || missing) {
    preview.summary = missing?.options.length
      ? `「${missing.label}」を --pick ${missing.slot}=候補ID で選んでください。`
      : `「${missing?.label ?? input.template}」に使える候補がありません。使用可能な品、現在地、同席者を確認してください。`;
    return { preview, selected, mandatory: [...mandatory] };
  }
  const parsed = PlayerPlayCommand.safeParse(generated);
  if (!parsed.success)
    throw new AccessError(
      409,
      "CHOICE_CONFLICT",
      parsed.error.issues
        .map((i) => i.path.join(".") + " " + i.message)
        .join("、"),
    );
  const command = parsed.data;
  preview.summary =
    fields
      .flatMap((f) =>
        f.options
          .filter((x) => input.picks[f.slot] === x.id)
          .map((x) => f.label + "「" + x.label + "」"),
      )
      .join("、") || command.command;
  return { preview, selected, command, mandatory: [...mandatory] };
}
