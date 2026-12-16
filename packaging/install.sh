#!/bin/bash
# Installs the itch.io launcher on a Steam Frame, or updates it. This file holds the whole program.
#
#   bash itch-frame-setup.sh                 install or update
#   bash itch-frame-setup.sh --extract DIR   only unpack it, to look inside
#
# No root, no password, no Developer Mode. Everything goes into your home folder, which SteamOS updates
# leave alone:
#   ~/.local/lib/itch-frame        the program
#   ~/.local/share/itch-frame      your games, downloads and sign-in (never touched by this script)
#   ~/.local/bin/itch-frame        the command line
#   ~/.local/share/applications    "Uninstall itch.io launcher" in the desktop's menu
set -euo pipefail

version=@VERSION@ build=@BUILD@ checksum=@CHECKSUM@
name='itch.io launcher'
lib=$HOME/.local/lib/itch-frame
self=$(readlink -f "$0")

# Opened with a double click there is no terminal to write to.
if [[ ! -t 1 && -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]] && command -v kdialog >/dev/null; then window=1; else window=0; fi
say() { echo "$1"; }
die() {
  echo "$1" >&2
  ((window)) && kdialog --title "$name" --error "$1" >/dev/null 2>&1
  exit 1
}

unpack() {
  local start
  start=$(awk '/^__PROGRAM__$/ { print NR + 1; exit }' "$self")
  [[ $(tail -n "+$start" "$self" | sha256sum | cut -d' ' -f1) == "$checksum" ]] || die 'This installer is damaged or incomplete. Please download it again.'
  tail -n "+$start" "$self" | tar --extract --zstd --directory "$1"
}

case ${1:-} in
  '') ;;
  --extract) mkdir -p "${2:?--extract needs a folder}"; unpack "$2"; echo "unpacked into $2"; exit;;
  *) sed -n '2,5p' "$self" | cut -c3-; exit 2;;
esac

((EUID)) || die 'Please run this without sudo: it installs into your own home folder.'
[[ $(uname -m) == aarch64 ]] && grep -q '^VARIANT_ID="\?vr"\?$' /etc/os-release || die 'This is for the Steam Frame only.'
(($(df --output=avail -k "$HOME" | tail -1) > 1500000)) || die 'There is not enough free space: 1.5 GB is needed during the installation.'

say "Installing $name $version"
mkdir -p "$lib/versions"
staging=$(mktemp -d "$lib/versions/.new-XXXXXX")
trap 'rm -rf "$staging"' EXIT
chmod 755 "$staging"
unpack "$staging"
"$staging/itch-frame.sh" doctor || die 'The program does not run on this version of SteamOS. Nothing was changed.'

# The new version is complete before "current" points to it, so a failure leaves the old one in place.
target=$lib/versions/$version-$build
if [[ ! -d $target ]]; then mv -T "$staging" "$target"; fi
ln -sfn "versions/$version-$build" "$lib/.current"
mv -T "$lib/.current" "$lib/current"

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
ln -sfn "$lib/current/itch-frame.sh" "$HOME/.local/bin/itch-frame"
cat > "$HOME/.local/share/applications/itch-frame-uninstall.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Uninstall $name
Icon=$lib/current/app/assets/icon.png
Exec=$lib/current/uninstall.sh
Categories=Game;
EOF

# Older versions go, except one that is open right now; the next update takes that.
for old in "$lib"/versions/*/; do
  old=${old%/}
  [[ $old == "$target" ]] && continue
  # find also fails when a process ends while it looks, so only what it prints counts.
  in_use=$(find /proc -maxdepth 2 -name exe -uid "$EUID" -lname "$old/*" 2>/dev/null || true)
  [[ -n $in_use ]] || rm -rf "$old"
done

"$target/later.sh" --cancel # whatever an earlier run still had to do
if "$lib/current/itch-frame.sh" add-to-steam 2>/dev/null; then
  done="$name $version is installed. You find it in your Steam library, under Non-Steam."
else
  # In desktop mode Steam does not let programs into its library.
  "$target/later.sh" "$lib/current/itch-frame.sh" add-to-steam
  done="$name $version is installed. Now return to gaming mode: it appears in your Steam library by itself within a minute, under Non-Steam."
fi
say "$done"
((window)) && kdialog --title "$name" --msgbox "$done" >/dev/null 2>&1
exit 0
__PROGRAM__
