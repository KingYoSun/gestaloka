import {
  useId,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Link } from "@tanstack/react-router";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  ClipboardList,
  CloudSun,
  DiagramFlowHorizontal,
  NotebookText,
  PanelLeft,
  PanelRight,
  UserGroup,
  Volume2,
  X,
} from "lucide-react";
import { Dialog, Tabs, Tooltip } from "radix-ui";
import { z } from "zod";
import {
  DeferredApplication,
  ExchangeOffer,
  type InventoryBundleCommand,
  NpcBaseListCommand,
  PlayerCharacter,
  type PlayerNotices,
} from "@gestaloka/contracts";
import { Button } from "./components/ui/button.js";
import { Input } from "./components/ui/input.js";
import {
  CharacterAvatar,
  CharacterBadge,
  characterName,
} from "./player-icons.js";
import { RichText } from "./RichText.js";
import { Notice, Problem } from "./presentation.js";
import { $api, api, ApiFailure } from "./api.js";
import { PlayLogSoundSettings, usePlayLogSound } from "./play-log-sound.js";
import { Book } from "./Book.js";
import { itemDescriptionKey } from "./BookEdit.js";

const Item = z.object({
  id: z.uuid().optional(),
  label: z.string(),
  count: z.number().optional(),
  seriesId: z.uuid().optional(),
  slots: z.number().optional(),
  totalSlots: z.number().optional(),
  states: z.array(z.string()).optional(),
  attached: z.literal(true).optional(),
  carrySlots: z.number().optional(),
});
const Capacity = z.object({ usedSlots: z.number(), limitSlots: z.number() });
const Storage = z.object({
  id: z.uuid().optional(),
  label: z.string(),
  items: z.array(Item),
  capacity: Capacity.optional(),
  bundles: z
    .array(
      z.object({
        id: z.uuid(),
        label: z.string(),
        itemCount: z.number(),
        normalSlots: z.number(),
      }),
    )
    .default([]),
  bundleLimitSlots: z.number().optional(),
  organizeHere: z.boolean().optional(),
});
export const Belongings = z.object({
  items: z.array(Item),
  capacity: Capacity.extend({
    attachedCount: z.number().optional(),
    attachLimit: z.number().optional(),
  }).optional(),
  skillCapacity: Capacity.optional(),
  storages: z.array(Storage),
  skills: z.array(
    z.object({
      id: z.uuid().optional(),
      text: z.string(),
      name: z.string().optional(),
      group: z.string().optional(),
    }),
  ),
});
const Profile = z.object({
  actorId: z.string(),
  profile: z.array(z.string()),
  states: z.array(z.string()),
});
// 本人の欲求ごとの残り手番。欲求のない世界では届かない。
export const Needs = z
  .array(
    z.object({
      id: z.string(),
      label: z.string(),
      turns: z.number(),
      remaining: z.number(),
      active: z.boolean(),
    }),
  )
  .default([]);
export const PlayScreen = z.object({
  own: Profile.extend({ name: z.string() }),
  people: z.array(Profile.extend({ canReceive: z.boolean().optional() })),
  belongings: Belongings.optional(),
  place: z.string().optional(),
  placeId: z.uuid().optional(),
  neighbors: z.array(z.object({ id: z.string(), label: z.string() })),
  environment: z.object({ series: z.string(), text: z.string() }).optional(),
  companions: z
    .array(
      z.object({
        targetId: z.uuid(),
        name: z.string(),
        mode: z.enum(["follow", "wait"]),
      }),
    )
    .default([]),
  past: z.array(z.object({ sceneId: z.string(), startedAt: z.string() })),
  applications: z.array(DeferredApplication).default([]),
  exchangeOffers: z.array(ExchangeOffer).default([]),
  ownOffers: z.array(ExchangeOffer).default([]),
});
type Screen = z.infer<typeof PlayScreen>;
type Character = z.infer<typeof PlayerCharacter>;
export const itemText = (item: z.infer<typeof Item>) =>
  (item.count ? `${item.label} ×${item.count}` : item.label) +
  (item.attached
    ? item.carrySlots
      ? `（装備中・手持ち枠+${item.carrySlots}）`
      : "（装備中）"
    : "");
function inventoryItemUsage(item: z.infer<typeof Item>) {
  if (item.slots === undefined) return "";
  const total = item.totalSlots ?? item.slots;
  return total > item.slots
    ? ` ${total}枠（本体${item.slots}枠・中身${total - item.slots}枠）`
    : ` ${total}枠`;
}
export const inventoryItemText = (item: z.infer<typeof Item>) =>
  itemText(item) + inventoryItemUsage(item);
export function realTime(at: string) {
  return new Date(at).toLocaleString("ja-JP");
}

function PanelDialog({
  side,
  title,
  children,
}: {
  side?: "left" | "right";
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="play-overlay" />
      <Dialog.Content
        className="play-dialog"
        data-side={side}
        aria-describedby={undefined}
      >
        <div className="play-dialog-heading">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="play-icon"
              aria-label="閉じる"
            >
              <X />
            </Button>
          </Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  );
}

export function BookButton({
  worldId,
  actorId,
}: {
  worldId: string;
  actorId: string;
}) {
  return (
    <Dialog.Root key={worldId + actorId}>
      <Dialog.Trigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="play-icon"
          aria-label="BOOK"
          title="BOOK"
        >
          <NotebookText />
        </Button>
      </Dialog.Trigger>
      <PanelDialog title="BOOK">
        <Book worldId={worldId} actorId={actorId} />
      </PanelDialog>
    </Dialog.Root>
  );
}

export function PlayLogSoundButton() {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="play-icon"
          aria-label="効果音設定"
          title="効果音設定"
        >
          <Volume2 />
        </Button>
      </Dialog.Trigger>
      <PanelDialog title="プレイログの効果音">
        <PlayLogSoundSettings />
      </PanelDialog>
    </Dialog.Root>
  );
}

