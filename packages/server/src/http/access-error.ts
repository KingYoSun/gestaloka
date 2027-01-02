import type { BlockingState } from "@gestaloka/contracts";

export class AccessError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 503,
    readonly code: string,
    message: string,
    // プレイ操作の拒否に付ける、現在の手番で使った通常枠の数。
    readonly callsUsed?: number,
    readonly inventory?: Pick<
      import("../world/inventory.js").InventoryCapacityExceeded,
      "capacity" | "item"
    >,
    readonly blockingStates?: BlockingState[],
  ) {
    super(message);
  }
}

export function reject(code: string, message: string): never {
  throw new AccessError(409, code, message);
}

const expectedUnavailable = new Set([
  "API_DRAINING",
  "BACKUPS_NOT_CONFIGURED",
  "BILLING_NOT_CONFIGURED",
  "IDENTITY_NOT_CONFIGURED",
  "LEGAL_NOT_CONFIGURED",
  "MAINTENANCE",
  "MCP_NOT_CONFIGURED",
  "MODEL_NOT_CONFIGURED",
  "READ_BUSY",
  "RUNTIME_NOT_CONFIGURED",
]);

export function isExpectedAccessError(error: unknown) {
  return (
    error instanceof AccessError &&
    (error.status < 500 || expectedUnavailable.has(error.code))
  );
}
