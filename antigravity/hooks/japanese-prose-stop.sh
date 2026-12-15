#!/bin/bash
# Antigravity Stop adapter for Japanese prose review: only checks idle normal
# turn completions (NO_TOOL_CALL with fullyIdle != false) and translates a block
# into decision="continue".
set -euo pipefail
# shellcheck disable=SC1091 # path.sh is linted on its own
. "${BASH_SOURCE[0]%/*}/path.sh"

payload=$(cat)
reason_code=$(jq -r '.terminationReason // "NO_TOOL_CALL"' <<<"$payload")
fully_idle=$(jq -r 'if .fullyIdle == false then "false" else "true" end' <<<"$payload")
session_id=$(jq -r '.conversationId // empty' <<<"$payload")
cwd=$(jq -r '.cwd // "."' <<<"$payload")

if [ "$reason_code" != "NO_TOOL_CALL" ] || [ "$fully_idle" = "false" ] || [ -z "$session_id" ]; then
	printf '{"decision":"stop"}\n'
	exit 0
fi

hook_input=$(jq -n --arg id "$session_id" --arg cwd "$cwd" '{session_id: $id, cwd: $cwd}')
result=$(JAPANESE_PROSE_RUNTIME=agy "$HOME/dotfiles/scripts/japanese-prose-hook-stop" <<<"$hook_input")

if [ -z "$result" ]; then
	printf '{"decision":"stop"}\n'
	exit 0
fi

reason=$(jq -r '.reason // empty' <<<"$result")
if [ -z "$reason" ]; then
	printf '{"decision":"stop"}\n'
	exit 0
fi

jq -n --arg reason "$reason" '{decision: "continue", reason: $reason}'
