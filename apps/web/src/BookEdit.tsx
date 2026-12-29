import { useQueryClient } from "@tanstack/react-query";
import { Bookmark } from "lucide-react";
import type { EvidenceOption } from "@gestaloka/contracts";
import type { paths } from "@gestaloka/contracts/http";
import { $api, errorMessage } from "./api.js";
import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import { Textarea } from "./components/ui/textarea.js";

export const bookKinds = {
  item: "持ち物",
  skill: "技能",
  state: "状態",
  experience: "実演",
  record: "記録",
};

export const itemDescriptionKey = (
  world: string,
  actor: string,
  item: string,
) => ["inventory-description", world, actor, item];

type EvidenceEdit =
  paths["/api/worlds/{id}/session/evidence"]["post"]["requestBody"]["content"]["application/json"];

// 整理と共有定義の改訂は、BOOKと申請画面で同じ操作を使う。
export function useBookEdit(
  worldId: string,
  actorId: string,
  afterSave?: () => void,
) {
  const client = useQueryClient();
  const mutation = $api.useMutation(
    "post",
    "/api/worlds/{id}/session/evidence",
    {
      onSuccess: (updated, { body }) => {
        client.setQueriesData<{ entries: EvidenceOption[]; missing: boolean }>(
          { queryKey: ["book", worldId, actorId] },
          (book) =>
            book && {
              ...book,
              entries: book.entries.map((e) =>
                e.id === updated.id ? { ...updated, reason: e.reason } : e,
              ),
            },
        );
        if (body.summary && updated.kind === "item")
          void client.invalidateQueries({
            queryKey: itemDescriptionKey(worldId, actorId, updated.id),
          });
      },
    },
  );
  const edit = mutation.variables?.body;
  let message: string | undefined;
  if (mutation.error) message = errorMessage(mutation.error);
  else if (mutation.isPending)
    message = edit?.summary ? "要約を審査しています…" : "保存しています…";
  else if (mutation.isSuccess && edit) {
    if (edit.summary) message = "共有定義を改訂しました。";
    else if (edit.bookmarked === undefined)
      message = "この人物の補足を整理しました。";
    else
      message = edit.bookmarked
        ? "ブックマークに登録しました。"
        : "ブックマークを解除しました。";
  }
  return {
    reset: mutation.reset,
    isPending: mutation.isPending,
    save: (
      { id, sourceVersion }: EvidenceOption,
      patch: Pick<EvidenceEdit, "tags" | "category" | "bookmarked" | "summary">,
    ) => {
      if (!sourceVersion || mutation.isPending) return;
      mutation.mutate(
        {
          params: { path: { id: worldId }, query: { actorId } },
          body: { ...patch, id, sourceVersion, requestId: crypto.randomUUID() },
        },
        { onSuccess: () => afterSave?.() },
      );
    },
    feedback: {
      id: edit?.id,
      message: message && (
        <p
          role={mutation.error ? "alert" : "status"}
          className={
            mutation.error
              ? "mb-2 text-sm text-destructive"
              : "mb-2 text-sm text-muted-foreground"
          }
        >
          {message}
        </p>
      ),
    },
  };
}

type EditProps = {
  entry: EvidenceOption;
  editor: ReturnType<typeof useBookEdit>;
};
export function BookBookmark({ entry, editor }: EditProps) {
  if (!entry.sourceVersion)
    return entry.bookmarked ? (
      <Bookmark
        className="size-4 shrink-0 text-primary"
        fill="currentColor"
        aria-label="ブックマーク済み"
        role="img"
      />
    ) : null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-lg"
      className="min-w-11 aria-pressed:text-primary"
      aria-label={entry.label + "をブックマーク"}
      title={entry.bookmarked ? "ブックマークを解除" : "ブックマークに登録"}
      aria-pressed={!!entry.bookmarked}
      disabled={editor.isPending}
      onClick={() => editor.save(entry, { bookmarked: !entry.bookmarked })}
    >
      <Bookmark fill={entry.bookmarked ? "currentColor" : "none"} />
    </Button>
  );
}
export function BookForms({
  entry: e,
  editor,
  categoryList,
}: EditProps & { categoryList: string }) {
  if (!e.sourceVersion) return null;
  return (
    <fieldset disabled={editor.isPending} className="grid min-w-0 gap-1">
      <details className="min-w-0 [&>summary]:cursor-pointer [&>summary]:py-2">
        <summary>本人用に整理する</summary>
        <form
          key={JSON.stringify([e.category, e.tags])}
          className="mt-2 grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const f = new FormData(event.currentTarget);
            const tags = [
              ...new Set(
                String(f.get("tags"))
                  .split(/[,、]/)
                  .map((t) => t.trim())
                  .filter(Boolean),
              ),
            ];
            const category = String(f.get("category")).trim() || null;
            const patch = {
              ...(category !== (e.category ?? null) && {
                category,
              }),
              ...(JSON.stringify(tags) !== JSON.stringify(e.tags ?? []) && {
                tags,
              }),
            };
            if (Object.keys(patch).length) editor.save(e, patch);
          }}
        >
          <p className="muted mb-0 text-sm">
            この人物だけに保存します。空欄で解除できます。
          </p>
          <label>
            カテゴリ
            <Input
              name="category"
              list={categoryList}
              defaultValue={e.category}
            />
          </label>
          <label>
            タグ（読点区切り）
            <Input name="tags" defaultValue={e.tags?.join("、")} />
          </label>
          <Button
            type="submit"
            variant="outline"
            className="h-auto min-w-0 whitespace-normal"
          >
            整理内容を保存
          </Button>
        </form>
      </details>
      {e.summarizableText && (
        <details
          key={e.sourceVersion}
          className="min-w-0 [&>summary]:cursor-pointer [&>summary]:py-2"
        >
          <summary>共有定義を短くする</summary>
          <form
            className="mt-2 grid min-w-0 gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const summary = String(
                new FormData(event.currentTarget).get("summary"),
              ).trim();
              if (summary) editor.save(e, { summary });
            }}
          >
            <p className="mb-0 text-sm">
              対象は習得した技能、直接所持する品の説明、自分で自分に付けた状態です。原文の意味と条件を保ち、全文を短く書いてください。
            </p>
            <p className="mb-0 text-sm">
              改訂権限と同義性を確認し、承認されると他の人が参照する本文も変わります。名前・所持数・期限・解除条件は変わりません。成立時の原文は履歴に残ります。手番とSPは使いません。
            </p>
            <p className="muted mb-0 whitespace-pre-wrap text-sm">
              原文 {e.summarizableText}
            </p>
            <label>
              短くした全文
              <Textarea name="summary" required />
            </label>
            <Button
              type="submit"
              variant="outline"
              className="h-auto min-w-0 whitespace-normal"
            >
              共有定義の改訂を申請
            </Button>
          </form>
        </details>
      )}
    </fieldset>
  );
}
