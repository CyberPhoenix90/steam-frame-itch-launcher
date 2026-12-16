#!/bin/bash
# Builds the installer: dist/release/itch-frame-VERSION-setup.sh, one file with everything in it.
#   scripts/release.sh [--url ADDRESS]
# With the address the file will be downloaded from, also makes a small .desktop file that fetches it,
# checks it and runs it with a double click.
set -euo pipefail
cd "$(dirname "$0")/.."
url=
while (($#)); do case $1 in --url) url=${2:?--url needs an address}; shift 2;; *) echo "unknown option $1" >&2; exit 2;; esac; done
[[ -z $url || $url =~ ^https://[A-Za-z0-9._~/%+-]+$ ]] || { echo 'the address must be plain https' >&2; exit 2; }

version=$(node -p "require('./package.json').version")
electron_version=$(node -p "require('./package.json').devDependencies.electron")
electron=dist/electron-$electron_version-linux-arm64
if [[ ! -x $electron/electron ]]; then
  # @electron/get comes with electron and checks the download against the release's checksums.
  zip=$(node -e "require('@electron/get').downloadArtifact({version:'$electron_version',platform:'linux',arch:'arm64',artifactName:'electron'}).then(f=>console.log(f))")
  rm -rf "$electron"; mkdir -p "$electron"; unzip -q "$zip" -d "$electron"
fi

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$work/tree/app" dist/release
cp -a "$electron" "$work/tree/electron"
cp -a --parents src bin assets package.json "$work/tree/app/"
install -m 755 packaging/itch-frame.sh packaging/uninstall.sh "$work/tree/"
tar --create --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --directory "$work/tree" . | zstd -19 -T0 --quiet -o "$work/program"
checksum=$(sha256sum "$work/program" | cut -d' ' -f1)

rm -f dist/release/*
setup=dist/release/itch-frame-$version-setup.sh
sed -e "s/@VERSION@/$version/g" -e "s/@BUILD@/${checksum:0:8}/" -e "s/@CHECKSUM@/$checksum/" packaging/install.sh | cat - "$work/program" > "$setup"
chmod 755 "$setup"
if [[ -n $url ]]; then
  sum=$(sha256sum "$setup" | cut -d' ' -f1)
  cat > 'dist/release/Install itch.io launcher.desktop' <<EOF
[Desktop Entry]
Type=Application
Name=Install itch.io launcher
Icon=applications-games
Terminal=true
Exec=bash -c "mkdir -p ~/.cache && cd ~/.cache && curl -fL --proto =https -o itch-frame-setup.sh '${url//%/%%}' && echo $sum '*itch-frame-setup.sh' | sha256sum -c && bash itch-frame-setup.sh; rm -f itch-frame-setup.sh; echo; echo Press Enter to close.; read"
EOF
fi
(cd dist/release && sha256sum -- * > SHA256SUMS && ls -lh)
