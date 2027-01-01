// @vitest-environment jsdom
import {
  beforeAll,
  beforeEach,
  onTestFinished,
  afterEach,
  afterAll,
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
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { createMemoryHistory } from "@tanstack/react-router";
import { Operation } from "@gestaloka/contracts";
import { App, createAppRouter } from "../../apps/web/src/App.js";
import {
  getSession,
  openSession,
  resetSession,
  ScopeChanged,
} from "../../apps/web/src/api.js";
import { operate } from "../../apps/web/src/operations-client.js";
import { userApp } from "../../apps/web/src/surface.js";
import {
  catalog,
  operations,
  userOperations,
} from "../../apps/web/src/admin-catalog.js";
const A = "00000000-0000-4000-8000-000000000001";
const json = (value: Record<string, unknown>, status = 200) =>
  HttpResponse.json(value, { status, headers: { "X-Gestaloka-Subject": A } });
const server = setupServer(
  http.get("*/api/session", () => json({ id: A })),
  http.get("*/api/account", () =>
    json({ member: { id: A, role: "admin", banned: false } }),
  ),
);
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  localStorage.clear();
  resetSession();
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  cleanup();
  resetSession();
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
const show = (section: string) =>
  render(
    <App
      surface="admin"
      navigation={createAppRouter(
        createMemoryHistory({ initialEntries: [`/operations/${section}`] }),
      )}
    />,
  );
const choose = async (name: string) =>
  fireEvent.change(await screen.findByLabelText("操作を選択"), {
    target: { value: name },
  });

test("共通操作一覧は全て管理画面または本人の画面に対応する", () => {
  expect([...Object.keys(catalog), ...userOperations].sort()).toEqual(
    Operation.options.map((s) => s.shape.operation.value).sort(),
  );
});

test("課金対象を外す誤操作を防ぎ、対象を入力し直さずに緊急停止する", async () => {
  const received: unknown[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: { operation: string };
      };
      if (command.operation === "billing.stop") received.push(command);
      return json({
        result: {
          version: 4,
          acceptingPlans: command.operation !== "billing.stop",
          billedWorldIds: [A],
          protectedWorldIds: [A],
        },
      });
    }),
  );
  show("commerce");
  await choose("billing.read");
  await screen.findByRole("button", {
    name: "対象の世界を残して新規受付を停止",
  });
  fireEvent.click(screen.getByRole("button", { name: "この設定を入力に使う" }));
  fireEvent.change(screen.getByLabelText(/課金の対象にする世界ID/), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "対象を変更" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  await screen.findByText(/契約・申込みがある世界は外せません/);
  await choose("billing.read");
  fireEvent.click(
    await screen.findByRole("button", {
      name: "対象の世界を残して新規受付を停止",
    }),
  );
  expect(screen.queryByLabelText(/課金の対象にする世界ID/)).toBeNull();
  expect(screen.getByText(/更新請求と契約の確認/)).toBeTruthy();
  const expire = screen.getByLabelText(/緊急停止（/);
  expect((expire as HTMLInputElement).checked).toBe(false);
  fireEvent.click(expire);
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "配信障害" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await waitFor(() =>
    expect(received).toEqual([
      {
        operation: "billing.stop",
        expireOpen: true,
        expectedVersion: 4,
        reason: "配信障害",
      },
    ]),
  );
  expect(screen.getByText(/更新請求と契約の確認/)).toBeTruthy();
});

test("世界のダイスを3d6から2d8に変更する", async () => {
  const received: unknown[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: { operation: string };
      };
      if (command.operation === "creationPolicy.put") received.push(command);
      return json({ result: {} });
    }),
  );
  show("worlds");
  await choose("creationPolicy.put");
  fireEvent.click(screen.getByLabelText("判定に使うダイスを指定"));
  const count = screen.getByRole<HTMLInputElement>("spinbutton", {
    name: "個数",
  });
  const sides = screen.getByRole<HTMLInputElement>("spinbutton", {
    name: "ダイス1個の面数",
  });
  expect([count.valueAsNumber, sides.valueAsNumber]).toEqual([3, 6]);
  fireEvent.change(count, { target: { value: "2" } });
  fireEvent.change(sides, { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "世界の判定に2d8を使う" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await waitFor(() =>
    expect(received).toEqual([
      {
        operation: "creationPolicy.put",
        worldId: A,
        dice: { count: 2, sides: 8 },
        reason: "世界の判定に2d8を使う",
      },
    ]),
  );
});

