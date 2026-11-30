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
import { $api } from "./api.js";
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
function Brand() {
  return (
    <>
      <img src={logo} alt="" className="brand-image" />
      <span>gestaloka</span>
    </>
  );
}
function LegalLinks() {
  return (
    <footer className="page flex gap-4">
      <a href="/auth/terms">利用規約</a>
      <a href="/auth/privacy">プライバシーポリシー</a>
    </footer>
  );
}
function Shell() {
  const surface = useSurface();
  const guest = !getSession().id;
  usePlayLogAudio(surface === "user" && !guest);
  const account = $api.useQuery("get", "/api/account", {}, { enabled: !guest });
  const here = useLocation().href;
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
          <ThemeButton />
        </nav>
      </header>
      <Suspense
        fallback={
          <main className="page">
            <Notice>画面を読み込んでいます</Notice>
          </main>
        }
      >
        <Outlet />
      </Suspense>
      <LegalLinks />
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
    /^\/stories(?:\/(?!write\/?$)[^/]+)?\/?$/.test(
      navigation.state.location.pathname,
    );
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
