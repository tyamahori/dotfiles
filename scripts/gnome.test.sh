#!/bin/bash
# Ubuntu GNOME integration test: real schemas and isolated per-user settings.
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export HOME="$work" XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data"
export GSETTINGS_BACKEND=keyfile XDG_CURRENT_DESKTOP=ubuntu:GNOME XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=test
export DBUS_SESSION_BUS_ADDRESS=unix:path="$work/no-bus" GIO_USE_VFS=local
profile=$work/.local/state/nix/profiles/ubuntu-mac
mkdir -p "$work/bin" "$work/config/systemd/user" "$profile/bin"
export PATH="$work/bin:$PATH"
ln -s /bin/false "$profile/bin/vicinae"
ln -s /bin/true "$work/bin/fcitx5-remote"
for name in WhiteSur WhiteSur-dark WhiteSur-cursors; do
	mkdir -p "$profile/share/icons/$name"
	touch "$profile/share/icons/$name/index.theme"
done
cat >"$work/bin/systemctl" <<'SH'
#!/bin/bash
set -eu
unit=$XDG_CONFIG_HOME/systemd/user/ubuntu-mac-vicinae.service
case $2 in
is-active) exit 0 ;;
enable) ln -sfT "$3" "$unit" ;;
restart) test -L "$unit" ;;
disable) unlink "$unit" ;;
*) exit 2 ;;
esac
SH
chmod +x "$work/bin/systemctl"
run() { dbus-run-session -- "$root/scripts/gnome" "$@"; }
wm=org.gnome.desktop.wm.keybindings
dock=org.gnome.shell.extensions.dash-to-dock
media=org.gnome.settings-daemon.plugins.media-keys
matrix=wsmatrix@martin.zurowietz.de
before="['one', '$matrix', 'two']"
gsettings set org.gnome.shell enabled-extensions "$before"
gsettings set "$dock" dash-max-icon-size 36
gsettings set "$media" custom-keybindings "['/local/test/']"
gsettings set org.gnome.desktop.input-sources sources "[('xkb', 'us')]"
gsettings set "$wm" switch-input-source "['<Control>space']"
if WAYLAND_DISPLAY='' run mac; then exit 1; fi
[[ ! -e $work/.local/state/ubuntu-mac/settings.json ]]
local_binding=$media.custom-keybinding:/local/test/
gsettings set "$local_binding" binding '<Alt>space'
if run mac; then exit 1; fi
[[ ! -L $work/data/icons/WhiteSur && ! -e $work/.local/state/ubuntu-mac/settings.json ]]
[[ $(gsettings get "$dock" dash-max-icon-size) == 36 ]]
gsettings reset "$local_binding" binding
# An unavailable bus must not be mistaken for a stopped Fcitx5.
if "$root/scripts/gnome" mac; then exit 1; fi
[[ ! -e $work/.local/state/ubuntu-mac/settings.json ]]
# An installed but stopped Fcitx5 must not take GNOME's shortcuts.
run mac
[[ $(gsettings get "$wm" switch-input-source) == "['<Control>space']" ]]
[[ $(gsettings get "$wm" switch-input-source-backward) == "['<Shift><Control>space']" ]]
# A running Fcitx5 already owns the name on the session bus.
dbus-run-session -- bash -eu -s -- "$root/scripts/gnome" <<'SH'
gjs -c 'const {Gio, GLib} = imports.gi;
Gio.bus_own_name(Gio.BusType.SESSION, "org.fcitx.Fcitx5", Gio.BusNameOwnerFlags.NONE, null, null, null);
new GLib.MainLoop(null, false).run();' &
trap 'kill "$!"' EXIT
gdbus wait --session --timeout 3 org.fcitx.Fcitx5
"$1" mac
SH
[[ $(gsettings get "$dock" dock-position) == "'BOTTOM'" ]]
[[ $(gsettings get org.gnome.shell enabled-extensions) == "['one', 'two']" ]]
[[ $(gsettings get "$wm" switch-input-source) == '@as []' ]]
[[ $(gsettings get "$wm" switch-input-source-backward) == '@as []' ]]
[[ $(gsettings get org.gnome.desktop.input-sources sources) == "[('xkb', 'us')]" ]]
[[ $(gsettings get "$media" custom-keybindings) == "['/local/test/', '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/ubuntu-mac/']" ]]
gsettings set org.gnome.shell enabled-extensions "['one', 'two', 'new']"
run restore
[[ $(gsettings get org.gnome.shell enabled-extensions) == "['one', '$matrix', 'two', 'new']" ]]
[[ $(gsettings get "$media" custom-keybindings) == "['/local/test/']" ]]
[[ $(gsettings get "$wm" switch-input-source) == "['<Control>space']" ]]
[[ $(gsettings get "$dock" dash-max-icon-size) == 36 ]]
[[ ! -L $work/data/icons/WhiteSur-dark && ! -L $work/config/systemd/user/ubuntu-mac-vicinae.service ]]
mkdir "$work/data/icons/WhiteSur"
if run mac; then exit 1; fi
[[ -d $work/data/icons/WhiteSur && ! -L $work/data/icons/WhiteSur ]]
printf 'GNOME: session guard, shortcut conflict, repeated apply, IME, extension and shortcut merge, restore, theme collision passed\n'
