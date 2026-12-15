import { test, expect, type BrowserContext, type Page } from "@playwright/test";

const id = "G-TEST123",
  story = "10000000-0000-4000-8000-0000000000aa",
  secret = "SECRET";
/** 実物のタグが読み取れる値（URL・題名・参照元・クリック・入力・離脱）を、すべて送ろうとする代役。実物と同じく、js より前の set だけを設定に使い、イベントはためてから送る。ページが閉じる間に送った分はGA4に数えられないので、捨てる。 */
const stub = `
  const commands = [...window.dataLayer];
  const config = Object.assign(
    { page_location: location.href, page_title: document.title, page_referrer: document.referrer },
    ...commands.slice(0, commands.findIndex((c) => c[0] === "js")).filter((c) => c[0] === "set").map((c) => c[1]),
  );
  const send = (name, extra = "") => {
    if (window["ga-disable-${id}"]) return;
    navigator.sendBeacon("https://www.google-analytics.com/g/collect?" + new URLSearchParams({
      en: name, dl: config.page_location, dt: config.page_title, dr: config.page_referrer,
      real: location.href + document.title + document.referrer + extra,
    }), document.body?.innerText);
  };
  if (config.send_page_view !== false) send("page_view");
  document.cookie = "_ga=GA1.1.1.1; path=/";
  document.cookie = "_ga_TEST123=GS1; path=/";
  const batch = [];
  const flush = () => batch.splice(0).forEach((name) => send(name));
  const handle = (c) => { if (c[0] === "event") { batch.push(c[1]); setTimeout(flush, 1000); } };
  [...window.dataLayer].forEach(handle);
  window.dataLayer.push = (c) => { Array.prototype.push.call(window.dataLayer, c); handle(c); };
  addEventListener("click", (e) => send("click", e.target.outerHTML), true);
  addEventListener("input", (e) => send("form", e.target.value), true);
  addEventListener("popstate", () => send("page_view"));
  addEventListener("pagehide", (e) => { if (!e.isTrusted) flush(); send("user_engagement"); });
`;
async function site(
  context: BrowserContext,
  { analyticsId = id, blocked = false } = {},
) {
  const sent: string[] = [],
    external: string[] = [];
  await context.route(
    (url) => url.hostname !== "127.0.0.1",
    async (route) => {
      const request = route.request();
      external.push(request.url());
      if (blocked) return route.abort();
      if (request.url().startsWith("https://www.googletagmanager.com/"))
        return route.fulfill({
          contentType: "text/javascript",
          body: `{${stub}}`,
        });
      sent.push(
        request.url() +
          (request.postData() ?? "") +
          JSON.stringify(request.headers()),
      );
      return route.fulfill({ status: 204 });
    },
  );
  await context.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/commerce-disclosure")
      return route.fulfill({ json: { disclosure: {}, analyticsId } });
    if (url.pathname === `/api/stories/${story}`) {
      const number = Number(url.searchParams.get("episode") ?? 1);
      return route.fulfill({
        json: {
          story: {
            id: story,
            worldId: story,
            worldTitle: secret,
            title: secret + "作品",
            author: secret,
            public: true,
          },
          episode: {
            number,
            title: secret,
            body: secret + "本文",
            publishedAt: "2026-12-01T00:00:00.000Z",
          },
          previousEpisode: number > 1 ? number - 1 : null,
          nextEpisode: number < 3 ? number + 1 : null,
          episodes: [],
          next: null,
        },
      });
    }
    return route.fulfill({ status: 401, json: {} });
  });
  await context.route("**/auth/**", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<h1>案内</h1>",
    }),
  );
  return {
    external,
    sent,
    /** 離脱時の自動送信を除いた、計測の種類。 */
    events: () =>
      sent
        .map((url) => /[?&]en=(\w+)/.exec(url)![1])
        .filter((name) => name !== "user_engagement"),
  };
}
const read = async (page: Page, episode = 1) => {
  await page.goto(`/stories/${story}?episode=${episode}&token=${secret}`);
  await expect(
    page.getByRole("heading", { name: `第${episode}話` }),
  ).toBeVisible();
};
const notice = (page: Page) =>
  page.getByRole("complementary", { name: "アクセス解析の許可" });
const settings = (page: Page) =>
  page.getByRole("button", { name: "アクセス解析の設定" });
const cookies = async (context: BrowserContext) =>
  (await context.cookies()).filter(({ name }) => name.startsWith("_ga"));

test("測定IDがなければ案内を出さず、外部と通信しない", async ({
  page,
  context,
}) => {
  const { external } = await site(context, { analyticsId: "" });
  await read(page);
  await expect(page.getByText("特定商取引法に基づく表記")).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(settings(page)).toHaveCount(0);
  expect(external).toEqual([]);
});