test("管理画面で対象の世界と人物を確認してリスポーンを無効にする", async () => {
  const command = {
    operation: "worlds.disableActorRespawn",
    worldId: A,
    actorId: "00000000-0000-4000-8000-000000000002",
    reason: "対象人物の設定を変更する",
  };
  const received: unknown[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const body = (await request.json()) as { command: { operation: string } };
      if (body.command.operation === command.operation) {
        received.push(body.command);
        return json({
          result: {
            worldId: command.worldId,
            actorId: command.actorId,
            respawnDisabled: true,
          },
        });
      }
      return json({ result: { items: [], next: null } });
    }),
  );
  show("worlds");
  await choose(command.operation);
  fireEvent.change(screen.getByLabelText("世界ID"), {
    target: { value: command.worldId },
  });
  fireEvent.change(screen.getByLabelText("操作対象ID"), {
    target: { value: command.actorId },
  });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: command.reason },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  expect(received).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await screen.findByText("リスポーンなし");
  expect(received).toEqual([command]);
});

test("ログインを維持して、発行した招待と公開中の資料を一つのAI向け案内にまとめる", async () => {
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  server.use(
    http.get("*/api/player-cli/latest", () =>
      HttpResponse.json({
        version: "0.7.0",
        node: "^24.22.1",
        sha256: "a".repeat(64),
        sizeBytes: 1,
        downloadUrl: "/api/player-cli/download/cli.tgz",
        setupUrl: "/api/player-cli/docs/0.7.0/setup.md",
      }),
    ),
    http.post("*/api/operations", async ({ request }) => {
      const body = (await request.json()) as {
        command: { operation: string; worldId?: string };
      };
      return json({
        result:
          body.command.operation === "invites.create"
            ? { token: "private-invitation", worldId: body.command.worldId }
            : {},
      });
    }),
  );
  show("invites");
  await choose("invites.create");
  fireEvent.click(screen.getByLabelText("世界IDを指定"));
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.change(screen.getByLabelText("有効期限"), {
    target: { value: "2030-01-01T12:00" },
  });
  fireEvent.change(screen.getByLabelText("利用可能回数"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "参加を案内する" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  const button = await screen.findByRole("button", {
    name: "AIに渡す参加案内をコピー",
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  fireEvent.submit(button.closest("form")!);
  await waitFor(() => expect(copy).toHaveBeenCalledOnce());
  const url = new URL(String(copy.mock.calls[0]![0]).split("\n").at(-1)!);
  expect(url.origin).toBe(new URL(userApp).origin);
  expect(url.pathname).toBe("/api/player-cli/docs/0.7.0/join.md");
  expect(url.searchParams.get("world")).toBe(A);
  expect(url.searchParams.has("invitation")).toBe(false);
  expect(new URLSearchParams(url.hash.slice(1)).get("invitation")).toBe(
    "private-invitation",
  );
  expect(getSession().id).toBe(A);
});
test("キーの応答喪失後は要求IDから復帰し、値をブラウザーに保存せず二重送信しない", async () => {
  let posts = 0,
    id = "";
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const body = (await request.json()) as {
        requestId: string;
        command: { operation: string; id?: string };
      };
      if (body.command.operation === "models.read")
        return json({
          result: { version: 0, configuration: null, credentials: [] },
        });
      if (body.command.operation === "credentials.put") {
        posts++;
        id = body.requestId;
        return HttpResponse.error();
      }
      return json({
        result: {
          id: body.command.id,
          state: posts ? "accepted" : "unreceived",
          result: posts ? { provider: "anthropic", version: 1 } : null,
        },
      });
    }),
  );
  show("models");
  await choose("credentials.put");
  fireEvent.change(screen.getByLabelText("APIサービス"), {
    target: { value: "anthropic" },
  });
  fireEvent.change(screen.getByLabelText("新しいAPIキー"), {
    target: { value: "fixture-secret-value" },
  });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "キーの設定" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  expect(screen.queryByText("fixture-secret-value")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await waitFor(() => expect(posts).toBe(1));
  expect(JSON.stringify(localStorage)).not.toContain("fixture-secret-value");
  cleanup();
  show("models");
  await choose("credentials.put");
  await screen.findByRole("button", { name: "別の操作を始める" });
  expect(screen.getByText(id)).toBeTruthy();
  expect(
    (screen.getByLabelText("新しいAPIキー") as HTMLInputElement).value,
  ).toBe("");
  expect(posts).toBe(1);
});
test("長い一覧はページを入れ替え、再送では保存した内容と要求IDを維持する", async () => {
  const sent: string[] = [],
    accepted = new Map<string, unknown>();
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const b = (await request.json()) as {
        requestId: string;
        command: { operation: string; id?: string; before?: string };
      };
      if (b.command.operation === "users.list")
        return json({
          result: {
            items: [{ id: A, role: "user" }],
            next: b.command.before ? null : A,
          },
        });
      if (b.command.operation === "requests.read")
        return json({
          result: {
            state: accepted.has(b.command.id!) ? "accepted" : "pending",
            result: accepted.get(b.command.id!) ?? null,
          },
        });
      sent.push(JSON.stringify(b));
      if (sent.length === 1)
        return json({ code: "TEMPORARY", message: "通信中断" }, 503);
      accepted.set(b.requestId, { member: { id: A, role: "admin" } });
      return json({ result: accepted.get(b.requestId) });
    }),
  );
  show("users");
  fireEvent.click(
    await screen.findByRole("button", { name: "次のページを取得" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "次のページを取得" }),
    ).toBeNull(),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "この記録を入力に使う" }),
  );
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "管理者を任命する" },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await screen.findByText("通信中断");
  cleanup();
  show("users");
  await choose("users.role");
  fireEvent.click(
    await screen.findByRole("button", { name: "同じ要求で再送する" }),
  );
  await screen.findByRole("button", { name: "別の操作を始める" });
  expect(sent[0]).toBe(sent[1]);
});
test("世界差分は対象と理由を別に確認し、JSONから別操作へ切り替えられない", async () => {
  const commands: unknown[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const b = (await request.json()) as { command: { operation: string } };
      if (b.command.operation === "worlds.edit") commands.push(b.command);
      return json({
        result:
          b.command.operation === "requests.read"
            ? { state: "pending" }
            : { items: [], next: null },
      });
    }),
  );
  show("worlds");
  await choose("worlds.edit");
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.change(screen.getByLabelText("操作の理由"), {
    target: { value: "世界への変更理由" },
  });
  const diff = {
    at: 0,
    dependencies: [],
    changes: { nodes: [], edges: [], revisions: [], endEdges: [] },
  };
  fireEvent.change(screen.getByLabelText("LLMが作成したJSON差分"), {
    target: { value: JSON.stringify({ ...diff, operation: "backups.create" }) },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  expect(commands).toHaveLength(0);
  expect(
    screen.queryByRole("button", { name: "この内容で実行する" }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText("LLMが作成したJSON差分"), {
    target: { value: JSON.stringify(diff) },
  });
  fireEvent.click(screen.getByRole("button", { name: "内容を確認する" }));
  expect(screen.getByRole("region", { name: "操作内容の確認" })).toBeTruthy();
  expect(commands).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "この内容で実行する" }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    operation: "worlds.edit",
    worldId: A,
    reason: "世界への変更理由",
    ...diff,
  });
});

