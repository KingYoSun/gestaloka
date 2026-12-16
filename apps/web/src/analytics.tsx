import { useEffect, useRef, useSyncExternalStore } from "react";
import { z } from "zod";
import { Button } from "./components/ui/button.js";

type View = "own_player_view" | "other_player_view" | "story_read";
type Choice = "pricing_view" | "waitlist_click";
type TagWindow = Window & {
  dataLayer: unknown[];
  [disable: `ga-disable-${string}`]: boolean;
};

/** 許可した測定IDと、続きの話を見分けるための作品ごとの読んだ話数。Googleへは送らない。計測する内容を増やすときはキーを変え、許可を取り直す。 */
const storageKey = "gestaloka-analytics";
const Saved = z.object({
  id: z.string(),
  allowed: z.boolean(),
  read: z.record(z.string(), z.number()).default({}),
});
const readLimit = 200;
function load(id: string | undefined) {
  try {
    const saved = Saved.parse(
      JSON.parse(localStorage.getItem(storageKey) ?? "null"),
    );
    return saved.id === id ? saved : undefined;
  } catch {
    return undefined;
  }
}
function store(value: z.input<typeof Saved>) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    // 選択を保存できないブラウザーでは、許可していないものとして扱う。
  }
}

let state: { id?: string | undefined; allowed?: boolean; editing?: boolean } =
  {};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const useAnalytics = () => useSyncExternalStore(subscribe, () => state);
function publish(next: typeof state) {
  if (!next.allowed) stop();
  state = next;
  if (next.id && next.allowed && !tag) start(next.id);
  for (const listener of listeners) listener();
}
const saved = (id: string | undefined) => {
  const allowed = load(id)?.allowed;
  return { id, ...(allowed === undefined ? {} : { allowed }) };
};
window.addEventListener("storage", ({ key }) => {
  if (state.id && (key === storageKey || key === null))
    publish(saved(state.id));
});

let configure: () => void;
const configured = new Promise<void>((resolve) => {
  configure = resolve;
});
/** 利用者の画面で、運営者の測定IDを受け取ったときに呼ぶ。IDがなければ何も表示せず、通信もしない。 */
export function configureAnalytics(id: string | undefined) {
  publish(saved(id));
  configure();
}
function choose(allowed: boolean) {
  const id = state.id!;
  store({ id, allowed });
  publish({ id, allowed: load(id)?.allowed ?? false });
}

/**
 * ADR-206. タグは空のページの中だけで動かす。画面のURL・題名・入力・クリックに触れられず、
 * GA側で拡張計測が有効でも内容は送られない。
 */
let tag: { frame: HTMLIFrameElement; commands: unknown[] } | undefined;
// gtag.jsは配列ではなく arguments を受け取る。
const gtag: (...command: unknown[]) => void = function () {
  // eslint-disable-next-line prefer-rest-params
  tag!.commands.push(arguments);
};
function start(id: string) {
  const frame = document.createElement("iframe");
  tag = { frame, commands: [] };
  gtag("consent", "default", {
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
    analytics_storage: "granted",
  });
  // Googleタグは読み込むと自分で初期化し、後の config の指定を使わない。js より前の set だけが効く。
  gtag("set", {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    cookie_domain: "none",
    page_location: location.origin + "/",
    page_title: "GESTALOKA",
    page_referrer: "",
  });
  gtag("js", new Date());
  frame.hidden = true;
  frame.referrerPolicy = "no-referrer";
  frame.src = "/analytics.html";
  frame.onload = () => {
    const page = frame.contentWindow as TagWindow;
    // 見ていた時間が無いと、再訪がGA4の利用者数に入らない。前面にあるかだけを渡す。
    page.document.hasFocus = () => document.hasFocus();
    page.dataLayer = tag!.commands;
    const script = page.document.createElement("script");
    script.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
    page.document.head.append(script);
  };
  document.body.append(frame);
}
function stop() {
  if (tag) {
    (tag.frame.contentWindow as TagWindow)[`ga-disable-${state.id!}`] = true;
    tag.frame.remove();
    tag = undefined;
  }
  for (const cookie of document.cookie.split("; ")) {
    const name = cookie.split("=")[0]!;
    if (/^_ga(?:_|$)/.test(name))
      document.cookie = `${name}=; Max-Age=0; path=/`;
  }
}
function send(event: View | Choice | "story_continue_read") {
  if (tag) gtag("event", event);
}
/** 別のページへ移るリンクの選択を数える。 */
export function trackChoice(event: Choice) {
  send(event);
  // タグは送信をためる。ページが閉じる間に送るとGA4に数えられないので、移動が始まる前に送らせる。
  tag?.frame.contentWindow?.dispatchEvent(new PageTransitionEvent("pagehide"));
}

/** 対象を表示できた後、画面が前面にあるときに1回だけ数える。更新や再描画では増えない。 */
export function useView(
  event: View,
  target: string | undefined,
  episode?: number,
) {
  const last = useRef<string>(undefined);
  useEffect(() => {
    const view = `${target}:${episode}`;
    if (!target || last.current === view) return;
    const show = () => {
      if (document.visibilityState !== "visible" || last.current === view)
        return;
      last.current = view;
      void configured.then(() => {
        send(event);
        const saved = load(state.id);
        if (!episode || !saved?.allowed) return;
        const { [target]: before, ...read } = saved.read;
        if (before && before < episode) send("story_continue_read");
        store({
          ...saved,
          read: Object.fromEntries(
            [
              ...Object.entries(read),
              [target, Math.max(before ?? 0, episode)] as const,
            ].slice(-readLimit),
          ),
        });
      });
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [event, target, episode]);
}

export function AnalyticsNotice() {
  const { id, allowed, editing } = useAnalytics();
  const notice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (editing) notice.current?.focus();
  }, [editing]);
  if (!id || (allowed !== undefined && !editing)) return null;
  return (
    <aside
      ref={notice}
      tabIndex={-1}
      className="mx-auto max-w-155 px-5"
      aria-label="アクセス解析の許可"
    >
      <div className="notice">
        <p>
          Web画面の使われ方と再訪を知るために、Google
          アナリティクスを使わせてください。許可すると、開いた画面の種類などを、Cookieの識別子とともにGoogleへ送ります。発言や作品の内容、名前は送りません。拒否しても、選ばなくても、すべての機能を使えます。
        </p>
        <a className="text-link" href="/auth/privacy">
          送る情報の詳しい説明
        </a>
        {allowed !== undefined && (
          <p>
            現在は{allowed ? "許可" : "拒否"}
            しています。拒否に変えると送信を止め、解析用のCookieを消します。送信済みの情報は、保存期間が過ぎるまで残ります。
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => choose(true)}>
            許可する
          </Button>
          <Button variant="outline" onClick={() => choose(false)}>
            拒否する
          </Button>
        </div>
      </div>
    </aside>
  );
}
export function AnalyticsSettings() {
  const { id } = useAnalytics();
  return id ? (
    <button
      type="button"
      className="cursor-pointer"
      onClick={() => publish({ ...state, editing: true })}
    >
      アクセス解析の設定
    </button>
  ) : null;
}
