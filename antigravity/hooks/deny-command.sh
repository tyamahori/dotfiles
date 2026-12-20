#!/bin/bash
# Return a valid decision before agy's 10s deadline: a failed hook can be ignored.
set -o pipefail
# shellcheck source=antigravity/hooks/path.sh
source "$HOME/dotfiles/antigravity/hooks/path.sh"

if result=$(timeout -s KILL 7 "$HOME/.bun/bin/bun" "$HOME/dotfiles/scripts/deny-command-hook.ts" agy |
	jq -ces 'select(length == 1) | .[0] | select(.decision | IN("allow", "auto_approve", "ask", "deny"))'); then
	printf '%s\n' "$result"
else
	printf '%s\n' '{"decision":"deny","reason":"Antigravity command guard failed or timed out."}'
fi