test.each(["missing", "none"])(
  "要求IDの照合結果は、候補の記録がない申請と、候補が0件の申請を見分けられる（%s）",
  async (trace) => {
    server.use(
      http.post("*/api/operations", async ({ request }) => {
        const { command } = (await request.json()) as {
          command: { operation: string };
        };
        return json({
          result:
            command.operation === "playRequests.read"
              ? { worldId: A, requestId: A, request: { trace } }
              : { items: [], next: null },
        });
      }),
    );
    show(
      Object.entries(operations).find(([, groups]) =>
        JSON.stringify(groups).includes("playRequests.read"),
      )![0],
    );
    await choose("playRequests.read");
    fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
    fireEvent.change(screen.getByLabelText("ID"), { target: { value: A } });
    fireEvent.click(screen.getByRole("button", { name: "取得する" }));
    await waitFor(() => {
      const details = screen
        .getByRole("region", { name: "取得結果" })
        .querySelector<HTMLDetailsElement>("details:not([open])");
      if (details) {
        details.open = true;
        fireEvent(details, new Event("toggle"));
      }
      const title = screen.getByText(
        "予約の候補の記録（none=探して0件、missing=この判定に使った候補を確認できない）",
      );
      expect(title.nextElementSibling!.textContent).toBe(trace);
    });
  },
);

