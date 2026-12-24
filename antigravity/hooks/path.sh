#!/bin/bash
# Augment launchd's bare GUI PATH (/usr/bin:/bin:/usr/sbin:/sbin) for /bin/sh
# hook execution in Antigravity.app without overriding caller-prepended entries
# or touching hermetic test PATHs that omit /usr/bin.
augment_agy_hook_path() {
	local padded=":${PATH:-}:"
	case "$padded" in
		*:/usr/bin:*) ;;
		*) return 0 ;;
	esac
	local before="${padded%%:/usr/bin:*}"
	local after="/usr/bin:${padded#*:/usr/bin:}"
	before="${before#:}"
	after="${after%:}"

	local extra="" dir pnpm_home="${XDG_DATA_HOME:-$HOME/.local/share}/pnpm"
	case "${OSTYPE:-}" in
		darwin*) pnpm_home="$HOME/Library/pnpm" ;;
	esac
	for dir in \
		"$HOME/.npm-global/bin" \
		"${PNPM_HOME:-$pnpm_home}/bin" \
		"$HOME/go/bin" \
		"$HOME/.local/bin" \
		"$HOME/.local/state/nix/profiles/dotfiles/bin" \
		"$HOME/.orbstack/bin" \
		"/nix/var/nix/profiles/default/bin" \
		"$HOME/.bun/bin" \
		"$HOME/.dotnet/tools" \
		"/opt/homebrew/bin" \
		"/usr/local/bin"; do
		if [ "$dir" = "$HOME/.orbstack/bin" ]; then
			[ -x "$dir/orb" ] || continue
		else
			[ -d "$dir" ] || continue
		fi
		case ":${before}:${extra}:${after}:" in
			*":$dir:"*) ;;
			*) extra="${extra:+$extra:}$dir" ;;
		esac
	done
	[ -n "$extra" ] || return 0
	if [ -n "$before" ]; then
		PATH="$before:$extra:$after"
	else
		PATH="$extra:$after"
	fi
	export PATH
}
augment_agy_hook_path
