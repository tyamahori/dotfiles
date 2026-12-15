#!/bin/bash
# Propagate user toolchain PATH into the macOS gui/<uid> launchd domain
# while preserving any entries already configured via launchctl setenv.
set -euo pipefail

launchctl_bin=$(command -v launchctl || printf '/bin/launchctl')
current=$("$launchctl_bin" getenv PATH 2>/dev/null || true)
export PATH="${current:-/usr/bin:/bin:/usr/sbin:/sbin}"
# shellcheck disable=SC1091 # path.sh is linted on its own
. "${BASH_SOURCE[0]%/*}/path.sh"
if [ "$PATH" != "$current" ]; then
	exec "$launchctl_bin" setenv PATH "$PATH"
fi