test("期限巡回の消えた予約と届かない予約を並べて示し、期間の合計から分からないことを書く", async () => {
  const lastListed = {
      failed: true,
      cleared: 1,
      unreached: 1,
      remaining: 0,
    },
    period = {
      cleared: 3,
      failures: 2,
      failedCleared: 2,
      interrupted: 4,
      others: "stopped",
    };
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: { operation: string };
      };
      return json({
        result:
          command.operation === "reservationPatrol.read"
            ? { worldId: A, lastListed, period }
            : { items: [], next: null },
      });
    }),
  );
  show("runtime");
  await choose("reservationPatrol.read");
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.click(screen.getByRole("button", { name: "取得する" }));
  const results = await screen.findByRole("region", { name: "取得結果" });
  expect(results.textContent).toContain(
    "同じ巡回で出たかや、順番は分かりません",
  );
  expect(results.textContent).toContain("個別に照合できません");
  for (const details of results.querySelectorAll("details")) {
    details.open = true;
    fireEvent(details, new Event("toggle"));
  }
  const values = (title: string) =>
    [...results.querySelectorAll("dt")]
      .filter((term) => term.textContent === title)
      .map((term) => term.nextElementSibling!.textContent);
  await waitFor(() =>
    expect(values("一覧に載ったが呼び出さなかった予約の件数")).toEqual(["1"]),
  );
  expect(values("呼び出し後、記録の時点で消えていた予約の件数")).toEqual([
    "1",
    "3",
  ]);
  expect(values("うち失敗した巡回で消えていた予約の件数")).toEqual(["2"]);
  expect(values("届かない予約が出た巡回の回数")).toEqual(["4"]);
});

test("付与と予約の照会は、状態・技能の件数を展開し、確かめられない予約を二重に足さないよう示す", async () => {
  const tally = (count: number) => ({
    before: { notDue: 0, waiting: 0, due: 0, unknown: 0 },
    unknown: count ? { "read-failed": count } : {},
  });
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: { operation: string };
      };
      return json({
        result:
          command.operation === "reservationOutcomes.read"
            ? {
                worldId: A,
                missing: [{ item: "world", reason: "read-failed" }],
                unconfirmed: { notDue: 12, due: 33, unknown: 27 },
                effects: { item: tally(0), state: tally(72) },
                next: null,
              }
            : { items: [], next: null },
      });
    }),
  );
  show(
    Object.entries(operations).find(([, groups]) =>
      JSON.stringify(groups).includes("reservationOutcomes.read"),
    )![0],
  );
  await choose("reservationOutcomes.read");
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.click(screen.getByRole("button", { name: "取得する" }));
  const results = await screen.findByRole("region", { name: "取得結果" });
  expect(results.textContent).toContain("二つを足さないでください");
  await waitFor(() => {
    for (const details of results.querySelectorAll("details:not([open])")) {
      (details as HTMLDetailsElement).open = true;
      fireEvent(details, new Event("toggle"));
    }
    expect(results.textContent).toContain("読み取りに失敗した72");
  });
  expect(results.textContent).not.toContain("[object Object]");
  const titles = [...results.querySelectorAll("dt")].map((v) => v.textContent);
  // 同じ item でも、照合の「品」と、確かめられなかった「項目」を出し分ける。
  const under = (title: string) =>
    [
      ...[...results.querySelectorAll("dt")]
        .find((v) => v.textContent === title)!
        .nextElementSibling!.querySelectorAll("dt"),
    ].map((v) => v.textContent);
  expect(under("確認できなかった項目")).toEqual([
    "項目",
    "確認できなかった理由",
  ]);
  expect(under("付与・解除と予約・通知の照合")[0]).toBe("品");
  expect(titles).toEqual(
    expect.arrayContaining([
      "確認できなかった項目",
      "確認できなかった理由",
      "付与・解除の有無が不明な、残る予約の内訳",
      "巡回の対象",
      "状態・技能",
      "世界に反映前",
    ]),
  );
  for (const other of [
    "受付に足りない設定",
    "操作の理由",
    "前ページのカーソル",
  ])
    expect(titles).not.toContain(other);
});

