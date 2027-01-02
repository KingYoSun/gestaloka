import { AccessError, isExpectedAccessError } from "../http/access-error.js";
import { ExecutionLimit } from "../execution-budget.js";
import { SupersededWorker } from "./agent.js";
import { RuntimeStopped } from "./control.js";
import { WorldConflict } from "../world/store.js";
import { recordWorkerRuntimeError } from "../../../../infra/production/monitor/runtime-log-client.mjs";

export function recordWorkerFailure(
  operation: string,
  error: unknown,
  world?: string,
) {
  if (
    isExpectedAccessError(error) ||
    error instanceof RuntimeStopped ||
    error instanceof SupersededWorker ||
    error instanceof ExecutionLimit ||
    (operation === "deliver_reservations" &&
      error instanceof Error &&
      error.cause instanceof WorldConflict)
  )
    return;
  recordWorkerRuntimeError(operation, {
    world,
    code: error instanceof AccessError ? error.code : undefined,
  });
}
