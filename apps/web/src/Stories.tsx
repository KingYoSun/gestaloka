import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  STORY_IMAGE_MAX_BYTES,
  StoryEpisodeFilters,
  StoryListQuery,
} from "@gestaloka/contracts";
import type { z } from "zod";
import { $api, api, getSession } from "./api.js";
import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import { Textarea } from "./components/ui/textarea.js";
import { createdDate, Notice, Problem } from "./presentation.js";
import { readImageFile } from "./player-icons.js";

type Dates = { since?: string | undefined; until?: string | undefined };
const field = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim() || undefined;

function StoryWorldField({
  initial,
  title,
  required = false,
  onChange,
}: {
  initial?: string | undefined;
  title?: string | undefined;
  required?: boolean;
  onChange?: (world: string) => void;
}) {
  const [value, setValue] = useState(initial ?? "");
  const worlds = $api.useInfiniteQuery(
    "get",
    "/api/stories/worlds",
    {},
    {
      enabled: !!getSession().id,
      initialPageParam: null,
      pageParamName: "before",
      getNextPageParam: (page) => page.next ?? undefined,
    },
  );
  const options = worlds.data?.pages.flatMap((page) => page.items) ?? [];
  const missingInitial =
    !!initial && !options.some((world) => world.id === initial);
  const initialWorld = $api.useQuery(
    "get",
    "/api/stories/worlds",
    {
      params: { query: initial ? { worldId: initial } : {} },
    },
    { enabled: missingInitial && worlds.hasNextPage },
  );
  return (
    <div>
      <label>
        世界
        <select
          name="worldId"
          required={required}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            onChange?.(event.target.value);
          }}
        >
          <option value="">{required ? "世界を選択" : "すべての世界"}</option>
          {missingInitial && (!required || initialWorld.data?.items.length) ? (
            <option value={initial}>
              {initialWorld.data?.items[0]?.title || title || initial}
            </option>
          ) : null}
          {options.map((world) => (
            <option key={world.id} value={world.id}>
              {world.title || world.id}
            </option>
          ))}
        </select>
      </label>
      {worlds.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          disabled={worlds.isFetchingNextPage}
          onClick={() => void worlds.fetchNextPage()}
        >
          世界をさらに表示
        </Button>
      )}
      {worlds.error && <Problem error={worlds.error} />}
      {initialWorld.error && <Problem error={initialWorld.error} />}
      {required && worlds.data && !options.length && (
        <p>投稿するには世界に参加してください。</p>
      )}
    </div>
  );
}

function StoryCharacterChoices({
  worldId,
  storyId,
  children,
}: {
  worldId: string;
  storyId?: string | undefined;
  children: (
    items: { id: string; name: string; selected: boolean }[],
  ) => React.ReactNode;
}) {
  const choices = $api.useInfiniteQuery(
    "get",
    "/api/stories/characters",
    { params: { query: { worldId, ...(storyId && { storyId }) } } },
    {
      enabled: !!worldId,
      initialPageParam: null,
      pageParamName: "before",
      getNextPageParam: (page) => page.next ?? undefined,
    },
  );
  const items = choices.data?.pages.flatMap((page) => page.items) ?? [];
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of items) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return (
    <div>
      {children(
        items.map((item) =>
          duplicates.has(item.name)
            ? { ...item, name: `${item.name}（${item.id.slice(0, 8)}）` }
            : item,
        ),
      )}
      {choices.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          disabled={choices.isFetchingNextPage}
          onClick={() => void choices.fetchNextPage()}
        >
          登場人物の候補をさらに表示
        </Button>
      )}
      {choices.error && <Problem error={choices.error} />}
    </div>
  );
}

function DateFields({ since, until }: Dates) {
  return (
    <fieldset className="story-dates">
      <legend>公開日（日本時間）</legend>
      <label>
        開始日
        <Input name="since" type="date" defaultValue={since} />
      </label>
      <label>
        終了日
        <Input name="until" type="date" defaultValue={until} />
      </label>
    </fieldset>
  );
}

function Byline({
  story,
}: {
  story: {
    worldId: string;
    worldTitle: string;
    author: string;
    player?: string;
    public?: boolean;
  };
}) {
  return (
    <p className="record-meta">
      <Link to="/stories" search={{ worldId: story.worldId }}>
        {story.worldTitle || "世界の作品"}
      </Link>
      {" · "}
      <Link
        to="/stories"
        search={
          story.player ? { player: story.player } : { author: story.author }
        }
        aria-label={`${story.author}のプレイヤーの作品`}
      >
        {story.author}
      </Link>
      {story.public && " · 一般公開"}
    </p>
  );
}

