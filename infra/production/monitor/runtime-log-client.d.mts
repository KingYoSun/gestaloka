export function beginRuntimeLog(service: "api" | "worker"): void;
export function recordRuntimeError(
  operation: string,
  classification:
    | "internal_error"
    | "response_invalid"
    | "dependency_read_failed"
    | "unknown_format_error",
  context?: { world?: unknown; code?: unknown },
): void;
export function stopRuntimeLog(): Promise<void>;
export function recordWorkerRuntimeError(
  operation: string,
  context?: { world?: unknown; code?: unknown },
): void;
