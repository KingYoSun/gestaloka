// @vitest-environment jsdom
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
  vi,
} from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { App, createAppRouter } from "../../apps/web/src/App.js";
import { createMemoryHistory } from "@tanstack/react-router";
import { resetSession } from "../../apps/web/src/api.js";
import { trackChoice } from "../../apps/web/src/analytics.js";
vi.mock("../../apps/web/src/analytics.js", async (original) => ({
  ...(await original<object>()),
  trackChoice: vi.fn(),
}));
import {
  WORLD_DAY_MS,
  type PlayerStatus,
  type PlayRun,
  type SceneStatus,
} from "@gestaloka/contracts";
import type { z } from "zod";

const A = "00000000-0000-4000-8000-000000000001",
  B = "00000000-0000-4000-8000-000000000002",
  W = "00000000-0000-4000-8000-000000000003",
  V = "00000000-0000-4000-8000-000000000004";
let identity = A,
  hasSession = false,
  created = false,
  adminReads = 0,
  submitted: unknown;
const commands: unknown[] = [];
const world = {
  id: W,
  prompt: "村の設定",
  createdAt: "2026-10-19T00:00:00.000Z",
  state: "ready",
  at: 0,
  target: 0,
  hasParticipant: true,
  error: null,
  publication: {
    title: "村",
    description: "",
    published: false,
    accepting: false,
    playerList: false,
    instantNpcMultiplier: 2,
    deathJudgment: true,
    combatMode: "pve",
    respawnEnabled: true,
    deathCriteria: "",
    deathPlaceId: null,
    nonCombatAreas: [],
    nonCombatPlaceSeries: [],
  },
};
let player: z.infer<typeof PlayerStatus>, run: z.infer<typeof PlayRun> | null;
let scene: z.infer<typeof SceneStatus> | null;
const sceneFixture = (
  state: z.infer<typeof SceneStatus>["state"] = "active",
): z.infer<typeof SceneStatus> => ({
  id: W,
  requestId: W,
  viewerId: V,
  at: 0,
  state,
  synopsis: "道端で村民と向き合うシーンです。",
  result: null,
  error: null,
  messages: [],
  actions: [],
  recordIds: [],
  nextPurpose: null,
});
const json = (body: Parameters<typeof HttpResponse.json>[0], status = 200) =>
  HttpResponse.json(body, {
    status,
    headers: { "X-Gestaloka-Subject": identity },
  });
