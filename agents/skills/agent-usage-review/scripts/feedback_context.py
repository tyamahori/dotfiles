#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Pick short, contiguous main turns. Never serialize session records or tool output."""

import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

# Exclude ambiguous turns rather than matching an answer to the wrong request.
PAIRS = """
WITH prompts AS (
    SELECT id, session_file, timestamp, lag(id) OVER w AS prev,
           lag(timestamp) OVER w AS start, lag(timestamp, 2) OVER w AS earlier,
           lead(timestamp) OVER w AS following
    FROM user_messages
    WINDOW w AS (PARTITION BY session_file ORDER BY timestamp, id)
), replies AS (
    SELECT p.id, p.prev, m.entry_id, m.provider, m.model, m.stop_reason,
           m.duration >= 0 AND m.timestamp + m.duration < p.timestamp AS completed,
           count(*) FILTER (WHERE m.stop_reason = 'stop') OVER (PARTITION BY p.id) AS answers,
           rank() OVER (PARTITION BY p.id ORDER BY m.timestamp DESC) AS position,
           count(*) OVER (PARTITION BY p.id, m.timestamp) AS simultaneous
    FROM prompts p JOIN messages m ON m.session_file = p.session_file
        AND m.timestamp > p.start AND m.timestamp <= p.timestamp
    WHERE p.timestamp BETWEEN ? AND ? AND p.start < p.timestamp
      AND (p.following IS NULL OR p.following > p.timestamp)
      AND m.agent_type = 'main' AND m.purpose IS NULL
      AND (p.earlier IS NULL OR p.earlier < p.start)
)
SELECT u.session_file, r.provider, r.model, q.entry_id, r.entry_id, u.entry_id, u.timestamp
FROM replies r JOIN user_messages u ON u.id = r.id JOIN user_messages q ON q.id = r.prev
WHERE r.position = 1 AND r.simultaneous = 1 AND r.completed AND r.stop_reason = 'stop'
      AND r.answers = 1 AND length(u.prose) BETWEEN 8 AND 360
ORDER BY u.timestamp DESC
"""

# Reject the whole turn, not just the matched line. The runner applies its own secret check too.
RESTRICTED = re.compile(
    r"https?://|@|(?:^|[\s`(])(?:/|~/)|/(?:Users|home)/|```|<[/!A-Za-z]|\$\$SEC|"
    r"[\x00-\x08\x0b-\x1f\x7f-\x9f]|[a-z0-9_-]{32,}|\b\d{3}[- ]?\d{3,4}[- ]?\d{4}\b|"
    r"password|passwd|token|secret|api[ _-]?key|private key|authorization|bearer|cookie|"
    r"パスワード|秘密鍵|認証情報|個人情報|トークン|社外秘|機密|送信禁止|外部送信|"
    r"暗証番号|認証コード|確認コード|ワンタイム|パスコード|復旧コード|(?:pin|otp|passcode|2fa|mfa)\b|"
    r"(?<!\d)\d{6,}(?!\d)|"
    r"(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)[\w-]{8,}", re.I,
)


def session_entries(root, filename, last):
    path = Path(filename)
    if path.suffix != '.jsonl' or not path.is_relative_to(root) or path.resolve() != path:
        return {}
    if not path.is_file() or path.stat().st_size > 32 * 1024 * 1024:
        return {}
    entries = {}
    with path.open() as lines:
        for line in lines:
            entry = json.loads(line)
            if 'id' not in entry:
                continue
            entries[entry['id']] = entry
            if entry['id'] == last:
                return entries
    return {}


def linked(entries, start, end, tools=False):
    current = entries[end].get('parentId')
    seen = set()
    while current != start:
        if current in seen:
            return False
        seen.add(current)
        entry = entries.get(current)
        if not entry:
            return False
        kind = entry.get('type')
        if kind == 'message' and tools:
            message = entry['message']
            if message.get('role') != 'toolResult' and not (
                message.get('role') == 'assistant' and message.get('stopReason') == 'toolUse'
            ):
                return False
        elif kind not in ('custom', 'model_usage', 'credential_pin', 'title_change', 'thinking_level_change'):
            return False
        current = entry.get('parentId')
    return True


def visible(entry, role):
    msg = entry['message']
    if entry['type'] != 'message' or msg['role'] != role:
        return ''
    parts = msg['content']
    if any(p['type'] not in ('text', 'thinking') for p in parts):
        return ''
    return '\n'.join(p['text'] for p in parts if p['type'] == 'text').strip()


def context(root, row):
    filename, provider, model, q, a, u, _ = row
    entries = session_entries(root, filename, u)
    if not entries or not linked(entries, a, u) or not linked(entries, q, a, tools=True):
        return None
    answer = entries[a]['message']
    if (answer.get('provider'), answer.get('model'), answer.get('stopReason')) != (provider, model, 'stop'):
        return None
    parts = (visible(entries[q], 'user'), visible(entries[a], 'assistant'), visible(entries[u], 'user'))
    if len(parts[2]) < 8 or parts[0] == parts[2]:
        return None
    if any(not value or len(value) > limit or RESTRICTED.search(value)
           for value, limit in zip(parts, (360, 1400, 360), strict=True)):
        return None
    return dict(zip(('request', 'answer', 'followup'), parts, strict=True))


def candidates(home, since, now):
    root = home / '.omp/agent/sessions'
    db = home / '.omp/stats.db'
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro', uri=True)) as conn:
        conn.execute('PRAGMA trusted_schema = OFF')
        rows = conn.execute(PAIRS, (since, now)).fetchall()
    for row in rows:
        filename, provider, model, *_, at = row
        if provider not in ('anthropic', 'openai-codex', 'google-ai-ultra', 'antigravity-cli'):
            continue
        if not isinstance(model, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}', model):
            continue
        try:
            packet = context(root, row)
        except (KeyError, TypeError, AttributeError, ValueError, OSError):
            continue
        if packet:
            digest = hashlib.sha256(json.dumps(packet, sort_keys=True).encode()).hexdigest()
            yield digest, filename, at, f'{provider}/{model}', packet