test("選ぶ前と拒否した後は、同じ画面を読めてGoogleと通信しない", async ({
  page,
  context,
}) => {
  const { external } = await site(context);
  await read(page);
  await expect(notice(page).getByRole("link")).toHaveAttribute(
    "href",
    "/auth/privacy",
  );
  await page.getByRole("link", { name: "次の話" }).click();
  await expect(page.getByRole("heading", { name: "第2話" })).toBeVisible();
  await notice(page).getByRole("button", { name: "拒否する" }).click();
  await expect(notice(page)).toHaveCount(0);
  await read(page, 3);
  await expect(settings(page)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  expect(external).toEqual([]);
  expect(await cookies(context)).toEqual([]);
});

test("許可した後の表示だけを1回ずつ数え、URLや本文を送らず、撤回すると別のタブでも止まる", async ({
  page,
  context,
}) => {
  const { sent, events, external } = await site(context);
  await read(page);
  await notice(page).getByRole("button", { name: "許可する" }).click();
  await expect.poll(() => cookies(context)).toHaveLength(2);
  // 許可する前に開いた話は、後から送らない。タグが自分で数える page_view も出ない。
  expect(events()).toEqual([]);

  await page.getByRole("link", { name: "次の話" }).click();
  await expect.poll(events).toEqual(["story_read"]);
  await page.getByRole("link", { name: "次の話" }).click();
  const twice = ["story_read", "story_read", "story_continue_read"];
  await expect.poll(events).toEqual(twice);
  // 目次の操作、入力、テーマの変更では増えない。
  await page
    .getByRole("combobox", { name: "目次の並び順" })
    .selectOption("newest");
  await page.getByRole("button", { name: "一覧に適用" }).click();
  await expect(page).toHaveURL(/sort=newest/);
  await page.getByRole("button", { name: /モードに切り替える/ }).click();
  await page.getByRole("link", { name: "前の話" }).click();
  await expect(page.getByRole("heading", { name: "第2話" })).toBeVisible();
  // 読み返しは続きに数えない。
  await expect.poll(events).toEqual([...twice, "story_read"]);
  // 背面で開いた話は、前面に出たときに数える。
  const visibility = (value: string) =>
    page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: state,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await visibility("hidden");
  await page.getByRole("link", { name: "次の話" }).click();
  await expect(page.getByRole("heading", { name: "第3話" })).toBeVisible();
  expect(events()).toHaveLength(4);
  await visibility("visible");
  await expect.poll(events).toHaveLength(5);

  const other = await context.newPage();
  await read(other, 3);
  await expect.poll(events).toHaveLength(6);
  await expect(notice(other)).toHaveCount(0);
  expect(JSON.stringify(sent)).not.toContain(secret);
  expect(JSON.stringify(sent)).not.toContain(story);
  expect(JSON.stringify(sent)).not.toContain("stories");

  // 送信できる状態のタブが残っていても、撤回で両方が止まる。
  const before = external.length;
  await settings(page).click();
  await expect(notice(page)).toBeFocused();
  await expect(notice(page)).toContainText("現在は許可しています");
  await notice(page).getByRole("button", { name: "拒否する" }).click();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(other.locator("iframe")).toHaveCount(0);
  expect(await cookies(context)).toEqual([]);
  expect(
    await page.evaluate(() => localStorage.getItem("gestaloka-analytics")),
  ).toBe(JSON.stringify({ id, allowed: false }));
  for (const tab of [page, other]) await read(tab, 1);
  expect(external).toHaveLength(before);
});

test("料金案内へのリンクを数え、移った先の画面ではタグを動かさない", async ({
  page,
  context,
}) => {
  const { events, external } = await site(context);
  await read(page);
  await notice(page).getByRole("button", { name: "許可する" }).click();
  await expect.poll(() => cookies(context)).toHaveLength(2);
  await page.getByText("特定商取引法に基づく表記").click();
  await expect(page.getByRole("heading", { name: "案内" })).toBeVisible();
  await expect.poll(events).toEqual(["pricing_view"]);
  const before = external.length;
  await page.goto("/auth/privacy");
  expect(external).toHaveLength(before);
});

test("タグが読み込めないときも、選択を保存できないときも、画面をそのまま使える", async ({
  page,
  context,
}) => {
  await site(context, { blocked: true });
  await read(page);
  await notice(page).getByRole("button", { name: "許可する" }).click();
  await page.getByRole("link", { name: "次の話" }).click();
  await expect(page.getByRole("heading", { name: "第2話" })).toBeVisible();

  await page.evaluate(() => localStorage.clear());
  await read(page);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error("保存できません");
    };
  });
  await notice(page).getByRole("button", { name: "許可する" }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
});