// 登場の申請の照合（#1775）。0 SP・記録不足・一部の読み取り失敗・該当なし・照会不能を、画面の文で見分ける。
const zero = {
  draw: "stopped",
  stop: "ITEM_POLICY_REJECTED",
  speech: "present",
  entry: "absent",
  sp: { reported: 0, charged: 0 },
};
test.each<[string, object, string[], string[]]>([
  ["正常な0 SP", { appearance: zero, missing: [] }, ["0"], []],
  [
    "記録不足",
    {
      appearance: {
        ...zero,
        draw: "unknown",
        stop: null,
        sp: { reported: null, charged: 0 },
      },
      missing: [{ item: "appearance.draw", reason: "not-recorded" }],
    },
    ["未設定・未記録"],
    ["unknown", "appearance.draw", "not-recorded"],
  ],
  [
    "世界の記録だけの読み取り失敗",
    {
      appearance: { ...zero, speech: "unavailable", entry: "unavailable" },
      missing: [{ item: "appearance.entry", reason: "read-failed" }],
    },
    ["0"],
    ["stopped", "unavailable", "appearance.entry", "read-failed"],
  ],
  [
    "該当なし",
    {
      status: 404,
      code: "PLAY_REQUEST_NOT_FOUND",
      message: "申請の記録がありません",
    },
    [],
    [],
  ],
  [
    "照会不能",
    { status: 503, code: "READ_FAILED", message: "読み取れませんでした" },
    [],
    [],
  ],
])(
  "登場の申請の照合は、%sを画面で見分けられる",
  async (_name, answer, reported, shown) => {
    const { status, code, message } = answer as {
      status?: number;
      code?: string;
      message?: string;
    };
    const asked: object[] = [];
    server.use(
      http.post("*/api/operations", async ({ request }) => {
        const { command } = (await request.json()) as {
          command: { operation: string };
        };
        if (command.operation !== "playRequests.read")
          return json({ result: { items: [], next: null } });
        asked.push(command);
        return status
          ? json({ code, message }, status)
          : json({ result: { worldId: A, ...answer } });
      }),
    );
    show("jobs");
    await choose("playRequests.read");
    fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
    fireEvent.change(screen.getByLabelText("ID"), { target: { value: A } });
    // 登場の照合は、選んだときだけ求める。
    const wanted =
      screen.getByLabelText<HTMLInputElement>("発言での登場の照合を指定");
    expect(wanted.checked).toBe(false);
    fireEvent.click(wanted);
    fireEvent.click(screen.getByRole("button", { name: "取得する" }));
    await waitFor(() =>
      expect(asked[0]).toEqual({
        operation: "playRequests.read",
        worldId: A,
        id: A,
        appearance: true,
      }),
    );
    if (message) {
      // 5xx は自動で2回読み直してから示す。
      await screen.findByText(message, {}, { timeout: 8000 });
      expect(screen.queryByRole("region", { name: "取得結果" })).toBeNull();
      return;
    }
    const results = await screen.findByRole("region", { name: "取得結果" });
    await waitFor(() => {
      for (const details of results.querySelectorAll("details:not([open])")) {
        (details as HTMLDetailsElement).open = true;
        fireEvent(details, new Event("toggle"));
      }
      const values = (title: string) =>
        [...results.querySelectorAll("dt")]
          .filter((term) => term.textContent === title)
          .map((term) => term.nextElementSibling!.textContent);
      expect(values("応答の消費SP")).toEqual(reported);
      expect(values("計上したSP")).toEqual(["0"]);
      const texts = [...results.querySelectorAll("dd")].map(
        (value) => value.textContent,
      );
      expect(texts).toEqual(expect.arrayContaining(shown));
    });
  },
  10000,
);

test("消費の照合は、指定したときだけ求め、不明を0と見分けられる", async () => {
  const asked: object[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: { operation: string };
      };
      if (command.operation !== "playRequests.read")
        return json({ result: { items: [], next: null } });
      asked.push(command);
      return json({
        result: {
          worldId: A,
          consumption: {
            consumed: null,
            items: [
              { planned: 2, consumed: 0 },
              { planned: 1, consumed: null },
            ],
          },
        },
      });
    }),
  );
  show("jobs");
  await choose("playRequests.read");
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.change(screen.getByLabelText("ID"), { target: { value: A } });
  fireEvent.click(screen.getByLabelText("手当て・置き換えの消費の照合を指定"));
  fireEvent.click(screen.getByRole("button", { name: "取得する" }));
  await waitFor(() =>
    expect(asked[0]).toEqual({
      operation: "playRequests.read",
      worldId: A,
      id: A,
      consumption: true,
    }),
  );
  const results = await screen.findByRole("region", { name: "取得結果" });
  await waitFor(() => {
    for (const details of results.querySelectorAll("details:not([open])")) {
      (details as HTMLDetailsElement).open = true;
      fireEvent(details, new Event("toggle"));
    }
    const values = (title: string) =>
      [...results.querySelectorAll("dt")]
        .filter((term) => term.textContent === title)
        .map((term) => term.nextElementSibling!.textContent);
    expect(values("確定した消費数の合計（nullは不明か対象外）")).toEqual([
      "未設定・未記録",
    ]);
    expect(values("消費予定")).toEqual(["2", "1"]);
    expect(values("確定した消費数（nullは不明）")).toEqual([
      "0",
      "未設定・未記録",
    ]);
  });
});

