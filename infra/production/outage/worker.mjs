export default {
  async fetch(request, env) {
    if (
      request.method !== "GET" ||
      !request.headers.get("accept")?.includes("text/html") ||
      new URL(request.url).pathname.startsWith("/api/")
    )
      return fetch(request);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const { signal } = controller;
      const [response, healthy] = await Promise.all([
        fetch(request, { signal }),
        apiAvailable(env.HEALTH_URL, signal),
      ]);
      if (healthy && response.status < 500) return response;
    } catch {
      // トンネル切断など、HTTP応答が届かない場合も同じ案内を返す。
    } finally {
      clearTimeout(timer);
    }
    controller.abort();
    return notice(env);
  },
};

async function apiAvailable(url, signal) {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    redirect: "manual",
    cf: { cacheTtlByStatus: { "100-599": -1 } },
  });
  if (response.status !== 200) return false;
  const health = await response.json();
  return health?.service === "gestaloka" && health.status === "ok";
}

function notice(env) {
  const portal = env.STRIPE_PORTAL_URL;
  return new Response(
    `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>接続障害のお知らせ — GESTALOKA</title>
<style>
  body { margin: 0; color: #0b2034; background: #f2eadf; font: 100%/1.8 "Hiragino Sans", Meiryo, sans-serif }
  main { max-width: 38rem; margin: 12vh auto; padding: 0 1.25rem }
  h1 { font: bold 1.6rem/1.5 serif; border-top: 1px solid #c6922e; padding-top: 1rem }
  a { color: inherit; text-underline-offset: .2em }
</style>
<main>
  GESTALOKA
  <h1>ゲームサーバーに接続できません</h1>
  <p>しばらくしてからこのページを再読み込みしてください。復旧すると元の画面を開けます。</p>
  <p><a href="">もう一度接続する</a></p>
  ${
    /^https:\/\/billing\.stripe\.com\/p\/login\/[\w-]+$/.test(portal)
      ? `<h2>月額プランの解約</h2>
  <p>ゲームの復旧を待たずに<a href="${portal}">Stripeの契約管理画面</a>で解約できます。決済時のメールアドレスでログインしてください。</p>
  <p>解約すると自動更新の契約はすぐに終了し、取り消せません。Stripeに利用終了と表示されても、ゲームでは支払い済みの期間が終わるまで有料枠を使えます。再加入はその後にお申し込みください。</p>`
      : ""
  }
  <p>Stripeの障害で解約できない場合のみ、メールで解約をお申し出ください。</p>
  <h2><a href="${env.SUPPORT_URL}">お問い合わせ</a></h2>
  <p>STORIESの作品やゲームの紹介に関する権利侵害・個人情報の申出も、ゲームにログインせずにお送りいただけます。</p>
</main>
</html>`,
    {
      status: 503,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
