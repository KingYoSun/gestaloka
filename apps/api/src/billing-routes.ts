import type { FastifyInstance, FastifyRequest } from "fastify";
import { Signer } from "@fastify/cookie";
import { IdentityError, type OryIdentity } from "@gestaloka/server/identity";
import { requireMember, type Operations } from "@gestaloka/server/operations";
import { AccessError } from "@gestaloka/server/access";
import { contractEnded, dailySpUsage } from "@gestaloka/server/billing";
import {
  legalContact,
  legalContactUrl,
  publishedDisclosure,
  requireLegalConsent,
  serviceStartText,
} from "@gestaloka/server/legal";
import { authPage, escapeHtml as html, supportLink } from "./auth-page.js";

const stripeForms =
  "'self' https://checkout.stripe.com https://billing.stripe.com";
const at = (date: Date) =>
  date.toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "long",
    timeStyle: "short",
  });
const back = '<p><a href="/auth/plan">利用プランに戻る</a></p>';

const cancellationNote =
  "<p>解約すると自動更新の契約はすぐに終了し、取り消せません。Stripeに利用終了と表示されても、ゲームでは支払い済みの期間が終わるまで有料枠を使えます。再加入はその後にお申し込みください。アカウントを退会すると有料枠もすぐに終了し、残りの期間の返金はありません。</p>";

function support(email?: string) {
  const contact = email ?? legalContact;
  const url = email ? "mailto:" + email : legalContactUrl;
  return (
    supportLink() +
    (contact
      ? `<p>請求・返金などのご相談 ${url ? `<a href="${html(url)}">${html(contact)}</a>` : html(contact)}</p>`
      : "")
  );
}

