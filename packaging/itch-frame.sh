#!/bin/bash
# What Steam starts: opens the launcher window.
# Given arguments, runs the command line instead (itch-frame doctor).
here=$(dirname "$(readlink -f "$0")")
# Steam's overlay and runtime libraries are for games; Electron needs the system's own.
unset LD_PRELOAD LD_LIBRARY_PATH
if [[ $# -gt 0 ]]; then
  ELECTRON_RUN_AS_NODE=1 exec "$here/electron/electron" "$here/app/bin/cli.js" "$@"
fi
logs=$HOME/.local/share/itch-frame/logs
mkdir -p "$logs"
[[ -f $logs/launcher.log ]] && mv "$logs/launcher.log" "$logs/launcher.log.1"
exec "$here/electron/electron" "$here/app" >"$logs/launcher.log" 2>&1
