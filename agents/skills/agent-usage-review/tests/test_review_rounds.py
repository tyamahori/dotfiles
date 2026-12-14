#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Behavioral tests for scripts/review-rounds.py."""

from __future__ import annotations

import json
import subprocess
import sys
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
                [sys.executable, str(SCRIPT), "--days", "2", "--root", root],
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

    def test_review_requests_count_once_and_peer_activity_does_not_start_the_tail(self) -> None:
        t = time.time() - 3 * 3600
        commands = [
            "herdr agent wait sample-review-claude",
            "herdr agent get sample-review-claude",
            "cat sample-review-claude/findings",
            "spawn.sh claude sample-review-claude",
            "send.sh --tag review-req --record-only sample-review-claude",
            "send.sh --tag applied sample-review-claude",
            "send.sh --tag verified sample-review-claude",
            "echo 'codex exec review'",
        ]
        activity = [
            {"id": str(i), "name": "bash", "arguments": {"command": cmd, "i": "security review"}}
            for i, cmd in enumerate(commands)
        ]
        requests = [
            reviewer("cross", "cross-reviewer"),
            {"id": "peer", "name": "bash", "arguments": {
                "command": 'bash "$dir/send.sh" --tag review-req sample-review-claude && send.sh --tag=review-req peer',
            }},
            {"id": "direct", "name": "bash", "arguments": {"command": "herdr pane run   p 'codex exec review'"}},
            {"id": "cli", "name": "eval", "arguments": {"code": "await sh`claude -p 'review diff'`"}},
        ]
        session = [
            message("user", t),
            message("assistant", t + 10, t, activity),
            message("assistant", t + 20, t + 10, requests),
            message("assistant", t + 30, t + 20),
        ]
        out, _ = self.run_script({"one": session})
        self.assertIn("レビュー呼出 中央値 4・最大 4", out)
        self.assertIn("全稼働の 33%", out)

    def test_quoted_pane_name_does_not_hide_the_review_command(self) -> None:
        t = time.time() - 60
        commands = [
            """herdr pane run "my pane" 'codex exec review'""",
            '''herdr pane run 'my pane' "claude -p 'security check'"''',
            """herdr pane run "review pane" 'git status'""",
        ]
        calls = [{"id": str(i), "name": "bash", "arguments": {"command": cmd}} for i, cmd in enumerate(commands)]
        out, _ = self.run_script({"one": [message("user", t), message("assistant", t + 10, t, calls)]})
        self.assertIn("レビュー呼出 中央値 2・最大 2", out)

    def test_direct_review_launches_with_multiline_prompts(self) -> None:
        t = time.time() - 3 * 3600
        commands = [
            "codex exec -s read-only - <<'EOF'\nreview this diff\nEOF",
            "claude -p 'Please\nreview this diff'",
            "cat > prompt <<'EOF'\nreview this diff\nEOF\nherdr pane run p 'claude -p < prompt'",
            "cat > prompt <<'EOF'\nreview this diff\nEOF\nherdr agent wait sample-review-claude",
            "codex exec 'summarize' && herdr agent wait sample-review-claude",
        ]
        calls = [{"id": str(i), "name": "bash", "arguments": {"command": cmd}} for i, cmd in enumerate(commands)]
        out, _ = self.run_script({"one": [message("user", t), message("assistant", t + 10, t, calls)]})
        self.assertIn("レビュー呼出 中央値 3・最大 3", out)

    def test_no_sessions_reports_none(self) -> None:
        out, _ = self.run_script({})
        self.assertIn("(該当セッションなし)", out)


if __name__ == "__main__":
    unittest.main()