class Source {
  static instances: Source[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    Source.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  update(id = "1") {
    for (const fn of this.listeners.get("update") ?? [])
      fn({
        data: JSON.stringify({ id, worldId: W, type: "invalidate" }),
        lastEventId: id,
      } as MessageEvent);
  }
}
class Observer {
  constructor(readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.callback(
      [
        {
          target,
          borderBoxSize: [{ inlineSize: 620, blockSize: 500 }],
        } as unknown as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}

const server = setupServer(
  http.post("*/api/worlds/:id/presence", async ({ request }) => {
    const body = (await request.json()) as {
      connectionId: string;
      active: boolean;
    };
    return json({
      ...body,
      kind: "human",
      expiresAt: new Date(Date.now() + 90000).toISOString(),
    });
  }),
  http.get("*/api/worlds/:id/npc-mode", () =>
    json({ active: false, summary: "", scenes: [] }),
  ),
  http.get("*/api/worlds/:id/scene/inbox", () =>
    json({ viewerId: V, items: [], invitations: [], next: null }),
  ),
  http.get("*/api/account", () =>
    json({ member: { id: identity, role: "admin", banned: false } }),
  ),
  http.post("*/api/operations", async ({ request }) => {
    const body = (await request.json()) as { command: { operation: string } };
    return json({
      result:
        body.command.operation === "worldBudgets.read"
          ? {
              version: 1,
              limitUsd: 20,
              upperCostUsd: 0,
              since: "2026-10-21T00:00:00Z",
              historyScope: "all",
            }
          : {
              items:
                body.command.operation === "worlds.list" && created
                  ? [{ id: W }]
                  : [],
              next: null,
            },
    });
  }),
  http.get("*/api/catalog/worlds", () => json({ items: [], next: null })),
  http.get("*/api/session", () =>
    hasSession
      ? json({ id: identity })
      : json({ code: "SESSION_REQUIRED", message: "必要です" }, 401),
  ),
  http.get("*/api/worlds", () => json(created ? [{ id: W }] : [])),
  http.post("*/api/worlds", async ({ request }) => {
    submitted = await request.json();
    created = true;
    return json(world, 202);
  }),
  http.get("*/api/worlds/:id", () => json(world)),
  http.post("*/api/worlds/:id/commands", async ({ request }) => {
    commands.push(await request.json());
    return json(world, 202);
  }),
  http.get("*/api/worlds/:id/cursor", () => json({ cursor: "0" })),
  http.get("*/api/worlds/:id/records", () => {
    adminReads++;
    return json({
      items: [
        {
          id: "initial",
          at: 0,
          summary: "PRIVATE_ADMIN",
          continuation: null,
          counts: { nodes: 1, edges: 1 },
        },
      ],
      next: null,
      previous: null,
    });
  }),
  http.get("*/api/worlds/:id/play", () => json(player)),
  http.get("*/api/worlds/:id/scene", () => json({ scene })),
  http.get("*/api/worlds/:id/scene/records", ({ request }) => {
    const actions = new URL(request.url).searchParams.get("kind") === "actions";
    return json({
      viewerId: V,
      items: actions
        ? (scene?.actions ?? [])
            .map((a) => ({
              ...a,
              at: null,
              kind: "action",
              continuation: null,
            }))
            .reverse()
        : (scene?.messages ?? [])
            .map((m) => ({ ...m, at: 0, kind: "message", continuation: null }))
            .reverse(),
      next: null,
      previous: null,
    });
  }),
  http.post("*/api/worlds/:id/scene", async ({ request }) => {
    const body = (await request.json()) as {
      requestId: string;
      command: string;
      actionText?: string;
    };
    submitted = body;
    if (body.command === "prepare")
      scene = { ...sceneFixture("ready"), id: body.requestId };
    else if (body.command === "start") scene = { ...scene!, state: "active" };
    else if (body.command === "act") {
      scene = {
        ...scene!,
        state: "acting",
        actions: [
          ...scene!.actions,
          { id: body.requestId, text: body.actionText!, state: "running" },
        ],
      };
    } else if (body.command === "finish")
      scene = { ...scene!, state: "reflecting" };
    scene = { ...scene!, requestId: body.requestId };
    return json({ scene }, 202);
  }),
  http.get("*/api/worlds/:id/knowledge", () =>
    json({
      viewerId: V,
      at: 0,
      items: [{ id: V, kind: "observation", text: "公開された景色", from: 0 }],
      next: null,
      previous: null,
    }),
  ),
  http.post("*/api/worlds/:id/actions", async ({ request }) => {
    const body = (await request.json()) as {
      requestId: string;
      actionText: string;
    };
    submitted = body;
    player = { ...player, runId: body.requestId, state: "running" };
    run = {
      id: body.requestId,
      worldId: W,
      viewerId: V,
      actionText: body.actionText,
      startedAt: 0,
      at: 0,
      state: "running",
      error: null,
    };
    return json(player, 202);
  }),
  http.get("*/api/runs/:id", () => json(run)),
  http.get("*/api/commerce-disclosure", () =>
    HttpResponse.json({ disclosure: null }),
  ),
  http.get("http://localhost/api/health", () =>
    HttpResponse.json({ service: "gestaloka", status: "ok" }),
  ),
);
beforeAll(async () => {
  server.listen({ onUnhandledFrame: "error" });
  await import("../../apps/web/src/screens.js");
});
beforeEach(() => {
  identity = A;
  hasSession = true;
  created = false;
  adminReads = 0;
  submitted = undefined;
  commands.length = 0;
  run = null;
  scene = null;
  player = {
    id: W,
    viewerId: V,
    runId: null,
    state: "ready",
    at: 0,
    error: null,
  };
  localStorage.clear();
  resetSession();
  Source.instances = [];
  vi.stubGlobal("EventSource", Source);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("scrollTo", vi.fn());
  HTMLElement.prototype.scrollTo = function (
    options?: ScrollToOptions | number,
    y?: number,
  ) {
    this.scrollTop =
      typeof options === "number" ? (y ?? options) : (options?.top ?? 0);
  };
});
afterEach(() => {
  cleanup();
  resetSession();
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

test("Reactを描画し、生成されたHTTPクライアント型を通信に使用できる", async () => {
  const { api } = await import("../../apps/web/src/api.js");
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: ["/"] }),
      )}
    />,
  );
  await screen.findByRole("heading", { name: "世界を始める" });
  const { data } = await api.GET("/api/health", {
    baseUrl: "http://localhost",
  });
  expect(data?.status).toBe("ok");
});

test("世界の公開設定から無料プレイヤー数とリスポーン・非戦闘地域を保存できる", async () => {
  let saved: unknown;
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const body = (await request.json()) as { command: { operation: string } };
      if (body.command.operation === "worlds.configure") saved = body.command;
      return json({ result: {} });
    }),
  );
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  fireEvent.click(
    await screen.findByLabelText("死亡した人物をリスポーンさせる"),
  );
  fireEvent.change(screen.getByLabelText("アカウントごとの無料プレイヤー数"), {
    target: { value: "2" },
  });
  const waitlistUrl = "https://docs.google.com/forms/d/e/shiomi/viewform";
  const form = screen.getByLabelText<HTMLInputElement>(
    "招待待ちのGoogleフォームの回答用URL",
  );
  for (const [value, valid] of [
    ["https://docs.google.com/forms/d/shiomi/edit", false],
    [waitlistUrl, true],
  ] as const) {
    fireEvent.change(form, { target: { value } });
    expect(form.checkValidity()).toBe(valid);
  }
  expect(screen.queryByLabelText("非戦闘地域")).toBeNull();
  fireEvent.change(screen.getByLabelText("戦闘モード"), {
    target: { value: "pvp" },
  });
  fireEvent.change(screen.getByLabelText("非戦闘にする場所の系統"), {
    target: { value: "水車村\n塔の森" },
  });
  fireEvent.change(screen.getByLabelText("非戦闘地域"), {
    target: { value: `${A} ${B}\n${V}` },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "公開・参加受付を保存する" }),
  );
  await waitFor(() =>
    expect(saved).toMatchObject({
      operation: "worlds.configure",
      freePlayerLimit: 2,
      waitlistUrl,
      combatMode: "pvp",
      respawnEnabled: false,
      nonCombatPlaceSeries: ["水車村", "塔の森"],
      nonCombatAreas: [
        { rootId: A, memberPlaceIds: [B] },
        { rootId: V, memberPlaceIds: [] },
      ],
    }),
  );
});

