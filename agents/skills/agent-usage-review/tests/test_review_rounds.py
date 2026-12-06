#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Behavioral tests for scripts/review-rounds.py."""

from __future__ import annotations

import json
import subprocess
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "review-rounds.py"


def message(role: str, at: float, start: float | None = None, calls: list[dict] | None = None, call_id: str | None = None) -> dict:
    body: dict = {"role": role}
    if start is not None:
        body["timestamp"] = int(start * 1000)
    if calls is not None:
        body["content"] = [{"type": "toolCall", **c} for c in calls]
    if call_id is not None:
        body["toolCallId"] = call_id
    iso = datetime.fromtimestamp(at, timezone.utc).isoformat().replace("+00:00", "Z")
    return {"type": "message", "timestamp": iso, "message": body}


def reviewer(call_id: str, agent: str = "reviewer") -> dict:
    return {"id": call_id, "name": "task", "arguments": {"tasks": [{"agent": agent, "task": "review"}]}}


class ReviewRoundsTest(unittest.TestCase):
    def run_script(self, sessions: dict[str, list[dict]], raw: str = "") -> tuple[str, str]:
        with tempfile.TemporaryDirectory() as root:
            for name, records in sessions.items():
                path = Path(root) / "project" / f"{name}.jsonl"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(raw + "".join(json.dumps(r) + "\n" for r in records))
            done = subprocess.run(
                ["uv", "run", "--script", str(SCRIPT), "--days", "2", "--root", root],
                capture_output=True, text=True, check=True,
            )
            return done.stdout, root

    def test_time_after_second_review_excludes_idle_and_ask_waits(self) -> None:
        t = time.time() - 3 * 3600
        reviewed = [
            message("user", t),
            message("assistant", t + 10, t, [reviewer("r1")]),  # 10s, 1st review
            message("toolResult", t + 100, call_id="r1"),
            message("assistant", t + 110, t + 100, [
                {"id": "r2", "name": "bash", "arguments": {"command": "codex exec --sandbox read-only 'review this diff'"}},
            ]),  # 100s, 2nd review
            message("toolResult", t + 200, call_id="r2"),
            message("assistant", t + 210, t + 200, [reviewer("r3", "security-reviewer")]),  # 100s, after 2nd
            message("toolResult", t + 300, call_id="r3"),
            message("assistant", t + 4010, t + 4000),  # 10s; the 3700s gap is idle
        ]
        plain = [
            message("user", t),
            message("assistant", t + 10, t, [{"id": "a1", "name": "ask", "arguments": {"html": "<form/>"}}]),
            message("toolResult", t + 510, call_id="a1"),
            message("assistant", t + 520, t + 510),  # 10s; the 500s ask wait is excluded
        ]
        out, root = self.run_script({"reviewed": reviewed, "plain": plain}, raw="{not json\n")
        # active = 220 + 20 = 240s, after the 2nd review = 110s
        self.assertIn("レビューを含むセッション: 1、レビュー呼出 中央値 3・最大 3", out)
        self.assertIn("全稼働の 46%", out)
        self.assertIn("main セッション: 2", out)
        for private in ("reviewed", "plain", "project", root):
            self.assertNotIn(private, out)

    def test_ordinary_commands_and_subagent_files_are_not_reviews(self) -> None:
        t = time.time() - 3 * 3600
        session = [
            message("user", t),
            message("assistant", t + 10, t, [
                {"id": "b1", "name": "bash", "arguments": {"command": "git log --oneline"}},
                {"id": "b2", "name": "task", "arguments": {"tasks": [{"agent": "scout", "task": "find review docs"}]}},
                {"id": "b3", "name": "write", "arguments": {"path": "notes.md", "content": "run codex exec for a security review"}},
            ]),
        ]
        subagent = [message("user", t), message("assistant", t + 10, t, [reviewer("s1"), reviewer("s2")])]
        out, _ = self.run_script({"one": session, "one/sub": subagent})
        self.assertIn("main セッション: 1", out)
        self.assertIn("レビューを含むセッション: 0", out)
        self.assertIn("全稼働の 0%", out)

    def test_no_sessions_reports_none(self) -> None:
        out, _ = self.run_script({})
        self.assertIn("(該当セッションなし)", out)


if __name__ == "__main__":
    unittest.main()
