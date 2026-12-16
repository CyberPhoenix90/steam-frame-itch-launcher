#!/bin/bash
# Builds the installer and runs it on the Frame over SSH. Opens nothing there.
#   scripts/deploy-frame.sh [--fixtures]     also copy the test games to ~/.cache/itch-frame-fixtures
# The Frame's address is FRAME=user@host, or the one line in the file .frame here.
set -euo pipefail
cd "$(dirname "$0")/.."
frame=${FRAME:-$(cat .frame 2>/dev/null || true)}
[[ -n $frame ]] || { echo 'set FRAME=steamos@ADDRESS, or write it into .frame' >&2; exit 2; }
scripts/release.sh
rsync -a --mkpath dist/release/itch-frame-*-setup.sh "$frame:.cache/itch-frame-setup.sh"
if [[ ${1:-} == --fixtures ]]; then rsync -a --delete --mkpath dist/fixtures/ "$frame:.cache/itch-frame-fixtures/"; fi
ssh "$frame" 'bash ~/.cache/itch-frame-setup.sh; code=$?; rm -f ~/.cache/itch-frame-setup.sh; exit $code'
