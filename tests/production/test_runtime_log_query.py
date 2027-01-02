import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import sys

monitor = Path(__file__).resolve().parents[2] / "infra/production/monitor"
with patch.object(sys, "path", [str(monitor), *sys.path]):
    from runtime_log_query import runtime_logs

WORLD = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"
BASE = "2027-01-02T00:00:00.000Z"
END = "2027-01-02T00:01:00.000Z"


class RuntimeLogQuery(unittest.TestCase):
    def setUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(root)
        self.enterContext(patch.dict("os.environ", {
            "GESTALOKA_RUNTIME_LOG_ROOT": root,
            "GESTALOKA_RUNTIME_LOG_WORLDS": f"{WORLD},{OTHER}",
        }))
        self.request = {"worldId": WORLD, "since": BASE, "until": END}
        self.now = dt.datetime(2027, 1, 2, 0, 1, tzinfo=dt.UTC)

    def stream(self, name, entries):
        folder = self.root / name
        folder.mkdir(parents=True, exist_ok=True)
        payload = "".join(json.dumps({"savedAt": BASE, "entry": entry}) + "\n" for entry in entries).encode()
        segments = [{"id": 1, "bytes": len(payload), "from": BASE, "until": END}] if entries else []
        (folder / "index.json").write_text(json.dumps({"lastSegment": int(bool(entries)), "segments": segments}))
        if entries:
            (folder / "1.jsonl").write_bytes(payload)

    def test_world_scope_and_observed_zero(self):
        self.stream(f"{WORLD}/api", [])
        self.stream("monitor", [
            {"kind": "heartbeat", "at": at, "source": {"slot": "api", "generation": WORLD}}
            for at in (BASE, END)
        ])
        event = {"at": BASE, "world": "unknown", "service": "api", "revision": "unknown",
                 "operation": "fixture", "classification": "internal_error", "code": None, "private": "omit-me"}
        self.stream("unknown/api", [event])
        scoped = runtime_logs(self.request, [WORLD], self.now)
        self.assertNotIn("unknown", scoped)
        self.assertEqual(scoped["services"]["api"]["records"], [])
        self.assertEqual(scoped["services"]["api"]["coverage"][0]["status"], "observed")
        self.assertEqual(scoped["services"]["worker"]["coverage"][0]["status"], "missing")
        with self.assertRaisesRegex(ValueError, "対象外の世界"):
            runtime_logs({**self.request, "worldId": OTHER}, [WORLD], self.now)
        all_worlds = runtime_logs(self.request, [WORLD, OTHER], self.now)
        self.assertEqual(all_worlds["services"]["api"]["records"], [])
        self.assertEqual(all_worlds["unknown"]["api"]["records"][0]["world"], "unknown")
        self.assertNotIn("omit-me", json.dumps(all_worlds))

    def test_unclean_end_leaves_unconfirmed_time_missing_even_after_restart(self):
        self.stream(f"{WORLD}/worker", [])
        start = self.now - dt.timedelta(minutes=1)
        at = lambda seconds: (start + dt.timedelta(seconds=seconds)).isoformat(
            timespec="milliseconds"
        ).replace("+00:00", "Z")
        self.request["until"] = at(300)
        self.now = start + dt.timedelta(minutes=5)
        for restart in (False, True):
            with self.subTest(restart=restart):
                controls = [
                    {"kind": kind, "at": at(seconds), "source": {"slot": "worker", "generation": generation}}
                    for kind, seconds, generation in (
                        [("start", 0, WORLD), ("heartbeat", 60, WORLD), ("heartbeat", 120, WORLD)]
                        + ([("start", 160, OTHER), ("heartbeat", 220, OTHER), ("stop", 270, OTHER)] if restart else [])
                    )
                ]
                self.stream("monitor", controls)
                view = runtime_logs(self.request, [WORLD], self.now)["services"]["worker"]
                expected = [(0, 120, "observed"), (120, 300, "missing")]
                if restart:
                    expected = [(0, 120, "observed"), (120, 160, "missing"),
                                (160, 270, "observed"), (270, 300, "missing")]
                self.assertEqual(view["records"], [])
                self.assertEqual(view["coverage"], [
                    {"from": at(a), "until": at(b), "status": status} for a, b, status in expected
                ])

    def test_removal_dropping_and_expiry(self):
        self.stream(f"{WORLD}/api", [])
        deleted = {"kind": "deleted", "stream": f"{WORLD}/api", "segment": 1,
                   "bytes": 250, "reason": "capacity", "from": BASE, "until": END}
        self.stream("monitor", [
            deleted, deleted,
            {"kind": "dropped", "world": WORLD, "service": "worker", "count": 4, "from": BASE, "until": END},
        ])
        view = runtime_logs(self.request, [WORLD], self.now)["services"]
        self.assertEqual(view["api"], {
            "records": [],
            "coverage": [{"from": BASE, "until": END, "status": "capacity_deleted"}],
        })
        self.assertEqual(view["worker"]["coverage"][0]["status"], "missing")
        expired = runtime_logs(self.request, [WORLD], self.now + dt.timedelta(hours=72))["services"]
        self.assertEqual(expired["api"]["coverage"][0]["status"], "expired")


if __name__ == "__main__":
    unittest.main()
