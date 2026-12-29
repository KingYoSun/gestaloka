import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, Bookmark, ChevronRight, Search } from "lucide-react";
import { experienceGuide, type EvidenceOption } from "@gestaloka/contracts";
import { api } from "./api.js";
import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import { MissingExperiences, Problem } from "./presentation.js";

import { BookBookmark, BookForms, bookKinds, useBookEdit } from "./BookEdit.js";

type Viewer = { worldId: string; actorId: string };
type Entry = Pick<EvidenceOption, "id" | "label">;
const initial = {
  keyword: "",
  tag: "",
  category: "",
  kind: "",
  bookmarked: false,
  order: "name",
};
type Page = { origin?: Entry; filters: typeof initial; top: number };
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().trim();
const collator = new Intl.Collator("ja", {
  numeric: true,
  sensitivity: "base",
});

function compare(order: string, a: EvidenceOption, b: EvidenceOption) {
  const byName = collator.compare(a.label, b.label);
  switch (order) {
    case "reverse":
      return -byName;
    case "type":
      return (
        collator.compare(
          bookKinds[a.kind ?? "record"],
          bookKinds[b.kind ?? "record"],
        ) || byName
      );
    case "category":
      return (
        Number(!a.category) - Number(!b.category) ||
        collator.compare(a.category ?? "", b.category ?? "") ||
        byName
      );
    case "bookmark":
      return Number(!!b.bookmarked) - Number(!!a.bookmarked) || byName;
    default:
      return byName;
  }
}

export function Book(viewer: Viewer) {
  const [trail, setTrail] = useState<Page[]>([{ filters: initial, top: 0 }]);
  return (
    <BookPage
      {...viewer}
      key={trail.length}
      page={trail.at(-1)!}
      back={() => setTrail(trail.slice(0, -1))}
      follow={(current, origin) =>
        setTrail([
          ...trail.slice(0, -1),
          current,
          { origin, filters: initial, top: 0 },
        ])
      }
    />
  );
}

