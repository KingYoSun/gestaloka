// @vitest-environment jsdom
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  test,
  expect,
  vi,
} from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
  act,
  within,
} from "@testing-library/react";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ChooseCommand,
  EvidenceEdit,
  type EvidenceOption,
  PlaySelection,
} from "@gestaloka/contracts";
import { App, createAppRouter } from "../../apps/web/src/App.js";
import { resetSession } from "../../apps/web/src/api.js";
import { useView } from "../../apps/web/src/analytics.js";
vi.mock("../../apps/web/src/analytics.js", async (original) => ({
  ...(await original<object>()),
  useView: vi.fn(),
}));
const user = "00000000-0000-4000-8000-000000000001",
  world = "00000000-0000-4000-8000-000000000002",
  actor = "00000000-0000-4000-8000-000000000003",
  scene = "00000000-0000-4000-8000-000000000004",
  peer = "00000000-0000-4000-8000-000000000005";
type Entry = {
  actorId: string;
  label: string;
  input: string;
  result: { state: string };
};
let entries: Entry[] = [],
  comment: string | undefined,
  posted: {
    requestId: string;
    command: string;
    actorId: string | null;
    to?: string;
  }[] = [],
  drop = false,
  publicDiceBasis = false,
  spectating = false;
let view: Record<string, unknown>;
const receipts = new Map<string, unknown>();
const previews: PlaySelection[] = [];
const chosen: ChooseCommand[] = [];
const json = (value: unknown, status = 200) =>
  HttpResponse.json(value as never, {
    status,
    headers: { "X-Gestaloka-Subject": user },
  });
const server = setupServer(
  http.get("*/api/commerce-disclosure", () =>
    HttpResponse.json({ disclosure: null }),
  ),
  http.get("*/api/session", () => json({ id: user })),
  http.post("*/api/session", () => json({ id: user })),
  http.get("*/api/account", () =>
    json({ member: { id: user, role: "user", banned: false } }),
  ),
  http.get("*/api/account/spectating", () =>
    json({ public: spectating, publicDiceBasis }),
  ),
  http.put("*/api/account/spectating", async ({ request }) => {
    const update = (await request.json()) as {
      public?: boolean;
      publicDiceBasis?: boolean;
    };
    spectating = update.public ?? spectating;
    publicDiceBasis = update.publicDiceBasis ?? publicDiceBasis;
    return json({ public: spectating, publicDiceBasis });
  }),
  http.get("*/api/worlds/:id/knowledge", () =>
    json({ viewerId: actor, items: [], next: null, previous: null }),
  ),
  http.get("*/api/worlds/:id/session", ({ request }) => {
    if (new URL(request.url).searchParams.get("view") !== "screen")
      return json(view);
    return json({
      ...view,
      screen: {
        own: { actorId: actor, name: "観測者", profile: [], states: [] },
        people: [],
        neighbors: view.neighbors ?? [],
        exchangeOffers: view.exchangeOffers ?? [],
        past: [],
        place: view.place,
        belongings: view.belongings,
        companions: view.companions,
        applications: view.applications ?? [],
      },
    });
  }),
  http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
    const selection = PlaySelection.parse(await request.json());
    previews.push(selection);
    const draw =
      selection.direct?.command === "draw" ? selection.direct : undefined;
    return json({
      fields: [],
      evidence: [],
      ready: true,
      revision: selection.requestId,
      expectedSp: draw?.versionId ? 1 : 0,
      versionId: draw?.versionId,
      usedBytes: 1200,
      limitBytes: 30720,
      materialBytes: 200,
      materialLimitBytes: 24576,
    });
  }),
  http.post("*/api/worlds/:id/session", async ({ request }) => {
    const body = (await request.json()) as {
      requestId: string;
      command: string;
      text?: string;
      accept?: boolean;
      targetId?: string;
      to?: string;
      query?: { kind: string };
    };
    posted.push({
      requestId: body.requestId,
      command: body.command,
      ...(body.to && { to: body.to }),
      actorId: new URL(request.url).searchParams.get("actorId"),
    });
    const order =
      body.command === "choose" ? ChooseCommand.parse(body) : undefined;
    if (order) chosen.push(order);
    if (receipts.has(body.requestId)) return json(receipts.get(body.requestId));
    if (body.command === "companion-wait")
      view.departureFollowers = (
        view.departureFollowers as { targetId: string }[]
      ).filter((person) => person.targetId !== body.targetId);
    if (body.command === "home-set")
      view.home = {
        placeId: "00000000-0000-4000-8000-000000000006",
        name: view.place,
      };
    if (body.command === "search") {
      view.callsUsed = Number(view.callsUsed) + 1;
      return json({
        ...view,
        material: {
          node: { text: "本人だけに返った素材" },
          states: [
            {
              node: { text: "満腹。" },
              lifetime: "本人の手番であと1回続く",
              relation: { release: "本人が手番を2回終える。" },
            },
          ],
        },
        ...(body.query?.kind === "self"
          ? {
              arriving: [
                {
                  items: [{ label: "木箱", count: 2 }, { label: "粘土" }],
                  dueAt: "2026-11-21T04:00:00.000Z",
                },
              ],
              pendingStates: [
                {
                  text: "小箱",
                  request: "木板で小箱を作る",
                  completedStages: [
                    {
                      text: "作業の準備が整っている。",
                      at: "2026-11-21T03:00:00.000Z",
                    },
                  ],
                  remainingStages: 0,
                  next: "最後の段です。",
                },
                { text: "掲示板の依頼", kind: "commission" },
              ],
            }
          : {}),
      });
    }
    if (body.command === "say") {
      entries.push({
        actorId: actor,
        label: "観測者",
        input: body.text!,
        result: { state: "accepted" },
      });
      view.callsUsed = Number(view.callsUsed) + 1;
    }
    if (body.command === "comment") {
      comment = body.text;
      view.commentUsed = true;
    }
    if (body.command === "end-turn") {
      view.entries = [
        {
          id: "1",
          payload: { entries: [...entries], ...(comment ? { comment } : {}) },
        },
      ];
      entries = [];
      comment = undefined;
      view.commentUsed = false;
      view.callsUsed = 0;
    }
    if (order?.direct?.command === "receive") {
      view.receiving = null;
      view.actorId = peer;
    }
    if (body.command === "finish") {
      delete view.sessionId;
      view.members = [];
      view.result = { entries: view.entries };
    }
    const result = { ...view };
    receipts.set(body.requestId, result);
    if (drop) {
      drop = false;
      return HttpResponse.error();
    }
    return json(result);
  }),
);
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  localStorage.clear();
  resetSession();
  receipts.clear();
  previews.length = 0;
  chosen.length = 0;
  entries = [];
  comment = undefined;
  posted = [];
  drop = false;
  spectating = false;
  publicDiceBasis = false;
  view = {
    viewerId: actor,
    aiControlled: false,
    sessionId: scene,
    actorId: actor,
    callsUsed: 0,
    callsLimit: 8,
    commentUsed: false,
    members: [{ actorId: actor, sceneId: scene }],
    characters: [{ actorId: actor, name: "観測者", icon: null }],
    entries: [],
    legacy: [],
    receiving: null,
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  vi.unstubAllGlobals();
  resetSession();
});
afterAll(() => server.close());
const playPath = `/worlds/${world}/play?actorId=${actor}`;
const watchPath = `/worlds/${world}/watch/${actor}`;
const show = (path = playPath) =>
  render(
    <App
      navigation={createAppRouter(
        createMemoryHistory({
          initialEntries: [path],
        }),
      )}
    />,
  );
// 申請と操作は、画面下部のボタンから開くダイアログの中にある。
const open = async (name: string) =>
  fireEvent.click(
    await screen.findByRole("button", { name }, { timeout: 5000 }),
  );

test("公開設定を保存すると本人のプレイ画面だけで観戦URLをコピーできる", async () => {
  const account = show("/account");
  const label = "他のユーザーからの観戦を許可する";
  const option = (await screen.findByRole(
    "checkbox",
    { name: label },
    {
      timeout: 5000,
    },
  )) as HTMLInputElement;
  const basis = screen.getByRole("checkbox", {
    name: /ダイスの上限/,
  }) as HTMLInputElement;
  expect(basis.checked).toBe(false);
  fireEvent.click(basis);
  await waitFor(() => expect(basis.checked).toBe(true));
  expect(option.checked).toBe(false);
  fireEvent.click(option);
  await waitFor(() => expect(option.checked).toBe(true));
  account.unmount();

  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    show();
    await open("観戦URLをコピー");
    await screen.findByText("観戦URLをコピーしました。");
    expect(writeText).toHaveBeenCalledWith(
      new URL(watchPath, location.origin).href,
    );
    fireEvent.click(screen.getByRole("link", { name: "アカウント設定" }));
    const saved = (await screen.findByRole(
      "checkbox",
      { name: label },
      {
        timeout: 5000,
      },
    )) as HTMLInputElement;
    expect(saved.checked).toBe(true);
    fireEvent.click(saved);
    await waitFor(() => expect(saved.checked).toBe(false));
    expect(spectating).toBe(false);
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("初期表示の再生を省き、最新ログが進むと選んだ音色と音量で一度鳴る", async () => {
  const start = vi.fn();
  const gain = { gain: { value: 1 }, connect: vi.fn() };
  vi.stubGlobal(
    "AudioContext",
    class {
      state = "running";
      decodeAudioData = vi.fn().mockResolvedValue({});
      createGain = () => gain;
      createBufferSource = () => ({ connect: () => gain, start, stop() {} });
    },
  );
  const loadSound = vi.fn();
  server.use(
    http.get(/\/sounds\/electro\.mp3$/, () => {
      loadSound();
      return HttpResponse.arrayBuffer(new ArrayBuffer(1));
    }),
  );
  view.sceneId = scene;
  const turn = (id: string, message: string) => ({
    id,
    payload: { transition: { at: "2026-11-26T00:00:00Z", message } },
  });
  view.entries = [turn("9007199254740992", "先に届いた記録")];
  show();
  await screen.findByText("先に届いた記録");
  await open("効果音設定");
  const settings = within(
    screen.getByRole("dialog", { name: "プレイログの効果音" }),
  );
  const toggle = settings.getByRole<HTMLInputElement>("checkbox", {
    name: "新しいログが届いたら効果音を鳴らす",
  });
  expect(toggle.checked).toBe(false);
  const picker = settings.getByRole("combobox", { name: "音色" });
  expect(within(picker).getAllByRole("option")).toHaveLength(4);
  fireEvent.change(picker, { target: { value: "electro" } });
  fireEvent.change(settings.getByRole("slider", { name: /音量/ }), {
    target: { value: "30" },
  });
  fireEvent.click(toggle);
  await open("閉じる");
  expect(start).not.toHaveBeenCalled();
  view.entries = [turn("9007199254740993", "新しく届いた記録")];
  await screen.findByText("新しく届いた記録", {}, { timeout: 3000 });
  await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
  expect(loadSound).toHaveBeenCalledTimes(1);
  expect(gain.gain.value).toBe(0.3);
  view.actorId = peer;
  await screen.findByText(/の手番を待っています/, {}, { timeout: 3000 });
  expect(start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("link", { name: "アカウント設定" }));
  const saved = await screen.findByRole<HTMLSelectElement>("combobox", {
    name: "音色",
  });
  expect(saved.value).toBe("electro");
});

test("観戦画面で進行中のセッションの記録を前後に移動し、同席者のプロフィールと状態を開ける", async () => {
  const ownerReads = vi.fn();
  const traveler = "00000000-0000-4000-8000-000000000006",
    angler = "00000000-0000-4000-8000-000000000007";
  const person = (actorId: string, name: string) => ({
    actorId,
    name,
    icon: null,
    profile: [],
    states: [],
  });
  server.use(
    http.get("*/api/worlds/:id/place/people", ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get("view")).toBe("spectate");
      expect(query.get("actorId")).toBe(actor);
      return json(
        query.get("after") === traveler
          ? { people: [person(angler, "釣り人")], next: null }
          : { people: [person(traveler, "旅人")], next: traveler },
      );
    }),
    http.get("*/api/worlds/:id/session", () => {
      ownerReads();
      return json(view);
    }),
    http.get("*/api/worlds/:id/spectate", ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get("actorId")).toBe(actor);
      const earlier = query.has("before");
      if (earlier) expect(query.get("before")).toBe("2");
      return json({
        name: "観測者",
        scene: {
          id: scene,
          place: "渡し場",
          neighbors: [],
          entries: [
            {
              id: earlier ? "1" : "2",
              lines: [
                {
                  speaker: "渡し守",
                  text: earlier ? "菜の花が咲いている" : "渡し船が戻った",
                },
              ],
            },
            ...(earlier
              ? []
              : [{ id: "3", lines: [{ text: "船が岸に着いた" }] }]),
          ],
          before: earlier ? null : "2",
          turnActorId: actor,
          turnStartedAt: new Date(Date.now() - 65_000).toISOString(),
          characters: [
            {
              actorId: actor,
              name: "観測者",
              icon: null,
              profile: [],
              states: [],
            },
            {
              actorId: peer,
              name: "渡し守",
              icon: null,
              profile: [
                "川を渡す船頭",
                "日に焼けた腕。（解除の条件: 外見が変わったときに終わる。）",
              ],
              states: ["櫂を握っている"],
            },
          ],
        },
      });
    }),
  );
  show(watchPath);
  await screen.findByRole("button", { name: "観測者のプロフィール（手番中）" });
  expect(screen.queryByRole("button", { name: "BOOK" })).toBeNull();
  expect(useView).toHaveBeenLastCalledWith("other_player_view", actor);
  screen.getByLabelText(/^手番の経過時間 01:0\d$/);
  await open("渡し守のプロフィール");
  const profile = screen.getByRole("dialog");
  within(profile).getByText("川を渡す船頭");
  // 本文は見出しとして見せ、解除の条件は開くまで隠す（#1220）。
  const folded = within(profile)
    .getByText("日に焼けた腕。")
    .closest("details")!;
  expect(folded.open).toBe(false);
  within(folded).getByText("解除の条件: 外見が変わったときに終わる。");
  within(profile).getByText("櫂を握っている");
  await open("閉じる");
  // 同じ場所にいる別のセッションの人物は、モーダルで前後のページへ移りながら見る。
  await open("同じ場所にいる別セッションの人物");
  const others = screen.getByRole("dialog");
  await within(others).findByRole("button", { name: "旅人のプロフィール" });
  const page = (name: string) =>
    within(others).getByRole<HTMLButtonElement>("button", { name });
  expect(page("前へ").disabled).toBe(true);
  fireEvent.click(page("次へ"));
  await within(others).findByRole("button", { name: "釣り人のプロフィール" });
  expect(page("次へ").disabled).toBe(true);
  fireEvent.click(page("前へ"));
  await within(others).findByRole("button", { name: "旅人のプロフィール" });
  await open("閉じる");
  await screen.findByRole("heading", { name: "「観測者」の観戦" });
  await screen.findByText("渡し船が戻った");
  await open("効果音設定");
  expect(
    screen.getByRole("dialog", { name: "プレイログの効果音" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "試聴する" })).toBeTruthy();
  await open("閉じる");
  const log = screen.getByRole("region", { name: "セッションのチャット" });
  expect(within(log).getAllByRole("article")[0]?.textContent).toContain(
    "船が岸に着いた",
  );
  const scrollTo = vi.fn();
  log.scrollTo = scrollTo;
  Object.defineProperty(log, "scrollHeight", { value: 1800 });
  await open("最下部に移動");
  await open("最上部へ移動");
  expect(scrollTo.mock.calls).toEqual([[{ top: 1800 }], [{ top: 0 }]]);
  await open("前の記録を表示");
  await screen.findByText("菜の花が咲いている");
  expect(screen.queryByText("渡し船が戻った")).toBeNull();
  await open("最新の記録へ戻る");
  await screen.findByText("渡し船が戻った");
  expect(screen.queryByRole("button", { name: "観戦URLをコピー" })).toBeNull();
  expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
  expect(ownerReads).not.toHaveBeenCalled();
});

