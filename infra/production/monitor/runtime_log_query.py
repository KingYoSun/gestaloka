"""Read fixed-field runtime records under the existing host record-check identity."""

import datetime as dt
import json
import os
from pathlib import Path
from uuid import UUID


FIELDS = ("at", "world", "service", "revision", "operation", "classification", "code")
SERVICES = ("api", "worker")


def time(value):
    instant = dt.datetime.fromisoformat(value)
    if instant.tzinfo is None:
        raise ValueError("時差付きの時刻が必要です")
    return instant.astimezone(dt.UTC)


def stamp(value):
    return value.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def rows(directory, since=None, until=None):
    missing = []
    entries = []
    index = json.loads((directory / "index.json").read_text(encoding="utf8"))
    for segment in index["segments"]:
        low, high = time(segment["from"]), time(segment["until"])
        if since is not None and (high <= since or low >= until):
            continue
        try:
            with (directory / f'{int(segment["id"])}.jsonl').open("rb") as file:
                data = file.read(segment["bytes"])
            if len(data) != segment["bytes"] or not data.endswith(b"\n"):
                raise ValueError("incomplete runtime log segment")
            entries.extend([json.loads(line)["entry"] for line in data.splitlines()])
        except (OSError, ValueError, KeyError):
            missing.append((low, high))
    return entries, missing


def observed(entries, service):
    by_source = {}
    for entry in entries:
        if entry["kind"] not in ("start", "heartbeat", "stop"):
            continue
        source = entry["source"]
        if (source["slot"] == "worker") != (service == "worker"):
            continue
        key = (source["slot"], source["generation"])
        by_source.setdefault(key, []).append(entry)
    periods = []
    heartbeat = dt.timedelta(minutes=1)
    for events in by_source.values():
        start = end = None
        for entry in sorted(events, key=lambda item: item["at"]):
            at = time(entry["at"])
            if entry["kind"] == "stop":
                if start is not None:
                    periods.append((start, min(at, end)))
                    start = end = None
            elif start is None:
                start, end = at, at + heartbeat
            elif at <= end + dt.timedelta(seconds=15):
                end = at + heartbeat
            else:
                periods.append((start, end))
                start, end = at, at + heartbeat
        if start is not None:
            periods.append((start, end))
    merged = []
    for start, end in sorted(periods):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def coverage(since, until, cutoff, capacity, missing, sampled):
    edges = {since, until}
    for a, b in capacity + missing + sampled + [(since, cutoff)]:
        edges.update(point for point in (a, b) if since < point < until)
    ranges = []
    ordered = sorted(edges)
    for a, b in zip(ordered, ordered[1:]):
        if b <= cutoff:
            status = "expired"
        elif any(low <= a < high for low, high in capacity):
            status = "capacity_deleted"
        elif any(low <= a < high for low, high in missing):
            status = "missing"
        elif any(low <= a < high for low, high in sampled):
            status = "observed"
        else:
            status = "missing"
        if ranges and ranges[-1]["status"] == status:
            ranges[-1]["until"] = stamp(b)
        else:
            ranges.append({"from": stamp(a), "until": stamp(b), "status": status})
    return ranges


def runtime_logs(request, allowed_worlds, now=None):
    root_value = os.environ.get("GESTALOKA_RUNTIME_LOG_ROOT")
    if not root_value:
        raise ValueError("運用記録の照会が無効です")
    known = {str(UUID(value)) for value in os.environ.get("GESTALOKA_RUNTIME_LOG_WORLDS", "").split(",")}
    world = str(UUID(request["worldId"]))
    permitted = set(allowed_worlds) & known
    if world not in permitted:
        raise ValueError("対象外の世界")
    since, until = time(request["since"]), time(request["until"])
    if since >= until:
        raise ValueError("照会期間が不正です")
    now = now or dt.datetime.now(dt.UTC)
    cutoff = now - dt.timedelta(hours=72)
    root = Path(root_value)
    try:
        controls, control_missing = rows(root / "monitor")
    except (OSError, ValueError, KeyError):
        controls, control_missing = [], [(since, until)]

    def result(selected):
        output = {}
        for service in SERVICES:
            stream = f"{selected}/{service}"
            try:
                recorded, missing = rows(root / stream, max(since, cutoff), until)
            except (OSError, ValueError, KeyError):
                recorded, missing = [], [(since, until)]
            capacity = []
            for entry in controls:
                if entry["kind"] == "deleted" and entry["stream"] == stream and entry["reason"] == "capacity":
                    capacity.append((time(entry["from"]), time(entry["until"])))
                if entry["kind"] == "dropped" and (entry["world"], entry["service"]) == (selected, service):
                    missing.append((time(entry["from"]), time(entry["until"])))
            records = [{key: entry[key] for key in FIELDS} for entry in recorded
                       if (entry["world"], entry["service"]) == (selected, service)
                       and max(since, cutoff) <= time(entry["at"]) < until]
            output[service] = {
                "records": sorted(records, key=lambda entry: entry["at"]),
                "coverage": coverage(since, until, cutoff, capacity,
                                     missing + control_missing, observed(controls, service)),
            }
        return output

    response = {"worldId": world, "services": result(world)}
    if len(known) == 2 and permitted == known:
        response["unknown"] = result("unknown")
    return response
