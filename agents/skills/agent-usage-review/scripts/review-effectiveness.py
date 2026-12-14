#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""明示的に判定されたレビュー結果だけをローカルに記録・集計する。"""

import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

DB = Path.home() / ".local/state/agent-usage-review/review-effectiveness.sqlite3"
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}\Z")


def object_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def parse(data):
    required = {
        "review_id",
        "target_id",
        "reviewer_id",
        "completed_at",
        "route",
        "model",
        "findings",
        "elapsed_seconds",
        "tokens",
    }
    if not isinstance(data, dict) or set(data) != required:
        raise ValueError("record fields do not match schema")
    for key in ("review_id", "target_id", "reviewer_id"):
        if (
            not isinstance(data[key], str)
            or not data[key].strip()
            or len(data[key]) > 256
        ):
            raise ValueError(f"invalid {key}")
    for key in ("route", "model"):
        if not isinstance(data[key], str) or not NAME.fullmatch(data[key]):
            raise ValueError(f"invalid {key}")
    try:
        completed = datetime.fromisoformat(data["completed_at"].replace("Z", "+00:00"))
        if completed.tzinfo is None:
            raise ValueError("timezone required")
        completed_ms = int(completed.timestamp() * 1000)
    except (AttributeError, TypeError, ValueError, OverflowError, OSError) as exc:
        raise ValueError("invalid completed_at") from exc
    if completed > datetime.now(timezone.utc):
        raise ValueError("completed_at cannot be in the future")
    elapsed, tokens = data["elapsed_seconds"], data["tokens"]
    if elapsed is not None and (
        type(elapsed) not in (int, float)
        or not 0 <= elapsed <= 2**53 - 1
        or not math.isfinite(elapsed)
    ):
        raise ValueError("invalid elapsed_seconds")
    if tokens is not None and (type(tokens) is not int or not 0 <= tokens <= 2**53 - 1):
        raise ValueError("invalid tokens")
    if not isinstance(data["findings"], list):
        raise ValueError("invalid findings")
    findings, seen = [], set()
    for item in data["findings"]:
        if not isinstance(item, dict) or set(item) != {"id", "verdict", "adopted"}:
            raise ValueError("invalid finding fields")
        ident = item["id"]
        if (
            not isinstance(ident, str)
            or not ident.strip()
            or len(ident) > 256
            or ident in seen
        ):
            raise ValueError("invalid or duplicate finding id")
        if item["verdict"] not in ("confirmed", "false_positive", "unverified"):
            raise ValueError("invalid verdict")
        if item["adopted"] is not None and type(item["adopted"]) is not bool:
            raise ValueError("invalid adopted")
        if item["adopted"] is True and item["verdict"] != "confirmed":
            raise ValueError("only confirmed findings can be adopted")
        seen.add(ident)
        findings.append(
            {
                "id": digest(ident),
                "verdict": item["verdict"],
                "adopted": item["adopted"],
            }
        )
    findings.sort(key=lambda item: item["id"])
    return {
        "review_id": digest(data["review_id"]),
        "target_id": digest(data["target_id"]),
        "reviewer_id": digest(data["reviewer_id"]),
        "completed_ms": completed_ms,
        "route": data["route"],
        "model": data["model"],
        "findings": findings,
        "elapsed_seconds": elapsed,
        "tokens": tokens,
    }


def record(data):
    row = parse(data)
    DB.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.umask(0o077)
    with sqlite3.connect(DB) as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, target TEXT NOT NULL, reviewer TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(target, reviewer))"
        )
        db.execute("BEGIN IMMEDIATE")
        payload = json.dumps(
            row, sort_keys=True, separators=(",", ":"), allow_nan=False
        )
        existing = db.execute(
            "SELECT payload FROM reviews WHERE id = ?", (row["review_id"],)
        ).fetchone()
        if existing:
            if existing[0] != payload:
                raise ValueError("review_id already exists with different data")
            return
        try:
            db.execute(
                "INSERT INTO reviews VALUES (?, ?, ?, ?)",
                (row["review_id"], row["target_id"], row["reviewer_id"], payload),
            )
        except sqlite3.IntegrityError as exc:
            raise ValueError("reviewer already recorded for target") from exc


def measured(values):
    return f"{sum(values)} ({len(values)})" if values else "未取得 (0)"


def summary(since_ms):
    if not DB.exists():
        print("### レビュー効果\n\n(記録なし)")
        return
    with sqlite3.connect(f"file:{DB}?mode=ro", uri=True) as db:
        rows = [json.loads(row[0]) for row in db.execute("SELECT payload FROM reviews")]
    print("### レビュー効果\n")
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    rows = [row for row in rows if row["completed_ms"] <= now_ms]
    targets = defaultdict(list)
    for row in rows:
        targets[row["target_id"]].append(row)
    groups = defaultdict(list)
    for row in rows:
        if row["completed_ms"] >= since_ms:
            groups[(row["route"], row["model"])].append(row)
    if not groups:
        print("(期間内の記録なし)")
        return
    print(
        "経路\tモデル\tレビュー\t指摘\t確認済\t採用\t採用判定済\t誤検知\t独自確認\t比較可能レビュー\t時間秒 (計測件数)\tトークン (計測件数)"
    )
    for (route, model), group in sorted(groups.items()):
        findings = [finding for row in group for finding in row["findings"]]
        unique, comparable = 0, 0
        for row in group:
            peers = [
                other
                for other in targets[row["target_id"]]
                if other["reviewer_id"] != row["reviewer_id"]
            ]
            if peers:
                comparable += 1
                others = {
                    f["id"]
                    for peer in peers
                    for f in peer["findings"]
                    if f["verdict"] == "confirmed"
                }
                unique += sum(
                    f["verdict"] == "confirmed" and f["id"] not in others
                    for f in row["findings"]
                )
        elapsed = [
            row["elapsed_seconds"]
            for row in group
            if row["elapsed_seconds"] is not None
        ]
        tokens = [row["tokens"] for row in group if row["tokens"] is not None]
        print(
            f"{route}\t{model}\t{len(group)}\t{len(findings)}\t"
            f"{sum(f['verdict'] == 'confirmed' for f in findings)}\t"
            f"{sum(f['adopted'] is True for f in findings)}\t"
            f"{sum(f['adopted'] is not None for f in findings)}\t"
            f"{sum(f['verdict'] == 'false_positive' for f in findings)}\t"
            f"{unique if comparable else '対象なし'}\t{comparable}\t{measured(elapsed)}\t{measured(tokens)}"
        )
    print(
        "\n> 手入力した判定のみ。独自確認は同一対象に別レビューアーの記録がある場合だけ数える。時間・トークンは取得できた分だけ合計する。"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("record", help="標準入力の JSON を記録する")
    report = sub.add_parser("summary", help="指定時刻以降を集計する")
    report.add_argument("--since-ms", type=int, required=True)
    args = parser.parse_args()
    try:
        if args.command == "record":
            record(
                json.load(
                    sys.stdin,
                    object_pairs_hook=object_pairs,
                    parse_constant=lambda _: (_ for _ in ()).throw(
                        ValueError("invalid number")
                    ),
                )
            )
        else:
            summary(args.since_ms)
    except (ValueError, sqlite3.Error, OSError) as exc:
        print(f"review-effectiveness: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