test("プレイ画面は最新の記録だけを読み、前の記録へ移っても操作すると最新へ戻る", async () => {
  const row = (id: string, input: string) => ({
    id,
    payload: { entries: [{ actorId: actor, input, result: {} }] },
  });
  const reads: (string | null)[] = [];
  server.use(
    http.get("*/api/worlds/:id/session", ({ request }) => {
      const before = new URL(request.url).searchParams.get("before");
      reads.push(before);
      return json({
        ...view,
        entries: [before ? row("1", "以前の行動") : row("2", "最近の行動")],
        before: before ? null : "2",
        screen: {
          own: { actorId: actor, name: "観測者", profile: [], states: [] },
          people: [],
          neighbors: [],
          past: [],
        },
      });
    }),
  );
  show();
  await screen.findByText("最近の行動");
  expect(useView).toHaveBeenLastCalledWith("own_player_view", world);
  await open("前の記録を表示");
  await screen.findByText("以前の行動");
  expect(screen.queryByText("最近の行動")).toBeNull();
  expect(screen.queryByRole("button", { name: "前の記録を表示" })).toBeNull();
  await open("最新の記録へ戻る");
  await screen.findByText("最近の行動");
  await open("前の記録を表示");
  await screen.findByText("以前の行動");
  await open("操作");
  await open("手番を終える");
  await screen.findByText("最近の行動");
  expect(posted.map(({ command }) => command)).toEqual(["end-turn"]);
  expect(reads).toContain("2");
});

test("非公開の観戦URLを開いてもログイン状態を保持する", async () => {
  server.use(
    http.get("*/api/worlds/:id/spectate", () =>
      json({ code: "SPECTATE_NOT_FOUND", message: "観戦できません" }, 404),
    ),
  );
  show(watchPath);
  await screen.findByText("観戦できません");
  expect(screen.getByRole("link", { name: "アカウント設定" })).toBeTruthy();
});

test("手番外に現在地をHomeに設定し、表示を更新する", async () => {
  view.actorId = peer;
  view.place = "渡し場";
  show();
  await open("現在地をHomeにする");
  await waitFor(() => expect(screen.getAllByText("渡し場")).toHaveLength(2));
  expect(posted).toEqual([
    { requestId: expect.any(String), command: "home-set", actorId: actor },
  ]);
});

test("セッションの外で申請を開き、受領を確定する", async () => {
  delete view.sessionId;
  view.members = [];
  let accepted = false;
  server.use(
    http.get("*/api/worlds/:id/session", () =>
      json({
        ...view,
        screen: {
          own: { actorId: actor, name: "観測者", profile: [], states: [] },
          people: [],
          neighbors: [],
          past: [],
          applications: accepted
            ? []
            : [
                {
                  id: scene,
                  senderId: peer,
                  senderName: "渡し守",
                  text: "水位が下がったら渡し場を確認する",
                  deadline: "2030-01-01T00:00:00.000Z",
                  awaitingYou: true,
                  preview: [],
                },
              ],
        },
      }),
    ),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      const order = ChooseCommand.parse(await request.json());
      expect(order).toMatchObject({
        command: "choose",
        revision: order.requestId,
        direct: {
          command: "receive",
          requestId: order.requestId,
          applicationId: scene,
          accept: true,
        },
      });
      accepted = true;
      return json({ state: "accepted", message: "申請を確定しました" });
    }),
  );
  show();
  await open("受領と交換（1件）");
  await screen.findByText("水位が下がったら渡し場を確認する");
  fireEvent.click(screen.getByRole("button", { name: "承認する" }));
  await screen.findByText("申請を確定しました");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "承認する" })).toBeNull(),
  );
});

test("交換の応答を失っても見積もりをやり直さず、同じ選択と版を再送する", async () => {
  view.belongings = {
    items: [{ id: world, label: "銅貨", count: 3 }],
    storages: [],
    skills: [],
  };
  view.exchangeOffers = [
    {
      id: scene,
      sellerId: peer,
      itemLabel: "焼き菓子",
      storageId: actor,
      itemId: user,
      count: 1,
      paymentLabel: "銅貨",
      paymentCount: 1,
      text: "焼き菓子を銅貨1枚で交換します",
    },
  ];
  show();
  await open("受領と交換");
  drop = true;
  await open("交換する");
  await open("保存した同じ要求で確認する");
  await waitFor(() => expect(posted).toHaveLength(2));
  expect(previews).toHaveLength(1);
  expect(chosen[0]).toMatchObject({
    template: "direct",
    revision: previews[0]!.requestId,
    direct: { command: "exchange", offerId: scene, paymentItemId: world },
  });
  expect(posted[0]).toEqual(posted[1]);
  expect(chosen[0]).toEqual(chosen[1]);
});

test("出現した一団を一人分の同席枠に現在数つきで表示する", async () => {
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "鳥", icon: null, count: 4 },
  ];
  show();
  const group = await screen.findByRole("button", {
    name: "鳥 ×4のプロフィール",
  });
  expect(within(group).getByText("×4")).toBeTruthy();
});

test("同席者が二人以上いるとき、次の手番の相手を選んで手番を終える", async () => {
  const other = "00000000-0000-4000-8000-0000000000a1",
    bird = "00000000-0000-4000-8000-0000000000a2";
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "相手", icon: null },
    { actorId: other, name: "旅人", icon: null },
    { actorId: bird, name: "鳥", icon: null, instant: true },
  ];
  show();
  await open("操作");
  const select = await screen.findByLabelText("次の手番");
  expect(
    within(select)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["順番どおり", "相手", "旅人"]);
  fireEvent.change(select, { target: { value: other } });
  fireEvent.click(screen.getByRole("button", { name: "手番を終える" }));
  await waitFor(() =>
    expect(posted.at(-1)).toMatchObject({ command: "end-turn", to: other }),
  );
});