function RightsContact() {
  return (
    <details>
      <summary>作品やゲームの紹介に関する権利侵害・個人情報の申出</summary>
      <p>
        会員でない方も、<a href="/auth/privacy#contact">運営の問い合わせ先</a>
        に掲載先のURL、対象箇所（話数や画像など）、申出の理由をお知らせください。
        個人情報や証拠を公開Issueに投稿しないでください。
      </p>
    </details>
  );
}

export function Stories({
  before,
  ...filters
}: z.infer<typeof StoryListQuery>) {
  const {
    worldId,
    author,
    player,
    character,
    title,
    since,
    until,
    sort,
    bookmarked,
  } = filters;
  const guest = !getSession().id;
  const query = $api.useQuery("get", "/api/stories", {
    params: {
      query: {
        ...(worldId && { worldId }),
        ...(author && { author }),
        ...(player && { player }),
        ...(character && { character }),
        ...(title && { title }),
        ...(since && { since }),
        ...(until && { until }),
        ...(sort && { sort }),
        ...(bookmarked && { bookmarked }),
        ...(before && { before }),
      },
    },
  });
  return (
    <main className="page home stories">
      <header className="page-title">
        <h1>STORIES</h1>
        {!guest && (
          <>
            <Link to="/stories/write/{-$id}" params={{ id: worldId }}>
              {worldId ? "この世界の物語を書く" : "物語を書く"}
            </Link>
            <Link
              to="/stories"
              search={{ bookmarked: "1" }}
              aria-current={bookmarked ? "page" : undefined}
            >
              ブックマーク
            </Link>
            <Link
              to="/stories"
              search={{ ...filters, character: "mine" }}
              aria-current={character === "mine" ? "page" : undefined}
            >
              自分が登場
            </Link>
          </>
        )}
        {(worldId ||
          player ||
          character ||
          author ||
          title ||
          since ||
          until ||
          bookmarked) && <Link to="/stories">すべての作品</Link>}
      </header>
      <StoryFilters
        key={JSON.stringify(filters)}
        filters={filters}
        worldTitle={query.data?.items[0]?.worldTitle}
        guest={guest}
      />
      {query.error ? (
        <Problem error={query.error} />
      ) : !query.data ? (
        <Notice>作品を読み込んでいます</Notice>
      ) : (
        <>
          {!query.data.items.length && (
            <p>
              {bookmarked
                ? "条件に合うブックマークはありません。"
                : "条件に合う作品はありません。"}
            </p>
          )}
          <section aria-label="作品一覧">
            {query.data.items.map((story) => (
              <article className="world-row story-row" key={story.id}>
                <div>
                  <div className="story-heading">
                    <span className="player-avatar" aria-hidden="true">
                      {story.icon ? (
                        <img src={story.icon} alt="" loading="lazy" />
                      ) : (
                        [...story.author][0]
                      )}
                    </span>
                    <div>
                      <h2>
                        <Link
                          to="/stories/$id"
                          params={{ id: story.id }}
                          search={{ episode: story.latestEpisode }}
                        >
                          {story.title}
                        </Link>
                      </h2>
                      <Byline story={story} />
                    </div>
                  </div>
                  {(story.publishedAt || story.updatedAt) && (
                    <p className="record-meta">
                      {story.publishedAt && (
                        <>
                          公開日{" "}
                          <time dateTime={story.publishedAt}>
                            {createdDate(story.publishedAt)}
                          </time>
                        </>
                      )}
                      {story.publishedAt && story.updatedAt && " · "}
                      {story.updatedAt && (
                        <>
                          更新日{" "}
                          <time dateTime={story.updatedAt}>
                            {createdDate(story.updatedAt)}
                          </time>
                        </>
                      )}
                    </p>
                  )}
                </div>
                {story.image && (
                  <img
                    className="story-cover"
                    src={story.image}
                    alt={`${story.title}の添付画像`}
                    loading="lazy"
                  />
                )}
              </article>
            ))}
          </section>
          <nav aria-label="作品一覧のページ">
            {before && (
              <Link to="/stories" search={filters}>
                最初のページ
              </Link>
            )}
            {query.data.next && (
              <Link
                to="/stories"
                search={{ ...filters, before: query.data.next }}
              >
                次のページ
              </Link>
            )}
          </nav>
        </>
      )}
      <RightsContact />
    </main>
  );
}