test("進行の受付直後は状態の再取得まで次の構築操作を有効にしない", async () => {
  let accepted = false,
    refetching = false,
    release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get("*/api/worlds/:id", async () => {
      if (accepted) {
        refetching = true;
        await gate;
      }
      return json({ ...world, state: accepted ? "running" : "ready" });
    }),
    http.post("*/api/worlds/:id/commands", () => {
      accepted = true;
      return json({ ...world, state: "running" }, 202);
    }),
  );
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "試遊を進める" }));
  try {
    await waitFor(() => expect(refetching).toBe(true));
    expect(
      (
        screen.getByRole("button", {
          name: "世界構築を完了する",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  } finally {
    release();
  }
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "世界構築を完了する" }),
    ).toBeNull(),
  );
});

test("未認証では匿名セッションを作らずログインへ案内する", async () => {
  hasSession = false;
  render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: ["/"] }),
      )}
    />,
  );
  expect(
    (
      await screen.findByRole("link", { name: "ログイン・利用登録へ" })
    ).getAttribute("href"),
  ).toBe(`/auth/register?return_to=${encodeURIComponent(location.href)}`);
  expect(screen.queryByRole("heading", { name: "世界を始める" })).toBeNull();
});

test("運営が招待URLを設定したときだけヘッダーにDiscordのボタンを出す", async () => {
  const name = "Discordのコミュニティに参加する";
  const page = () =>
    render(
      <App
        navigation={createAppRouter(
          createMemoryHistory({ initialEntries: ["/"] }),
        )}
      />,
    );
  page();
  await screen.findByRole("button", { name: /モードに切り替える/ });
  expect(screen.queryByRole("link", { name })).toBeNull();
  cleanup();
  vi.stubEnv("VITE_DISCORD_INVITE_URL", "https://discord.gg/example");
  page();
  expect((await screen.findByRole("link", { name })).getAttribute("href")).toBe(
    "https://discord.gg/example",
  );
  vi.unstubAllEnvs();
});