test("観察結果とセッションのチャットに同じ出現描写を表示する", async () => {
  const appearanceText = "鳥が枝から飛び立った。";
  const commands = vi.fn();
  server.use(
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      commands(await request.json());
      view.entries = [
        {
          id: "1",
          payload: {
            entries: [{ actorId: actor, input: appearanceText, result: {} }],
          },
        },
      ];
      return json({
        material: { node: { text: "本人だけに返った素材" } },
        appearanceText,
        action: { command: "observe" },
      });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(
    await screen.findByRole("button", { name: "周囲を観察する" }),
  );
  const search = (await screen.findByText("自分への観察結果")).parentElement!;
  const chat = screen.getByLabelText("セッションのチャット");
  for (const text of appearanceText.split("\n\n")) {
    await within(search).findByText(text);
    await within(chat).findByText(text);
  }
  expect(within(chat).queryByText("本人だけに返った素材")).toBeNull();
  expect(commands).toHaveBeenCalledWith(
    expect.objectContaining({
      command: "observe",
      query: { kind: "surroundings" },
    }),
  );
});

test("本人の素材を個別表示し、手番終了時に入力・結果・任意コメントを共有する", async () => {
  show();
  await screen.findByRole(
    "heading",
    { name: "1人のセッション" },
    { timeout: 5000 },
  );
  await open("操作");
  fireEvent.click(screen.getByRole("button", { name: "自分の情報" }));
  await screen.findByText("本人だけに返った素材");
  screen.getByText(
    "満腹。（本人の手番であと1回続く。解除の条件: 本人が手番を2回終える。）",
  );
  const arriving = screen.getByText("届く予定").parentElement!;
  expect(arriving.textContent).toContain("木箱 ×2、粘土");
  expect(arriving.querySelector("time")?.dateTime).toBe(
    "2026-11-21T04:00:00.000Z",
  );
  const reserved = screen.getByText("段階を踏む予約").parentElement!;
  for (const text of [
    "木板で小箱を作る",
    "済み：作業の準備が整っている。",
    "今の段：小箱",
    "次にすること：最後の段です。",
  ])
    expect(reserved.textContent).toContain(text);
  expect(reserved.textContent).not.toContain("掲示板の依頼");
  const field = screen.getByLabelText("発言・ターンコメント");
  fireEvent.change(field, { target: { value: "記録の方法を提案する" } });
  fireEvent.compositionStart(field);
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229, isComposing: true });
  fireEvent.compositionEnd(field);
  expect(posted.filter((p) => p.command === "say")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  await waitFor(() => expect(view.callsUsed).toBe(2));
  const chat = screen.getByLabelText("セッションのチャット");
  expect(within(chat).queryByText("記録の方法を提案する")).toBeNull();
  fireEvent.change(field, { target: { value: "次の観測につなげたい" } });
  fireEvent.click(
    screen.getByRole("button", { name: "ターンコメントを付ける" }),
  );
  await waitFor(() =>
    expect(
      (
        screen.getByRole("button", {
          name: "ターンコメントを付ける",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true),
  );
  fireEvent.click(screen.getByRole("button", { name: "手番を終える" }));
  await within(chat).findByText("記録の方法を提案する");
  expect(chat.textContent).toContain("次の観測につなげたい");
  expect(chat.textContent).not.toContain("本人だけに返った素材");
  expect(chat.textContent).not.toContain("届く予定");
  fireEvent.click(
    screen.getByRole("button", { name: "自分のプレイを終了する" }),
  );
  await screen.findByRole("heading", {
    name: "今回のプレイを終了しました",
    hidden: true,
  });
  expect(chat.textContent).toContain("記録の方法を提案する");
  expect(posted.every((p) => p.actorId === actor)).toBe(true);
});

test("手動で操作する人物の待機を、下部のボタンから解除する", async () => {
  const released: unknown[] = [];
  server.use(
    http.post("*/api/worlds/:id/waiting", async ({ request }) => {
      released.push({
        actorId: new URL(request.url).searchParams.get("actorId"),
        ...((await request.json()) as object),
      });
      return json({ state: "standby", active: false, actionable: false });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(
    await screen.findByRole("button", { name: "待機を解除する" }),
  );
  await screen.findByRole("button", { name: "待機を解除しました" });
  expect(released).toEqual([{ actorId: actor, active: false }]);
});

test("欲求とSPの残りを、どのタブでもプレイヤーの名前の下に示す", async () => {
  view.needs = [
    { id: peer, label: "空腹", turns: 150, remaining: 54, active: false },
    { id: scene, label: "渇き", turns: 100, remaining: 61, active: true },
  ];
  view.dailySp = {
    remaining: 99,
    limit: 100,
    resetsAt: "2026-12-14T19:00:00.000Z",
  };
  show();
  const player = await screen.findByRole("complementary", {
    name: "プレイヤー情報",
  });
  const name = within(player).getByText("観測者", { exact: false });
  expect([...name.children].map((line) => line.textContent)).toEqual([
    "空腹 残り54/150",
    "渇き 残り61/100（発生中）",
    "SP 残り99/100",
  ]);
  delete view.needs;
  await waitFor(() => expect(name.textContent).toBe("観測者SP 残り99/100"), {
    timeout: 5000,
  });
});

test("通知の未読をプレイヤー情報に示し、「通知を読む」を押したときだけ既読にする", async () => {
  view.actorId = peer;
  const reads: (string | null)[] = [];
  const at = "2026-11-21T04:00:00.000Z";
  server.use(
    http.get("*/api/worlds/:id/notices", ({ request }) => {
      reads.push(new URL(request.url).searchParams.get("actorId"));
      delete view.unreadNotices;
      return json({
        notices: [{ id: scene, at, text: "木箱が届きました。", unread: true }],
      });
    }),
  );
  show();
  const player = await screen.findByRole("complementary", {
    name: "プレイヤー情報",
  });
  expect(within(player).getByRole("tab", { name: "通知" })).toBeTruthy();
  view.unreadNotices = 1;
  const drawer = await screen.findByRole(
    "button",
    { name: "プレイヤー情報（未読の通知 1件）" },
    { timeout: 5000 },
  );
  expect(
    within(player).getByRole("tab", { name: /通知.*未読.*1件/ }),
  ).toBeTruthy();
  fireEvent.click(drawer);
  const dialog = await screen.findByRole("dialog", { name: "プレイヤー情報" });
  expect(reads).toEqual([]);
  fireEvent.mouseDown(
    within(dialog).getByRole("tab", { name: /通知.*未読.*1件/ }),
    {
      button: 0,
      ctrlKey: false,
    },
  );
  const press = await within(dialog).findByRole("button", {
    name: "通知を読む",
  });
  expect(reads).toEqual([]);
  fireEvent.click(press);
  const body = await within(dialog).findByText("木箱が届きました。");
  expect(body.parentElement?.querySelector("time")?.dateTime).toBe(at);
  await within(dialog).findByRole("tab", { name: "通知" });
  expect(reads).toEqual([actor]);
  expect(posted).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
  await screen.findByRole("button", { name: "プレイヤー情報" });
});

test("NPC専用リストは照合中と失敗時に前回の所在地を消す", async () => {
  let verified = true;
  let fail = false;
  const at = "2026-12-29T05:00:00.000Z";
  const updates: unknown[] = [];
  server.use(
    http.get("*/api/worlds/:id/npc-base-list", () =>
      fail
        ? json({ code: "UNAVAILABLE", message: "通信エラー" }, 503)
        : json({
            items: [
              {
                targetId: peer,
                name: "架空のNPC",
                location: verified
                  ? { place: "架空の工房", checkedAt: at, atBase: true }
                  : null,
              },
            ],
            next: null,
          }),
    ),
    http.post("*/api/worlds/:id/npc-base-list", async ({ request }) => {
      updates.push(await request.json());
      return json({ targetId: peer, state: "removed" });
    }),
  );
  show();
  const player = await screen.findByRole(
    "complementary",
    {
      name: "プレイヤー情報",
    },
    { timeout: 7000 },
  );
  fireEvent.mouseDown(
    within(player).getByRole("tab", { name: "NPC専用リスト" }),
    {
      button: 0,
      ctrlKey: false,
    },
  );
  await within(player).findByText(/拠点に在席.*架空の工房/);
  verified = false;
  fireEvent.click(
    within(player).getByRole("button", { name: "最新の所在を確認" }),
  );
  await within(player).findByText("確認できません");
  expect(within(player).queryByText(/架空の工房/)).toBeNull();
  fireEvent.click(within(player).getByRole("button", { name: "解除" }));
  await waitFor(() =>
    expect(updates).toEqual([
      { action: "remove", targetId: peer, requestId: expect.any(String) },
    ]),
  );
  await within(player).findByText("確認できません");
  verified = true;
  fireEvent.click(
    within(player).getByRole("button", { name: "最新の所在を確認" }),
  );
  await within(player).findByText(/架空の工房/);
  fail = true;
  fireEvent.click(
    within(player).getByRole("button", { name: "最新の所在を確認" }),
  );
  await within(player).findByText("確認できません");
  expect(within(player).queryByText(/架空の工房/)).toBeNull();
}, 12000);

test("NPC専用リストはオフラインでの再確認時に所在地を消し、接続復帰で読み直す", async () => {
  let place = "架空の工房";
  let reads = 0;
  server.use(
    http.get("*/api/worlds/:id/npc-base-list", () => {
      reads++;
      return json({
        items: [
          {
            targetId: peer,
            name: "架空のNPC",
            location: { place, checkedAt: "2026-12-29T05:00:00.000Z" },
          },
        ],
        next: null,
      });
    }),
  );
  show();
  const player = await screen.findByRole(
    "complementary",
    { name: "プレイヤー情報" },
    { timeout: 7000 },
  );
  const panel = within(player);
  fireEvent.mouseDown(panel.getByRole("tab", { name: "NPC専用リスト" }), {
    button: 0,
    ctrlKey: false,
  });
  await panel.findByText(/架空の工房/);
  const initialReads = reads;
  fireEvent(window, new Event("offline"));
  try {
    fireEvent.click(panel.getByRole("button", { name: "最新の所在を確認" }));
    await panel.findByText("確認できません");
    expect(panel.queryByText(/架空の工房/)).toBeNull();
    expect(reads).toBe(initialReads);

    place = "架空の広場";
    fireEvent(window, new Event("online"));
    await panel.findByText(/架空の広場/);
    expect(reads).toBeGreaterThan(initialReads);
    expect(panel.queryByText(/架空の工房/)).toBeNull();
    expect(panel.queryByText("確認できません")).toBeNull();
  } finally {
    fireEvent(window, new Event("online"));
  }
}, 12000);

test("旧サーバーでNPC専用の照会がなくてもプレイ画面を開いたままにできる", async () => {
  server.use(
    http.get("*/api/worlds/:id/npc-base-list", ({ request }) => {
      const { pathname, search } = new URL(request.url);
      return HttpResponse.json(
        {
          message: `Route GET:${pathname}${search} not found`,
          error: "Not Found",
          statusCode: 404,
        },
        { status: 404 },
      );
    }),
  );
  show();
  const player = await screen.findByRole(
    "complementary",
    {
      name: "プレイヤー情報",
    },
    { timeout: 7000 },
  );
  fireEvent.mouseDown(
    within(player).getByRole("tab", { name: "NPC専用リスト" }),
    {
      button: 0,
      ctrlKey: false,
    },
  );
  await within(player).findByText(
    "このサーバーではNPC専用リストを利用できません。",
  );
  expect(within(player).getByRole("tab", { name: "通知" })).toBeTruthy();
}, 12000);

test("通知タブの開閉と種類の選択では読まず、押したときに選んだ種類だけを読み、失敗しても前の結果や全部を出さない", async () => {
  const at = "2026-11-21T04:00:00.000Z",
    reads: string[] = [];
  let answer = () => Promise.resolve(200),
    supported: unknown = ["operator", "message", "friend"],
    checks = 0;
  const reply = (text: string) =>
    json({ notices: [{ id: scene, at, text, unread: true }] });
  server.use(
    http.get("*/api/session", () => {
      checks++;
      return json({ id: user, noticeCategories: supported });
    }),
    http.get("*/api/worlds/:id/notices", () => {
      reads.push("全部");
      view.unreadNotices = 0;
      return reply("木箱が届きました。");
    }),
    http.get("*/api/worlds/:id/notices/filtered", async ({ request }) => {
      reads.push(new URL(request.url).searchParams.get("category")!);
      const status = await answer();
      if (status !== 200)
        return json({ code: "UNAVAILABLE", message: "応答できません" }, status);
      view.unreadNotices = 2;
      return reply("架空の伝言");
    }),
  );
  view.unreadNotices = 3;
  show();
  const player = await screen.findByRole("complementary", {
    name: "プレイヤー情報",
  });
  const open = (name: RegExp) =>
    fireEvent.mouseDown(within(player).getByRole("tab", { name }), {
      button: 0,
      ctrlKey: false,
    });
  const select = () =>
    within(player).getByRole<HTMLSelectElement>("combobox", {
      name: "通知の種類",
    });
  const choose = (value: string) =>
    fireEvent.change(select(), { target: { value } });
  const press = () =>
    fireEvent.click(within(player).getByRole("button", { name: "通知を読む" }));
  const unread = (count: number) =>
    within(player).findByRole(
      "tab",
      { name: new RegExp(`通知.*未読.*${count}件`) },
      { timeout: 5000 },
    );
  // 開く・種類を選ぶ・別のタブへ移って開き直す。どれも取得しない。
  open(/通知/);
  expect(select().value).toBe("");
  choose("message");
  choose("operator");
  open(/プロフィール/);
  open(/通知/);
  expect(select().value).toBe("operator");
  choose("message");
  await unread(3);
  expect(reads).toEqual([]);
  // 取得中は種類を変えられず、別のタブへ移って開き直しても重ねて取得しない。
  let release!: (status: number) => void;
  answer = () => new Promise<number>((resolve) => (release = resolve));
  press();
  await waitFor(() => expect(reads).toEqual(["message"]));
  expect(select().disabled).toBe(true);
  open(/プロフィール/);
  open(/通知/);
  expect(select().disabled).toBe(true);
  release(200);
  await within(player).findByText("架空の伝言");
  await unread(2);
  expect(reads).toEqual(["message"]);
  // 読める未読が残っていても残っていなくても、ボタンは同じ。
  within(player).getByRole("button", { name: "通知を読む" });
  // 失敗したときは、選んだ種類のままエラーだけを示す。
  choose("friend");
  expect(within(player).queryByText("架空の伝言")).toBeNull();
  answer = () => Promise.resolve(503);
  press();
  await within(player).findByText("応答できません");
  expect(reads).toEqual(["message", "friend"]);
  expect(within(player).queryByText("架空の伝言")).toBeNull();
  // 旧版のサーバーは対応する種類を返さない。形が違う応答も、対応を確かめられない。絞り込みも「全部」も送らず、画面と応答待ちの控えを残す。
  const held = `gestaloka:${user}:pending:${world}:session`;
  localStorage.setItem(held, "架空の控え");
  for (const [category, value] of [
    ["friend", undefined],
    ["message", "message"],
    ["friend", null],
    ["message", { message: true }],
    ["system", ["operator", "message", "friend"]],
  ] as const) {
    supported = value;
    choose(category);
    const before = checks;
    press();
    await within(player).findByText(/この種類での絞り込みを使えません/);
    expect(checks).toBe(before + 1);
  }
  expect(reads).toEqual(["message", "friend"]);
  expect(localStorage.getItem(held)).toBe("架空の控え");
  localStorage.removeItem(held);
  expect(select().value).toBe("system");
  await unread(2);
  // 「全部」に戻しても、押すまで取得しない。
  choose("");
  expect(reads).toHaveLength(2);
  press();
  await within(player).findByText("木箱が届きました。");
  expect(reads).toEqual(["message", "friend", "全部"]);
});

test("発言の応答待ちに書き始めた次の入力を消さない", async () => {
  let release!: () => void,
    started = false;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post("*/api/worlds/:id/session", async () => {
      started = true;
      await held;
      return json(view);
    }),
  );
  show();
  await open("操作");
  const field = await screen.findByRole("textbox", {
    name: "発言・ターンコメント",
  });
  fireEvent.change(field, { target: { value: "最初の発言" } });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  await waitFor(() => expect(started).toBe(true));
  fireEvent.change(field, { target: { value: "次の入力" } });
  release();
  await waitFor(() =>
    expect(
      (screen.getByRole("button", { name: "発言する" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect((field as HTMLTextAreaElement).value).toBe("次の入力");
});

test("発声が制限された状態を確認し、同じ入力を発声せずに使える", async () => {
  const body = vi.fn();
  const cause = {
    stateId: peer,
    shortId: "@a1b2c3d4",
    text: "喉が負傷している",
  };
  server.use(
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      const sent = (await request.json()) as { mode?: string };
      body(sent);
      return sent.mode === "nonverbal"
        ? json(view)
        : json(
            {
              code: "COMMAND_RESTRICTED",
              message:
                "発声できません。原因の状態 @a1b2c3d4「喉が負傷している」。",
              blockingStates: [cause],
            },
            409,
          );
    }),
  );
  show();
  await open("操作");
  const field = await screen.findByLabelText("発言・ターンコメント");
  fireEvent.change(field, { target: { value: "道を教えてほしい" } });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  expect(await screen.findByText(/@a1b2c3d4「喉が負傷している」/)).toBeTruthy();
  expect((field as HTMLTextAreaElement).value).toBe("道を教えてほしい");
  fireEvent.click(screen.getByRole("button", { name: "発声せずに行動する" }));
  await waitFor(() =>
    expect(body).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: "say",
        mode: "nonverbal",
        text: "道を教えてほしい",
      }),
    ),
  );
});

test("目撃した物品の参照と渡した先を表示する", async () => {
  view.characters = [
    { actorId: actor, name: "渡す人物", icon: null },
    { actorId: peer, name: "受け取る人物", icon: null },
  ];
  view.entries = [
    {
      id: "12",
      payload: {
        entries: [
          {
            actorId: actor,
            label: "渡す人物",
            input: "紐を渡す",
            result: {
              state: "accepted",
              items: [
                {
                  itemId: scene,
                  label: "紐",
                  holding: { fromId: actor, toId: peer },
                },
              ],
            },
          },
        ],
      },
    },
  ];
  show();
  expect(await screen.findByText("紐〈" + scene + "〉")).toBeTruthy();
  expect(screen.getByText(/渡す人物.*受け取る人物/)).toBeTruthy();
});

test("コマンド名がない行動結果を含む保存済みのプレイログを読める", async () => {
  view.entries = [
    {
      id: "12",
      payload: {
        entries: [
          {
            actorId: actor,
            input: "木箱を入口に移す",
            result: {
              state: "accepted",
              action: { message: "木箱はすでに入口にあります。" },
            },
          },
          {
            actorId: peer,
            input: "木箱を守る",
            result: { state: "accepted", action: { command: "oppose" } },
          },
        ],
      },
    },
  ];
  show();
  await screen.findByText("木箱を入口に移す");
  expect(screen.getByText("木箱を守る")).toBeTruthy();
  expect(screen.getAllByText("結果：受理しました")).toHaveLength(1);
});

test("受領の結果を本文で示し、表示文のない記録は空の行にしない", async () => {
  view.entries = [
    {
      id: "12",
      recordedAt: "2026-01-01T00:00:00.000Z",
      payload: { entries: [] },
    },
    {
      id: "13",
      recordedAt: "2026-01-01T00:00:01.000Z",
      payload: {
        receiptResult: {
          message: "縄の受け渡しが成立しました。\n縄を受け取った",
        },
      },
    },
  ];
  show();
  await screen.findByText(/縄の受け渡しが成立しました/);
  const log = screen.getByRole("region", { name: "セッションのチャット" });
  expect(log.querySelectorAll(".play-log-row")).toHaveLength(1);
});

test("同席者の判定の出目と成功範囲をプレイログで読める", async () => {
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "同席者", icon: null },
  ];
  view.entries = [
    {
      id: "12",
      payload: {
        entries: [
          {
            actorId: peer,
            input: "広場の先を探る",
            result: {
              outcome: { success: false },
              dice: ["判定 出目 42 / 100、成功は 25 以下（失敗）"],
              thresholdReasons: [
                "成功上限 25 の根拠：霧で広場の先を見通せない。",
              ],
            },
          },
          {
            actorId: actor,
            input: "足跡を調べる",
            result: {
              state: "accepted",
              diceReasons: ["判定で、技能「追跡」が有利に働きました"],
            },
          },
          {
            actorId: actor,
            input: "足場を作る",
            result: {
              outcome: { success: false },
              diceReasons: ["この案は振っていません。使える材料が足りません"],
            },
          },
        ],
      },
    },
  ];
  show();
  await screen.findByText("広場の先を探る");
  expect(
    screen.getByText(/出目 42 \/ 100、成功は 25 以下（失敗）/),
  ).toBeTruthy();
  expect(
    screen.getByText("この案は振っていません。使える材料が足りません"),
  ).toBeTruthy();
  expect(
    screen.getByText("判定で、技能「追跡」が有利に働きました"),
  ).toBeTruthy();
  const reason = screen.getByText(
    "成功上限 25 の根拠：霧で広場の先を見通せない。",
  );
  const details = reason.closest("details")!;
  expect(details.open).toBe(false);
  fireEvent.click(within(details).getByText("GM判定の根拠"));
  expect(details.open).toBe(true);
  expect(screen.getAllByText("GM判定の根拠")).toHaveLength(3);
  expect(screen.getAllByText(/出目/)).toHaveLength(1);
  expect(screen.queryByText(/不成立でした/)).toBeNull();
});

test("予約の要件が進んだかどうかと理由をプレイログで読め、文のない旧い記録でも壊れない（#1129）", async () => {
  const counted = "予約の要件「火床の番」を1回と数えました（1/2回）。";
  const skipped =
    "予約の要件「火床の番」は数えていません（1/2回）。判定に失敗しました。";
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "同席者", icon: null },
  ];
  view.entries = [
    {
      id: "13",
      payload: {
        entries: [
          {
            actorId: peer,
            input: "火床で鉄を焼く",
            result: {
              outcome: { success: true },
              advanced: { message: counted },
            },
          },
          {
            actorId: peer,
            input: "目を閉じて鉄を打つ",
            result: {
              outcome: { success: false },
              advanced: { message: skipped },
            },
          },
          {
            actorId: peer,
            input: "火床の番をする",
            result: {
              outcome: { success: true },
              advanced: { count: 2, provided: 1 },
            },
          },
        ],
      },
    },
  ];
  show();
  await screen.findByText("火床の番をする");
  expect(screen.getByText(counted)).toBeTruthy();
  expect(screen.getByText(skipped)).toBeTruthy();
});

test("判定直後に出目と根拠を応答データを開かずに読める", async () => {
  const dice = "判定 出目 12（3d6）、成功は 8 以下（失敗）";
  const reason = "成功上限 8 の根拠：霧が深く見通せる距離が短い。";
  server.use(
    http.post("*/api/worlds/:id/session", () =>
      json({
        outcome: { success: false },
        dice: [dice],
        thresholdReasons: [reason],
      }),
    ),
  );
  show();
  await open("操作");
  fireEvent.change(await screen.findByLabelText("発言・ターンコメント"), {
    target: { value: "霧の向こうに小鳥の姿を探す" },
  });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  expect(await screen.findByText(dice)).toBeTruthy();
  expect(screen.getByText(reason).closest("details")!.open).toBe(false);
});

test("受領判断を表示し、判断後は元の人物の通常手番へ戻る", async () => {
  view.members = [
    { actorId: actor, sceneId: scene },
    { actorId: peer, sceneId: scene },
  ];
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "相手", icon: null },
  ];
  view.receiving = {
    applicationId: scene,
    text: "道具の受領を申し出ています",
    deadline: new Date(Date.now() + 600000).toISOString(),
  };
  show();
  await open("操作");
  await screen.findByRole("button", { name: "受け入れる" });
  expect(screen.queryByRole("button", { name: "自分の情報" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "拒否する" }));
  await screen.findByText(/相手の手番を待っています/);
  expect(chosen[0]?.direct).toMatchObject({
    command: "receive",
    accept: false,
  });
  expect(screen.queryByRole("button", { name: "受け入れる" })).toBeNull();
});

