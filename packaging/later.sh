#!/bin/bash
# Runs a command as soon as it succeeds: what needs Steam, asked for in desktop mode, where Steam does not listen.
#   later.sh PROGRAM [ARGUMENT]   instead of whatever was waiting before
#   later.sh --cancel
set -euo pipefail
name=itch-frame-later.service
file=$HOME/.config/systemd/user/$name
if [[ -e $file ]]; then
  systemctl --user disable --now --quiet "$name" || true
  rm -f "$file"
  systemctl --user daemon-reload
fi
[[ $1 != --cancel ]] || exit 0
mkdir -p "$(dirname "$file")"
cat > "$file" <<EOF
[Unit]
Description=Finish what the itch.io launcher needs Steam for
StartLimitIntervalSec=0

[Service]
Type=oneshot
Environment=ITCH_FRAME_LATER=1
ExecStart="$1" ${2:-}
ExecStartPost=systemctl --user disable --quiet $name
ExecStartPost=rm -f "$file"
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --quiet "$name"
systemctl --user start --no-block "$name"