function BookPage({
  worldId,
  actorId,
  page,
  back,
  follow,
}: Viewer & {
  page: Page;
  back: () => void;
  follow: (current: Page, entry: Entry) => void;
}) {
  const [filters, setFilters] = useState(page.filters);
  const [query, setQuery] = useState(page.filters.keyword);
  const list = useRef<HTMLDivElement>(null);
  const editor = useBookEdit(worldId, actorId);
  const top = useRef<number | undefined>(page.top);
  const prefix = useId();
  const relatedTo = page.origin?.id;
  const { keyword, tag, category, kind, bookmarked, order } = filters;
  const update = (patch: Partial<typeof filters>) => {
    top.current = undefined;
    if (!editor.isPending) editor.reset();
    if (list.current) list.current.scrollTop = 0;
    setFilters({ ...filters, ...patch });
  };
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(keyword.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [keyword]);
  const book = useQuery({
    queryKey: ["book", worldId, actorId, relatedTo, query],
    queryFn: async ({ signal }) => {
      // 全ページを結合してから絞り込み、検索結果全体を同じ順番で並べる。
      const entries = new Map<string, EvidenceOption>();
      let after: string | undefined;
      // 一度読めなければ、残りのページでは実演を待たない。
      let experiences: "partial" | "skip" = "partial";
      do {
        const { data } = await api.GET("/api/worlds/{id}/book", {
          params: {
            path: { id: worldId },
            query: {
              actorId,
              ...(query && { query }),
              ...(relatedTo && { relatedTo }),
              ...(after && { after }),
              experiences,
            },
          },
          signal,
        });
        if (!data) throw new Error("BOOKを読み込めませんでした。");
        for (const item of data.items) entries.set(item.id, item);
        if (data.experienceState) experiences = "skip";
        after = data.next;
      } while (after);
      return {
        entries: [...entries.values()],
        missing: experiences === "skip",
      };
    },
    placeholderData: keepPreviousData,
    retry: false,
    gcTime: 0,
  });
  useLayoutEffect(() => {
    if (book.data && list.current && top.current !== undefined) {
      list.current.scrollTop = top.current;
      top.current = undefined;
    }
  }, [book.data]);
  const rows = book.data?.entries ?? [];
  // 実演が欠けた一覧の件数は、全体の件数や0件として見せない。
  const missing = !!book.data?.missing && (!kind || kind === "experience");
  const categories = [...new Set(rows.flatMap((r) => r.category ?? []))].sort(
    collator.compare,
  );
  const tags = [...new Set(rows.flatMap((r) => r.tags ?? []))].sort(
    collator.compare,
  );
  const word = normalize(keyword),
    tagName = normalize(tag).replace(/^#/, ""),
    group = normalize(category);
  const visible = rows
    .filter(
      (e) =>
        (!word ||
          normalize(
            [e.label, e.detail, e.category, ...(e.tags ?? [])].join(" "),
          ).includes(word)) &&
        (!tagName || e.tags?.some((t) => normalize(t).includes(tagName))) &&
        (!group || normalize(e.category ?? "").includes(group)) &&
        (!kind || e.kind === kind) &&
        (!bookmarked || e.bookmarked),
    )
    .sort((a, b) => compare(order, a, b));
  const busy = book.isFetching || query !== keyword.trim();
  return (
    <div className="play-book">
      {page.origin && (
        <div className="mb-2 flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={back}
            aria-label="前の一覧へ戻る"
          >
            <ArrowLeft />
            戻る
          </Button>
          <h3 className="line-clamp-2 min-w-0">
            「{page.origin.label}」の関連情報
          </h3>
        </div>
      )}
      <div role="search" aria-label="BOOKを検索" className="grid gap-2">
        <div className="flex items-center gap-2">
          <label className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              type="search"
              aria-label="キーワード"
              placeholder="キーワード"
              value={keyword}
              onChange={(e) => update({ keyword: e.target.value })}
            />
          </label>
          <Button
            type="button"
            className="min-w-11"
            aria-pressed={bookmarked}
            aria-label="ブックマークのみ"
            title="ブックマークのみ"
            variant={bookmarked ? "default" : "outline"}
            onClick={() => update({ bookmarked: !bookmarked })}
          >
            <Bookmark fill={bookmarked ? "currentColor" : "none"} />
            <span className="max-[360px]:sr-only">ブックマーク</span>
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Input
            type="search"
            aria-label="タグ"
            placeholder="タグ"
            list={prefix + "-tags"}
            value={tag}
            onChange={(e) => update({ tag: e.target.value })}
          />
          <datalist id={prefix + "-tags"}>
            {tags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <Input
            type="search"
            aria-label="カテゴリ"
            placeholder="カテゴリ"
            list={prefix + "-categories"}
            value={category}
            onChange={(e) => update({ category: e.target.value })}
          />
          <datalist id={prefix + "-categories"}>
            {categories.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <select
            aria-label="種類"
            className="min-w-0"
            value={kind}
            onChange={(e) => update({ kind: e.target.value })}
          >
            <option value="">すべての種類</option>
            {Object.entries(bookKinds).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <select
            aria-label="並び順"
            className="min-w-0"
            value={order}
            onChange={(e) => update({ order: e.target.value })}
          >
            <option value="name">名前順</option>
            <option value="reverse">名前の逆順</option>
            <option value="type">種類順</option>
            <option value="category">カテゴリ順</option>
            <option value="bookmark">ブックマーク優先</option>
          </select>
        </div>
      </div>
      <div className="flex min-h-11 items-center justify-between">
        <span
          role="status"
          className="text-sm text-muted-foreground tabular-nums"
        >
          {busy
            ? "検索中…"
            : book.error
              ? ""
              : missing
                ? kind
                  ? ""
                  : "実演を除いて" + visible.length.toLocaleString() + "件"
                : visible.length.toLocaleString() + "件"}
        </span>
        {(keyword || category || tag || kind || bookmarked) && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              update({ ...initial, order });
              setQuery("");
            }}
          >
            絞り込みを解除
          </Button>
        )}
      </div>
      <p className="muted text-sm">{experienceGuide}</p>
      {!busy && !book.error && missing && (
        <MissingExperiences reload={() => void book.refetch()} />
      )}
      {editor.feedback.message}
      <div
        ref={list}
        role="region"
        aria-label="BOOKの一覧"
        aria-busy={busy}
        className="min-h-0 overflow-y-auto overscroll-contain border-t"
      >
        {book.error ? (
          <div className="grid gap-2 pt-3">
            <Problem error={book.error} />
            <Button
              type="button"
              variant="outline"
              onClick={() => void book.refetch()}
            >
              再読み込み
            </Button>
          </div>
        ) : (
          visible.map((entry) => (
            <article
              key={entry.id}
              className="grid min-w-0 gap-2 border-b px-1 py-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-muted-foreground">
                  {[bookKinds[entry.kind ?? "record"], entry.category]
                    .filter(Boolean)
                    .join(" ・ ")}
                </span>
                <BookBookmark entry={entry} editor={editor} />
              </div>
              <h3 className="whitespace-pre-wrap">{entry.label}</h3>
              {relatedTo && entry.reason && (
                <div className="text-sm text-muted-foreground">
                  {entry.reason}
                </div>
              )}
              {entry.detail && entry.detail !== entry.label && (
                <div className="whitespace-pre-wrap">{entry.detail}</div>
              )}
              <div className="flex flex-wrap items-center gap-x-3">
                {entry.tags?.map((t) => (
                  <button
                    type="button"
                    className="text-link min-h-11 max-w-full text-left text-sm"
                    key={t}
                    onClick={() => update({ tag: t })}
                  >
                    #{t}
                  </button>
                ))}
                <Button
                  className="ml-auto"
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    follow(
                      { ...page, filters, top: list.current?.scrollTop ?? 0 },
                      { id: entry.id, label: entry.label },
                    )
                  }
                >
                  関連を見る
                  <ChevronRight />
                </Button>
              </div>
              <BookForms
                entry={entry}
                editor={editor}
                categoryList={prefix + "-categories"}
              />
            </article>
          ))
        )}
        {!busy && !book.error && !missing && !visible.length && (
          <p className="muted py-6 text-center">
            {keyword || tag || category || kind || bookmarked
              ? "条件に合う情報がありません。"
              : relatedTo
                ? "関連する情報がありません。"
                : "BOOKに表示できる情報はまだありません。"}
          </p>
        )}
      </div>
    </div>
  );
}