describe.each(["同席", "後から"])("%sの受領の画面", (way) => {
  type Slot = { storage?: string; free: number | null; needed: number | null };
  let reads: string[], application: string;
  const serve = (slots: Slot[], status = 200) =>
    server.use(
      http.get("*/api/worlds/:id/receiving-slots", ({ request }) => {
        reads.push(new URL(request.url).search);
        return json(status === 200 ? { slots } : { error: "INTERNAL" }, status);
      }),
    );
  const hold = (count: number) => {
    view.belongings = {
      items: Array.from({ length: count }, (_, i) => ({ label: `小石${i}` })),
      storages: [],
      skills: [],
    };
  };
  // 画面の照会が2回以上過ぎるのを待つ。
  const wait = () => act(() => new Promise((done) => setTimeout(done, 2200)));
  const openPanel = async () => {
    await open(way === "同席" ? "操作" : "受領と交換（1件）");
    return within(await screen.findByRole("dialog"));
  };
  const reopen = async () => {
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
    return openPanel();
  };
  beforeEach(() => {
    reads = [];
    application = crypto.randomUUID();
    hold(30);
    const shared = {
      text: "渡し場の鍵を渡す",
      deadline: "2030-01-01T00:00:00.000Z",
      preview: ["渡し場の鍵 / 相手 → 観測者"],
    };
    if (way === "同席")
      view.receiving = { ...shared, applicationId: application };
    else
      view.applications = [
        {
          ...shared,
          id: application,
          senderId: peer,
          senderName: "相手",
          awaitingYou: true,
        },
      ];
  });

  test.each<[Slot[], string[]]>([
    [[{ free: 2, needed: 1 }], ["空き枠 2／追加で必要な枠 1"]],
    [[{ free: 0, needed: null }], ["空き枠 0／追加で必要な枠 不明"]],
    [
      [
        { free: 2, needed: 1 },
        { storage: "蔵", free: 1, needed: 0 },
      ],
      [
        "空き枠 2／追加で必要な枠 1",
        "保管先「蔵」の空き枠 1／追加で必要な枠 0",
      ],
    ],
  ])(
    "空き枠と追加で必要な枠を並べ、見積もりであることを添える %#",
    async (slots, lines) => {
      serve(slots);
      show();
      const panel = await openPanel();
      for (const line of lines) await panel.findByText(line);
      panel.getByText(
        "中に物が入っている場合、その分は別に枠が要る見積もりです。枠の予約や、受け取りの成立を保証するものではありません。",
      );
      for (const name of [/^(受け入れる|承認する)$/, /^(拒否する|却下する)$/])
        expect(
          panel.getByRole<HTMLButtonElement>("button", { name }).disabled,
        ).toBe(false);
    },
  );

  test("開いている間だけ読み、持ち物が変わった時だけ読み直す", async () => {
    serve([{ free: 0, needed: 1 }]);
    show();
    await screen.findByRole("button", { name: "操作" });
    await wait();
    expect(reads).toEqual([]);
    const panel = await openPanel();
    await panel.findByText("空き枠 0／追加で必要な枠 1");
    await wait();
    expect(reads).toEqual([`?actorId=${actor}&applicationId=${application}`]);
    serve([{ free: 1, needed: 1 }]);
    hold(29);
    await panel.findByText("空き枠 1／追加で必要な枠 1", {}, { timeout: 5000 });
    fireEvent.click(panel.getByRole("button", { name: "閉じる" }));
    hold(28);
    await wait();
    expect(reads).toHaveLength(2);
  }, 15000);

  test("読めない間は不明とし、自動では読み直さず、次に開いた時に直る", async () => {
    serve([], 500);
    show();
    const panel = await openPanel();
    await panel.findByText("空き枠 不明／追加で必要な枠 不明");
    await wait();
    expect(reads).toHaveLength(1);
    serve([{ free: 2, needed: 1 }]);
    await (await reopen()).findByText("空き枠 2／追加で必要な枠 1");
  });

  test.each([
    ["応答", [], 500],
    ["世界の読み取り", [{ free: null, needed: null }], 200],
  ] as [string, Slot[], number][])(
    "出さないと分かった申請は、後で%sに失敗しても出さない",
    async (_, slots, status) => {
      serve([]);
      show();
      await openPanel();
      await waitFor(() => expect(reads).toHaveLength(1));
      serve(slots, status);
      await reopen();
      await waitFor(() => expect(reads).toHaveLength(2));
      await wait();
      expect(screen.queryByText(/空き枠/)).toBeNull();
    },
  );

  test("サーバーだけが空き枠の経路を持たない旧版でも、不明と出して操作を続けられる", async () => {
    server.use(
      http.get("*/api/worlds/:id/receiving-slots", ({ request }) =>
        routeMissing(request),
      ),
    );
    show();
    const panel = await openPanel();
    await panel.findByText("空き枠 不明／追加で必要な枠 不明");
    await wait();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByLabelText("セッションのチャット")).toBeTruthy();
  });
});

test("応答喪失後は保存した同じ要求を再送し、入力を重ねない", async () => {
  const first = show();
  await open("操作");
  await screen.findByLabelText("発言・ターンコメント");
  drop = true;
  fireEvent.change(screen.getByLabelText("発言・ターンコメント"), {
    target: { value: "同じ入力を照合する" },
  });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  await screen.findByRole("button", { name: "保存した同じ要求で確認する" });
  first.unmount();
  show();
  await open("操作");
  fireEvent.click(
    await screen.findByRole("button", { name: "保存した同じ要求で確認する" }),
  );
  await waitFor(() =>
    expect(posted.filter((p) => p.command === "say")).toHaveLength(2),
  );
  expect(posted[0]!.requestId).toBe(posted[1]!.requestId);
  expect(entries).toHaveLength(1);
});

// 判定中と断られた申請。照会の応答（lookup）と、送信の応答（refusal）を差し替えて確かめる。
const heldFixture = () => {
  const state = {
    sent: [] as { url: string; body: { command: string; requestId: string } }[],
    refusal: "REQUEST_IN_PROGRESS" as string | undefined,
    lookup: "unresolved" as string | undefined,
    phase: undefined as string | undefined,
    gate: undefined as Promise<void> | undefined,
    lookupGate: undefined as Promise<void> | undefined,
  };
  server.use(
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      state.sent.push({
        url: request.url,
        body: (await request.clone().json()) as (typeof state.sent)[0]["body"],
      });
      await state.gate;
      if (state.refusal === "lost") return HttpResponse.error();
      return state.refusal
        ? json(
            { code: state.refusal, message: `断った理由 ${state.refusal}` },
            409,
          )
        : json({
            ...view,
            message: "申請を確定しました",
            advanced: { message: "要件を1回と数えました" },
          });
    }),
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const selection = PlaySelection.parse(await request.json());
      previews.push(selection);
      return json({
        fields: [],
        evidence: [],
        ready: true,
        revision: selection.requestId,
        expectedSp: 1,
        usedBytes: 1200,
        limitBytes: 30720,
        materialBytes: 200,
        materialLimitBytes: 24576,
      });
    }),
    http.get(
      "*/api/worlds/:id/session/requests/:requestId",
      async ({ params }) => {
        await state.lookupGate;
        return state.lookup
          ? json({
              requestId: params.requestId,
              state: state.lookup,
              phase: state.phase,
              sp: { reserved: 0, spent: 0 },
            })
          : json({ code: "SKILL_REQUEST_NOT_FOUND", message: "なし" }, 404);
      },
    ),
  );
  return state;
};
const chooseState = async () => {
  fireEvent.change(await screen.findByLabelText("判定を受ける操作"), {
    target: { value: "state" },
  });
  await open("選択した内容で申請する");
};
const applyState = async () => {
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  await chooseState();
};
const speak = (value: string) => {
  fireEvent.change(screen.getByLabelText("発言・ターンコメント"), {
    target: { value },
  });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
};
const lostRequest = "保存した同じ要求で確認する";
const resend = "同じ申請を再送する（最大 1 SP）";
const closing = () =>
  screen.queryByRole("button", { name: "再送せずに閉じる" });
const heldCount = () =>
  screen.queryAllByRole("region", { name: "保留した申請" }).length;

test("別の操作の判定中に断られた未実行の申請は、再送せずにほかの操作へ戻れ、送る前に初めて実行することとSPを示す", async () => {
  const f = heldFixture();
  const first = show();
  await applyState();
  await screen.findByText(/まだ実行していません。SPも使っていません。/);
  screen.getByRole("button", { name: resend });
  screen.getByText(/保留した申請：状態を付ける/);
  screen.getByText(/サーバーの処理を取り消す操作ではありません/);
  expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
  // 保留したまま、別の要求IDでほかの操作ができる。
  f.refusal = undefined;
  speak("先に話しておく");
  await screen.findByText("申請を確定しました");
  expect(f.sent).toHaveLength(2);
  expect(f.sent[1]!.body.requestId).not.toBe(f.sent[0]!.body.requestId);
  // 画面を開き直しても残り、閉じると何も送らずに消える。
  first.unmount();
  const second = show();
  await open("操作");
  await screen.findByRole("button", { name: resend });
  await open("再送せずに閉じる");
  await waitFor(() => expect(heldCount()).toBe(0));
  second.unmount();
  show();
  await open("操作");
  await screen.findByLabelText("発言・ターンコメント");
  expect(heldCount()).toBe(0);
  expect(f.sent).toHaveLength(2);
}, 30000);

test("保留と同じ内容は別の要求IDで送らず、結果が出た後の繰り返しは止めない", async () => {
  const f = heldFixture();
  show();
  await applyState();
  await waitFor(() => expect(heldCount()).toBe(1));
  // 選び直しても、残った発言をもう一度押しても、送らずに保留を示す。
  await chooseState();
  await screen.findByText(/同じ内容の申請を保留しています/);
  expect(f.sent).toHaveLength(1);
  speak("同じ言葉");
  await screen.findByText(/保留した申請：発言する · 同じ言葉/);
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "発言する" })
        .disabled,
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  await screen.findByText(/同じ内容の申請を保留しています/);
  expect(f.sent).toHaveLength(2);
  // 内容が違えば送る。
  speak("違う言葉");
  await waitFor(() => expect(heldCount()).toBe(3));
  expect(f.sent).toHaveLength(3);
  f.lookup = "confirmed";
  await waitFor(
    () =>
      expect(
        screen.getAllByRole("button", { name: "結果を表示する" }),
      ).toHaveLength(3),
    { timeout: 5000 },
  );
  f.refusal = undefined;
  await chooseState();
  await waitFor(() => expect(f.sent).toHaveLength(4));
  expect(new Set(f.sent.map(({ body }) => body.requestId)).size).toBe(4);
}, 30000);

test("保留には操作名を示し、状態もSPも変えない照会は保留しない", async () => {
  const f = heldFixture();
  show();
  await open("操作");
  await screen.findByLabelText("発言・ターンコメント");
  for (const name of ["自分の情報", "周囲の記録を見る"]) {
    await open(name);
    await screen.findByText("断った理由 REQUEST_IN_PROGRESS");
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name }).disabled,
      ).toBe(false),
    );
  }
  expect(f.sent).toHaveLength(2);
  expect(heldCount()).toBe(0);
  // 観察は人物などの出現を伴い、手番の終了は状態を変える。
  await open("周囲を観察する");
  await screen.findByText(/保留した申請：対象を観察する/);
  await open("手番を終える");
  await screen.findByText(/保留した申請：手番を終える/);
  expect(heldCount()).toBe(2);
}, 30000);

test("保留した申請は同じ要求ID・内容・見積もりで送り直し、実行したか分からない間は閉じられない", async () => {
  const f = heldFixture();
  f.lookup = undefined;
  show();
  await applyState();
  // 受付の記録がない。
  await screen.findByText(/実行したかどうかを確認できていません/);
  expect(closing()).toBeNull();
  await open(resend);
  await waitFor(() => expect(f.sent).toHaveLength(2));
  // 再送の応答を失っても保留に残る。未解決と返っても、実行済みかもしれない。
  f.refusal = "lost";
  f.lookup = "unresolved";
  await screen.findByText(/まだ実行していません/, undefined, { timeout: 5000 });
  await open(resend);
  await screen.findByText(/実行したかどうかを確認できていません/);
  await waitFor(() => expect(f.sent).toHaveLength(3));
  expect(closing()).toBeNull();
  expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
  cleanup();
  // 判定中は送らせず、照会だけを続ける。中断して未実行に戻っても、照会では送らない。
  f.lookup = "pending";
  f.phase = "judging";
  show();
  await open("操作");
  await screen.findByText(/状況を自動で確かめ、終わるとこの案内が変わります/);
  expect(screen.queryByRole("button", { name: resend })).toBeNull();
  expect(closing()).toBeNull();
  // 確定の前後で止まったときは、再送で続きを確かめられる。
  f.phase = "awaiting-commit";
  await screen.findByRole("button", { name: resend }, { timeout: 5000 });
  expect(closing()).toBeNull();
  f.phase = undefined;
  f.lookup = "confirmed";
  await screen.findByText(
    /表示しても、新しく実行せず、SPも使いません/,
    undefined,
    { timeout: 5000 },
  );
  expect(screen.queryByRole("button", { name: resend })).toBeNull();
  expect(f.sent).toHaveLength(3);
  f.refusal = undefined;
  await open("結果を表示する");
  await screen.findByText("申請を確定しました");
  expect(heldCount()).toBe(0);
  expect(previews).toHaveLength(1);
  expect(f.sent).toEqual(f.sent.map(() => f.sent[0]));
  expect(f.sent[0]!.body).toMatchObject({
    requestId: previews[0]!.requestId,
    revision: previews[0]!.requestId,
  });
}, 30000);

test("応答を失った申請が判定中と断られたら、未実行とは示さずに保留する", async () => {
  const f = heldFixture();
  f.refusal = "lost";
  show();
  await applyState();
  await screen.findByRole("button", { name: lostRequest });
  expect(heldCount()).toBe(0);
  f.refusal = "REQUEST_IN_PROGRESS";
  await open(lostRequest);
  await screen.findByText(/実行したかどうかを確認できていません/);
  expect(closing()).toBeNull();
  expect(f.sent[1]).toEqual(f.sent[0]);
});

// ほかの画面が、共有の保存領域に残した保留。
const heldElsewhere = (change: (items: HeldEntry[]) => HeldEntry[]) => {
  const key = Object.keys(localStorage)
    .find((k) => /bot-(turn|held)$/.test(k))!
    .replace("bot-turn", "bot-held");
  const items = JSON.parse(localStorage.getItem(key) ?? "[]") as HeldEntry[];
  localStorage.setItem(key, JSON.stringify(change(items)));
  return key;
};
type HeldEntry = {
  body: { command: string; requestId: string; text?: string };
  unanswered: string[];
};
const speech = (requestId: string, unanswered: string[] = []): HeldEntry => ({
  body: { command: "say", requestId, text: "同じ言葉" },
  unanswered,
});

test("応答を失った申請は、ほかの画面に同じ内容の保留があっても元の要求IDで復旧し、保留は送らない", async () => {
  const f = heldFixture();
  f.refusal = "lost";
  show();
  await open("操作");
  await screen.findByLabelText("発言・ターンコメント");
  speak("同じ言葉");
  await screen.findByRole("button", { name: lostRequest });
  const other = crypto.randomUUID();
  heldElsewhere(() => [speech(other)]);
  f.refusal = undefined;
  await open(lostRequest);
  await screen.findByText("申請を確定しました");
  expect(f.sent).toHaveLength(2);
  expect(f.sent[1]).toEqual(f.sent[0]);
  // 開き直しても、もう一方は選ぶまで送らない。
  cleanup();
  show();
  await open("操作");
  await screen.findByText(/まだ実行していません/);
  expect(f.sent).toHaveLength(2);
  await open("同じ申請を再送する");
  await waitFor(() => expect(f.sent).toHaveLength(3));
  expect(f.sent[2]!.body.requestId).toBe(other);
}, 30000);

