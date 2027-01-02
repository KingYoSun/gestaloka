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
        self.stream("monitor", [{"kind": "heartbeat", "at": BASE, "source": {"slot": "api", "generation": WORLD}}])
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

    def test_removal_dropping_and_expiry(self):
        self.stream(f"{WORLD}/api", [])
        self.stream("monitor", [
            {"kind": "deleted", "stream": f"{WORLD}/api", "segment": 1,
             "bytes": 250, "reason": "capacity", "from": BASE, "until": END},
            {"kind": "dropped", "world": WORLD, "service": "worker", "count": 4, "from": BASE, "until": END},
        ])
        view = runtime_logs(self.request, [WORLD], self.now)["services"]
        self.assertEqual(view["api"]["coverage"][0]["status"], "capacity_deleted")
        self.assertEqual(view["worker"]["coverage"][0]["status"], "missing")
        expired = runtime_logs(self.request, [WORLD], self.now + dt.timedelta(hours=72))["services"]
        self.assertEqual(expired["api"]["coverage"][0]["status"], "expired")


if __name__ == "__main__":
    unittest.main()
