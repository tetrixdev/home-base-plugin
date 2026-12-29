#!/bin/bash
# remove.sh ID yes : deletes the container, everything in it, snapshots, pool, bridge and firewall rules.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
[ "${1:-}" = yes ] || { echo "this deletes everything in $NAME; add: yes" >&2; exit 1; }
systemctl disable -q --now "hbc-table@$NAME.timer" "hbc-pool@$NAME.timer"
alone; door_shut
systemctl reset-failed "hbc-table@$NAME.service" "hbc-pool@$NAME.service" 2>/dev/null
if incus info "$NAME" >/dev/null 2>&1; then
  incus config set "$NAME" security.protection.delete=false
  incus delete -f "$NAME" || exit 1
fi
if incus storage show "$NAME" >/dev/null 2>&1; then
  for i in $(incus storage volume list "$NAME" type=image -f csv -c n); do incus image delete "$i"; done
  incus storage delete "$NAME" || exit 1
fi
if [ -d "/var/lib/home-base-containers/shared/$NAME" ]; then "$LIB/shared.py" take "$NAME" || echo "its login to the shared data ends when that works again" >&2; rm -r "/var/lib/home-base-containers/shared/$NAME"; fi
systemctl stop "hbc-rollback-$NAME.timer" 2>/dev/null
systemctl disable -q --now "hbc-net@$NAME"
"$LIB/net.sh" "$NAME" down
rm -rf "$STATE" "/etc/systemd/system/hbc-door@$NAME.service.d"; systemctl daemon-reload
rm -f "${CONF%.conf}.version"; rm -f "$CONF"   # last: as long as this is there, the helper knows that something may be left
echo "removed $NAME"
