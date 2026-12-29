import { createHash } from "node:crypto";
import {
  PlayerPlayCommand,
  requiredTemplate,
  type PlaySelection,
  type SelectionPreview,
} from "@gestaloka/contracts";
import { z } from "zod";
import { AccessError } from "../http/access-error.js";
import { canonical } from "../llm/prompt.js";
import { materialLimit, packetLimit } from "../llm/selection.js";
import {
  choiceAction,
  easedState,
  type ChoiceFacts,
  type ChoiceOption,
  type PickChoice,
  type Proposal,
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
  // 一時的に照合できない実演。選択に残し、読めるまで見積もりを完了させない。
  pending: ReadonlySet<string> = new Set(),
) {
  const fields: SelectionPreview["fields"] = [];
  const unmet = new Map<string, string>();
  const pick: PickChoice = (slot, label, rows, optional = false, none) => {
    if (none) unmet.set(slot, none);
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
  // 文章を受け取るのは提案の欄だけ。候補の文も提案であり、根拠・現物IDではない。
  const { template, picks } = input;
  const law = facts.laws.find((entry) => entry.id === picks.law)?.law;
  const custom =
    template === "craft"
      ? picks.product === "compose"
      : !["direct", "observe"].includes(template) &&
        !(
          template === "consume" &&
          (!picks.item ||
            [...facts.items, ...(facts.localItems ?? [])].some(
              (i) => i.id === picks.item && i.use,
            ))
        ) &&
        pick(
          "design",
          "今回の提案",
          [{ id: "compose", label: "記録を組み合わせて新しい内容を提案する" }],
          true,
        );
  let proposal: Proposal | undefined;
  if (custom) {
    const named = ["craft", "learn", "appear", "rename", "explore"].includes(
      template,
    );
    const sources = [
      ...(facts.references ?? []),
      ...(law ? [{ label: law.name, detail: law.outcome }] : []),
    ];
    const records = [...sources, ...facts.skills];
    const text = (
      slot: string,
      label: string,
      values: string[],
      optional = false,
    ) => {
      const options = [
        ...new Set(values.map((s) => s.trim()).filter(Boolean)),
      ].map((label) => ({ id: label, label }));
      fields.push({ slot, label, optional, input: "text", options });
      return picks[slot]?.trim() ?? "";
    };
    let title = "";
    if (named) {
      const words = new Intl.Segmenter("ja", { granularity: "word" });
      const terms = [
        ...new Set(
          [
            ...facts.items.map((r) => r.label),
            ...facts.skills.map((r) => r.label),
            ...sources.map((r) => r.detail ?? r.label),
          ].flatMap((value) => [
            value,
            ...Array.from(words.segment(value))
              .filter((w) => w.isWordLike)
              .map((w) => w.segment),
          ]),
        ),
      ];
      const prefix = pick(
        "prefix",
        "名称の前に付ける語",
        terms.map((label) => ({ id: digest(label), label })),
        true,
      );
      const join =
        prefix &&
        pick(
          "join",
          "語のつなぎ方",
          [{ id: "of", label: "「の」でつなぐ" }],
          true,
        );
      title =
        (prefix?.label ?? "") +
        (join ? "の" : "") +
        text("title", prefix ? "名称の後半" : "新しい名称", terms);
    }
    // 状態の変化では、試みる方法と残る状態を別の欄で受け取る。
    const changing = ["state", "treat", "replace"].includes(template);
    const treat = template === "treat";
    const other = !!picks.target && picks.target !== facts.actor;
    const ended = (other ? facts.targetStates : facts.states)?.find(
      (s) => s.id === picks.state,
    );
    const property =
      template === "rename"
        ? ""
        : text(
            "property",
            [
              "travel",
              "seize",
              "remove-place-item",
              "end",
              "increase-count",
              "consume",
              "attach",
              "law",
            ].includes(template)
              ? "試みる方法（対象・数量・効果は変更しない）"
              : changing
                ? "成功後に残る状態（どう試みるかは method に書く）" +
                  (treat ? "。書かなければ、選んだ状態を終えるだけ" : "")
                : "提案する性質・効果や行動の内容",
            [
              ...(ended && !treat ? [easedState(ended.label, other)] : []),
              ...records.map((r) => r.detail ?? r.label),
            ],
            treat,
          );
    const method = changing
      ? text("method", "試みる方法（状態としては残らない）", [], true)
      : "";
    const requires =
      template === "explore"
        ? text(
            "requires",
            "通るのに要る手段（例: 空を飛べること。だれでも通れる道なら書かない）",
            [],
            true,
          )
        : "";
    proposal = {
      title,
      property,
      ...(method && { method }),
      ...(requires && { requires }),
    };
  }
  const generated = input.direct ?? choiceAction(facts, pick, proposal);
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
  const selected = input.evidence.flatMap((id, i) => {
    if (input.evidence.indexOf(id) !== i)
      throw new AccessError(
        400,
        "EVIDENCE_DUPLICATE",
        `根拠 ${id} が重複しています。`,
      );
    const entry = evidence.find((e) => e.id === id);
    if (!entry && pending.has(id)) return [];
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
  const first =
    template === "consume"
      ? "item"
      : template === "craft"
        ? "product"
        : undefined;
  if (first)
    fields.sort((a, b) => Number(b.slot === first) - Number(a.slot === first));
  const missing = fields.find(
    (field) => !field.optional && !input.picks[field.slot],
  );
  if (!generated || missing) {
    preview.summary = missing?.input
      ? `「${missing.label}」を --pick ${missing.slot}=内容 で指定してください。候補の文章も使えます。`
      : missing?.options.length
        ? `「${missing.label}」を --pick ${missing.slot}=候補ID で選んでください。`
        : `「${missing?.label ?? input.template}」に使える候補がありません。${unmet.get(missing?.slot ?? "") ?? "使用可能な品、現在地、同席者を確認してください。"}`;
    return { preview, selected, mandatory: [...mandatory] };
  }
  if (input.evidence.some((id) => pending.has(id))) {
    preview.summary =
      "選んだ実演を一時的に読み込めないため、見積もりを完了できません。選択はそのままです。時間をおいて読み直すか、その実演を外してください。";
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
        f.input
          ? picks[f.slot]
            ? [f.label + "「" + picks[f.slot] + "」"]
            : []
          : f.options
              .filter((x) => input.picks[f.slot] === x.id)
              .map((x) => f.label + "「" + x.label + "」"),
      )
      .join("、") || command.command;
  if (proposal?.title) preview.summary += "。提案名「" + proposal.title + "」";
  return { preview, selected, command, mandatory: [...mandatory], proposal };
}

// NPCが挙げた値を候補のIDか名前に照合し、選択式と同じ申請を組み立てる。
// 今回の対象に要らない項目は使わず、候補にない値は候補を示して選び直させる。
export function chosenCommand(
  facts: ChoiceFacts,
  wanted: Record<string, string | undefined>,
) {
  const picks: Record<string, string> = {};
  for (;;) {
    const { requestId, template } = facts;
    const { command, preview } = choices(
      { requestId, template, picks, evidence: [] },
      facts,
      [],
    );
    const field = preview.fields.find(
      ({ slot, optional }) => !picks[slot] && (wanted[slot] || !optional),
    );
    if (!field && command) return command;
    const value = field && wanted[field.slot];
    const option = field?.options.find(
      ({ id, label }) =>
        value &&
        (id === value || [value, `「${value}」を使う`].includes(label)),
    );
    if (!field || !option)
      throw new z.ZodError([
        {
          code: "custom",
          path: ["args", field?.slot ?? "item"],
          // 現在地は品の後に並ぶので、件数を絞るときは末尾を残す。
          message: `${field?.label ?? template}は次から選んでください。${field?.options
            .slice(-20)
            .map(({ id, label }) => `${id}（${label}）`)
            .join("、")}`,
        },
      ]);
    picks[field.slot] = option.id;
  }
}
