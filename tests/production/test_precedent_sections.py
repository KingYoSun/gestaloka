import json
import runpy
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

MONITOR = Path(__file__).resolve().parents[2] / "infra/production/monitor"
with patch.object(sys, "path", [str(MONITOR), *sys.path]):
    from precedent_index import build

    lookup = runpy.run_path(str(MONITOR / "record-check.py"))["decision_sources"]


class PrecedentSections(unittest.TestCase):
    def test_speech_resolves_original_and_remote_amendments(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            control = root / "openclaw/control"
            ops = root / "openclaw/ops"
            control.mkdir(parents=True)
            ops.mkdir()
            archive = control / "handover.sqlite"
            db = sqlite3.connect(archive)
            db.execute(
                "CREATE VIRTUAL TABLE archive USING fts5(agent UNINDEXED,file UNINDEXED,part UNINDEXED,text,tokenize='trigram')"
            )
            docs = [
                ("owner-decisions.md", 1, "## Q-300 はじめ\n仮の扱い\n"),
                (
                    "owner-decisions.md",
                    2,
                    "確認した条件\n- Q-301 (owner): 別件の扱い\n",
                ),
                (
                    "owner-decisions.md",
                    3,
                    "## Q-399 別の相談（Q-300を引用）\n別件本文\n",
                ),
                ("owner-decisions.md", 4, "## Q-300 追記\n更新後の条件\n"),
                ("owner-decisions-delta.md", 1, "## Q-300 追記2\n追加の手続き\n"),
            ]
            db.executemany("INSERT INTO archive VALUES('main',?,?,?)", docs)
            db.commit()
            (ops / "precedent-topics.json").write_text(
                json.dumps([{"terms": ["苗床"], "decisions": ["Q-300"]}])
            )
            try:
                build(archive, control / "precedent-sections.sqlite")
                with patch.dict(lookup.__globals__, ROOT=root):
                    result = lookup(
                        "相談", None, ["以前の相談です。" * 100 + "苗床は使えますか"]
                    )
                    found = [
                        x["excerpt"]
                        for x in result["candidates"]
                        if "Q-300" in x.get("decisionIds", [])
                    ]
                    self.assertEqual(len(found), 4)
                    text = "".join(found)
                    for word in ["確認した条件", "更新後の条件", "追加の手続き"]:
                        self.assertIn(word, text)
                    self.assertNotIn("別件", text)
                    db.execute(
                        "INSERT INTO archive VALUES('main','owner-decisions-delta.md',2,'## Q-300 追記3 新しい条件')"
                    )
                    db.commit()
                    with self.assertRaises(ValueError):
                        lookup("", None, ["苗床"])
                    build(archive, control / "precedent-sections.sqlite")
                    self.assertIn(
                        "新しい条件",
                        "".join(
                            x["excerpt"]
                            for x in lookup("", None, ["苗床"])["candidates"]
                        ),
                    )
            finally:
                db.close()


if __name__ == "__main__":
    unittest.main()