test.each([
  ["未実行", []],
  ["応答喪失", ["ほかの画面の送信"]],
])(
  "同じ内容の保留が二つ残っても、選んだ一つだけを元の要求IDで送る（もう一方は%s）",
  async (_, unanswered) => {
    const f = heldFixture();
    f.refusal = "lost";
    show();
    await open("操作");
    await screen.findByLabelText("発言・ターンコメント");
    speak("同じ言葉");
    await screen.findByRole("button", { name: lostRequest });
    const other = crypto.randomUUID();
    heldElsewhere(() => [speech(other, unanswered)]);
    f.refusal = "REQUEST_IN_PROGRESS";
    await open(lostRequest);
    await waitFor(() => expect(heldCount()).toBe(2));
    const mine = f.sent[0]!.body.requestId;
    f.refusal = undefined;
    const buttons = await screen.findAllByRole("button", {
      name: "同じ申請を再送する",
    });
    fireEvent.click(buttons[1]!);
    await waitFor(() => expect(heldCount()).toBe(1));
    expect(f.sent.map(({ body }) => body.requestId)).toEqual([
      mine,
      mine,
      mine,
    ]);
    // 新しい要求IDの同じ言葉は、引き続き止める。
    speak("同じ言葉");
    await screen.findByText(/同じ内容の申請を保留しています/);
    expect(f.sent).toHaveLength(3);
    await open("同じ申請を再送する");
    await waitFor(() => expect(heldCount()).toBe(0));
    expect(f.sent[3]!.body.requestId).toBe(other);
  },
  30000,
);

test("古い画面から、ほかの画面の応答喪失の印や保留を消さない", async () => {
  const f = heldFixture();
  show();
  await open("操作");
  await screen.findByLabelText("発言・ターンコメント");
  speak("同じ言葉");
  await screen.findByText(/まだ実行していません/);
  // 別の画面が再送し、応答を失った。この画面の表示は古い。
  heldElsewhere((items) =>
    items.map((item) => ({ ...item, unanswered: ["ほかの画面の送信"] })),
  );
  await open("再送せずに閉じる");
  await screen.findByText(/実行したかどうかを確認できていません/);
  expect(closing()).toBeNull();
  // 再送してまた断られても、ほかの画面の印は残る。
  await open("同じ申請を再送する");
  await waitFor(() => expect(f.sent).toHaveLength(2));
  await screen.findByText(/実行したかどうかを確認できていません/);
  expect(closing()).toBeNull();
  // 別の画面の保留を取り込み、同じ内容を申請すると示す。
  const key = heldElsewhere((items) => [
    ...items,
    {
      ...speech(crypto.randomUUID()),
      body: { ...speech(crypto.randomUUID()).body, text: "別の画面の言葉" },
    },
  ]);
  speak("別の画面の言葉");
  await screen.findByText(/保留した申請：発言する · 別の画面の言葉/);
  expect(f.sent).toHaveLength(2);
  // 別の画面で片付いた保留は、送らずに消す。
  heldElsewhere((items) => items.slice(0, 1));
  fireEvent.click(
    screen.getAllByRole("button", { name: "同じ申請を再送する" })[1]!,
  );
  await screen.findByText(/送っていません/);
  expect(heldCount()).toBe(1);
  heldElsewhere(() => []);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  expect(heldCount()).toBe(0);
  expect(f.sent).toHaveLength(2);
}, 30000);

test.each(
  [
    "送信中に閉じる",
    "結果が出た後に閉じる",
    "閉じる照会の間に送って完了する",
    "閉じる照会の間に送って照会の後に完了する",
  ].flatMap((order) =>
    [undefined, "CHOICE_CHANGED"].map((refusal) => ({ order, refusal })),
  ),
)(
  "保留を閉じても、別の操作の結果や断られた理由を消さない $order $refusal",
  async ({ order, refusal }) => {
    const f = heldFixture();
    show();
    await applyState();
    await screen.findByText("断った理由 REQUEST_IN_PROGRESS");
    await screen.findByRole("button", { name: "再送せずに閉じる" });
    f.refusal = refusal;
    const gate = () => {
      let release = () => {};
      const wait = new Promise<void>((resolve) => (release = resolve));
      return { wait, release };
    };
    const sending = gate(),
      asking = gate();
    const shown = async () => {
      for (const message of refusal
        ? [`断った理由 ${refusal}`]
        : ["申請を確定しました", "要件を1回と数えました"])
        await screen.findByText(message);
    };
    const other = async () => {
      speak("別の操作");
      await waitFor(() => expect(f.sent).toHaveLength(2));
    };
    const close = () => open("再送せずに閉じる");
    const closed = () => waitFor(() => expect(heldCount()).toBe(0));
    if (order === "送信中に閉じる") {
      f.gate = sending.wait;
      await other();
      await close();
      await closed();
      expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
      sending.release();
    } else if (order === "結果が出た後に閉じる") {
      await other();
      await shown();
      await close();
      await closed();
    } else {
      f.lookupGate = asking.wait;
      await close();
      if (order === "閉じる照会の間に送って照会の後に完了する") {
        f.gate = sending.wait;
        await other();
        expect(heldCount()).toBe(1);
        asking.release();
        await closed();
        expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
        sending.release();
      } else {
        await other();
        await shown();
        expect(heldCount()).toBe(1);
        asking.release();
        await closed();
      }
    }
    await shown();
    expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
    expect(f.sent).toHaveLength(2);
  },
);

test("保留を閉じると、その申請が断られた理由も消える", async () => {
  heldFixture();
  show();
  await applyState();
  await screen.findByText("断った理由 REQUEST_IN_PROGRESS");
  await open("再送せずに閉じる");
  await waitFor(() => expect(heldCount()).toBe(0));
  expect(screen.queryByText("断った理由 REQUEST_IN_PROGRESS")).toBeNull();
});

test.each(["CHOICE_CHANGED", "WORLD_CHANGED", "JUDGMENT_UNAVAILABLE"])(
  "%s で断られた申請は残さない",
  async (code) => {
    heldFixture().refusal = code;
    show();
    await applyState();
    await screen.findByText(`断った理由 ${code}`);
    expect(screen.queryByRole("button", { name: lostRequest })).toBeNull();
    expect(screen.queryByRole("region", { name: "保留した申請" })).toBeNull();
  },
);

test("飲食の候補を開くと、選び終える前から、未確認の案内と現在地の説明を読める", async () => {
  const submit = vi.fn();
  server.use(
    http.post("*/api/worlds/:id/session/choices", async () =>
      json({
        fields: [
          {
            slot: "item",
            label: "使う現物、またはその場で利用する供給",
            optional: false,
            options: [
              { id: peer, label: "広場", detail: "泉がある。\n市が立つ。" },
            ],
          },
        ],
        evidence: [],
        ready: false,
        notes: ["まだ確かめていません。"],
        usedBytes: 0,
        materialBytes: 0,
        limitBytes: 30720,
        materialLimitBytes: 24576,
      }),
    ),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      submit(await request.json());
      return json({ state: "confirmed" });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.change(await screen.findByLabelText("判定を受ける操作"), {
    target: { value: "consume" },
  });
  expect(await screen.findByText("まだ確かめていません。")).toBeTruthy();
  const place =
    await screen.findByLabelText("使う現物、またはその場で利用する供給");
  expect(place.textContent).toContain("泉がある。");
  fireEvent.change(place, { target: { value: peer } });
  const detail = await screen.findByText(/^泉がある。\s市が立つ。$/);
  expect(detail.className).toContain("whitespace-pre-line");
  expect(submit).not.toHaveBeenCalled();
});

test("満枠から消費する技能を選び、成功後の使用枠を確かめて統合を申請できる", async () => {
  view.belongings = {
    items: [],
    storages: [],
    skills: [
      { id: peer, text: "星位を測る" },
      { id: user, text: "潮流を読む" },
    ],
    skillCapacity: { usedSlots: 2, limitSlots: 2 },
  };
  const submit = vi.fn();
  server.use(
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const { picks, evidence } = (await request.json()) as {
        picks: Record<string, string>;
        evidence: string[];
      };
      return json({
        fields: [
          {
            slot: "subject",
            label: "練習の題材",
            optional: false,
            options: [{ id: peer, label: "星位を測る" }],
          },
          {
            slot: "consumeSkill",
            label: "元技能",
            optional: true,
            options: [{ id: peer, label: "星位を測る" }],
          },
          {
            slot: "consumeSkill2",
            label: "二つ目の元技能",
            optional: true,
            options: [{ id: user, label: "潮流を読む" }],
          },
        ],
        evidence: [
          {
            id: actor,
            label: "練習の材料",
            required: true,
            cost: { usedBytes: 240, materialBytes: 120 },
          },
          { id: peer, label: "観測の記録" },
        ],
        ready: !!picks.subject,
        revision: "revision-1",
        usedBytes: evidence.length ? 31000 : 700,
        materialBytes: 200,
        limitBytes: 30720,
        materialLimitBytes: 24576,
        expectedSp: 1,
      });
    }),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      submit(await request.json());
      return json({ state: "confirmed" });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  const choose = async (name: string, value: string) =>
    fireEvent.change(await screen.findByLabelText(name), { target: { value } });
  await choose("判定を受ける操作", "learn");
  await choose("練習の題材", peer);
  const submitButton = () =>
    screen.findByRole("button", { name: "選択した内容で申請する" });
  expect(await submitButton()).toHaveProperty("disabled", true);
  await choose("元技能", peer);
  await screen.findByText("成功後の使用枠 2/2");
  await choose("二つ目の元技能", user);
  await screen.findByText("成功後の使用枠 1/2");
  expect(screen.getByLabelText("練習の材料")).toMatchObject({
    checked: true,
    disabled: true,
  });
  expect(screen.getByText(/合計に含む.*資料 120 B・全体 240 B/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("観測の記録"));
  await screen.findByText(/上限を超えています/);
  expect(await submitButton()).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByLabelText("観測の記録"));
  const button = await submitButton();
  expect(button).toHaveProperty("disabled", false);
  fireEvent.click(button);
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "choose",
        template: "learn",
        picks: { subject: peer, consumeSkill: peer, consumeSkill2: user },
        revision: "revision-1",
        evidence: [],
      }),
    ),
  );
});

test("呼称と性質は候補からも入力でき、編集後は新しい見積もりの版だけで申請できる", async () => {
  const preset = "紙を綴じて持ち運べる。";
  server.use(
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const data = PlaySelection.parse(await request.json());
      previews.push(data);
      const { picks } = data;
      const fields = [
        {
          slot: "product",
          label: "作りたい品",
          optional: false,
          options: [{ id: "compose", label: "新しい品" }],
        },
        ...(picks.product === "compose"
          ? [
              {
                slot: "title",
                label: "呼称",
                input: "text",
                optional: false,
                options: [],
              },
              {
                slot: "property",
                label: "性質・効果",
                input: "text",
                optional: false,
                options: [{ id: preset, label: preset }],
              },
            ]
          : []),
      ];
      if (picks.property === "途中")
        return json(
          { code: "CHOICE_CONFLICT", message: "性質を確認してください。" },
          409,
        );
      return json({
        fields,
        evidence: [],
        ready: !!picks.title && !!picks.property,
        revision: data.requestId,
        summary: picks.property && "見積もり済み " + picks.property,
        expectedSp: 1,
        usedBytes: 700,
        materialBytes: 200,
        limitBytes: 30720,
        materialLimitBytes: 24576,
      });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  const change = async (name: string, value: string) =>
    fireEvent.change(await screen.findByLabelText(name), { target: { value } });
  const update = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "入力を反映して見積もりを更新" }),
    );
  const submit = () =>
    screen.getByRole("button", { name: "選択した内容で申請する" });
  await change("判定を受ける操作", "craft");
  await change("作りたい品", "compose");
  await change("呼称", " 旅の帳面 ");
  await change("性質・効果の候補", preset);
  expect(screen.getByLabelText("性質・効果")).toHaveProperty("value", preset);
  expect(previews).toHaveLength(2);
  update();
  await screen.findByText("見積もり済み " + preset);
  expect(submit()).toHaveProperty("disabled", false);
  const previous = previews.at(-1)!.requestId;
  await change("性質・効果", "途中");
  expect(submit()).toHaveProperty("disabled", true);
  fireEvent.click(submit());
  expect(chosen).toHaveLength(0);
  update();
  await screen.findByText("候補を取り直す");
  expect(screen.getByLabelText("呼称")).toHaveProperty("value", "旅の帳面");
  expect(screen.getByLabelText("性質・効果")).toHaveProperty("value", "途中");
  const property = "背を糸で綴じ、旅の記録を残せる。";
  await change("性質・効果", property);
  update();
  await screen.findByText("見積もり済み " + property);
  const requestId = previews.at(-1)!.requestId;
  expect(requestId).not.toBe(previous);
  fireEvent.click(submit());
  await waitFor(() => expect(chosen).toHaveLength(1));
  expect(chosen[0]).toMatchObject({
    requestId,
    template: "craft",
    revision: requestId,
    picks: { product: "compose", title: "旅の帳面", property },
  });
  expect(chosen[0]).not.toHaveProperty("direct");
});

