#!/bin/bash
# Translate Antigravity edit/write PostToolUse payloads into the shared
# lint-on-edit hook, feeding findings back on the edit step immediately.
set -euo pipefail
# shellcheck disable=SC1091 # path.sh is linted on its own
. "${BASH_SOURCE[0]%/*}/path.sh"

payload=$(cat)
if jq -e '(.toolCall.args.Path // .toolCall.args.TargetFile // "") | (contains("\n") or contains("\r") or contains("\u0000"))' <<<"$payload" >/dev/null 2>&1; then
	printf '{}\n'
	exit 0
fi

error_msg=$(jq -r '.error // empty' <<<"$payload")
file=$(jq -r '.toolCall.args.Path // .toolCall.args.TargetFile // empty' <<<"$payload")
cwd=$(jq -r '.cwd // "."' <<<"$payload")

if [ -n "$error_msg" ] || [ -z "$file" ]; then
	printf '{}\n'
	exit 0
fi

case "$file" in
	"~"/*) file="$HOME/${file#\~/}" ;;
	/*) ;;
	*) file="$cwd/$file" ;;
esac

hook_input=$(jq -n --arg file "$file" '{tool_input: {file_path: $file}}')
result=$("$HOME/dotfiles/scripts/lint-on-edit" <<<"$hook_input")
if [ -z "$result" ]; then
	printf '{}\n'
	exit 0
fi

reason=$(jq -r '.reason // empty' <<<"$result")
if [ -z "$reason" ]; then
	printf '{}\n'
	exit 0
fi

jq -n --arg out "File updated. $reason" '{overwriteResult: $out}'
