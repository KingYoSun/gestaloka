import { memo, useEffect, useEffectEvent, useState, useRef } from "react";
import { Check, Copy, Inbox, PenLine } from "lucide-react";
import { z } from "zod";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  BrowserSessionStatus,
  ChooseCommand,
  ItemOutcome,
  PlayerPlayCommand,
  PlayerCharacter,
  requiredTemplate,
  type PlaySelection,
  stateNote,
} from "@gestaloka/contracts";
import type { paths } from "@gestaloka/contracts/http";
import { useView } from "./analytics.js";
import { $api, api, ApiFailure, errorMessage, pendingKey } from "./api.js";
import { usePending } from "./forms.js";
import { Button } from "./components/ui/button.js";
import { Textarea } from "./components/ui/textarea.js";
import { Notice, Problem } from "./presentation.js";
import { PlayCommandEditor, templates } from "./PlayCommandEditor.js";
import { PlayApplications } from "./PlayApplications.js";
import { ReceivingSlots } from "./ReceivingSlots.js";
import { RichText } from "./RichText.js";
import { History, type HistoryHandle } from "./History.js";
import { Link, useRouter } from "@tanstack/react-router";
import {
  Belongings,
  BookButton,
  itemText,
  inventoryItemText,
  Needs,
  PlayLayout,
  PlayLog,
  PlayLogRows,
  PlayerPanel,
  NoticeList,
  type NoticeFilter,
  PlayScreen,
  realTime,
  SessionPanel,
} from "./play-panels.js";

const TextNode = z.object({ text: z.string() });
const DiceMessages = z.array(z.string());
// 予約に結び付けた申請で、要件が進んだかどうかと理由（#1129）。文のない旧い記録は表示しない。
const Advanced = z.object({ message: z.string() }).optional().catch(undefined);
const SessionCommand = PlayerPlayCommand.or(ChooseCommand);
const PendingCommand = SessionCommand.or(
  z.object({
    body: SessionCommand,
    expectedSp: z.number().int().nonnegative(),
  }),
);
// 判定中と断られた申請。unanswered は、まだ応答を受け取っていない送信。残っていれば、実行済みかもしれない。
const Held = z.object({
  body: SessionCommand,
  expectedSp: z.number().int().nonnegative().optional(),
  unanswered: z.array(z.string()),
});
type HeldItem = z.infer<typeof Held>;
// 状態もSPも変えない照会。断られても、もう一度押せば済む。観察は人物などの出現を伴うので含めない。
const reads = new Set([
  "search",
  "applications",
  "companion-status",
  "storage-list",
  "storage-history",
  "blueprint-list",
  "blueprint-show",
  "blueprint-templates",
]);
const commandNames: Record<string, string> = {
  say: "発言する",
  comment: "ターンコメントを付ける",
  "end-turn": "手番を終える",
  start: "プレイを始める",
  leave: "セッションを離れて続ける",
  finish: "自分のプレイを終了する",
  contact: "相手に声をかける",
  receive: "受領を判断する",
  withdraw: "申し出を取り下げる",
  exchange: "品を交換する",
  offer: "品を渡す",
  memo: "メモを書く",
  "home-set": "現在地をHomeにする",
  "companion-wait": "NPCをここに残す",
  apply: "品や状態を動かす",
};
const commandName = (body: z.infer<typeof SessionCommand>): string => {
  if (body.command === "choose" && body.direct) return commandName(body.direct);
  if (body.command === "say" && body.mode === "nonverbal")
    return "発声せずに行動する";
  const key = body.command === "choose" ? body.template : body.command;
  return { ...commandNames, ...templates }[key] ?? `プレイコマンド（${key}）`;
};
// 要求IDと見積もりの版を除いた、申請の内容。
const contentOf = (body: z.infer<typeof SessionCommand>) =>
  JSON.stringify(body, (key, value: unknown) =>
    key === "requestId" || key === "revision"
      ? undefined
      : key === "evidence" && Array.isArray(value)
        ? value.toSorted()
        : value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort())
          : value,
  );
const requestStatus = (
  id: string,
  actorId: string | undefined,
  requestId: string,
) =>
  $api.queryOptions("get", "/api/worlds/{id}/session/requests/{requestId}", {
    params: {
      path: { id, requestId },
      query: actorId ? { actorId } : {},
    },
  });
// 結果が保存済みで、送り直しても新しく実行しない。
const settled = (result?: { state: string }) =>
  !!result && result.state !== "pending" && result.state !== "unresolved";
// 受け付けたが実行しておらず、SPも動いていない。
const untouched = (result?: {
  state: string;
  sp?: { reserved: number; spent: number };
}) =>
  result?.state === "unresolved" && !result.sp?.reserved && !result.sp?.spent;
