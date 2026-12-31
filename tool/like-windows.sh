#!/bin/bash
# Runs a command with a temporary folder in which names differ by more than
# capitals, as on Windows. For Linux 6.13 and later, without special rights:
#   tool/like-windows.sh npx vitest run tests/unit/sync tests/unit/vault
set -e
exec unshare -rm bash -c '
  mount -t tmpfs -o casefold tmpfs /mnt
  mkdir /mnt/tmp
  chattr +F /mnt/tmp
  export TMPDIR=/mnt/tmp
  exec unshare -U --map-user="$0" --map-group="$1" -- "${@:2}"' "$(id -u)" "$(id -g)" "$@"
