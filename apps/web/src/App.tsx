import {
  useEffect,
  useState,
  useSyncExternalStore,
  lazy,
  Suspense,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useLocation,
  useParams,
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import { Moon, Sun } from "lucide-react";
import { z } from "zod";
import { StoryEpisodeFilters, StoryListQuery } from "@gestaloka/contracts";
import logo from "../../../designs/logo.png";
import {
  ApiFailure,
  getSession,
  openSession,
  resetSession,
  subscribeSession,
} from "./api.js";
const Home = lazy(() =>
  import("./screens.js").then((module) => ({ default: module.Home })),
);
const Manage = lazy(() =>
  import("./screens.js").then((module) => ({ default: module.Manage })),
);
const Player = lazy(() =>
  import("./screens.js").then((module) => ({ default: module.Player })),
);
const Account = lazy(() =>
  import("./screens.js").then((module) => ({ default: module.Account })),
);
const Watch = lazy(() =>
  import("./screens.js").then((module) => ({ default: module.Watch })),
);
const AdminOperations = lazy(() =>
  import("./admin.js").then((m) => ({ default: m.AdminOperations })),
);
import { Button } from "./components/ui/button.js";
import { Notice, Problem } from "./presentation.js";
import { $api, api } from "./api.js";
import {
  AnalyticsNotice,
  AnalyticsSettings,
  configureAnalytics,
  trackChoice,
} from "./analytics.js";
import { usePlayLogAudio } from "./play-log-sound.js";
import {
  SurfaceContext,
  useSurface,
  userApp,
  adminApp,
  type Surface,
} from "./surface.js";
const Catalog = lazy(() =>
  import("./participation.js").then((m) => ({ default: m.Catalog })),
);
const Participation = lazy(() =>
  import("./participation.js").then((m) => ({ default: m.Participation })),
);
const Stories = lazy(() =>
  import("./Stories.js").then((m) => ({ default: m.Stories })),
);
const ReadStory = lazy(() =>
  import("./Stories.js").then((m) => ({ default: m.ReadStory })),
);
const WriteStory = lazy(() =>
  import("./Stories.js").then((m) => ({ default: m.WriteStory })),
);

function ThemeButton() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem("gestaloka-theme");
    return saved
      ? saved === "dark"
      : (window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("gestaloka-theme", dark ? "dark" : "light");
  }, [dark]);
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={
        dark ? "ライトモードに切り替える" : "ダークモードに切り替える"
      }
      onClick={() => setDark((value) => !value)}
    >
      {dark ? <Sun /> : <Moon />}
    </Button>
  );
}
function DiscordButton() {
  const href = import.meta.env.VITE_DISCORD_INVITE_URL;
  return href ? (
    <Button variant="ghost" size="icon" asChild>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        aria-label="Discordのコミュニティに参加する"
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.86-.61 1.25a18.27 18.27 0 0 0-5.49 0 12.6 12.6 0 0 0-.62-1.25.08.08 0 0 0-.08-.04 19.74 19.74 0 0 0-4.88 1.52.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.06 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.29 1.23-1.99a.08.08 0 0 0-.04-.11 13.1 13.1 0 0 1-1.87-.89.08.08 0 0 1 0-.13l.37-.29a.07.07 0 0 1 .08-.01c3.93 1.79 8.18 1.79 12.06 0a.07.07 0 0 1 .08.01l.37.29a.08.08 0 0 1 0 .13c-.6.35-1.22.65-1.87.89a.08.08 0 0 0-.04.11c.36.7.77 1.36 1.22 1.99a.08.08 0 0 0 .08.03 19.84 19.84 0 0 0 6-3.03.08.08 0 0 0 .03-.06c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03ZM8.02 15.33c-1.18 0-2.16-1.09-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.96 2.42-2.16 2.42Zm7.97 0c-1.18 0-2.15-1.09-2.15-2.42s.95-2.42 2.15-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.33-.94 2.42-2.16 2.42Z" />
        </svg>
      </a>
    </Button>
  ) : null;
}
function Brand() {
  return (
    <>
      <img src={logo} alt="" className="brand-image" />
      <span>gestaloka</span>
    </>
  );
}
const publicStoryPage = (path: string) =>
  /^\/stories(?:\/(?!write\/?$)[^/]+)?\/?$/.test(path);