test("特商法表記を公開しているときだけ、ログインの前後どちらでもリンクを出す", async () => {
  const name = "特定商取引法に基づく表記";
  const page = () =>
    render(
      <App
        navigation={createAppRouter(
          createMemoryHistory({ initialEntries: ["/"] }),
        )}
      />,
    );
  hasSession = false;
  page();
  await screen.findByRole("link", { name: "ログイン・利用登録へ" });
  expect(screen.queryByRole("link", { name })).toBeNull();
  server.use(
    http.get("*/api/commerce-disclosure", () =>
      HttpResponse.json({ disclosure: { seller: "見本 太郎" } }),
    ),
  );
  for (hasSession of [false, true]) {
    cleanup();
    resetSession();
    page();
    expect(
      (await screen.findByRole("link", { name })).getAttribute("href"),
    ).toBe("/auth/commerce");
    await screen.findByRole("link", {
      name: hasSession ? "ログアウト" : "ログイン・利用登録へ",
    });
  }
});

test("同意を保留中もログインした人物の通知をWebで読める", async () => {
  server.use(
    http.get("*/api/account", () =>
      json({
        member: { id: identity, role: "user", banned: false },
        legalConsentRequired: true,
      }),
    ),
    http.get("*/api/worlds/:id/session", () =>
      json(
        { code: "LEGAL_CONSENT_REQUIRED", message: "最新版への同意が必要です" },
        403,
      ),
    ),
    http.get("*/api/worlds/:id/notices", () =>
      json({
        notices: [
          {
            id: V,
            at: "2026-11-27T00:00:00.000Z",
            text: "運営からのお知らせ",
            unread: true,
          },
        ],
      }),
    ),
  );
  render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({
          initialEntries: [`/worlds/${W}/play?actorId=${V}`],
        }),
      )}
    />,
  );
  expect(
    (
      await screen.findByRole("link", {
        name: "利用規約とプライバシーポリシーを確認する",
      })
    ).getAttribute("href"),
  ).toBe("/auth/legal");
  fireEvent.click(await screen.findByRole("button", { name: "通知を読む" }));
  expect(await screen.findByText("運営からのお知らせ")).toBeTruthy();
});

test("一般ユーザーは公開一覧を開き、管理アプリでは管理用データを取得しない", async () => {
  server.use(
    http.get("*/api/account", () =>
      json({ member: { id: identity, role: "user", banned: false } }),
    ),
  );
  const user = render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: ["/"] }),
      )}
    />,
  );
  await screen.findByRole("heading", { name: "参加する世界を選ぶ" });
  expect(screen.queryByLabelText("世界の初期設定")).toBeNull();
  expect(screen.queryByRole("link", { name: "管理画面" })).toBeNull();
  user.unmount();
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  await screen.findByRole("alert");
  expect(screen.getByText("管理者の権限が必要です。")).toBeTruthy();
  expect(adminReads).toBe(0);
});

