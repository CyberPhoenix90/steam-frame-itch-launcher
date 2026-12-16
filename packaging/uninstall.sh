#!/bin/bash
# Removes the itch.io launcher.
#   uninstall.sh          asks what should happen to the games
#   uninstall.sh --keep   the games stay, and still start from Steam
#   uninstall.sh --all    the games go too, with their saves, and so does your itch.io sign-in
set -euo pipefail
name='itch.io launcher'
lib=$HOME/.local/lib/itch-frame data=$HOME/.local/share/itch-frame
itch=$lib/current/itch-frame.sh
if [[ ! -t 1 && -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]] && command -v kdialog >/dev/null; then window=1; else window=0; fi
die() { echo "$1" >&2; ((window)) && kdialog --title "$name" --error "$1" >/dev/null 2>&1; exit 1; }

question='Should the games you installed with it stay? They still start from your Steam library.'
case ${1:-} in
  --keep) all=0;;
  --all) all=1;;
  '')
    if ((window)); then
      answer=0; kdialog --title "Uninstall $name" --yes-label 'Keep the games' --no-label 'Delete games and saves' --cancel-label 'Cancel' --yesnocancel "$question" || answer=$?
    elif [[ -t 0 ]]; then
      read -rp "$question [Y = keep, n = delete them and their saves, c = cancel] " reply
      case ${reply,,} in ''|y|yes) answer=0;; n|no) answer=1;; *) answer=2;; esac
    else die 'Say --keep or --all.'; fi
    case $answer in 0) all=0;; 1) all=1;; *) exit 0;; esac;;
  *) sed -n '2,5p' "$0" | cut -c3-; exit 2;;
esac

# find also fails when a process ends while it looks, so only what it prints counts.
in_use=$(find /proc -maxdepth 2 -name exe -uid "$EUID" -lname "$lib/*" 2>/dev/null || true)
[[ -z $in_use ]] || die 'The launcher is still open. Close it first.'
"$itch" remove-from-steam || die 'Steam has to be running, outside desktop mode, so that the launcher can be taken out of your library.'
if ((all)); then
  "$itch" list | while read -r id _; do "$itch" remove "$id" </dev/null; done
  rm -rf "$data" "${XDG_CONFIG_HOME:-$HOME/.config}/itch-frame"
fi
rm -f "$HOME/.local/bin/itch-frame" "$HOME/.local/share/applications/itch-frame-uninstall.desktop"
rm -rf "$lib"
done="$name is removed."
((all)) || done+=" Your games are still in $data and in your Steam library."
echo "$done"
((window)) && kdialog --title "$name" --msgbox "$done" >/dev/null 2>&1
exit 0
