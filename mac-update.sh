#!/bin/sh
# All paths are passed as argv. The staged copy is on the installation volume.
set -eu
oldpid=$1
target=$2
stage=$3
dmg=$4
i=0
while [ "$i" -lt 60 ]; do
  i=$((i+1))
  if ! kill -0 "$oldpid" 2>/dev/null; then break; fi
  sleep 1
done
if kill -0 "$oldpid" 2>/dev/null; then exit 1; fi
if ! /bin/mv "$target" "$stage/previous.app"; then
  /usr/bin/open "$dmg"
  exit 1
fi
if /bin/mv "$stage/new.app" "$target" && /usr/bin/open "$target"; then
  /bin/rm -rf "$stage"
  /bin/rm -f "$dmg"
else
  if [ -e "$target" ]; then /bin/mv "$target" "$stage/failed.app"; fi
  /bin/mv "$stage/previous.app" "$target"
  /usr/bin/open "$target"
  /usr/bin/open "$dmg"
  exit 1
fi
