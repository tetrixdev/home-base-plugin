#!/bin/bash
# watch.sh NAME table|pool : run by timers on the server; a problem shows as a failed unit.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
case ${1:-} in
table)
  # Without the blocking table the space could reach other machines. Then: cut the cable, stop it, keep it stopped.
  same() { flock -w 20 9 && nft -s list table inet "$TABLE" 2>/dev/null | cmp -s - "$STATE/table.expected"; }
  exec 9>"$STATE/lock"
  same || { sleep 1; same; } && exit 0
  flock -u 9; exec 9>&-
  ip link set "$BRIDGE" down
  timeout 60 incus config set "$NAME" boot.autostart=false
  timeout 60 incus stop -f "$NAME" || echo 1 >"/sys/fs/cgroup/lxc.payload.$NAME/cgroup.kill"
  systemctl stop "hbc-table@$NAME.timer"
  echo "firewall table $TABLE is missing or changed: space $NAME was stopped. Look why, then: sudo hbc start $NAME" >&2
  exit 1 ;;
pool)
  bad=()
  mountpoint -q "$MNT" || { echo "pool of $NAME is not mounted" >&2; exit 1; }
  # btrfs stops counting for the quota after deleting a big snapshot, unless this is at its maximum.
  q=/sys/fs/btrfs/$(findmnt -no UUID "$MNT")/qgroups
  echo 8 >"$q/drop_subtree_threshold"
  if [ "$(cat "$q/inconsistent")" != 0 ]; then btrfs quota rescan -w "$MNT" >/dev/null 2>&1; fi
  [ "$(cat "$q/inconsistent")" = 0 ] || bad+=("quota is not counting correctly")
  used=$(df --output=pcent "$MNT" | tail -1 | tr -dc 0-9)
  [ "$used" -lt "$POOL_WARN" ] || bad+=("pool ${used}% used, limit $POOL_WARN%")
  extra=$(btrfs subvolume list "$MNT" | grep -c " path containers/$NAME/")
  [ "$extra" = 0 ] || bad+=("$extra subvolumes inside the space, outside its quota")
  # Newest snapshot, as long as the space has run long enough to have one.
  read -r age up <<<"$(incus query "/1.0/instances/$NAME?recursion=1" | python3 -c '
import json,sys,datetime as D
j=json.load(sys.stdin); now=D.datetime.now(D.timezone.utc)
h=lambda s:(now-D.datetime.fromisoformat(s[:19]+"+00:00")).total_seconds()/3600
pid=(j.get("state") or {}).get("pid",0)
up=0
if pid>0:
    t=int(open(f"/proc/{pid}/stat").read().rsplit(")",1)[1].split()[19])/100
    up=(float(open("/proc/uptime").read().split()[0])-t)/3600
print(int(min([h(s["created_at"]) for s in (j.get("snapshots") or [])] or [99999])),int(up))' 2>/dev/null)"
  [ -n "${up:-}" ] || bad+=("cannot read the snapshots")
  if [ "${up:-0}" -ge "$SNAP_MAX_HOURS" ] && [ "$age" -ge "$SNAP_MAX_HOURS" ]; then bad+=("no snapshot for $age hours: the daily one failed"); fi
  [ ${#bad[@]} = 0 ] || { printf -v m '%s; ' "${bad[@]}"; echo "$NAME: ${m%; }" >&2; exit 1; }
  echo "pool ${used}% used, quota counting, newest snapshot ${age} hours old" ;;
*) echo "usage: watch.sh NAME table|pool" >&2; exit 2 ;;
esac
