#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""入力、重複排除、同一対象比較の実行可能な契約。"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "review-effectiveness.py"


def review(review_id, reviewer, target="private-target", at="2001-01-02T00:00:00Z"):
    return {
        "review_id": review_id,
        "target_id": target,
        "reviewer_id": reviewer,
        "completed_at": at,
        "route": "omp/task",
        "model": "provider/model",
        "findings": [],
        "elapsed_seconds": None,
        "tokens": None,
    }


def finding(ident, verdict="confirmed", adopted=None):
    return {"id": ident, "verdict": verdict, "adopted": adopted}


class EffectivenessTest(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)
        self.env = {**os.environ, "HOME": self.home.name}

    def run_cli(self, *args, data=None):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=data,
            text=True,
            capture_output=True,
            env=self.env,
            check=False,
        )

    def record(self, data):
        return self.run_cli("record", data=json.dumps(data))

    def test_comparison_counts_only_other_reviewers_and_preserves_missing_measurements(
        self,
    ):
        first = review("private-review-a", "private-reviewer-a")
        first["findings"] = [
            finding("shared", adopted=True),
            finding("unique"),
            finding("false", "false_positive", False),
            finding("unknown", "unverified"),
        ]
        first["elapsed_seconds"] = 0
        peer = review(
            "private-review-b", "private-reviewer-b", at="2000-12-31T00:00:00Z"
        )
        peer["findings"] = [finding("shared"), finding("other")]
        lone = review("private-review-c", "private-reviewer-c", "other-target")
        lone["model"] = "provider/other"
        lone["findings"] = [finding("only")]
        for row in (first, peer, lone):
            self.assertEqual(self.record(row).returncode, 0)
        out = self.run_cli("summary", "--since-ms", "978307200000")
        self.assertEqual(out.returncode, 0)
        self.assertIn(
            "omp/task\tprovider/model\t1\t4\t2\t1\t2\t1\t1\t1\t0 (1)\t未取得 (0)",
            out.stdout,
        )
        self.assertIn(
            "omp/task\tprovider/other\t1\t1\t1\t0\t0\t0\t対象なし\t0\t未取得 (0)\t未取得 (0)",
            out.stdout,
        )
        self.assertNotIn("private-", out.stdout)
        self.assertNotIn("shared", out.stdout)

    def test_retry_is_idempotent_but_conflicts_are_rejected(self):
        row = review("one", "reviewer")
        row["findings"] = [finding("f")]
        self.assertEqual(self.record(row).returncode, 0)
        self.assertEqual(self.record(row).returncode, 0)
        changed = {**row, "tokens": 1}
        self.assertNotEqual(self.record(changed).returncode, 0)
        self.assertNotEqual(self.record({**row, "review_id": "two"}).returncode, 0)
        out = self.run_cli("summary", "--since-ms", "0")
        self.assertIn("omp/task\tprovider/model\t1\t1\t1", out.stdout)

    def test_exact_token_sum_and_no_partial_report_on_database_failure(self):
        row = review("one", "reviewer")
        row["tokens"] = 1234567
        self.assertEqual(self.record(row).returncode, 0)
        out = self.run_cli("summary", "--since-ms", "0")
        self.assertIn("\t1234567 (1)", out.stdout)
        db = (
            Path(self.home.name)
            / ".local/state/agent-usage-review/review-effectiveness.sqlite3"
        )
        db.write_bytes(b"")
        out = self.run_cli("summary", "--since-ms", "0")
        self.assertNotEqual(out.returncode, 0)
        self.assertEqual(out.stdout, "")

    def test_snapshot_uses_its_days_window(self):
        now = datetime.now(timezone.utc)
        recent = review(
            "recent", "a", "target-a", (now - timedelta(hours=1)).isoformat()
        )
        old = review("old", "b", "target-b", (now - timedelta(days=30)).isoformat())
        old["model"] = "provider/old"
        self.assertEqual(self.record(recent).returncode, 0)
        self.assertEqual(self.record(old).returncode, 0)
        bin_dir = Path(self.home.name) / "bin"
        bin_dir.mkdir()
        (bin_dir / "jq").symlink_to(shutil.which("jq"))
        uv = bin_dir / "uv"
        uv.write_text(f'#!/bin/sh\nshift 2\nexec "{sys.executable}" "$@"\n')
        uv.chmod(0o755)
        env = {**self.env, "PATH": f"{bin_dir}:/usr/bin:/bin", "LC_ALL": "C"}
        snapshot = SCRIPT.parent / "snapshot.sh"
        result = subprocess.run(
            ["/bin/bash", str(snapshot), "--days", "7"],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0)
        section = result.stdout.split("### レビュー効果\n", 1)[1].split("### 制約", 1)[
            0
        ]
        self.assertIn("omp/task\tprovider/model\t1", section)
        self.assertNotIn("provider/old", section)

    def test_malformed_records_are_rejected_without_writes(self):
        base = review("one", "reviewer")
        invalid = [
            {**base, "extra": "private message"},
            {**base, "completed_at": "2001-01-02"},
            {**base, "completed_at": "9999-01-01T00:00:00Z"},
            {**base, "tokens": -1},
            {**base, "elapsed_seconds": True},
            {**base, "route": "private message"},
            {**base, "findings": [finding("x"), finding("x")]},
            {**base, "findings": [finding("x", "unverified", True)]},
            {**base, "findings": [finding("x", "wrong")]},
        ]
        for row in invalid:
            with self.subTest(row=row):
                self.assertNotEqual(self.record(row).returncode, 0)
        self.assertNotEqual(
            self.run_cli("record", data='{"review_id": 1, "review_id": 2}').returncode,
            0,
        )
        out = self.run_cli("summary", "--since-ms", "0")
        self.assertIn("記録なし", out.stdout)


if __name__ == "__main__":
    unittest.main()
