import { useState, type ChangeEvent } from "react";
import { z } from "zod";
import {
  PlayerPlayCommand,
  experienceGuide,
  requiredTemplate,
  type PlaySelection,
  type SelectionPreview,
  type EvidenceOption,
  type ChooseCommand,
  WorldApplication,
  applicationSp,
  playQuote,
  type BelongingOp,
  type PlayQuote,
  type PlayerCharacter,
} from "@gestaloka/contracts";
import type { paths } from "@gestaloka/contracts/http";
import {
  BookBookmark,
  BookForms,
  bookKinds as kinds,
  useBookEdit,
} from "./BookEdit.js";
import { $api, ApiFailure } from "./api.js";
import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import { Textarea } from "./components/ui/textarea.js";
import {
  foundCount,
  MissingExperiences,
  Notice,
  Problem,
} from "./presentation.js";
import { itemText, type PlayScreen } from "./play-panels.js";

const CommandObject = z.record(z.string(), z.unknown());
const Action = z.object({ message: z.string() });

type Command = z.infer<typeof PlayerPlayCommand>;
export const templates = {
  craft: "品を作る・買う・取り分ける",
  consume: "品や現在地のものを使う",
  "increase-count": "個数を増やす",
  attach: "身に付ける",
  learn: "技能を習得・発展させる",
  state: "状態を付ける",
  treat: "手当てする",
  replace: "状態を置き換える",
  end: "状態を終える",
  oppose: "対抗する",
  seize: "品を奪う",
  demand: "条件を求める",
  travel: "道を選んで移動する",
  explore: "新しい場所を探す",
  observe: "対象を観察する",
  appear: "その場の相手を探す",
  "npc-action": "個体の行動を申請する",
  "promote-npc": "昇格を申請する",
  "companion-request": "同行を頼む",
  rename: "名前を変える",
  clarify: "説明を訂正する",
  "remove-place-item": "現地の品を取り除く",
  law: "法則で変化を起こす",
  "draw-configure": "抽選器を設定する",
};

function parseCommand(draft: string, requestId: string): Command {
  const input = CommandObject.parse(JSON.parse(draft));
  const action = WorldApplication.safeParse(input.action);
  return PlayerPlayCommand.parse({
    ...input,
    ...(input.command === "apply" && action.success
      ? { expectedSp: applicationSp(action.data) }
      : {}),
    requestId,
  });
}

const chargeConditions: Record<PlayQuote["chargeWhen"], string> = {
  never: "",
  "new-roll": "新しい出目を保存したときに消費します。",
  "review-saved": "審査結果を保存したときに消費します。",
  "draw-saved": "抽選結果を保存したときに消費します。",
};

type Choice = { id: string; label: string };
type Research = NonNullable<PlaySelection["research"]>;
type Selection = {
  screen: z.infer<typeof PlayScreen>;
  characters: z.infer<typeof PlayerCharacter>[];
  canAct: boolean;
};

