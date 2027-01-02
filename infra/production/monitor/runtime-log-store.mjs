import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  eventStream,
  monitorStream,
  services,
  unknownWorld,
} from "./runtime-log-format.mjs";

const miB = 1024 * 1024;
const minute = 60_000;
const iso = (time) => new Date(time).toISOString();

function writeIndex(dir, index) {
  const temporary = join(dir, "index.json.tmp");
  writeFileSync(temporary, JSON.stringify(index), { mode: 0o600 });
  renameSync(temporary, join(dir, "index.json"));
}

export function openRuntimeLog(
  root,
  worlds,
  {
    now = Date.now,
    retention = 72 * 60 * minute,
    eventLimit = 20 * miB,
    monitorLimit = 8 * miB,
  } = {},
) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const generationFile = join(root, "generation");
  if (!existsSync(generationFile))
    writeFileSync(generationFile, `${randomUUID()}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  const streams = new Map();
  for (const name of [...worlds, unknownWorld]
    .flatMap((world) => services.map((service) => eventStream(world, service)))
    .concat(monitorStream)) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "index.json");
    const hadIndex = existsSync(file);
    const index = hadIndex
      ? JSON.parse(readFileSync(file, "utf8"))
      : { lastSegment: 0, segments: [] };
    const committed = new Map(
      index.segments.map((segment) => [segment.id, segment.bytes]),
    );
    const intact = new Set();
    for (const path of readdirSync(dir)) {
      const nameMatch = /^(\d+)\.jsonl$/.exec(path);
      if (!nameMatch) continue;
      const id = Number(nameMatch[1]);
      const bytes = committed.get(id);
      const full = join(dir, path);
      const size = statSync(full).size;
      if (bytes === undefined || size < bytes) {
        unlinkSync(full);
      } else {
        if (size > bytes) truncateSync(full, bytes);
        intact.add(id);
      }
    }
    if (!hadIndex || intact.size !== index.segments.length) {
      index.segments = index.segments.filter(({ id }) => intact.has(id));
      writeIndex(dir, index);
    }
    streams.set(name, {
      dir,
      index,
      limit: name === monitorStream ? monitorLimit : eventLimit,
    });
  }

  function publish(stream, index) {
    writeIndex(stream.dir, index);
    stream.index = index;
    stream.indexDirty = false;
  }

  function remove(name, segment, reason) {
    const stream = streams.get(name);
    if (name !== monitorStream) {
      append(monitorStream, {
        kind: "deleted",
        stream: name,
        segment: segment.id,
        bytes: segment.bytes,
        from: segment.from,
        until: segment.until,
        reason,
      });
    }
    try {
      unlinkSync(join(stream.dir, `${segment.id}.jsonl`));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    stream.index = {
      lastSegment: stream.index.lastSegment,
      segments: stream.index.segments.filter(({ id }) => id !== segment.id),
    };
    // Keep the cursor past a removed segment even if the index write fails.
    stream.indexDirty = true;
    publish(stream, stream.index);
  }

  function append(name, entry) {
    const stream = streams.get(name);
    if (!stream) throw Error("unregistered runtime log stream");
    if (stream.indexDirty) publish(stream, stream.index);
    const savedAt = iso(now());
    const from = name === monitorStream ? savedAt : entry.at;
    const until = iso(Date.parse(from) + 1);
    const bucket = (value) => Math.floor(Date.parse(value) / (5 * minute));
    const row = `${JSON.stringify({ savedAt, entry })}\n`;
    const bytes = Buffer.byteLength(row);
    for (;;) {
      const { segments, lastSegment } = stream.index;
      const last = segments.at(-1);
      const reuse =
        last &&
        last.id === lastSegment &&
        bucket(last.from) === bucket(from) &&
        last.bytes + bytes <= 256 * 1024;
      const previous = reuse
        ? last
        : { id: lastSegment + 1, bytes: 0, from, until };
      const segment = {
        id: previous.id,
        bytes: previous.bytes + bytes,
        from: from < previous.from ? from : previous.from,
        until: until > previous.until ? until : previous.until,
      };
      const index = {
        lastSegment: segment.id,
        segments: [...(reuse ? segments.slice(0, -1) : segments), segment],
      };
      const dataSize = index.segments.reduce(
        (total, part) => total + part.bytes,
        0,
      );
      if (
        dataSize + 2 * Buffer.byteLength(JSON.stringify(index)) >
        stream.limit
      ) {
        if (!segments.length) throw Error("runtime log record exceeds limit");
        const oldest = segments.reduce((first, candidate) =>
          candidate.from < first.from ? candidate : first,
        );
        remove(name, oldest, "capacity");
        continue;
      }
      const file = join(stream.dir, `${segment.id}.jsonl`);
      if (existsSync(file)) truncateSync(file, previous.bytes);
      try {
        appendFileSync(file, row, { mode: 0o600 });
        publish(stream, index);
      } catch (error) {
        if (existsSync(file)) truncateSync(file, previous.bytes);
        throw error;
      }
      return savedAt;
    }
  }

  function sweep() {
    const cutoff = iso(now() - retention);
    for (const [name, stream] of streams) {
      if (stream.indexDirty) publish(stream, stream.index);
      for (const segment of stream.index.segments)
        if (segment.until <= cutoff) remove(name, segment, "expired");
    }
  }

  sweep();
  return { append, sweep };
}