/** 有料プランの申込みと契約の確認。決済とカードの入力はStripeの画面で行う。 */
export function billingRoutes(
  app: FastifyInstance,
  identity: OryIdentity,
  { billing, pool, tokenSecret }: Operations,
) {
  const signer = new Signer(tokenSecret);
  const page = (request: FastifyRequest) =>
    `${request.protocol}://${request.host}/auth/plan`;
  app.get("/auth/plan", { schema: { hide: true } }, async (request, reply) => {
    let owner;
    try {
      owner = await identity.session(request.headers.cookie);
    } catch (error) {
      if (error instanceof IdentityError && error.status === 401)
        return reply.redirect(
          "/auth/login?return_to=" + encodeURIComponent(page(request)),
        );
      throw error;
    }
    const { open, configuration, world_ids, version, disclosed } =
      await billing.setting();
    const member = await billing.member(owner.userId);
    const worlds = (
      await pool.query<{ id: string; title: string }>(
        "SELECT id, coalesce(nullif(public_title,''),id::text) AS title FROM world_construction WHERE id=ANY($1::uuid[]) ORDER BY public_title",
        [world_ids],
      )
    ).rows;
    const now = new Date();
    const form = (name: string, value: string, label: string) =>
      `<form method="post"><input type="hidden" name="csrf" value="${html(signer.sign("plan:" + owner.sessionId))}">${name === "portal" && value !== "change" ? "" : `<label><input type="checkbox" name="confirm" value="${version}" required>料金の支払いに同意します。未成年の場合は法定代理人の同意を得ています。</label>`}<button name="${name}" value="${html(value)}">${label}</button></form>`;
    const paid = member?.paid_until && member.paid_until > now;
    const contracted = !contractEnded(member?.status ?? null);
    const unpaid = contracted && member?.status !== "active";
    const retry =
      unpaid && member?.customer_id
        ? await billing.nextAttempt(member.customer_id).catch(() => undefined)
        : undefined;
    const status =
      (paid
        ? `<p>有料枠（1日${member.daily_sp} SP）です。支払い済みの期間は${at(member.paid_until!)}までです。</p>`
        : configuration && world_ids.length
          ? `<p>無料参加（1日${configuration.freeDailySp} SP）です。</p>`
          : "") +
      (contracted
        ? (unpaid
            ? `<p>お支払いを確認できていません。${!paid && member?.paid_until ? "支払い済みの期間が終わり、無料枠に戻りました。" : ""}契約は続いています。${retry ? "次回の決済予定は" + at(retry) + "（日本時間）です。" : ""}</p>`
            : "") +
          (member!.ends_at
            ? `<p>${at(member!.ends_at)}に解約します。次回の更新はありません。</p>`
            : "<p>次回の自動更新を止めるには、更新時刻より前に解約してください。</p>") +
          cancellationNote +
          "<p>解約しても発行済みの未払いの請求は自動で取り消されません。</p>" +
          form("portal", "1", "Stripeで契約の確認・即時解約") +
          "<p>支払方法を変更したときなどに、未払い分が再請求される場合があります。</p>" +
          form("portal", "payment", "Stripeで請求履歴の確認・支払方法の変更")
        : member?.status === "canceled"
          ? "<p>契約は終了しました。自動更新は停止しています。</p>" +
            (paid
              ? "<p>支払い済みの期間が終わるまで有料枠を使えます。再加入はその期間が終わってからです。</p>"
              : "")
          : "");
    const plans =
      open && configuration && !contracted && !paid
        ? billing.plans(configuration)
        : [];
    const usage = plans.length
      ? await Promise.all(
          worlds.map(async ({ id, title }) => ({
            title,
            ...(await dailySpUsage(pool, id, { userId: owner.userId }, now)),
          })),
        )
      : [];
    const preview = (limit: number) =>
      `<p>今申し込んだ場合の見込み（${at(now)}時点、日本時間）</p>` +
      usage
        .map(({ title, used, resetsAt }) => {
          const remaining = Math.max(0, limit - used);
          return `<p>${html(title)}<br>当日使用済み ${used} SP ／ 1日の上限 ${limit} SP<br>${remaining ? `残り ${remaining} SP` : "<strong>次の更新まで残り 0 SP</strong>"}<br>次回のSP更新は${at(new Date(resetsAt))}（日本時間）です。</p>`;
        })
        .join("") +
      "<p>SPは予約されません。申込中に外部BotなどがSPを使ったり、日次更新を迎えたりすると、残量は変わります。</p>";
    const offers =
      (contracted ? disclosed : open) && configuration
        ? `<p><a href="/auth/commerce">特定商取引法に基づく表記</a></p>` +
          (contracted
            ? `<h2>プランの変更</h2><p>上位プランは残り期間の日割り差額をお支払いいただいた直後から、下位プランは次回更新から適用します。当日に使ったSPは引き継ぎます。</p><p>変更先をStripeで選び、差額と次回の請求額を確認してから確定してください。確定前なら利用プランに戻れます。</p>
          <ul>${configuration.plans.map((p) => `<li>1日${p.paidDailySp} SP 月額${p.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）</li>`).join("")}</ul>${form("portal", "change", "Stripeでプラン・支払方法の変更")}`
            : "<p>Stripeで支払いを確定する前に、この画面に戻ってプランを選び直せます。</p>" +
              plans
                .map(
                  (plan) =>
                    `<h2>月額${plan.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）</h2><dl class="commerce">${Object.entries(
                      {
                        内容: `${configuration.serviceName}の有料プラン。1日${plan.paidDailySp} SPを利用できます。`,
                        請求額: `申込み時に${plan.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）。以後1か月ごとに同額`,
                        契約の月次更新:
                          "申込日の1か月後。解約するまで自動で更新します。",
                        支払い方法: configuration.paymentMethods,
                        支払い時期: configuration.paymentTiming,
                        利用開始: serviceStartText(configuration.serviceStart),
                        解約: configuration.cancellation,
                        返金: configuration.refunds,
                        ...(configuration.offerPeriod
                          ? { "募集期限・販売数量": configuration.offerPeriod }
                          : {}),
                      },
                    )
                      .map(([k, v]) => `<dt>${k}</dt><dd>${html(v)}</dd>`)
                      .join(
                        "",
                      )}</dl>${preview(plan.paidDailySp)}${form("plan", plan.key, "Stripeで申込内容を確認する")}`,
                )
                .join(""))
        : contracted
          ? ""
          : "<p>有料プランの新しい申込みは受け付けていません。</p>";
    return authPage(
      reply,
      "利用プラン",
      (worlds.length
        ? `<p>対象の世界: ${worlds.map((w) => html(w.title)).join("、")}</p>`
        : "") +
        status +
        (paid && !contracted ? "" : offers) +
        "<p>申込みや変更の結果は、決済の確認後にこの画面へ反映します。</p>" +
        support(disclosed ? configuration?.email : undefined),
      stripeForms,
    );
  });
  app.post<{
    Body: { csrf?: string; plan?: string; portal?: string; confirm?: string };
  }>("/auth/plan", { schema: { hide: true } }, async (request, reply) => {
    const { csrf, plan, portal, confirm } = request.body;
    const key = plan || (portal === "change" ? "change" : undefined);
    try {
      const owner = await identity.session(request.headers.cookie);
      if (!csrf || signer.unsign(csrf).value !== "plan:" + owner.sessionId)
        throw new AccessError(403, "INVALID_CSRF", "本人確認が必要です");
      // 利用を停止された人や、最新の規約に未同意の人も、契約の確認と解約はできる。
      if (key) {
        await requireMember(pool, owner.userId);
        await requireLegalConsent(pool, owner.userId);
        if (!confirm)
          throw new AccessError(
            400,
            "PAYMENT_CONFIRMATION_REQUIRED",
            "料金の支払いと未成年の方の同意について確認してください",
          );
      } else if (portal !== "1" && portal !== "payment") {
        throw new AccessError(400, "INPUT_INVALID", "手続きを選んでください");
      }
      return await reply.redirect(
        key
          ? await billing.paidSession(
              owner.userId,
              key,
              page(request),
              Number(confirm),
            )
          : await billing.portal(
              owner.userId,
              page(request),
              portal === "payment" ? "payment" : "manage",
            ),
        303,
      );
    } catch (error) {
      if (plan && !(error instanceof AccessError)) throw error;
      const message =
        error instanceof AccessError
          ? html(error.message)
          : "契約管理画面を開けませんでした。";
      const loginUrl = process.env.STRIPE_PORTAL_URL?.trim();
      const alternative =
        !plan && loginUrl?.startsWith("https://billing.stripe.com/p/login/")
          ? `<p><a href="${html(loginUrl)}">Stripeに直接ログインして契約を確認・解約する</a>（決済時のメールアドレスを使用）</p>` +
            cancellationNote
          : "";
      return authPage(
        reply.code(
          error instanceof AccessError || error instanceof IdentityError
            ? error.status
            : 503,
        ),
        "手続きを進められませんでした",
        `<p>${message}</p>${error instanceof AccessError && error.code === "LEGAL_CONSENT_REQUIRED" ? '<p><a href="/auth/legal">利用規約とプライバシーポリシーを確認する</a></p>' : ""}` +
          alternative +
          (!plan
            ? "<p>Stripeの障害で解約できない場合のみ、お問い合わせから解約をお申し出ください。</p>"
            : "") +
          back +
          support((await publishedDisclosure(pool))?.email),
      );
    }
  });
  void app.register((scope, _options, done) => {
    // 署名は受信した本文そのものに付く。
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer" },
      (_request, body, parsed) => parsed(null, body),
    );
    scope.post<{ Body: Buffer }>(
      "/api/stripe/webhook",
      { schema: { hide: true } },
      async (request, reply) => {
        await billing.receive(
          request.body,
          String(request.headers["stripe-signature"] ?? ""),
        );
        return reply.code(204).send();
      },
    );
    done();
  });
}
