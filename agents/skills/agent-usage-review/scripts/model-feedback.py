#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""週次の文脈評価。通常の集計と本人による照合ではモデルを呼ばない。"""

import argparse
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from collections import Counter, defaultdict
from contextlib import closing
from datetime import datetime
from pathlib import Path

from feedback_context import candidates

WEEK = 7 * 86400 * 1000
TASKS = dict(design='設計', research='調査', implementation='実装', review='レビュー', writing='文章', other='その他')
LEVELS = dict(simple='単純', complex='複雑', unknown='不明')
REACTIONS = dict(positive='好評', accepted='方針採用', correction='手戻り', new_request='要件追加', unknown='保留')


def judge(role, packets):
    result = subprocess.run(
        ['bun', 'run', '--config=/dev/null', '--no-install', '--no-env-file',
         str(Path(__file__).with_name('feedback-judge.ts')), role],
        input=json.dumps(packets, ensure_ascii=False), capture_output=True, text=True, timeout=30, check=True,
    )
    return json.loads(result.stdout)


def validated(result, role, packets):
    expected = 'anthropic/claude-haiku-' if role == 'smol' else 'openai-codex/gpt-'
    model, items = result['model'], result['items']
    if not re.fullmatch(expected + r'[\w.-]+', model) or not isinstance(items, list) or len(items) != len(packets):
        raise ValueError('invalid judge response')
    labels = {}
    for item in items:
        i = item['id']
        task, level, reaction = item['task'], item['difficulty'], item['reaction']
        if (type(i) is not int or not 1 <= i <= len(packets) or i in labels or task not in TASKS
                or level not in LEVELS or reaction not in REACTIONS or item['confidence'] not in ('low', 'high')):
            raise ValueError('invalid classification')
        quote = item['quote']
        if item['confidence'] != 'high' or not quote.strip() or quote not in packets[i-1]['followup']:
            reaction = 'unknown'
        labels[i] = (task, level, reaction, model)
    return labels


def evaluate(db, home, now, run=judge):
    db.execute('''CREATE TABLE IF NOT EXISTS samples(
        digest TEXT PRIMARY KEY, week TEXT NOT NULL, at INTEGER NOT NULL, author TEXT NOT NULL,
        task TEXT, level TEXT, reaction TEXT, judge TEXT, override TEXT)''')
    week = datetime.fromtimestamp(now / 1000).strftime('%G-W%V')
    if db.execute('SELECT 1 FROM samples WHERE week=?', (week,)).fetchone():
        return '今週は試行済み。再送なし。'
    batch, sources = {}, set()
    role = None
    for digest, session, at, author, packet in candidates(home, now - WEEK, now):
        if session in sources or digest in batch or db.execute('SELECT 1 FROM samples WHERE digest=?', (digest,)).fetchone():
            continue
        # One judge per batch. Keep the author anonymous and in a different model family.
        route = 'task' if author.startswith('anthropic/') else 'smol'
        if role is not None and route != role:
            continue
        role = route
        batch[digest] = (at, author, packet)
        sources.add(session)
        if len(batch) == 3:
            break
    if role is None:
        return '送信条件に合う未評価の会話なし。'

    # Commit before sending. Even a timeout or crash consumes the slot, never retry a possibly billed request.
    with db:
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT 1 FROM samples WHERE week=?', (week,)).fetchone():
            return '今週は試行済み。再送なし。'
        db.executemany('INSERT INTO samples(digest, week, at, author) VALUES(?,?,?,?)',
                       [(key, week, at, author) for key, (at, author, _) in batch.items()])
    packets = [packet for _, _, packet in batch.values()]
    labels = validated(run(role, packets), role, packets)
    with db:
        db.executemany('UPDATE samples SET task=?,level=?,reaction=?,judge=? WHERE digest=?',
                       [(*labels[i], key) for i, key in enumerate(batch, 1)])
    return f'{len(batch)}件を1回にまとめて評価。'


def report(db, since):
    groups = defaultdict(Counter)
    failed = corrected = 0
    for author, task, level, vote, override, model in db.execute(
        'SELECT author,task,level,reaction,override,judge FROM samples WHERE at>=?', (since,)
    ):
        if not model:
            failed += 1
            continue
        corrected += override is not None
        groups[TASKS[task], LEVELS[level], author, model][override or vote] += 1
    if failed:
        print(f'- 評価結果なし {failed}件（処理中または失敗。自動再送なし）。')
    if not groups:
        print('- 期間内の評価なし。判定保留。')
        return
    print(f'> 抽出した会話のみ。本人の判定 {corrected}件を優先。方針採用・要件追加・保留は好評に含めない。\n')
    print('作業', '難易度', '回答モデル', '評価モデル', *REACTIONS.values(), sep='\t')
    for key, counts in sorted(groups.items()):
        print(*key, *(counts[k] for k in REACTIONS), sep='\t')


