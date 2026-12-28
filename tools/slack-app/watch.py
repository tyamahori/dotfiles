"""Read Slack's local Chromium snapshots without opening the live LevelDB."""

import json
import os
import re
import stat
import struct
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


BASE = Path.home() / 'Library/Application Support/Slack/IndexedDB'
LOGS = BASE / 'https_app.slack.com_0.indexeddb.leveldb'
BLOBS = BASE / 'https_app.slack.com_0.indexeddb.blob/2'
LIMIT = 32 << 20


def require(ok):
    if not ok:
        raise ValueError('unsupported cache format')


def read_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_size <= LIMIT)
        data = f.read(info.st_size)
        require(len(data) == info.st_size)
        return data


def varint(data, pos):
    value = 0
    for shift in range(0, 64, 7):
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError('invalid varint')


def batches(data):
    # LevelDB log records can span multiple 32 KiB blocks.
    parts = None
    for block in range(0, len(data), 32768):
        end = min(block + 32768, len(data))
        pos = block
        while pos + 7 <= end:
            size, kind = struct.unpack_from('<HB', data, pos + 4)
            pos += 7
            if not size and not kind:
                break
            require(kind in (1, 2, 3, 4) and pos + size <= end)
            # A FIRST header can exactly fill the block, leaving zero payload.
            require((parts is not None) == (kind in (3, 4)))
            if parts is None:
                parts = bytearray()
            parts.extend(data[pos:pos + size])
            pos += size
            if kind in (1, 4):
                yield parts
                parts = None
    require(parts is None)


def snapshots(logs):
    # Chromium external-object records, database 2, store 1, blob index 3.
    latest = {}
    for path, *_ in logs:
        for batch in batches(read_file(path)):
            count, = struct.unpack_from('<I', batch, 8)
            pos = 12
            for _ in range(count):
                op = batch[pos]
                require(op in (0, 1))
                size, pos = varint(batch, pos + 1)
                key = batch[pos:pos + size]
                pos += size
                length = 0
                if op:
                    length, pos = varint(batch, pos)
                start = pos
                pos += length
                require(pos <= len(batch))
                if not key.startswith(b'\0\2\1\3\1'):
                    continue
                n, i = varint(key, 5)
                require(i + n * 2 == len(key))
                match = re.fullmatch(r'persist:slack-client-(T[A-Z0-9]+)-([UW][A-Z0-9]+)',
                                     key[i:].decode('utf-16-be'))
                if not match:
                    continue
                if not op:
                    latest.pop(match.groups(), None)
                    continue
                number, i = varint(batch, start + 1)
                require(i <= pos)
                latest[match.groups()] = BLOBS / f'{number >> 8 & 255:02x}' / f'{number:x}'
            require(pos == len(batch))
    return latest


def decompress(data):
    # Blink wraps large values with a raw Snappy block (not a framed stream).
    require(data.startswith(b'\xff\x11\x02'))
    size, pos = varint(data, 3)
    require(size <= LIMIT)
    out = bytearray()
    while pos < len(data):
        tag = data[pos]
        pos += 1
        kind, length = tag & 3, tag >> 2
        if not kind:
            if length >= 60:
                width = length - 59
                length = int.from_bytes(data[pos:pos + width], 'little')
                pos += width
            length += 1
            require(pos + length <= len(data) and len(out) + length <= size)
            out.extend(data[pos:pos + length])
            pos += length
        else:
            width = 1 << (kind - 1)
            offset = int.from_bytes(data[pos:pos + width], 'little')
            pos += width
            if kind == 1:
                offset |= (tag & 224) << 3
                length = 4 + (length & 7)
            else:
                length += 1
            require(0 < offset <= len(out) and len(out) + length <= size)
            start = len(out) - offset
            while length:
                n = min(length, len(out) - start)
                out.extend(out[start:start + n])
                length -= n
    require(pos == len(data) and len(out) == size)
    return out


# V8 structured clone. Skip strings outside the selected metadata, including text.
END = {ord('o'): 123, ord('A'): 36, ord('a'): 64, ord(';'): 58, ord("'"): 44}


