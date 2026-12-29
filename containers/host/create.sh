#!/bin/bash
# create.sh ID make : everything, started by the helper. Its steps can also be run one by one.
set -euo pipefail
[ "${2:-}" != restore-backup ] || exec 7<&0     # the backup; common.sh closes the input
. "$(dirname "$(readlink -f "$0")")/common.sh"
export NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive
watches() { # the two watches on the server, see watch.sh
  install -m644 "$LIB"/hbc-{table,pool}@.{service,timer} /etc/systemd/system/; systemctl daemon-reload
  systemctl enable -q --now "hbc-table@$NAME.timer" "hbc-pool@$NAME.timer"
  systemctl start "hbc-pool@$NAME.service"
}
interface() { # home base in ~/home-base, installed by the person's own account, no questions; safe to repeat.
  # --managed: the address is ours to look after, so it does not advise the person to install a web server in here
  incus exec "$NAME" -- sh -c 'loginctl enable-linger maker && systemctl start "user@$(id -u maker)" && runuser -l maker -c "tar -xz"' <"$LIB/home-base.tar.gz"
  timeout 900 incus exec "$NAME" -- runuser -l maker -c "XDG_RUNTIME_DIR=/run/user/\$(id -u) home-base/home-base install --managed '$ADDRESS'"
  cp "$LIB/version" "${CONF%.conf}.version"
}
# Every setting that keeps a container in. The same list makes one, updates it, and goes over what an old snapshot brought back.
# raw.apparmor: Ubuntu 26.04 labels processes inside "PROFILE//&...", which Incus' own rule does not match, so the
# container's processes could not even signal each other and its services hung. This adds only that, only within it.
SETTINGS=(security.privileged=false security.idmap.isolated=true security.nesting=false security.guestapi=false
  security.protection.delete=true security.syscalls.deny_compat=true security.syscalls.deny="$DENY"
  limits.cpu="$CPUS" limits.cpu.allowance="$CPU_WEIGHT" limits.disk.priority=1
  limits.memory="$MEMORY" limits.memory.swap=false limits.processes="$PROCESSES"
  raw.apparmor="$(printf '%s peer="@{profile_name}//&**",\n' signal ptrace)" raw.lxc="lxc.proc.oom_score_adj = 800"
  snapshots.schedule="$SNAP_SCHEDULE" snapshots.expiry="$SNAP_KEEP" snapshots.pattern="daily-%d")