function StoryFilters({
  filters,
  worldTitle,
  guest,
}: {
  filters: z.infer<typeof StoryListQuery>;
  worldTitle: string | undefined;
  guest: boolean;
}) {
  const {
    worldId,
    author,
    player,
    character,
    title,
    since,
    until,
    sort,
    bookmarked,
  } = filters;
  const navigate = useNavigate();
  const [world, setWorld] = useState(worldId ?? "");
  const [selectedCharacter, setSelectedCharacter] = useState(character ?? "");
  return (
    <form
      className="story-filters"
      aria-label="作品の絞り込み"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const search = StoryListQuery.parse({
          worldId: field(form, "worldId"),
          character: field(form, "character"),
          player,
          bookmarked,
          author: field(form, "author"),
          title: field(form, "title"),
          since: field(form, "since"),
          until: field(form, "until"),
          sort: field(form, "sort"),
        });
        void navigate({ to: "/stories", search });
      }}
    >
      {player && (
        <p>
          プレイヤーで絞り込み中{" "}
          <Link to="/stories" search={{ ...filters, player: undefined }}>
            解除
          </Link>
        </p>
      )}
      <StoryWorldField
        initial={worldId}
        title={worldTitle}
        onChange={(value) => {
          setWorld(value);
          setSelectedCharacter((current) =>
            current === "mine" ? current : "",
          );
        }}
      />
      {!guest && (
        <StoryCharacterChoices worldId={world}>
          {(items) => (
            <label>
              登場人物
              <select
                name="character"
                value={selectedCharacter}
                onChange={(event) => setSelectedCharacter(event.target.value)}
              >
                <option value="">すべての登場人物</option>
                <option value="mine">自分が登場</option>
                {selectedCharacter &&
                  selectedCharacter !== "mine" &&
                  !items.some(({ id }) => id === selectedCharacter) && (
                    <option value={selectedCharacter}>選択した登場人物</option>
                  )}
                {items.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              {!world && (
                <small>フレンドを選ぶには世界を指定してください。</small>
              )}
            </label>
          )}
        </StoryCharacterChoices>
      )}
      <label>
        著者名
        <Input name="author" defaultValue={author} />
      </label>
      <label>
        作品名
        <Input name="title" defaultValue={title} />
      </label>
      <DateFields since={since} until={until} />
      <label>
        作品の並び順
        <select name="sort" defaultValue={sort ?? "updated"}>
          <option value="updated">更新日が新しい順</option>
          <option value="newest">公開日が新しい順</option>
          <option value="oldest">公開日が古い順</option>
          <option value="player">プレイヤーごと</option>
          <option value="author">著者名順</option>
          <option value="title">作品名順</option>
        </select>
      </label>
      <Button>一覧に適用</Button>
    </form>
  );
}

