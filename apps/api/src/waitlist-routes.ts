import type { FastifyInstance } from "fastify";
import type { Operations } from "@gestaloka/server/operations";
import { z } from "zod";
import { authPage, escapeHtml as escape } from "./auth-page.js";

export function waitlistRoutes(app: FastifyInstance, operations: Operations) {
  app.get<{ Querystring: { world?: string } }>(
    "/auth/waitlist",
    { schema: { hide: true } },
    async (request, reply) => {
      const world = z.uuid().optional().safeParse(request.query.world);
      const worlds = world.success
        ? await operations.waitlists(world.data)
        : [];
      if (!worlds.length)
        return authPage(
          reply.code(404),
          "招待待ちの登録",
          "<p>現在、招待待ちの登録は受け付けていません。</p>",
        );
      return authPage(
        reply,
        "招待待ちの登録",
        `<p>招待コードをお持ちでない方は、運営者のGoogleフォームで次の招待を待つ登録ができます。招待コードをお持ちの方は、<a href="/auth/registration?invitation=">招待コードで登録</a>してください。</p>
<h2>登録の前に</h2><ul>
<li>リンクを開くと、外部サービスのGoogleフォームへ移動します。入力した内容はGoogleのサービスに保存され、運営者が確認します。招待コードやアカウントの情報は、Googleへ渡しません。</li>
<li>メールアドレスは、招待の連絡、重複の確認、登録の取消しに使います。</li>
<li>登録しても、招待の時期や参加は保証されません。</li>
<li>登録を取り消すときは、登録したメールアドレスを添えて<a href="/auth/privacy#contact">運営者の問い合わせ窓口</a>へご連絡ください。</li>
<li>情報の取扱いは<a href="/auth/privacy">プライバシーポリシー</a>、保存期間はフォームの説明をご確認ください。</li></ul>
${worlds
  .map(
    ({ title, description, accepting, url }) =>
      `<section><h2>${escape(title)}</h2><p>${escape(description).replaceAll("\n", "<br>")}</p><p>${accepting ? "招待コードをお持ちの方は参加できます。" : "現在、新しい参加は受け付けていません。"}</p><p><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">招待待ちに登録（Googleフォーム）</a></p></section>`,
  )
  .join("")}`,
      );
    },
  );
}
