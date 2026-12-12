import json
import runpy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

monitor = Path(__file__).resolve().parents[2] / "infra/production/monitor"
with patch.object(sys, "path", [str(monitor), *sys.path]):
    evidence = runpy.run_path(str(monitor / "record-check.py"))["report_evidence"]


class ReportEvidence(unittest.TestCase):
    def test_log_only_matches_authorized_requests_without_returning_raw_output(self):
        parse = evidence.__globals__["request_errors"]
        lines = [
            '{"event":"judgment-material-result","requestId":"other","outcome":"error"}',
            '{"event":"judgment-material-result","requestId":"mine","outcome":"error"}',
            "POST /api/worlds/:id/session ResponseFormatError: [",
            '  "code": "unrecognized_keys",',
            '  "keys": [',
            '    "unknownKey"',
            "    at async #test (file:///app/packages/server/dist/runtime/test.js:1:1)",
            "  raw: private",
        ]
        events = list(
            parse(
                ["2026-01-01T01:00:00Z " + l for l in lines],
                {"mine": {"command": "update", "receivedAt": "now"}},
            )
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["unknownFields"], ["unknownKey"])
        self.assertEqual(events[0]["frames"], ["async #test"])
        self.assertNotIn("private", str(events))

    def test_account_uses_only_report_keys_and_keeps_them_private(self):
        world = "00000000-0000-4000-8000-000000000001"
        request = {
            "worldId": world,
            "reportId": "00000000-0000-4000-8000-000000000002",
            "account": True,
            "userId": "other",
            "identity": "other",
        }
        cfg = {"worldIds": [world]}
        read = Mock(
            side_effect=[
                "",
                json.dumps(
                    {"userKey": "member", "identityKey": "internal", "account": {}}
                ),
                '{"state":"active"}',
                "",
            ]
        )
        with patch.dict(evidence.__globals__, read_records=read, run=lambda *_: "api"):
            with self.assertRaises(ValueError):
                evidence(request, {"worldIds": []})
            read.assert_not_called()
            with self.assertRaises(ValueError):
                evidence(request, cfg)
            self.assertEqual(read.call_count, 1)
            result = evidence(request, cfg)
            self.assertEqual(
                read.call_args_list[-2].kwargs,
                {"database": "kratos", "identity": "internal"},
            )
            self.assertEqual(
                read.call_args.kwargs,
                {"database": "ory", "member": "member", "identity": "internal"},
            )
            self.assertEqual(
                result["account"],
                {"authentication": {"state": "active"}, "withdrawal": None},
            )
            self.assertNotIn("userKey", result)
            self.assertNotIn("identityKey", result)

    def test_only_reporter_commits_are_resolved_in_the_reports_graph(self):
        world = "00000000-0000-4000-8000-000000000001"
        report = "00000000-0000-4000-8000-000000000002"
        commit = "00000000-0000-4000-8000-000000000003"
        entries = [
            {"actorId": "visitor", "commitId": "other"},
            {"actorId": "author", "commitId": commit},
        ]
        read = Mock(
            return_value=json.dumps(
                {
                    "actorId": "author",
                    "graph": "graph",
                    "records": [{"entries": entries}],
                }
            )
        )
        changes = {
            "nodes": [{"kind": "event", "text": "作業の約束"}],
            "revisions": [{"count": 7}],
            "edges": [{"kind": "happen"}],
            "endEdges": [],
        }
        graph = Mock(
            return_value={
                "receipts": [
                    json.dumps(
                        {
                            "commitId": commit,
                            "at": 1,
                            "changes": changes,
                        }
                    )
                ]
            }
        )
        with patch.dict(evidence.__globals__, read_records=read, graph_read=graph):
            request = {"worldId": world, "reportId": report}
            cfg = {"worldIds": [world]}
            data = evidence(
                {**request, "terms": ["作業"], "since": "2026-01-01T00:00:00+09:00"},
                cfg,
            )
            self.assertEqual(json.loads(read.call_args.kwargs["terms"]), ["作業"])
            self.assertEqual(
                graph.call_args.kwargs, {"world": "graph", "ids": [commit]}
            )
            visitor, author = data["records"][0]["entries"]
            self.assertNotIn("confirmed", visitor)
            self.assertEqual(author["confirmed"]["changes"]["nodes"], changes["nodes"])
            data = evidence({**request, "commitId": commit}, cfg)
            self.assertEqual(
                data["records"][0]["entries"][1]["confirmed"]["changes"], changes
            )