export function ReadStory({
  id,
  filters,
}: {
  id: string;
  filters: z.infer<typeof StoryEpisodeFilters> & {
    episode: number | undefined;
    after: number | undefined;
  };
}) {
  const { episode, after, since, until, sort } = filters;
  const navigate = useNavigate();
  const client = useQueryClient();
  const [editingEpisode, setEditingEpisode] = useState<number>();
  const query = $api.useQuery("get", "/api/stories/{id}", {
    params: {
      path: { id },
      query: {
        image: "1",
        ...(episode && { episode: String(episode) }),
        ...(after && { after: String(after) }),
        ...(since && { since }),
        ...(until && { until }),
        ...(sort && { sort }),
      },
    },
  });
  const data = query.data;
  const bookmark = useMutation({
    mutationFn: async (saved: boolean) =>
      api.POST("/api/stories/{id}/bookmark", {
        params: { path: { id } },
        body: { bookmarked: saved },
      }),
    onSuccess: () => invalidateStories(client),
  });
  const lastDelete = useRef<{ key: string; id: string } | null>(null);
  const deletion = useMutation({
    mutationFn: async ({
      worldId,
      number,
    }: {
      worldId: string;
      number?: number;
    }) => {
      const key = `${id}:${number ?? "story"}`;
      if (lastDelete.current?.key !== key)
        lastDelete.current = { key, id: crypto.randomUUID() };
      return (
        await api.POST("/api/worlds/{id}/stories", {
          params: { path: { id: worldId } },
          body: {
            operation: "delete",
            requestId: lastDelete.current.id,
            storyId: id,
            ...(number !== undefined && { episode: number }),
          },
        })
      ).data!;
    },
    onSuccess: async (result) => {
      lastDelete.current = null;
      setEditingEpisode(undefined);
      if (result.deleted === "story") await navigate({ to: "/stories" });
      else await navigate({ to: "/stories/$id", params: { id }, search: {} });
      await invalidateStories(client);
    },
  });
  return (
    <main className="page home stories">
      <Link to="/stories">作品一覧</Link>
      {query.error ? (
        <Problem error={query.error} />
      ) : !data ? (
        <Notice>物語を読み込んでいます</Notice>
      ) : (
        <>
          <header className="page-title">
            <h1>{data.story.title}</h1>
            <Byline story={data.story} />
            {getSession().id && (
              <Button
                variant="outline"
                disabled={bookmark.isPending}
                aria-pressed={!!data.story.bookmarked}
                onClick={() => bookmark.mutate(!data.story.bookmarked)}
              >
                {data.story.bookmarked
                  ? "ブックマークを解除"
                  : "ブックマークに追加"}
              </Button>
            )}
            {bookmark.error && <Problem error={bookmark.error} />}
          </header>
          <article>
            <h2>
              第{data.episode.number}話
              {data.episode.title && ` · ${data.episode.title}`}
            </h2>
            <time className="record-meta" dateTime={data.episode.publishedAt}>
              {createdDate(data.episode.publishedAt)}
            </time>
            {data.episode.image && (
              <img
                className="story-image"
                src={`data:image/webp;base64,${data.episode.image}`}
                alt={`第${data.episode.number}話の添付画像`}
              />
            )}
            <p className="plain-text story-body">{data.episode.body}</p>
          </article>
          {data.story.mine &&
            (editingEpisode === data.episode.number ? (
              <StoryForm
                key={`edit-${data.episode.number}`}
                worldId={data.story.worldId}
                storyId={id}
                edit={{
                  episode: data.episode.number,
                  title: data.story.title,
                  author: data.story.author,
                  open: !!data.story.public,
                  episodeTitle: data.episode.title,
                  body: data.episode.body,
                  hasImage: Boolean(data.episode.image),
                }}
                closeEdit={() => setEditingEpisode(undefined)}
              />
            ) : (
              <Button
                variant="outline"
                onClick={() => setEditingEpisode(data.episode.number)}
              >
                作品・第{data.episode.number}話を編集
              </Button>
            ))}
          {data.story.mine && editingEpisode !== data.episode.number && (
            <div className="story-actions">
              <Button
                variant="outline"
                disabled={deletion.isPending}
                onClick={() => {
                  const message =
                    data.previousEpisode || data.nextEpisode
                      ? `第${data.episode.number}話を削除しますか？`
                      : "最後の話を削除すると作品も一覧から外れます。削除しますか？";
                  if (window.confirm(message))
                    deletion.mutate({
                      worldId: data.story.worldId,
                      number: data.episode.number,
                    });
                }}
              >
                第{data.episode.number}話を削除
              </Button>
              <Button
                variant="outline"
                disabled={deletion.isPending}
                onClick={() => {
                  if (window.confirm("作品とすべての話を削除しますか？"))
                    deletion.mutate({ worldId: data.story.worldId });
                }}
              >
                作品を削除
              </Button>
            </div>
          )}
          {deletion.error && <Problem error={deletion.error} />}
          <nav aria-label="前後の話">
            {data.previousEpisode != null && (
              <Link
                to="/stories/$id"
                params={{ id }}
                search={{ ...filters, episode: data.previousEpisode }}
              >
                前の話
              </Link>
            )}
            {data.nextEpisode != null && (
              <Link
                to="/stories/$id"
                params={{ id }}
                search={{ ...filters, episode: data.nextEpisode }}
              >
                次の話
              </Link>
            )}
          </nav>
          <section>
            <h2>目次</h2>
            <form
              className="story-filters"
              aria-label="目次の絞り込み"
              key={JSON.stringify({ since, until, sort })}
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const search = StoryEpisodeFilters.parse({
                  since: field(form, "since"),
                  until: field(form, "until"),
                  sort: field(form, "sort"),
                });
                void navigate({
                  to: "/stories/$id",
                  params: { id },
                  search: { ...search, episode },
                });
              }}
            >
              <DateFields since={since} until={until} />
              <label>
                目次の並び順
                <select name="sort" defaultValue={sort ?? "number"}>
                  <option value="number">話数順</option>
                  <option value="newest">公開日が新しい順</option>
                  <option value="oldest">公開日が古い順</option>
                </select>
              </label>
              <Button>一覧に適用</Button>
            </form>
            {!data.episodes.length && <p>条件に合う話はありません。</p>}
            <ul>
              {data.episodes.map(({ number, publishedAt, title }) => (
                <li key={number}>
                  <Link
                    to="/stories/$id"
                    params={{ id }}
                    search={{ ...filters, episode: number }}
                    aria-current={
                      number === data.episode.number ? "page" : undefined
                    }
                  >
                    第{number}話{title && ` · ${title}`}
                  </Link>{" "}
                  <time className="record-meta" dateTime={publishedAt}>
                    {createdDate(publishedAt)}
                  </time>
                </li>
              ))}
            </ul>
            <nav aria-label="目次のページ">
              {after !== undefined && (
                <Link
                  to="/stories/$id"
                  params={{ id }}
                  search={{ ...filters, after: undefined }}
                >
                  目次の最初へ
                </Link>
              )}
              {data.next !== null && (
                <Link
                  to="/stories/$id"
                  params={{ id }}
                  search={{ ...filters, after: data.next }}
                >
                  目次の次のページ
                </Link>
              )}
            </nav>
          </section>
          {data.story.mine && editingEpisode !== data.episode.number && (
            <StoryForm
              key={data.episode.number}
              worldId={data.story.worldId}
              storyId={id}
            />
          )}
        </>
      )}
      <RightsContact />
    </main>
  );
}

