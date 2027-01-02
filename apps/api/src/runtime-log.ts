import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { isExpectedAccessError } from "@gestaloka/server/access";
import { IdentityError } from "@gestaloka/server/identity";
import { recordRuntimeError } from "../../../infra/production/monitor/runtime-log-client.mjs";

const recorded = new WeakSet<FastifyRequest>();

export function recordApiFailure(
  request: FastifyRequest,
  error: unknown,
  world?: unknown,
) {
  if (
    recorded.has(request) ||
    isExpectedAccessError(error) ||
    (error instanceof IdentityError && error.status === 401)
  )
    return;

  const operation = request.routeOptions.url ?? "api_request";
  const details =
    typeof error === "object" && error !== null
      ? (error as {
          code?: unknown;
          validationContext?: unknown;
          validation?: unknown;
          statusCode?: number;
        })
      : undefined;
  if (details?.validationContext || details?.code === "FST_ERR_VALIDATION")
    return;
  const unknownFormat =
    error instanceof z.ZodError || Array.isArray(details?.validation);
  if (
    details?.statusCode !== undefined &&
    details.statusCode < 500 &&
    !unknownFormat
  )
    return;

  const code = details?.code;
  const classification =
    operation === "/api/worlds/:id/session/choices" &&
    code === "EXPERIENCE_UNAVAILABLE"
      ? "dependency_read_failed"
      : code === "FST_ERR_RESPONSE_SERIALIZATION"
        ? "response_invalid"
        : unknownFormat
          ? "unknown_format_error"
          : "internal_error";
  recorded.add(request);
  recordRuntimeError(operation, classification, {
    world:
      world ??
      (operation.startsWith("/api/worlds/:id")
        ? (request.params as { id?: unknown } | undefined)?.id
        : undefined),
    code,
  });
}
