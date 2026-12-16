import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { CommerceDisclosure, type Operation } from "@gestaloka/contracts";
import { WorldAccess } from "@gestaloka/server/access";
import { Billing, spAllowance } from "@gestaloka/server/billing";
import { recordLegalConsent } from "@gestaloka/server/legal";
import type { z } from "zod";
import { createApp } from "../../apps/api/src/app.js";
import { fixtureAuth } from "../support/auth.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import { fixtureRuntime } from "../support/provider.js";

const isolated = isolatedDatabases(),
  db = isolated.databases.postgres,
  webhookSecret = "whsec_test";
let access: WorldAccess,
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  app: Awaited<ReturnType<typeof createApp>>,
  disclosure: z.infer<typeof CommerceDisclosure>;

/** Stripeの代わり。契約の現在の状態と、作成した価格・申込み・設定だけを持つ。 */
const prices: Record<string, unknown>[] = [],
  portals: Record<string, unknown>[] = [],
  features = new Map<string, URLSearchParams>(),
  sent: { path: string; form: URLSearchParams }[] = [];
let priceFailure = false;
const sessions = new Map<string, string>([["cs_other", "open"]]);
let completing: string | undefined;
let contract: Record<string, unknown> | undefined, payable: () => void;
const otherUnits: Record<string, unknown>[] = [];
const stripeRequests: string[] = [];
function stripeUrl(input: Parameters<typeof fetch>[0], options?: RequestInit) {
  const url = new URL(String(input));
  expect(url.hostname).toBe("api.stripe.com");
  stripeRequests.push(
    decodeURIComponent(
      [
        url.href,
        options?.body,
        JSON.stringify([...new Headers(options?.headers)]),
      ].join("\n"),
    ),
  );
  return url;
}
const stripe: typeof fetch = async (input, options) => {
  const url = stripeUrl(input, options),
    form = new URLSearchParams(String(options?.body ?? "")),
    path = `${options?.method} ${url.pathname.slice(4)}`;
  sent.push({ path, form });
  const list = (data: unknown[]) => Response.json({ object: "list", data });
  if (path === "GET prices")
    return priceFailure
      ? Response.json({ error: { message: "unavailable" } }, { status: 400 })
      : list(prices);
  if (path === "POST prices") {
    const price = {
      id: `price_${prices.length}`,
      product: `prod_${prices.length}`,
      currency: form.get("currency"),
      tax_behavior: form.get("tax_behavior"),
      unit_amount: Number(form.get("unit_amount")),
      recurring: { interval: "month", interval_count: 1 },
      lookup_key: form.get("lookup_key"),
      metadata: {
        dailySp: form.get("metadata[dailySp]"),
        playersPerUnit: form.get("metadata[playersPerUnit]"),
      },
    };
    prices.push(price);
    return Response.json(price);
  }
  if (path === "POST customers")
    return Response.json({ id: `cus_${form.get("metadata[userId]")}` });
  if (path === "GET subscriptions")
    return list(
      contract && contract.customer === url.searchParams.get("customer")
        ? [contract, ...otherUnits]
        : [],
    );
  if (path === "GET checkout/sessions")
    return list([...sessions].map(([id, status]) => ({ id, status })));
  if (path === "POST checkout/sessions") {
    const id = `cs_${sessions.size}`;
    sessions.set(id, "open");
    return Response.json({ id, url: "https://checkout.stripe.com/c/test" });
  }
  if (path.includes("checkout/sessions/")) {
    const id = path.split("/")[2]!;
    if (id === completing && path.endsWith("/expire")) {
      sessions.set(id, "complete");
      return Response.json(
        { error: { message: "already completed" } },
        { status: 400 },
      );
    }
    if (path.endsWith("/expire")) sessions.set(id, "expired");
    return Response.json({ id, status: sessions.get(id) });
  }
  if (path === "GET billing_portal/configurations") return list(portals);
  if (path === "POST billing_portal/configurations") {
    const id = `bpc_${portals.length}`;
    const enabled = (name: string) =>
      form.get(`features[${name}][enabled]`) === "true";
    if (enabled("subscription_update") && !enabled("payment_method_update"))
      return Response.json(
        { error: { message: "プラン変更には支払方法変更の有効化が必要です" } },
        { status: 400 },
      );
    const config = {
      id,
      metadata: { gestaloka: form.get("metadata[gestaloka]") },
      features: {
        invoice_history: { enabled: enabled("invoice_history") },
        payment_method_update: { enabled: enabled("payment_method_update") },
        subscription_update: { enabled: enabled("subscription_update") },
        subscription_cancel: {
          enabled: enabled("subscription_cancel"),
          mode: form.get("features[subscription_cancel][mode]"),
          proration_behavior: form.get(
            "features[subscription_cancel][proration_behavior]",
          ),
        },
      },
    };
    portals.push(config);
    features.set(id, form);
    return Response.json(config);
  }
  if (path === "POST billing_portal/sessions")
    return Response.json({ url: "https://billing.stripe.com/p/test" });
  if (path.endsWith("/pay")) payable();
  return Response.json({});
};

beforeAll(async () => {
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
  process.env.STRIPE_WEBHOOK_SECRET = webhookSecret;
  disclosure = CommerceDisclosure.parse(
    JSON.parse(
      await readFile("examples/commerce-disclosure/individual.json", "utf8"),
    ),
  );
  await isolated.setup();
  const { runtime } = await fixtureRuntime(
    `billing-${randomUUID()}`,
    undefined,
    isolated.databases,
  );
  auth = await fixtureAuth(db, undefined, undefined, stripe);
  access = new WorldAccess(runtime);
  await access.setup();
  app = await createApp(access, auth.identity, undefined, auth.operations);
}, 60000);
afterAll(async () => {
  vi.unstubAllEnvs();
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  await app.close();
  await isolated.databases.queue.stop();
  await isolated.close();
}, 60000);