function LegalLinks({
  stories = false,
  analytics = false,
}: {
  stories?: boolean;
  analytics?: boolean;
}) {
  const [links, setLinks] = useState<{
    disclosed: boolean;
    supportUrl: string | undefined;
  }>();
  useEffect(() => {
    api.GET("/api/commerce-disclosure").then(
      ({ data }) => {
        setLinks({
          disclosed: !!data?.disclosure,
          supportUrl: data?.supportUrl,
        });
        if (analytics) configureAnalytics(data?.analyticsId);
      },
      () => undefined,
    );
  }, [analytics]);
  return (
    <footer className="page flex flex-wrap gap-4">
      <a href="/auth/terms">利用規約</a>
      <a href="/auth/privacy">プライバシーポリシー</a>
      {links?.disclosed && (
        <a href="/auth/commerce" onClick={() => trackChoice("pricing_view")}>
          特定商取引法に基づく表記
        </a>
      )}
      {analytics && <AnalyticsSettings />}
      {stories && (
        <details className="basis-full">
          <summary>作品やゲームの紹介に関する権利侵害・個人情報の申出</summary>
          <p>
            会員でない方も、
            <a
              className="text-link"
              href={links?.supportUrl ?? "/auth/privacy#contact"}
            >
              お問い合わせ
            </a>
            から掲載先のURL、対象箇所（話数や画像など）、申出の理由をお知らせください。
            個人情報や証拠を公開Issueに投稿しないでください。
          </p>
        </details>
      )}
    </footer>
  );
}
function Shell() {
  const surface = useSurface();
  const guest = !getSession().id;
  usePlayLogAudio(surface === "user" && !guest);
  const account = $api.useQuery("get", "/api/account", {}, { enabled: !guest });
  const { href: here, pathname } = useLocation();
  return (
    <>
      <header className="site-header">
        {guest ? (
          <a className="brand" href="/">
            <Brand />
          </a>
        ) : (
          <Link to="/" className="brand" aria-label="gestaloka 世界一覧">
            <Brand />
          </Link>
        )}
        <nav>
          {guest ? (
            <>
              <Link to="/stories">STORIES</Link>
              <a
                href={`/auth/register?return_to=${encodeURIComponent(location.origin + here)}`}
              >
                ログイン・利用登録
              </a>
            </>
          ) : (
            <>
              <Link to="/">世界一覧</Link>
              {surface === "user" && <Link to="/stories">STORIES</Link>}
              {surface === "user" && (
                <a href="/auth/player">AIへのプレイ許可</a>
              )}
              <Link to="/account">アカウント設定</Link>
              {surface === "admin" && (
                <Link to="/operations/$section" params={{ section: "users" }}>
                  運用管理
                </Link>
              )}
              {surface === "admin" ? (
                <a href={userApp}>ユーザー画面</a>
              ) : account.data?.member?.role === "admin" ? (
                <a href={adminApp}>管理画面</a>
              ) : null}
              <a href="/auth/logout">ログアウト</a>
            </>
          )}
          <DiscordButton />
          <ThemeButton />
        </nav>
      </header>
      {surface === "user" && <AnalyticsNotice />}
      <Suspense
        fallback={
          <main className="page">
            <Notice>画面を読み込んでいます</Notice>
          </main>
        }
      >
        <Outlet />
      </Suspense>
      <LegalLinks
        stories={publicStoryPage(pathname)}
        analytics={surface === "user"}
      />
    </>
  );
}
function ManageRoute() {
  const { id } = useParams({ from: "/worlds/$id" });
  return useSurface() === "admin" ? (
    <Manage key={id} id={id} />
  ) : (
    <Participation key={id} id={id} />
  );
}
function HomeRoute() {
  return useSurface() === "admin" ? <Home /> : <Catalog />;
}
function OperationsRoute() {
  const { section } = useParams({ from: "/operations/$section" });
  return useSurface() === "admin" ? (
    <AdminOperations key={section} section={section} />
  ) : (
    <main className="page">
      <p role="alert">管理者の画面から開いてください。</p>
    </main>
  );
}
function PlayerRoute() {
  const { id } = useParams({ from: "/worlds/$id/play" });
  return useSurface() === "user" ? (
    <Player key={id} id={id} />
  ) : (
    <main className="page">
      <a href={`${userApp}/worlds/${id}/play`}>ユーザー画面で開く</a>
    </main>
  );
}
const root = createRootRoute({
  component: Shell,
  notFoundComponent: () => (
    <main className="page">
      <h1>ページが見つかりません</h1>
      <Link to="/" className="text-link">
        世界一覧へ
      </Link>
    </main>
  ),
});
const routeTree = root.addChildren([
  createRoute({
    getParentRoute: () => root,
    path: "/operations/$section",
    component: OperationsRoute,
  }),
  createRoute({ getParentRoute: () => root, path: "/", component: HomeRoute }),
  createRoute({
    getParentRoute: () => root,
    path: "/account",
    component: Account,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/stories",
    validateSearch: StoryListQuery.extend({
      bookmarked: z
        .union([z.literal("1"), z.literal(1)])
        .transform(() => "1" as const)
        .optional(),
    }).parse,
    component: function StoriesRoute() {
      return <Stories {...useSearch({ from: "/stories" })} />;
    },
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/stories/$id",
    validateSearch: StoryEpisodeFilters.extend({
      episode: z.coerce.number().int().positive().optional(),
      after: z.coerce.number().int().positive().optional(),
    }).parse,
    component: function ReadStoryRoute() {
      const { id } = useParams({ from: "/stories/$id" });
      const { episode, after, sort, since, until } = useSearch({
        from: "/stories/$id",
      });
      return (
        <ReadStory
          key={id}
          id={id}
          filters={{ episode, after, sort, since, until }}
        />
      );
    },
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/stories/write/{-$id}",
    component: function WriteStoryRoute() {
      const { id } = useParams({ from: "/stories/write/{-$id}" });
      return <WriteStory key={id} id={id} />;
    },
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/worlds/$id",
    component: ManageRoute,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/worlds/$id/play",
    validateSearch: z.object({
      actorId: z.uuid().optional(),
      sceneId: z.uuid().optional(),
    }).parse,
    component: PlayerRoute,
  }),
  createRoute({
    getParentRoute: () => root,
    path: "/worlds/$id/watch/$actorId",
    component: function WatchRoute() {
      const { id, actorId } = useParams({ from: "/worlds/$id/watch/$actorId" });
      return useSurface() === "user" ? (
        <Watch key={`${id}:${actorId}`} id={id} actorId={actorId} />
      ) : (
        <main className="page">
          <a href={`${userApp}/worlds/${id}/watch/${actorId}`}>
            ユーザー画面で開く
          </a>
        </main>
      );
    },
  }),
]);
export const createAppRouter = (history?: RouterHistory) =>
  createRouter({
    routeTree,
    ...(history ? { history } : {}),
    scrollRestoration: true,
  });
