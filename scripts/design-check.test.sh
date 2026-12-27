#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cli=$root/node_modules/.bin/impeccable
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
export HOME="$work" IMPECCABLE_OFFLINE=1
# A cached or downloaded engine would hide a missing platform package.
unset IMPECCABLE_BIN IMPECCABLE_HOME
export IMPECCABLE_DOWNLOAD_BASE=http://127.0.0.1:1

check() {
	local expected=$1 target=$2 status=0
	"$cli" detect --json "$target" >result.json || status=$?
	if [[ $status != "$expected" ]]; then
		printf '%s: expected exit %s, got %s\n' "$target" "$expected" "$status" >&2
		cat result.json >&2
		exit 1
	fi
}

printf '%s\n' 'h1 { color: #233742; }' >plain.css
check 0 ./plain.css
cat >gradient.css <<'CSS'
h1 {
  background: linear-gradient(90deg, #ff3399, #8833ff);
  background-clip: text;
  -webkit-background-clip: text;
  color: transparent;
}
CSS
check 2 ./gradient.css
grep -Fq 'gradient-text' result.json
check 1 ./missing.css
