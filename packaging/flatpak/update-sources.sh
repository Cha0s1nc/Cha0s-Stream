#!/usr/bin/env bash
# Writes the Flathub manifest for one release from flatpak-template.yml:
#
#   packaging/flatpak/update-sources.sh v2.5.0
#
# Pins the app's source to that tag's commit (or a full commit sha, for a test
# build) and runs flatpak-node-generator on that commit's package-lock.json, so
# every npm package and the Electron zip are sources Flathub downloads before
# its offline build. Writes xyz.chaosinc.stream.yml and generated-sources.json
# here (both gitignored); copy them into the Flathub repo (FLATHUB.md). Rerun it
# for every release. Needs git, python3 and network.
set -euo pipefail

REF=${1:?usage: update-sources.sh <tag or commit>}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# Pinned, so a regeneration only changes when we move it.
FBT_COMMIT=9d86d336a39b9af38b86f114b6ce5820fe260f91
VENV=${XDG_CACHE_HOME:-$HOME/.cache}/cha0s-stream-flatpak-node-generator
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

if [ ! -x "$VENV/bin/flatpak-node-generator" ] || [ "$(cat "$VENV/.commit" 2>/dev/null)" != "$FBT_COMMIT" ]; then
  rm -rf "$VENV"
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install -q "git+https://github.com/flatpak/flatpak-builder-tools.git@$FBT_COMMIT#subdirectory=node"
  echo "$FBT_COMMIT" > "$VENV/.commit"
fi

COMMIT=$(git -C "$ROOT" rev-parse --verify "$REF^{commit}")
git -C "$ROOT" show "$COMMIT:package-lock.json" > "$WORK/package-lock.json"
git -C "$ROOT" show "$COMMIT:package.json" > "$WORK/package.json"
"$VENV/bin/flatpak-node-generator" npm "$WORK/package-lock.json" -o "$HERE/generated-sources.json"

sed "s|'@COMMIT@'|$COMMIT|" "$HERE/flatpak-template.yml" > "$HERE/xyz.chaosinc.stream.yml"
echo "Wrote xyz.chaosinc.stream.yml and generated-sources.json for $REF ($COMMIT)"
