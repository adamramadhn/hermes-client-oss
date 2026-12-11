#!/bin/bash
# Kill any next-server process whose cwd is the PWA project (safe: script cmdline doesn't contain the pattern)
for P in $(pgrep -f next-server); do
  C=$(readlink /proc/$P/cwd 2>/dev/null)
  [ "$C" = "/opt/hermes-client" ] && kill "$P" 2>/dev/null && echo "killed $P"
done
sleep 2
ss -tln | grep ':3900 ' || echo "3900_free"