test("補足の絞り込み・関連・整理でも選択を保ち、共有定義の審査と行動を分ける", async () => {
  const edit = vi.fn(),
    submit = vi.fn(),
    search = vi.fn();
  const original = "ひびのない白い陶器の鉢。";
  const option = {
    id: peer,
    label: "白い鉢",
    kind: "item",
    reason: "手持ち",
    sourceVersion: "v1",
    summarizableText: original,
  };
  const related = { id: scene, label: "焼いた経験", kind: "experience" };
  const definitions = [
    {
      id: actor,
      kind: "skill",
      label: "ろくろ",
      sourceVersion: "v1",
      summarizableText: "土を回して器を作る。",
    },
    {
      id: user,
      kind: "state",
      label: "集中",
      sourceVersion: "v1",
      summarizableText: "作業中だけ手元に集中する。",
    },
    { id: world, kind: "state", label: "他者からの祝福", sourceVersion: "v1" },
  ];
  let change = {};
  const shortened = "白い陶器鉢、ひびなし";
  let revised = false;
  view.belongings = {
    items: [{ id: peer, label: option.label }],
    skills: [],
    storages: [],
  };
  const description = vi.fn(() =>
    json({
      origin: original,
      ...(revised && { definition: shortened }),
      states: [],
      inherited: [],
      next: null,
    }),
  );
  server.use(
    http.get("*/api/worlds/:id/inventory/description", description),
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const input = PlaySelection.parse(await request.json());
      search(input);
      const r = input.research;
      return json({
        fields: [],
        evidence: [
          {
            ...option,
            ...change,
            cost: revised
              ? { usedBytes: 12, materialBytes: 8 }
              : { usedBytes: 24, materialBytes: 20 },
          },
          ...(r?.relatedTo || r?.after ? [related] : []),
          ...(r?.relatedTo ? definitions : []),
        ],
        ...(!r?.relatedTo && !r?.after && { nextEvidence: scene }),
        ready: true,
        revision: revised ? "r2" : "r1",
        expectedSp: 0,
        usedBytes: 90,
        materialBytes: revised ? 28 : 40,
        limitBytes: 100,
        materialLimitBytes: 60,
      });
    }),
    http.post("*/api/worlds/:id/session/evidence", async ({ request }) => {
      const body = (await request.json()) as {
        summary?: string;
        bookmarked?: boolean;
      };
      edit(body, new URL(request.url).searchParams.get("actorId"));
      if (body.summary && body.summary !== shortened)
        return json(
          {
            code: "EVIDENCE_MEANING_CHANGED",
            message: "意味が変わるため改訂できません",
          },
          409,
        );
      if (body.summary) {
        revised = true;
        change = {
          ...change,
          sourceVersion: "v2",
          summarizableText: shortened,
        };
      } else change = { ...change, ...body };
      return json({ ...option, ...change });
    }),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      submit(await request.json());
      return json({ state: "accepted" });
    }),
  );
  show();
  const inventory = within(
    await screen.findByRole("complementary", { name: "プレイヤー情報" }),
  );
  fireEvent.mouseDown(inventory.getByRole("tab", { name: "所持品" }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await inventory.findByText(option.label));
  fireEvent.click(inventory.getByText("説明を見る"));
  await inventory.findByText(original);
  expect(inventory.getByText("作成時の取得経緯")).toBeTruthy();
  expect(inventory.queryByText("現在の説明")).toBeNull();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  const set = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  set("判定を受ける操作", "observe");
  fireEvent.click(await screen.findByText(/今回使う根拠を選ぶ/));
  await screen.findByText(/追加時の使用量.*資料 20 B・全体 24 B/);
  fireEvent.click(await screen.findByLabelText("白い鉢"));
  const selected = async () =>
    expect(await screen.findByLabelText("白い鉢")).toHaveProperty(
      "checked",
      true,
    );
  await selected();
  expect(screen.getByText(/合計に含む.*資料 20 B・全体 24 B/)).toBeTruthy();
  set("補足を検索", "白");
  set("補足の種類", "item");
  set("カテゴリで絞り込む", "器");
  set("タグで絞り込む", "工芸");
  fireEvent.click(screen.getByLabelText("ブックマークのみ"));
  const click = async (name: string) =>
    fireEvent.click(await screen.findByRole("button", { name }));
  await click("検索する");
  await selected();
  const filter = {
    query: "白",
    kind: "item",
    category: "器",
    tag: "工芸",
    bookmarked: true,
  };
  expect(search.mock.calls.at(-1)?.[0]).toMatchObject({
    research: filter,
    evidence: [peer],
  });
  await click("関連を調べる");
  await screen.findByText("焼いた経験");
  expect(screen.getByText("選択中（1件）白い鉢")).toBeTruthy();
  expect(screen.getByText("追加できる補足（4件）")).toBeTruthy();
  for (const row of [option, ...definitions]) {
    const article = screen.getByLabelText(row.label).closest("article")!;
    expect(!!within(article).queryByText("共有定義を短くする")).toBe(
      !!row.summarizableText,
    );
  }
  await click("前の一覧へ戻る");
  await selected();
  expect(search.mock.calls.at(-1)?.[0].research).toEqual(filter);
  await click("次の候補を見る");
  await screen.findByText("焼いた経験");
  expect(search.mock.calls.at(-1)?.[0].research).toEqual({
    ...filter,
    after: scene,
  });
  await click("前の一覧へ戻る");
  await selected();
  await click("白い鉢をブックマーク");
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "白い鉢をブックマーク" })
        .getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  expect(edit.mock.calls[0]).toEqual([
    {
      requestId: expect.any(String),
      id: peer,
      sourceVersion: "v1",
      bookmarked: true,
    },
    actor,
  ]);
  fireEvent.click(screen.getByText("本人用に整理する"));
  set("カテゴリ", "器");
  set("タグ（読点区切り）", "白、工芸");
  await click("整理内容を保存");
  await screen.findByText(/#白.*#工芸/);
  await selected();
  expect(edit.mock.calls[1]?.[0]).toMatchObject({
    tags: ["白", "工芸"],
    category: "器",
  });
  fireEvent.click(screen.getByText("共有定義を短くする"));
  expect(
    screen.getByText(
      /習得した技能、直接所持する品の説明、自分で自分に付けた状態/,
    ),
  ).toBeTruthy();
  expect(
    screen.getByText(
      /名前・所持数・期限・解除条件は変わりません。成立時の原文は履歴に残ります/,
    ),
  ).toBeTruthy();
  set("短くした全文", "赤い鉢");
  await click("共有定義の改訂を申請");
  await screen.findByText("意味が変わるため改訂できません");
  expect(edit.mock.calls[2]?.[0]).toEqual({
    requestId: expect.any(String),
    id: peer,
    sourceVersion: "v1",
    summary: "赤い鉢",
  });
  expect(screen.getByText(/原文.*ひびのない/)).toBeTruthy();
  expect(screen.getByText(/残り 20 B/)).toBeTruthy();
  expect(description).toHaveBeenCalledTimes(1);
  set("短くした全文", shortened);
  await click("共有定義の改訂を申請");
  await screen.findByText("共有定義を改訂しました。");
  await inventory.findByText(shortened);
  expect(inventory.getByText("現在の説明")).toBeTruthy();
  expect(inventory.getByText("成立時の原文（履歴）")).toBeTruthy();
  expect(inventory.getByText(original)).toBeTruthy();
  await selected();
  expect(screen.getByText(/残り 32 B/)).toBeTruthy();
  expect(screen.getByText(/合計に含む.*資料 8 B・全体 12 B/)).toBeTruthy();
  expect(search.mock.calls.at(-1)?.[0].research).toEqual(filter);
  expect(submit).not.toHaveBeenCalled();
  await click("選択した内容で申請する");
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith({
      requestId: expect.any(String),
      command: "choose",
      template: "observe",
      picks: {},
      evidence: [peer],
      revision: "r2",
    }),
  );
});

test("実演を読めない間も選択と件数を残して読み直せ、使えなくなった根拠は1件だけ外せる", async () => {
  const demo = { id: scene, label: "焼いた経験", kind: "experience" };
  const other = { id: world, label: "削った経験", kind: "experience" };
  const bowl = { id: peer, label: "白い鉢", kind: "item" };
  let mode: "ready" | "part" | "missing" | "down" | "gone" = "ready";
  const requests: { evidence: string[]; experiences: string | null }[] = [];
  server.use(
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const { evidence, research } = PlaySelection.parse(await request.json());
      requests.push({
        evidence,
        experiences: new URL(request.url).searchParams.get("experiences"),
      });
      if (mode === "down")
        return json(
          {
            code: "EXPERIENCE_UNAVAILABLE",
            message: "実演の記録を一時的に読み込めませんでした。",
          },
          503,
        );
      if (mode === "gone" && evidence.includes(scene))
        return json(
          {
            code: "EVIDENCE_UNAVAILABLE",
            message: `根拠 ${scene} は使えません。`,
          },
          409,
        );
      const missing = mode === "missing";
      const demos = [demo, other].filter(
        (e) => mode !== "gone" || e.id !== scene,
      );
      return json({
        fields: [],
        evidence:
          missing || research?.kind === "item"
            ? [bowl]
            : mode === "part"
              ? [bowl, other]
              : [bowl, ...demos],
        ...((missing || mode === "part") && { experienceState: "unavailable" }),
        ready: !missing || !evidence.some((id) => id !== peer),
        ...(!missing && { revision: "r1" }),
        expectedSp: 1,
        usedBytes: 90,
        materialBytes: 40,
        limitBytes: 1000,
        materialLimitBytes: 600,
      });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.change(screen.getByLabelText("判定を受ける操作"), {
    target: { value: "observe" },
  });
  const count = (n: number) =>
    screen.findByText(`BOOKから今回使う根拠を選ぶ（${n}件）`);
  const click = async (name: string) =>
    fireEvent.click(await screen.findByRole("button", { name }));
  const submit = () =>
    screen.getByRole("button", { name: "選択した内容で申請する" });
  fireEvent.click(await count(0));
  expect(
    screen.getByText(/自分が行い、今も確定記録を読める実演を選べます。/),
  ).toBeTruthy();

  // 一部の実演だけを取得できたら、その分も数え、全部とは示さない。
  mode = "part";
  await click("検索する");
  await screen.findByText("追加できる補足（取得済み2件・実演の取得は未完了）");
  expect(screen.getByLabelText(other.label)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("補足の種類"), {
    target: { value: "item" },
  });
  await click("検索する");
  await screen.findByText("追加できる補足（1件）");
  await click("絞り込みを解除");
  await screen.findByText("追加できる補足（取得済み2件・実演の取得は未完了）");
  mode = "ready";
  await click("読み直す");
  await screen.findByText("追加できる補足（3件）");

  let picked = 0;
  for (const { label } of [demo, other, bowl]) {
    fireEvent.click(await screen.findByLabelText(label));
    await count(++picked);
    await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  }

  // 未取得は0件と区別し、選んだ実演の名前も残す。
  mode = "missing";
  await click("検索する");
  await screen.findByText(/実演の取得が完了しませんでした。/);
  expect(screen.getByText("追加できる補足（実演の取得は未完了）")).toBeTruthy();
  expect(screen.queryByText("該当する追加の補足がありません。")).toBeNull();
  await count(3);
  for (const { label } of [demo, other, bowl])
    expect(screen.getByLabelText(label)).toHaveProperty("checked", true);
  expect(submit()).toHaveProperty("disabled", true);

  // 応答全体の失敗でも選択を捨てず、同じ内容で読み直す。
  mode = "down";
  await click("読み直す");
  await screen.findByText("実演の記録を一時的に読み込めませんでした。");
  expect(screen.queryByRole("button", { name: "候補を取り直す" })).toBeNull();
  mode = "gone";
  await click("選択を残して読み直す");

  // 使えなくなったと分かった1件だけを外す。
  const remove = await screen.findByRole("button", {
    name: "使えなくなった根拠だけを外す",
  });
  expect(requests.at(-1)!.evidence).toEqual([scene, world, peer]);
  fireEvent.click(remove);
  await count(2);
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  expect(requests.at(-1)!.evidence).toEqual([world, peer]);
  expect(screen.queryByLabelText(demo.label)).toBeNull();
  expect(requests.every((r) => r.experiences === "partial")).toBe(true);
});

test("前のページで取得できなかった実演は、選択と絞り込みを残して先頭から読み直せる", async () => {
  const demo = { id: scene, label: "焼いた経験", kind: "experience" };
  const other = { id: world, label: "削った経験", kind: "experience" };
  const bowl = { id: peer, label: "白い鉢", kind: "item" };
  const plate = { id: actor, label: "白い皿", kind: "item" };
  let down = false;
  const requests: PlaySelection[] = [];
  server.use(
    http.post("*/api/worlds/:id/session/choices", async ({ request }) => {
      const body = PlaySelection.parse(await request.json());
      const { evidence, research } = body;
      requests.push(body);
      const items = research?.kind === "item";
      const rows = research?.after
        ? [plate]
        : [...(items || down ? [] : [demo, other]), bowl];
      // 選んだ候補は、どのページにも、絞り込んでも出る。読めない実演だけが欠ける。
      const chosen = [demo, other, bowl, plate].filter(
        (e) =>
          evidence.includes(e.id) &&
          !rows.includes(e) &&
          !(down && e.kind === "experience"),
      );
      const waiting =
        down && evidence.some((id) => [scene, world].includes(id));
      return json({
        fields: [],
        evidence: [...chosen, ...rows],
        ...(research && !research.after && { nextEvidence: bowl.id }),
        ...(down && { experienceState: "unavailable" }),
        ready: !waiting,
        ...(!waiting && { revision: "r1" }),
        expectedSp: 1,
        usedBytes: 90,
        materialBytes: 40,
        limitBytes: 1000,
        materialLimitBytes: 600,
      });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.change(screen.getByLabelText("判定を受ける操作"), {
    target: { value: "observe" },
  });
  const click = async (name: string) =>
    fireEvent.click(await screen.findByRole("button", { name }));
  const picked = (n: number) =>
    screen.findByText(`BOOKから今回使う根拠を選ぶ（${n}件）`);
  const found = (text: string) =>
    screen.findByText(`追加できる補足（${text}）`);
  const submit = () =>
    screen.getByRole("button", { name: "選択した内容で申請する" });
  const again = () =>
    screen.queryByRole("button", { name: "先頭から読み直す" });
  fireEvent.click(await picked(0));
  fireEvent.click(await screen.findByLabelText(demo.label));
  await picked(1);

  // 先頭で実演を取得できず、続きを開いたときには回復している。
  down = true;
  fireEvent.change(screen.getByLabelText("補足を検索"), {
    target: { value: "焼き物" },
  });
  await click("検索する");
  await found("取得済み1件・実演の取得は未完了");
  expect(again()).toBeNull();
  down = false;
  await click("次の候補を見る");
  // このページは読めても、前のページの実演が抜けていることを示す。技能・品と、選んだ実演は使える。
  await found("取得済み1件・実演の取得は未完了");
  expect(screen.getByLabelText(plate.label)).toBeTruthy();
  expect(screen.queryByLabelText(other.label)).toBeNull();
  expect(screen.queryByRole("button", { name: "読み直す" })).toBeNull();
  expect(screen.getByLabelText(demo.label)).toHaveProperty("checked", true);
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  // 続きのページで選んでも、前のページが未完了だったことを忘れない。
  fireEvent.click(screen.getByLabelText(plate.label));
  await picked(2);
  await found("実演の取得は未完了");
  await click("先頭から読み直す");
  await found("2件");
  expect(requests.at(-1)).toMatchObject({
    evidence: [scene, actor],
    research: { query: "焼き物" },
  });
  expect(requests.at(-1)!.research).not.toHaveProperty("after");
  expect(screen.getByLabelText("補足を検索")).toHaveProperty("value", "焼き物");
  expect(screen.getByLabelText(other.label)).toBeTruthy();
  await picked(2);
  expect(again()).toBeNull();
  // 前のページもそろっていれば、続きで未取得とは示さない。
  await click("次の候補を見る");
  await found("0件");
  expect(again()).toBeNull();
  await click("前の一覧へ戻る");
  await found("2件");

  // 品に絞った一覧は欠けたと示さず、選んだ実演だけを読み直せる。
  down = true;
  fireEvent.change(screen.getByLabelText("補足の種類"), {
    target: { value: "item" },
  });
  await click("検索する");
  await found("1件");
  expect(screen.queryByText(/実演の取得が完了しませんでした。/)).toBeNull();
  expect(
    screen.getByText(
      "選んだ実演を確かめられませんでした。下の一覧に欠けはありません。",
    ),
  ).toBeTruthy();
  expect(submit()).toHaveProperty("disabled", true);
  await picked(2);
  await click("次の候補を見る");
  await found("0件");
  expect(again()).toBeNull();
  down = false;
  await click("読み直す");
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
  expect(screen.queryByText(/選んだ実演を確かめられませんでした。/)).toBeNull();
  expect(requests.at(-1)!.evidence).toEqual([scene, actor]);
});

test("送信後に実演を読めず取得エラーになった申請は、同じ内容の要求のまま確認し直せる", async () => {
  const demo = { id: scene, label: "焼いた経験", kind: "experience" };
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/worlds/:id/session/choices", () =>
      json({
        fields: [],
        evidence: [demo],
        ready: true,
        revision: "r1",
        expectedSp: 1,
        usedBytes: 90,
        materialBytes: 40,
        limitBytes: 1000,
        materialLimitBytes: 600,
      }),
    ),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      sent.push(await request.json());
      return sent.length < 3
        ? json(
            {
              code: "EXPERIENCE_UNAVAILABLE",
              message: "実演の記録を一時的に読み込めませんでした。",
            },
            503,
          )
        : json({ state: "accepted" });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.change(screen.getByLabelText("判定を受ける操作"), {
    target: { value: "observe" },
  });
  fireEvent.click(await screen.findByText(/今回使う根拠を選ぶ/));
  fireEvent.click(await screen.findByLabelText(demo.label));
  await screen.findByText(/今回使う根拠を選ぶ（1件）/);
  await open("選択した内容で申請する");
  for (const count of [1, 2]) {
    await screen.findByText("実演の記録を一時的に読み込めませんでした。");
    await waitFor(() => expect(sent).toHaveLength(count));
    await open("保存した同じ要求で確認する");
  }
  await waitFor(() => expect(sent).toHaveLength(3));
  expect(sent[0]).toMatchObject({ command: "choose", evidence: [scene] });
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "保存した同じ要求で確認する" }),
    ).toBeNull(),
  );
});

