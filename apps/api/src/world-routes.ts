import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { micromark } from "micromark";
import cookie from "@fastify/cookie";
import { requireLegalConsent } from "@gestaloka/server/legal";
import { accessMessage } from "./legal-routes.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import {
  ApiError,
  PlayError,
  describeBlockingStates,
  PlayerPlayCommand,
  ChooseCommand,
  PlaySelection,
  EvidenceEdit,
  BookQuery,
  BookPage,
  ExperienceQuery,
  EvidenceOption,
  SelectionPreview,
  requiredTemplate,
  PlayQuote,
  PlayResponse,
  PlayRequestResult,
  PlacePeoplePage,
  CompanionDetails,
  ReceivingSlots,
  ReceivingSlotsQuery,
  SpectatingView,
  InventoryContents,
  InventoryContentsQuery,
  InventoryBundleCommand,
  InventoryBundleResult,
  PlayerReportInput,
  PlayerReportStatus,
  NoticeCategory,
  PlayerNotices,
  NpcBaseList,
  NpcBaseListCommand,
  NpcBaseListResult,
  FriendCommand,
  FriendResult,
  FriendQuery,
  FriendAvailability,
  AppointmentCommand,
  AppointmentResult,
  Appointments,
  Board,
  BoardCommand,
  BoardResult,
  ViewersInput,
  ViewersResult,
  PlayerReportReceipt,
  WaitingCommand,
  WaitingContextStatus,
  WaitingStatus,
  BrowserSession,
  BrowserSessionStatus,
  ResourceId,
  CreateWorld,
  WorldCommand,
  WorldStatus,
  WorldList,
  PageQuery,
  AdminPage,
  KnowledgePage,
  EventQuery,
  WorldEvent,
  PlayerAction,
  PlayerStatus,
  RequestIdentity,
  PlayRun,
  DeliveryCursor,
  SceneCommand,
  SceneResponse,
  SceneViewQuery,
  SceneRecordQuery,
  SceneRecordPage,
  KnowledgeQuery,
  ActorQuery,
  Belongings,
  SessionPartners,
  NpcModeCommand,
  NpcReport,
  ScenePresence,
  ScenePresenceStatus,
  SceneInbox,
  SceneInboxQuery,
  StoryListQuery,
  StoryCharacterQuery,
  StoryCharacters,
  CatalogPageQuery,
  StoryReadQuery,
  StoryList,
  StoryRead,
  StoryPost,
  StoryEdit,
  StoryDelete,
  StoryBookmark,
  StoryReceipt,
  STORY_IMAGE_MAX_BYTES,
} from "@gestaloka/contracts";
import {
  AccessError,
  TurnSignals,
  type WorldAccess,
} from "@gestaloka/server/access";
import { IdentityError, type OryIdentity } from "@gestaloka/server/identity";
import { images, storyCardImage } from "@gestaloka/server/images";
import type { Operations } from "@gestaloka/server/operations";
import { recordRuntimeError } from "../../../infra/production/monitor/runtime-log-client.mjs";

const chatCursor = z
  .string()
  .regex(/^\d{1,19}$/)
  .refine((v) => v.length < 19 || v <= "9223372036854775807");

