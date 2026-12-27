#!/usr/bin/env -S uv run --offline --no-config --script
# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""Foreground Mac session. Only local policy can supply an op reference."""

import base64
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

DIALOG = '''on run argv
    set answer to display dialog (item 1 of argv) with title "devvm · 1Password" buttons {"Deny", "Allow"} default button "Deny" cancel button "Deny" giving up after 60
    if not (gave up of answer) and (button returned of answer is "Allow") then return "allowed"
end run'''

# Pass only the public client source as argv. Reserve stdin for replies.
INSTALL = '''set -eu
umask 077
export PATH="$HOME/.local/state/nix/profiles/dotfiles/bin:$HOME/.local/bin:$PATH"
mkdir -p "$HOME/.local/bin" "$HOME/.cache/devvm-secrets"
cd "$HOME/.cache/devvm-secrets"
client=$HOME/.local/bin/devvm-secret
if [ "$(readlink "$client")" != "$PWD/client" ]; then
    [ ! -e "$client" ] && [ ! -L "$client" ] || exit 1
    ln -s "$PWD/client" "$client"
fi
tmp=$(mktemp ./secret.XXXXXX)
printf '%s' "$1" >"$tmp"
chmod 700 "$tmp"
mv -f "$tmp" secret.py
tmp=$(mktemp ./client.XXXXXX)
cat >"$tmp" <<'SH'
#!/bin/sh
# uv changes the environment before it starts the client.
export DEVVM_CALLER_PATH="$PATH" DEVVM_CALLER_VENV="${VIRTUAL_ENV-}"
exec "$HOME/.cache/devvm-secrets/secret.py" "$@"
SH
chmod 700 "$tmp"
mv -f "$tmp" client
exec ./secret.py --relay'''


def policy(vm):
    path = Path.home() / '.config/devvm/secrets' / vm
    if not path.exists():
        sys.exit(f'devvm: configure {path} first (see docs/devvm.md)')
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        sys.exit('devvm: expected your own private policy file (chmod 600)')
    fields = {}
    for line in path.read_text().splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r'(read|run) ([A-Z][A-Z0-9_]{0,63}) (op://[^/]+/[^/]+/.+)', line)
        if not match or not line.isprintable() or len(line) > 256:
            sys.exit('devvm: expected read|run NAME op://vault/item/field')
        mode, name, ref = match.groups()
        if name in fields or any(ref == value for _, value in fields.values()):
            sys.exit('devvm: duplicate name or reference')
        fields[name] = (mode, ref)
    if not fields:
        sys.exit('devvm: empty policy')
    return fields


def capture(argv):
    try:
        return subprocess.check_output(argv, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=70)
    except (OSError, subprocess.SubprocessError):
        return b''


def approve(vm, prompt):
    message = f'VM: {vm}\n{prompt}'
    return capture(['osascript', '-e', DIALOG, message]) == b'allowed\n'


def fetch(ref):
    value = capture(['op', 'read', '--no-newline', ref])
    if not value or len(value) > 32768 or b'\0' in value:
        return b''
    return base64.b64encode(value)


def serve(vm, fields):
    source = Path(__file__).with_name('devvm-op-guest').read_text()
    cmd = ['orb', 'run', '-m', vm, '-p=false', 'bash', '-ec', INSTALL, '_', source]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as guest:
        assert guest.stdout is not None and guest.stdin is not None
        try:
            if guest.stdout.readline(7) != b'ready\n':
                sys.exit('devvm: cannot start devvm-secret; check for another session or a conflicting command')
            manual, automatic = authorize(vm, fields)
            print(f'devvm: {vm} ready; Ctrl+C to stop sharing', flush=True)
            while request := guest.stdout.readline(80):
                if not request.endswith(b'\n'):
                    sys.exit('devvm: invalid request')
                reply = automatic.get(request, b'')
                if request in manual:
                    name, ref = manual[request]
                    if approve(vm, f'Release this value once?\n{name}: {ref}'):
                        reply = fetch(ref)
                guest.stdin.write(reply + b'\n')
                guest.stdin.flush()
        finally:
            if guest.poll() is None:
                guest.kill()
    sys.exit('devvm: VM disconnected; sharing stopped')


def authorize(vm, fields):
    grants = [f'{name}: {ref}' for name, (mode, ref) in fields.items() if mode == 'run']
    prompt = 'Allow all VM processes to use these fields until stopped?\n' + '\n'.join(grants)
    if not grants:
        prompt = 'Start a session with approval for each read?'
    if len(prompt) > 900 or not approve(vm, prompt):
        sys.exit('devvm: session denied or approval list too long')
    manual, automatic = {}, {}
    for name, (mode, ref) in fields.items():
        key = f'{mode} {name}\n'.encode()
        if mode == 'read':
            manual[key] = (name, ref)
        else:
            value = fetch(ref)
            if not value:
                sys.exit(f'devvm: cannot read {name}; no session started')
            automatic[key] = value
    return manual, automatic


if __name__ == '__main__':
    try:
        vm = sys.argv[1]
        if not re.fullmatch('[a-z0-9][a-z0-9-]*', vm) or vm == 'dev-base':
            sys.exit('devvm: invalid project VM')
        serve(vm, policy(vm))
    except KeyboardInterrupt:
        pass
    except (OSError, UnicodeError):
        sys.exit('devvm: policy or VM connection unavailable')