test("技能は種類ごとの見出しで並び、種類の端から動かすと種類ごと入れ替える", async () => {
  view.belongings = {
    items: [],
    storages: [],
    skills: [
      { id: scene, text: "火を起こす" },
      { id: peer, text: "星位を測る", group: "旅" },
      { id: user, text: "潮流を読む", group: "旅" },
    ],
  };
  const arranged: unknown[] = [];
  server.use(
    http.post("*/api/worlds/:id/viewers", async ({ request }) => {
      arranged.push(await request.json());
      return json({});
    }),
  );
  show();
  const player = await screen.findByRole("complementary", {
    name: "プレイヤー情報",
  });
  fireEvent.mouseDown(within(player).getByRole("tab", { name: "技能" }), {
    button: 0,
    ctrlKey: false,
  });
  const headings = await within(player).findAllByRole("heading", {
    level: 3,
  });
  expect(headings.map((h) => h.textContent)).toEqual(["種類なし", "旅"]);
  // 種類の中では1件ずつ、種類の端から先へは種類ごと動く。
  const down = within(player).getAllByRole("button", { name: "下へ" });
  fireEvent.click(down[0]!);
  await waitFor(() => expect(arranged).toHaveLength(1));
  fireEvent.click(down[1]!);
  await waitFor(() => expect(arranged).toHaveLength(2));
  const group = within(player).getAllByLabelText("種類")[0]!;
  fireEvent.change(group, { target: { value: "旅" } });
  fireEvent.blur(group);
  await waitFor(() => expect(arranged).toHaveLength(3));
  expect(arranged).toEqual([
    { requestId: expect.any(String), order: [peer, user, scene] },
    { requestId: expect.any(String), order: [scene, user, peer] },
    { requestId: expect.any(String), targetId: scene, group: "旅" },
  ]);
});

test("隣接地への移動は行き先だけを選び、上限を超えたら送信しない", async () => {
  view.neighbors = [{ id: scene, label: "対岸" }];
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  const go = () => {
    fireEvent.change(screen.getByLabelText("移動先"), {
      target: { value: scene },
    });
    fireEvent.click(screen.getByRole("button", { name: "移動する" }));
  };
  server.use(
    http.post(
      "*/api/worlds/:id/session/choices",
      () => json({ ready: false, usedBytes: 10, limitBytes: 9 }),
      { once: true },
    ),
  );
  go();
  await screen.findByText(/判定資料が上限を超えた/);
  expect(posted).toEqual([]);
  go();
  await waitFor(() => expect(chosen).toHaveLength(1));
  expect(chosen[0]).toMatchObject({
    command: "choose",
    template: "travel",
    revision: previews[0]!.requestId,
    picks: { destination: scene },
  });
  expect(chosen[0]).not.toHaveProperty("direct");
});

test("移動前に追従するNPCを確認し、手番外でもその場に残せる", async () => {
  view.departureFollowers = [{ targetId: peer, name: "渡し守" }];
  view.neighbors = [{ id: scene, label: "対岸" }];
  view.actorId = peer;
  show();
  await open("操作");
  const wait = await screen.findByRole("button", {
    name: "渡し守をここに残す",
  });
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  expect(
    (
      screen.getByRole("button", { name: "移動する" }) as HTMLButtonElement
    ).closest("fieldset")?.disabled,
  ).toBe(true);
  expect(posted).toEqual([]);
  fireEvent.click(wait);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "渡し守をここに残す" }),
    ).toBeNull(),
  );
  expect(posted.map(({ command }) => command)).toEqual(["companion-wait"]);
});

const companionPath = "*/api/worlds/:id/companion";
const serveCompanion = (details: object) =>
  server.use(
    http.get(companionPath, ({ request }) => {
      const query = new URL(request.url).searchParams;
      expect(query.get("actorId")).toBe(actor);
      expect(query.get("targetId")).toBe(peer);
      return json(details);
    }),
  );
const companion12 = {
  remainingSp: 12,
  needs: [{ label: "渇き", turns: 80, remaining: 12 }],
  items: [],
  skills: [],
};
const openCompanion = async () => {
  await open("渡し守の詳細");
  return screen.findByRole("dialog", { name: "渡し守" });
};

test("同行NPCの残りSP・欲求・所持品・技能を開いている間だけ読み、0と空と記録の欠落を分けて示す", async () => {
  view.companions = [{ targetId: peer, name: "渡し守", mode: "wait" }];
  serveCompanion({ remainingSp: 0, needs: [], items: [], skills: [] });
  show();
  const dialog = await openCompanion();
  await within(dialog).findByText("SP 残り0");
  within(dialog).getByText("この世界に欲求の定義はありません");
  within(dialog).getByText("所持品はありません");
  within(dialog).getByText("技能の記録がありません");
  screen.getByText("渡し守（待機中）");
  serveCompanion({
    remainingSp: 12,
    // 呼称は世界ごとに決まり、重なることもある。
    needs: [
      { label: "*潮*の渇き", turns: 80, remaining: 0 },
      { label: "灯の恋しさ", turns: 30 },
      { label: "灯の恋しさ", turns: 40, remaining: 40 },
    ],
    items: [{ id: scene, label: "黒パン", count: 2 }],
    skills: [
      { id: user, name: "舟こぎ", text: "川を渡る" },
      { id: world, name: "無題の技", text: "" },
    ],
  });
  // 閉じて開き直すと、前の内容ではなく読み直した内容を示す。
  fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
  const again = await openCompanion();
  expect(within(again).queryByText("SP 残り0")).toBeNull();
  await within(again).findByText("SP 残り12");
  expect(within(again).queryByText(/欲求の定義はありません/)).toBeNull();
  for (const text of [
    "*潮*の渇き 残り0/80",
    "灯の恋しさ 残りの記録がありません（最大30）",
    "灯の恋しさ 残り40/40",
  ])
    within(again).getByText(text);
  within(again).getByText("黒パン ×2");
  within(again).getByText("川を渡る");
  expect(
    within(again).getByText("無題の技").closest("details")!.textContent,
  ).toContain("説明の記録がありません");
  expect(within(again).queryAllByRole("textbox")).toEqual([]);
});

test("詳細を開いたまま同行を終えると、同行NPCの一覧と内容が消え、遅れて届いた応答も示さない", async () => {
  view.companions = [{ targetId: peer, name: "渡し守", mode: "follow" }];
  let answer!: () => void;
  const late = new Promise<void>((resolve) => (answer = resolve));
  server.use(
    http.get(companionPath, async () => {
      await late;
      return json(companion12);
    }),
  );
  show();
  await openCompanion();
  view.companions = [];
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
    timeout: 5000,
  });
  answer();
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  expect(show12()).toBe(false);
  expect(screen.queryByText("同行NPC")).toBeNull();
});

test("欲求を返さない旧版の応答に替わると、前の残りを消し、定義がないとも0とも示さない", async () => {
  await showCompanion12();
  const dialog = screen.getByRole("dialog", { name: "渡し守" });
  serveCompanion({ remainingSp: 12, items: [], skills: [] });
  await within(dialog).findByText(
    "欲求を取得できません",
    {},
    { timeout: 7000 },
  );
  within(dialog).getByText("SP 残り12");
  expect(within(dialog).queryByText(/渇き|欲求の定義はありません/)).toBeNull();
}, 15000);

const show12 = () =>
  [...document.querySelectorAll("[role=dialog] :is(p, li)")].some((line) =>
    ["SP 残り12", "渇き 残り12/80"].includes(line.textContent),
  );
const turnTo = (state: "hidden" | "visible") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  fireEvent(document, new Event("visibilitychange", { bubbles: true }));
};

test("背面に回ると同行NPCの内容を消し、戻った後も新しい応答が届くまで前の内容を示さない", async () => {
  view.companions = [{ targetId: peer, name: "渡し守", mode: "follow" }];
  serveCompanion(companion12);
  show();
  const dialog = await openCompanion();
  await within(dialog).findByText("SP 残り12");
  try {
    turnTo("hidden");
    expect(show12()).toBe(false);
    // 保存が片付く前に戻っても使わない。
    turnTo("visible");
    expect(show12()).toBe(false);
    within(dialog).getByText("同行NPCの情報を読み込み中…");
    await within(dialog).findByText("SP 残り12");
    turnTo("hidden");
    server.use(
      http.get(companionPath, () =>
        json({ code: "COMPANION_REQUIRED", message: "" }, 409),
      ),
    );
    turnTo("visible");
    expect(show12()).toBe(false);
    await within(dialog).findByText(
      /残りSP・欲求・所持品・技能を取得できません/,
    );
  } finally {
    vi.restoreAllMocks();
  }
});

test.each(["背面の間", "戻った後"])(
  "背面に回る前に出した照会の応答が%sに届いても、同行NPCの内容として示さない",
  async (when) => {
    view.companions = [{ targetId: peer, name: "渡し守", mode: "follow" }];
    let answer!: () => void, asked!: () => void;
    const late = new Promise<void>((resolve) => (answer = resolve)),
      sent = new Promise<void>((resolve) => (asked = resolve));
    serveCompanion({ ...companion12, remainingSp: 3, needs: [] });
    server.use(
      http.get(
        companionPath,
        async () => {
          asked();
          await late;
          return json(companion12);
        },
        { once: true },
      ),
    );
    show();
    const dialog = await openCompanion();
    await sent;
    let seen = 0;
    const watch = new MutationObserver(() => {
      if (show12()) seen++;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const settle = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    try {
      turnTo("hidden");
      if (when === "背面の間") {
        answer();
        await settle();
      }
      turnTo("visible");
      await within(dialog).findByText("SP 残り3");
      answer();
      await settle();
      within(dialog).getByText("SP 残り3");
      expect(seen).toBe(0);
    } finally {
      watch.disconnect();
      vi.restoreAllMocks();
    }
  },
);

test.each([
  [
    "同行を終えた",
    () => json({ code: "COMPANION_REQUIRED", message: "" }, 409),
  ],
  ["通信が切れた", () => HttpResponse.error()],
])(
  "画面の照会が失敗し続けても、%s後の読み直しで同行NPCの内容を消し、プレイ画面は閉じない",
  async (_, failure) => {
    view.companions = [{ targetId: peer, name: "渡し守", mode: "follow" }];
    serveCompanion(companion12);
    show();
    const dialog = await openCompanion();
    await within(dialog).findByText("SP 残り12");
    server.use(
      http.get(companionPath, failure),
      http.get("*/api/worlds/:id/session", () =>
        json({ code: "INTERNAL_ERROR", message: "更新に失敗しました" }, 500),
      ),
    );
    await within(dialog).findByText(
      /残りSP・欲求・所持品・技能を取得できません/,
      {},
      { timeout: 7000 },
    );
    expect(show12()).toBe(false);
    expect(within(dialog).queryByText("所持品はありません")).toBeNull();
    expect(screen.getByLabelText("セッションのチャット")).toBeTruthy();
  },
  15000,
);

// 旧版のサーバーが、経路のない要求へ認証より前に返す404。
const routeMissing = (
  request: Request,
  headers: Record<string, string> = {},
) => {
  const { pathname, search } = new URL(request.url);
  return HttpResponse.json(
    {
      message: `Route ${request.method}:${pathname}${search} not found`,
      error: "Not Found",
      statusCode: 404,
    },
    { status: 404, headers },
  );
};
const heldTurn = `gestaloka:${user}:pending:${world}:session`;
const showCompanion12 = async () => {
  view.companions = [{ targetId: peer, name: "渡し守", mode: "follow" }];
  serveCompanion(companion12);
  show();
  const dialog = await openCompanion();
  await within(dialog).findByText("SP 残り12");
  localStorage.setItem(heldTurn, "架空の控え");
};

test("サーバーだけが同行NPCの詳細の経路を持たない旧版に戻ると、詳細だけを閉じ、保留の控えを残して操作を続けられる", async () => {
  await showCompanion12();
  let asked = 0,
    resume!: () => void;
  const delayed = new Promise<void>((resolve) => (resume = resolve));
  server.use(
    http.get(companionPath, ({ request }) => {
      asked++;
      return routeMissing(request);
    }),
    // 画面の照会が遅れ、一覧がまだ残っている。
    http.get("*/api/worlds/:id/session", async () => {
      await delayed;
      return json(view);
    }),
  );
  const closed = () =>
    waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 7000,
    });
  await closed();
  expect(show12()).toBe(false);
  await open("渡し守の詳細");
  await waitFor(() => expect(asked).toBe(2));
  await closed();
  await open("操作");
  fireEvent.change(await screen.findByLabelText("発言・ターンコメント"), {
    target: { value: "旅を続ける" },
  });
  fireEvent.click(screen.getByRole("button", { name: "発言する" }));
  await waitFor(() =>
    expect(posted.map(({ command }) => command)).toEqual(["say"]),
  );
  expect(localStorage.getItem(heldTurn)).toBe("架空の控え");
  expect(screen.getByLabelText("セッションのチャット")).toBeTruthy();
  resume();
}, 15000);

test.each<[string, string, (request: Request) => Response]>([
  [
    "参加の取り消し",
    companionPath,
    () => json({ code: "WORLD_NOT_FOUND", message: "" }, 404),
  ],
  [
    "権限の喪失",
    companionPath,
    () => json({ code: "FORBIDDEN", message: "" }, 403),
  ],
  [
    "ログインの失効",
    companionPath,
    () =>
      HttpResponse.json({ code: "UNAUTHORIZED", message: "" }, { status: 401 }),
  ],
  [
    "本文を読めない404",
    companionPath,
    () => new HttpResponse("{", { status: 404 }),
  ],
  [
    "別の要求の経路なし",
    companionPath,
    () => routeMissing(new Request("http://localhost/api/other")),
  ],
  [
    "別の利用者を示す経路なし",
    companionPath,
    (request) => routeMissing(request, { "X-Gestaloka-Subject": peer }),
  ],
  [
    "ほかの経路の経路なし",
    "*/api/worlds/:id/session",
    (request) => routeMissing(request),
  ],
])(
  "詳細を開いている間の%sでは、プレイ画面を閉じて保留の控えも消す",
  async (_, path, refuse) => {
    await showCompanion12();
    server.use(http.get(path, ({ request }) => refuse(request)));
    await waitFor(
      () => expect(screen.queryByLabelText("セッションのチャット")).toBeNull(),
      { timeout: 7000 },
    );
    expect(show12()).toBe(false);
    expect(localStorage.getItem(heldTurn)).toBeNull();
  },
  15000,
);

