"""Build section pointers to the immutable, owner-scoped handover archive."""

import hashlib
import json
import re
import sqlite3
import tempfile
from pathlib import Path

FILES = (
    "owner-decisions.md",
    "owner-decisions-delta.md",
    "standing-instructions-and-memory.md",
    "standing-instructions-and-decisions-delta.md",
)
CODE = r"[A-Z]+-[0-9]+"
START = re.compile(
    r"^(?:#{1,6}\s+|-\s+(?=ボット裁定|持ち主の決定|[A-Z]+-[0-9]+\s*(?:[:：(（]|追記)))"
)
IDENTIFIERS = re.compile(
    r"^(?:(?:ボット裁定|持ち主の決定|持ち主裁定)\s*)?("
    + CODE
    + r"(?:(?:\s*追記[0-9]*|[・、/]\s*(?="
    + CODE
    + r")"
    + CODE
    + r")*))"
)


def write_piece(db, codes, file, part, ref, start, stop, digest, heading):
    if start < stop:
        db.executemany(
            "INSERT INTO piece VALUES(?,?,?,?,?,?,?,?)",
            [(code, file, part, ref, start, stop, digest, heading) for code in codes],
        )


def stamp(path):
    values = []
    for p in (path, Path(str(path) + "-wal")):
        try:
            s = p.stat()
            values.append([s.st_size, s.st_mtime_ns])
        except FileNotFoundError:
            values.append(None)
    return values


def build(archive, dest):
    archive = archive.resolve()
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        output = Path(tmp) / dest.name
        target = sqlite3.connect(output)
        source = sqlite3.connect(archive.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            source.execute("BEGIN")
            before = stamp(archive)
            target.executescript("""
                CREATE TABLE snapshot(stamp TEXT NOT NULL);
                CREATE TABLE piece(code TEXT, file TEXT, part INTEGER, ref INTEGER,
                    start INTEGER, stop INTEGER, digest TEXT, heading TEXT,
                    PRIMARY KEY(code,file,part,start));
                CREATE INDEX piece_ref ON piece(ref);
            """)
            for file in FILES:
                codes = []
                heading = ""
                prior_part = None
                for ref, part, body in source.execute(
                    "SELECT rowid,part,text FROM archive WHERE agent='main' AND file=? ORDER BY CAST(part AS INTEGER)",
                    (file,),
                ):
                    if prior_part is not None and int(part) != prior_part + 1:
                        codes = []
                    prior_part = int(part)
                    digest = hashlib.sha256(body.encode()).hexdigest()
                    offset = start = 0

                    for line in body.splitlines(keepends=True):
                        marker = START.match(line)
                        if marker:
                            ids = IDENTIFIERS.match(line[marker.end() :])
                            if ids or not marker[0].startswith("###"):
                                write_piece(
                                    target,
                                    codes,
                                    file,
                                    part,
                                    ref,
                                    start,
                                    offset,
                                    digest,
                                    heading,
                                )
                                heading = line.strip()
                                codes = (
                                    list(dict.fromkeys(re.findall(CODE, ids[1])))
                                    if ids
                                    else []
                                )
                                start = offset
                        offset += len(line)
                    write_piece(
                        target, codes, file, part, ref, start, offset, digest, heading
                    )
            if before != stamp(archive):
                raise RuntimeError("原記録が更新されたため索引作成を再試行してください")
            target.execute("INSERT INTO snapshot VALUES(?)", (json.dumps(before),))
            target.commit()
        finally:
            source.close()
            target.close()
        output.chmod(0o600)
        output.replace(dest)


if __name__ == "__main__":
    root = Path.home() / "gestaloka-local2/openclaw/control"
    build(root / "handover.sqlite", root / "precedent-sections.sqlite")
