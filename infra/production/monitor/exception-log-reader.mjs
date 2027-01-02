import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import {
  classifications,
  eventStream,
  monitorStream,
  services,
  slots,
  unknownWorld,
} from "./runtime-log-format.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const planRetention = 72 * 60 * 60_000;

function readIndex(directory) {
  try {
    const index = JSON.parse(
      readFileSync(join(directory, "index.json"), "utf8"),
    );
    if (
      !Number.isSafeInteger(index.lastSegment) ||
      index.lastSegment < 0 ||
      !Array.isArray(index.segments) ||
      index.segments.some(
        ({ id, bytes }, i) =>
          !Number.isSafeInteger(id) ||
          id < 1 ||
          id > index.lastSegment ||
          (i > 0 && id <= index.segments[i - 1].id) ||
          !Number.isSafeInteger(bytes) ||
          bytes < 0 ||
          bytes > 128 * 1024 ** 2,
      )
    )
      throw Error("invalid runtime log index");
    return index;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function readSegment(directory, { id, bytes }, offset, lines) {
  if (offset === bytes) return { offset, complete: true };
  const file = openSync(join(directory, id + ".jsonl"), "r");
  const data = Buffer.allocUnsafe(bytes - offset);
  let length = 0;
  try {
    while (length < data.length) {
      const size = readSync(
        file,
        data,
        length,
        data.length - length,
        offset + length,
      );
      if (!size) break;
      length += size;
    }
  } finally {
    closeSync(file);
  }
  let begin = 0;
  let complete = true;
  for (let i = 0; i < length; i++) {
    if (data[i] !== 10) continue;
    try {
      const line = JSON.parse(data.toString("utf8", begin, i));
      const savedAt = Date.parse(line.savedAt);
      if (!line.entry || !Number.isFinite(savedAt))
        throw Error("invalid runtime log line");
      lines.push({ entry: line.entry, savedAt });
    } catch {
      complete = false;
    }
    begin = i + 1;
  }
  return {
    offset: offset + begin,
    complete: complete && begin === data.length,
  };
}

// Reading always stops at the last complete line within the committed index.
function readStream(root, stream, old, generation) {
  const directory = join(root, stream);
  const lines = [];
  let position = old ?? { generation, segment: 0, offset: 0 };
  let missing = false;
  let missingLastSegment = false;
  try {
    const index = readIndex(directory);
    if (!index) return { lines, position: old, missing: Boolean(old) };
    const { lastSegment, segments } = index;
    const current = segments.find(({ id }) => id === position.segment);
    if (
      lastSegment < position.segment - 1 ||
      (current && position.offset > current.bytes)
    )
      return { lines, position: old, missing: true };

    const later = segments.filter(({ id }) => id > position.segment);

    if (old) {
      missing = lastSegment > position.segment + later.length;
      missingLastSegment =
        position.segment > 0 && position.segment <= lastSegment && !current;
    }

    for (const segment of [...(current ? [current] : []), ...later]) {
      const offset = position.segment === segment.id ? position.offset : 0;
      const result = readSegment(directory, segment, offset, lines);
      position = { generation, segment: segment.id, offset: result.offset };
      missing ||= !result.complete;
      if (result.offset !== segment.bytes)
        return { lines, position, missing, missingLastSegment };
    }
    if (position.segment < lastSegment)
      position = { generation, segment: lastSegment + 1, offset: 0 };
    return { lines, position, missing, missingLastSegment };
  } catch {
    // Preserve the last fully consumed position when a segment rotates mid-read.
    return { lines, position, missing: true };
  }
}

export function readExceptionBatch(root, state, now) {
  const generation = readFileSync(join(root, "generation"), "utf8").trim();
  if (!uuid.test(generation)) throw Error("invalid runtime log generation");
  const previous = state.cursor;
  const replaced = Boolean(previous && previous.generation !== generation);
  const positions = {};
  const batch = { events: [], lifecycle: [], gaps: [], plans: [] };
  const gap = (world, service, at = now) =>
    batch.gaps.push({ world, service, at });
  const gapForMonitor = () =>
    services.forEach((service) => gap(unknownWorld, service));
  if (replaced) gapForMonitor();

  const deleted = new Map();
  const before = (stream) => {
    if (!previous || replaced) return undefined;
    return previous.positions[stream] ?? { generation, segment: 0, offset: 0 };
  };
  const monitor = readStream(
    root,
    monitorStream,
    before(monitorStream),
    generation,
  );
  const plans = new Map(
    (replaced ? [] : (state.plans ?? [])).map((plan) => [plan.id, { ...plan }]),
  );
  for (const { entry: item, savedAt } of monitor.lines) {
    const at = Date.parse(item.at);
    if (["start", "stop", "heartbeat"].includes(item.kind)) {
      batch.lifecycle.push({
        kind: item.kind,
        at,
        savedAt,
        slot: item.source?.slot,
        generation: item.source?.generation,
      });
    } else if (
      item.kind === "planned_stop_start" &&
      uuid.test(String(item.id)) &&
      Number.isFinite(at) &&
      Number.isFinite(Date.parse(item.plannedUntil)) &&
      Array.isArray(item.slots)
    ) {
      plans.set(item.id, {
        id: item.id,
        start: at,
        expectedEnd: Date.parse(item.plannedUntil),
        slots: item.slots.filter((slot) => slots.includes(slot)),
      });
    } else if (
      item.kind === "planned_stop_end" &&
      plans.has(item.id) &&
      Number.isFinite(at)
    ) {
      plans.get(item.id).end = at;
    } else if (
      item.kind === "dropped" &&
      Number.isSafeInteger(item.count) &&
      item.count > 0
    ) {
      gap(item.world, item.service, Date.parse(item.from));
    } else if (
      item.kind === "deleted" &&
      typeof item.stream === "string" &&
      Number.isSafeInteger(item.segment) &&
      Number.isSafeInteger(item.bytes)
    ) {
      if (!deleted.has(item.stream)) deleted.set(item.stream, new Map());
      deleted.get(item.stream).set(item.segment, item.bytes);
    }
  }
  const missed = (stream, result, old) =>
    result.missing ||
    (result.missingLastSegment &&
      old.offset < (deleted.get(stream)?.get(old.segment) ?? Infinity));
  if (
    missed(monitorStream, monitor, before(monitorStream)) ||
    !monitor.position
  )
    gapForMonitor();
  if (monitor.position) positions[monitorStream] = monitor.position;
  batch.plans = [...plans.values()].filter(
    (plan) =>
      Math.min(plan.expectedEnd, plan.end ?? Infinity) >= now - planRetention,
  );

  const worlds = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        (entry.name === unknownWorld || uuid.test(entry.name)),
    )
    .map(({ name }) => name);
  for (const [world] of Object.keys(previous?.positions ?? {}).map((key) =>
    key.split("/"),
  )) {
    if ((world === unknownWorld || uuid.test(world)) && !worlds.includes(world))
      worlds.push(world);
  }
  for (const world of worlds)
    for (const service of services) {
      const stream = eventStream(world, service);
      const old = before(stream);
      const result = readStream(root, stream, old, generation);
      if (
        missed(stream, result, old) &&
        (result.position?.segment || previous?.positions[stream])
      )
        gap(world, service);
      if (result.position?.segment || previous?.positions[stream])
        positions[stream] = result.position;
      for (const { entry: item } of result.lines) {
        const at = Date.parse(item.at);
        if (
          !Number.isFinite(at) ||
          item.world !== world ||
          item.service !== service ||
          !classifications.includes(item.classification)
        ) {
          gap(world, service);
          continue;
        }
        batch.events.push({
          at,
          world,
          service,
          category: item.classification,
        });
      }
    }
  batch.cursor = { generation, positions };
  return batch;
}
