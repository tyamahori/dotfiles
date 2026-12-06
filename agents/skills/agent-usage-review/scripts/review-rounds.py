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
from datetime import datetime, timedelta
from pathlib import Path

REVIEW_AGENTS = {"reviewer", "security-reviewer"}
REVIEW_COMMAND = re.compile(
    r"codex exec.*(review|security)|security[-_ ]review|SecurityReview|-review-(codex|claude|omp)"
)
# これより長い間隔はユーザー不在か外部の待機であり、作業時間に数えない。
IDLE_SECONDS = 3600


def is_review(call: dict) -> bool:
    args = call.get("arguments") or {}
    if call.get("name") == "task":
        return any(t.get("agent") in REVIEW_AGENTS for t in args.get("tasks") or [] if isinstance(t, dict))
    # write/edit の本文にもレビュー手順の文字列が出るので、起動コマンドだけを見る。
    if call.get("name") not in ("bash", "eval"):
        return False
    return bool(REVIEW_COMMAND.search(json.dumps(args, ensure_ascii=False)[:4000]))


def epoch(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def session_stats(path: Path, cutoff: float) -> tuple[int, float, float]:
    """(レビュー呼出数, 稼働秒, 2 回目のレビュー呼出より後の稼働秒) を返す。

    稼働 = 各 assistant 応答の生成時間 + 直前の event からの間隔。間隔は 1 時間以上か
    ask の回答待ちなら数えない。
    """
    names: dict[str, str] = {}
    previous: float | None = None
    previous_tool: str | None = None
    reviews = 0
    active = tail = 0.0
    with path.open(encoding="utf-8", errors="replace") as lines:
        for line in lines:
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if record.get("type") != "message" or "timestamp" not in record:
                continue
            message = record.get("message") or {}
            end = epoch(record["timestamp"])
            if end < cutoff:
                continue
            role = message.get("role")
            if role == "user":
                previous, previous_tool = end, None
            elif role == "toolResult":
                previous_tool = names.get(message.get("toolCallId") or "", previous_tool)
            elif role == "assistant" and previous is not None:
                start = message.get("timestamp", end * 1000) / 1000
                gap = start - previous
                step = max(0.0, end - start)
                if 0 <= gap < IDLE_SECONDS and previous_tool != "ask":
                    step += gap
                active += step
                if reviews >= 2:
                    tail += step
                content = message.get("content")
                for call in content if isinstance(content, list) else []:
                    if call.get("type") == "toolCall":
                        names[call.get("id")] = call.get("name")
                        reviews += is_review(call)
                previous, previous_tool = end, None
    return reviews, active, tail


def main(argv: list[str] | None = None) -> int:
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
        "> OMP main セッションのレビュー呼出（reviewer / security-reviewer の task、codex のレビュー起動）を数え、"
        "2 回目の呼出より後の稼働時間を出す。稼働は生成時間と 1 時間未満の間隔の和で、ask の回答待ちは除く。"
        "subagent 内の呼出とパス・ID は出さない。"
    )
    print()
    if not rows or active == 0:
        print("(該当セッションなし)")
        return 0
    print(f"- main セッション: {len(rows)}、稼働 {active / 3600:.1f}h")
    if counts:
        print(
            f"- レビューを含むセッション: {len(counts)}、レビュー呼出 中央値 {statistics.median(counts):g}・最大 {max(counts)}"
        )
    else:
        print("- レビューを含むセッション: 0")
    print(f"- 2 回目のレビュー呼出より後の稼働: {tail / 3600:.1f}h（全稼働の {tail / active:.0%}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