export function PlayLog({
  title,
  toolbar,
  children,
  footer,
}: {
  title: string;
  toolbar?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const log = useRef<HTMLDivElement>(null);
  return (
    <div className="play-center">
      <div className="play-toolbar">
        <h1>{title}</h1>
        <div className="ml-auto flex">
          {toolbar}
          <PlayLogSoundButton />
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="play-icon"
            onClick={() => log.current?.scrollTo({ top: 0 })}
            aria-label="最上部へ移動"
            title="最上部へ移動"
          >
            <ArrowUpToLine />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="play-icon"
            onClick={() =>
              log.current?.scrollTo({ top: log.current.scrollHeight })
            }
            aria-label="最下部に移動"
            title="最下部に移動"
          >
            <ArrowDownToLine />
          </Button>
        </div>
      </div>
      <div
        className="play-log"
        aria-label="セッションのチャット"
        role="region"
        tabIndex={0}
        ref={log}
      >
        {children}
      </div>
      {footer}
    </div>
  );
}

export function PlayLogRows<T extends { id: string }>({
  entries,
  liveScene,
  timestamp,
  children,
}: {
  entries: T[];
  liveScene?: string | undefined;
  timestamp: (row: T) => string | null | undefined;
  children: (row: T) => ReactNode;
}) {
  const latest = entries.at(-1)?.id;
  const [shown] = useState(() => Number(latest ?? 0));
  usePlayLogSound(liveScene, latest);
  if (!entries.length)
    return <p className="muted">表示できるプレイログはまだありません</p>;
  return [...entries].reverse().map((row) => {
    const at = timestamp(row);
    return (
      <div
        key={row.id}
        className="play-log-row"
        data-fresh={Number(row.id) > shown || undefined}
      >
        <div>
          <article className="rounded-lg border bg-card px-6 py-5">
            <p className="record-meta">
              {at ? (
                <time dateTime={at}>{realTime(at)}</time>
              ) : (
                "時刻の記録なし"
              )}
            </p>
            {children(row)}
          </article>
        </div>
      </div>
    );
  });
}

export function PlayLayout({
  left,
  right,
  actions,
  children,
  unreadNotices,
}: {
  left?: ReactNode;
  right: ReactNode;
  actions: {
    label: string;
    icon: ReactNode;
    badge?: number;
    content: ReactNode;
  }[];
  children: ReactNode;
  unreadNotices: number;
}) {
  const [drawer, setDrawer] = useState<"left" | "right">();
  const start = useRef<{ x: number; y: number }>(null);
  return (
    <section
      className="play-layout"
      data-drawer-open={!!drawer}
      aria-label="セッション"
      onTouchStart={(event) => {
        const touch = event.touches[0];
        start.current =
          event.touches.length === 1 && touch
            ? { x: touch.clientX, y: touch.clientY }
            : null;
      }}
      onTouchEnd={(event) => {
        const from = start.current,
          to = event.changedTouches[0];
        start.current = null;
        if (!from || !to || !matchMedia("(max-width: 940px)").matches) return;
        const dx = to.clientX - from.x,
          dy = to.clientY - from.y;
        if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 2) return;
        if ((drawer === "left" && dx < 0) || (drawer === "right" && dx > 0))
          setDrawer(undefined);
        else if (!drawer && dx > 0 && from.x < 64) setDrawer("left");
        else if (!drawer && dx < 0 && from.x > window.innerWidth - 64)
          setDrawer("right");
      }}
    >
      {(["left", "right"] as const).map((side) => {
        const isLeft = side === "left";
        if (isLeft && !left) return null;
        const title = isLeft ? "プレイヤー情報" : "セッション情報";
        const Icon = isLeft ? PanelLeft : PanelRight;
        const hasUnread = isLeft && unreadNotices > 0;
        return (
          <Dialog.Root
            key={side}
            open={drawer === side}
            onOpenChange={(open) => setDrawer(open ? side : undefined)}
          >
            <Dialog.Trigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="play-icon play-drawer-trigger"
                data-side={side}
                aria-label={
                  hasUnread
                    ? `${title}（未読の通知 ${unreadNotices}件）`
                    : title
                }
                title={title}
              >
                <Icon />
                {hasUnread && (
                  <span
                    className="play-unread absolute -top-1 -right-1"
                    aria-hidden="true"
                  >
                    {unreadNotices}
                  </span>
                )}
              </Button>
            </Dialog.Trigger>
            <PanelDialog side={side} title={title}>
              {isLeft ? left : right}
            </PanelDialog>
          </Dialog.Root>
        );
      })}
      {left && (
        <aside
          className="play-aside"
          data-side="left"
          aria-label="プレイヤー情報"
        >
          {left}
        </aside>
      )}
      {children}
      <div className="play-actions">
        {actions.map(({ label, icon, badge, content }) => (
          <Dialog.Root key={label}>
            <Dialog.Trigger asChild>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="play-icon"
                aria-label={badge ? `${label}（${badge}件）` : label}
                title={label}
              >
                {icon}
                {!!badge && (
                  <span
                    className="play-unread absolute -top-1 -right-1"
                    aria-hidden="true"
                  >
                    {badge}
                  </span>
                )}
              </Button>
            </Dialog.Trigger>
            <PanelDialog title={label}>
              <div className="space-y-4">{content}</div>
            </PanelDialog>
          </Dialog.Root>
        ))}
      </div>
      <aside
        className="play-aside"
        data-side="right"
        aria-label="セッション情報"
      >
        {right}
      </aside>
    </section>
  );
}

const tabs = {
  profile: "プロフィール",
  states: "状態",
  items: "所持品",
  storage: "保管品",
  skills: "技能",
  past: "過去の履歴",
  notices: "通知",
};