test("コマンド欄はJSONとコマンドの形式を検証し、入力中の発言と分けて送る", async () => {
  show();
  await open("操作");
  const speech = await screen.findByLabelText("発言・ターンコメント");
  fireEvent.change(speech, { target: { value: "観測を続ける" } });
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.click(screen.getByText("JSONでコマンドを実行", { exact: true }));
  const input = screen.getByLabelText("コマンドのJSON");
  const execute = screen.getByRole("button", { name: "コマンドを実行する" });
  for (const invalid of ["{", '{"command":"update","text":"移動する"}']) {
    fireEvent.change(input, { target: { value: invalid } });
    fireEvent.click(execute);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(posted).toHaveLength(0);
  }
  fireEvent.change(input, {
    target: {
      value: JSON.stringify({
        command: "say",
        text: "観測を続ける",
        requestId: scene,
      }),
    },
  });
  fireEvent.click(execute);
  await screen.findByText("直近の応答データ");
  expect(posted).toEqual([
    { requestId: expect.any(String), command: "say", actorId: actor },
  ]);
  expect(posted[0]?.requestId).not.toBe(scene);
  expect((speech as HTMLTextAreaElement).value).toBe("観測を続ける");
});

test("抽選器を変更するとSP見積もりを消し、確認した額と公開版で申請する", async () => {
  const versionId = "00000000-0000-4000-8000-000000000006";
  const submit = vi.fn();
  server.use(
    http.post("*/api/worlds/:id/session/quote", async ({ request }) => {
      const body = (await request.json()) as { targetId: string };
      return json(
        body.targetId === peer
          ? { expectedSp: 0, chargeWhen: "never" }
          : { expectedSp: 1, chargeWhen: "draw-saved", versionId },
      );
    }),
    http.post("*/api/worlds/:id/session", async ({ request }) => {
      submit(
        new URL(request.url).searchParams.get("expectedSp"),
        await request.json(),
      );
      return json({ state: "confirmed" });
    }),
  );
  show();
  await open("操作");
  fireEvent.click(screen.getByText("プレイコマンド", { exact: true }));
  fireEvent.click(screen.getByText("JSONでコマンドを実行", { exact: true }));
  const input = screen.getByLabelText("コマンドのJSON");
  const execute = screen.getByRole("button", { name: "コマンドを実行する" });
  const edit = (targetId: string) =>
    fireEvent.change(input, {
      target: { value: JSON.stringify({ command: "draw", targetId }) },
    });

  edit(peer);
  fireEvent.click(screen.getByRole("button", { name: "SPを確認する" }));
  await screen.findByText("0 SP。");
  expect(execute).toHaveProperty("disabled", false);

  edit(scene);
  expect(screen.queryByText("0 SP。")).toBeNull();
  expect(execute).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "SPを確認する" }));
  await screen.findByText("最大 1 SP。抽選結果を保存したときに消費します。");
  fireEvent.click(execute);
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      "1",
      expect.objectContaining({
        command: "choose",
        template: "direct",
        revision: previews[0]!.requestId,
        direct: expect.objectContaining({
          command: "draw",
          targetId: scene,
          versionId,
        }),
      }),
    ),
  );
});

test("定期更新に失敗してもログを保ち、次の更新で新しい記録を先頭へ足す", async () => {
  const row = (id: string, input: string) => ({
    id,
    payload: { entries: [{ actorId: peer, input, result: {} }] },
  });
  view.actorId = peer;
  view.characters = [
    { actorId: actor, name: "観測者", icon: null },
    { actorId: peer, name: "相手", icon: null },
  ];
  view.entries = [row("1", "最初の記録")];
  show();
  const chat = await screen.findByLabelText(
    "セッションのチャット",
    {},
    { timeout: 5000 },
  );
  const shown = (await within(chat).findByText("最初の記録")).closest(
    ".play-log-row",
  )!;
  expect(chat.firstElementChild?.textContent).toBe("相手の手番を待っています");
  server.use(
    http.get(
      "*/api/worlds/:id/session",
      () =>
        json({ code: "INTERNAL_ERROR", message: "更新に失敗しました" }, 500),
      { once: true },
    ),
  );
  await screen.findByText("更新に失敗しました", {}, { timeout: 3000 });
  expect(screen.getByLabelText("セッションのチャット")).toBe(chat);
  expect(shown.isConnected).toBe(true);
  view.entries = [row("1", "最初の記録"), row("2", "次の記録")];
  await within(chat).findByText("次の記録", {}, { timeout: 3000 });
  expect(screen.queryByText("更新に失敗しました")).toBeNull();
  const rows = [...chat.querySelectorAll<HTMLElement>(".play-log-row")];
  expect(rows.map((node) => node.dataset.fresh)).toEqual(["true", undefined]);
  expect(rows[0]!.textContent).toContain("次の記録");
  expect(rows[1]).toBe(shown);
});

test("BOOKは本人の手番を待つ間も開け、複数ページを一緒に絞り込み、関連情報から元の一覧へ戻れる", async () => {
  view.actorId = peer;
  const requests: URLSearchParams[] = [];
  const row = {
    id: scene,
    label: "資料10",
    kind: "item",
    category: "仕立て",
    tags: ["船具"],
    bookmarked: true,
    detail: "麻糸で補修した帆",
  };
  server.use(
    http.get("*/api/worlds/:id/book", ({ request }) => {
      const qs = new URL(request.url).searchParams;
      requests.push(qs);
      if (qs.has("relatedTo"))
        return json({
          items: [
            {
              id: peer,
              kind: "record",
              label: "倉庫の帳簿",
              detail: "港で買った布",
            },
          ],
        });
      if (!qs.has("after"))
        return json({
          items: [
            row,
            { ...row, id: world, label: "資料3", category: "日用品" },
            { ...row, id: user, label: "資料4", tags: ["修理"] },
          ],
          next: world,
        });
      if (qs.get("after") === world) return json({ items: [], next: user });
      return json({
        items: [
          { ...row, id: actor, label: "資料2", bookmarked: false },
          { ...row, id: peer, label: "資料1", detail: "絹糸で仕立てた服" },
        ],
      });
    }),
  );
  show();
  const trigger = await screen.findByRole("button", { name: "BOOK" });
  expect(trigger.querySelector(".lucide-notebook-text")).toBeTruthy();
  expect(trigger.nextElementSibling).toBe(
    screen.getByRole("button", { name: "効果音設定" }),
  );
  expect(requests).toHaveLength(0);
  fireEvent.click(trigger);
  const book = within(await screen.findByRole("dialog", { name: "BOOK" }));
  const rows = within(book.getByRole("region", { name: "BOOKの一覧" }));
  const titles = () => rows.getAllByRole("heading").map((e) => e.textContent);
  await rows.findByText("資料2");
  expect(titles()).toEqual(["資料1", "資料2", "資料3", "資料4", "資料10"]);
  const set = (field: string, value: string) =>
    fireEvent.change(book.getByLabelText(field), { target: { value } });
  set("並び順", "reverse");
  expect(titles()[0]).toBe("資料10");
  set("キーワード", "麻糸");
  set("カテゴリ", "仕立て");
  set("タグ", "船具");
  expect(titles()).toEqual(["資料10", "資料2"]);
  fireEvent.click(book.getByRole("button", { name: "ブックマークのみ" }));
  expect(titles()).toEqual(["資料10"]);
  await waitFor(() =>
    expect(requests.some((q) => q.get("query") === "麻糸")).toBe(true),
  );
  fireEvent.click(rows.getByRole("button", { name: "関連を見る" }));
  await book.findByText("倉庫の帳簿");
  expect(requests.at(-1)?.get("relatedTo")).toBe(scene);
  fireEvent.click(book.getByRole("button", { name: "前の一覧へ戻る" }));
  await book.findByText("資料10");
  expect(within(book.getByRole("region")).getAllByRole("heading")).toHaveLength(
    1,
  );
  expect(
    book
      .getByRole("button", { name: "ブックマークのみ" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect((book.getByLabelText("並び順") as HTMLSelectElement).value).toBe(
    "reverse",
  );
  fireEvent.click(book.getByRole("button", { name: "絞り込みを解除" }));
  await book.findByText("資料1");
  expect(requests.every((q) => q.get("actorId") === actor)).toBe(true);
  fireEvent.click(book.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posted).toEqual([]);
  expect(previews).toEqual([]);
});

test("BOOKの途中のページで実演を読めなくなっても残りを示し、読み直すとそろった一覧になる", async () => {
  let down = true;
  const requests: (string | null)[] = [];
  const demo = { id: scene, label: "焼いた経験", kind: "experience" };
  server.use(
    http.get("*/api/worlds/:id/book", ({ request }) => {
      const qs = new URL(request.url).searchParams;
      requests.push(qs.get("experiences"));
      const later = qs.has("after");
      return json({
        items: later
          ? [
              { id: peer, label: "白い鉢", kind: "item" },
              ...(down ? [] : [{ ...demo, id: user, label: "削った経験" }]),
            ]
          : [demo],
        ...(!later && { next: scene }),
        ...(qs.get("after") === scene && {
          next: world,
          ...(down && { experienceState: "unavailable" }),
        }),
        ...(qs.get("after") === world && down
          ? { items: [], experienceState: "unavailable" }
          : {}),
      });
    }),
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "BOOK" }));
  const book = within(await screen.findByRole("dialog", { name: "BOOK" }));
  await book.findByText("白い鉢");
  expect(book.getByText("焼いた経験")).toBeTruthy();
  // 先のページで取得できた実演も数え、全部とは示さない。
  const count = () => book.getAllByRole("status")[0]!.textContent;
  expect(count()).toBe("取得済み2件・実演の取得は未完了");
  const narrow = (label: string, value: string) =>
    fireEvent.change(book.getByLabelText(label), { target: { value } });
  narrow("種類", "experience");
  expect(count()).toBe("取得済み1件・実演の取得は未完了");
  narrow("種類", "item");
  expect(count()).toBe("1件");
  // 取得済みが条件に合わなくても、0件や該当なしとは示さない。
  narrow("種類", "experience");
  narrow("カテゴリ", "船具");
  expect(count()).toBe("実演の取得は未完了");
  expect(book.queryByText("条件に合う情報がありません。")).toBeNull();
  fireEvent.click(book.getByRole("button", { name: "絞り込みを解除" }));
  await waitFor(() => expect(count()).toBe("取得済み2件・実演の取得は未完了"));
  expect(
    book.getByText("自分が行い、今も確定記録を読める実演を選べます。"),
  ).toBeTruthy();
  // 失敗した後のページでは、実演をもう一度待たない。
  expect(requests).toEqual(["partial", "partial", "skip"]);
  down = false;
  fireEvent.click(book.getByRole("button", { name: "読み直す" }));
  await book.findByText("削った経験");
  expect(book.getByText("3件")).toBeTruthy();
  expect(book.queryByRole("button", { name: "読み直す" })).toBeNull();
  expect(requests.slice(3)).toEqual(["partial", "partial", "partial"]);
});

test("BOOKで本人の整理情報を保存・解除し、要約は拒否後に書き直して共有の定義を更新できる", async () => {
  view.actorId = peer;
  const original = "細かな刃こぼれを直せる仕上げ用の砥石。粗研ぎには使えない。";
  const shorter = "仕上げ砥石。小さな刃こぼれを直せる。粗研ぎ不可。";
  let record: EvidenceOption = {
    id: scene,
    label: "砥石",
    kind: "item",
    detail: original,
    summarizableText: original,
    sourceVersion: "v1",
  };
  const edits: EvidenceEdit[] = [];
  server.use(
    http.get("*/api/worlds/:id/book", () =>
      json({
        items: [
          record,
          {
            id: peer,
            label: "他者からの祝福",
            kind: "state",
            sourceVersion: "v1",
          },
        ],
      }),
    ),
    http.post("*/api/worlds/:id/session/evidence", async ({ request }) => {
      expect(new URL(request.url).searchParams.get("actorId")).toBe(actor);
      const edit = EvidenceEdit.parse(await request.json());
      edits.push(edit);
      const { summary, tags, category, bookmarked } = edit;
      if (summary && summary !== shorter)
        return json(
          {
            code: "EVIDENCE_MEANING_CHANGED",
            message: "粗研ぎの制限が抜けています。",
          },
          409,
        );
      if (summary)
        record = {
          ...record,
          summarizableText: summary,
          detail: summary,
          sourceVersion: "v2",
        };
      if (tags) record.tags = tags;
      if (category !== undefined) record.category = category ?? undefined;
      if (bookmarked !== undefined) record.bookmarked = bookmarked;
      return json(record);
    }),
  );
  show();
  await open("BOOK");
  const modal = within(await screen.findByRole("dialog", { name: "BOOK" }));
  const row = () => within(modal.getByText("砥石").closest("article")!);
  const mark = () => row().getByRole("button", { name: "砥石をブックマーク" });
  const set = (name: string, value: string) =>
    fireEvent.change(row().getByLabelText(name), { target: { value } });
  await modal.findByText("砥石");
  expect(modal.getAllByText("共有定義を短くする")).toHaveLength(1);
  fireEvent.click(row().getByText("本人用に整理する"));
  set("カテゴリ", "工具");
  set("タグ（読点区切り）", " 研磨、金属, 研磨 ");
  fireEvent.click(row().getByRole("button", { name: "整理内容を保存" }));
  await row().findByText("#研磨");
  expect(row().getByText(/持ち物.*工具/)).toBeTruthy();
  expect(edits[0]).toEqual({
    id: scene,
    sourceVersion: "v1",
    requestId: expect.any(String),
    category: "工具",
    tags: ["研磨", "金属"],
  });
  set("カテゴリ", "");
  set("タグ（読点区切り）", "");
  fireEvent.click(row().getByRole("button", { name: "整理内容を保存" }));
  await waitFor(() => expect(row().queryByText("#研磨")).toBeNull());
  expect(edits[1]).toMatchObject({ category: null, tags: [] });
  fireEvent.click(mark());
  await waitFor(() => expect(mark().getAttribute("aria-pressed")).toBe("true"));
  const toggle = modal.getByRole("button", { name: "ブックマークのみ" });
  fireEvent.click(toggle);
  fireEvent.click(mark());
  await modal.findByText("ブックマークを解除しました。");
  expect(modal.queryByText("砥石")).toBeNull();
  fireEvent.click(toggle);
  expect(mark().getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(row().getByText("共有定義を短くする"));
  set("短くした全文", "粗研ぎ可能。");
  const send = () =>
    fireEvent.click(
      row().getByRole("button", { name: "共有定義の改訂を申請" }),
    );
  send();
  await modal.findByText("粗研ぎの制限が抜けています。");
  expect(row().getByLabelText("短くした全文")).toHaveProperty(
    "value",
    "粗研ぎ可能。",
  );
  expect(row().getByText(original)).toBeTruthy();
  set("短くした全文", shorter);
  send();
  await modal.findByText("共有定義を改訂しました。");
  expect(row().getByText(shorter)).toBeTruthy();
  expect(row().queryByText(original)).toBeNull();
  fireEvent.click(mark());
  await waitFor(() =>
    expect(edits.at(-1)).toMatchObject({
      id: scene,
      sourceVersion: "v2",
      bookmarked: true,
    }),
  );
  expect(new Set(edits.map((e) => e.requestId)).size).toBe(7);
  expect(posted).toEqual([]);
  expect(previews).toEqual([]);
});