const B = "22222222-2222-4222-8222-222222222222";
test.each<[string, string, string, number, boolean]>([
  ["playRequests.read", "PLAY_REQUEST_NOT_FOUND", A, 404, true],
  ["playActivity.read", "ACTOR_NOT_FOUND", A, 404, true],
  ["reportTrades.read", "REPORT_TRADE_NOT_FOUND", A, 404, true],
  // 別の操作、別の理由、権限の喪失、別の主体は、開き直しを求める。
  ["worlds.disableActorRespawn", "ACTOR_NOT_FOUND", A, 404, false],
  ["worlds.grantDailySp", "ACTOR_NOT_FOUND", A, 404, false],
  ["playRequests.read", "ACTOR_NOT_FOUND", A, 404, false],
  ["playRequests.read", "WORLD_NOT_FOUND", A, 404, false],
  ["playRequests.read", "ADMIN_REQUIRED", A, 403, false],
  ["playRequests.read", "PLAY_REQUEST_NOT_FOUND", B, 404, false],
  ["playRequests.read", "AUTH_REQUIRED", A, 401, false],
])(
  "照会の該当なしだけがログイン状態を保つ（%s、%s、主体 %s、%i）",
  async (operation, code, subject, status, kept) => {
    server.use(
      http.post("*/api/operations", () =>
        HttpResponse.json(
          { code, message: "架空の理由" },
          { status, headers: { "X-Gestaloka-Subject": subject } },
        ),
      ),
    );
    await openSession();
    const failed = await operate({ operation } as never).catch(
      (error: unknown) => error,
    );
    if (kept) {
      expect(failed).toMatchObject({ status, code, message: "架空の理由" });
      await expect(openSession()).resolves.toBe(A);
    } else expect(failed).toBeInstanceOf(ScopeChanged);
  },
);

test.each([
  ["playRequests.read", "PLAY_REQUEST_NOT_FOUND", "ID"],
  ["playActivity.read", "ACTOR_NOT_FOUND", "操作対象ID"],
])(
  "%s は、該当なしの後に前の結果・コピー・ページ操作を出さず、同じ条件で読み直せる",
  async (operation, code, target) => {
    const missed = [404, code, "架空の該当なし"] as const,
      failed = [503, "READ_FAILED", "架空の読み取り失敗"] as const;
    let answer: string | typeof missed | typeof failed = missed;
    const asked: unknown[] = [];
    server.use(
      http.post("*/api/operations", async ({ request }) => {
        const { command } = (await request.json()) as {
          command: { operation: string };
        };
        if (command.operation !== operation)
          return json({ result: { items: [], next: null } });
        asked.push(command);
        return typeof answer === "string"
          ? json({ result: { worldId: answer, next: "架空の続き" } })
          : json({ code: answer[1], message: answer[2] }, answer[0]);
      }),
    );
    show(
      Object.entries(operations).find(([, groups]) =>
        JSON.stringify(groups).includes(operation),
      )![0],
    );
    await choose(operation);
    for (const name of ["世界ID", target])
      fireEvent.change(screen.getByLabelText(name), { target: { value: A } });
    const again = async (next: typeof answer) => {
      answer = next;
      const before = asked.length;
      fireEvent.click(screen.getByRole("button", { name: "更新する" }));
      await waitFor(() => expect(asked.length).toBeGreaterThan(before));
      expect(asked.at(-1)).toEqual(asked[0]);
    };
    const sees = async (
      message: string | null,
      result: string | null,
      gone: string[] = [],
    ) => {
      await waitFor(
        () => {
          for (const { 2: text } of [missed, failed])
            expect(!!screen.queryByText(text)).toBe(text === message);
          const shown = screen.queryByRole("region", { name: "取得結果" });
          expect(!!shown).toBe(result !== null);
          if (result) expect(shown!.textContent).toContain(result);
          for (const id of gone)
            expect(shown?.textContent ?? "").not.toContain(id);
        },
        { timeout: 8000 },
      );
      for (const name of ["結果をコピー", "先頭を取得", "次のページを取得"])
        expect(!!screen.queryByRole("button", { name })).toBe(result !== null);
    };
    const old = "架空の古い値",
      fresh = "架空の新しい値";
    // 最初から該当なしでも、同じ条件で読み直せる。
    fireEvent.click(screen.getByRole("button", { name: "取得する" }));
    await sees(missed[2], null);
    await again(old);
    await sees(null, old);
    // 成功から直接の失敗では、前の結果を残す。
    await again(failed);
    await sees(failed[2], old);
    await again(missed);
    await sees(missed[2], null);
    await again(failed);
    await sees(failed[2], null);
    await again(fresh);
    await sees(null, fresh, [old]);
  },
  20000,
);

