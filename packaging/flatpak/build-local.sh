#!/usr/bin/env bash
# Builds the CI test-build manifest update-sources.sh wrote, the way Flathub
# builds (offline), and installs it for this user:
#
#   packaging/flatpak/build-local.sh [bundle.flatpak]
#   flatpak run dev.fallwater.crosscurrent
#
# It builds the commit update-sources.sh pinned, fetched from GitHub, so push
# first. --sandbox cuts the network after the sources are downloaded: if the
# build tries to fetch anything it fails here, the same as on Flathub. With an
# argument it also writes a single-file bundle there (flatpak install --user
# <file>). Needs flatpak-builder. Remove the app with:
# flatpak uninstall --user dev.fallwater.crosscurrent
set -euo pipefail

BUNDLE=${1:+$(cd "$(dirname "$1")" && pwd)/$(basename "$1")}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK="${XDG_CACHE_HOME:-$HOME/.cache}/crosscurrent-flatpak"
mkdir -p "$WORK"
[ -f "$HERE/test-build.yml" ] || { echo "Run update-sources.sh first." >&2; exit 1; }

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
cd "$HERE"
flatpak-builder --user --install --force-clean --sandbox --install-deps-from=flathub \
  --state-dir="$WORK/state" --repo="$WORK/repo" "$WORK/build" test-build.yml
echo "Installed. Run it with: flatpak run dev.fallwater.crosscurrent"

if [ -n "$BUNDLE" ]; then
  flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
    "$WORK/repo" "$BUNDLE" dev.fallwater.crosscurrent
  ls -la "$BUNDLE"
fi