protect() { # on a stopped container. Until all of it is done, a reboot does not start it either.
  incus config set "$NAME" boot.autostart=false
  incus config set "$NAME" "${SETTINGS[@]}"
  incus config device set "$NAME" root size=${ROOT_GB}GiB limits.read="$DISK_LIMIT" limits.write="$DISK_LIMIT"
  incus config device remove "$NAME" eth0 >/dev/null 2>&1 || true
  incus config device add "$NAME" eth0 nic nictype=bridged parent="$BRIDGE" name=eth0 ipv4.address="$IP" \
    security.mac_filtering=true security.ipv4_filtering=true limits.ingress="$NET_LIMIT" limits.egress="$NET_LIMIT"
  shared_in     # an old snapshot may have brought back what was taken away since
}
shared_in() { # who was let into the shared data has it at /srv/home-base-shared, read-only: the login, and the socket in s
  local at=/var/lib/home-base-containers/shared/$NAME
  incus config device remove "$NAME" shared-socket >/dev/null 2>&1 || true
  incus config device remove "$NAME" shared >/dev/null 2>&1 || true
  [ -e "$at/login" ] || return 0
  incus config device add "$NAME" shared disk source="$at" path=/srv/home-base-shared readonly=true
  incus config device add "$NAME" shared-socket disk source=/var/lib/hbcshared/s path=/srv/home-base-shared/s readonly=true required=false   # without the database it starts too
}
halt() { ! running || incus stop "$NAME" --timeout 30 || incus stop -f "$NAME"; }
guard() { incus exec "$NAME" -- bash -s "$PORT" <"$LIB/guard.sh"; }
go() { # the only way a stopped one starts: first the firewall and the settings
  "$LIB/net.sh" "$NAME" up
  running || { protect; incus start "$NAME"; }
  incus config set "$NAME" boot.autostart=true
  systemctl reset-failed "hbc-table@$NAME.service" 2>/dev/null || true
  systemctl enable -q --now "hbc-table@$NAME.timer"; door_open
}
renew() { # everything of this version, into a stopped container; stops at the first thing that fails
  go
  timeout 60 incus exec "$NAME" -- sh -c 'until systemctl list-jobs >/dev/null 2>&1 && getent ahostsv4 registry.npmjs.org >/dev/null; do sleep 0.5; done'
  guard; interface; watches
  "$LIB/check.sh" "$NAME" | { grep -v '^PASS' || true; }
}
snapshots() { # those whose name starts with $1, oldest first
  incus query "/1.0/instances/$NAME/snapshots?recursion=1" | python3 -c '
import json, sys
for name in sorted(s["name"].split("/")[-1] for s in json.load(sys.stdin)):
    if name.startswith(sys.argv[1]): print(name)' "$1"; }
before() { made=before-$(date +%Y%m%d-%H%M%S); incus snapshot create "$NAME" "$made"; }   # something that may go wrong
few() { snapshots before- | head -n -3 | while read -r old; do incus snapshot delete "$NAME" "$old"; done; }
inside() { incus exec "$NAME" -- bash -c "$(cat "$LIB/copy.sh")" copy "$1"; }
# When the connection or this command is cut off, Incus kills what runs inside, and nothing there can start things again.
mend() { trap '' INT TERM HUP PIPE; timeout 120 incus exec "$NAME" -- bash -c "$(cat "$LIB/copy.sh")" copy on </dev/null >/dev/null 2>&1 || true; }
copy() { trap mend EXIT; inside "$1"; trap - EXIT; }
up() { running || { echo "Start it first: sudo hbc start $NAME" >&2; exit 1; }; }
running() { [ "$(incus list "^$NAME\$" -f csv -c s)" = RUNNING ]; }
alone
case ${1:-} in
network)
  incus info "$NAME" >/dev/null 2>&1 && { echo "$NAME exists already" >&2; exit 1; }
  # Rules of this container only touch its own bridge. Still, whatever answered before must answer after.
  mkdir -p "$STATE"; "$LIB/answers.py" >"$STATE/answers.before"
  free=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  [ -e "$IMG" ] || [ $((free - POOL_GB)) -ge "$KEEP_FREE_GB" ] || { echo "only ${free}G free" >&2; exit 1; }
  [[ $BRIDGE != br-* && ${#BRIDGE} -le 15 ]] || { echo "bad bridge name $BRIDGE" >&2; exit 1; }
  taken=$(ip -4 route show table all | grep -v "dev $BRIDGE" | grep -cF "$PREFIX." || true)
  if [ "$taken" != 0 ]; then echo "$PREFIX.0/24 is in use" >&2; exit 1; fi
  # incus-base: containers only, no virtual machine software. Nothing existing is upgraded.
  dpkg -s incus-base >/dev/null 2>&1 || apt-get install -y --no-install-recommends --no-upgrade incus-base incus-client btrfs-progs
  systemctl disable -q --now incus-user.socket
  chmod 700 "$STATE"
  iptables-save >"$STATE/iptables.before"; ip6tables-save >"$STATE/ip6tables.before"; nft list ruleset >"$STATE/nft.before" 2>/dev/null
  systemd-run -q --collect --unit="hbc-rollback-$NAME" --on-active=5min "$LIB/net.sh" "$NAME" down
  install -m644 "$LIB/hbc-net@.service" /etc/systemd/system/; systemctl daemon-reload
  systemctl restart "hbc-net@$NAME"
  echo "network up; it undoes itself in 5 minutes unless confirmed" ;;
confirm)
  systemctl is-active -q "hbc-rollback-$NAME.timer" || { echo "the rollback already ran" >&2; exit 1; }
  "$LIB/answers.py" "$STATE/answers.before" || { "$LIB/net.sh" "$NAME" down; exit 1; }
  systemctl stop "hbc-rollback-$NAME.timer"
  systemctl enable -q "hbc-net@$NAME"
  echo "network confirmed" ;;
container)
  [[ $ADDRESS =~ ^https://[a-z0-9.-]+$ && -s $LIB/home-base.tar.gz ]] || { echo "no address or no home base to install" >&2; exit 1; }
  incus info "$NAME" >/dev/null 2>&1 && { echo "$NAME exists already" >&2; exit 1; }
  systemctl start incus
  install -m644 "$LIB/90-hbc-pool.rules" /etc/udev/rules.d/; udevadm control --reload
  if ! incus storage show "$NAME" >/dev/null 2>&1; then
    # nodiscard + fallocate: the pool file keeps all its blocks, so it can never grow into the server's disk.
    incus storage create "$NAME" btrfs size=${POOL_GB}GiB btrfs.mount_options=nodiscard,user_subvol_rm_allowed
    fallocate -l "$(stat -c %s "$IMG")" "$IMG"
    udevadm trigger --settle --action=change "/sys/block/$(basename "$(losetup -nO NAME -j "$IMG")")"
  fi
  # A space that is only half made is deleted again, so create can simply be repeated.
  trap 'incus stop -f "$NAME" 2>/dev/null; incus config set "$NAME" security.protection.delete=false; incus delete -f "$NAME"; echo "create failed, space deleted" >&2' ERR
  opts=(); for s in "${SETTINGS[@]}"; do opts+=(-c "$s"); done
  incus init -q "$IMAGE" "$NAME" --no-profiles -s "$NAME" "${opts[@]}" </dev/null
  protect
  incus start "$NAME"
  # Written by a shell inside, not with "incus file": see the warning in the README.
  incus exec "$NAME" -- sh -c 'rm -f /etc/netplan/*.yaml; (umask 077; cat >/etc/netplan/10-space.yaml)
    timeout 60 sh -c "until systemctl list-jobs >/dev/null 2>&1; do sleep 0.3; done"; netplan apply' <<Y
network:
  version: 2
  ethernets:
    eth0:
      dhcp4: false
      dhcp6: false
      accept-ra: false
      link-local: []
      addresses: [$IP/24]
      routes: [{to: default, via: $PREFIX.1}]
      nameservers: {addresses: [${DNS// /, }]}
Y
  timeout 60 incus exec "$NAME" -- sh -c 'until getent ahostsv4 archive.ubuntu.com >/dev/null; do sleep 1; done'
  [ "$TOOLS" != yes ] || incus exec "$NAME" -- bash -s <"$LIB/inside.sh"
  guard; interface
  install -m644 "$LIB"/hbc-door@.{service,socket} /etc/systemd/system/; systemctl daemon-reload
  door_open
  watches
  incus config set "$NAME" boot.autostart=true
  incus snapshot create "$NAME" fresh --no-expiry
  sync     # what was written here and by systemd, before a power cut can leave some of it empty
  echo "container $NAME is ready" ;;
make)
  "$LIB/create.sh" "$NAME" network
  "$LIB/create.sh" "$NAME" confirm
  "$LIB/create.sh" "$NAME" container
  "$LIB/check.sh" "$NAME" ;;
update) # protections and interface of this version, into a container made by an older one; restarts it
  before; few
  halt; renew; echo "container $NAME is up to date" ;;
snapshot)
  [ "$(snapshots manual- | wc -l)" -lt 5 ] || { echo "There are 5 snapshots made by hand already. Each goes away after 5 days." >&2; exit 1; }
  incus snapshot create "$NAME" "manual-$(date +%Y%m%d-%H%M%S)" ;;
restore)
  [ -n "${2:-}" ] && snapshots "$2" | grep -xF -- "$2" >/dev/null || { echo "That snapshot is not there. See: sudo hbc list" >&2; exit 1; }
  before
  halt; incus snapshot restore "$NAME" "$2"
  incus config set "$NAME" boot.autostart=false   # the snapshot says true, and its other settings may be weak
  renew ;;     # a snapshot also brings back the settings and the protections of its day
backup) up; copy out ;;     # to the output; nothing else may be said there
restore-backup) # from the input, and then the interface of today, at the address of this container
  up; inside on </dev/null     # first, so that the snapshot has a whole home
  before; echo "As it is now is kept for 5 days. To go back to it: sudo hbc restore $NAME $made" >&2
  copy in <&7; interface; few ;;     # older ones only go when all went well
restart) # exit 3: not one to restart. The table watch stops a container whose wall is gone; that must stay so.
  running || exit 3
  (flock -w 20 9; nft -s list table inet "$TABLE" | cmp -s - "$STATE/table.expected") 9>"$STATE/lock" || exit 3
  incus restart "$NAME" --timeout 30 || incus restart -f "$NAME" ;;
start) # by the administrator, also after the table watch stopped it: the table is put back first
  go; echo "container $NAME started" ;;
shared) # let in or shut out just now
  shared_in; echo "container $NAME: shared data looked at" ;;
stop) # removed, but kept for a week
  door_shut
  incus config set "$NAME" boot.autostart=false
  halt ;;
*) echo "usage: create.sh ID make|network|confirm|container|update|restart|start|stop|snapshot|restore SNAPSHOT|backup|restore-backup" >&2; exit 2 ;;
esac
