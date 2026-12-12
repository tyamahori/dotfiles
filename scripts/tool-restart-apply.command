#!/bin/bash
# Opened in Terminal.app by update-tools run inside Herdr or Sheprd, where tool-restart --apply
# refuses to run because it restarts the sessions around it.
here=$(dirname "$(realpath "$0")")
"$here/tool-restart" --apply
# update-tools leaves the marker only when its brew upgrade succeeded and the restart alone held cleanup back.
marker=${XDG_STATE_HOME:-$HOME/.local/state}/update-tools/cleanup-after-restart
[ -e "$marker" ] || exit 0
if "$here/tool-restart" --cleanup-check; then
	brew cleanup --prune=all && rm -f "$marker"
else
	echo "tool-restart-apply: brew cleanup still waits for a restart; run update-tools again once it is done" >&2
fi
