#!/bin/bash
# Sourced by setup and update-tools before they run any Node-based CLIs.
if [[ $OSTYPE == darwin* ]]; then
	export PNPM_HOME="${PNPM_HOME:-$HOME/Library/pnpm}"
else
	export PNPM_HOME="${PNPM_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/pnpm}"
fi
export PATH="$HOME/.npm-global/bin:$PNPM_HOME/bin:$PATH"

setup_node() {
	pnpm runtime set node latest -g || return $?
	# pnpm installs only node. Bootstrap npm and npx into the existing CLI prefix.
	local prefix="$HOME/.npm-global" current
	if [[ ! -x $prefix/bin/npm || ! -x $prefix/bin/npx ]]; then
		pnpm --package=npm@latest dlx npm install -g --prefix "$prefix" --ignore-scripts npm@latest || return $?
	fi
	current=$("$prefix/bin/npm" config get prefix) || return $?
	if [[ $current != "$prefix" ]]; then
		"$prefix/bin/npm" config set prefix "$prefix" --location=user
	fi
}
