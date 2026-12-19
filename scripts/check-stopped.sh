#!/bin/sh
# Fail if any ske process is running: a session in the background, or a client.
set -eu
status=0
pids=$(pgrep -x ske) || status=$?
if [ "$status" -gt 1 ]; then
  echo "install: cannot tell whether ske is running, so nothing was installed" >&2
  exit 1
fi
[ -n "$pids" ] || exit 0

{
  echo "install: ske is running, so nothing was installed:"
  ps -o pid=,command= -p "$(echo "$pids" | paste -s -d , -)" | sed 's/^/  /'
  echo "Leave any ske play or ske tail, stop the sessions with \"ske shutdown\", and try again."
} >&2
exit 1