export const router = createAppRouter();
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

function Authorized({
  navigation,
}: {
  navigation: ReturnType<typeof createAppRouter>;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: (count, error) =>
              count < 2 &&
              (!(error instanceof ApiFailure) || error.status >= 500),
            gcTime: 60000,
          },
        },
      }),
  );
  useEffect(
    () => () => {
      void client.cancelQueries();
      client.clear();
    },
    [client],
  );
  return (
    <QueryClientProvider client={client}>
      <Membership navigation={navigation} />
    </QueryClientProvider>
  );
}
function Membership({
  navigation,
}: {
  navigation: ReturnType<typeof createAppRouter>;
}) {
  const account = $api.useQuery(
    "get",
    "/api/account",
    {},
    { refetchInterval: 5000 },
  );
  const surface = useSurface();
  if (account.error)
    return (
      <main className="page">
        <Problem error={account.error} />
      </main>
    );
  if (!account.data)
    return (
      <main className="page">
        <Notice>利用登録を確認しています</Notice>
      </main>
    );
  if (!account.data.member || account.data.member.banned)
    return (
      <main className="page">
        {account.data.member?.banned && (
          <p role="alert">
            利用が停止されています（BAN）。解除後に保存状態から再開できます。
          </p>
        )}
        <a
          href={`/auth/register?return_to=${encodeURIComponent(location.href)}`}
        >
          利用登録を確認する
        </a>
      </main>
    );
  if (surface === "admin" && account.data.member.role !== "admin")
    return (
      <main className="page">
        <p role="alert">管理者の権限が必要です。</p>
        <a href={userApp}>ユーザー画面へ</a>
      </main>
    );
  return (
    <>
      {surface === "user" && account.data.legalConsentRequired && (
        <aside className="notice" aria-label="規約改定のお知らせ">
          ゲームプレイには最新版への同意が必要です。{" "}
          <a href="/auth/legal">利用規約とプライバシーポリシーを確認する</a>
        </aside>
      )}
      <ResourceScope key={account.data.member.role} navigation={navigation} />
    </>
  );
}
function ResourceScope({
  navigation,
}: {
  navigation: ReturnType<typeof createAppRouter>;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
  );
  useEffect(
    () => () => {
      void client.cancelQueries();
      client.clear();
    },
    [client],
  );
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={navigation} />
    </QueryClientProvider>
  );
}
export function App({
  navigation = router,
  surface = "user",
}: {
  navigation?: ReturnType<typeof createAppRouter>;
  surface?: Surface;
}) {
  const state = useSyncExternalStore(subscribeSession, getSession, getSession);
  useEffect(() => {
    if (!state.id && !state.error) void openSession().catch(() => undefined);
  }, [state.id, state.error, state.epoch]);
  // ログインを確認できないときも、STORIESの一覧と作品は一般公開の範囲で読める。
  const guest =
    surface === "user" &&
    !!state.error &&
    publicStoryPage(navigation.state.location.pathname);
  if (!state.id && !guest)
    return (
      <>
        <header className="site-header">
          <a className="brand" href="/">
            <Brand />
          </a>
          <ThemeButton />
        </header>
        <main className="page connection-page">
          <h1>gestaloka</h1>
          {state.error ? (
            <>
              <p role="alert">{state.error}</p>
              <a
                className="text-link"
                href={`/auth/register?return_to=${encodeURIComponent(location.href)}`}
              >
                ログイン・利用登録へ
              </a>
              <Button
                onClick={() => {
                  void navigation.navigate({ to: "/" });
                  resetSession();
                }}
              >
                世界一覧から開く
              </Button>
            </>
          ) : (
            <Notice>接続を確認しています</Notice>
          )}
        </main>
        <LegalLinks />
      </>
    );
  return (
    <SurfaceContext.Provider value={surface}>
      {state.id ? (
        <Authorized
          key={`${state.id}:${state.epoch}`}
          navigation={navigation}
        />
      ) : (
        <ResourceScope key={state.epoch} navigation={navigation} />
      )}
    </SurfaceContext.Provider>
  );
}
