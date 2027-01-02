export const unknownWorld = "unknown";
export const services = /** @type {const} */ (["api", "worker"]);
export const slots = /** @type {const} */ (["api", "api-next", "worker"]);
export const classifications = /** @type {const} */ ([
  "internal_error",
  "response_invalid",
  "dependency_read_failed",
  "unknown_format_error",
]);
export const errorCodes = /** @type {const} */ ([
  "EXPERIENCE_UNAVAILABLE",
  "INTERNAL_ERROR",
]);

/**
 * @typedef {object} RuntimeLogEvent
 * @property {string} at UTC time of occurrence (ISO 8601, with milliseconds).
 * @property {string} world Resolved world UUID or `unknown`.
 * @property {(typeof services)[number]} service
 * @property {string} revision Running image's Git revision or `unknown`.
 * @property {string} operation Registered route pattern or worker operation name.
 * @property {(typeof classifications)[number]} classification
 * @property {(typeof errorCodes)[number] | null} code
 */

/**
 * @typedef {{slot: (typeof slots)[number], generation: string}} RuntimeSource
 * `generation` is a fresh UUID for each process start.
 * @typedef {{kind: "start" | "stop" | "heartbeat", at: string, source: RuntimeSource}} Lifecycle
 * @typedef {{kind: "dropped", from: string, until: string, count: number,
 *   world: string, service: (typeof services)[number]}} Dropped
 * @typedef {{kind: "deleted", stream: string, segment: number, bytes: number,
 *   from: string, until: string, reason: "expired" | "capacity"}} Deleted
 * @typedef {{kind: "planned_stop_start", id: string, at: string, plannedUntil: string,
 *   reason: "deploy" | "backup", slots: (typeof slots)[number][]}} PlannedStopStart
 * @typedef {{kind: "planned_stop_end", id: string, at: string}} PlannedStopEnd
 * @typedef {Lifecycle | Dropped | Deleted | PlannedStopStart | PlannedStopEnd} RuntimeMonitorEntry
 */

/**
 * @template {RuntimeLogEvent | RuntimeMonitorEntry} Entry
 * @typedef {{savedAt: string, entry: Entry}} StoredLine
 * @typedef {{generation: string, segment: number, offset: number}} StreamPosition
 */

/** @param {string} world @param {(typeof services)[number]} service */
export function eventStream(world, service) {
  return `${world}/${service}`;
}

export const monitorStream = "monitor";
