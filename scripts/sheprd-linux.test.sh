#!/bin/bash
# Ubuntu integration test: real debs, desktop entries and filesystem switches.
set -euo pipefail
installer=$(realpath "$(dirname "$0")/sheprd-linux")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
export HOME=$work/home XDG_DATA_HOME=$work/data
profile=$HOME/.local/state/nix/profiles/dotfiles/bin
mkdir -p "$profile"
ln -s "$(command -v jq)" "$profile/jq"
export FIXTURES=$work PATH="$work:/usr/bin:/bin"
root=$HOME/.local/opt/sheprd
launcher=$HOME/.local/bin/sheprd
desktop=$XDG_DATA_HOME/applications/org.sheprd.Sheprd.desktop
mkdir -p pkg/{DEBIAN,usr/bin,usr/share/{applications,icons/hicolor/scalable/apps}} "$HOME/.local/bin"
cat >curl <<'SH'
#!/bin/bash
set -eu
while [[ $1 != -o ]]; do shift; done
case $3 in
https://api.github.com/repos/sheprd-labs/sheprd/releases/latest) cp "$FIXTURES/release" "$2" ;;
https://github.com/sheprd-labs/sheprd/releases/download/v"$VERSION"/Sheprd-"$VERSION"-x86_64-unknown-linux-gnu.deb) cp "$FIXTURES/app.deb" "$2" ;;
*) exit 4 ;;
esac
SH
# The Ubuntu 24.04 CI image predates mv --exchange and may lack GNOME tools.
cat >./mv <<'SH'
#!/bin/bash
set -eu
if [[ $2 == --exchange ]]; then
	[[ ! -e $FIXTURES/interrupt ]] || exit 7
	if [[ $(/usr/bin/mv --help) != *--exchange* ]]; then
		/usr/bin/mv "$5" "$FIXTURES/old"
		/usr/bin/mv "$4" "$5"
		exec /usr/bin/mv "$FIXTURES/old" "$4"
	fi
fi
exec /usr/bin/mv "$@"
SH
chmod +x curl mv
if ! command -v desktop-file-install >/dev/null; then
	cat >desktop-file-install <<'SH'
#!/bin/bash
set -eu
sed "s|^Exec=.*|Exec=${3#--set-value=}|" "$4" >"${1#--dir=}/${4##*/}"
SH
	cat >desktop-file-validate <<'SH'
#!/bin/bash
grep -q "^Exec=" "$1"
SH
	cat >update-desktop-database <<'SH'
#!/bin/bash
test -s "$1/org.sheprd.Sheprd.desktop"
SH
	chmod +x desktop-file-{install,validate} update-desktop-database
fi
echo '<svg/>' >pkg/usr/share/icons/hicolor/scalable/apps/sheprd.svg
release() {
	export VERSION=$1
	printf '[Desktop Entry]\nName=Sheprd %s\nType=Application\nExec=sheprd %%u\nIcon=sheprd\n' "$VERSION" >"pkg/usr/share/applications/${desktop##*/}"
	printf 'Package: herdr-gpui\nVersion: %s-1\nArchitecture: amd64\nMaintainer: Test <test@example.org>\nDescription: Test GUI\n' "$VERSION" >pkg/DEBIAN/control
	for cmd in sheprd sheprd-{acp,automate,nearby,notify,remote-control} herdr-core; do
		printf '#!/bin/sh\necho %s\n' "$VERSION" >"pkg/usr/bin/$cmd"
		chmod +x "pkg/usr/bin/$cmd"
	done
	dpkg-deb --root-owner-group --build pkg app.deb
	sha=$(sha256sum app.deb)
	printf '{"tag_name":"v%s","prerelease":false,"draft":false,"assets":[{"name":"Sheprd-%s-x86_64-unknown-linux-gnu.deb","digest":"sha256:%s"}]}\n' "$VERSION" "$VERSION" "${sha%% *}" >release
}
release 20260101.1
printf 'personal\n' >"$launcher"
if "$installer"; then exit 1; fi
[[ $(<"$launcher") == personal && ! -e $root ]]
unlink "$launcher"
"$installer"
[[ $("$launcher") == 20260101.1 ]]
grep -Fxq "Exec=$launcher %u" "$desktop"
[[ -s $XDG_DATA_HOME/icons/hicolor/scalable/apps/sheprd.svg ]]
unlink app.deb
"$installer" update
unlink release
"$installer" check
# Adopt the manual installation, including its private clipboard tools.
unlink "$root/.version"
unlink "$desktop"
mv "$root/${desktop##*/}" "$desktop"
if "$installer" check; then exit 1; fi
echo clipboard >"$root/bin/wl-paste"
touch "$root/bin/obsolete"
release 20251231.1
if "$installer" update; then exit 1; fi
[[ $("$launcher") == 20260101.1 && ! -e $root/.version ]]
release 20260101.1
"$installer" update
[[ $(<"$root/.version") == 20260101.1 ]]
unlink "$desktop"
"$installer" update
grep -Fxq "Exec=$launcher %u" "$desktop"
release 20260102.1
cp app.deb good.deb
echo corrupt >>app.deb
if "$installer" update; then exit 1; fi
[[ $("$launcher") == 20260101.1 ]]
mv good.deb app.deb
touch interrupt
if "$installer" update; then exit 1; fi
[[ $("$launcher") == 20260101.1 ]]
grep -Fxq 'Name=Sheprd 20260101.1' "$desktop"
unlink interrupt
"$installer" update
grep -Fxq 'Name=Sheprd 20260102.1' "$desktop"
[[ ! -e $root/bin/obsolete ]]
[[ $("$launcher") == 20260102.1 && $("$HOME/.local/bin/sheprd-acp") == 20260102.1 ]]
[[ $(<"$root/bin/wl-paste") == clipboard ]]
release 20260101.1
if "$installer" update; then exit 1; fi
release 20260103.1
printf '# custom\n' >>"$desktop"
if "$installer" update; then exit 1; fi
[[ $("$launcher") == 20260102.1 ]]
grep -Fxq '# custom' "$desktop"
echo 'Sheprd: install, offline check, reuse, migration, checksum, downgrade and conflicts passed'
