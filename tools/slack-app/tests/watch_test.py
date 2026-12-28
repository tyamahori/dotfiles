"""Exercise the installed form of the CLI against synthetic Chromium files."""

import json
import os
import select
import signal
import struct
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path


def integer(n):
    return bytes([n]) if n < 128 else bytes([128 | n & 127]) + integer(n >> 7)


def clone(value):
    if isinstance(value, str):
        raw = value.encode('ascii' if value.isascii() else 'utf-16-le')
        return (b'"' if value.isascii() else b'c') + integer(len(raw)) + raw
    return b'o' + b''.join(clone(k) + clone(v) for k, v in value.items()) + b'{' + integer(len(value))


def snapshot(home, number, posts, other=(), team='T12345678', name='一般', owner=None):
    base = home / 'Library/Application Support/Slack/IndexedDB'
    blobs = base / 'https_app.slack.com_0.indexeddb.blob/2/00'
    logs = base / 'https_app.slack.com_0.indexeddb.leveldb'
    for path in (blobs, logs):
        path.mkdir(parents=True, exist_ok=True)
    cid = 'C12345678'
    data = b'\xff\x15\xfe' + bytes(12) + b'\xff\x10' + clone({
        'teams': {team: {'id': team, 'name': '第二 Team'}},
        'channels': {cid: {'id': cid, 'name': name, 'context_team_id': owner or team}},
        'messages': {cid: {ts: {'ts': ts, 'text': 'PRIVATE'} for ts in posts},
                     'C87654321': {ts: {'ts': ts} for ts in other}},
    })
    # A single Snappy literal; publish the blob before appending the new WAL reference.
    blob = blobs / f'{number:x}'
    blob.write_bytes(b'\xff\x11\x02' + integer(len(data)) + b'\xf4' + struct.pack('<H', len(data)-1) + data)
    key = f'persist:slack-client-{team}-U12345678'
    raw = b'\0\2\1\3\1' + integer(len(key)) + key.encode('utf-16-be')
    batch = struct.pack('<QIB', number, 1, 1) + integer(len(raw)) + raw + bytes([2, 0, number])
    with (logs / '000003.log').open('ab') as f:
        if number == 1:
            # Leave exactly one header at the end of the first LevelDB block.
            padding = bytes(32768 - 14 - 18)
            filler = struct.pack('<QIBBB', 0, 1, 1, 1, 120) + integer(len(padding)) + padding
            f.write(struct.pack('<IHB', 0, len(filler), 1) + filler)
            f.write(struct.pack('<IHB', 0, 0, 2))
        f.write(struct.pack('<IHB', 0, len(batch), 4 if number == 1 else 1) + batch)
    return blob


def line(pipe):
    assert select.select([pipe], [], [], 8)[0], 'watch did not produce the expected event'
    return pipe.readline()


def run(home):
    env = dict(os.environ, HOME=str(home))
    cmd = ['./slack-app', 'watch', '--channel', '#一般', '--workspace', '第二 Team']

    def refuse(args):
        result = subprocess.run(args, env=env, capture_output=True, timeout=4)
        assert result.returncode in (1, 2) and not result.stdout and result.stderr
        assert all(s not in result.stderr for s in (b'PRIVATE', b'T12345678', b'Traceback'))

    refuse(cmd[:4])
    refuse(cmd + ['--channel', 'extra'])
    refuse(cmd)
    old = '1700000000.000001'
    initial = snapshot(home, 1, [old])
    refuse(cmd[:-1] + ['Other'])
    refuse(cmd[:3] + ['other'] + cmd[4:])
    with subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0) as proc:
        try:
            assert proc.stderr and proc.stdout
            assert b'1 cached' in line(proc.stderr)

            def post():
                micros = time.time_ns() // 1000
                return f'{micros // 1000000}.{micros % 1000000:06}'

            def check(ts, ahead=False):
                event = json.loads(line(proc.stdout))
                assert set(event) == {'posted_at', 'observed_at'}
                expected = datetime.fromtimestamp(int(ts[:10]), timezone.utc).replace(microsecond=int(ts[11:]))
                assert datetime.fromisoformat(event['posted_at']) == expected
                assert (datetime.fromisoformat(event['observed_at']) < expected) == ahead

            first = post()
            snapshot(home, 2, [old, '1700000000.000002', first], [post()])
            check(first)
            # Lose the WAL reference, then the old blob. A different team's
            # identically named channel must not take over the existing watch.
            logs = initial.parents[3] / 'https_app.slack.com_0.indexeddb.leveldb'
            (logs / '000003.log').unlink()
            second = post()
            snapshot(home, 7, [post()], team='T87654321')
            assert b'waiting for workspace cache' in line(proc.stderr)
            initial.with_name('2').unlink()
            future = f'{int(time.time()) + 3600}.000001'
            snapshot(home, 3, [future, first, second])
            assert b'available again' in line(proc.stderr)
            check(second)
            check(future, ahead=True)
            proc.send_signal(signal.SIGINT)
            stdout, stderr = proc.communicate(timeout=3)
            assert proc.returncode == 130 and not stdout and not stderr
        finally:
            if proc.poll() is None:
                proc.kill()
    (logs / '000003.log').unlink()
    snapshot(home, 3, [old])
    with subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            assert proc.stderr and proc.stdout
            assert b'watching' in line(proc.stderr)
            proc.stdout.close()
            initial.with_name('3').unlink()
            assert b'waiting for workspace cache' in line(proc.stderr)
            snapshot(home, 4, [f'{int(time.time()) + 60}.000001'])
            assert b'available again' in line(proc.stderr)
            assert proc.wait(timeout=6) == 1 and not proc.stderr.read()
        finally:
            if proc.poll() is None:
                proc.kill()
    snapshot(home, 4, [old], owner='T87654321')
    refuse(cmd)
    snapshot(home, 5, [old])
    blob = snapshot(home, 6, [old], team='T87654321')
    refuse(cmd)
    blob.write_bytes(b'\xff\x11\x02\x09\x16\x00\x00')
    refuse(cmd)


with tempfile.TemporaryDirectory() as work:
    run(Path(work))
print('slack-app: offline watch selection, delivery, deduplication, log rotation, blob recovery and stop passed')
