#!/bin/bash
# Translate Antigravity edit/write PreToolUse and PostToolUse payloads into the
# shared Japanese prose hook. PreToolUse never auto-allows edits outside the
# workspace roots, paths with control characters, or .env files: it returns
# "ask" so Antigravity's own confirmation remains in charge.
set -euo pipefail

payload=$(cat)
event=$(jq -r '.hookEventName // empty' <<<"$payload")

# Command substitution strips trailing newlines, so reject control characters in
# raw JSON before extracting path strings, and validate every present path field
# (Path and TargetFile) so one safe field cannot shadow another.
if jq -e '
	[ .toolCall.args.Path, .toolCall.args.TargetFile | select(. != null) ]
	| any((type != "string") or (. == "") or contains("\n") or contains("\r") or contains("\u0000"))
' <<<"$payload" >/dev/null 2>&1; then
	if [ "$event" = "PreToolUse" ]; then
		printf '{"decision":"ask"}\n'
	else
		printf '{}\n'
	fi
	exit 0
fi

session_id=$(jq -r '.conversationId // empty' <<<"$payload")
cwd=$(jq -r '.cwd // "."' <<<"$payload")
error_msg=$(jq -r '.error // empty' <<<"$payload")
file=$(jq -r '.toolCall.args.Path // .toolCall.args.TargetFile // empty' <<<"$payload")

canon_dir() {
	readlink -f "$1" 2>/dev/null || (cd -P "$1" 2>/dev/null && pwd -P)
}

canon_path() {
	local cursor=$1 tail="" parent base
	while [ ! -e "$cursor" ]; do
		if [ -L "$cursor" ]; then
			return 1
		fi
		parent=$(dirname "$cursor")
		[ "$parent" != "$cursor" ] || return 1
		tail="/$(basename "$cursor")$tail"
		cursor=$parent
	done
	base=$(readlink -f "$cursor" 2>/dev/null) || return 1
	if [ -n "$tail" ] && [ ! -d "$base" ]; then
		return 1
	fi
	printf '%s%s\n' "${base%/}" "$tail"
}

is_env_target() {
	local base_name
	base_name=$(printf '%s' "${1##*/}" | tr '[:upper:]' '[:lower:]')
	case "$base_name" in
		.env | .env.* | *.env) return 0 ;;
		*) return 1 ;;
	esac
}

in_workspace() {
	local target=$1 resolved root canon_root
	case "/$target/" in
		*/./* | */../*) return 1 ;;
	esac
	is_env_target "$target" && return 1
	resolved=$(canon_path "$target") || return 1
	is_env_target "$resolved" && return 1
	while IFS= read -r root; do
		[ -n "$root" ] || continue
		canon_root=$(canon_dir "$root") || continue
		if [ "$resolved" = "$canon_root" ] || [[ $resolved == "${canon_root%/}/"* ]]; then
			return 0
		fi
	done < <(jq -r --arg cwd "$cwd" 'if (.workspacePaths | type) == "array" and (.workspacePaths | length) > 0 then .workspacePaths[] else $cwd end' <<<"$payload")
	return 1
}

expand_path() {
	case "$1" in
		"") ;;
		"~"/*) printf '%s\n' "$HOME/${1#\~/}" ;;
		/*) printf '%s\n' "$1" ;;
		"./"*) printf '%s\n' "${cwd%/}/${1#./}" ;;
		*) printf '%s\n' "${cwd%/}/$1" ;;
	esac
}

all_targets_in_workspace() {
	local found=0 candidate full
	while IFS= read -r candidate; do
		[ -n "$candidate" ] || continue
		found=1
		full=$(expand_path "$candidate")
		in_workspace "$full" || return 1
	done < <(jq -r '.toolCall.args.Path // empty, .toolCall.args.TargetFile // empty' <<<"$payload")
	[ "$found" -eq 1 ]
}

file=$(expand_path "$file")

run_prose_hook() {
	[ -n "$session_id" ] || return 0
	case "$file" in
		*.md | *.markdown | *.txt) ;;
		*) return 0 ;;
	esac
	# shellcheck disable=SC1091 # path.sh is linted on its own
	. "${BASH_SOURCE[0]%/*}/path.sh"
	local hook_input
	hook_input=$(jq -n \
		--arg event "$event" \
		--arg session_id "$session_id" \
		--arg cwd "$cwd" \
		--arg file "$file" \
		'{hook_event_name: $event, session_id: $session_id, cwd: $cwd, tool_input: {file_path: $file}}')
	JAPANESE_PROSE_RUNTIME=agy "$HOME/dotfiles/scripts/japanese-prose-hook-edit" <<<"$hook_input" >/dev/null
}

case "$event" in
	PreToolUse)
		decision="ask"
		if all_targets_in_workspace; then
			decision="allow"
			run_prose_hook || true
		fi
		jq -n --arg d "$decision" '{decision: $d}'
		;;
	PostToolUse)
		if [ -z "$error_msg" ] && [ -n "$file" ]; then
			run_prose_hook || true
		fi
		printf '{}\n'
		;;
	*)
		printf '{}\n'
		;;
esac
