#!/bin/sh
# Starts FolioDraw. Some systems (Ubuntu 24.04 and later) don't let apps
# outside a package create Chromium's sandbox; there it starts without it.
here="$(dirname "$(readlink -f "$0")")"
if unshare -Ur true 2>/dev/null; then
  exec "$here/foliodraw" "$@"
else
  exec "$here/foliodraw" --no-sandbox "$@"
fi
