#!/bin/sh
# Runs the packaged Linux app against a made-up Cha0s Stream settings folder and
# checks that electron/moved.js brings it along. CI runs this on the tarball:
#
#   scripts/check-settings-move.sh dist/*.tar.gz
set -eu
work=$(mktemp -d)
mkdir "$work/app" "$work/config"
tar -xzf "$1" -C "$work/app" --strip-components=1
export XDG_CONFIG_HOME="$work/config"
old="$XDG_CONFIG_HOME/cha0s-stream"
new="$XDG_CONFIG_HOME/crosscurrent"
mkdir -p "$old/sounds"
echo '{"TWITCH_CHANNEL":"from_the_old_app"}' > "$old/config.json"
echo horn > "$old/sounds/horn.mp3"
cp -r "$old" "$work/before"
fail() { echo "FAILED: $1"; ls -laR "$XDG_CONFIG_HOME" | head -60; exit 1; }
run() { timeout -k 5 "$1" xvfb-run -a "$work/app/cha0s-stream" --disable-gpu "$2" || true; }

# A copy that holds the old folder stands in for the old app still being open.
run 30 "--user-data-dir=$old" & holder=$!
sleep 10
run 10 --second
[ ! -e "$new/config.json" ] || fail 'settings were copied while the old app was open'
wait "$holder" || true
pkill -f "$work/app" || true
rm -rf "$old" "$new"; cp -r "$work/before" "$old"

run 20 --first
grep -q from_the_old_app "$new/config.json" || fail 'config.json did not come along'
cmp "$old/sounds/horn.mp3" "$new/sounds/horn.mp3" || fail 'the sounds did not come along'
diff -r "$work/before/config.json" "$old/config.json" || fail 'the old settings changed'
echo 'Settings come along, and not while the old app is open.'
rm -rf "$work"