test("対象の世界だけで、支払いを確認した契約の枠が使え、受付を止めても契約は残る", async () => {
  const admin = await auth.person(),
    player = await auth.person("user"),
    outsider = await auth.person("user");
  const run = (input: z.infer<typeof Operation>, actor = admin.id) =>
    auth.operations.execute(actor, randomUUID(), input);
  const create = async () =>
    (
      await access.create(admin.id, {
        requestId: randomUUID(),
        budgetUsd: 10,
        prompt: "課金の検証世界",
      })
    ).id;
  const [billed, free] = [await create(), await create()];
  await db.query(
    `UPDATE world_construction SET daily_sp_limit=CASE WHEN id=$1 THEN 50 ELSE 70 END,
      published=true, public_title=CASE WHEN id=$1 THEN '北の町' ELSE '南の町' END,
      daily_sp_reset=CASE WHEN id=$1 THEN time '08:15' ELSE time '17:45' END`,
    [billed],
  );
  const join = async (user: string, world: string) => {
    const actor = randomUUID();
    await db.query(
      "INSERT INTO world_subject(id,user_id) VALUES($1,$1) ON CONFLICT DO NOTHING",
      [user],
    );
    await db.query(
      "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
      [user, world, actor],
    );
    return actor;
  };
  const sp = (world: string, actor: string) =>
    access.botPlay.dailySp(world, actor);
  const actor = await join(player.id, billed),
    elsewhere = await join(player.id, free),
    npc = await join(player.id, billed);
  await db.query(
    "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,'server',$3,$4)",
    [billed, npc, player.id, randomUUID()],
  );
  const read = () => run({ operation: "billing.read" });
  const put = async (acceptingPlans: boolean, billedWorldIds: string[]) =>
    run({
      operation: "billing.put",
      acceptingPlans,
      billedWorldIds,
      expectedVersion: (await read()).version as number,
      reason: "受付を変更",
    });
  const publish = async (disclosed: boolean) =>
    run({
      operation: "commerceDisclosure.publish",
      disclosed,
      expectedVersion: (await run({ operation: "commerceDisclosure.read" }))
        .version as number,
      reason: "公開を変更",
    });
  const page = (cookie = player.cookie) =>
    app.inject({ url: "/auth/plan", headers: { cookie } });
  const token = async (who: typeof player) =>
    (await page(who.cookie)).body.match(/name="csrf" value="([^"]+)"/)?.[1] ??
    "";
  const confirmation = (body: string) =>
    body.match(/name="confirm" value="(\d+)"/)?.[1] ?? "0";
  const submit = async (form: Record<string, string>, who = player) => {
    return app.inject({
      method: "POST",
      url: "/auth/plan",
      headers: {
        cookie: who.cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: new URLSearchParams({
        csrf: await token(who),
        ...(who === player && form.plan ? { player: actor } : {}),
        ...(form.plan || form.portal === "change"
          ? { confirm: confirmation((await page(who.cookie)).body) }
          : {}),
        ...form,
      }).toString(),
    });
  };

  // 対象の世界がなければ、世界の設定のまま動く。
  const policy = async () => (await app.inject({ url: "/auth/privacy" })).body;
  expect(await policy()).not.toContain("有料プラン（Stripe）");
  expect((await sp(billed, actor)).limit).toBe(50);
  expect((await page()).body).toContain("受け付けていません");
  await expect(put(false, [billed])).rejects.toMatchObject({
    code: "BILLING_NOT_READY",
  });
  await run({
    operation: "commerceDisclosure.put",
    configuration: disclosure,
    expectedVersion: 1,
    reason: "表記を準備",
  });
  await expect(put(true, [billed])).rejects.toMatchObject({
    message: expect.stringContaining("特商法表記の公開"),
  });
  const disabled = new Billing(db, stripe, {});
  expect((await disabled.setting()).missing).toContain(
    "Stripeの鍵（STRIPE_SECRET_KEYとSTRIPE_WEBHOOK_SECRET）",
  );
  const links = async () =>
    (await app.inject("/api/commerce-disclosure")).json();
  vi.stubEnv("SUPPORT_URL", "");
  expect(await links()).not.toHaveProperty("supportUrl");
  // GA4は、測定IDの形をした値を設定したときだけ使う。
  for (const [value, used] of [
    ["", false],
    ["UA-1234", false],
    ["G-TEST123", true],
  ] as const) {
    vi.stubEnv("GA_MEASUREMENT_ID", value);
    expect((await links()).analyticsId).toBe(used ? value : undefined);
    expect((await policy()).includes("Google アナリティクス 4）: 許可")).toBe(
      used,
    );
  }
  vi.stubEnv("GA_MEASUREMENT_ID", "");
  const supportUrl = "https://support.example.test/";
  vi.stubEnv("SUPPORT_URL", supportUrl);
  expect(await links()).toMatchObject({ disclosure: null, supportUrl });
  await publish(true);
  expect(await links()).toMatchObject({ supportUrl });
  expect((await app.inject({ url: "/auth/error" })).body).toContain(supportUrl);
  const expectSupport = (body: string) => {
    expect(body).toContain(`href="${supportUrl}"`);
    expect(body).toContain(`href="mailto:${disclosure.email}"`);
    expect(body).not.toContain("今申し込んだ場合の見込み");
    expect(body).not.toContain(disclosure.cancellation);
    expect(body).not.toContain(disclosure.refunds);
  };
  expectSupport((await page()).body);
  const { resetsAt } = await sp(billed, actor);
  const playText = "港で虹色の貝殻を拾う";
  await db.query(
    "INSERT INTO bot_request(id,actor_id,world_id,hash,sp_user,sp_reset,sp_amount,result) VALUES($1,$2,$3,'spent',$4,$5,4,$6)",
    [randomUUID(), actor, billed, player.id, resetsAt, { text: playText }],
  );
  expect((await sp(billed, actor)).remaining).toBe(46);
  expect(stripeRequests).toHaveLength(0);
  await put(true, [billed]);
  expect(await policy()).toContain(
    "有料プラン（Stripe）: 新しい申込みを受け付けています",
  );
  expect(await sp(billed, actor)).toMatchObject({ limit: 5, remaining: 1 });
  expect((await sp(billed, npc)).limit).toBe(50);
  expect((await sp(free, elsewhere)).limit).toBe(70);

  const terms = (await app.inject({ url: "/auth/commerce" })).body;
  expect(terms).not.toContain(supportUrl);
  expect(terms).toContain(disclosure.cancellation);
  expect(terms).toContain(disclosure.refunds);
  expect(terms).toContain("北の町のSPは毎日08:15（日本時間）");
  expect(terms).not.toContain("17:45");
  expect(terms).toContain("当日すでに使ったSPを差し引きます");
  expect(terms).toContain("翌日に繰り越せません");

  const second = await join(player.id, billed);
  const boundary = "2030-01-02T08:15:00+09:00";
  const spend = (who: string, world: string, amount: number) =>
    db.query(
      "INSERT INTO bot_request(id,actor_id,world_id,hash,sp_user,sp_reset,sp_amount) VALUES(gen_random_uuid(),$1,$2,'spent',$3,$4,$5)",
      [who, world, player.id, boundary, amount],
    );
  await spend(npc, billed, 10);
  await spend(elsewhere, free, 10);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date("2030-01-02T08:14:59+09:00"));
    for (const [used, left] of [
      [0, 20],
      [4, 16],
      [20, 0],
      [21, 0],
    ] as const) {
      const body = (await page()).body;
      const offer = body.split("<form")[0]!;
      expect(offer).toContain("2030年1月2日 8:14時点");
      expect(offer).toContain(
        `北の町<br>当日使用済み ${used} SP ／ 1日の上限 20 SP`,
      );
      expect(offer).toContain(
        left ? `残り ${left} SP` : "<strong>次の更新まで残り 0 SP</strong>",
      );
      expect(offer).toContain("次回のSP更新は2030年1月2日 8:15");
      expect(offer).not.toContain("南の町");
      if (used === 0) await spend(actor, billed, 4);
      if (used === 4) await spend(second, billed, 16);
      if (used === 20) {
        await spend(second, billed, 1);
        expect(
          (
            await submit({
              plan: "gestaloka_700yen_20sp",
              csrf: body.match(/name="csrf" value="([^"]+)"/)![1]!,
            })
          ).statusCode,
        ).toBe(303);
      }
    }
    vi.setSystemTime(new Date(boundary));
    const next = (await page()).body;
    expect(next).toContain("当日使用済み 0 SP");
    expect(next).toContain("次回のSP更新は2030年1月3日 8:15");
  } finally {
    vi.useRealTimers();
  }

  // 申込みの前に条件を示し、参加している人だけがStripeへ進める。
  const shown = (await page()).body;
  expect(shown).toContain(`href="${supportUrl}"`);
  expect(shown).toContain(`href="mailto:${disclosure.email}"`);
  expect(shown).toContain("無料参加（1日5 SP）");
  const plan = { plan: "gestaloka_700yen_20sp" };
  const beforeDisabled = stripeRequests.length;
  await expect(
    disabled.paidSession(
      player.id,
      plan.plan,
      "https://game.invalid/auth/plan",
      (await disabled.setting()).version,
    ),
  ).rejects.toMatchObject({ code: "BILLING_NOT_CONFIGURED" });
  expect(stripeRequests).toHaveLength(beforeDisabled);
  expect(shown).toContain("法定代理人");
  expect(shown).not.toContain("募集期限");
  expect((await submit({ ...plan, confirm: "" })).statusCode).toBe(400);
  // プレイを許可したBotも、本人のログインなしでは申し込めない。
  const secret = randomBytes(32).toString("hex");
  const device = await access.devices.begin(randomUUID(), billed, secret);
  await access.devices.approve(player.id, device.userCode, { actorId: actor });
  const bot = await app.inject({
    method: "POST",
    url: "/auth/plan",
    headers: { authorization: `Bearer ${secret}` },
    payload: {
      ...plan,
      confirm: confirmation(shown),
      csrf: await token(player),
    },
  });
  expect(bot.statusCode).toBe(401);
  expect((await submit(plan, outsider)).statusCode).toBe(403);
  expect((await submit({ ...plan, csrf: "x" })).statusCode).toBe(403);
  await db.query(
    "UPDATE app_legal_consent SET version='previous' WHERE user_id=$1",
    [player.id],
  );
  const unread = await submit(plan);
  expect(unread.statusCode).toBe(403);
  expect(unread.body).toContain('href="/auth/legal"');
  await recordLegalConsent(db, player.id);
  for (const other of [npc, elsewhere, randomUUID()]) {
    expect((await submit({ ...plan, player: other })).statusCode).toBe(409);
  }
  expect((await submit({ ...plan, player_extra: second })).statusCode).toBe(
    409,
  );
  for (const { monthlyPriceYen, paidDailySp } of disclosure.plans) {
    const key = `gestaloka_${monthlyPriceYen}yen_${paidDailySp}sp`,
      amount = `${monthlyPriceYen.toLocaleString("ja-JP")}円（税込）`,
      section = shown.split(`<h2>月額${amount}</h2>`)[1]!.split("</form>")[0];
    for (const text of [
      `1日${paidDailySp} SPを利用できます`,
      `申込み時に${amount}。以後1か月ごとに同額`,
      "申込日の1か月後。解約するまで自動で更新",
      disclosure.paymentMethods,
      `残り ${paidDailySp - 4} SP`,
      "外部Bot",
      "契約の月次更新",
      disclosure.paymentTiming,
      disclosure.serviceStart,
      disclosure.cancellation,
      disclosure.refunds,
      key,
    ])
      expect(section).toContain(text);
    const applied = await submit({ plan: key });
    expect(applied.statusCode).toBe(303);
    expect(applied.headers.location).toContain("checkout.stripe.com");
    const checkout = sent.findLast(
      (s) => s.path === "POST checkout/sessions",
    )!.form;
    expect(checkout.get("customer")).toBe(`cus_${player.id}`);
    expect(new URL(checkout.get("cancel_url")!).pathname).toBe("/auth/plan");
    const message = checkout.get("custom_text[submit][message]");
    for (const term of [
      "1か月ごとに自動で更新",
      amount,
      disclosure.paymentMethods,
      disclosure.paymentTiming,
      disclosure.serviceStart,
      disclosure.cancellation,
      disclosure.refunds,
    ])
      expect(message).toContain(term);
    expect(
      prices.find((p) => p.id === checkout.get("line_items[0][price]")),
    ).toMatchObject({
      lookup_key: key,
      unit_amount: monthlyPriceYen,
      metadata: { dailySp: String(paidDailySp) },
    });
  }
  expect(sessions.get("cs_1")).toBe("expired");
  expect(sessions.get("cs_other")).toBe("open");
  expect((await sp(billed, actor)).limit).toBe(5);

  const save = async (configuration: typeof disclosure) =>
    run({
      operation: "commerceDisclosure.put",
      configuration,
      expectedVersion: (await run({ operation: "commerceDisclosure.read" }))
        .version as number,
      reason: "決済画面の説明を検証",
    });
  const long = {
    ...disclosure,
    cancellation: "解約手続き。".repeat(200),
    offerPeriod: "2030年4月末まで",
  };
  const previousCsrf = await token(player);
  await save(long);
  const before = sent.length;
  expect((await read()).missing).toContainEqual(
    expect.stringMatching(/1,200文字.*決済用の短文/),
  );
  expect((await page()).body).not.toContain('name="plan"');
  expect(
    (
      await submit({
        ...plan,
        csrf: previousCsrf,
        confirm: String((await auth.operations.billing.setting()).version),
      })
    ).statusCode,
  ).toBe(409);
  await expect(put(true, [billed])).rejects.toMatchObject({
    code: "BILLING_NOT_READY",
  });
  const { paymentMethods, paymentTiming, serviceStart, cancellation, refunds } =
    disclosure;
  await save({
    ...long,
    checkoutTerms: {
      paymentMethods,
      paymentTiming,
      serviceStart,
      cancellation,
      refunds,
    },
  });
  expect(
    (await submit({ ...plan, confirm: confirmation(shown) })).statusCode,
  ).toBe(409);
  expect(sent).toHaveLength(before);
  const full = (await page()).body;
  expect(full).toContain(long.cancellation);
  expect(full).toContain(long.offerPeriod);
  expect((await submit(plan)).statusCode).toBe(303);
  const message = sent.at(-1)!.form.get("custom_text[submit][message]")!;
  expect(message.length).toBeLessThanOrEqual(1200);
  for (const term of [cancellation, refunds, long.offerPeriod])
    expect(message).toContain(term);
  expect(
    (
      await db.query(
        "SELECT * FROM billing_confirmation WHERE user_id=$1 ORDER BY confirmed_at DESC LIMIT 1",
        [player.id],
      )
    ).rows[0],
  ).toMatchObject({
    version: Number(confirmation(full)),
    action: plan.plan,
    confirmed_at: expect.any(Date),
  });
  await save(disclosure);

  // 通知は署名を確かめ、中身ではなく現在の契約を読み直す。
  const notify = async (type: string, object = {}, secret = webhookSecret) => {
    const payload = JSON.stringify({
      id: "evt_" + randomUUID(),
      object: "event",
      type,
      data: { object: { customer: `cus_${player.id}`, ...object } },
    });
    const t = Math.floor(Date.now() / 1000);
    return (
      await app.inject({
        method: "POST",
        url: "/api/stripe/webhook",
        headers: {
          "content-type": "application/json",
          "stripe-signature": `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`,
        },
        payload,
      })
    ).statusCode;
  };
  const subscribe = (
    dailySp: number,
    paid: boolean,
    hours = 1,
    more = {},
    periodEnd = Math.floor(Date.now() / 1000) + hours * 3600,
  ) => {
    contract = {
      customer: `cus_${player.id}`,
      status: paid ? "active" : "past_due",
      cancel_at: null,
      ended_at: null,
      latest_invoice: { status: paid ? "paid" : "open" },
      items: {
        data: [
          {
            price: prices.find(
              (p) =>
                (p.metadata as { dailySp: string }).dailySp === String(dailySp),
            ),
            current_period_end: periodEnd,
          },
        ],
      },
      ...more,
    };
  };
  subscribe(20, false);
  expect(await notify("checkout.session.completed")).toBe(204);
  expect((await sp(billed, actor)).limit).toBe(5);
  subscribe(20, true);
  const event = {
    type: "invoice.paid",
    data: { object: { customer: contract!.customer } },
  };
  let pending = 1;
  const monitor = new Billing(db, async (input, options) => {
    if (new URL(String(input)).pathname !== "/v1/events")
      return stripe(input, options);
    stripeUrl(input, options);
    return Response.json({
      object: "list",
      data: [{ ...event, pending_webhooks: pending }],
    });
  });
  const check = () => monitor.checkPayments(100, 200);
  expect(await check()).toEqual({ pending: true, mismatch: true });
  pending = 0;
  expect(await check()).toEqual({ pending: false, mismatch: true });
  expect(await notify("invoice.paid", {}, "whsec_other")).toBe(400);
  expect((await sp(billed, actor)).limit).toBe(5);
  // 加入前のDBに戻ると、通知を再送しても顧客との対応は戻らない。
  await db.query("DELETE FROM billing_member WHERE user_id=$1", [player.id]);
  expect(await notify("invoice.paid")).toBe(204);
  expect(await auth.operations.billing.member(player.id)).toBeUndefined();
  const customer = { id: `cus_${player.id}`, metadata: { userId: player.id } };
  let extra: unknown[] = [];
  const attempts: string[] = [];
  const recovery = new Billing(db, async (input, options) => {
    const url = stripeUrl(input, options);
    attempts.push(String(options?.method));
    expect(options?.method).toBe("GET");
    expect(url.pathname).toBe("/v1/subscriptions");
    expect(url.searchParams.get("status")).toBe("all");
    expect(url.searchParams.get("expand[0]")).toBe("data.customer");
    expect(url.searchParams.get("expand[1]")).toBe("data.latest_invoice");
    if (url.searchParams.has("starting_after")) {
      expect(url.searchParams.get("starting_after")).toBe("sub_current");
      return Response.json({ object: "list", data: extra, has_more: false });
    }
    const subscription = {
      ...contract,
      id: "sub_current",
      customer,
    };
    return Response.json({
      object: "list",
      data: [subscription],
      has_more: extra.length > 0,
    });
  });
  const reconcile = () => recovery.reconcile();
  extra = [
    {
      ...contract,
      customer: { id: "cus_duplicate", metadata: customer.metadata },
    },
    {
      ...contract,
      customer: { id: "cus_missing", metadata: { userId: randomUUID() } },
    },
    { ...contract, customer: { id: "cus_unknown", metadata: {} } },
  ];
  expect(await reconcile()).toEqual({
    applied: 0,
    review: [customer.id, "cus_duplicate", "cus_missing", "cus_unknown"].sort(),
  });
  expect(await auth.operations.billing.member(player.id)).toBeUndefined();
  extra = [];
  await db.query(
    "INSERT INTO billing_member(user_id,customer_id) VALUES($1,$2)",
    [outsider.id, customer.id],
  );
  expect(await reconcile()).toEqual({ applied: 0, review: [customer.id] });
  expect(
    (await auth.operations.billing.member(outsider.id))?.daily_sp,
  ).toBeNull();
  await db.query("DELETE FROM billing_member WHERE user_id=$1", [outsider.id]);
  await db.query(
    "INSERT INTO billing_member(user_id,customer_id) VALUES($1,'cus_existing')",
    [player.id],
  );
  expect(await reconcile()).toEqual({ applied: 0, review: [customer.id] });
  expect((await auth.operations.billing.member(player.id))?.customer_id).toBe(
    "cus_existing",
  );
  await db.query("DELETE FROM billing_member WHERE user_id=$1", [player.id]);
  // 同じ顧客が以前に解約した契約で、新しい契約を上書きしない。
  extra = [{ ...contract, customer, status: "canceled", ended_at: 1 }];
  for (let i = 0; i < 2; i++) {
    expect(await reconcile()).toEqual({ applied: 1, review: [] });
    expect(await sp(billed, actor)).toMatchObject({ limit: 20, remaining: 16 });
  }
  extra = [];
  for (let i = 0; i < 2; i++) expect(await notify("invoice.paid")).toBe(204);
  expect(await check()).toEqual({ pending: false, mismatch: false });
  expect(await sp(billed, actor)).toMatchObject({ limit: 20, remaining: 16 });
  expect((await sp(free, elsewhere)).limit).toBe(70);
  expect((await submit(plan)).statusCode).toBe(409);

  // 変更の差額や更新が未払いの間は、前に支払った条件と期限だけが残る。
  subscribe(60, false, 800);
  await reconcile();
  expect(await sp(billed, actor)).toMatchObject({ limit: 20, remaining: 16 });
  await notify("invoice.payment_failed");
  expect((await sp(billed, actor)).limit).toBe(20);
  const end = (await auth.operations.billing.member(player.id))!.paid_until!;
  expect(end.getTime()).toBeLessThan(Date.now() + 2 * 3600000);
  subscribe(20, true, 720);
  await reconcile();
  expect(
    (await auth.operations.billing.member(player.id))!.paid_until!.getTime(),
  ).toBeGreaterThan(end.getTime());
  for (const { paidDailySp: limit } of disclosure.plans) {
    subscribe(limit, true, 720);
    expect(await notify("invoice.paid")).toBe(204);
    expect(await sp(billed, actor)).toMatchObject({
      limit,
      remaining: limit - 4,
    });
  }
  subscribe(60, true, 720);
  await reconcile();
  expect(await sp(billed, actor)).toMatchObject({ limit: 60, remaining: 56 });
  await db.query(
    "UPDATE billing_member SET paid_until=now()-interval '1 minute'",
  );
  expect(await sp(billed, actor)).toMatchObject({ limit: 5, remaining: 1 });
  subscribe(60, false, 800, {
    latest_invoice: {
      status: "open",
      next_payment_attempt: Date.UTC(2090, 0, 1, 1, 30) / 1000,
    },
  });
  await notify("invoice.payment_failed");
  const failedRenewal = (await page()).body;
  for (const text of [
    "無料枠に戻りました",
    "契約は続いています",
    "2090年1月1日 10:30",
    "再請求",
    "支払方法の変更",
    "即時解約",
    "自動で取り消されません",
  ])
    expect(failedRenewal).toContain(text);
  subscribe(60, false, 800);
  await notify("invoice.updated");
  expect((await page()).body).not.toContain("次回の決済予定");
  // 作成通知が遅れても、解約・回収停止・再試行待ちの請求や別の請求は決済しない。
  const renewal = {
    id: "in_1",
    billing_reason: "subscription_cycle",
    collection_method: "charge_automatically",
    status: "draft",
    auto_advance: true,
  };
  const payments = () => sent.filter(({ path }) => path.endsWith("/pay"));
  for (const state of [
    { status: "canceled" },
    { pause_collection: { behavior: "void" } },
    { latest_invoice: { ...renewal, auto_advance: false } },
    { latest_invoice: { ...renewal, status: "open" } },
    { latest_invoice: { ...renewal, id: "in_new" } },
    { latest_invoice: { ...renewal, billing_reason: "subscription_update" } },
    { latest_invoice: { ...renewal, collection_method: "send_invoice" } },
    { items: { data: [{ price: { ...prices[0], lookup_key: "other" } }] } },
  ]) {
    subscribe(60, true, 800, { latest_invoice: renewal, ...state });
    await notify("invoice.created", renewal);
  }
  expect(payments()).toHaveLength(0);
  expect((await sp(billed, actor)).limit).toBe(5);
  subscribe(60, true, 800, { latest_invoice: renewal });
  payable = () => subscribe(60, true, 800);
  await notify("invoice.created", renewal);
  await notify("invoice.created", renewal);
  expect(payments()).toHaveLength(1);
  expect(await sp(billed, actor)).toMatchObject({ limit: 60, remaining: 56 });

  const restored = (await page()).body;
  expect(restored).toContain("有料枠（1日60 SP）");
  expect(restored).not.toContain("お支払いを確認できていません");

  // 人物を作り直しても、その日に使った分は残る。
  expect((await sp(billed, await join(player.id, billed))).remaining).toBe(56);

  const checkPortal = async (portal: string) => {
    const start = sent.length;
    const managed = await submit({ portal, customer: "cus_other" });
    expect(managed.statusCode).toBe(303);
    expect(managed.headers.location).toContain("billing.stripe.com");
    const calls = sent.slice(start);
    if (portal !== "change")
      expect(calls.some((c) => c.path.includes("prices"))).toBe(false);
    const session = calls.at(-1)!;
    expect(session.path).toBe("POST billing_portal/sessions");
    expect(session.form.get("customer")).toBe(`cus_${player.id}`);
    const config = features.get(session.form.get("configuration")!)!;
    for (const [name, allowed] of Object.entries({
      subscription_cancel: portal === "1",
      subscription_update: portal === "change",
      payment_method_update: portal !== "1",
      invoice_history: portal === "payment",
    }))
      expect(config.get(`features[${name}][enabled]`)).toBe(String(allowed));
    if (portal === "1") {
      expect(config.get("features[subscription_cancel][mode]")).toBe(
        "immediately",
      );
      expect(
        config.get("features[subscription_cancel][proration_behavior]"),
      ).toBe("none");
    }
    return config;
  };
  const manage = async () => {
    await checkPortal("1");
    await checkPortal("payment");
  };
  await manage();
  await checkPortal("change");
  const newcomer = await join(outsider.id, billed);
  expect(
    (await submit({ portal: "1", customer: `cus_${player.id}` }, outsider))
      .statusCode,
  ).toBe(404);
  priceFailure = true;
  expect((await submit({ portal: "change" })).statusCode).toBe(503);
  await manage();
  priceFailure = false;

  // 受付や表記を止めても、既存の契約は残り、確認と解約へ進める。
  expectSupport((await page()).body);
  const portalUrl = "https://billing.stripe.com/p/login/test_example";
  vi.stubEnv("STRIPE_PORTAL_URL", portalUrl);
  vi.spyOn(auth.operations.billing, "portal").mockRejectedValueOnce(
    new Error("Stripe unavailable"),
  );
  const failed = await submit({ portal: "1" });
  expect(failed.statusCode).toBe(503);
  expect(failed.body).toContain(`href="${portalUrl}"`);
  expect(failed.body).toContain("Stripeに利用終了と表示されても");
  expect(failed.body).toContain("Stripeの障害で解約できない場合のみ");
  expectSupport(failed.body);
  await publish(false);
  const hidden = (await page()).body;
  expect(hidden).toContain(supportUrl);
  expect(hidden).toContain("mailto:operator@example.test");
  expect(hidden).not.toContain(disclosure.email);
  expect(hidden).not.toContain(disclosure.cancellation);
  expect((await submit(plan)).statusCode).toBe(409);
  await publish(true);
  expect(
    (await submit({ ...plan, player: newcomer }, outsider)).statusCode,
  ).toBe(303);
  const unit = sent
    .at(-1)!
    .form.get("subscription_data[metadata][gestalokaUnit]");
  completing = [...sessions.keys()].at(-1);
  const open = async () => {
    const user = await auth.person("user");
    const target = await join(user.id, billed);
    expect((await submit({ ...plan, player: target }, user)).statusCode).toBe(
      303,
    );
    return { id: [...sessions.keys()].at(-1)!, user };
  };
  const { id: expiring, user: unpaid } = await open(),
    { id: expired } = await open();
  sessions.set(expired, "expired");
  const csrf = await token(outsider);
  await expect(put(false, [])).rejects.toMatchObject({
    code: "BILLING_WORLD_IN_USE",
  });
  const stop = async (
    expireOpen: boolean,
    expectedVersion: number,
    request = randomUUID(),
  ) =>
    auth.operations.execute(admin.id, request, {
      operation: "billing.stop",
      expireOpen,
      expectedVersion,
      reason: "決済通知を照合",
    });
  const stoppedVersion = (await stop(false, (await read()).version as number))
    .version as number;
  const beforeStop = sent.length;
  expectSupport((await page()).body);
  expectSupport((await page(outsider.cookie)).body);
  expect((await submit({ ...plan, csrf }, outsider)).statusCode).toBe(409);
  expect(sent).toHaveLength(beforeStop);
  await expect(
    run({
      operation: "billing.put",
      expectedVersion: stoppedVersion - 1,
      billedWorldIds: [free],
      acceptingPlans: true,
      reason: "停止前に開いた設定",
    }),
  ).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
  expect(await read()).toMatchObject({
    version: stoppedVersion,
    acceptingPlans: false,
    billedWorldIds: [billed],
  });
  expect(sessions.get(expiring)).toBe("open");
  const request = randomUUID();
  expect(await stop(true, stoppedVersion, request)).toMatchObject({
    checkouts: {
      expiredCheckouts: 1,
      invalidatedCheckouts: 1,
      reviewCheckouts: 1,
    },
  });
  const afterStop = sent.length;
  await stop(true, stoppedVersion, request);
  expect(sent).toHaveLength(afterStop);
  expect(sessions.get("cs_other")).toBe("open");
  const state = async (id: string) =>
    (
      await db.query("SELECT state FROM billing_checkout WHERE session_id=$1", [
        id,
      ])
    ).rows[0].state;
  expect(await state(expired)).toBe("expired");
  expect(await state(expiring)).toBe("invalidated");
  expect(await state(completing!)).toBe("complete");
  expect((await sp(billed, newcomer)).limit).toBe(5);
  expect(await sp(billed, actor)).toMatchObject({ limit: 60, remaining: 56 });
  expect((await read()).contracts).toBe(1);
  const original = contract;
  const customerId = `cus_${outsider.id}`;
  subscribe(20, true, 720, {
    customer: customerId,
    id: "sub_first",
    metadata: { gestalokaUnit: unit },
  });
  for (let i = 0; i < 2; i++)
    expect(await notify("invoice.paid", { customer: customerId })).toBe(204);
  expect(await state(completing!)).toBe("applied");
  expect((await sp(billed, newcomer)).limit).toBe(20);
  const firstPaid = contract!;
  contract = original;
  expect((await page()).body).toContain("1日60 SP");
  const ban = (banned: boolean) =>
    run({
      operation: "users.ban",
      userId: player.id,
      banned,
      reason: "停止中の契約の確認",
    });
  await manage();
  const options = (await page()).body;
  for (const label of ["日割り差額", "次回更新", "退会", "法定代理人"])
    expect(options).toContain(label);
  expect((await submit({ portal: "change", confirm: "" })).statusCode).toBe(
    400,
  );
  const portal = await checkPortal("change");
  await ban(true);
  expect((await submit(plan)).statusCode).toBe(403);
  expect((await submit({ portal: "change" })).statusCode).toBe(403);
  await save(long);
  await manage();
  await save(disclosure);
  await ban(false);
  await db.query(
    "DELETE FROM app_legal_consent WHERE user_id=$1 AND version<>'previous'",
    [player.id],
  );
  const denied = await submit({ portal: "change" });
  expect(denied.statusCode).toBe(403);
  expect(denied.body).toContain(`href="${portalUrl}"`);
  expect(denied.body).toContain("Stripeの障害で解約できない場合のみ");
  expect(denied.body).toContain('href="/auth/legal"');
  await manage();
  await recordLegalConsent(db, player.id);
  expect(portal.get("features[subscription_update][proration_behavior]")).toBe(
    "always_invoice",
  );
  expect(
    portal.get(
      "features[subscription_update][schedule_at_period_end][conditions][0][type]",
    ),
  ).toBe("decreasing_item_amount");

  // 以前に予約した解約でも、未払いの更新で期限を延ばさない。
  subscribe(60, true, 800, {
    cancel_at: Math.floor(Date.now() / 1000) + 800 * 3600,
  });
  await reconcile();
  expect(
    (await auth.operations.billing.member(player.id))!.ends_at,
  ).not.toBeNull();
  expect((await sp(billed, actor)).limit).toBe(60);
  await notify("customer.subscription.updated");
  expect((await page()).body).toContain("に解約します");
  expect((await sp(billed, actor)).limit).toBe(60);
  await db.query(
    "UPDATE billing_member SET paid_until=now()-interval '1 minute' WHERE user_id=$1",
    [player.id],
  );
  subscribe(60, false, 800, {
    cancel_at: Math.floor(Date.now() / 1000) + 3600,
  });
  await notify("invoice.payment_failed");
  const ending = (await page()).body;
  expect(ending).toContain("無料枠に戻りました");
  expect(ending).toContain("に解約します");
  expect(ending).toContain("再請求");
  expect(ending).not.toContain("契約は終了しました");
  subscribe(60, false, 800, { status: "canceled" });
  await notify("customer.subscription.deleted");
  expect((await page()).body).toContain("契約は終了しました");
  expect((await sp(billed, actor)).limit).toBe(5);

  // 追加分は最初の口と同じ請求日にそろえ、同一人物には別プランも重ねない。
  await put(true, [billed]);
  expect((await page(outsider.cookie)).body).toContain(
    "新たに適用できるプレイヤーがいません",
  );
  const next = await join(outsider.id, billed),
    third = await join(outsider.id, billed);
  expect(
    (await submit({ ...plan, player: newcomer }, outsider)).statusCode,
  ).toBe(409);
  expect((await submit({ ...plan, player: actor }, outsider)).statusCode).toBe(
    409,
  );
  otherUnits.push(firstPaid);
  const [firstUnit] = await auth.operations.billing.units(outsider.id);
  for (const [target, limit, key] of [
    [next, 20, plan.plan],
    [third, 40, "gestaloka_1500yen_40sp"],
  ] as const) {
    expect(
      (await submit({ plan: key, player: target }, outsider)).statusCode,
    ).toBe(303);
    const form = sent.at(-1)!.form;
    expect(form.get("subscription_data[billing_cycle_anchor]")).toBe(
      String(firstUnit!.paid_until!.getTime() / 1000),
    );
    expect(form.get("subscription_data[proration_behavior]")).toBe(
      "create_prorations",
    );
    expect(form.get("custom_text[submit][message]")).toContain("日割り");
    const id = form.get("subscription_data[metadata][gestalokaUnit]");
    subscribe(
      limit,
      true,
      720,
      {
        customer: customerId,
        id: "sub_" + id,
        metadata: { gestalokaUnit: id },
      },
      Number(form.get("subscription_data[billing_cycle_anchor]")),
    );
    expect(await notify("invoice.paid", { customer: customerId })).toBe(204);
    expect((await sp(billed, target)).limit).toBe(limit);
    otherUnits.push(contract!);
  }
  expect(await auth.operations.billing.units(outsider.id)).toHaveLength(3);
  expect(
    (await submit({ portal: "change", unit: unit! }, outsider)).statusCode,
  ).toBe(303);
  expect(
    sent.at(-1)!.form.get("flow_data[subscription_update][subscription]"),
  ).toBe("sub_first");
  const recoveredUnits = new Billing(db, async (input, options) => {
    expect(stripeUrl(input, options).pathname).toBe("/v1/subscriptions");
    return Response.json({
      object: "list",
      has_more: false,
      data: otherUnits.map((entry) => ({
        ...entry,
        customer: { id: customerId, metadata: { userId: outsider.id } },
      })),
    });
  });
  await db.query("UPDATE billing_checkout SET daily_sp=NULL WHERE user_id=$1", [
    outsider.id,
  ]);
  expect(await recoveredUnits.reconcile()).toEqual({ applied: 1, review: [] });
  expect((await sp(billed, next)).limit).toBe(20);
  expect((await sp(billed, third)).limit).toBe(40);
  expect(
    (await submit({ assign: unit!, player: next }, outsider)).statusCode,
  ).toBe(409);
  const destination = await create(),
    newTarget = await join(outsider.id, destination);
  await put(true, [billed, destination]);
  await put(true, [billed]);
  await put(true, [billed, destination]);
  expect(
    (await submit({ assign: unit!, player: newTarget }, outsider)).statusCode,
  ).toBe(303);
  await expect(put(true, [billed])).rejects.toMatchObject({
    code: "BILLING_WORLD_IN_USE",
  });
  expect(
    (await submit({ ...plan, player: newTarget }, outsider)).statusCode,
  ).toBe(409);
  const change = (await auth.operations.billing.units(outsider.id)).find(
    (u) => u.id === unit,
  )!.switch_at!;
  for (const [when, from, to] of [
    [new Date(+change - 1), 20, 5],
    [change, 5, 20],
  ] as const) {
    expect((await spAllowance(db, billed, newcomer, when))?.limit).toBe(from);
    expect((await spAllowance(db, destination, newTarget, when))?.limit).toBe(
      to,
    );
  }
  otherUnits.length = 0;
  // 1口で2人に適用する設定でも、重複や他の口の対象は拒否する。
  const pair = { ...disclosure.plans[0]!, playersPerUnit: 2 };
  await save({ ...disclosure, plans: [pair] });
  const a = await join(outsider.id, billed),
    b = await join(outsider.id, billed);
  const two = { plan: plan.plan + "_2players", player_a: a };
  expect((await submit({ ...two, player_b: a }, outsider)).statusCode).toBe(
    409,
  );
  expect((await submit({ ...two, player_b: third }, outsider)).statusCode).toBe(
    409,
  );
  expect((await submit({ ...two, player_b: b }, outsider)).statusCode).toBe(
    303,
  );
  const pairId = sent
    .at(-1)!
    .form.get("subscription_data[metadata][gestalokaUnit]");
  expect(
    (await submit({ assign: unit!, player: b }, outsider)).statusCode,
  ).toBe(409);
  subscribe(20, true, 720, {
    id: "sub_pair",
    customer: customerId,
    metadata: { gestalokaUnit: pairId },
    items: {
      data: [
        {
          price: prices.find((p) => p.lookup_key === two.plan),
          current_period_end: Math.floor(
            firstUnit!.paid_until!.getTime() / 1000,
          ),
        },
      ],
    },
  });
  expect(await notify("invoice.paid", { customer: customerId })).toBe(204);
  for (const target of [a, b])
    expect((await sp(billed, target)).limit).toBe(20);
  await save(disclosure);
  // 即時解約後も満了まで同じ枠を使う。古い申込画面からも二重に申し込めない。
  subscribe(60, true, 800);
  expect((await sp(billed, newcomer)).limit).toBe(20);
  expect((await sp(free, elsewhere)).limit).toBe(70);
  await notify("invoice.paid");
  const until = (await auth.operations.billing.member(player.id))!.paid_until!;
  const oldForm = {
    csrf: await token(player),
    confirm: confirmation((await page()).body),
  };
  contract = {
    ...contract,
    status: "canceled",
    ended_at: Math.floor(Date.now() / 1000),
  };
  await notify("customer.subscription.deleted");
  await notify("invoice.paid");
  expect((await auth.operations.billing.member(player.id))!.paid_until).toEqual(
    until,
  );
  expect((await submit({ ...plan, ...oldForm })).statusCode).toBe(409);
  const stopped = (await page()).body;
  expect(stopped).toContain("自動更新は停止");
  expect(stopped).toContain("1日60 SP");
  expect(stopped).not.toContain('name="portal"');
  expect(stopped).not.toContain('name="plan"');
  expect((await submit({ portal: "change", ...oldForm })).statusCode).toBe(404);
  expect(await sp(billed, actor)).toMatchObject({ limit: 60, remaining: 56 });

  // 復旧時もStripeの支払い済み期間を使う。
  await db.query("DELETE FROM billing_member WHERE user_id=$1", [player.id]);
  expect((await submit({ ...plan, ...oldForm })).statusCode).toBe(409);
  await reconcile();
  expect((await auth.operations.billing.member(player.id))!.paid_until).toEqual(
    until,
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(new Date(+until - 1));
    expect((await sp(billed, actor)).limit).toBe(60);
    vi.setSystemTime(until);
    expect((await sp(billed, actor)).limit).toBe(5);
    expect((await page()).body).toContain('name="plan"');
    expect((await submit(plan)).statusCode).toBe(303);
  } finally {
    vi.useRealTimers();
  }

  // 退会の画面で契約の終わりを知らせ、確定で契約と顧客の記録を消す。
  subscribe(20, true);
  await notify("invoice.paid");
  const withdrawal = await createApp(
    undefined,
    auth.identity,
    undefined,
    auth.operations,
  );
  vi.spyOn(auth.operations.backups, "call").mockResolvedValue({
    receipt: randomUUID(),
    confirmed_at: new Date().toISOString(),
    retention_days: 7,
  });
  const leave = async (cookie: string) => {
    const form = await withdrawal.inject({
      url: "/auth/withdraw",
      headers: { cookie },
    });
    const result = await withdrawal.inject({
      method: "POST",
      url: "/auth/withdraw",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        csrf: form.body.match(/name="csrf" value="([^"]+)"/)![1]!,
        confirm: "yes",
      }).toString(),
    });
    expect(result.body).toContain("退会を受け付けました");
    return form.body;
  };
  expect(await leave(unpaid.cookie)).not.toContain("有料プランの契約");
  expect(await leave(player.cookie)).toContain("残りの期間の返金はありません");
  expect(sent.at(-1)!.path).toBe(`DELETE customers/cus_${player.id}`);
  expect(
    sent
      .find(({ path }) => path === "POST customers")
      ?.form.get("metadata[userId]"),
  ).toBe(player.id);
  expect(await auth.operations.billing.member(player.id)).toBeUndefined();
  // 退会台帳を再適用したDBには利用者行が残るが、同意と課金の記録はない。
  await db.query("DELETE FROM app_legal_consent WHERE user_id=$1", [player.id]);
  await db.query("UPDATE app_user SET banned=true WHERE id=$1", [player.id]);
  expect(await reconcile()).toEqual({ applied: 0, review: [customer.id] });
  expect(await auth.operations.billing.member(player.id)).toBeUndefined();
  expect(new Set(attempts)).toEqual(new Set(["GET"]));
  const traffic = stripeRequests.join("\n");
  for (const value of [actor, billed, "北の町", "課金の検証世界", playText])
    expect(traffic).not.toContain(value);
  await withdrawal.close();
}, 60000);