const missing = [{ item: "world", reason: "read-failed" }];
test.each<[string, object, [string, string][], string[]]>([
  [
    "playRequests.read",
    {
      missing,
      request: { state: "completed", judgment: "success" },
      payment: { from: "予約A" },
      reservations: [
        { state: "active", requirements: [{ count: 3, provided: 1 }] },
        { state: "ended" },
        { state: "fulfilled" },
        { state: "released" },
      ],
      checks: [
        { item: "sp", reason: "not-recorded" },
        { item: "payment", reason: "changing" },
        { item: "reservation", basis: "作った予約が残っています" },
      ],
    },
    [
      ["判定の成否", "success"],
      ["支払い元の予約", "予約A"],
      ["判定できない理由", "not-recorded"],
      ["状態", "完了"],
      ["状態", "予約が残っています"],
      ["状態", "終了"],
      ["状態", "fulfilled"],
      ["状態", "released"],
      ["判定できない理由", "changing"],
      ["basis", "作った予約が残っています"],
    ],
    ["予約の要件"],
  ],
  [
    "playOutcomes.read",
    {
      missing,
      totals: { command: { update: 7 } },
      shared: { update: 40 },
      rows: [{ judgment: "succeeded", count: "noMatch", target: "notCounted" }],
    },
    [
      ["update", "7"],
      ["update", "40"],
      ["判定の成否", "succeeded"],
      ["予約の回数への加算", "noMatch"],
      ["判定の対象と加算先の一致", "notCounted"],
    ],
    [],
  ],
  [
    "reservationPatrol.read",
    {
      missing,
      excluded: { condition: 4, requirements: 5 },
      period: { lastFailure: { at: "2026-12-26T00:00:00Z", code: "ECONN" } },
    },
    [
      ["条件待ちの件数", "4"],
      ["要件待ちの件数", "5"],
      ["最後の失敗時刻", "2026-12-26T00:00:00Z"],
      ["最後の失敗コード", "ECONN"],
    ],
    [],
  ],
])(
  "%s の見出しは、同じ項目名の設定画面の見出しと混同しない",
  async (operation, result, values, titles) => {
    server.use(
      http.post("*/api/operations", async ({ request }) => {
        const { command } = (await request.json()) as {
          command: { operation: string };
        };
        return json({
          result:
            command.operation === operation
              ? { worldId: A, ...result }
              : { items: [], next: null },
        });
      }),
    );
    show(
      Object.entries(operations).find(([, groups]) =>
        JSON.stringify(groups).includes(operation),
      )![0],
    );
    await choose(operation);
    fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
    if (operation === "playRequests.read")
      fireEvent.change(screen.getByLabelText("ID"), { target: { value: A } });
    fireEvent.click(screen.getByRole("button", { name: "取得する" }));
    const results = await screen.findByRole("region", { name: "取得結果" });
    const shown = () =>
      [...results.querySelectorAll("dt")].map((term) => [
        term.textContent,
        term.nextElementSibling!.textContent,
      ]);
    await waitFor(() => {
      for (const details of results.querySelectorAll("details:not([open])")) {
        (details as HTMLDetailsElement).open = true;
        fireEvent(details, new Event("toggle"));
      }
      expect(shown()).toEqual(
        expect.arrayContaining([
          ["確認できなかった理由", "read-failed"],
          ...values,
        ]),
      );
    });
    const names = shown().map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining(["確認できなかった項目", ...titles]),
    );
    for (const other of [
      "受付に足りない設定",
      "操作の理由",
      "提案と確定の呼び出し方式",
      "参加条件・動作環境",
      "評価担当の設定",
      "更新提示",
      "開始",
      "保留・拒否の理由コード",
    ])
      expect(names).not.toContain(other);
  },
);

