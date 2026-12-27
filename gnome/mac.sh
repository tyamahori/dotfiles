#!/bin/bash
# Invoked by scripts/gnome in the user's live Ubuntu session.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
state=$HOME/.local/state/ubuntu-mac
profile=$HOME/.local/state/nix/profiles/ubuntu-mac
launcher=$profile/bin/vicinae
icons=${XDG_DATA_HOME:-$HOME/.local/share}/icons
service=ubuntu-mac-vicinae.service
unit=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$service
config=$state/vicinae.json
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || { echo 'Another GNOME change is in progress' >&2; exit 1; }

fail() { echo "gnome: $*" >&2; exit 1; }
apply() { gjs -m "$here/mac.js" "$1" "$state" "$launcher" "$here/dusk.svg" "${ime-}"; }
themes=(WhiteSur WhiteSur-dark WhiteSur-cursors)
if [[ $1 == restore ]]; then
	apply restore
	if [[ -L $unit && $(readlink "$unit") == "$here/$service" ]]; then
		systemctl --user disable --now "$service"
	fi
	for name in "${themes[@]}"; do
		if [[ -L $icons/$name && $(readlink "$icons/$name") == "$profile/share/icons/$name" ]]; then
			unlink "$icons/$name"
		fi
	done
	unlink "$state/settings.json"
	exit 0
fi

[[ $1 == mac && -x $launcher ]] || fail 'run scripts/ubuntu-desktop mac first'
systemctl --user is-active --quiet graphical-session.target || fail 'no active graphical session'
if [[ -e $unit || -L $unit ]]; then
	[[ -e $state/settings.json && -L $unit && $(readlink "$unit") == "$here/$service" ]] || fail "existing unit: $unit"
elif "$launcher" ping >/dev/null 2>&1; then
	fail 'stop your other Vicinae instance first'
fi
for name in "${themes[@]}"; do
	[[ -f $profile/share/icons/$name/index.theme ]] || fail "missing theme: $name"
	if [[ -e $icons/$name || -L $icons/$name ]]; then
		[[ -e $state/settings.json && -L $icons/$name && $(readlink "$icons/$name") == "$profile/share/icons/$name" ]] || fail "existing theme: $icons/$name"
	fi
done
if [[ ! -e $config ]]; then
	cp "$here/vicinae.json" "$config"
fi
jq -e '.providers.clipboard.preferences.monitoring == false and .input_server.enabled == false' "$config" >/dev/null || fail "check clipboard and input settings in $config"
# Query the bus itself: fcitx5-remote can start a stopped Fcitx5 via D-Bus.
owner=$(gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
	--method org.freedesktop.DBus.NameHasOwner org.fcitx.Fcitx5)
ime=ibus
if [[ $owner == '(true,)' ]]; then
	ime=fcitx5
fi
# Validate shortcuts and save the restore point before creating the first link.
if [[ ! -e $state/settings.json ]]; then
	apply prepare
fi
mkdir -p "$icons"
for name in "${themes[@]}"; do
	[[ -L $icons/$name ]] || ln -sT "$profile/share/icons/$name" "$icons/$name"
done
apply mac
systemctl --user enable "$here/$service"
systemctl --user restart "$service"
