#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Exercise the real index, conversation branches and cache without spending a model call."""

import io
import json
import os
import pty
import runpy
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'model-feedback.py'
sys.path.insert(0, str(SCRIPT.parent))
feedback = runpy.run_path(str(SCRIPT))
NOW = int(datetime(2026, 1, 4, 12).timestamp() * 1000)
DAY = 86400000


class FeedbackTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.sessions = self.home / '.omp/agent/sessions'
        self.sessions.mkdir(parents=True)
        self.stats = sqlite3.connect(self.home / '.omp/stats.db', isolation_level=None)
        self.addCleanup(self.stats.close)
        self.stats.executescript('''
            CREATE TABLE user_messages(id INTEGER PRIMARY KEY, session_file, timestamp, prose, entry_id);
            CREATE TABLE messages(session_file, timestamp, provider, model, agent_type, purpose, stop_reason, duration, entry_id);
        ''')
        self.state = self.home / '.local/state/agent-usage-review/model-feedback.sqlite3'
        self.state.parent.mkdir(parents=True)
        self.db = sqlite3.connect(self.state)
        self.addCleanup(self.db.close)
        self.calls = []

    def turn(self, i, answer='例の方法で完了しました。', reply='では、それを採用します。', provider='openai-codex',
             parent='a', duration=1, folder=None):
        path = (folder or self.sessions) / f'private-{i}.jsonl'
        t = NOW - i * 100
        request = f'非公開の作業{i}を調べて'
        model = 'claude-example' if provider == 'anthropic' else 'gpt-example'
        self.stats.executemany('INSERT INTO user_messages VALUES(NULL,?,?,?,?)',
                               [(str(path), t-50, request, 'q'), (str(path), t, reply, 'u')])
        self.stats.execute('INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)',
                           (str(path), t-10, provider, model, 'main', None, 'stop', duration, 'a'))
        def entry(key, prev, role, text, **extra):
            msg = {'role': role, 'content': [{'type': 'text', 'text': text}], **extra}
            if role == 'assistant':
                msg['content'].append({'type': 'thinking', 'thinking': 'do-not-send'})
            return json.dumps({'type': 'message', 'id': key, 'parentId': prev, 'message': msg})
        path.write_text('\n'.join([entry('q', None, 'user', request), entry('t', 'q', 'toolResult', 'sensitive tool result'),
                                   entry('a', 't', 'assistant', answer, provider=provider, model=model, stopReason='stop'),
                                   entry('u', parent, 'user', reply)]))
        return str(path)

    def judge(self, role, packets):
        self.calls.append((role, packets))
        return {'model': 'anthropic/claude-haiku-example' if role == 'smol' else 'openai-codex/gpt-example',
                'items': [{'id': i, 'task': 'research', 'difficulty': 'simple', 'confidence': 'high',
                           'reaction': 'accepted', 'quote': '採用します'} for i in range(1, len(packets)+1)]}

    def run_batch(self, now=NOW, judge=None):
        return feedback['evaluate'](self.db, self.home, now, judge or self.judge)

    def summary(self, since=0):
        out = io.StringIO()
        with redirect_stdout(out):
            feedback['report'](self.db, since)
        return out.getvalue()

    def test_weekly_budget(self):
        for i in range(1, 5):
            self.turn(i)
        self.run_batch()
        self.run_batch()
        self.assertEqual(len(self.calls), 1)
        role, packets = self.calls[0]
        self.assertEqual(role, 'smol')
        self.assertEqual(len(packets), 3)
        for hidden in ('private-', 'sensitive tool result', 'do-not-send', 'gpt-example'):
            self.assertNotIn(hidden, str(packets))
        self.assertIn('調査\t単純\topenai-codex/gpt-example\tanthropic/claude-haiku-example\t0\t3\t0\t0\t0', self.summary())
        self.assertNotIn('例の方法', str(list(self.db.iterdump())))
        self.run_batch(NOW + DAY)
        self.assertEqual([x['request'] for x in self.calls[1][1]], ['非公開の作業4を調べて'])
        self.assertNotIn('gpt-example', self.summary(NOW))

    def test_ambiguous_branches_interruption_and_secrets_never_reach_judge(self):
        self.turn(1, parent='q')
        self.turn(2, duration=11)
        self.turn(3, answer='password=fixture')
        self.turn(4, reply='メールは private@example.invalid です')
        self.turn(5, folder=self.home)
        self.turn(6, reply='ありがとう')
        self.turn(7, answer='長' * 1500)
        self.turn(10, answer='端末の暗証番号は 000000 です。')
        self.turn(11, reply='PIN は 1234 でした。')
        self.turn(12, answer='この確認コードは別の端末に届きます。')
        path = self.turn(8)
        self.stats.execute('INSERT INTO messages SELECT session_file,timestamp-1,provider,model,agent_type,purpose,stop_reason,duration,entry_id FROM messages WHERE session_file=?', (path,))
        self.run_batch()
        self.assertEqual(self.calls, [])
        self.turn(9, provider='anthropic')
        self.run_batch()
        self.assertEqual(self.calls[0][0], 'task')
        self.assertEqual(len(self.calls[0][1]), 1)

    def test_low_confidence_or_invented_evidence_is_not_praise(self):
        self.turn(1, reply='ありがとう。別の作業もお願い。')
        self.turn(2)
        def uncertain(role, packets):
            result = self.judge(role, packets)
            result['items'][0]['reaction'] = 'positive'
            result['items'][1]['confidence'] = 'low'
            return result
        self.run_batch(judge=uncertain)
        self.assertIn('\t0\t0\t0\t0\t2\n', self.summary())

    def test_duplicate_response_is_not_saved_or_retried(self):
        self.turn(1)
        self.turn(2)
        def malformed(role, packets):
            result = self.judge(role, packets)
            result['items'][1]['id'] = 1
            return result
        with self.assertRaises(ValueError):
            self.run_batch(judge=malformed)
        self.run_batch()
        self.run_batch(NOW + DAY)
        self.assertEqual(len(self.calls), 1)
        self.assertIn('評価結果なし 2件', self.summary())

    def test_review_launcher(self):
        launcher = Path(__file__).resolve().parents[4] / 'scripts/omp-review'
        omp = self.home / 'omp'
        omp.write_text('#!/bin/sh\nprintf "REVIEW %s\\n" "$*"\n')
        omp.chmod(0o700)
        env = {**os.environ, 'HOME': str(self.home), 'PATH': f'{self.home}:{os.environ["PATH"]}',
               'UV_PYTHON': sys.executable, 'UV_OFFLINE': '1'}
        command = [str(launcher), '--days', '14']

        def launch(keys):
            master, slave = pty.openpty()
            self.addCleanup(os.close, master)
            self.addCleanup(os.close, slave)
            with subprocess.Popen(command, cwd=self.home, stdin=slave, stdout=slave, stderr=subprocess.PIPE, env=env) as process:
                if keys:
                    os.write(master, keys)
                _, errors = process.communicate(timeout=5)
                self.assertEqual(process.returncode, 0, errors)
                self.assertNotIn('非公開', errors.decode())
            screen = os.read(master, 4096).decode()
            offer, _, prompt = screen.partition('REVIEW ')
            self.assertIn('過去14日', prompt)
            self.assertNotIn('非公開', prompt)
            return offer

        self.turn(1)
        self.run_batch()
        piped = subprocess.run(command, input='y\n3\n', text=True, capture_output=True, env=env, check=True)
        self.assertTrue(piped.stdout.startswith('REVIEW '))
        skipped = launch(b'\n')
        self.assertIn('表示して判定', skipped)
        self.assertNotIn('非公開', skipped)
        self.assertIn('非公開の作業1', launch(b'y\n\n'))
        self.assertIn('本人の判定 0件', self.summary())
        self.assertIn('モデル：方針採用 / 本人：手戻り', launch(b'y\n3\n'))
        self.assertIn('\t0\t0\t1\t0\t0\n', self.summary())
        self.assertEqual(launch(b''), '')
        self.db.execute('DROP TABLE samples')
        self.assertEqual(launch(b''), '')
        failed = subprocess.run([sys.executable, str(SCRIPT), '--offer', 'dialog'], env=env,
                                capture_output=True, text=True, timeout=5)
        self.assertNotEqual(failed.returncode, 0)
        self.assertNotIn('送信', failed.stderr)
        self.assertNotIn('再送', failed.stderr)

    def test_chat_comparison_keeps_excerpts_out_of_agent_output(self):
        self.turn(1)
        self.run_batch()
        output = io.StringIO()
        with patch.dict(os.environ, HOME=str(self.home)), patch.object(sys, 'argv', [str(SCRIPT), '--offer', 'dialog']), \
                patch('subprocess.run') as run, redirect_stdout(output):
            run.side_effect = [subprocess.CompletedProcess([], 0, reply) for reply in ('', 'y', '3', '')]
            feedback['main']()
            self.assertIn('本人の判定 0件', self.summary())
            feedback['main']()
            feedback['main']()
        self.assertEqual(output.getvalue(), '')
        declined, offer, vote, result = run.call_args_list
        for call in run.call_args_list:
            self.assertNotIn('非公開', str(call.args))
            self.assertTrue(call.kwargs['capture_output'])
        for call in (declined, offer):
            self.assertNotIn('非公開', call.kwargs['input'])
        self.assertIn('非公開の作業1', vote.kwargs['input'])
        self.assertNotIn('モデル：', vote.kwargs['input'])
        self.assertIn('モデル：方針採用 / 本人：手戻り', result.kwargs['input'])
        self.assertIn('\t0\t0\t1\t0\t0\n', self.summary())

    def test_private_terminal_comparison_prioritizes_user_without_another_request(self):
        self.turn(1)
        self.run_batch()
        master, slave = pty.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        with subprocess.Popen([sys.executable, str(SCRIPT), '--compare'], stdin=slave, stdout=slave,
                              env={**os.environ, 'HOME': str(self.home)}) as process:
            os.write(master, b'3\n')
            self.assertEqual(process.wait(timeout=5), 0)
        display = os.read(master, 4096).decode()
        self.assertIn('例の方法', display)
        self.assertIn('モデル：方針採用 / 本人：手戻り', display)
        out = self.summary()
        self.assertIn('\t0\t0\t1\t0\t0\n', out)
        self.assertNotIn('非公開', out)
        self.assertNotIn('採用します', out)


if __name__ == '__main__':
    unittest.main()