const Material = z.object({
  node: TextNode.optional(),
  states: z
    .array(
      z.object({
        node: TextNode,
        lifetime: z.string().optional(),
        relation: z.object({ release: z.string().optional() }).optional(),
      }),
    )
    .optional(),
  interpretations: z.array(z.object({ node: TextNode })).optional(),
  locations: z.array(TextNode).optional(),
  subjects: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        contactAvailable: z.boolean(),
        otherSessionId: z.string().optional(),
      }),
    )
    .optional(),
  belongings: Belongings.optional(),
});
const SearchResult = z.object({
  material: Material,
  appearanceText: z.string().optional(),
  action: z.object({ command: z.string().optional() }).optional(),
  arriving: z
    .array(z.object({ items: Belongings.shape.items, dueAt: z.iso.datetime() }))
    .optional(),
  // next は多段の予約だけに付く。ない行は表示しない。
  pendingStates: z
    .array(
      z.object({
        text: z.string(),
        request: z.string().optional(),
        next: z.string().optional(),
        completedStages: z
          .array(z.object({ text: z.string(), at: z.iso.datetime() }))
          .default([]),
      }),
    )
    .default([]),
});
const View = z.object({
  sessionId: z.string().optional(),
  sceneId: z.string().optional(),
  viewerId: z.string(),
  aiControlled: z.boolean().optional(),
  actorId: z.string().nullish(),
  home: z.object({ placeId: z.uuid(), name: z.string() }).optional(),
  departureFollowers: z
    .array(z.object({ targetId: z.uuid(), name: z.string() }))
    .default([]),
  turnStartedAt: z.string().optional(),
  screen: PlayScreen,
  needs: Needs,
  dailySp: z
    .object({
      remaining: z.number(),
      limit: z.number(),
      resetsAt: z.iso.datetime(),
    })
    .optional(),
  callsUsed: z.number().optional(),
  callsLimit: z.number().optional(),
  unreadNotices: z.number().optional(),
  commentUsed: z.boolean().optional(),
  result: z.unknown().optional(),
  before: z.string().nullish(),
  members: z
    .array(z.object({ actorId: z.string(), sceneId: z.string() }))
    .default([]),
  characters: z.array(PlayerCharacter).default([]),
  receiving: z
    .object({
      applicationId: z.string(),
      text: z.string().optional(),
      preview: z.array(z.string()).optional(),
      progress: z
        .object({
          approved: z.number(),
          declined: z.number(),
          pending: z.number(),
        })
        .optional(),
      deadline: z.string(),
    })
    .nullable()
    .optional(),
  legacy: z
    .array(
      z.object({
        id: z.string(),
        payload: z.object({
          text: z.string().optional(),
          receipts: z.array(z.object({ text: z.string() })).optional(),
        }),
      }),
    )
    .default([]),
  entries: z
    .array(
      z.object({
        id: z.string(),
        recordedAt: z.string().nullish(),
        payload: z.object({
          entries: z
            .array(
              z.object({
                actorId: z.string(),
                label: z.string().optional(),
                input: z.string(),
                result: z
                  .object({
                    state: z.string().optional(),
                    action: z
                      .object({ command: z.string().optional() })
                      .optional(),
                    effectState: z.string().optional(),
                    items: z.array(ItemOutcome).optional(),
                    outcome: z.object({ success: z.boolean() }).optional(),
                    dice: DiceMessages.optional(),
                    advanced: Advanced,
                    thresholdReasons: DiceMessages.optional(),
                    diceReasons: DiceMessages.optional(),
                    learningReasons: DiceMessages.optional(),
                  })
                  .passthrough(),
              }),
            )
            .optional(),
          comment: z.string().optional(),
          observation: z.string().optional(),
          reason: z.string().optional(),
          receiptResult: z.object({ message: z.string() }).optional(),
          state: z.string().optional(),
          transition: z
            .object({ at: z.string(), message: z.string() })
            .optional(),
        }),
      }),
    )
    .default([])
    // 同席者から見えない行動の写しなど、表示文のない記録は行にしない。
    .transform((rows) =>
      rows.filter(
        ({ payload: p }) =>
          p.entries?.length ||
          p.comment ||
          p.reason ||
          p.receiptResult ||
          p.transition,
      ),
    ),
});
type Session = z.infer<typeof View>;
const parseView = (data: unknown) => View.parse(data);
// 出目は常に見せ、GMが成功上限や有利・不利を決めた根拠は開いたときだけ読む。
function JudgmentReasons({ messages }: { messages: string[] }) {
  return messages.length ? (
    <details className="judgment-reasons">
      <summary>GM判定の根拠</summary>
      {messages.map((message, i) => (
        <p className="muted" key={i}>
          {message}
        </p>
      ))}
    </details>
  ) : null;
}
// 取得のたびに同じ内容の行は同じ参照になるため、追加された記録だけを描画する。
const LogRow = memo(function LogRow({
  row,
  characters,
}: {
  row: Session["entries"][number];
  characters: Session["characters"];
}) {
  const name = (id: string) => characters.find((c) => c.actorId === id)?.name;
  return (
    <>
      {row.payload.entries?.map((entry, i) => (
        <div key={i}>
          <p className="record-meta">
            {entry.label ?? name(entry.actorId) ?? "参加者"}
          </p>
          <RichText text={entry.input} />
          {entry.result.dice?.map((message, i) => (
            <p className="muted" key={i}>
              {message}
            </p>
          ))}
          {entry.result.advanced && (
            <p className="muted">{entry.result.advanced.message}</p>
          )}
          <JudgmentReasons
            messages={[
              ...(entry.result.thresholdReasons ?? []),
              ...(entry.result.learningReasons ?? []),
              ...(entry.result.diceReasons ?? []),
            ]}
          />
          {!row.payload.observation &&
            entry.result.action?.command !== "oppose" &&
            entry.result.outcome?.success !== false && (
              <p className="muted">
                結果：
                {entry.result.outcome
                  ? (entry.result.effectState ?? "成立しました")
                  : entry.result.state === "rejected"
                    ? "拒否しました"
                    : entry.result.state === "failed"
                      ? "成立しませんでした"
                      : entry.result.state === "receiving"
                        ? "受領判断中です"
                        : entry.result.state === "pending"
                          ? "管理者の許可待ちです"
                          : "受理しました"}
              </p>
            )}
          {entry.result.items?.map((item) => (
            <div key={item.itemId}>
              <span>
                {item.label}
                {item.count ? ` ×${item.count}` : ""}〈{item.itemId}〉
              </span>
              {item.consumed && (
                <p>
                  消費
                  {item.remaining !== undefined
                    ? `（残り ×${item.remaining}）`
                    : ""}
                  {item.leaves ? `（${item.leaves}が残った）` : ""}
                </p>
              )}
              {item.holding && (
                <p>
                  {item.holding.fromId
                    ? (name(item.holding.fromId) ?? item.holding.fromId)
                    : "なし"}{" "}
                  → {name(item.holding.toId) ?? item.holding.toId}
                </p>
              )}
            </div>
          ))}
        </div>
      ))}
      {row.payload.comment && <p>ターンコメント：{row.payload.comment}</p>}
      {row.payload.reason && <p>{row.payload.reason}</p>}
      {row.payload.receiptResult && (
        <RichText text={row.payload.receiptResult.message} />
      )}
      {row.payload.transition && (
        <p className="record-meta">{row.payload.transition.message}</p>
      )}
    </>
  );
});
function SpectatorShare({ world, actor }: { world: string; actor: string }) {
  const settings = $api.useQuery("get", "/api/account/spectating");
  const router = useRouter();
  const [result, setResult] = useState<"copied" | "failed">();
  if (settings.error || !settings.data?.public) return null;
  async function copy() {
    try {
      const { href } = router.buildLocation({
        to: "/worlds/$id/watch/$actorId",
        params: { id: world, actorId: actor },
      });
      await navigator.clipboard.writeText(new URL(href, location.origin).href);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }
  return (
    <>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="play-icon"
        aria-label="観戦URLをコピー"
        title="観戦URLをコピー"
        onClick={() => void copy()}
      >
        {result === "copied" ? <Check /> : <Copy />}
      </Button>
      <span role="status" className="sr-only">
        {result === "copied" && "観戦URLをコピーしました。"}
      </span>
      {result === "failed" && (
        <p
          role="alert"
          className="fixed inset-x-4 top-4 z-50 ml-auto w-fit rounded-lg border bg-popover px-4 py-3 text-sm text-destructive shadow-md"
        >
          観戦URLをコピーできませんでした。
        </p>
      )}
    </>
  );
}
function PersonalMaterial({
  value,
  contact,
  disabled,
}: {
  value: unknown;
  contact: (id: string) => void;
  disabled: boolean;
}) {
  const {
    material: data,
    appearanceText,
    action,
    arriving,
    pendingStates,
  } = SearchResult.parse(value);
  const inProgress = pendingStates.filter((x) => x.next);
  const texts = [
    data.node?.text,
    ...(data.states ?? []).map(
      (x) =>
        x.node.text +
        stateNote({ lifetime: x.lifetime, release: x.relation?.release }),
    ),
    ...(data.interpretations ?? []).map((x) => x.node.text),
    ...(data.locations ?? []).map((x) => x.text),
    data.belongings?.capacity &&
      `手持ちの使用枠 ${data.belongings.capacity.usedSlots}/${data.belongings.capacity.limitSlots}`,
    ...(data.belongings?.items ?? []).map(inventoryItemText),
    ...(data.belongings?.storages ?? []).flatMap((x) => [
      x.capacity
        ? `${x.label}（使用枠 ${x.capacity.usedSlots}/${x.capacity.limitSlots}）`
        : x.label,
      ...x.items.map(inventoryItemText),
      ...x.bundles.map(
        (bundle) => `${bundle.label} · ${bundle.itemCount}点 · 1枠`,
      ),
    ]),
    data.belongings?.skillCapacity &&
      `技能の使用枠 ${data.belongings.skillCapacity.usedSlots}/${data.belongings.skillCapacity.limitSlots}`,
    ...(data.belongings?.skills ?? []).map((x) => x.text),
  ].filter(Boolean);
  return (
    <details className="rounded-lg border bg-secondary p-4" open>
      <summary>
        {action?.command === "observe"
          ? "自分への観察結果"
          : "自分への検索結果"}
      </summary>
      <p className="muted">
        {appearanceText
          ? "資料は本人にだけ表示されます。出現の描写はセッションのチャットにも表示されます。"
          : "検索した時点の情報です。セッションのチャットには共有されません。"}
      </p>
      {appearanceText && <RichText text={appearanceText} />}
      {texts.map((text, i) => (
        <RichText key={i} text={text!} />
      ))}
      {!!arriving?.length && (
        <section className="mt-3">
          <h3>届く予定</h3>
          <ul className="play-list">
            {arriving.map(({ items, dueAt }, i) => (
              <li key={i}>
                {items.map(itemText).join("、")}（
                <time dateTime={dueAt}>{realTime(dueAt)}</time>）
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!inProgress.length && (
        <section className="mt-3">
          <h3>段階を踏む予約</h3>
          <ul className="play-list">
            {inProgress.map((x, i) => (
              <li key={i}>
                {x.request && <p>{x.request}</p>}
                {x.completedStages.map((stage, j) => (
                  <p key={j}>
                    済み：{stage.text}（
                    <time dateTime={stage.at}>{realTime(stage.at)}</time>）
                  </p>
                ))}
                <p>今の段：{x.text}</p>
                <p>次にすること：{x.next}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {data.subjects?.map((x) => (
        <div
          className="flex items-center justify-between gap-3 py-2"
          key={x.id}
        >
          <span>
            {x.text}
            {x.otherSessionId && "（別のセッション）"}
          </span>
          {x.contactAvailable && (
            <Button disabled={disabled} onClick={() => contact(x.id)}>
              会話に合流する
            </Button>
          )}
        </div>
      ))}
    </details>
  );
}
// 断られた申請を別に残し、サーバーでの状況と、再送すると何が起きるかを示す。ほかの操作は妨げない（ADR-242）。
function HeldRequest({
  id,
  actorId,
  held: { body, expectedSp, unanswered },
  disabled,
  resend,
  close,
}: {
  id: string;
  actorId?: string | undefined;
  held: HeldItem;
  disabled: boolean;
  resend: () => void;
  close: () => void;
}) {
  const { data, error } = useQuery({
    ...requestStatus(id, actorId, body.requestId),
    refetchInterval: 2000,
  });
  const result = error ? undefined : data;
  const cost = expectedSp === undefined ? "" : `（最大 ${expectedSp} SP）`;
  const run = `同じ申請を再送する${cost}`;
  const state: { message: string; label?: string; closable?: true } = settled(
    result,
  )
    ? {
        message:
          "サーバーに結果があります。表示しても、新しく実行せず、SPも使いません。",
        label: "結果を表示する",
      }
    : result?.state === "pending"
      ? result.phase === "judging"
        ? {
            message:
              "サーバーで処理しています。状況を自動で確かめ、終わるとこの案内が変わります。",
          }
        : {
            message: `サーバーで確定を待っています。状況を自動で確かめ、終わるとこの案内が変わります。長く変わらないときは、再送すると続きを確かめ、まだならここで実行します${cost}。`,
            label: run,
          }
      : !unanswered.length && untouched(result)
        ? {
            message: `まだ実行していません。SPも使っていません。再送すると、ここで初めて実行します${cost}。閉じると画面から消えます。サーバーの処理を取り消す操作ではありません。`,
            label: run,
            closable: true,
          }
        : {
            message: `実行したかどうかを確認できていません。再送すると、実行済みなら結果を表示し、まだならここで実行します${cost}。`,
            label: run,
          };
  return (
    <section
      aria-label="保留した申請"
      className="grid gap-2 rounded-lg border bg-secondary p-4"
    >
      <p>
        保留した申請：
        {[
          commandName(body),
          ...(body.command === "choose"
            ? [body.picks.title, body.picks.property]
            : ["text" in body && body.text]),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <p role="status">{state.message}</p>
      <div className="flex flex-wrap gap-2">
        {state.label && (
          <Button disabled={disabled} onClick={resend}>
            {state.label}
          </Button>
        )}
        {state.closable && (
          <Button variant="outline" onClick={close}>
            再送せずに閉じる
          </Button>
        )}
      </div>
    </section>
  );
}
export function BotSession({
  id,
  actorId,
  sceneId,
}: {
  id: string;
  actorId?: string;
  sceneId?: string;
}) {
  const [text, setText] = useState(""),
    [passTo, setPassTo] = useState(""),
    [searchResult, setSearchResult] = useState<unknown>(),
    [before, setBefore] = useState<string>();
  const history = useRef<HistoryHandle>(null);
  const editorRequest = useRef<string>(null);
  const [pending, save] = usePending(
    pendingKey(`${id}:${actorId ?? "selected"}`, "bot-turn"),
    PendingCommand,
  );
  const heldKey = pendingKey(`${id}:${actorId ?? "selected"}`, "bot-held");
  const [held, hold, readHeld] = usePending(heldKey, z.array(Held));
  const syncHeld = useEffectEvent((event: StorageEvent) => {
    if (event.key === heldKey) readHeld();
  });
  useEffect(() => {
    const listen = (event: StorageEvent) => syncHeld(event);
    window.addEventListener("storage", listen);
    return () => window.removeEventListener("storage", listen);
  }, []);
  const client = useQueryClient();
  // ほかの画面と共有する保留。変える直前に読み直し、この要求の分だけを差し替える。
  const kept = (requestId: string) =>
    readHeld()?.find(({ body }) => body.requestId === requestId);
  const holdOnly = (requestId: string, item?: HeldItem) =>
    hold([
      ...(readHeld() ?? []).filter(({ body }) => body.requestId !== requestId),
      ...(item ? [item] : []),
    ]);
  const latest = (requestId: string) =>
    client
      .fetchQuery(requestStatus(id, actorId, requestId))
      .catch(() => undefined);
  const closeHeld = async (requestId: string) => {
    // 閉じる申請が断られた理由だけを消し、別の操作の経過と結果は残す。
    if (mutation.variables?.body.requestId === requestId) mutation.reset();
    const status = await latest(requestId);
    const item = kept(requestId);
    if (!item || item.unanswered.length || !untouched(status)) return;
    holdOnly(requestId);
  };
  const query = $api.useQuery(
    "get",
    "/api/worlds/{id}/session",
    {
      params: {
        path: { id },
        query: {
          view: "screen",
          ...(actorId ? { actorId } : {}),
          ...(sceneId ? { sceneId } : {}),
          ...(before ? { before } : {}),
        },
      },
    },
    {
      refetchInterval: 1000,
      select: parseView,
      placeholderData: keepPreviousData,
    },
  );
  const mutation = $api.useMutation("post", "/api/worlds/{id}/session"),
    choices = $api.useMutation("post", "/api/worlds/{id}/session/choices"),
    view = query.data;
  const [choiceError, setChoiceError] = useState<Error>();
  useView("own_player_view", view && id);
  // 取得時に既読になるため、プレイヤーが通知を読む操作で取得する。
  const waiting = $api.useMutation("post", "/api/worlds/{id}/waiting");
  const notices = $api.useMutation("get", "/api/worlds/{id}/notices", {
    onSuccess: () => void query.refetch(),
  });
  const filtered = useMutation({
    mutationFn: async (query: {
      actorId: string;
      category: Exclude<NoticeFilter, "">;
    }) => {
      // 旧版のサーバーでは絞り込みの経路がなく、本人を示さない404で画面が閉じる。本人を示す応答で先に確かめる。
      const status = BrowserSessionStatus.safeParse(
        (await api.GET("/api/session")).data,
      );
      if (!status.data?.noticeCategories?.includes(query.category))
        throw new Error(
          "今のサーバーでは、この種類での絞り込みを使えません。「全部」を選ぶと読めます。",
        );
      return (
        await api.GET("/api/worlds/{id}/notices/filtered", {
          params: { path: { id }, query },
        })
      ).data;
    },
    onSuccess: () => void query.refetch(),
  });
  const [category, setCategory] = useState<NoticeFilter>("");
  const shownNotices = category ? filtered : notices;
  const submit = async (
    body: z.infer<typeof SessionCommand>,
    expectedSp?: number,
    // 送り直し。応答を失った要求か、保留した要求。
    from?: "lost" | "held",
  ) => {
    const { requestId } = body;
    // 保留と同じ内容を新しい要求IDで送ると、二重に実行されることがある。結果が出た後の繰り返しは止めない。
    if (
      !from &&
      readHeld()?.some(
        (item) =>
          contentOf(item.body) === contentOf(body) &&
          !settled(
            client.getQueryData(
              requestStatus(id, actorId, item.body.requestId).queryKey,
            ),
          ),
      )
    ) {
      setChoiceError(
        new Error(
          "同じ内容の申請を保留しています。新しくは申請していません。「保留した申請」から操作してください。",
        ),
      );
      return false;
    }
    // 保留からの再送は、結果が分かるまで保留に残す。ほかの画面の操作で消えない。
    const attempt = crypto.randomUUID();
    if (from === "held") {
      const item = kept(requestId);
      if (!item) {
        setChoiceError(
          new Error(
            "この保留は、ほかの画面で閉じたか、処理が終わっています。送っていません。",
          ),
        );
        return false;
      }
      holdOnly(requestId, {
        ...item,
        unanswered: [...item.unanswered, attempt],
      });
    } else save(expectedSp === undefined ? body : { body, expectedSp });
    try {
      const result = await mutation.mutateAsync({
        params: {
          path: { id },
          query: {
            ...(actorId ? { actorId } : {}),
            ...(expectedSp === undefined ? {} : { expectedSp }),
          },
        },
        body: body as paths["/api/worlds/{id}/session"]["post"]["requestBody"]["content"]["application/json"],
      });
      if (from === "held") holdOnly(requestId);
      else save(null);
      if (
        (body.command === "search" &&
          (body.query.kind === "self" || body.query.kind === "surroundings")) ||
        (body.command === "observe" && body.query?.kind === "surroundings")
      )
        setSearchResult(result.material === undefined ? undefined : result);
      else if (
        editorRequest.current !== body.requestId &&
        (body.command === "say" || body.command === "comment")
      )
        setText((current) => (current === body.text ? "" : current));
      // 前の記録を見ていても、操作の結果が載る最新の記録へ戻す。
      if (before) setBefore(undefined);
      else await query.refetch();
      history.current?.updated();
      return true;
    } catch (error) {
      if (
        error instanceof ApiFailure &&
        error.status >= 400 &&
        error.status < 500
      ) {
        const judging = error.code === "REQUEST_IN_PROGRESS";
        if (from === "held") {
          // ほかの画面の送信が残っていれば、未実行と確かめるまで消さない。
          const status = judging ? undefined : await latest(requestId);
          const item = kept(requestId);
          const unanswered =
            item?.unanswered.filter((sent) => sent !== attempt) ?? [];
          if (item)
            holdOnly(
              requestId,
              judging || (unanswered.length && !untouched(status))
                ? { ...item, unanswered }
                : undefined,
            );
        } else {
          if (judging && !reads.has(body.command))
            holdOnly(requestId, {
              body,
              expectedSp,
              unanswered: from === "lost" ? [attempt] : [],
            });
          save(null);
        }
      }
      return false;
    }
  };
  const execute = async (
    command: z.infer<typeof SessionCommand>,
    expectedSp?: number,
    from?: "lost" | "held",
  ) => {
    setChoiceError(undefined);
    if (command.command === "choose") return submit(command, expectedSp, from);
    const template = requiredTemplate(command);
    if (template !== "direct" && template !== "travel")
      return submit(command, expectedSp, from);
    const selection: PlaySelection = {
      template,
      requestId: command.requestId,
      evidence: [],
      picks: {},
    };
    try {
      if (template === "direct") selection.direct = command;
      else {
        const op =
          command.command === "apply" &&
          command.action.type === "direct" &&
          command.action.operations.length === 1
            ? command.action.operations[0]
            : undefined;
        const destination =
          op?.type === "locate" && op.subjectId === view?.viewerId
            ? (op.directPlaceId ?? op.aboutIds[0])
            : undefined;
        if (!destination) throw new Error("移動先を選び直してください。");
        selection.picks.destination = destination;
      }
      const preview = await choices.mutateAsync({
        params: {
          path: { id },
          query: { ...(actorId && { actorId }), experiences: "partial" },
        },
        body: selection as paths["/api/worlds/{id}/session/choices"]["post"]["requestBody"]["content"]["application/json"],
      });
      if (
        preview.usedBytes > preview.limitBytes ||
        preview.materialBytes > preview.materialLimitBytes
      )
        throw new Error(
          "申請全体または判定資料が上限を超えたため、申請していません。",
        );
      if (!preview.ready || !preview.revision)
        throw new Error("候補を確認して、もう一度選んでください。");
      if (
        (preview.expectedSp ?? 0) > (expectedSp ?? 0) ||
        (command.command === "draw" && command.versionId !== preview.versionId)
      )
        throw new Error("見積もりが変わりました。もう一度確認してください。");
      return submit(
        { ...selection, command: "choose", revision: preview.revision },
        expectedSp ?? preview.expectedSp,
      );
    } catch (error) {
      setChoiceError(new Error(errorMessage(error)));
      return false;
    }
  };
  const send = (raw?: Record<string, unknown>) => {
    if (pending)
      return "body" in pending
        ? execute(pending.body, pending.expectedSp, "lost")
        : execute(pending, undefined, "lost");
    return execute(
      PlayerPlayCommand.parse({ ...raw, requestId: crypto.randomUUID() }),
    );
  };
  if (
    query.error instanceof ApiFailure &&
    query.error.code === "LEGAL_CONSENT_REQUIRED"
  )
    return (
      <section>
        <h1>通知</h1>
        <Button
          disabled={notices.isPending}
          onClick={() =>
            notices.mutate({
              params: { path: { id }, query: actorId ? { actorId } : {} },
            })
          }
        >
          通知を読む
        </Button>
        {notices.error && <Problem error={notices.error} />}
        <NoticeList items={notices.data?.notices} />
      </section>
    );
  if (!view)
    return query.error ? (
      <>
        <Problem error={query.error} />
        <Button onClick={() => void query.refetch()}>
          プレイログを読み直す
        </Button>
      </>
    ) : (
      <Notice>セッションを読み込んでいます</Notice>
    );
  const unreadNotices = view.unreadNotices ?? 0;
  const readNotices = () => {
    if (shownNotices.isPending) return;
    const { viewerId: actorId } = view;
    if (category) filtered.mutate({ actorId, category });
    else notices.mutate({ params: { path: { id }, query: { actorId } } });
  };
  const personName = (id: string) =>
    view.characters.find((c) => c.actorId === id)?.name ?? id;
  const mine = view.actorId === view.viewerId,
    busy = mutation.isPending || choices.isPending || pending !== null,
    archive =
      !!sceneId &&
      sceneId !==
        view.members.find((m) => m.actorId === view.viewerId)?.sceneId;
  const player = view.characters.find(
    ({ actorId }) => actorId === view.viewerId,
  ) ?? { ...view.screen.own, icon: null };
  // 手番を回せるのは本人と出現個体を除く同席者。相手が一人なら順番どおりと同じになる。
  const passTargets = view.characters.filter(
      (c) => !c.instant && c.actorId !== view.viewerId,
    ),
    nextActor = passTargets.some((c) => c.actorId === passTo) ? passTo : "";
  // 手動で操作する人物の待機を解除し、新しい接触の対象から外す。CLIのdisconnectと同じ。
  const release = view.aiControlled === false && (
    <Button
      variant="outline"
      disabled={busy || waiting.isPending || waiting.data?.active === false}
      onClick={() =>
        waiting.mutate({
          params: { path: { id }, query: { actorId: view.viewerId } },
          body: { active: false },
        })
      }
    >
      {waiting.data?.active === false ? "待機を解除しました" : "待機を解除する"}
    </Button>
  );
  // 新しい記録を上に積むため、現在の状態はログの先頭に置く。
  const state =
    !archive &&
    view.sessionId &&
    (mine
      ? "あなたの手番です"
      : view.actorId
        ? `${personName(view.actorId)}の手番を待っています`
        : "待機中です") + (view.receiving ? "（受領判断中）" : "");
  const audience = z
    .object({
      displayedTo: z.array(z.object({ actorId: z.string(), name: z.string() })),
      pendingFor: z.array(z.object({ actorId: z.string(), name: z.string() })),
    })
    .safeParse(mutation.data?.resultAudience).data;
  const sessionsHere = z
    .object({
      sessions: z.array(
        z.object({ members: z.array(z.object({ name: z.string() })) }),
      ),
      message: z.string(),
    })
    .safeParse(mutation.data?.sessionsHere).data;
  const advanced = Advanced.parse(mutation.data?.advanced);
  const feedback = (
    <>
      {(choiceError || mutation.error) && (
        <Problem error={choiceError ?? mutation.error} />
      )}
      {pending && !mutation.isPending && (
        <Button onClick={() => void send()}>保存した同じ要求で確認する</Button>
      )}
      {held?.map((item) => (
        <HeldRequest
          key={item.body.requestId}
          id={id}
          actorId={actorId}
          held={item}
          disabled={busy}
          resend={() => void execute(item.body, item.expectedSp, "held")}
          close={() => void closeHeld(item.body.requestId)}
        />
      ))}
      {typeof mutation.data?.message === "string" && (
        <Notice>{mutation.data.message}</Notice>
      )}
      {audience && (
        <Notice>
          {mutation.variables?.body.command === "say" &&
            audience.displayedTo.every(
              ({ actorId }) => actorId === view.viewerId,
            ) &&
            audience.pendingFor.length === 0 &&
            "ほかの人物には届いていません。"}
          表示先 {audience.displayedTo.map(({ name }) => name).join("、")}
          {audience.pendingFor.length > 0 && (
            <>
              （記録待ち{" "}
              {audience.pendingFor.map(({ name }) => name).join("、")}）
            </>
          )}
        </Notice>
      )}
      {sessionsHere && (
        <Notice>
          {sessionsHere.message}（
          {sessionsHere.sessions
            .map(({ members }) => members.map(({ name }) => name).join("、"))
            .join(" / ")}
          ）
        </Notice>
      )}
      {DiceMessages.safeParse(mutation.data?.dice).data?.map((message, i) => (
        <Notice key={i}>{message}</Notice>
      ))}
      {advanced && <Notice>{advanced.message}</Notice>}
      <JudgmentReasons
        messages={[
          ...(DiceMessages.safeParse(mutation.data?.thresholdReasons).data ??
            []),
          ...(DiceMessages.safeParse(mutation.data?.learningReasons).data ??
            []),
          ...(DiceMessages.safeParse(mutation.data?.diceReasons).data ?? []),
        ]}
      />
    </>
  );
  return (
    <PlayLayout
      unreadNotices={unreadNotices}
      left={
        <PlayerPanel
          world={id}
          knownPeople={view.characters.filter((person) => !person.instant)}
          player={player}
          needs={view.needs}
          dailySp={view.dailySp}
          screen={view.screen}
          bundlePlay={{
            canTake: mine && !busy && !archive,
            error: mutation.error,
            refresh: () => query.refetch(),
            take: (item, from, label) =>
              send({
                command: "apply",
                expectedSp: 0,
                action: {
                  type: "direct",
                  text: `${label}を手持ちへ取り出す`,
                  operations: [
                    {
                      type: "move",
                      item,
                      from,
                      to: view.viewerId,
                      basis: "バンドルから取り出す",
                    },
                  ],
                },
                dependencies: [],
              }),
          }}
          notices={{
            unread: unreadNotices,
            items: shownNotices.data?.notices,
            loading: shownNotices.isPending,
            error: shownNotices.error,
            read: readNotices,
            category,
            // 前の分類の結果を残さない。選んだだけでは取得せず、既読にもしない。
            choose: (next) => {
              notices.reset();
              filtered.reset();
              setCategory(next);
            },
          }}
          {...(sceneId ? { sceneId } : {})}
          history={
            <History
              id={id}
              role="player"
              viewer={view.viewerId}
              ref={history}
            />
          }
        />
      }
      right={
        <>
          <SessionPanel
            world={id}
            people={view.characters}
            screen={view.screen}
            turn={archive ? null : view.actorId}
            turnStartedAt={view.turnStartedAt}
          />
          {!archive && (
            <>
              <h2>Home（復帰先）</h2>
              <div className="session-place">
                <span>{view.home?.name ?? "未設定"}</span>
                {view.screen.place && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void send({ command: "home-set" })}
                  >
                    現在地をHomeにする
                  </Button>
                )}
              </div>
            </>
          )}
        </>
      }
      actions={
        archive
          ? []
          : [
              {
                label: "受領と交換",
                icon: <Inbox />,
                badge: view.screen.applications.filter((a) => a.awaitingYou)
                  .length,
                content: (
                  <>
                    {feedback}
                    <PlayApplications
                      world={id}
                      actorId={view.viewerId}
                      screen={view.screen}
                      canAct={!!view.sessionId && mine && !view.receiving}
                      busy={busy}
                      send={(raw) => void send(raw)}
                    />
                  </>
                ),
              },
              {
                label: "操作",
                icon: <PenLine />,
                content: (
                  <>
                    {feedback}
                    {view.aiControlled === false &&
                      view.departureFollowers.length > 0 && (
                        <section aria-label="移動時に追従するNPC">
                          <p>このまま移動すると、次のNPCも一緒に移動します。</p>
                          <ul className="play-list">
                            {view.departureFollowers.map(
                              ({ targetId, name }) => (
                                <li
                                  className="flex flex-wrap items-center gap-2"
                                  key={targetId}
                                >
                                  <span>{name}</span>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={busy}
                                    aria-label={`${name}をここに残す`}
                                    onClick={() =>
                                      void send({
                                        command: "companion-wait",
                                        targetId,
                                      })
                                    }
                                  >
                                    ここに残す
                                  </Button>
                                </li>
                              ),
                            )}
                          </ul>
                        </section>
                      )}
                    {view.aiControlled === false && (
                      <PlayCommandEditor
                        worldId={id}
                        actorId={view.viewerId}
                        disabled={busy}
                        selection={
                          view.sessionId
                            ? {
                                screen: view.screen,
                                characters: view.characters,
                                canAct: mine && !view.receiving,
                              }
                            : undefined
                        }
                        response={mutation.data}
                        execute={(command, expectedSp) => {
                          editorRequest.current = command.requestId;
                          void execute(command, expectedSp);
                        }}
                      />
                    )}
                    {!view.sessionId ? (
                      <div className="flex flex-wrap gap-3">
                        <Button
                          disabled={busy}
                          onClick={() => void send({ command: "start" })}
                        >
                          セッションを開始
                        </Button>
                        {release}
                      </div>
                    ) : (
                      <>
                        <Notice>
                          通常API {view.callsUsed} / {view.callsLimit}回{" "}
                          {view.dailySp &&
                            `探索・生成の残り ${view.dailySp.remaining} / ${view.dailySp.limit} SP（回復 ${realTime(view.dailySp.resetsAt)}）`}
                        </Notice>
                        {mine && !view.receiving && (
                          <div className="flex flex-wrap gap-3">
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void send({
                                  command: "search",
                                  query: { kind: "surroundings" },
                                })
                              }
                            >
                              周囲の記録を見る
                            </Button>
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void send({
                                  command: "observe",
                                  query: { kind: "surroundings" },
                                  dependencies: [],
                                })
                              }
                            >
                              周囲を観察する
                            </Button>
                            <Button
                              disabled={busy}
                              onClick={() =>
                                void send({
                                  command: "search",
                                  query: { kind: "self" },
                                })
                              }
                            >
                              自分の情報
                            </Button>
                          </div>
                        )}
                        {searchResult !== undefined && (
                          <PersonalMaterial
                            value={searchResult}
                            disabled={busy || !mine || !!view.receiving}
                            contact={(targetId) =>
                              void send({ command: "contact", targetId })
                            }
                          />
                        )}
                        {view.receiving?.progress && (
                          <p>
                            承認 {view.receiving.progress.approved}人、辞退{" "}
                            {view.receiving.progress.declined}人、回答待ち{" "}
                            {view.receiving.progress.pending}人
                          </p>
                        )}
                        {view.receiving && mine && (
                          <section className="space-y-3">
                            <RichText
                              text={view.receiving.text ?? "受領判断"}
                            />
                            {view.receiving.preview?.map((line, i) => (
                              <p key={i}>{line}</p>
                            ))}
                            <ReceivingSlots
                              world={id}
                              actor={view.viewerId}
                              application={view.receiving.applicationId}
                              belongings={view.screen.belongings}
                            />
                            <p>
                              受領判断の期限：
                              {new Date(
                                view.receiving.deadline,
                              ).toLocaleString()}
                            </p>
                            <div className="flex flex-wrap gap-3">
                              <Button
                                disabled={busy}
                                onClick={() =>
                                  void send({
                                    command: "receive",
                                    applicationId:
                                      view.receiving!.applicationId,
                                    accept: true,
                                  })
                                }
                              >
                                受け入れる
                              </Button>
                              <Button
                                disabled={busy}
                                onClick={() =>
                                  void send({
                                    command: "receive",
                                    applicationId:
                                      view.receiving!.applicationId,
                                    accept: false,
                                  })
                                }
                              >
                                拒否する
                              </Button>
                            </div>
                          </section>
                        )}
                        {mine && (
                          <form
                            className="space-y-3"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void send({ command: "say", text });
                            }}
                          >
                            <label>
                              {view.receiving
                                ? "ターンコメント"
                                : "発言・ターンコメント"}
                              <Textarea
                                aria-label={
                                  view.receiving
                                    ? "ターンコメント"
                                    : "発言・ターンコメント"
                                }
                                value={text}
                                onChange={(e) => setText(e.target.value)}
                              />
                            </label>
                            <div className="flex flex-wrap gap-3">
                              {!view.receiving && (
                                <>
                                  <Button
                                    type="submit"
                                    disabled={busy || !text.trim()}
                                  >
                                    発言する
                                  </Button>
                                  <Button
                                    type="button"
                                    disabled={busy || !text.trim()}
                                    onClick={() =>
                                      void send({
                                        command: "say",
                                        mode: "nonverbal",
                                        text,
                                      })
                                    }
                                  >
                                    発声せずに行動する
                                  </Button>
                                </>
                              )}
                              <Button
                                type="button"
                                disabled={
                                  busy || !text.trim() || view.commentUsed
                                }
                                onClick={() =>
                                  void send({ command: "comment", text })
                                }
                              >
                                ターンコメントを付ける
                              </Button>
                              {!view.receiving && (
                                <>
                                  {passTargets.length > 1 && (
                                    <label>
                                      次の手番{" "}
                                      <select
                                        value={nextActor}
                                        onChange={(e) =>
                                          setPassTo(e.target.value)
                                        }
                                      >
                                        <option value="">順番どおり</option>
                                        {passTargets.map((c) => (
                                          <option
                                            key={c.actorId}
                                            value={c.actorId}
                                          >
                                            {c.name}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  )}
                                  <Button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setPassTo("");
                                      void send({
                                        command: "end-turn",
                                        ...(nextActor && { to: nextActor }),
                                      });
                                    }}
                                  >
                                    手番を終える
                                  </Button>
                                </>
                              )}
                            </div>
                          </form>
                        )}
                        {view.aiControlled === false && (
                          <div className="flex flex-wrap gap-3">
                            {view.members.length > 1 && (
                              <Button
                                variant="outline"
                                disabled={busy}
                                onClick={() => void send({ command: "leave" })}
                              >
                                セッションを離れて続ける
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              disabled={busy}
                              onClick={() => void send({ command: "finish" })}
                            >
                              自分のプレイを終了する
                            </Button>
                            {release}
                          </div>
                        )}
                      </>
                    )}
                  </>
                ),
              },
            ]
      }
    >
      <div
        role="status"
        className="pointer-events-none fixed inset-x-4 top-4 z-50 flex justify-end"
      >
        {query.error && (
          <div className="max-w-sm rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-md">
            <p className="font-semibold text-destructive">
              セッションを更新できませんでした
            </p>
            <p>{errorMessage(query.error)}</p>
          </div>
        )}
      </div>
      <PlayLog
        key={before ?? "latest"}
        title={
          archive
            ? "過去のプレイログ"
            : view.sessionId
              ? `${view.members.length}人のセッション`
              : view.result
                ? "今回のプレイを終了しました"
                : "セッションを始める"
        }
        toolbar={
          <>
            {!archive && (
              <SpectatorShare
                key={view.viewerId}
                world={id}
                actor={view.viewerId}
              />
            )}
            <BookButton worldId={id} actorId={view.viewerId} />
          </>
        }
        footer={
          (archive || view.before || before) && (
            <div className="flex flex-wrap items-center gap-3">
              {view.before && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setBefore(view.before!)}
                >
                  前の記録を表示
                </Button>
              )}
              {before && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setBefore(undefined)}
                >
                  最新の記録へ戻る
                </Button>
              )}
              {archive && (
                <Link
                  to="/worlds/$id/play"
                  params={{ id }}
                  search={{ actorId: view.viewerId }}
                  className="text-link"
                >
                  現在のセッションを開く
                </Link>
              )}
            </div>
          )
        }
      >
        {state && (
          <div className="play-log-state" key={state}>
            <Notice>{state}</Notice>
          </div>
        )}
        {query.error ? (
          <Button onClick={() => void query.refetch()}>
            プレイログを読み直す
          </Button>
        ) : (
          !view.entries.length && (
            <Button variant="ghost" onClick={() => void query.refetch()}>
              プレイログを読み直す
            </Button>
          )
        )}
        {(!query.error || view.entries.length > 0) && (
          <PlayLogRows
            entries={view.entries}
            liveScene={archive || before ? undefined : view.sceneId}
            timestamp={(row) => row.recordedAt ?? row.payload.transition?.at}
          >
            {(row) => <LogRow row={row} characters={view.characters} />}
          </PlayLogRows>
        )}
        {view.legacy.length > 0 && sceneId && (
          <details className="initial-setting" open={archive}>
            <summary>引き継いだプレイ履歴</summary>
            <History
              id={id}
              role="player"
              viewer={view.viewerId}
              sceneId={sceneId}
              sceneKind="events"
              hideWorldTime
              ref={null}
            />
            <History
              id={id}
              role="player"
              viewer={view.viewerId}
              sceneId={sceneId}
              sceneKind="actions"
              hideWorldTime
              ref={null}
            />
          </details>
        )}
      </PlayLog>
    </PlayLayout>
  );
}
