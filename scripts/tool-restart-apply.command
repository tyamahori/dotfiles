#!/bin/bash
# Opened in Terminal.app by update-tools run inside Herdr or Sheprd, where tool-restart --apply
# refuses to run because it restarts the sessions around it.
exec "$(dirname "$(realpath "$0")")/tool-restart" --apply
