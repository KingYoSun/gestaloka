import createFetchClient from "openapi-fetch";
import createQueryClient from "openapi-react-query";
import { z } from "zod";
import { ApiError, BrowserSession } from "@gestaloka/contracts";
import type { paths } from "@gestaloka/contracts/http";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
export class ScopeChanged extends Error {}
type SessionState = { id: string | null; epoch: number; error: string | null };
let session: SessionState = { id: null, epoch: 0, error: null };
let opening: Promise<string> | undefined;
const listeners = new Set<() => void>();
const publish = (value: SessionState) => {
  session = value;
  for (const listener of listeners) listener();
};
export const getSession = () => session;
export const subscribeSession = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export function expireSession() {
  const old = session.id;
  if (old)
    for (const key of Object.keys(localStorage))
      if (key.startsWith(`gestaloka:${old}:pending:`))
        localStorage.removeItem(key);
  opening = undefined;
  publish({
    id: null,
    epoch: session.epoch + 1,
    error: "利用できる状態が変わりました。世界一覧からもう一度開いてください。",
  });
}
export function resetSession() {
  opening = undefined;
  publish({ id: null, epoch: session.epoch + 1, error: null });
}

// 該当なしでも権限は変わっていない照会。ほかの操作の同じコードは、これまでどおり開き直しを求める。
const missedReads: Record<string, string> = {
  "playRequests.read": "PLAY_REQUEST_NOT_FOUND",
  "reportTrades.read": "REPORT_TRADE_NOT_FOUND",
  "playActivity.read": "ACTOR_NOT_FOUND",
};
export const isMissedRead = (
  operation: string,
  error: unknown,
): error is ApiFailure =>
  error instanceof ApiFailure &&
  error.status === 404 &&
  missedReads[operation] === error.code;
// 旧版に照会の経路がないときは、認証より前にルートの404が返る。
const playerLookupRouteMissing = (request: Request, body: unknown) => {
  const { pathname, search } = new URL(request.url);
  return (
    request.method === "GET" &&
    /^\/api\/worlds\/[^/]+\/(companion|npc-base-list|receiving-slots)$/.test(
      pathname,
    ) &&
    z
      .strictObject({
        message: z.literal(`Route GET:${pathname}${search} not found`),
        error: z.literal("Not Found"),
        statusCode: z.literal(404),
      })
      .safeParse(body).success
  );
};
export const api = createFetchClient<paths>({
  baseUrl: globalThis.location?.origin ?? "http://localhost",
  credentials: "same-origin",
  cache: "no-store",
  headers: { "X-Gestaloka-Request": "1" },
  fetch: async (request: Request) => {
    const path = new URL(request.url).pathname;
    const storyRequest =
      /^\/api\/(?:stories(?:\/|$)|worlds\/[^/]+\/stories$)/.test(path);
    const spectateRequest = /^\/api\/worlds\/[^/]+\/spectate$/.test(path);
    const epoch = session.epoch,
      protectedPath = ![
        "/api/health",
        "/api/player-cli/latest",
        "/api/commerce-disclosure",
      ].includes(path);
    // 一般公開の作品は、ログインしていなくても一覧と本文を読める。
    const guestRead =
      request.method === "GET" && /^\/api\/stories(?:\/[^/]+)?$/.test(path);
    if (session.error && protectedPath && !guestRead) throw new ScopeChanged();
    const asked = path === "/api/operations" ? request.clone() : undefined;
    const response = await fetch(request);
    if (epoch !== session.epoch) throw new ScopeChanged();
    const identity = response.headers.get("X-Gestaloka-Subject");
    const body: unknown = response.ok
      ? undefined
      : await response
          .clone()
          .json()
          .catch(() => null);
    const failure = ApiError.safeParse(body).data;
    const missedRead =
      response.status === 404 &&
      !!asked &&
      !!failure &&
      missedReads[
        (
          (await asked.json().catch(() => null)) as {
            command?: { operation?: string };
          } | null
        )?.command?.operation ?? ""
      ] === failure.code;
    if (epoch !== session.epoch) throw new ScopeChanged();
    if (
      protectedPath &&
      session.id &&
      ((response.ok && identity !== session.id) ||
        ([401, 403, 404].includes(response.status) &&
          !(
            response.status === 404 &&
            identity === null &&
            playerLookupRouteMissing(request, body)
          ) &&
          !(
            identity === session.id &&
            (failure?.code === "LEGAL_CONSENT_REQUIRED" ||
              (storyRequest && response.status !== 401) ||
              (response.status === 404 &&
                (spectateRequest ||
                  missedRead ||
                  path.endsWith("/inventory/contents") ||
                  path.includes("/session/requests/"))))
          )))
    ) {
      expireSession();
      throw new ScopeChanged();
    }
    if (!response.ok) {
      throw new ApiFailure(
        response.status,
        failure?.code ?? "HTTP_ERROR",
        failure?.message ?? "通信を確認できませんでした",
      );
    }
    return response;
  },
});
export const $api = createQueryClient(api);

export function openSession() {
  if (session.id) return Promise.resolve(session.id);
  if (opening) return opening;
  const epoch = session.epoch;
  opening = (async () => {
    const data = (await api.GET("/api/session")).data;
    const identity = BrowserSession.parse(data).id;
    if (epoch !== session.epoch) throw new ScopeChanged();
    publish({ id: identity, epoch, error: null });
    return identity;
  })().catch((error: unknown) => {
    if (epoch === session.epoch)
      publish({
        id: null,
        epoch,
        error:
          error instanceof ApiFailure
            ? error.message
            : "接続を確認できませんでした。もう一度お試しください。",
      });
    throw error;
  });
  return opening;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "処理を確認できませんでした";
}
export function pendingKey(world: string, operation: string) {
  return `gestaloka:${session.id}:pending:${world}:${operation}`;
}