test("世界一覧と詳細で参加前に対人戦の設定を確認できる", async () => {
  const pvp = { id: W, title: "港町", canJoin: true, combatMode: "pvp" };
  server.use(
    http.get("*/api/catalog/worlds", () =>
      json({
        items: [pvp, { ...pvp, id: A, title: "山村", combatMode: "pve" }],
        next: null,
      }),
    ),
    http.get("*/api/catalog/worlds/:id", () => json(pvp)),
    http.get("*/api/catalog/presets", () => json({ items: [], next: null })),
    http.get("*/api/worlds/:id/players", () => json({ items: [], next: null })),
  );
  render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: ["/"] }),
      )}
    />,
  );
  const port = await screen.findByRole("heading", { name: "港町" });
  const village = screen.getByRole("heading", { name: "山村" });
  expect(
    within(port.closest("article")!).getByText(/対人戦：PvP/),
  ).toBeTruthy();
  expect(
    within(village.closest("article")!).getByText(/対人戦：PvE/),
  ).toBeTruthy();
  fireEvent.click(
    within(port.closest("article")!).getByRole("link", { name: /世界を開く/ }),
  );
  expect(
    await screen.findByText(
      /非戦闘地域に指定された場所では、対象が保護されます/,
    ),
  ).toBeTruthy();
});

test.each([
  ["招待がない", { waitlist: true, joinBlock: "WORLD_INVITATION_REQUIRED" }],
  ["募集を止めている", { waitlist: true }],
  ["所持数の上限", { waitlist: true, joinBlock: "PLAYER_LIMIT_REACHED" }],
  ["招待待ちの設定なし", { joinBlock: "WORLD_INVITATION_REQUIRED" }],
  ["参加できる", { waitlist: true, canJoin: true }],
])(
  "招待待ちの案内は、人物を持たず参加もできない人だけに出す（%s）",
  async (reason, state) => {
    server.use(
      http.get("*/api/catalog/worlds/:id", () =>
        json({ id: W, canJoin: false, combatMode: "pve", ...state }),
      ),
      http.get("*/api/catalog/presets", () => json({ items: [], next: null })),
      http.get("*/api/worlds/:id/players", () =>
        json({ items: [], next: null }),
      ),
    );
    render(
      <App
        navigation={createAppRouter(
          createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
        )}
      />,
    );
    await screen.findByText(
      /招待が必要|空きがありません|受け付けていません|新しく参加する/,
    );
    const name = "招待待ちの案内を見る";
    if (["招待がない", "募集を止めている"].includes(reason)) {
      const link = await screen.findByRole("link", { name });
      expect(link.getAttribute("href")).toBe(`/auth/waitlist?world=${W}`);
      fireEvent.click(link);
      expect(trackChoice).toHaveBeenLastCalledWith("waitlist_click");
    } else expect(screen.queryByRole("link", { name })).toBeNull();
  },
);

test.each([false, true])(
  "プリセットがない世界の新規参加でリスポーンを指定する（無効=%s）",
  async (disableRespawn) => {
    server.use(
      http.get("*/api/catalog/worlds/:id", () =>
        json({ id: W, canJoin: true, combatMode: "pve" }),
      ),
      http.get("*/api/catalog/presets", () => json({ items: [], next: null })),
      http.get("*/api/worlds/:id/players", () =>
        json({ items: [], next: null }),
      ),
      http.get("*/api/worlds/:id/players/:playerId", () =>
        json({ player: null }),
      ),
      http.post("*/api/operations", async ({ request }) => {
        submitted = await request.json();
        return json({ result: { state: "joining" } });
      }),
    );
    render(
      <App
        navigation={createAppRouter(
          createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
        )}
      />,
    );
    fireEvent.change(await screen.findByLabelText("名前"), {
      target: { value: "ミラ" },
    });
    if (disableRespawn)
      fireEvent.click(
        screen.getByLabelText("この人物のリスポーンを無効にする"),
      );
    fireEvent.click(screen.getByRole("button", { name: "この設定で参加する" }));
    await waitFor(() =>
      expect(submitted).toEqual({
        requestId: expect.any(String),
        command: {
          operation: "worlds.join",
          worldId: W,
          name: "ミラ",
          character: "名前：ミラ",
          ...(disableRespawn ? { disableRespawn: true } : {}),
        },
      }),
    );
  },
);