export async function worldRoutes(
  instance: FastifyInstance,
  access?: WorldAccess,
  identity?: OryIdentity,
  operations?: Operations,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  await app.register(cookie);
  const service = () => {
    if (!access)
      throw new AccessError(
        503,
        "MODEL_NOT_CONFIGURED",
        "モデルのAPIキーを設定してください",
      );
    return access;
  };
  const identities = new WeakMap<FastifyRequest, string>();
  const deviceIds = new WeakMap<FastifyRequest, string>();
  const subject = async (request: FastifyRequest) => {
    if (!identity || !operations)
      throw new AccessError(
        503,
        "IDENTITY_NOT_CONFIGURED",
        "認証サービスを設定してください",
      );
    let id: string;
    let needsCharacter = false;
    if (request.headers.authorization) {
      const route = request.routeOptions.url ?? "";
      const storyLibrary =
        route === "/api/stories" ||
        route === "/api/stories/characters" ||
        route === "/api/stories/:id" ||
        route === "/api/stories/:id/bookmark";
      const allowed = [
        "/api/worlds/:id/scene",
        "/api/worlds/:id/session",
        "/api/worlds/:id/session/quote",
        "/api/worlds/:id/session/choices",
        "/api/worlds/:id/book",
        "/api/worlds/:id/session/evidence",
        "/api/worlds/:id/session/requests/:requestId",
        "/api/worlds/:id/inventory/description",
        "/api/worlds/:id/inventory/contents",
        "/api/worlds/:id/inventory/bundles",
        "/api/worlds/:id/waiting",
        "/api/worlds/:id/waiting/events",
        "/api/worlds/:id/reports",
        "/api/worlds/:id/stories",
        "/api/worlds/:id/notices",
        "/api/worlds/:id/notices/filtered",
        "/api/worlds/:id/viewers",
        "/api/worlds/:id/npc-base-list",
        "/api/worlds/:id/friends",
        "/api/worlds/:id/appointments",
        "/api/worlds/:id/board",
        "/api/worlds/:id/npc-promotions",
        "/api/worlds/:id/scene/records",
        "/api/worlds/:id/knowledge",
        "/api/worlds/:id/belongings",
        "/api/worlds/:id/partners",
        "/api/worlds/:id/presence",
        "/api/worlds/:id/npc-mode",
        "/api/worlds/:id/scene/inbox",
      ];
      if (
        !(storyLibrary || allowed.includes(route)) ||
        !["GET", "POST"].includes(request.method)
      )
        throw new AccessError(
          403,
          "PLAYER_DEVICE_SCOPE",
          "許可されたプレイ操作を指定してください",
        );
      const params = request.params as { id: string };
      const query = request.query as { actorId?: string };
      const device = await service().devices.authorize(
        request.headers.authorization,
        storyLibrary ? undefined : params.id,
        query.actorId,
      );
      needsCharacter =
        !device.actor_id &&
        !storyLibrary &&
        route !== "/api/worlds/:id/reports";
      if (device.actor_id && !storyLibrary) query.actorId = device.actor_id;
      deviceIds.set(request, device.id);
      id = device.user_id!;
    } else id = (await identity.session(request.headers.cookie)).userId;
    await operations.authorize(id);
    identities.set(request, id);
    const route = request.routeOptions.url;
    if (
      ![
        "/api/session",
        "/api/worlds/:id/notices",
        "/api/worlds/:id/notices/filtered",
        "/api/worlds/:id/waiting",
        "/api/worlds/:id/waiting/events",
        "/api/worlds/:id/cursor",
        "/api/worlds/:id/events",
        "/api/worlds",
        "/api/worlds/:id",
        "/api/worlds/:id/records",
        "/api/worlds/:id/commands",
      ].includes(route ?? "")
    )
      await requireLegalConsent(operations.pool, id);
    if (needsCharacter)
      throw new AccessError(
        409,
        "PLAYER_JOIN_REQUIRED",
        "参加完了を確認してください",
      );
    return id;
  };
  /** 一般公開の作品はログインなしで読める。ログインしていない閲覧者は null とする。 */
  const reader = (request: FastifyRequest) =>
    subject(request).catch((error: unknown) => {
      if (
        error instanceof IdentityError &&
        error.status === 401 &&
        !request.headers.authorization
      )
        return null;
      throw error;
    });
  app.addHook("onSend", async (request, reply, payload) => {
    const identity = identities.get(request);
    if (identity) reply.header("X-Gestaloka-Subject", identity);
    return payload;
  });
  const errors = {
    400: ApiError,
    500: ApiError,
    401: ApiError,
    403: ApiError,
    404: ApiError,
    409: ApiError,
    503: ApiError,
  };
  app.addHook("onRequest", async (request, reply) => {
    if (
      request.url.startsWith("/api/worlds") ||
      request.url.startsWith("/api/stories") ||
      request.url.startsWith("/api/runs") ||
      request.url.startsWith("/api/session")
    )
      reply.header("Cache-Control", "private, no-store");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
      (request.url.startsWith("/api/worlds") ||
        request.url.startsWith("/api/stories/") ||
        request.url.startsWith("/api/session"))
    ) {
      if (
        request.headers["x-gestaloka-request"] !== "1" ||
        (request.headers.origin &&
          (!URL.canParse(request.headers.origin) ||
            new URL(request.headers.origin).origin !==
              new URL(`${request.protocol}://${request.headers.host}`).origin))
      )
        throw new AccessError(
          403,
          "ORIGIN_REQUIRED",
          "同じ画面から操作してください",
        );
    }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof IdentityError)
      return reply
        .code(error.status)
        .send({ code: "LOGIN_REQUIRED", message: error.message });
    if (error instanceof AccessError)
      return reply.code(error.status).send({
        code: error.code,
        message:
          accessMessage(request, error) +
          describeBlockingStates(error.blockingStates),
        callsUsed: error.callsUsed,
        capacity: error.inventory?.capacity,
        item: error.inventory?.item,
        blockingStates: error.blockingStates,
      });
    if (
      typeof error === "object" &&
      error !== null &&
      "validation" in error &&
      Array.isArray(error.validation)
    )
      // どの項目が合わないかを返し、古い形の申請も応答から直せるようにする。
      return reply.code(400).send({
        code: "INPUT_INVALID",
        message: `入力を確認してください（${(
          error.validation as { instancePath?: string; message?: string }[]
        )
          .slice(0, 3)
          .map((v) => `${v.instancePath || "/"}: ${v.message}`)
          .join("、")}）`,
      });
    console.error(request.method, request.routeOptions.url, error);
    return reply
      .code(500)
      .send({ code: "INTERNAL_ERROR", message: "処理を完了できませんでした" });
  });
  app.post(
    "/api/session",
    { schema: { response: { 200: BrowserSession, ...errors } } },
    async (request) => ({ id: await subject(request) }),
  );
  app.get(
    "/sitemap.xml",
    { schema: { hide: true } },
    async (_request, reply) => {
      const origin = process.env.ORY_APP_URL?.replace(/\/$/, "") ?? "";
      const urls = (await service().stories.sitemap()).map(
        (story) =>
          `<url><loc>${origin}/stories/${story.id}</loc><lastmod>${story.updated_at.toISOString()}</lastmod></url>`,
      );
      return reply
        .type("application/xml; charset=utf-8")
        .send(
          `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/stories</loc></url>${urls.join("")}</urlset>`,
        );
    },
  );
  // ADR-174: SNSのクローラーはJavaScriptを実行しないので、一般公開の話のOGPを画面のHTMLに入れて返す。
  app.get(
    "/stories/:id",
    {
      schema: {
        hide: true,
        params: ResourceId,
        querystring: z.object({
          episode: z.coerce
            .number()
            .int()
            .positive()
            .optional()
            .catch(undefined),
        }),
      },
    },
    async (request, reply) => {
      const origin = process.env.ORY_APP_URL?.replace(/\/$/, "") ?? "";
      const [page, card] = await Promise.all([
        readFile(new URL("../../web/dist/index.html", import.meta.url), "utf8"),
        service().stories.card(request.params.id, request.query.episode),
      ]);
      const html = reply
        .type("text/html; charset=utf-8")
        .header("Cache-Control", "no-store");
      if (!card) return html.send(page);
      const attr = (value: string) =>
        value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      const { body, ...picture } = card;
      const title = `${card.title} 第${card.number}話${card.episodeTitle ? ` ${card.episodeTitle}` : ""}`;
      const path = `/stories/${request.params.id}`;
      const version = createHash("sha256")
        .update(JSON.stringify(picture))
        .digest("hex")
        .slice(0, 16);
      // 本文はMarkdownなので、記号を除いた文にしてから縮める。
      const description = micromark(body)
        .replace(/<[^>]*>/g, "")
        .replace(
          /&(amp|lt|gt|quot);/g,
          (_, name: "amp" | "lt" | "gt" | "quot") =>
            ({ amp: "&", lt: "<", gt: ">", quot: '"' })[name],
        )
        .replace(/\s+/g, " ")
        .trim();
      const meta = {
        "og:type": "article",
        "og:site_name": "GESTALOKA",
        "og:title": title,
        "og:description":
          [...description].length > 100
            ? `${[...description].slice(0, 99).join("")}…`
            : description,
        "og:url": `${origin}${path}?episode=${card.number}`,
        "og:image": `${origin}/api${path}/episodes/${card.number}/og.jpg?v=${version}`,
        "og:image:width": "1200",
        "og:image:height": "630",
        "twitter:card": "summary_large_image",
      };
      return html.send(
        page.replace(
          "<title>GESTALOKA</title>",
          () =>
            `<title>${attr(title)} | GESTALOKA</title>${Object.entries(meta)
              .map(
                ([key, value]) =>
                  `<meta ${key.startsWith("og:") ? "property" : "name"}="${key}" content="${attr(value)}" />`,
              )
              .join("")}`,
        ),
      );
    },
  );
  app.get(
    "/api/stories/:id/episodes/:number/og.jpg",
    {
      schema: {
        hide: true,
        params: ResourceId.extend({
          number: z.coerce.number().int().positive(),
        }),
      },
    },
    async (request, reply) => {
      const card = await service().stories.card(
        request.params.id,
        request.params.number,
      );
      if (!card) {
        reply.header("Cache-Control", "no-store");
        throw new AccessError(404, "STORY_NOT_FOUND", "作品が見つかりません");
      }
      return reply
        .type("image/jpeg")
        .header("Cache-Control", "no-store")
        .send(await storyCardImage(card));
    },
  );
  app.get(
    "/api/stories",
    {
      schema: {
        querystring: StoryListQuery,
        response: { 200: StoryList, ...errors },
      },
    },
    async (request) =>
      service().stories.list(await reader(request), request.query),
  );
  app.get(
    "/api/stories/characters",
    {
      schema: {
        querystring: StoryCharacterQuery,
        response: { 200: StoryCharacters, ...errors },
      },
    },
    async (request) =>
      service().storyCharacters(await subject(request), request.query),
  );
  app.get(
    "/api/stories/worlds",
    {
      schema: {
        querystring: CatalogPageQuery.extend({ worldId: z.uuid().optional() }),
        response: {
          200: z.object({
            items: z.array(ResourceId.extend({ title: z.string() })),
            next: z.uuid().nullable(),
          }),
          ...errors,
        },
      },
    },
    async (request) =>
      service().stories.worlds(await subject(request), request.query),
  );
  app.get(
    "/api/stories/:id",
    {
      schema: {
        params: ResourceId,
        querystring: StoryReadQuery,
        response: { 200: StoryRead, ...errors },
      },
    },
    async (request) =>
      service().stories.read(
        await reader(request),
        request.params.id,
        request.query,
      ),
  );
  // ADR-173: 名前は画像の内容のsha256なので、名前を知る人だけが読め、中身は変わらない。
  // ADR-175: 拡張子を付けてCloudflareの端にも置き、消した画像が端に残るのは1日までにする。
  app.get(
    "/api/images/:key",
    {
      schema: {
        hide: true,
        params: z.object({ key: z.string().regex(/^[0-9a-f]{64}\.webp$/) }),
      },
    },
    async (request, reply) => {
      const key = request.params.key.slice(0, 64);
      const image =
        (await service().stories.servesImage(key)) && (await images().get(key));
      if (!image) {
        reply.header("Cache-Control", "no-store");
        throw new AccessError(404, "IMAGE_NOT_FOUND", "画像が見つかりません");
      }
      return reply
        .type("image/webp")
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .header("CDN-Cache-Control", "public, max-age=86400")
        .send(image);
    },
  );
  app.post(
    "/api/stories/:id/bookmark",
    {
      schema: {
        params: ResourceId,
        body: StoryBookmark,
        response: { 200: StoryBookmark, ...errors },
      },
    },
    async (request) => {
      const result = await service().stories.bookmark(
        await subject(request),
        request.params.id,
        request.body.bookmarked,
      );
      if (!result)
        throw new AccessError(404, "STORY_NOT_FOUND", "作品が見つかりません");
      return result;
    },
  );
  app.post(
    "/api/worlds/:id/stories",
    {
      bodyLimit:
        instance.initialConfig.bodyLimit! +
        4 * Math.ceil(STORY_IMAGE_MAX_BYTES / 3),
      schema: {
        params: ResourceId,
        body: z.union([StoryPost, StoryEdit, StoryDelete]),
        response: { 200: StoryReceipt, ...errors },
      },
    },
    async (request) => {
      const result = await service().stories.post(
        await subject(request),
        request.params.id,
        request.body,
      );
      if (result === "forbidden")
        throw new AccessError(
          403,
          "STORY_WRITE_FORBIDDEN",
          "参加した世界で新しい作品を投稿するか、ご自身の作品を操作してください",
        );
      if (result === "conflict")
        throw new AccessError(
          409,
          "STORY_REQUEST_CONFLICT",
          "同じ投稿IDで異なる内容が送られました",
        );
      if (result === "invalid-characters")
        throw new AccessError(
          400,
          "STORY_CHARACTERS_INVALID",
          "投稿先の世界にいる自分の人物か、承認済みフレンドを選んでください",
        );
      if (result === "missing")
        throw new AccessError(
          404,
          "STORY_NOT_FOUND",
          "作品または指定した話が見つかりません",
        );
      return result;
    },
  );
  app.get(
    "/api/session",
    { schema: { response: { 200: BrowserSessionStatus, ...errors } } },
    async (request) => ({
      id: await subject(request),
      noticeCategories: NoticeCategory.options,
    }),
  );
  app.get(
    "/api/worlds",
    { schema: { response: { 200: WorldList, ...errors } } },
    async (request) => service().list(await subject(request)),
  );
  app.post(
    "/api/worlds",
    {
      schema: { body: CreateWorld, response: { 202: WorldStatus, ...errors } },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(await service().create(await subject(request), request.body)),
  );
  app.get(
    "/api/worlds/:id",
    {
      schema: { params: ResourceId, response: { 200: WorldStatus, ...errors } },
    },
    async (request) =>
      service().status(await subject(request), request.params.id),
  );
  app.post(
    "/api/worlds/:id/commands",
    {
      schema: {
        params: ResourceId,
        body: WorldCommand,
        response: { 202: WorldStatus, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          await service().command(
            await subject(request),
            request.params.id,
            request.body,
          ),
        ),
  );
  app.get(
    "/api/worlds/:id/records",
    {
      schema: {
        params: ResourceId,
        querystring: PageQuery,
        response: { 200: AdminPage, ...errors },
      },
    },
    async (request) =>
      service().records(
        await subject(request),
        request.params.id,
        request.query.before,
        request.query.after,
      ),
  );
  app.get(
    "/api/worlds/:id/knowledge",
    {
      schema: {
        params: ResourceId,
        querystring: KnowledgeQuery,
        response: { 200: KnowledgePage, ...errors },
      },
    },
    async (request) =>
      service().knowledge(
        await subject(request),
        request.params.id,
        request.query.before,
        request.query.after,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/belongings",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        response: { 200: Belongings, ...errors },
      },
    },
    async (request) =>
      service().belongings(
        await subject(request),
        request.params.id,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/partners",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({ before: z.uuid().optional() }),
        response: { 200: SessionPartners, ...errors },
      },
    },
    async (request) =>
      service().partners(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.query.before,
      ),
  );
  app.get(
    "/api/worlds/:id/play",
    {
      schema: {
        params: ResourceId,
        response: { 200: PlayerStatus, ...errors },
        querystring: ActorQuery,
      },
    },
    async (request) =>
      service().player(
        await subject(request),
        request.params.id,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/runs/:id",
    { schema: { params: ResourceId, response: { 200: PlayRun, ...errors } } },
    async (request) => service().run(await subject(request), request.params.id),
  );
  app.get(
    "/api/worlds/:id/scene",
    {
      schema: {
        params: ResourceId,
        querystring: SceneViewQuery,
        response: { 200: SceneResponse, ...errors },
      },
    },
    async (request) =>
      service().scene(
        await subject(request),
        request.params.id,
        request.query.view === "compact",
        request.query.actorId,
        request.query.sceneId,
      ),
  );
  app.get(
    "/api/worlds/:id/scene/records",
    {
      schema: {
        params: ResourceId,
        querystring: SceneRecordQuery,
        response: { 200: SceneRecordPage, ...errors },
      },
    },
    async (request) =>
      service().sceneRecords(
        await subject(request),
        request.params.id,
        request.query,
      ),
  );
  app.post(
    "/api/worlds/:id/scene",
    {
      schema: {
        params: ResourceId,
        querystring: SceneViewQuery,
        body: SceneCommand,
        response: { 202: SceneResponse, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          await service().sceneCommand(
            await subject(request),
            request.params.id,
            request.body,
            request.query.view === "compact",
            request.query.actorId,
            request.query.sceneId,
            deviceIds.has(request) ? "bot" : "human",
            deviceIds.get(request),
          ),
        ),
  );
  app.get(
    "/api/worlds/:id/spectate",
    {
      schema: {
        params: ResourceId,
        querystring: z.object({
          actorId: z.uuid(),
          before: chatCursor.optional(),
        }),
        response: { 200: SpectatingView, ...errors },
      },
    },
    async (request) =>
      service().spectate(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.query.before,
      ),
  );
  app.get(
    "/api/worlds/:id/place/people",
    {
      schema: {
        params: ResourceId,
        querystring: z.object({
          actorId: z.uuid().optional(),
          after: z.uuid().optional(),
          view: z.enum(["spectate"]).optional(),
        }),
        response: { 200: PlacePeoplePage, ...errors },
      },
    },
    async (request) =>
      service().placePeople(
        await subject(request),
        request.params.id,
        request.query,
      ),
  );
  app.get(
    "/api/worlds/:id/companion",
    {
      schema: {
        params: ResourceId,
        querystring: FriendQuery,
        response: { 200: CompanionDetails, ...errors },
      },
    },
    async (request) =>
      service().companionDetails(
        await subject(request),
        request.params.id,
        request.query,
      ),
  );
  app.get(
    "/api/worlds/:id/receiving-slots",
    {
      schema: {
        params: ResourceId,
        querystring: ReceivingSlotsQuery,
        response: { 200: ReceivingSlots, ...errors },
      },
    },
    async (request) =>
      service().receivingSlots(
        await subject(request),
        request.params.id,
        request.query,
      ),
  );
  app.get(
    "/api/worlds/:id/session",
    {
      schema: {
        params: ResourceId,
        querystring: SceneViewQuery.extend({
          view: z.enum(["wait", "joins", "screen"]).optional(),
          after: chatCursor.optional(),
          before: chatCursor.optional(),
        }),
        response: { 200: PlayResponse, ...errors },
      },
    },
    async (request) => {
      const user = await subject(request);
      const { actorId, sceneId, view, after, before } = request.query;
      const connection = deviceIds.get(request);
      if (view === "wait" || view === "joins") {
        if (sceneId)
          throw new AccessError(
            400,
            "INVALID_STATUS_VIEW",
            "表示の絞り込みは現在のセッションを対象にします",
          );
        return service().botStatusView(
          user,
          request.params.id,
          view,
          actorId,
          connection,
          after,
        );
      }
      return service().botStatus(
        user,
        request.params.id,
        actorId,
        sceneId,
        connection,
        after,
        view === "screen",
        before,
      );
    },
  );
  const applications = new Set<Promise<unknown>>();
  let draining = false;
  app.addHook("onClose", async () => {
    await Promise.allSettled(applications);
  });
  app.post(
    "/internal/deployment/drain",
    { schema: { hide: true } },
    async (request, reply) => {
      if (request.raw.socket.remoteAddress !== "127.0.0.1")
        return reply.code(403).send();
      if (!applications.size) draining = true;
      return { pending: applications.size };
    },
  );
  app.post(
    "/api/worlds/:id/session",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({
          expectedSp: z.coerce.number().int().nonnegative().optional(),
        }),
        body: z.discriminatedUnion("command", [
          ChooseCommand,
          PlayerPlayCommand,
        ]),
        response: { 200: PlayResponse, ...errors, 409: PlayError },
      },
    },
    async (request) => {
      if (draining)
        throw new AccessError(503, "API_DRAINING", "APIを切り替えています");
      if (request.body.command !== "choose") {
        const template = requiredTemplate(request.body);
        if (template)
          throw new AccessError(
            409,
            "CHOICE_REQUIRED",
            template === "direct"
              ? "最新のCLIで候補と見積りを確認してください。"
              : `play --template ${template} で候補を選び、申請してください。`,
          );
      }
      const application = subject(request).then((user) =>
        service().botCommand(
          user,
          request.params.id,
          request.body,
          request.query.actorId,
          deviceIds.get(request),
          request.query.expectedSp,
        ),
      );
      applications.add(application);
      try {
        return await application;
      } finally {
        applications.delete(application);
      }
    },
  );
  app.get(
    "/api/worlds/:id/session/requests/:requestId",
    {
      schema: {
        params: ResourceId.extend({ requestId: z.uuid() }),
        querystring: ActorQuery.extend({
          trade: z.literal("true").optional(),
        }),
        response: { 200: PlayRequestResult, ...errors },
      },
    },
    async (request) => {
      try {
        const read = [
          await subject(request),
          request.params.id,
          request.params.requestId,
          request.query.actorId,
        ] as const;
        const result = request.query.trade
          ? await service().tradeReceipt(...read)
          : await service().playRequestResult(...read);
        if (result) return result;
      } catch (error) {
        if (
          !(error instanceof AccessError) ||
          ![
            "WORLD_NOT_FOUND",
            "PLAYER_DEVICE_SCOPE",
            "PLAYER_DEVICE_DENIED",
            "PLAYER_JOIN_REQUIRED",
          ].includes(error.code)
        )
          throw error;
      }
      throw new AccessError(
        404,
        "SKILL_REQUEST_NOT_FOUND",
        "照会できる申請が見つかりません",
      );
    },
  );
  app.get(
    "/api/worlds/:id/book",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend(BookQuery.shape),
        response: { 200: BookPage, ...errors, 409: PlayError },
      },
    },
    async (request) => {
      const owner = await subject(request);
      const { actorId, ...query } = request.query;
      return service().book(owner, request.params.id, query, actorId);
    },
  );
  app.post(
    "/api/worlds/:id/session/evidence",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: EvidenceEdit,
        response: { 200: EvidenceOption, ...errors, 409: PlayError },
      },
    },
    async (request) =>
      service().editEvidence(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  const choicesRoute = "/api/worlds/:id/session/choices";
  const unavailableChoices = new WeakSet<FastifyRequest>();
  app.post(
    choicesRoute,
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend(ExperienceQuery.shape),
        body: PlaySelection,
        response: { 200: SelectionPreview, ...errors, 409: PlayError },
      },
      onResponse: async (request, reply) => {
        if (reply.statusCode === 200 && unavailableChoices.has(request))
          recordRuntimeError(choicesRoute, "dependency_read_failed", {
            world: request.params.id,
            code: "EXPERIENCE_UNAVAILABLE",
          });
      },
    },
    async (request) => {
      const preview = await service().botChoices(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
        request.query,
      );
      if (preview.experienceState === "unavailable")
        unavailableChoices.add(request);
      return preview;
    },
  );
  app.post(
    "/api/worlds/:id/session/quote",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: PlayerPlayCommand,
        response: { 200: PlayQuote, ...errors },
      },
    },
    async (request) =>
      service().botQuote(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/waiting",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        response: { 200: WaitingStatus, ...errors },
      },
    },
    async (request) =>
      service().waiting(
        await subject(request),
        request.params.id,
        request.query.actorId,
        deviceIds.get(request),
      ),
  );
  app.post(
    "/api/worlds/:id/waiting",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({ context: z.literal("1").optional() }),
        body: WaitingCommand,
        response: { 200: WaitingContextStatus, ...errors },
      },
    },
    async (request) =>
      service().waiting(
        await subject(request),
        request.params.id,
        request.query.actorId,
        deviceIds.get(request),
        request.body.active,
        true,
        request.query.context === "1",
      ),
  );
  app.get(
    "/api/worlds/:id/reports",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({
          laws: z.literal("1").optional(),
          lawId: z.uuid().optional(),
          before: z.uuid().optional(),
        }),
        response: { 200: PlayerReportStatus, ...errors },
      },
    },
    async (request) =>
      service().reportStatus(
        await subject(request),
        request.params.id,
        request.query.actorId,
        deviceIds.get(request),
        request.query.laws ? request.query : undefined,
      ),
  );
  app.get(
    "/api/worlds/:id/inventory/description",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({
          itemId: z.uuid(),
          after: z.string().min(1).max(1024).optional(),
        }),
        response: {
          200: z.object({
            origin: z.string().nullable(),
            definition: z.string().optional(),
            states: z.array(z.string()),
            inherited: z.array(z.string()),
            next: z.string().nullable(),
          }),
          ...errors,
        },
      },
    },
    async (request) =>
      service().inventoryDescription(
        await subject(request),
        request.params.id,
        request.query.itemId,
        operations!.tokenSecret,
        request.query.after,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/inventory/contents",
    {
      schema: {
        params: ResourceId,
        querystring: InventoryContentsQuery,
        response: { 200: InventoryContents, ...errors },
      },
    },
    async (request) =>
      service().inventoryContents(
        await subject(request),
        request.params.id,
        request.query.containerId,
        request.query.after,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/inventory/bundles",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: InventoryBundleCommand,
        response: { 200: InventoryBundleResult, ...errors },
      },
    },
    async (request) =>
      service().editInventoryBundle(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/notices",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        response: { 200: PlayerNotices, ...errors },
      },
    },
    async (request) =>
      service().notices(
        await subject(request),
        request.params.id,
        request.query.actorId,
      ),
  );
  // 旧版が無視して全部を既読にしないよう、分類の指定は別の経路で受ける。
  app.get(
    "/api/worlds/:id/notices/filtered",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({ category: NoticeCategory }),
        response: { 200: PlayerNotices, ...errors },
      },
    },
    async (request) =>
      service().notices(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.query.category,
      ),
  );
  app.get(
    "/api/worlds/:id/npc-base-list",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({ after: z.uuid().optional() }),
        response: { 200: NpcBaseList, ...errors },
      },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      return service().npcBaseList(
        await subject(request),
        request.params.id,
        request.query.after,
        request.query.actorId,
      );
    },
  );
  app.post(
    "/api/worlds/:id/npc-base-list",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: NpcBaseListCommand,
        response: { 200: NpcBaseListResult, ...errors },
      },
    },
    async (request) =>
      service().updateNpcBaseList(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/friends",
    {
      schema: {
        params: ResourceId,
        querystring: FriendQuery,
        response: { 200: FriendAvailability, ...errors },
      },
    },
    async (request) =>
      service().friendAvailable(
        await subject(request),
        request.params.id,
        request.query.targetId,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/friends",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: FriendCommand,
        response: { 200: FriendResult, ...errors },
      },
    },
    async (request) =>
      service().friend(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/appointments",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        response: { 200: Appointments, ...errors },
      },
    },
    async (request) =>
      service().appointments(
        await subject(request),
        request.params.id,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/appointments",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: AppointmentCommand,
        response: { 200: AppointmentResult, ...errors },
      },
    },
    async (request) =>
      service().appointment(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.get(
    "/api/worlds/:id/board",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery.extend({ before: z.uuid().optional() }),
        response: { 200: Board, ...errors },
      },
    },
    async (request) =>
      service().board(
        await subject(request),
        request.params.id,
        request.query.before,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/board",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: BoardCommand,
        response: { 200: BoardResult, ...errors },
      },
    },
    async (request) =>
      service().boardCommand(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/viewers",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: ViewersInput,
        response: { 200: ViewersResult, ...errors },
      },
    },
    async (request) =>
      service().setViewers(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/reports",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: PlayerReportInput,
        response: { 200: PlayerReportReceipt, ...errors },
      },
    },
    async (request) =>
      service().report(
        await subject(request),
        request.params.id,
        request.body,
        request.query.actorId,
        deviceIds.get(request),
      ),
  );
  app.get(
    "/api/worlds/:id/npc-promotions",
    {
      schema: {
        params: ResourceId,
        querystring: PageQuery.extend(ActorQuery.shape),
        response: { 200: PlayResponse, ...errors },
      },
    },
    async (request) =>
      service().promotions(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.query.before,
      ),
  );
  app.get(
    "/api/worlds/:id/npc-mode",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        response: { 200: NpcReport, ...errors },
      },
    },
    async (request) =>
      service().npcMode(
        await subject(request),
        request.params.id,
        request.query.actorId,
      ),
  );
  app.post(
    "/api/worlds/:id/npc-mode",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: NpcModeCommand,
        response: { 200: NpcReport, ...errors },
      },
    },
    async (request) =>
      service().npcMode(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.body,
        deviceIds.has(request) ? "bot" : "human",
      ),
  );
  app.post(
    "/api/worlds/:id/presence",
    {
      schema: {
        params: ResourceId,
        querystring: ActorQuery,
        body: ScenePresence,
        response: { 200: ScenePresenceStatus, ...errors },
      },
    },
    async (request) =>
      service().presence(
        await subject(request),
        request.params.id,
        request.body,
        request.headers.authorization ? "bot" : "human",
        request.query.actorId,
        deviceIds.get(request),
      ),
  );
  app.get(
    "/api/worlds/:id/scene/inbox",
    {
      schema: {
        params: ResourceId,
        querystring: SceneInboxQuery,
        response: { 200: SceneInbox, ...errors },
      },
    },
    async (request) =>
      service().inbox(
        await subject(request),
        request.params.id,
        request.query.actorId,
        request.query.after,
      ),
  );
  app.post(
    "/api/worlds/:id/actions",
    {
      schema: {
        params: ResourceId,
        body: PlayerAction,
        response: { 202: PlayerStatus, ...errors },
      },
    },
    async (request, reply) =>
      reply
        .code(202)
        .send(
          await service().play(
            await subject(request),
            request.params.id,
            request.body,
          ),
        ),
  );
  app.post(
    "/api/worlds/:id/play/resume",
    {
      schema: {
        params: ResourceId,
        body: RequestIdentity,
        response: { 202: PlayerStatus, ...errors },
      },
    },
    async (request, reply) =>
      reply.code(202).send(
        await service().play(await subject(request), request.params.id, {
          ...request.body,
          resume: true,
        }),
      ),
  );
  const streams = new Map<AbortController, () => void>();
  app.get(
    "/api/worlds/:id/cursor",
    {
      schema: {
        params: ResourceId,
        querystring: EventQuery.pick({ role: true, actorId: true }),
        response: { 200: DeliveryCursor, ...errors },
      },
    },
    async (request) =>
      service().cursor(
        await subject(request),
        request.params.id,
        request.query.role,
        request.query.actorId,
      ),
  );
  const turnSignals = new TurnSignals();
  app.addHook("onClose", () => turnSignals.close());
  app.get(
    "/api/worlds/:id/waiting/events",
    {
      sse: "only",
      schema: {
        hide: true,
        params: ResourceId,
        querystring: ActorQuery.extend({
          context: z.literal("1").optional(),
          after: z
            .string()
            .regex(/^\d{1,19}$/)
            .refine((v) => v.length < 19 || v <= "9223372036854775807")
            .optional(),
        }),
      },
    },
    async (request, reply) => {
      const user = await subject(request),
        world = request.params.id,
        actor = request.query.actorId,
        device = deviceIds.get(request);
      if (!device || !actor)
        throw new AccessError(
          403,
          "PLAYER_DEVICE_REQUIRED",
          "本人のプレイ端末を指定してください",
        );
      const controller = new AbortController();
      let dirty = true,
        resume: (() => void) | undefined;
      const changed = () => {
        dirty = true;
        resume?.();
      };
      const close = () => {
        controller.abort();
        changed();
      };
      reply.sse.onClose(close);
      const unsubscribe = await turnSignals.subscribe(
        service().pool,
        world + ":" + actor,
        changed,
        close,
      );
      streams.set(controller, () => {
        close();
        reply.sse.close();
      });
      const renewal = setTimeout(close, 240000);
      let sent = false,
        last = "",
        after = request.query.after;
      const includeJoins = request.query.context === "1";
      try {
        while (!controller.signal.aborted) {
          if (!dirty)
            await new Promise<void>((resolve) => {
              resume = resolve;
            });
          resume = undefined;
          if (controller.signal.aborted) break;
          dirty = false;
          // Reauthorize before every delivery. Only a fresh client subscription renews presence.
          if (sent && (await subject(request)) !== user)
            throw new AccessError(
              401,
              "SESSION_CHANGED",
              "ログインが変わりました",
            );
          const frame = await service().waiting(
            user,
            world,
            actor,
            device,
            undefined,
            !sent,
            includeJoins && after === undefined,
          );
          if (controller.signal.aborted) break;
          if (frame.context?.receiving && dirty) continue;
          const progress =
            after === undefined
              ? undefined
              : await service().botPlay.turnFeed(
                  world,
                  frame.viewerId,
                  after,
                  includeJoins,
                  user,
                );
          const key = JSON.stringify([
            frame.state,
            frame.wakeKey,
            frame.noticeKey,
            ...(progress
              ? [
                  frame.sessionId,
                  frame.turn,
                  progress.actorId,
                  progress.waitingForReturn?.deadline,
                  progress.cursor,
                ]
              : []),
          ]);
          if (key !== last) {
            if (!sent) {
              reply.header("X-Accel-Buffering", "no");
              reply.sse.keepAlive();
            }
            await reply.sse.send({
              event: "waiting",
              data: { ...frame, ...(progress ? { progress } : {}) },
            });
            sent = true;
            last = key;
            if (progress) after = progress.cursor;
          }
          if (!frame.active || frame.state === "inactive") break;
        }
      } catch (error) {
        if (!sent) throw error;
        if (
          !controller.signal.aborted &&
          !(error instanceof AccessError) &&
          !(error instanceof IdentityError)
        )
          app.log.error(error);
      } finally {
        clearTimeout(renewal);
        unsubscribe();
        streams.delete(controller);
        if (sent) reply.sse.close();
      }
    },
  );
  app.addHook("preClose", async () => {
    for (const [controller, close] of streams) {
      controller.abort();
      close();
    }
  });
  app.get(
    "/api/worlds/:id/events",
    {
      sse: "only",
      schema: { hide: true, params: ResourceId, querystring: EventQuery },
    },
    async (request, reply) => {
      const identity = await subject(request),
        id = request.params.id,
        role = request.query.role;
      let cursor = String(
        request.headers["last-event-id"] ?? request.query.after ?? "0",
      );
      let events = await service().events(
        identity,
        id,
        role,
        cursor,
        request.query.actorId,
      );
      const controller = new AbortController();
      streams.set(controller, () => reply.sse.close());
      reply.sse.onClose(() => {
        controller.abort();
        streams.delete(controller);
      });
      reply.sse.keepAlive();
      try {
        await reply.sse.send({ event: "connected", data: { worldId: id } });
        while (reply.sse.isConnected && !controller.signal.aborted) {
          if ((await subject(request)) !== identity)
            throw new AccessError(
              401,
              "SESSION_CHANGED",
              "ログインが変わりました",
            );
          for (const event of events) {
            await service().authorize(
              identity,
              id,
              role,
              service().pool,
              request.query.actorId,
            );
            await reply.sse.send({
              id: event.id,
              event: "update",
              data: WorldEvent.parse({
                id: event.id,
                worldId: id,
                type: "invalidate",
              }),
            });
            cursor = event.id;
          }
          if (events.length < 50)
            await delay(500, undefined, { signal: controller.signal });
          events = await service().events(
            identity,
            id,
            role,
            cursor,
            request.query.actorId,
          );
        }
      } catch (error) {
        if (
          !controller.signal.aborted &&
          !(error instanceof AccessError) &&
          !(error instanceof IdentityError)
        )
          app.log.error(error);
      } finally {
        controller.abort();
        reply.sse.close();
        streams.delete(controller);
      }
    },
  );
}