function TargetSelect({
  name,
  label,
  choices,
}: {
  name: string;
  label: string;
  choices: Choice[];
}) {
  return (
    <label className="grid min-w-0 flex-1 gap-1">
      {label}
      <select name={name} defaultValue="" required>
        <option value="">選択してください</option>
        {choices.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Usage({
  label,
  used,
  limit,
}: {
  label: string;
  used: number;
  limit: number;
}) {
  const left = limit - used;
  return (
    <div className="grid gap-1 text-sm">
      <span>
        {label} {used.toLocaleString()}/{limit.toLocaleString()} B（
        {left >= 0 ? "残り" : "超過"} {Math.abs(left).toLocaleString()} B）
      </span>
      <progress
        aria-label={label + "の使用量"}
        value={Math.min(used, limit)}
        max={limit}
        className="h-2 w-full appearance-none rounded-full accent-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
      />
    </div>
  );
}

function EvidencePicker({
  request,
  panel,
  loading,
  invalid,
  change,
  editor,
}: {
  request: PlaySelection;
  panel: SelectionPreview | undefined;
  loading: boolean;
  // 使えなくなったと確定した根拠。
  invalid: string[];
  change: (ids: string[], research?: Research) => void;
  editor: ReturnType<typeof useBookEdit>;
}) {
  // gap は、開いたページより前で実演の取得が終わっていないこと。続きには、その実演は出ない。
  type Page = {
    filter?: Research | undefined;
    origin?: string | undefined;
    gap: boolean;
  };
  const [trail, setTrail] = useState<Page[]>([]);
  const { research, evidence } = request;
  const feedback = editor.feedback;
  const origin = trail.at(-1)?.origin;
  // 一覧を読めない間も、選んだ根拠の名前と件数を示し、1件ずつ外せるようにする。
  const [picked, setPicked] = useState(new Map<string, EvidenceOption>());
  const rows = panel?.evidence ?? [];
  // 実演以外の種類に絞った一覧は、実演の取得が終わらなくてもそろっている。
  const listed = !research?.kind || research.kind === "experience";
  const unread = !!panel?.experienceState;
  const gap = !!research?.after && !!trail.at(-1)?.gap;
  const missing = listed && (unread || gap);
  // 絞り込みにかかわらず、選んだ実演を確かめられなければ申請へ進めない。
  const waiting =
    unread && evidence.some((id) => !rows.some((e) => e.id === id));
  const go = (next?: Research, label?: string) => {
    setTrail([
      ...trail,
      { filter: research, origin: label, gap: !!next?.after && missing },
    ]);
    change(evidence, next);
  };
  // 選択と絞り込みを残して、続きを開く前のページへ戻る。
  const restart = () => {
    let first = research;
    const kept = [...trail];
    while (first?.after && kept.length) first = kept.pop()!.filter;
    setTrail(kept);
    change(evidence, first);
  };
  const selected = (e: EvidenceOption) =>
    evidence.includes(e.id) || !!e.required;
  const chosen = [
    ...rows.filter(selected),
    ...evidence.flatMap((id) => {
      const known = !rows.some((e) => e.id === id) && picked.get(id);
      return known ? [known] : [];
    }),
  ];
  const editedSelection = chosen.some((e) => e.id === feedback.id);
  const available = rows.filter((e) => !selected(e));
  const categories = new Set(rows.flatMap((e) => e.category ?? []));
  const tags = new Set(rows.flatMap((e) => e.tags ?? []));
  const row = (e: EvidenceOption) => {
    const { id, label } = e;
    return (
      <article
        key={id}
        className="grid min-w-0 gap-1 rounded-lg border bg-background p-3 break-words has-checked:border-primary"
      >
        <div className="flex items-start gap-2">
          <label className="flex min-w-0 flex-1 items-start gap-2 font-medium">
            <input
              type="checkbox"
              aria-label={label}
              className="mt-1 size-4 shrink-0 accent-primary"
              checked={selected(e)}
              disabled={e.required}
              onChange={(event) => {
                setPicked(new Map(picked).set(id, e));
                change(
                  event.target.checked
                    ? [...evidence, id]
                    : evidence.filter((x) => x !== id),
                  research,
                );
              }}
            />
            <span className="min-w-0">
              {label}
              {e.required && <span className="muted">（必須）</span>}
              {invalid.includes(id) && (
                <span className="muted">（使えなくなった根拠）</span>
              )}
            </span>
          </label>
          <BookBookmark entry={e} editor={editor} />
        </div>
        <span className="muted text-sm">
          {[
            e.kind && kinds[e.kind],
            e.category,
            ...(e.tags ?? []).map((t) => "#" + t),
            e.reason,
          ]
            .filter(Boolean)
            .join(" ・ ")}
        </span>
        {e.detail && e.detail !== label && (
          <span className="whitespace-pre-wrap text-sm">{e.detail}</span>
        )}
        {e.cost && (
          <span className="text-sm whitespace-pre-line tabular-nums">
            {selected(e) ? "合計に含む" : "追加時の使用量"}
            {"\n"}資料 {e.cost.materialBytes.toLocaleString()} B・全体{" "}
            {e.cost.usedBytes.toLocaleString()} B
          </span>
        )}
        <Button
          type="button"
          className="justify-self-start"
          variant="outline"
          size="sm"
          onClick={() => go({ relatedTo: id }, label)}
        >
          関連を調べる
        </Button>
        <BookForms
          entry={e}
          editor={editor}
          categoryList="evidence-categories"
        />
      </article>
    );
  };
  return (
    <details className="min-w-0">
      <summary>BOOKから今回使う根拠を選ぶ（{chosen.length}件）</summary>
      <fieldset disabled={loading} className="mt-2 grid min-w-0 gap-2">
        <span className="muted text-sm">
          {experienceGuide}
          今回の行動に役立つ記録を選んでください。絞り込んでも選んだ根拠は残ります。材料や技能として選んだ記録は1回だけ数えます。
        </span>
        {chosen.length > 0 && (
          <section className="grid min-w-0 gap-1" aria-label="選択中の根拠">
            <h3 className="break-words">
              選択中（{chosen.length}件）{chosen.map((e) => e.label).join("、")}
            </h3>
            <div className="grid max-h-64 min-w-0 gap-2 overflow-y-auto has-[details[open]]:max-h-96">
              {chosen.map(row)}
            </div>
            {editedSelection && feedback.message}
          </section>
        )}
        {trail.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 break-words">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                const previous = trail.at(-1)!;
                setTrail(trail.slice(0, -1));
                change(evidence, previous.filter);
              }}
            >
              前の一覧へ戻る
            </Button>
            {origin && <span className="min-w-0">「{origin}」の関連</span>}
          </div>
        )}
        <form
          key={JSON.stringify(research)}
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const field = (k: string) =>
              String(form.get(k) ?? "").trim() || undefined;
            go(
              {
                query: field("query"),
                kind: field("kind") as Research["kind"],
                tag: field("tag"),
                category: field("category"),
                bookmarked: form.has("bookmarked") || undefined,
                relatedTo: research?.relatedTo,
              },
              origin,
            );
          }}
        >
          <Input
            type="search"
            name="query"
            aria-label="補足を検索"
            placeholder="補足を検索"
            defaultValue={research?.query}
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="min-w-32 flex-1"
              name="kind"
              aria-label="補足の種類"
              defaultValue={research?.kind}
            >
              <option value="">すべての種類</option>
              {Object.entries(kinds).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="bookmarked"
                defaultChecked={research?.bookmarked}
              />
              ブックマークのみ
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Input
              aria-label="カテゴリで絞り込む"
              list="evidence-categories"
              name="category"
              placeholder="カテゴリ"
              defaultValue={research?.category}
            />
            <Input
              aria-label="タグで絞り込む"
              list="evidence-tags"
              name="tag"
              placeholder="タグ"
              defaultValue={research?.tag}
            />
            <datalist id="evidence-categories">
              {[...categories].map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
            <datalist id="evidence-tags">
              {[...tags].map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="outline">
              検索する
            </Button>
            {research && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setTrail([]);
                  change(evidence);
                }}
              >
                絞り込みを解除
              </Button>
            )}
          </div>
        </form>
        {gap && listed ? (
          <MissingExperiences reload={restart} action="先頭から読み直す">
            前のページで実演の取得が完了しませんでした。取得できなかった実演は、続きのページには出ません。
          </MissingExperiences>
        ) : missing ? (
          <MissingExperiences reload={() => change(evidence, research)} />
        ) : (
          waiting && (
            <MissingExperiences reload={() => change(evidence, research)}>
              選んだ実演を確かめられませんでした。下の一覧に欠けはありません。
            </MissingExperiences>
          )
        )}
        {panel && (
          <>
            <h3>追加できる補足（{foundCount(available.length, missing)}）</h3>
            {available.length ? (
              <div className="grid max-h-96 min-w-0 gap-2 overflow-y-auto">
                {available.map(row)}
              </div>
            ) : (
              !missing && (
                <p role="status" className="muted text-sm">
                  該当する追加の補足がありません。
                </p>
              )
            )}
            {!editedSelection && feedback.message}
            {panel.nextEvidence && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  go({ ...research, after: panel.nextEvidence }, origin)
                }
              >
                次の候補を見る
              </Button>
            )}
          </>
        )}
      </fieldset>
    </details>
  );
}

