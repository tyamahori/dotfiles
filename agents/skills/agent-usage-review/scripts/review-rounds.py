#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""レビュー往復の指標: OMP main セッションのうち、2 回目のレビュー呼出以降に費やした稼働時間。

使い方: review-rounds.py [--days N] [--root DIR]
出力は集計値だけで、パス・session ID・プロジェクト名・本文は出さない。
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

REVIEW_AGENTS = {"reviewer", "cross-reviewer", "security-reviewer"}
REVIEW_COMMAND = re.compile(
    r"""(?:herdr\s+pane\s+run\s.*["'])?(?:codex\s+(?:review|exec)|claude\s+-p)\b"""
)
REVIEW_REQUEST = re.compile(r"""(?:bash\s+)?(?:\S*/)?send\.sh["']?\s.*?--tag(?:\s+|=)review-req(?:\s|$)""")
# これより長い間隔はユーザー不在か外部の待機であり、作業時間に数えない。
IDLE_SECONDS = 3600


def _is_review_command(command: str, code: str) -> bool:
    if "--record-only" not in command and REVIEW_REQUEST.match(command):
        return True
    if not REVIEW_COMMAND.match(command):
        return False
    # heredoc や複数行の引用では、依頼文がコマンドの行に収まらない。
    prompt = code if "<<" in code or command.count('"') % 2 or command.count("'") % 2 else command
    return re.search(r"review|security", prompt, re.IGNORECASE) is not None


def is_review(call: dict) -> bool:
    args = call.get("arguments") or {}
    if call.get("name") == "task":
        return any(t.get("agent") in REVIEW_AGENTS for t in args.get("tasks") or [] if isinstance(t, dict))
    # peer 名は待機や結果の記録にも現れる。依頼か直接起動のある tool call だけを数える。
    if call.get("name") not in ("bash", "eval"):
        return False
    is_eval = call["name"] == "eval"
    code = args.get("code" if is_eval else "command")
    if not isinstance(code, str):
        return False
    code = code[:4000].replace("\\\n", " ")
    for part in re.split(r"[\n;&|]", code):
        command = part.lstrip()
        if is_eval:
            command = re.sub(r"""^(?:await\s+)?sh(?:\(["']|`)""", "", command)
        if _is_review_command(command, code):
            return True
    return False


def epoch(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def parse_record(line: str, cutoff: float) -> tuple[dict, float] | None:
    try:
        record = json.loads(line)
    except json.JSONDecodeError:
        return None
    if record.get("type") != "message" or "timestamp" not in record:
        return None
    end = epoch(record["timestamp"])
    if end < cutoff:
        return None
    return record.get("message") or {}, end


def assistant_step(message: dict, end: float, previous: float, previous_tool: str | None) -> float:
    start = message.get("timestamp", end * 1000) / 1000
    gap = start - previous
    step = max(0.0, end - start)
    if 0 <= gap < IDLE_SECONDS and previous_tool != "ask":
        step += gap
    return step


def count_turn_reviews(message: dict, names: dict[str, str]) -> int:
    content = message.get("content")
    if not isinstance(content, list):
        return 0
    added = 0
    for call in content:
        if isinstance(call, dict) and call.get("type") == "toolCall":
            names[call.get("id")] = call.get("name")
            added += int(is_review(call))
    return added


@dataclass
class SessionAccumulator:
    names: dict[str, str] = field(default_factory=dict)
    previous: float | None = None
    previous_tool: str | None = None
    reviews: int = 0
    active: float = 0.0
    tail: float = 0.0

    def observe(self, message: dict, end: float) -> None:
        role = message.get("role")
        if role == "user":
            self.previous, self.previous_tool = end, None
            return
        if role == "toolResult":
            self.previous_tool = self.names.get(message.get("toolCallId") or "", self.previous_tool)
            return
        if role == "assistant" and self.previous is not None:
            step = assistant_step(message, end, self.previous, self.previous_tool)
            self.active += step
            if self.reviews >= 2:
                self.tail += step
            self.reviews += count_turn_reviews(message, self.names)
            self.previous, self.previous_tool = end, None


def session_stats(path: Path, cutoff: float) -> tuple[int, float, float]:
    """(レビュー呼出数, 稼働秒, 2 回目のレビュー呼出より後の稼働秒) を返す。

    稼働 = 各 assistant 応答の生成時間 + 直前の event からの間隔。間隔は 1 時間以上か
    ask の回答待ちなら数えない。
    """
    acc = SessionAccumulator()
    with path.open(encoding="utf-8", errors="replace") as lines:
        for line in lines:
            parsed = parse_record(line, cutoff)
            if parsed is not None:
                acc.observe(*parsed)
    return acc.reviews, acc.active, acc.tail


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--root", type=Path, default=Path.home() / ".omp/agent/sessions")
    args = parser.parse_args(argv)
    if args.days < 1:
        parser.error("--days must be a positive integer")
    midnight = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff = (midnight - timedelta(days=args.days - 1)).timestamp()

    # main セッションは <root>/<project>/<session>.jsonl。subagent は 1 階層深いので含まない。
    rows = [session_stats(f, cutoff) for f in args.root.glob("*/*.jsonl") if f.stat().st_mtime >= cutoff]
    active = sum(r[1] for r in rows)
    tail = sum(r[2] for r in rows)
    counts = [r[0] for r in rows if r[0]]

    print("### レビュー往復")
    print()
    print(
        "> OMP main のレビュー依頼（reviewer / cross-reviewer / security-reviewer の task、"
        "Herdr の review-req 送信、Codex・Claude のレビュー起動）を tool call 単位で数える。待機や記録、完了の確認は含めない。"
        "稼働は生成時間と 1 時間未満の間隔の和で、ask の回答待ちは除く。"
        "subagent 内の呼出とパス・ID は出さない。"
    )
    print()
    if not rows or active == 0:
        print("(該当セッションなし)")
        return
    print(f"- main セッション: {len(rows)}、稼働 {active / 3600:.1f}h")
    if counts:
        print(
            f"- レビューを含むセッション: {len(counts)}、レビュー呼出 中央値 {statistics.median(counts):g}・最大 {max(counts)}"
        )
    else:
        print("- レビューを含むセッション: 0")
    print(f"- 2 回目のレビュー呼出より後の稼働: {tail / 3600:.1f}h（全稼働の {tail / active:.0%}）")


if __name__ == "__main__":
    main()