class Clone:
    def __init__(self, data):
        require(data.startswith(b'\xff\x15\xfe') and data[15:18] == b'\xff\x10o')
        self.data = data
        self.pos = 17

    def number(self):
        result, self.pos = varint(self.data, self.pos)
        return result

    def tag(self):
        while not self.data[self.pos]:
            self.pos += 1
        return self.data[self.pos]

    def project(self, fields):
        root = self.value(fields)
        if not isinstance(root, dict) or not all(isinstance(root.get(k), dict) for k in fields):
            raise ValueError('missing cache maps')
        return root

    def value(self, select=None, depth=0):
        require(depth < 100)
        tag = self.tag()
        self.pos += 1
        if tag in b'"cSB':
            n = self.number()
            start = self.pos
            self.pos += n
            require(self.pos <= len(self.data))
            if select is str and tag != 66:
                return self.data[start:self.pos].decode({34: 'latin1', 99: 'utf-16-le', 83: 'utf8'}[tag])
        elif tag in b'IU^':
            self.number()
        elif tag in b'ND':
            self.pos += 8
        elif tag in END:
            length = self.number() if tag in b'Aa' else None
            if tag == 65 and length is not None:
                for _ in range(length):
                    self.value(None, depth + 1)
            fields = select if tag == 111 and isinstance(select, dict) else None
            result = {} if fields is not None else None
            count = 0
            while self.tag() != END[tag]:
                key = self.value(str if fields is not None else None, depth + 1)
                count += 1
                if tag in b'oAa':
                    child = None
                    if fields is not None:
                        if not isinstance(key, str):
                            raise ValueError('invalid object key')
                        child = fields.get(key, fields.get('*'))
                    value = self.value(child, depth + 1)
                    if child is not None and result is not None:
                        require(key not in result)
                        result[key] = value
            self.pos += 1
            require(count == self.number())
            if length is not None:
                require(length == self.number())
            return result
        else:
            require(tag in b'_0TF-')
        return None


def identify(paths, workspace, channel):
    matches = []
    for key, path in paths.items():
        team = key[0]
        data = decompress(read_file(path))
        root = Clone(data).project({
            'teams': {team: {'id': str, 'name': str}},
            'channels': {'*': {'id': str, 'name': str, 'context_team_id': str}},
        })
        if root['teams'].get(team) != {'id': team, 'name': workspace}:
            continue
        for cid, item in root['channels'].items():
            if (re.fullmatch('[CG][A-Z0-9]+', cid) and item and item.get('id') == cid
                    and item.get('name') == channel and item.get('context_team_id') == team):
                matches.append((key, cid))
    if len(matches) != 1:
        sys.exit('slack-app: expected one cached workspace and channel; check names and Slack cache')
    return matches[0]


def timestamps(path, target, workspace, channel):
    (team, _), cid = target
    root = Clone(decompress(read_file(path))).project({
        'teams': {team: {'id': str, 'name': str}},
        'channels': {cid: {'id': str, 'name': str, 'context_team_id': str}},
        'messages': {cid: {'*': {'ts': str}}},
    })
    require(root['teams'][team] == {'id': team, 'name': workspace})
    require(root['channels'][cid] == {'id': cid, 'name': channel, 'context_team_id': team})
    messages = root['messages'].get(cid, {})
    require(isinstance(messages, dict))
    return {ts for ts, msg in messages.items()
            if re.fullmatch(r'[0-9]{10}\.[0-9]{6}', ts) and msg and msg.get('ts') == ts}


def stamp(path):
    info = path.lstat()
    return path, info.st_ino, info.st_size, info.st_mtime_ns


def logs():
    return tuple(stamp(p) for p in sorted(LOGS.glob('[0-9]*.log')))


def iso(micros):
    return datetime.fromtimestamp(micros // 1000000, timezone.utc).replace(microsecond=micros % 1000000).isoformat()


def watch(workspace, channel):
    previous = target = blob = path = None
    waiting = False
    start = time.time_ns() // 1000
    seen = set()
    failures = 0
    while True:
        posts = None
        try:
            current = logs()
            if current != previous:
                paths = snapshots(current)
                if target is None:
                    target = identify(paths, workspace, channel)
                # After compaction the same key may not appear until Slack persists it again.
                path = paths.get(target[0])
            try:
                version = stamp(path) if path is not None else None
                if version is not None and version != blob:
                    posts = timestamps(path, target, workspace, channel)
                    # A concurrent WAL append is picked up next cycle, even for another team.
                    require(stamp(path) == version)
            except FileNotFoundError:
                if blob is None:
                    raise
                version = posts = None
            previous = current
            failures = 0
        except (OSError, ValueError, IndexError, KeyError, TypeError, struct.error):
            # The WAL and external blob can change between reads. Never advance on a torn snapshot.
            previous = None
            failures += 1
            if failures == 3:
                sys.exit('slack-app: cache unavailable, changed target or unsupported snapshot; restart watch')
            time.sleep(0.25)
            continue

        if waiting != (version is None):
            waiting = version is None
            status = 'waiting for workspace cache' if waiting else 'workspace cache available again'
            print(f'slack-app: {status}', file=sys.stderr, flush=True)
        if posts is not None:
            now = time.time_ns() // 1000
            if blob is None:
                print(f'slack-app: watching ({len(posts)} cached)', file=sys.stderr, flush=True)
            else:
                for ts in sorted(posts - seen):
                    posted = int(ts.replace('.', ''))
                    if posted >= start:
                        print(json.dumps({'posted_at': iso(posted), 'observed_at': iso(now)}), flush=True)
            seen.update(posts)
            blob = version
        time.sleep(2)


if __name__ == '__main__':
    try:
        watch(*sys.argv[1:])
    except KeyboardInterrupt:
        sys.exit(130)
    except BrokenPipeError:
        sys.stdout = None
        sys.exit(1)
    except OSError:
        sys.exit('slack-app: cannot write watch output')
