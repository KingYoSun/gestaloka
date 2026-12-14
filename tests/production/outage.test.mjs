import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../infra/production/outage/worker.mjs";

const env = {
  STRIPE_PORTAL_URL: "https://billing.stripe.com/p/login/test_example",
  SUPPORT_URL: "https://support.example.com/",
  HEALTH_URL: "https://api.example.com/api/health",
};
const page = new Request("https://play.example.com/game", {
  headers: { accept: "text/html" },
});

test("ゲームに接続できない間だけ、元のURLで問い合わせ先のあるお知らせを返す", async (t) => {
  const ok = () => Response.json({ service: "gestaloka", status: "ok" });
  const game = () => new Response("game");
  const offline = () => Promise.reject(new TypeError("fetch failed"));
  const fetch = t.mock.method(globalThis, "fetch");
  for (const [screen, api] of [
    [offline, ok],
    [() => new Response("tunnel error", { status: 530 }), ok],
    [game, offline],
    [game, () => new Response(null, { status: 503 })],
    [game, () => Response.json({ status: "ok" })],
  ]) {
    fetch.mock.mockImplementation(async (input) =>
      input === page ? screen() : api(),
    );
    const response = await worker.fetch(page, env);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.ok(body.includes(`href="${env.STRIPE_PORTAL_URL}"`));
    assert.ok(body.includes(`href="${env.SUPPORT_URL}">お問い合わせ</a>`));
    assert.match(
      body,
      /STORIESの作品やゲームの紹介に関する権利侵害・個人情報の申出/,
    );
    assert.match(body, /支払い済みの期間が終わるまで有料枠を使えます/);
    assert.match(body, /Stripeの障害で解約できない場合のみ/);
  }
  fetch.mock.mockImplementation(async (input) =>
    input === page ? game() : ok(),
  );
  assert.equal(await (await worker.fetch(page, env)).text(), "game");
  assert.equal(fetch.mock.calls.at(-1).arguments[0], env.HEALTH_URL);
});

test("契約者ごとのセッションURLはお知らせに載せない", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 503 }),
  );
  for (const STRIPE_PORTAL_URL of [
    "",
    "https://billing.stripe.com/p/session/example",
  ]) {
    const response = await worker.fetch(page, { ...env, STRIPE_PORTAL_URL });
    assert.doesNotMatch(await response.text(), /billing\.stripe\.com/);
  }
});

test("APIが応答しなければ10秒で案内に切り替える", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", (input, { signal }) =>
    input === page
      ? new Response("game")
      : new Promise((_, reject) => signal.addEventListener("abort", reject)),
  );
  const pending = worker.fetch(page, env);
  t.mock.timers.tick(10_000);
  assert.equal((await pending).status, 503);
});

test("素材とAPIの失敗はお知らせに差し替えない", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("error", { status: 502 }),
  );
  for (const request of [
    new Request("https://play.example.com/assets/app.js"),
    new Request("https://play.example.com/api/health", {
      headers: page.headers,
    }),
  ]) {
    assert.equal((await worker.fetch(request, env)).status, 502);
  }
});
