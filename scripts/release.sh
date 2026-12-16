#!/bin/bash
# Builds what a GitHub release needs, in dist/release:
#   itch-frame-setup.sh             the installer, one file with everything in it
#   install-itch-launcher.desktop   downloads the latest release's installer and runs it, with a double click
# Both names stay the same in every release: the .desktop file asks GitHub for "latest".
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./package.json').version")
repository=$(node -p "require('./package.json').repository") # github:OWNER/NAME
url=https://github.com/${repository#github:}/releases/latest/download/itch-frame-setup.sh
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
install -m 755 packaging/{itch-frame,uninstall,later}.sh "$work/tree/"
tar --create --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --directory "$work/tree" . | zstd -19 -T0 --quiet -o "$work/program"
checksum=$(sha256sum "$work/program" | cut -d' ' -f1)

rm -f dist/release/*
setup=dist/release/itch-frame-setup.sh
sed -e "s/@VERSION@/$version/g" -e "s/@BUILD@/${checksum:0:8}/" -e "s/@CHECKSUM@/$checksum/" packaging/install.sh | cat - "$work/program" > "$setup"
chmod 755 "$setup"
cat > dist/release/install-itch-launcher.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Install itch.io launcher
Icon=applications-games
Terminal=true
Exec=bash -c "mkdir -p ~/.cache && cd ~/.cache && echo Downloading the itch.io launcher... && curl -fL --proto =https -o itch-frame-setup.sh $url && bash itch-frame-setup.sh; rm -f itch-frame-setup.sh; echo; echo Press Enter to close this window.; read"
EOF
(cd dist/release && sha256sum -- * > SHA256SUMS && ls -lh)
