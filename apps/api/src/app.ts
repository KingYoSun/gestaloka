import { registerPlayerCliVersion } from "./player-cli-version.js";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import { fastifySSE } from "@fastify/sse";
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "@fastify/type-provider-zod";
import { Health, HealthEvent } from "@gestaloka/contracts";
import {
  AccessError,
  requestStages,
  type WorldAccess,
} from "@gestaloka/server/access";
import { worldRoutes } from "./world-routes.js";
import { IdentityError, type OryIdentity } from "@gestaloka/server/identity";
import { authRoutes } from "./auth-routes.js";
import type { Operations } from "@gestaloka/server/operations";
import { operationsRoutes } from "./operations-routes.js";
import { mcpRoutes } from "./mcp-routes.js";
import { playerDeviceRoutes } from "./player-device-routes.js";
import { playerDistributionRoutes } from "./player-distribution-routes.js";
import { recordRuntimeError } from "../../../infra/production/monitor/runtime-log-client.mjs";

export async function createApp(
  access?: WorldAccess,
  identity?: OryIdentity,
  hydraAdminUrl?: string,
  operations?: Operations,
  trustProxy = false,
) {
  const app = Fastify({ trustProxy }).withTypeProvider<ZodTypeProvider>();
  registerPlayerCliVersion(app);
  const stages = new WeakMap<object, Record<string, number>>();
  const recordedErrors = new WeakSet<object>();
  app.addHook("onError", async (request, _reply, error) => {
    if (recordedErrors.has(request) || error instanceof IdentityError) return;
    const operation = request.routeOptions.url ?? "api_request";
    const world = operation.startsWith("/api/worlds/:id")
      ? (request.params as { id?: unknown } | undefined)?.id
      : undefined;
    const choices = operation === "/api/worlds/:id/session/choices";
    if (error instanceof AccessError && error.status < 500) return;
    if (error.validationContext || error.code === "FST_ERR_VALIDATION") return;
    if (
      error.statusCode !== undefined &&
      error.statusCode < 500 &&
      !error.validation
    )
      return;
    const classification =
      choices && error.code === "EXPERIENCE_UNAVAILABLE"
        ? "dependency_read_failed"
        : error.code === "FST_ERR_RESPONSE_SERIALIZATION"
          ? "response_invalid"
          : choices && error.validation
            ? "unknown_format_error"
            : "internal_error";
    recordedErrors.add(request);
    recordRuntimeError(operation, classification, { world, code: error.code });
  });
  app.addHook("onRequest", (request, _reply, done) => {
    const record = {};
    stages.set(request, record);
    requestStages.run(record, done);
  });
  // 1秒以上かかった要求を標準エラーに記録し、運用CLIのJSON出力と混ぜない。
  app.addHook("onResponse", async (request, reply) => {
    const elapsedMs = Math.round(reply.elapsedTime);
    const record = stages.get(request) ?? {};
    if (
      process.env.GESTALOKA_JUDGMENT_TIMING === "1" &&
      record["judgment.total"] !== undefined
    ) {
      console.info(
        JSON.stringify({
          event: "judgment-timing",
          stages: Object.fromEntries(
            Object.entries(record).filter(([name]) =>
              name.startsWith("judgment."),
            ),
          ),
        }),
      );
    }
    if (
      elapsedMs >= 1000 &&
      !String(reply.getHeader("content-type")).startsWith("text/event-stream")
    )
      console.warn(
        JSON.stringify({
          event: "slow-request",
          method: request.method,
          route: request.routeOptions.url,
          view: (request.query as { view?: unknown } | null)?.view,
          command: (request.body as { command?: unknown } | null)?.command,
          status: reply.statusCode,
          elapsedMs,
          stages: Object.keys(record).length ? record : undefined,
        }),
      );
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(swagger, {
    openapi: { info: { title: "GESTALOKA", version: "3.0.0" } },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(fastifySSE);
  const health = () => Health.parse({ service: "gestaloka", status: "ok" });
  app.get("/api/health", { schema: { response: { 200: Health } } }, health);
  app.get(
    "/api/health/events",
    { sse: "only", schema: { hide: true } },
    async (_request, reply) => {
      const event = HealthEvent.parse({ type: "health", data: health() });
      await reply.sse.send({ event: event.type, data: event });
    },
  );
  await worldRoutes(app, access, identity, operations);
  await playerDistributionRoutes(app, operations?.backups);
  await mcpRoutes(app, operations, access);
  await app.register(async (scope) =>
    operationsRoutes(scope, identity, operations, access?.players, access),
  );
  await app.register(async (scope) =>
    playerDeviceRoutes(scope, access, identity, operations),
  );
  if (identity)
    await app.register(async (scope) =>
      authRoutes(scope, identity, hydraAdminUrl, operations, access),
    );
  await app.ready();
  return app;
}