test("参加の登録前に始めた照会が登録の後に届いても、準備できた人物で始められる", async () => {
  let release = () => {};
  const early = new Promise<void>((resolve) => {
    release = resolve;
  });
  let joined = false,
    reads = 0;
  server.use(
    http.get("*/api/catalog/worlds/:id", () =>
      json({ id: W, canJoin: true, combatMode: "pve" }),
    ),
    http.get("*/api/catalog/presets", () => json({ items: [], next: null })),
    http.get("*/api/worlds/:id/players", () => {
      // 登録後の一覧の読み直しは、画面が登録の応答を受け取った合図になる。
      if (joined) setTimeout(release, 50);
      return json({ items: [], next: null });
    }),
    http.get("*/api/worlds/:id/players/:playerId", async ({ params }) => {
      if (++reads === 1) {
        await early;
        return json({ player: null });
      }
      return json({
        player: {
          id: params.playerId,
          actorId: V,
          state: "ready",
          at: 0,
          name: "ミラ",
          icon: null,
        },
      });
    }),
    http.post("*/api/operations", async () => {
      await waitFor(() => expect(reads).toBe(1));
      joined = true;
      return json({ result: { state: "joining" } });
    }),
  );
  render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  fireEvent.change(await screen.findByLabelText("名前"), {
    target: { value: "ミラ" },
  });
  fireEvent.click(screen.getByRole("button", { name: "この設定で参加する" }));
  await early;
  expect(
    await screen.findByRole("link", { name: "この人物で始める →" }),
  ).toBeTruthy();
});

test("初期入力を改変せず受付し、同じ世界の管理画面へ進む", async () => {
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: ["/"] }),
      )}
    />,
  );
  const field = await screen.findByLabelText("世界の初期設定"),
    text = "山と川のある村。\n村民として参加する。";
  fireEvent.change(field, { target: { value: text } });
  fireEvent.change(screen.getByLabelText("この世界の予算上限（USD）"), {
    target: { value: "20" },
  });
  fireEvent.click(screen.getByRole("button", { name: "初期世界を生成する" }));
  await screen.findByRole("heading", { name: "世界構築" });
  expect(submitted).toMatchObject({ prompt: text, budgetUsd: 20 });
});

test("応答の主体が変わった場合は旧キャッシュと画面を破棄する", async () => {
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  await screen.findByRole("heading", { name: "世界構築" });
  await waitFor(() =>
    expect(Source.instances.some((source) => !source.closed)).toBe(true),
  );
  identity = B;
  Source.instances.find((source) => !source.closed)!.update();
  await screen.findByRole("button", { name: "世界一覧から開く" });
  expect(screen.queryByRole("heading", { name: "村民として" })).toBeNull();
});

test("SSEの重複を無視し、切断後は配信位置とスナップショットを取得し直す", async () => {
  let reads = 0,
    cursors = 0;
  server.use(
    http.get("*/api/worlds/:id", () => {
      reads++;
      return json(world);
    }),
    http.get("*/api/worlds/:id/cursor", () => {
      cursors++;
      return json({ cursor: cursors === 1 ? "0" : "10" });
    }),
  );
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  await waitFor(() => expect(Source.instances.length).toBe(1));
  const source = Source.instances[0]!;
  source.update("1");
  await waitFor(() => expect(reads).toBeGreaterThan(1));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "世界構築" })).toBeTruthy(),
  );
  const before = reads;
  source.update("1");
  expect(reads).toBe(before);
  source.onerror?.();
  await waitFor(() => expect(Source.instances.length).toBe(2), {
    timeout: 3000,
  });
  expect(source.closed).toBe(true);
  expect(Source.instances[1]!.url).toContain("after=10");
  expect(cursors).toBe(2);
  expect(reads).toBeGreaterThan(before);
});

test("構築期間は日数で入力し、端数を送信せず整数の日数を受け付ける", async () => {
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/worlds/${W}`] }),
      )}
    />,
  );
  const field = await screen.findByLabelText("さらに進める日数");
  expect((field as HTMLInputElement).value).toBe("1");
  fireEvent.change(field, { target: { value: "0.5" } });
  fireEvent.submit(field.closest("form")!);
  await screen.findByText("1日以上の整数で入力してください");
  expect(commands).toHaveLength(0);
  fireEvent.change(field, { target: { value: "2" } });
  fireEvent.submit(field.closest("form")!);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    command: "advance",
    duration: WORLD_DAY_MS * 2,
  });
});