type Entry = { summary?: string | undefined; text: string };
// 状態は最初の一文だけを見出しにし、続きと期限・解除の条件は開いたときに見せる。
const folded = (text: string): Entry => {
  const summary = /^[^。（]*。?/.exec(text)![0];
  return summary && summary !== text ? { summary, text } : { text };
};
// プロフィールは本文をすべて見出しにし、末尾に添えた解除の条件だけを開いたときに見せる。
const profiled = (text: string): Entry => {
  const [, summary, note] =
    /^(.+)（(解除の条件: [^（）]+)）$/s.exec(text) ?? [];
  return summary ? { summary, text: note! } : { text };
};

function TextList({ items, empty }: { items: Entry[]; empty: string }) {
  return items.length ? (
    <ul className="play-list">
      {items.map(({ summary, text }, i) => (
        <li key={i}>
          {summary ? (
            <details>
              <summary>{summary}</summary>
              <RichText text={text} />
            </details>
          ) : (
            <RichText text={text} />
          )}
        </li>
      ))}
    </ul>
  ) : (
    <p className="muted">{empty}</p>
  );
}

type InventoryViewer = { world: string; actor: string };
type Skill = z.infer<typeof Belongings>["skills"][number];

// 技能は本人が決めた順で届き、種類を付けた技能はまとまっている。種類ごとに見出しを置き、
// 種類の中で動かし、端から先へ動かすと種類ごと入れ替える。
function SkillList({
  world,
  actor,
  skills,
}: InventoryViewer & { skills: Skill[] }) {
  const arrange = $api.useMutation("post", "/api/worlds/{id}/viewers");
  const send = (
    body: { order: string[] } | { targetId: string; group: string },
  ) =>
    arrange.mutate({
      params: { path: { id: world }, query: { actorId: actor } },
      body: { requestId: crypto.randomUUID(), ...body },
    });
  const runs: Skill[][] = [];
  for (const skill of skills) {
    const last = runs.at(-1);
    if (last && last[0]!.group === skill.group) last.push(skill);
    else runs.push([skill]);
  }
  const move = (run: number, index: number, step: number) => {
    const next = runs.map((row) => [...row]);
    const row = next[run]!;
    if (row[index + step]) row.splice(index + step, 0, ...row.splice(index, 1));
    else if (next[run + step])
      next.splice(run + step, 0, ...next.splice(run, 1));
    else return;
    send({ order: next.flat().map(({ id }) => id!) });
  };
  const groups = [...new Set(skills.flatMap(({ group }) => group ?? []))];
  if (!skills.length) return <p className="muted">技能の記録がありません</p>;
  return (
    <>
      {arrange.error && <Problem error={arrange.error} />}
      <datalist id="skill-groups">
        {groups.map((group) => (
          <option key={group} value={group} />
        ))}
      </datalist>
      {runs.map((row, run) => (
        <section key={row[0]!.group ?? ""}>
          {groups.length > 0 && <h3>{row[0]!.group ?? "種類なし"}</h3>}
          <ul className="play-list">
            {row.map(({ id, name, text, group }, index) => (
              <li key={id ?? text}>
                {name ? (
                  <details>
                    <summary>{name}</summary>
                    <RichText text={text} />
                  </details>
                ) : (
                  <RichText text={text} />
                )}
                {id && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="上へ"
                      disabled={arrange.isPending}
                      onClick={() => move(run, index, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="下へ"
                      disabled={arrange.isPending}
                      onClick={() => move(run, index, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Input
                      key={group ?? ""}
                      list="skill-groups"
                      aria-label="種類"
                      placeholder="種類"
                      maxLength={30}
                      defaultValue={group ?? ""}
                      disabled={arrange.isPending}
                      onBlur={(event) => {
                        const value = event.currentTarget.value.trim();
                        if (value !== (group ?? ""))
                          send({ targetId: id, group: value });
                      }}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
type ItemActions = (item: z.infer<typeof Item>) => ReactNode;

function Contents({
  world,
  actor,
  container,
  actions,
}: InventoryViewer & { container: string; actions?: ItemActions }) {
  const query = useInfiniteQuery({
    queryKey: ["inventory-contents", world, actor, container],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET("/api/worlds/{id}/inventory/contents", {
        params: {
          path: { id: world },
          query: {
            actorId: actor,
            containerId: container,
            ...(pageParam ? { after: pageParam } : {}),
          },
        },
        signal,
      });
      if (!data) throw new Error("中身を取得できませんでした");
      return data;
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  return (
    <div className="ml-3">
      {query.isPending && <p role="status">中身を読み込み中…</p>}
      {query.error && <Problem error={query.error} />}
      {query.data && (
        <InventoryList
          world={world}
          actor={actor}
          items={query.data.pages.flatMap((page) => page.items)}
          empty="中身はありません"
          actions={actions}
        />
      )}
      {query.hasNextPage && (
        <Button
          size="sm"
          variant="ghost"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          中身をさらに読む
        </Button>
      )}
    </div>
  );
}

function ItemDescription({
  world,
  actor,
  item,
  empty = "説明は記録されていません。",
}: InventoryViewer & { item: string; empty?: string }) {
  const query = useInfiniteQuery({
    queryKey: itemDescriptionKey(world, actor, item),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await api.GET("/api/worlds/{id}/inventory/description", {
        params: {
          path: { id: world },
          query: {
            actorId: actor,
            itemId: item,
            ...(pageParam ? { after: pageParam } : {}),
          },
        },
        signal,
      });
      if (!data) throw new Error("説明を取得できませんでした");
      return data;
    },
    getNextPageParam: (last) => last.next ?? undefined,
  });
  if (query.error) return <Problem error={query.error} />;
  if (!query.data) return <p role="status">説明を読み込み中…</p>;
  const pages = query.data.pages;
  const { definition, origin } = pages[0]!;
  const states = pages.flatMap((page) => page.states);
  const inherited = pages.flatMap((page) => page.inherited);
  return (
    <>
      {definition && (
        <>
          <strong>現在の説明</strong>
          <RichText text={definition} />
        </>
      )}
      {states.map((state, i) => (
        <RichText key={i} text={state} />
      ))}
      {!!inherited.length && (
        <>
          <strong>取り分けたときの特徴</strong>
          {inherited.map((state, i) => (
            <RichText key={i} text={state} />
          ))}
        </>
      )}
      {origin && (
        <>
          <strong>
            {definition ? "成立時の原文（履歴）" : "作成時の取得経緯"}
          </strong>
          <RichText text={origin} />
        </>
      )}
      {!definition &&
        !origin &&
        !states.length &&
        !inherited.length &&
        !query.hasNextPage && <p className="muted">{empty}</p>}
      {query.hasNextPage && (
        <Button
          size="sm"
          variant="ghost"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          説明の続きを見る
        </Button>
      )}
    </>
  );
}

function InventoryItem({
  world,
  actor,
  item,
  actions,
  bundleMember,
  showDescription,
}: InventoryViewer & {
  item: z.infer<typeof Item>;
  actions?: ReactNode;
  bundleMember: boolean;
  showDescription: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const usage = bundleMember
    ? `単独で${item.slots}枠`
    : inventoryItemUsage(item);
  const body = (
    <>
      {usage && <span>{usage}</span>}
      {item.states?.map((state, i) => (
        <RichText key={i} text={state} />
      ))}
      {actions}
      {showDescription && item.id && (
        <details
          onToggle={(event) => setDescriptionOpen(event.currentTarget.open)}
        >
          <summary>説明を見る</summary>
          {descriptionOpen && (
            <ItemDescription world={world} actor={actor} item={item.id} />
          )}
        </details>
      )}
      {item.id && (item.totalSlots ?? 0) > (item.slots ?? 0) && (
        <details onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>中身を見る</summary>
          {open && <Contents world={world} actor={actor} container={item.id} />}
        </details>
      )}
    </>
  );
  return (
    <li>
      {showDescription ? (
        <details>
          <summary>{itemText(item)}</summary>
          {body}
        </details>
      ) : (
        <>
          <RichText text={itemText(item)} />
          {body}
        </>
      )}
    </li>
  );
}

function InventoryList({
  world,
  actor,
  items,
  empty,
  actions,
  showDescription = false,
}: InventoryViewer & {
  items: z.infer<typeof Item>[];
  empty: string;
  actions?: ItemActions | undefined;
  showDescription?: boolean;
}) {
  return items.length ? (
    <ul className="play-list">
      {items.map((item, i) => (
        <InventoryItem
          key={item.id ?? i}
          world={world}
          actor={actor}
          item={item}
          actions={actions?.(item)}
          bundleMember={!!actions}
          showDescription={showDescription}
        />
      ))}
    </ul>
  ) : empty ? (
    <p className="muted">{empty}</p>
  ) : null;
}

type BundleCommand = z.infer<typeof InventoryBundleCommand>;
type BundlePlay = {
  refresh: () => Promise<unknown>;
  take: (item: string, from: string, label: string) => Promise<boolean>;
  canTake: boolean;
  error: unknown;
};

function BundleRow({
  world,
  actor,
  bundle,
  actions,
  dissolve,
}: InventoryViewer & {
  bundle: z.infer<typeof Storage>["bundles"][number];
  actions: ItemActions;
  dissolve: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        {bundle.label} · {bundle.itemCount}点 · 1枠
      </summary>
      {open && (
        <Contents
          world={world}
          actor={actor}
          container={bundle.id}
          actions={actions}
        />
      )}
      {dissolve}
    </details>
  );
}

function StorageInventory({
  world,
  actor,
  storage,
  play,
}: InventoryViewer & { storage: z.infer<typeof Storage>; play: BundlePlay }) {
  const [selected, select] = useState<string[]>([]);
  const [label, name] = useState("");
  const [target, setTarget] = useState("");
  const [statesOpen, setStatesOpen] = useState(false);
  const client = useQueryClient();
  const refresh = async () => {
    await play.refresh();
    await client.invalidateQueries({
      queryKey: ["inventory-contents", world, actor],
    });
  };
  const edit = $api.useMutation("post", "/api/worlds/{id}/inventory/bundles", {
    onSuccess: () => {
      select([]);
      name("");
      void refresh();
    },
  });
  const available = storage.items.filter(
    (item) => item.id && item.slots === item.totalSlots,
  );
  const chosen = available.filter(
    (item) => item.id && selected.includes(item.id),
  );
  const organize = (
    command: (
      request: Pick<BundleCommand, "storageId" | "requestId">,
    ) => BundleCommand,
  ) => {
    if (!storage.id) return;
    const body = command({
      storageId: storage.id,
      requestId: crypto.randomUUID(),
    });
    edit.mutate({
      params: { path: { id: world }, query: { actorId: actor } },
      body,
    });
  };
  const bundle = storage.bundles.find((row) => row.id === target);
  const total =
    (bundle?.normalSlots ?? 0) +
    chosen.reduce((sum, item) => sum + (item.slots ?? 0), 0);
  return (
    <section className="play-storage">
      <h3>{storage.label}</h3>
      {storage.capacity && (
        <p className="muted">
          使用枠 {storage.capacity.usedSlots}/{storage.capacity.limitSlots}
        </p>
      )}
      {storage.id && (
        <details onToggle={(event) => setStatesOpen(event.currentTarget.open)}>
          <summary>状態を見る</summary>
          {statesOpen && (
            <ItemDescription
              world={world}
              actor={actor}
              item={storage.id}
              empty="状態は記録されていません。"
            />
          )}
        </details>
      )}
      {edit.error && <Problem error={edit.error} />}
      {storage.organizeHere && !!play.error && <Problem error={play.error} />}
      <InventoryList
        world={world}
        actor={actor}
        items={storage.items}
        empty={storage.bundles.length ? "" : "保管品はありません"}
      />
      {storage.bundles.map((row) => (
        <BundleRow
          key={row.id}
          world={world}
          actor={actor}
          bundle={row}
          actions={(item) =>
            storage.organizeHere &&
            item.id &&
            storage.id && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={edit.isPending}
                  onClick={() =>
                    organize((request) => ({
                      ...request,
                      action: "release",
                      bundleId: row.id,
                      itemId: item.id!,
                    }))
                  }
                >
                  保管先で外す
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!play.canTake}
                  onClick={() =>
                    void play
                      .take(item.id!, storage.id!, item.label)
                      .then((done) => {
                        if (done) void refresh();
                      })
                  }
                >
                  手持ちへ取り出す
                </Button>
              </>
            )
          }
          dissolve={
            storage.organizeHere && (
              <Button
                size="sm"
                variant="ghost"
                disabled={edit.isPending}
                onClick={() =>
                  organize((request) => ({
                    ...request,
                    action: "dissolve",
                    bundleId: row.id,
                  }))
                }
              >
                バンドルを解除する
              </Button>
            )
          }
        />
      ))}
      {storage.organizeHere && available.length > 0 && (
        <details>
          <summary>品をまとめる</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const itemIds = chosen.map((item) => item.id!);
              organize((request) =>
                bundle
                  ? { ...request, action: "add", bundleId: bundle.id, itemIds }
                  : { ...request, action: "create", label, itemIds },
              );
            }}
          >
            {storage.bundles.length > 0 && (
              <label>
                バンドル
                <select
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                >
                  <option value="">新しく作る</option>
                  {storage.bundles.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {!bundle && (
              <label>
                名前{" "}
                <input
                  required
                  value={label}
                  onChange={(event) => name(event.target.value)}
                />
              </label>
            )}
            <ul className="play-list">
              {available.map((item) => (
                <li key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id!)}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        select((ids) =>
                          checked
                            ? [...ids, item.id!]
                            : ids.filter((id) => id !== item.id),
                        );
                      }}
                    />{" "}
                    {itemText(item)}
                  </label>
                </li>
              ))}
            </ul>
            <p className="muted">
              品の通常枠 {total}/{storage.bundleLimitSlots}
            </p>
            <Button
              type="submit"
              disabled={
                edit.isPending ||
                chosen.length < (bundle ? 1 : 2) ||
                total > (storage.bundleLimitSlots ?? Infinity)
              }
            >
              {bundle ? "選んだ品を追加する" : "選んだ品をまとめる"}
            </Button>
          </form>
        </details>
      )}
    </section>
  );
}

const noticeCategories = {
  "": "全部",
  operator: "運営からの連絡",
  system: "ゲームシステム通知",
  message: "プレイヤーメッセージ",
  friend: "フレンド通知",
};
export type NoticeFilter = keyof typeof noticeCategories;

export function NoticeList({
  items,
}: {
  items: z.infer<typeof PlayerNotices>["notices"] | undefined;
}) {
  if (!items) return null;
  return items.length ? (
    <ul className="space-y-3">
      {items.map(({ id, at, text }) => (
        <li key={id}>
          <time className="muted" dateTime={at}>
            {realTime(at)}
          </time>
          <p className="whitespace-pre-wrap">{text}</p>
        </li>
      ))}
    </ul>
  ) : (
    <p className="muted">通知はありません</p>
  );
}
function NpcBaseListPanel({
  world,
  actorId,
  known,
}: {
  world: string;
  actorId: string;
  known: Character[];
}) {
  const suggestions = useId();
  const [after, setAfter] = useState<string>();
  const [target, setTarget] = useState("");
  const [problem, setProblem] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const path = "/api/worlds/{id}/npc-base-list";
  const params = {
    path: { id: world },
    query: { actorId, ...(after && { after }) },
  };
  const list = $api.useQuery(
    "get",
    path,
    { params },
    {
      gcTime: 0,
      retry: false,
      refetchOnMount: "always",
    },
  );
  const unavailable =
    list.error instanceof ApiFailure && list.error.status === 404;
  const save = async (action: "add" | "remove", targetId: string) => {
    const input = { action, targetId, requestId: crypto.randomUUID() };
    if (!NpcBaseListCommand.safeParse(input).success) {
      setProblem(new Error("NPCのIDを入力してください"));
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      await api.POST(path, {
        params: { path: { id: world }, query: { actorId } },
        body: input,
      });
      if (action === "add") setTarget("");
      await list.refetch();
    } catch (error) {
      setProblem(error);
      await list.refetch();
    } finally {
      setSaving(false);
    }
  };
  if (unavailable)
    return <Notice>このサーバーではNPC専用リストを利用できません。</Notice>;
  const busy = saving || list.isFetching;
  const unconfirmed = list.isPaused || list.isError;
  const data = !busy && !unconfirmed ? list.data : undefined;
  return (
    <section className="space-y-3" aria-busy={busy}>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save("add", target.trim());
        }}
      >
        <label className="block">
          NPCのID
          <Input
            list={suggestions}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
          <datalist id={suggestions}>
            {known
              .filter((person) => person.actorId !== actorId)
              .map((person) => (
                <option key={person.actorId} value={person.actorId}>
                  {characterName(person)}
                </option>
              ))}
          </datalist>
        </label>
        <Button disabled={busy || !target.trim()} type="submit">
          追加
        </Button>
      </form>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void list.refetch()}
      >
        最新の所在を確認
      </Button>
      {problem ? <Problem error={problem} /> : null}
      {unconfirmed ? (
        <p role="status">確認できません</p>
      ) : busy ? (
        <p role="status">確認中</p>
      ) : null}
      {data && (
        <>
          {data.items.length ? (
            <ul className="play-list">
              {data.items.map(({ targetId, name, location }) => (
                <li key={targetId}>
                  <span>{name ?? targetId}</span>
                  <p>
                    {location ? (
                      <>
                        {location.atBase ? "拠点に在席 · " : ""}
                        {location.place}
                        {" · 照合 "}
                        <time dateTime={location.checkedAt}>
                          {realTime(location.checkedAt)}
                        </time>
                      </>
                    ) : (
                      "確認できません"
                    )}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void save("remove", targetId)}
                  >
                    解除
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p>登録はありません</p>
          )}
          {after && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setAfter(undefined)}
            >
              最初のページ
            </Button>
          )}
          {data.next && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setAfter(data.next ?? undefined)}
            >
              次のページ
            </Button>
          )}
        </>
      )}
    </section>
  );
}

export function PlayerPanel({
  world,
  player,
  needs,
  dailySp,
  screen,
  history,
  sceneId,
  notices,
  bundlePlay,
  knownPeople,
}: {
  world: string;
  player: Character;
  knownPeople: Character[];
  needs: z.infer<typeof Needs>;
  dailySp: { remaining: number; limit: number } | undefined;
  screen: Screen;
  history: ReactNode;
  sceneId?: string;
  bundlePlay: BundlePlay;
  notices: {
    unread: number;
    items: z.infer<typeof PlayerNotices>["notices"] | undefined;
    loading: boolean;
    error: unknown;
    read: () => void;
    category: NoticeFilter;
    choose: (category: NoticeFilter) => void;
  };
}) {
  const { belongings, own, past } = screen;
  const visible = useSyncExternalStore(
    watchVisibility,
    () => document.visibilityState !== "hidden",
  );
  return (
    <>
      <div className="play-profile">
        <CharacterBadge {...player}>
          {needs.map(({ id, label, turns, remaining, active }) => (
            <span key={id} className="play-need">
              {label} 残り{remaining}/{turns}
              {active && "（発生中）"}
            </span>
          ))}
          {dailySp && (
            <span className="play-need">
              SP 残り{dailySp.remaining}/{dailySp.limit}
            </span>
          )}
        </CharacterBadge>
      </div>
      <Tabs.Root defaultValue={sceneId ? "past" : "profile"}>
        <Tabs.List className="play-tabs" aria-label="プレイヤー情報の種類">
          <Tabs.Trigger value="npc-base-list">NPC専用リスト</Tabs.Trigger>
          {Object.entries(tabs).map(([key, label]) => (
            <Tabs.Trigger key={key} value={key}>
              {label}
              {key === "notices" && notices.unread > 0 && (
                <span className="play-unread ml-1">
                  <span className="sr-only">未読 {notices.unread}件</span>
                  <span aria-hidden="true">{notices.unread}</span>
                </span>
              )}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="profile">
          <TextList
            items={own.profile.map(profiled)}
            empty="プロフィールの記録がありません"
          />
        </Tabs.Content>
        <Tabs.Content value="states">
          <TextList
            items={own.states.map(folded)}
            empty="現在の状態はありません"
          />
        </Tabs.Content>
        <Tabs.Content value="items">
          {belongings?.capacity && (
            <p className="muted">
              使用枠 {belongings.capacity.usedSlots}/
              {belongings.capacity.limitSlots}
              {belongings.capacity.attachLimit !== undefined &&
                ` ・ 装備 ${belongings.capacity.attachedCount}/${belongings.capacity.attachLimit}`}
            </p>
          )}
          <InventoryList
            world={world}
            actor={own.actorId}
            items={belongings?.items ?? []}
            empty="所持品はありません"
            showDescription
          />
        </Tabs.Content>
        <Tabs.Content value="storage">
          {belongings?.storages.length ? (
            belongings.storages.map((storage, i) => (
              <StorageInventory
                world={world}
                actor={own.actorId}
                storage={storage}
                play={bundlePlay}
                key={storage.id ?? i}
              />
            ))
          ) : (
            <p className="muted">利用できる保管先はありません</p>
          )}
        </Tabs.Content>
        <Tabs.Content value="skills">
          {belongings?.skillCapacity && (
            <p>
              使用枠 {belongings.skillCapacity.usedSlots}/
              {belongings.skillCapacity.limitSlots}
            </p>
          )}
          <SkillList
            world={world}
            actor={own.actorId}
            skills={belongings?.skills ?? []}
          />
        </Tabs.Content>
        <Tabs.Content value="past">
          {sceneId && (
            <Link
              to="/worlds/$id/play"
              params={{ id: world }}
              search={{ actorId: player.actorId }}
              className="text-link"
            >
              現在のログへ
            </Link>
          )}
          {past.length ? (
            <ul className="play-list">
              {past.map((entry) => (
                <li key={entry.sceneId}>
                  <Link
                    to="/worlds/$id/play"
                    params={{ id: world }}
                    search={{ actorId: player.actorId, sceneId: entry.sceneId }}
                    aria-current={
                      sceneId === entry.sceneId ? "page" : undefined
                    }
                    className="text-link"
                  >
                    <time dateTime={entry.startedAt}>
                      {realTime(entry.startedAt)}
                    </time>{" "}
                    開始
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">終了したプレイはありません</p>
          )}
          <details className="play-individual-history">
            <summary>本人のこれまでの履歴</summary>
            {history}
          </details>
        </Tabs.Content>
        <Tabs.Content value="npc-base-list">
          {visible && (
            <NpcBaseListPanel
              key={`${world}:${player.actorId}`}
              world={world}
              actorId={player.actorId}
              known={knownPeople}
            />
          )}
        </Tabs.Content>
        <Tabs.Content value="notices">
          <label>
            通知の種類{" "}
            <select
              value={notices.category}
              disabled={notices.loading}
              onChange={(event) =>
                notices.choose(event.target.value as NoticeFilter)
              }
            >
              {Object.entries(noticeCategories).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {notices.category && (
            <p className="muted">
              種類を確かめられない通知は「全部」で読めます
            </p>
          )}
          {notices.loading && <Notice>通知を読み込んでいます</Notice>}
          {notices.error != null && <Problem error={notices.error} />}
          <NoticeList items={notices.items} />
          <Button
            type="button"
            disabled={notices.loading}
            onClick={notices.read}
          >
            通知を読む
          </Button>
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}

export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return now;
}

function TurnClock({ since }: { since: string }) {
  const now = useNow();
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const duration = [Math.floor(seconds / 60), seconds % 60]
    .map((value) => value.toString().padStart(2, "0"))
    .join(":");
  return (
    <span className="turn-clock" aria-label={`手番の経過時間 ${duration}`}>
      {duration}
    </span>
  );
}

export function SessionPanel({
  world,
  people,
  screen,
  turn,
  turnStartedAt,
}: {
  world: string;
  people: Character[];
  screen: Screen;
  turn?: string | null | undefined;
  turnStartedAt?: string | undefined;
}) {
  const profiles = new Map(
    [screen.own, ...screen.people].map((person) => [person.actorId, person]),
  );
  return (
    <>
      <h2>登場人物</h2>
      <SessionPeople
        people={people.map((person) => ({
          ...person,
          profile: profiles.get(person.actorId)?.profile ?? [],
          states: profiles.get(person.actorId)?.states ?? [],
        }))}
        turn={turn}
        turnStartedAt={turnStartedAt}
      />
      <Companions
        world={world}
        actor={screen.own.actorId}
        companions={screen.companions}
      />
      <SessionPlace {...screen} world={world} actor={screen.own.actorId} />
    </>
  );
}

const watchVisibility = (change: () => void) => {
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
};

// 本人の同行NPC。同行を終えると画面の照会で一覧から消え、開いている詳細も閉じる（ADR-245）。
function Companions({
  world,
  actor,
  companions,
}: InventoryViewer & Pick<Screen, "companions">) {
  if (!companions.length) return null;
  return (
    <>
      <h2>同行NPC</h2>
      <ul>
        {companions.map(({ targetId, name, mode }) => (
          <li key={targetId} className="session-place">
            <span>
              {name}（{mode === "wait" ? "待機中" : "追従中"}）
            </span>
            <CompanionDialog
              world={world}
              actor={actor}
              npc={targetId}
              name={name}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

// 背面では照会が止まるので、背面に回った時点で詳細の内容を消し、戻ってから読み直す。
function CompanionDialog({
  world,
  actor,
  npc,
  name,
}: InventoryViewer & { npc: string; name: string }) {
  const [open, setOpen] = useState(false);
  const visible = useSyncExternalStore(
    watchVisibility,
    () => document.visibilityState !== "hidden",
  );
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${name}の詳細`}
        >
          詳細
        </Button>
      </Dialog.Trigger>
      <PanelDialog title={name}>
        {visible && (
          <CompanionInfo
            world={world}
            actor={actor}
            npc={npc}
            close={() => setOpen(false)}
          />
        )}
      </PanelDialog>
    </Dialog.Root>
  );
}

// 画面の照会が止まっていても古い内容を残さないよう、開いている間は読み直し、一度でも読めなければ消す。
function CompanionInfo({
  world,
  actor,
  npc,
  close,
}: InventoryViewer & { npc: string; close: () => void }) {
  const query = useQuery({
    queryKey: ["companion", world, actor, npc],
    queryFn: async ({ signal }) =>
      (
        await api
          .GET("/api/worlds/{id}/companion", {
            params: {
              path: { id: world },
              query: { actorId: actor, targetId: npc },
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          })
          .catch((error: unknown) => {
            // 404がここへ届くのは、旧版のサーバーに経路がないときだけ。
            if (error instanceof ApiFailure && error.status === 404) close();
            throw error;
          })
      ).data!,
    refetchInterval: 5000,
    retry: false,
    gcTime: 0,
    networkMode: "always",
  });
  if (query.error)
    return (
      <Problem
        error={
          new Error(
            "残りSP・欲求・所持品・技能を取得できません。開いている間は自動で読み直します。",
          )
        }
      />
    );
  // 開く前や背面に回る前の内容が保存に残っていても使わない。
  if (!query.data || !query.isFetchedAfterMount)
    return <p role="status">同行NPCの情報を読み込み中…</p>;
  const { remainingSp, needs, items, skills } = query.data;
  return (
    <>
      <p className="muted">
        {realTime(new Date(query.dataUpdatedAt).toISOString())} 時点
      </p>
      <p>SP 残り{remainingSp}</p>
      <h3>欲求</h3>
      {needs?.length ? (
        <ul className="play-list">
          {needs.map(({ label, turns, remaining }, i) => (
            <li key={i}>
              {remaining === undefined
                ? `${label} 残りの記録がありません（最大${turns}）`
                : `${label} 残り${remaining}/${turns}`}
            </li>
          ))}
        </ul>
      ) : (
        // 欲求を返さない旧版のサーバーでは、定義がないとは言えない。
        <p className="muted">
          {needs ? "この世界に欲求の定義はありません" : "欲求を取得できません"}
        </p>
      )}
      <h3>所持品</h3>
      <TextList
        items={items.map((item) => ({ text: itemText(item) }))}
        empty="所持品はありません"
      />
      <h3>技能</h3>
      {skills.length ? (
        <ul className="play-list">
          {skills.map(({ id, name, text }) => {
            const body = text ? (
              <RichText text={text} />
            ) : (
              <p className="muted">説明の記録がありません</p>
            );
            return (
              <li key={id}>
                {name ? (
                  <details>
                    <summary>{name}</summary>
                    {body}
                  </details>
                ) : (
                  body
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">技能の記録がありません</p>
      )}
    </>
  );
}

// 同じ場所にいる別のセッションの人物を20人ずつ、前後のページへ移りながら見せる。
function PlacePeople({
  world,
  actor,
  spectate,
}: InventoryViewer & { spectate?: boolean | undefined }) {
  const [pages, setPages] = useState<string[]>([]);
  const after = pages.at(-1);
  const query = $api.useQuery(
    "get",
    "/api/worlds/{id}/place/people",
    {
      params: {
        path: { id: world },
        query: {
          actorId: actor,
          ...(after && { after }),
          ...(spectate && { view: "spectate" as const }),
        },
      },
    },
    { placeholderData: keepPreviousData },
  );
  if (query.error) return <Problem error={query.error} />;
  if (!query.data) return <p role="status">人物を読み込み中…</p>;
  const { people, next } = query.data;
  return (
    <>
      {people.length ? (
        <SessionPeople people={people} />
      ) : (
        <p className="muted">別のセッションにいる人物は見当たりません</p>
      )}
      <div className="flex justify-between">
        <Button
          size="sm"
          variant="outline"
          disabled={!pages.length || query.isFetching}
          onClick={() => setPages(pages.slice(0, -1))}
        >
          前へ
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!next || query.isFetching}
          onClick={() => setPages([...pages, next!])}
        >
          次へ
        </Button>
      </div>
    </>
  );
}

// 現在地の名前と、隣接する場所・今の環境・同じ場所の別のセッションの人物を開くボタン。
// 観戦画面でも同じ表示を使う。プレイ画面では、現在地に付いた状態の一覧も開ける（#1197）。
export function SessionPlace({
  place,
  placeId,
  neighbors,
  environment,
  world,
  actor,
  spectate,
}: Pick<Screen, "place" | "placeId" | "neighbors" | "environment"> &
  Partial<InventoryViewer> & { spectate?: boolean }) {
  const list = (items: { text: string }[]) => (
    <TextList items={items} empty="隣接する場所の記録がありません" />
  );
  const panels = [
    place && {
      title: "隣接する場所",
      icon: <DiagramFlowHorizontal />,
      content: list(neighbors.map(({ label }) => ({ text: label }))),
    },
    place &&
      world &&
      actor && {
        title: "同じ場所にいる別セッションの人物",
        icon: <UserGroup />,
        content: (
          <PlacePeople world={world} actor={actor} spectate={spectate} />
        ),
      },
    placeId &&
      world &&
      actor && {
        title: "場所の状態",
        icon: <ClipboardList />,
        content: (
          <ItemDescription
            world={world}
            actor={actor}
            item={placeId}
            empty="状態は記録されていません。"
          />
        ),
      },
    environment && {
      title: "環境",
      icon: <CloudSun />,
      content: list(
        [environment.series, ...environment.text.split("\n")].map((text) => ({
          text,
        })),
      ),
    },
  ].filter((panel) => !!panel);
  return (
    <>
      <h2>現在地</h2>
      <div className="session-place">
        <span>{place ?? "現在地は未確定です"}</span>
        <span className="session-place-actions">
          {panels.map(({ title, icon, content }) => (
            <Dialog.Root key={title}>
              <Dialog.Trigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="play-icon"
                  aria-label={title}
                  title={title}
                >
                  {icon}
                </Button>
              </Dialog.Trigger>
              <PanelDialog title={title}>{content}</PanelDialog>
            </Dialog.Root>
          ))}
        </span>
      </div>
    </>
  );
}

// 観戦画面でも同じ一覧で、各人物のプロフィールと状態を開ける。
export function SessionPeople({
  people,
  turn,
  turnStartedAt,
}: {
  people: (Character & { profile: string[]; states: string[] })[];
  turn?: string | null | undefined;
  turnStartedAt?: string | undefined;
}) {
  return (
    <>
      <Tooltip.Provider>
        <ol className="session-people">
          {people.map((person) => {
            const active = turn === person.actorId;
            const label = characterName(person);
            return (
              <li key={person.actorId} className="session-person">
                <Dialog.Root>
                  <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                      <Dialog.Trigger asChild>
                        <button
                          type="button"
                          className="session-person-button"
                          aria-current={active ? "true" : undefined}
                          aria-label={
                            active
                              ? `${label}のプロフィール（手番中）`
                              : `${label}のプロフィール`
                          }
                        >
                          <CharacterAvatar {...person} />
                          {!!person.count && person.count > 1 && (
                            <span className="record-meta">×{person.count}</span>
                          )}
                        </button>
                      </Dialog.Trigger>
                    </Tooltip.Trigger>
                    <Tooltip.Portal>
                      <Tooltip.Content className="play-tooltip" sideOffset={6}>
                        {label}
                      </Tooltip.Content>
                    </Tooltip.Portal>
                  </Tooltip.Root>
                  <PanelDialog title={<CharacterBadge {...person} />}>
                    <h3>プロフィール</h3>
                    <TextList
                      items={person.profile.map(profiled)}
                      empty="閲覧できるプロフィールがありません"
                    />
                    <h3>状態</h3>
                    <TextList
                      items={person.states.map(folded)}
                      empty="閲覧できる状態はありません"
                    />
                  </PanelDialog>
                </Dialog.Root>
                {active &&
                  (turnStartedAt ? (
                    <TurnClock key={turnStartedAt} since={turnStartedAt} />
                  ) : (
                    <span
                      className="turn-clock"
                      aria-label="手番開始時刻の記録なし"
                    >
                      --:--:--
                    </span>
                  ))}
              </li>
            );
          })}
        </ol>
      </Tooltip.Provider>
    </>
  );
}
