# Shared settings. Values in /etc/home-base-containers/NAME.conf win over these defaults.
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
exec </dev/null    # several incus commands wait for settings on an open input, such as that of ssh
NAME=${1:?id of the container}; shift
[[ $NAME =~ ^c[a-z0-9]{6}$ ]] || { echo "bad id: $NAME" >&2; exit 1; }
LIB=/usr/local/lib/home-base-containers
CONF=/etc/home-base-containers/$NAME.conf
STATE=/var/lib/home-base-containers/$NAME
PREFIX=                       # /24 for this container, chosen by the helper: .1 is the server, .2 the container.
                              # Inside 192.168/16, which common Docker firewalls let go out.
IMAGE=images:ubuntu/26.04
POOL_GB=15 KEEP_FREE_GB=15 ROOT_GB=10
ADDRESS=                      # where this person goes, such as https://c4x9k2m.people.example.org
CPUS=2 CPU_WEIGHT=10% MEMORY=3GiB PROCESSES=2000 NET_LIMIT=200Mbit DISK_LIMIT=100MB
TOOLS=yes                     # no: skip Claude Code, Node and the rest (for quick tests)
POOL_WARN=80 SNAP_MAX_HOURS=26 # when the pool watch calls it a failure
DNS="1.1.1.1 9.9.9.9"         # public resolvers, so the space needs nothing from the server
SNAP_SCHEDULE="30 3 * * *" SNAP_KEEP=5d
WAN=                          # empty: the interface of the default route
[ -f "$CONF" ] && . "$CONF"
[ -n "$PREFIX" ] || { echo "no PREFIX in $CONF" >&2; exit 1; }
: "${BRIDGE:=${NAME}0}"   # must not start with br-: other rules match br-+
: "${WAN:=$(ip -4 route show default | awk '!d{for(i=1;i<NF;i++)if($i=="dev")d=$(i+1)} END{print d}')}"
TABLE=hbc_$NAME
IP=$PREFIX.2
PORT=8080                     # the only way in, and only for the account DOOR on the server
DOOR=hbc-door
IMG=/var/lib/incus/disks/$NAME.img
# NEVER pipe into grep -q or a reader that stops early in these scripts: with pipefail the
# writer dies of SIGPIPE now and then, and a match counts as a failure.
MNT=/var/lib/incus/storage-pools/$NAME
# One line per refused system call. The four ioctl lines refuse making btrfs subvolumes and snapshots:
# any user may make them, and what is in them does not count for the quota. (Codes: BTRFS_IOC_SNAP_CREATE,
# SUBVOL_CREATE, SNAP_CREATE_V2, SUBVOL_CREATE_V2; only the low 32 bits count, as in the kernel.
# errno 25 is "not supported here", so programs fall back to an ordinary folder.)
DENY="$(printf '%s errno 38\n' io_uring_setup io_uring_enter io_uring_register bpf perf_event_open userfaultfd
  printf 'ioctl errno 25 [1,%d,SCMP_CMP_MASKED_EQ,4294967295]\n' 0x50009401 0x5000940e 0x50009417 0x50009418)"

alone() { # one thing at a time for each container, whoever asks. Exit 4: busy.
  [ "${ALONE:-}" != "$NAME" ] || return 0
  mkdir -p /run/hbc/lock; exec 8>"/run/hbc/lock/$NAME"; flock -n 8 || { echo "this container is busy" >&2; exit 4; }
  export ALONE=$NAME
}
SITE=/etc/caddy/conf.d/hbc-$NAME.caddy
web_server() { # only when it is ours, see install.sh
  [ ! -e /etc/home-base-containers/caddy ] || systemctl reload caddy || echo "the web server did not take the change: journalctl -u caddy" >&2
}
door_open() {
  # All doors share one account, so each may only reach its own container.
  mkdir -p "/etc/systemd/system/hbc-door@$NAME.service.d"
  printf '[Service]\nIPAddressDeny=any\nIPAddressAllow=%s\n' "$IP" >"/etc/systemd/system/hbc-door@$NAME.service.d/address.conf"
  systemctl daemon-reload
  systemctl enable -q --now "hbc-door@$NAME.socket"
  if [ -e /etc/home-base-containers/caddy ]; then
    printf '%s {\n\treverse_proxy unix//run/hbc/door/%s.sock {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n' "${ADDRESS#https://}" "$NAME" >"$SITE"
    chmod 644 "$SITE"
  fi
  web_server
}
door_shut() {
  rm -f "$SITE"; web_server
  systemctl disable -q --now "hbc-door@$NAME.socket"; systemctl stop "hbc-door@$NAME.service" 2>/dev/null || true
}
