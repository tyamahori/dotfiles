#!/bin/bash
# Antigravity SessionStart adapter: surface uncommitted repo-managed config
# rewrites and load the repository's gitignored AGENTS.local.md personal rules.
set -euo pipefail
# shellcheck disable=SC1091 # path.sh is linted on its own
. "${BASH_SOURCE[0]%/*}/path.sh"

payload=$(cat)
cwd=$(jq -r '.cwd // .workspacePaths[0] // "."' <<<"$payload" 2>/dev/null || printf '.')

clobber=$("$HOME/dotfiles/scripts/jbcontext-clobber-check" 2>/dev/null || true)
hook_input=$(jq -n --arg cwd "$cwd" '{cwd: $cwd}')
local_rules=$("$HOME/dotfiles/scripts/agents-local-context" <<<"$hook_input" 2>/dev/null || true)

combined=$(printf '%s\n\n%s' "$clobber" "$local_rules" | sed '/./,$!d')
combined=${combined%"${combined##*[![:space:]]}"}

if [ -z "$combined" ]; then
	printf '{}\n'
	exit 0
fi

jq -n --arg msg "$combined" '{injectSteps: [{systemMessage: {systemMessage: $msg}}]}'