# Pass excerpts only via stdin, never through the command line or the agent's output.
DIALOG = """
ObjC.import('Foundation');
function run(argv) {
    const app = Application.currentApplication();
    app.includeStandardAdditions = true;
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    const text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
    const options = {withTitle: '利用量レビュー：本人照合', givingUpAfter: 90};
    if (argv[0] === 'offer') {
        options.buttons = ['スキップ', '会話を表示'];
        options.defaultButton = 'スキップ';
    } else if (argv[0] === 'vote') {
        options.defaultAnswer = '';
        options.buttons = ['スキップ', '決定'];
        options.defaultButton = '決定';
    } else {
        options.buttons = ['OK'];
    }
    try {
        const result = app.displayDialog(text, options);
        if (result.gaveUp) return 'stop';
        if (result.buttonReturned === 'スキップ') return '';
        return argv[0] === 'offer' ? 'y' : (result.textReturned || '');
    } catch (err) {
        if (err.errorNumber === -128) return 'stop';
        throw err;
    }
}
"""


def dialog(kind, message):
    result = subprocess.run(['/usr/bin/osascript', '-l', 'JavaScript', '-e', DIALOG, kind],
                            input=message, capture_output=True, text=True, check=True, timeout=100)
    return result.stdout.strip()


def terminal(kind, message):
    # input(prompt) can write the prompt to redirected stderr.
    if kind == 'result':
        print(message)
        return ''
    print(message, end=' [y/N] ' if kind == 'offer' else '', flush=True)
    return input().strip().lower()


def compare(db, home, now, offer):
    show = dialog if offer == 'dialog' else terminal
    if show is terminal and (not sys.stdin.isatty() or not sys.stdout.isatty()):
        raise ValueError('interactive terminal required')
    pending = {key: (at, vote) for key, at, vote in db.execute('''
        SELECT digest,at,reaction FROM samples WHERE reaction IS NOT NULL AND override IS NULL
        ORDER BY at DESC LIMIT 3''')}
    if not pending:
        if not offer:
            print('未照合の評価なし。')
        return
    choices = {str(i): key for i, key in enumerate(REACTIONS, 1)}
    labels = '  '.join(f'{i}: {REACTIONS[key]}' for i, key in choices.items())
    confirmed = not offer
    for digest, _, _, _, packet in candidates(home, min(at for at, _ in pending.values()), now):
        if digest not in pending:
            continue
        if not confirmed:
            question = f'未照合の会話を最大{len(pending)}件、この画面に表示して判定しますか？'
            if show('offer', question) != 'y':
                return
            confirmed = True
        text = f"\n依頼：{packet['request']}\n回答：{packet['answer']}\n次の発言：{packet['followup']}\n{labels}\n"
        prompt = text + 'あなたの判定（番号を入力、空欄でスキップ）：'
        choice = show('vote', prompt)
        if choice == 'stop':
            return
        _, vote = pending.pop(digest)
        if choice in choices:
            override = choices[choice]
            with db:
                db.execute('UPDATE samples SET override=? WHERE digest=?', (override, digest))
            result = f'モデル：{REACTIONS[vote]} / 本人：{REACTIONS[override]}'
            if show('result', result) == 'stop':
                return
        if not pending:
            break
    if pending and not offer:
        print(f'元の会話を確認できない評価：{len(pending)}件。')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--since-ms', type=int, default=0)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--evaluate', action='store_true')
    mode.add_argument('--compare', action='store_true')
    mode.add_argument('--offer', choices=('terminal', 'dialog'))
    args = parser.parse_args()
    home = Path.home()
    cache = home / '.local/state/agent-usage-review/model-feedback.sqlite3'
    if not args.evaluate and not cache.is_file():
        if not args.offer:
            print('- 保存済みの文脈評価なし。')
        return
    os.umask(0o077)
    now = time.time_ns() // 1_000_000
    if args.evaluate:
        cache.parent.mkdir(parents=True, exist_ok=True)
    comparing = args.compare or args.offer
    mode = 'rwc' if args.evaluate else 'rw' if comparing else 'ro'
    with closing(sqlite3.connect(cache.as_uri() + '?mode=' + mode, uri=True)) as db:
        db.execute('PRAGMA trusted_schema = OFF')
        if args.evaluate:
            print('-', evaluate(db, home, now))
        if comparing:
            compare(db, home, now, args.offer)
        else:
            report(db, args.since_ms)


if __name__ == '__main__':
    try:
        main()
    except EOFError:
        sys.exit('本人照合の入力を終了しました。')
    except (KeyError, ValueError, AttributeError, TypeError, OSError, sqlite3.Error, subprocess.SubprocessError):
        sys.exit('文脈評価を処理できません。')
