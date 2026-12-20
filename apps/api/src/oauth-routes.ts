import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { IdentityError, type OryIdentity } from "@gestaloka/server/identity";
import { authPage, escapeHtml as escape } from "./auth-page.js";
import type { Operations } from "@gestaloka/server/operations";

type Consent = Parameters<Operations["mcp"]["consent"]>[0];

export async function oauthRoutes(
  app: FastifyInstance,
  identity: OryIdentity,
  adminUrl: string,
  operations?: Operations,
) {
  const hydra = async <T>(
    path: string,
    challenge: string,
    body?: object,
  ): Promise<T> => {
    const url = new URL(
      `admin/oauth2/auth/requests/${path}`,
      `${adminUrl.replace(/\/$/, "")}/`,
    );
    url.searchParams.set(`${path.split("/")[0]}_challenge`, challenge);
    const response = await fetch(url, {
      method: body ? "PUT" : "GET",
      ...(body
        ? {
            body: JSON.stringify(body),
            headers: { "content-type": "application/json" },
          }
        : {}),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw new IdentityError(response.status < 500 ? 401 : 503);
    return (await response.json()) as T;
  };
  app.get<{ Querystring: { login_challenge?: string } }>(
    "/auth/oauth/login",
    async (request, reply) => {
      const challenge = request.query.login_challenge;
      if (!challenge) throw new IdentityError(401);
      await hydra("login", challenge);
      let session;
      try {
        session = await identity.session(request.headers.cookie);
      } catch (error) {
        if (!(error instanceof IdentityError) || error.status !== 401)
          throw error;
        const url = new URL(
          "self-service/login/browser",
          `${identity.publicUrl.replace(/\/$/, "")}/`,
        );
        url.searchParams.set(
          "return_to",
          `${request.protocol}://${request.headers.host}/auth/oauth/login?login_challenge=${encodeURIComponent(challenge)}`,
        );
        return reply.redirect(url.toString());
      }
      const accepted = await hydra<{ redirect_to: string }>(
        "login/accept",
        challenge,
        {
          subject: session.userId,
          identity_provider_session_id: session.sessionId,
          remember: false,
        },
      );
      return reply.redirect(accepted.redirect_to);
    },
  );
  const consent = async (cookie: string | undefined, challenge: string) => {
    const session = await identity.session(cookie);
    const data = await hydra<Consent>("consent", challenge);
    if (data.subject !== session.userId) throw new IdentityError(401);
    if (!data.requested_scope.includes("mcp.connect")) return { data };
    if (!operations) throw new IdentityError(401);
    return { data, configuration: await operations.mcp.consent(data) };
  };
  app.get<{ Querystring: { consent_challenge?: string } }>(
    "/auth/oauth/consent",
    async (request, reply) => {
      const challenge = request.query.consent_challenge;
      if (!challenge) throw new IdentityError(401);
      const { data, configuration } = await consent(
        request.headers.cookie,
        challenge,
      );
      const additional = configuration?.requestAllScopes
        ? ["offline_access", ...configuration.scopes]
        : ["offline_access"];
      if (
        configuration &&
        additional.some((scope) => !data.requested_scope.includes(scope))
      ) {
        const scopes = new Set([...data.requested_scope, ...additional]);
        const authorization = new URL(data.request_url);
        authorization.searchParams.delete("login_verifier");
        authorization.searchParams.delete("consent_verifier");
        authorization.searchParams.set("scope", [...scopes].join(" "));
        return reply.redirect(authorization.href);
      }
      const allow =
        configuration && data.requested_scope.includes("offline_access")
          ? '<p>継続利用を許可すると、アクセストークンの期限が切れた後も、このアプリは再ログインなしで同じ範囲の操作を続けられます。</p><button name="decision" value="continue">継続利用を許可</button><button name="decision" value="accept">今回のみ</button>'
          : '<button name="decision" value="accept">許可する</button>';
      const targets = configuration?.worldIds;
      const csrf = randomBytes(32).toString("hex");
      reply.setCookie("gestaloka_consent", csrf, {
        path: "/auth/oauth/consent",
        httpOnly: true,
        secure: request.protocol === "https",
        sameSite: "strict",
        maxAge: 600,
      });
      return authPage(
        reply,
        "アクセスの許可",
        `<p>${escape(data.client.client_name ?? data.client.client_id)}</p><p>要求する権限: ${escape(data.requested_scope.join(", "))}</p>${targets === undefined ? "" : `<p>対象の世界: ${targets === null ? "すべての世界" : targets.length ? escape(targets.join(", ")) : "なし"}</p>`}<form method="post"><input type="hidden" name="challenge" value="${escape(challenge)}"><input type="hidden" name="csrf" value="${csrf}">${allow}<button name="decision" value="reject">拒否する</button></form>`,
      );
    },
  );
  app.post<{ Body: { challenge?: string; csrf?: string; decision?: string } }>(
    "/auth/oauth/consent",
    async (request, reply) => {
      const { challenge, csrf, decision } = request.body;
      const saved = request.cookies.gestaloka_consent;
      if (
        !challenge ||
        !csrf ||
        !saved ||
        Buffer.byteLength(csrf) !== Buffer.byteLength(saved) ||
        !timingSafeEqual(Buffer.from(csrf), Buffer.from(saved)) ||
        !["accept", "continue", "reject"].includes(decision ?? "")
      )
        throw new IdentityError(401);
      const { data, configuration } = await consent(
        request.headers.cookie,
        challenge,
      );
      if (configuration && decision === "accept")
        data.requested_scope = data.requested_scope.filter(
          (scope) => scope !== "offline_access",
        );
      const accept = decision !== "reject";
      const result = await hydra<{ redirect_to: string }>(
        `consent/${accept ? "accept" : "reject"}`,
        challenge,
        accept
          ? {
              grant_scope: data.requested_scope,
              grant_access_token_audience: data.requested_scope.includes(
                "mcp.connect",
              )
                ? [operations!.mcp.resource]
                : data.requested_access_token_audience,
              ...(data.requested_scope.includes("mcp.connect")
                ? {
                    session: {
                      access_token: {
                        gestaloka_grant: await operations!.mcp.approve(
                          data,
                          challenge,
                        ),
                      },
                    },
                  }
                : {}),
              remember: false,
            }
          : {
              error: "access_denied",
              error_description: "The user declined consent.",
            },
      );
      reply.clearCookie("gestaloka_consent", { path: "/auth/oauth/consent" });
      // A new navigation lets the OAuth client follow its own redirects while
      // the consent form itself can only submit to this origin.
      const next = result.redirect_to;
      reply.header("Refresh", `0; url=${next}`);
      return authPage(
        reply,
        "アクセス許可の手続き完了",
        `<p><a href="${escape(next)}">クライアントへ戻る</a></p>`,
      );
    },
  );
  app.get<{ Querystring: { logout_challenge?: string } }>(
    "/auth/oauth/logout",
    async (request, reply) => {
      const challenge = request.query.logout_challenge;
      if (!challenge) throw new IdentityError(401);
      const session = await identity.session(request.headers.cookie);
      const logout = await hydra<{ subject: string }>("logout", challenge);
      if (logout.subject !== session.userId) throw new IdentityError(401);
      const result = await hydra<{ redirect_to: string }>(
        "logout/accept",
        challenge,
        {},
      );
      return reply.redirect(result.redirect_to);
    },
  );
}
