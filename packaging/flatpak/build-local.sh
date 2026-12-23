#!/usr/bin/env bash
# Builds the manifest update-sources.sh wrote, the way Flathub does (offline),
# and installs it for this user:
#
#   packaging/flatpak/build-local.sh [bundle.flatpak]
#   flatpak run xyz.chaosinc.stream
#
# It builds the commit update-sources.sh pinned, fetched from GitHub, so push
# first. --sandbox cuts the network after the sources are downloaded: if the
# build tries to fetch anything it fails here, the same as on Flathub. With an
# argument it also writes a single-file bundle there (flatpak install --user
# <file>). Needs flatpak-builder. Remove the app with:
# flatpak uninstall --user xyz.chaosinc.stream
set -euo pipefail

BUNDLE=${1:+$(cd "$(dirname "$1")" && pwd)/$(basename "$1")}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK="${XDG_CACHE_HOME:-$HOME/.cache}/cha0s-stream-flatpak"
mkdir -p "$WORK"
[ -f "$HERE/xyz.chaosinc.stream.yml" ] || { echo "Run update-sources.sh first." >&2; exit 1; }

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
cd "$HERE"
flatpak-builder --user --install --force-clean --sandbox --install-deps-from=flathub \
  --state-dir="$WORK/state" --repo="$WORK/repo" "$WORK/build" xyz.chaosinc.stream.yml
echo "Installed. Run it with: flatpak run xyz.chaosinc.stream"

if [ -n "$BUNDLE" ]; then
  flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
    "$WORK/repo" "$BUNDLE" xyz.chaosinc.stream
  ls -la "$BUNDLE"
fi