test("人物の記録の照会は、続きを同じ条件で読み、受付・確定・在席・既読の意味を見出しで示す", async () => {
  const commands: { operation: string; query?: Record<string, unknown> }[] = [];
  server.use(
    http.post("*/api/operations", async ({ request }) => {
      const { command } = (await request.json()) as {
        command: (typeof commands)[number];
      };
      if (command.operation !== "playActivity.read")
        return json({ result: { items: [], next: null } });
      commands.push(command);
      return json({
        result: {
          requests: [{ requestId: A, attributed: false, world: "absent" }],
          commitsInPeriod: "not-exhaustive",
          presence: [{ lastSeen: "架空の時刻" }],
          notices: [{ read: true }],
          next: command.query!.after ? null : "続きの位置",
        },
      });
    }),
  );
  show(
    Object.entries(operations).find(([, groups]) =>
      JSON.stringify(groups).includes("playActivity.read"),
    )![0],
  );
  await choose("playActivity.read");
  // 期間は、ミリ秒までに制限しても日時の欄で選べる。
  for (const name of ["開始", "終了"])
    expect(screen.getByLabelText(name).getAttribute("type")).toBe(
      "datetime-local",
    );
  fireEvent.change(screen.getByLabelText("世界ID"), { target: { value: A } });
  fireEvent.change(screen.getByLabelText("操作対象ID"), {
    target: { value: A },
  });
  fireEvent.click(screen.getByRole("button", { name: "取得する" }));
  const results = await screen.findByRole("region", { name: "取得結果" });
  await waitFor(() => {
    for (const details of results.querySelectorAll("details:not([open])")) {
      (details as HTMLDetailsElement).open = true;
      fireEvent(details, new Event("toggle"));
    }
    const titles = [...results.querySelectorAll("dt")].map(
      (term) => term.textContent,
    );
    expect(titles).toEqual(
      expect.arrayContaining([
        "利用者の記録があるか（なしは、サーバーの処理が作った行を含む）",
        "世界の確定記録",
        "期間内の確定（not-exhaustive=すべては示さない）",
        "最後に更新した時刻（解除の時刻とは限らない）",
        "既読の印（通知一覧の応答に載せた）",
      ]),
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: /次/ }));
  await waitFor(() =>
    expect(commands.at(-1)!.query).toEqual({
      ...commands[0]!.query,
      after: "続きの位置",
    }),
  );
});

// jobs.list は自動でも取り直す。
test.each(["playSessions.list", "jobs.list"])(
  "%s は、更新に失敗した間は前回の結果と取得時刻を示してコピーを止め、取り直せれば元に戻る",
  async (operation) => {
    let answer: string | number = "架空の古い値";
    let asked = 0;
    server.use(
      http.post("*/api/operations", async ({ request }) => {
        const { command } = (await request.json()) as {
          command: { operation: string };
        };
        if (command.operation !== operation)
          return json({ result: { items: [], next: null } });
        asked++;
        return typeof answer === "string"
          ? json({ result: { items: [{ id: answer }], next: null } })
          : json(
              { code: "READ_FAILED", message: "架空の読み取り失敗" },
              answer,
            );
      }),
    );
    const copied = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copied },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    show(
      Object.entries(operations).find(([, groups]) =>
        JSON.stringify(groups).includes(operation),
      )![0],
    );
    await choose(operation);
    const world = screen.queryByLabelText("世界ID");
    if (world) fireEvent.change(world, { target: { value: A } });
    fireEvent.click(screen.getByRole("button", { name: "取得する" }));
    const again = async (next: typeof answer) => {
      answer = next;
      const before = asked;
      fireEvent.click(screen.getByRole("button", { name: "更新する" }));
      await waitFor(() => expect(asked).toBeGreaterThan(before));
    };
    const sees = (value: string, stale: boolean) =>
      waitFor(
        () => {
          const shown = screen.getByRole("region", { name: "取得結果" });
          expect(shown.textContent).toContain(value);
          expect(shown.querySelector("h2")!.textContent).toBe(
            stale ? "前回の結果" : "取得結果",
          );
          expect(!!screen.queryByText("架空の読み取り失敗")).toBe(stale);
          expect(shown.textContent!.includes("に取得した前回の結果")).toBe(
            stale,
          );
          expect(
            screen.getByRole<HTMLButtonElement>("button", {
              name: "結果をコピー",
            }).disabled,
          ).toBe(stale);
        },
        { timeout: 8000 },
      );
    const time = () =>
      screen
        .getByRole("region", { name: "取得結果" })
        .querySelector("[role=status]")!.textContent;
    const copy = () =>
      fireEvent.click(screen.getByRole("button", { name: "結果をコピー" }));
    await sees("架空の古い値", false);
    const got = Date.now();
    await again(503);
    await sees("架空の古い値", true);
    copy();
    expect(copied).not.toHaveBeenCalled();
    // 時刻は、失敗した更新ではなく、成功した取得の時刻のまま。
    const first = time();
    expect(
      [got, got - 1000, got - 2000].some((at) =>
        first!.includes(new Date(at).toLocaleString()),
      ),
    ).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await again(503);
    await sees("架空の古い値", true);
    expect(time()).toBe(first);
    await again("架空の新しい値");
    await sees("架空の新しい値", false);
    expect(screen.queryByText(/架空の古い値/)).toBeNull();
    copy();
    expect(copied).toHaveBeenCalledOnce();
    expect(copied.mock.calls[0]![0]).toContain("架空の新しい値");
  },
  30000,
);