export function WriteStory({ id }: { id?: string | undefined }) {
  return (
    <main className="page home stories">
      <Link to="/stories" search={{ worldId: id }}>
        {id ? "この世界の作品一覧" : "作品一覧"}
      </Link>
      <StoryForm worldId={id} />
    </main>
  );
}

function StoryForm({
  worldId,
  storyId,
  edit,
  closeEdit,
}: {
  worldId?: string | undefined;
  storyId?: string;
  edit?: {
    episode: number;
    title: string;
    author: string;
    open: boolean;
    episodeTitle: string | undefined;
    body: string;
    hasImage: boolean;
  };
  closeEdit?: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [body, setBody] = useState(edit?.body ?? "");
  const [title, setTitle] = useState(edit?.title ?? "");
  const [author, setAuthor] = useState(edit?.author ?? "");
  const [world, setWorld] = useState(worldId ?? "");
  const [characters, setCharacters] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(edit?.open ?? false);
  const [episodeTitle, setEpisodeTitle] = useState(edit?.episodeTitle ?? "");
  const [original] = useState(edit);
  const [removeImage, setRemoveImage] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const last = useRef<{ input: string; id: string } | null>(null);
  const post = useMutation({
    mutationFn: async ({
      destination,
      file,
    }: {
      destination: string;
      file: File | undefined;
    }) => {
      if (file && file.size > STORY_IMAGE_MAX_BYTES)
        throw new Error("5MiB以下の画像を指定してください。");
      const addCharacters = Object.keys(characters).filter(
        (id) => characters[id],
      );
      const removeCharacters = Object.keys(characters).filter(
        (id) => !characters[id],
      );
      const input =
        original && storyId
          ? {
              operation: "edit" as const,
              storyId,
              episode: original.episode,
              ...(title !== original.title && { title }),
              ...(author !== original.author && { author }),
              ...(addCharacters.length && { addCharacters }),
              ...(removeCharacters.length && { removeCharacters }),
              ...(open !== original.open && { public: open }),
              ...(body !== original.body && { body }),
              ...((episodeTitle.trim() || undefined) !==
                original.episodeTitle && {
                episodeTitle: episodeTitle.trim() || null,
              }),
              ...(removeImage && { image: null }),
            }
          : storyId
            ? { storyId, body }
            : {
                title,
                author,
                body,
                ...(open && { public: true }),
                ...(addCharacters.length && { characters: addCharacters }),
              };
      const payload = {
        ...input,
        ...(!original &&
          episodeTitle.trim() && { episodeTitle: episodeTitle.trim() }),
        ...(file && { image: await readImageFile(file) }),
      };
      const key = JSON.stringify([destination, payload]);
      if (last.current?.input !== key)
        last.current = { input: key, id: crypto.randomUUID() };
      return (
        await api.POST("/api/worlds/{id}/stories", {
          params: { path: { id: destination } },
          body: { ...payload, requestId: last.current.id },
        })
      ).data!;
    },
    onSuccess: async (result) => {
      setBody("");
      last.current = null;
      await invalidateStories(client);
      if (closeEdit) {
        closeEdit();
        return;
      }
      await navigate({
        to: "/stories/$id",
        params: { id: result.storyId },
        search: { episode: result.episode },
      });
    },
  });
  return (
    <form
      className="story-form"
      onSubmit={(event) => {
        event.preventDefault();
        const destination = storyId
          ? worldId
          : field(new FormData(event.currentTarget), "worldId");
        if (destination)
          post.mutate({ destination, file: imageInput.current?.files?.[0] });
      }}
    >
      {edit ? (
        <h2>作品・第{edit.episode}話を編集</h2>
      ) : storyId ? (
        <h2>続きを書く</h2>
      ) : (
        <h1>物語を書く</h1>
      )}
      <p>
        {edit
          ? "作品名・著者名・登場人物は作品全体の設定です。"
          : "この世界に参加しているプレイヤーが読めます。一般公開にした作品は、ログインしていない人も読めます。"}
      </p>
      <fieldset disabled={post.isPending}>
        {!storyId && (
          <StoryWorldField
            initial={worldId}
            required
            onChange={(value) => {
              setWorld(value);
              setCharacters({});
            }}
          />
        )}
        {(!storyId || edit) && (
          <>
            <label>
              作品名
              <Input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              著者名
              <Input
                required
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
              />
            </label>
            {world && (
              <fieldset>
                <legend>登場人物（任意）</legend>
                <StoryCharacterChoices worldId={world} storyId={storyId}>
                  {(items) =>
                    items.map(({ id, name, selected }) => (
                      <label key={id}>
                        <input
                          type="checkbox"
                          checked={characters[id] ?? selected}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setCharacters((current) => {
                              const next = { ...current };
                              if (checked === selected) delete next[id];
                              else next[id] = checked;
                              return next;
                            });
                          }}
                        />
                        {name}
                      </label>
                    ))
                  }
                </StoryCharacterChoices>
              </fieldset>
            )}
            <label>
              <input
                type="checkbox"
                checked={open}
                onChange={(event) => setOpen(event.target.checked)}
              />
              一般公開する（ログインしていない人も全話を読めます）
            </label>
          </>
        )}
        <label>
          各話のタイトル（任意）
          <Input
            value={episodeTitle}
            onChange={(event) => setEpisodeTitle(event.target.value)}
          />
        </label>
        <label>
          本文
          <Textarea
            required
            rows={7}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <label>
          添付画像（任意）
          <Input
            ref={imageInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={() => setRemoveImage(false)}
          />
          <small>JPEG・PNG・WebPの静止画、5MiBまで</small>
        </label>
        {edit?.hasImage && (
          <label>
            <input
              type="checkbox"
              checked={removeImage}
              onChange={(event) => {
                setRemoveImage(event.target.checked);
                if (imageInput.current) imageInput.current.value = "";
              }}
            />
            添付画像を削除
          </label>
        )}
        <Button
          disabled={
            !body.trim() ||
            ((!storyId || edit) && (!title.trim() || !author.trim()))
          }
        >
          {edit
            ? post.isPending
              ? "保存しています"
              : "修正を保存"
            : post.isPending
              ? "公開しています"
              : "公開する"}
        </Button>
        {edit && (
          <Button type="button" variant="outline" onClick={closeEdit}>
            キャンセル
          </Button>
        )}
      </fieldset>
      {post.error && <Problem error={post.error} />}
    </form>
  );
}

function invalidateStories(client: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    client.invalidateQueries({ queryKey: ["get", "/api/stories/{id}"] }),
    client.invalidateQueries({ queryKey: ["get", "/api/stories"] }),
    client.invalidateQueries({ queryKey: ["get", "/api/stories/characters"] }),
  ]);
}