export function PlayCommandEditor({
  worldId,
  actorId,
  disabled,
  selection,
  response,
  execute,
}: {
  worldId: string;
  actorId: string;
  disabled: boolean;
  selection: Selection | undefined;
  response: Record<string, unknown> | undefined;
  execute: (command: Command | ChooseCommand, expectedSp?: number) => void;
}) {
  const [draft, setDraft] = useState("");
  const [request, setRequest] = useState<PlaySelection>();
  const [editing, setEditing] = useState<{
    fields: SelectionPreview["fields"];
    picks: PlaySelection["picks"];
  }>();
  const choices = $api.useMutation("post", "/api/worlds/{id}/session/choices");
  const editEvidence = useBookEdit(worldId, actorId, () => {
    if (request)
      preview(
        request.template,
        request.picks,
        request.evidence,
        request.research,
        true,
      );
  });
  function preview(
    template: string,
    picks: Record<string, string> = {},
    evidence: string[] = [],
    research?: Research,
    saved = false,
  ) {
    choices.reset();
    if (template !== request?.template || !Object.keys(picks).length)
      setEditing(undefined);
    if (!saved) editEvidence.reset();
    if (!template) {
      setRequest(undefined);
      return;
    }
    const next = {
      template,
      picks,
      evidence,
      requestId: crypto.randomUUID(),
      ...(research && { research }),
    };
    setRequest(next);
    choices.mutate(
      {
        params: {
          path: { id: worldId },
          query: { actorId, experiences: "partial" },
        },
        body: next as paths["/api/worlds/{id}/session/choices"]["post"]["requestBody"]["content"]["application/json"],
      },
      { onSuccess: () => setEditing(undefined) },
    );
  }
  const current =
    choices.variables?.params.path.id === worldId &&
    choices.variables.params.query?.actorId === actorId &&
    choices.variables.body.requestId === request?.requestId;
  const panel = current ? choices.data : undefined;
  // 入力の見積もりが断られても、欄と下書きを残して修正できるようにする。
  const fields: SelectionPreview["fields"] | undefined =
    panel?.fields ?? (current && choices.error ? editing?.fields : undefined);
  const failure = current ? choices.error : null;
  // 一時的な失敗では選択を残す。使えなくなった根拠は、本人がその1件だけを外せるようにする。
  const retryable =
    !!failure && !(failure instanceof ApiFailure && failure.status < 500);
  const lost =
    failure instanceof ApiFailure && failure.code === "EVIDENCE_UNAVAILABLE"
      ? (request?.evidence.filter((id) => failure.message.includes(id)) ?? [])
      : [];
  const over =
    panel &&
    (panel.usedBytes > panel.limitBytes ||
      panel.materialBytes > panel.materialLimitBytes);
  const [error, setError] = useState<Error>();
  const quote = $api.useMutation("post", "/api/worlds/{id}/session/quote");
  const action = Action.safeParse(response?.action);
  const places = selection?.screen.neighbors ?? [];
  const items =
    selection?.screen.belongings?.items.flatMap((item) =>
      item.id ? [{ id: item.id, label: itemText(item) }] : [],
    ) ?? [];
  const recipientIds = new Set(
    selection?.screen.people
      .filter((person) => person.canReceive)
      .map((person) => person.actorId),
  );
  const recipients = (selection?.characters ?? [])
    .filter(({ actorId }) => recipientIds.has(actorId))
    .map(({ actorId, name }) => ({ id: actorId, label: name }));
  const cannotAct = disabled || !selection?.canAct;
  const holdings = selection?.screen.belongings;
  const capacity = holdings?.skillCapacity;
  const consumed = Object.keys(request?.picks ?? {}).filter((k) =>
    k.startsWith("consumeSkill"),
  ).length;
  const full =
    request?.template === "learn" &&
    capacity &&
    capacity.usedSlots >= capacity.limitSlots &&
    !consumed;
  let parsed: Command | undefined;
  try {
    parsed = parseCommand(draft, actorId);
  } catch {
    // 入力の途中は価格を表示しない。
  }
  const method = parsed && requiredTemplate(parsed);
  const useMenu = method && method !== "direct";
  const needsQuote = parsed?.command === "draw";
  const currentQuote =
    quote.variables?.params.path.id === worldId &&
    quote.variables.params.query?.actorId === actorId
      ? quote.data
      : undefined;
  const price = needsQuote ? currentQuote : parsed && playQuote(parsed);
  function update(text: string, operation: BelongingOp) {
    const action = WorldApplication.parse({
      type: "direct",
      text,
      operations: [operation],
    });
    execute(
      PlayerPlayCommand.parse({
        requestId: crypto.randomUUID(),
        command: "apply",
        action,
        expectedSp: applicationSp(action),
        dependencies: [],
      }),
    );
  }
  function edit(text: string) {
    setDraft(text);
    setError(undefined);
    quote.reset();
  }
  function example() {
    edit(
      JSON.stringify(
        {
          command: "apply",
          action: {
            type: "direct",
            text: "物品を預ける",
            operations: [
              {
                type: "move",
                item: "物品のUUID",
                from: actorId,
                to: "預け先のUUID",
                basis: "保管先に預ける",
              },
            ],
          },
          dependencies: [],
        },
        null,
        2,
      ),
    );
  }

  return (
    <details className="rounded-lg border bg-secondary p-4">
      <summary>プレイコマンド</summary>
      <fieldset
        className="mt-3 grid min-w-0 gap-3"
        disabled={disabled || editEvidence.isPending}
      >
        <label className="grid gap-1">
          判定を受ける操作
          <select
            value={request?.template ?? ""}
            onChange={(e) => preview(e.target.value)}
          >
            <option value="">操作を選択</option>
            {Object.entries(templates).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {request?.template === "craft" &&
          ["process", "buy"].includes(request.picks.method ?? "") && (
            <p className="muted text-sm">
              呼称と系列が同じ品は複数の束でも1種類と数えます。使う個数は束ごとに選んでください。
            </p>
          )}
        {request &&
          ["state", "treat", "replace"].includes(request.template) && (
            <p className="muted text-sm">
              自分で自分に付ける状態は予約を含めて12件まで、新しい本文は1件200字までです。今ある状態は上限を超えても残り、終了や置き換えを申請できます。
            </p>
          )}
        {choices.isPending && <p role="status">選べる内容を確認しています。</p>}
        {choices.error && (
          <>
            <Problem error={choices.error} />
            {request && (retryable || lost.length > 0) && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  preview(
                    request.template,
                    request.picks,
                    request.evidence.filter((id) => !lost.includes(id)),
                    request.research,
                  )
                }
              >
                {retryable
                  ? "選択を残して読み直す"
                  : "使えなくなった根拠だけを外す"}
              </Button>
            )}
            {!retryable && (
              <Button
                type="button"
                variant="outline"
                onClick={() => preview(request?.template ?? "")}
              >
                候補を取り直す
              </Button>
            )}
          </>
        )}
        {request && fields && (
          <>
            {fields.map(({ slot, label, options, optional, input }, index) => {
              if (input === "text") {
                const value = (editing?.picks ?? request.picks)[slot] ?? "";
                const change = (
                  event: ChangeEvent<
                    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
                  >,
                ) =>
                  setEditing({
                    fields,
                    picks: {
                      ...(editing?.picks ?? request.picks),
                      [slot]: event.target.value,
                    },
                  });
                const Control = slot === "property" ? Textarea : Input;
                return (
                  <div key={slot} className="grid min-w-0 gap-1">
                    <label className="grid min-w-0 gap-1">
                      {label}
                      <Control
                        aria-label={label}
                        value={value}
                        required={!optional}
                        onChange={change}
                      />
                    </label>
                    {options.length > 0 && (
                      <select
                        aria-label={label + "の候補"}
                        value={
                          options.find((o) => o.label === value)?.label ?? ""
                        }
                        onChange={change}
                      >
                        <option value="" disabled>
                          候補から選んで編集する
                        </option>
                        {options.map((o) => (
                          <option key={o.id} value={o.label}>
                            {o.label}
                            {o.detail ? " · " + o.detail : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              }
              const selected = options.find(
                (o) => o.id === request.picks[slot],
              );
              return (
                <div key={slot} className="grid min-w-0 gap-1">
                  <label className="grid min-w-0 gap-1">
                    {label}
                    <select
                      aria-label={label}
                      disabled={!!editing}
                      value={selected?.id ?? ""}
                      onChange={(e) => {
                        const picks: Record<string, string> = {};
                        for (const f of fields.slice(0, index)) {
                          const chosen = request.picks[f.slot];
                          if (chosen) picks[f.slot] = chosen;
                        }
                        if (e.target.value) picks[slot] = e.target.value;
                        preview(
                          request.template,
                          picks,
                          request.evidence,
                          request.research,
                        );
                      }}
                    >
                      <option value="">
                        {optional ? "選択しない" : "選択してください"}
                      </option>
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                          {o.detail ? " · " + o.detail : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selected?.detail && (
                    <p className="muted whitespace-pre-line break-words">
                      {selected.detail}
                    </p>
                  )}
                </div>
              );
            })}
            {editing && (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={fields.some(
                    (f) =>
                      f.input === "text" &&
                      !f.optional &&
                      !editing.picks[f.slot]?.trim(),
                  )}
                  onClick={() => {
                    const picks = { ...editing.picks };
                    for (const { slot, input } of fields) {
                      if (input !== "text") continue;
                      const text = picks[slot]?.trim();
                      if (text) picks[slot] = text;
                      else delete picks[slot];
                    }
                    preview(
                      request.template,
                      picks,
                      request.evidence,
                      request.research,
                    );
                  }}
                >
                  入力を反映して見積もりを更新
                </Button>
                {panel && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setEditing(undefined)}
                  >
                    編集前に戻す
                  </Button>
                )}
              </div>
            )}
            {request.template === "learn" && capacity && (
              <p aria-live="polite">
                成功後の使用枠 {capacity.usedSlots + 1 - consumed}/
                {capacity.limitSlots}
                {full && "。満枠のため、消費する元技能を選んでください。"}
              </p>
            )}
          </>
        )}
        {request && (
          <EvidencePicker
            key={worldId + actorId + request.template}
            request={request}
            panel={panel}
            loading={choices.isPending || !!editing}
            invalid={lost}
            editor={editEvidence}
            change={(evidence, research) =>
              preview(request.template, request.picks, evidence, research)
            }
          />
        )}
        {request && panel && (
          <>
            {editing ? (
              <p role="status" className="muted text-sm">
                入力した内容で見積もりを更新してから申請してください。
              </p>
            ) : (
              <div aria-live="polite" className="grid gap-1 break-words">
                {panel.summary && <p>{panel.summary}</p>}
                {(panel.ready || over) && (
                  <div className="grid gap-1">
                    <p className="muted text-sm">
                      申請の容量に含まれるのは選んだ項目と根拠だけです。世界の制約、行動制限、自分に不利な条件や相手の抵抗はサーバーが別に確認します。
                    </p>
                    <Usage
                      label="選んだ資料"
                      used={panel.materialBytes}
                      limit={panel.materialLimitBytes}
                    />
                    <Usage
                      label="申請全体"
                      used={panel.usedBytes}
                      limit={panel.limitBytes}
                    />
                  </div>
                )}
                {panel.notes?.map((note) => (
                  <p key={note} className="muted text-sm">
                    {note}
                  </p>
                ))}
                {over && (
                  <p role="alert">
                    申請全体または選んだ資料が上限を超えています。追加した根拠があれば減らしてください。申請していません。
                  </p>
                )}
                {panel.expectedSp !== undefined && (
                  <p>
                    最大 {panel.expectedSp} SP。
                    {panel.chargeWhen && chargeConditions[panel.chargeWhen]}
                    {panel.stateDuration?.message}
                  </p>
                )}
              </div>
            )}
            <Button
              type="button"
              disabled={
                cannotAct ||
                !!editing ||
                !panel.ready ||
                !panel.revision ||
                over ||
                !!full
              }
              onClick={() => {
                if (
                  cannotAct ||
                  editing ||
                  !panel.revision ||
                  !panel.ready ||
                  over ||
                  full
                )
                  return;
                const { template, requestId, picks, evidence } = request;
                execute(
                  {
                    command: "choose",
                    requestId,
                    template,
                    picks,
                    evidence,
                    revision: panel.revision,
                  },
                  panel.expectedSp,
                );
                setRequest(undefined);
                choices.reset();
                editEvidence.reset();
              }}
            >
              選択した内容で申請する
            </Button>
          </>
        )}
      </fieldset>
      {places.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const target = new FormData(form).get("place");
            const place = places.find(({ id }) => id === target);
            if (cannotAct || !place) return;
            update(`${place.label}へ移動する`, {
              type: "locate",
              subjectId: actorId,
              text: place.label,
              aboutIds: [place.id],
              directPlaceId: place.id,
            });
            form.reset();
          }}
        >
          <fieldset
            className="mt-3 flex min-w-0 flex-wrap items-end gap-3"
            disabled={cannotAct}
          >
            <TargetSelect name="place" label="移動先" choices={places} />
            <Button type="submit">移動する</Button>
          </fieldset>
        </form>
      )}
      {items.length > 0 && recipients.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const item = items.find(({ id }) => id === data.get("item"));
            const recipient = recipients.find(
              ({ id }) => id === data.get("recipient"),
            );
            if (cannotAct || !item || !recipient) return;
            update(`${item.label}を${recipient.label}に手渡す`, {
              type: "move",
              item: item.id,
              from: actorId,
              to: recipient.id,
              basis: "手渡し",
            });
            form.reset();
          }}
        >
          <fieldset
            className="mt-3 flex min-w-0 flex-wrap items-end gap-3"
            disabled={cannotAct}
          >
            <TargetSelect name="item" label="手渡す物品" choices={items} />
            <TargetSelect
              name="recipient"
              label="渡す相手"
              choices={recipients}
            />
            <Button type="submit">手渡す</Button>
          </fieldset>
        </form>
      )}
      <details className="mt-3">
        <summary>JSONでコマンドを実行</summary>
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              disabled ||
              useMenu ||
              quote.isPending ||
              (needsQuote && !price)
            )
              return;
            try {
              const command = parseCommand(draft, crypto.randomUUID());
              setError(undefined);
              execute(
                command.command === "draw" && price?.versionId
                  ? { ...command, versionId: price.versionId }
                  : command,
                command.command !== "apply" && (needsQuote || price?.expectedSp)
                  ? price?.expectedSp
                  : undefined,
              );
            } catch (error) {
              setError(
                error instanceof z.ZodError
                  ? new Error(z.prettifyError(error))
                  : new Error("JSONの構文を確認してください。"),
              );
            }
          }}
        >
          <p className="muted">
            判定を伴う操作は上の候補から選びます。手渡しなどはCLIの{" "}
            <code>play --file</code> と同じJSONを入力できます。
            「周囲の記録を見る」や「自分の情報」で調べた対象のUUIDと依存版は、直近の応答データで確認できます。
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={example}>
              物品操作の入力例
            </Button>
          </div>
          <label>
            コマンドのJSON
            <Textarea
              className="max-h-80 font-mono"
              value={draft}
              onChange={(event) => edit(event.target.value)}
              spellCheck={false}
              aria-invalid={!!error}
            />
          </label>
          {useMenu && <Notice>「判定を受ける操作」から選んでください。</Notice>}
          {error && <Problem error={error} />}
          {quote.error && <Problem error={quote.error} />}
          {price && (
            <p aria-live="polite">
              {price.expectedSp ? "最大 " : ""}
              {price.expectedSp} SP。{chargeConditions[price.chargeWhen]}
              {price.stateDuration?.message}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            {needsQuote && parsed && (
              <Button
                type="button"
                variant="outline"
                disabled={disabled || quote.isPending}
                onClick={() =>
                  quote.mutate({
                    params: { path: { id: worldId }, query: { actorId } },
                    body: {
                      ...parsed,
                      requestId: crypto.randomUUID(),
                    } as paths["/api/worlds/{id}/session/quote"]["post"]["requestBody"]["content"]["application/json"],
                  })
                }
              >
                {quote.isPending ? "SPを確認中" : "SPを確認する"}
              </Button>
            )}
            <Button
              type="submit"
              disabled={
                disabled ||
                !!useMenu ||
                !draft.trim() ||
                quote.isPending ||
                (needsQuote && !price)
              }
            >
              コマンドを実行する
            </Button>
          </div>
        </form>
      </details>
      {action.success && <Notice>{action.data.message}</Notice>}
      {response && (
        <details className="mt-3">
          <summary>直近の応答データ</summary>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all">
            {JSON.stringify(
              Object.fromEntries(
                Object.entries(response).filter(
                  ([key]) => key !== "characters",
                ),
              ),
              null,
              2,
            )}
          </pre>
        </details>
      )}
    </details>
  );
}
