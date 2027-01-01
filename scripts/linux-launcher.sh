#!/bin/sh
# Starts Crosscurrent. Chromium needs user namespaces for its sandbox, or a
# chrome-sandbox owned by root, and quits at once without either. Ubuntu 23.10
# and up block user namespaces for apps that have no AppArmor profile, and a
# folder unpacked from a tarball has neither, so start without the sandbox
# there. The AppImage's own launcher does the same.
app=$(dirname "$(readlink -f "$0")")

sandbox_works() {
  # Set up by hand: chown root chrome-sandbox && chmod 4755 chrome-sandbox
  [ -u "$app/chrome-sandbox" ] && [ "$(stat -c %u "$app/chrome-sandbox")" = 0 ] && return 0
  # Read first: newer Ubuntu lets the unshare command through but still not us.
  [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && return 1
  unshare -Ur true 2>/dev/null
}

sandbox_works || set -- --no-sandbox "$@"
exec "$app/crosscurrent-bin" "$@"
