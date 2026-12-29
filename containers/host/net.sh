#!/bin/bash
# net.sh NAME up|down : the bridge and firewall of one space. Safe to run again.
# Blocking is in our own nftables table: a drop there is final, whatever Docker, Tailscale
# or iptables do. The two iptables lines only allow; if they are lost the space loses
# internet, it never gains access. They sit at the END of FORWARD, so it does not matter
# that Docker puts its chains back on top when it restarts.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
allow() { # allow ACTION(-A|-D)
  local r
  for r in "-i $BRIDGE -o $WAN" "-i $WAN -o $BRIDGE -m conntrack --ctstate RELATED,ESTABLISHED"; do
    if iptables -w 10 -C FORWARD $r -m comment --comment "hbc:$NAME" -j ACCEPT 2>/dev/null; then
      [ "$1" = -A ] || iptables -w 10 -D FORWARD $r -m comment --comment "hbc:$NAME" -j ACCEPT
    elif [ "$1" = -A ]; then
      iptables -w 10 -A FORWARD $r -m comment --comment "hbc:$NAME" -j ACCEPT
    fi
  done
}
mkdir -p "$STATE"; exec 9>"$STATE/lock"; flock -w 20 9   # the table watch must not look halfway
case ${1:-} in
up)
  [ -n "$WAN" ] || { echo "no default route yet and WAN not set" >&2; exit 1; }
  door=$(id -u "$DOOR")
  nft -f - <<N
table inet $TABLE {}
delete table inet $TABLE
table inet $TABLE {
  set not_internet {
    type ipv4_addr; flags interval
    elements = { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12,
                 192.0.0.0/24, 192.0.2.0/24, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15,
                 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3 }
  }
  chain input {
    type filter hook input priority filter - 10; policy accept;
    iifname "$BRIDGE" ip saddr $IP tcp sport $PORT ct state established ct direction reply accept
    iifname "$BRIDGE" counter drop comment "the space reaches nothing on the server itself"
  }
  chain output {
    type filter hook output priority filter - 10; policy accept;
    oifname "$BRIDGE" ip daddr $IP tcp dport $PORT ct state new meta skuid $door accept
    oifname "$BRIDGE" ip daddr $IP tcp dport $PORT ct state established ct direction original accept
    oifname "$BRIDGE" counter drop comment "on the server only the door may connect"
  }
  chain forward {
    type filter hook forward priority filter - 10; policy accept;
    iifname "$BRIDGE" jump from_space
    oifname "$BRIDGE" ct state established,related accept
    oifname "$BRIDGE" counter drop comment "nobody opens a connection to the space"
  }
  chain from_space {
    meta nfproto != ipv4 counter drop comment "no IPv6"
    ip saddr != $IP counter drop comment "no forged sender"
    oifname != "$WAN" counter drop comment "only out to the internet: no containers, no tailnet"
    ip daddr @not_internet counter drop comment "no private, metadata or tailnet ranges"
    ct state established,related accept
    ct state != new counter drop
    ct count over 2000 counter drop comment "cannot fill the server's connection table"
    accept
  }
  chain nat {
    type nat hook postrouting priority srcnat; policy accept;
    ip saddr $IP oifname "$WAN" masquerade
  }
}
N
  nft -s list table inet "$TABLE" >"$STATE/table.expected"   # what the table watch compares with
  ip link show "$BRIDGE" >/dev/null 2>&1 || ip link add "$BRIDGE" type bridge
  sysctl -qw "net.ipv6.conf.$BRIDGE.disable_ipv6=1" "net.ipv4.conf.$BRIDGE.arp_ignore=1" "net.ipv4.conf.$BRIDGE.rp_filter=1"
  ip addr replace "$PREFIX.1/24" dev "$BRIDGE"
  ip link set "$BRIDGE" up
  allow -A
  # Without forwarding a container has no internet. Turned on the way Docker does it: first refuse all that is not allowed.
  if [ "$(sysctl -n net.ipv4.ip_forward)" = 0 ]; then iptables -w 10 -P FORWARD DROP; sysctl -qw net.ipv4.ip_forward=1; fi ;;
down)
  # Bridge first: while anything could still talk, the blocking table stays.
  ip link del "$BRIDGE" 2>/dev/null || true
  allow -D
  nft delete table inet "$TABLE" 2>/dev/null || true ;;
*) echo "usage: net.sh NAME up|down" >&2; exit 2 ;;
esac
