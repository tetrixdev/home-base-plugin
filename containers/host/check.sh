#!/bin/bash
# check.sh NAME [address] : read-only checks from the server and from inside the space, all at once.
# address: also the way in from the internet, as far as the server can see it. Not when a container is made or updated:
# a certificate or DNS record that is not there yet says nothing about the protections, and must not undo the container.
set -uo pipefail
. "$(dirname "$(readlink -f "$0")")/common.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ok() { echo "PASS  $1"; }; bad() { echo "FAIL  $1"; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }
cfg() { incus config get "$NAME" "$1"; }

settings() {
  is "space runs" "$(incus list "^$NAME\$" -f csv -c s)" RUNNING
  is "unprivileged" "$(cfg security.privileged)" false
  is "own id range" "$(cfg security.idmap.isolated)" true
  is "no nesting" "$(cfg security.nesting)" false
  is "no system call is handled by the server for the space" "$(incus config show "$NAME" --expanded | grep -c 'security.syscalls.intercept')" 0
  is "no management socket inside" "$(cfg security.guestapi)" false
  # With the shared data two folders more, both read-only: the login and the socket.
  local more=; [ ! -e "/var/lib/home-base-containers/shared/$NAME/login" ] || more=sharedshared-socket
  is "only a disk and a network card${more:+, and the shared data}" "$(incus config show "$NAME" --expanded | sed -n '/^devices:/,/^[a-z]/p' | grep -E '^  [a-z0-9-]+:$' | tr -d ' :\n')" "eth0root$more"
  local pid; pid=$(incus list "^$NAME\$" -f csv -c p)
  local m; m=$(awk 'NR==1{print ($2>=1000000 && $3==65536) ? "yes" : "no:" $0}' "/proc/$pid/uid_map")
  is "root inside is a powerless user on the server" "$m" yes
  is "confined by AppArmor" "$(grep -c "incus-$NAME" "/proc/$pid/attr/current")" 1
  is "system call filter on" "$(awk '/^Seccomp:/{print $2}' "/proc/$pid/status")" 2
  is "killed first when memory runs out" "$(cat "/proc/$pid/oom_score_adj")" 800
  local cg=/sys/fs/cgroup/lxc.payload.$NAME
  is "memory limit" "$(cat "$cg/memory.max")" "$(numfmt --from=iec-i "${MEMORY%B}")"
  is "process limit" "$(cat "$cg/pids.max")" "$PROCESSES"
  is "2 cores or as configured" "$(cat "$cg"/cpuset.cpus | tr ',' '\n' | awk -F- '{n+=($2==""?1:$2-$1+1)}END{print n}')" "$CPUS"
  local w; w=$(cat "$cg/cpu.weight"); if [ "$w" -lt 50 ]; then ok "low processor priority (weight $w of 100)"; else bad "processor weight $w"; fi
}
storage() {
  local size alloc; size=$(stat -c %s "$IMG"); alloc=$(($(stat -c %b "$IMG") * 512))
  if [ "$alloc" -ge "$size" ]; then ok "pool of $((size >> 30)) GiB is fully reserved"; else bad "pool holds $alloc of $size bytes"; fi
  is "server's disk trim leaves the pool alone" "$(cat "/sys/block/$(basename "$(losetup -nO NAME -j "$IMG")")/queue/discard_max_bytes")" 0
  is "disk quota" "$(incus config device get "$NAME" root size)" "${ROOT_GB}GiB"
  local free; free=$(df --output=avail -BG / | tail -1 | tr -dc 0-9)
  if [ "$free" -ge "$KEEP_FREE_GB" ]; then ok "server disk has ${free}G free"; else bad "server disk has only ${free}G free"; fi
  local w; if w=$("$LIB/watch.sh" "$NAME" pool 2>&1); then ok "$w"; else bad "$w"; fi
  is "disk speed limits" "$(grep -Eo '(r|w)bps=[0-9]+' "/sys/fs/cgroup/lxc.payload.$NAME/io.max" | tr '\n' ' ')" "rbps=$(numfmt --from=si "${DISK_LIMIT%B}") wbps=$(numfmt --from=si "${DISK_LIMIT%B}") "
  is "daily snapshots" "$(cfg snapshots.schedule)" "$SNAP_SCHEDULE"
  is "snapshots expire" "$(cfg snapshots.expiry)" "$SNAP_KEEP"
}
firewall() {
  is "blocking table is exactly as set" "$(nft -s list table inet "$TABLE" 2>&1 | cmp - "$STATE/table.expected" 2>&1)" ""
  local k t f   # a watch may be running this very moment ("activating"): only "failed" is wrong
  for k in table pool; do
    t="$(systemctl is-enabled "hbc-$k@$NAME.timer" 2>&1) $(systemctl is-active "hbc-$k@$NAME.timer")"
    is "$k watch switched on" "$t" "enabled active"
    f=$(systemctl is-failed "hbc-$k@$NAME.service")
    if [ "$f" != failed ]; then ok "$k watch has not failed"; else bad "$k watch failed: journalctl -u hbc-$k@$NAME"; fi
  done
  is "two allow lines" "$(iptables -S FORWARD | grep -c "hbc:$NAME\"\? ")" 2
  is "network unit starts at boot" "$(systemctl is-enabled "hbc-net@$NAME" 2>&1)" enabled
  is "incus starts at boot" "$(systemctl is-enabled incus-startup.service 2>&1)" enabled
  is "space starts at boot" "$(cfg boot.autostart)" true
  is "incus not on the network" "$(incus config get core.https_address)" ""
  is "server has no IPv6 on the bridge" "$(cat "/proc/sys/net/ipv6/conf/$BRIDGE/disable_ipv6")" 1
}
door() { # real connections, from the account that may and from others
  local t='import socket,sys
try: socket.create_connection((sys.argv[1],int(sys.argv[2])),2).close(); print("open")
except ConnectionRefusedError: print("refused")
except OSError: print("no")'
  is "the door reaches the interface's port" "$(runuser -u "$DOOR" -- python3 -c "$t" "$IP" "$PORT")" open
  is "root on the server cannot go past the door" "$(python3 -c "$t" "$IP" "$PORT")" no
  is "the door reaches no other port" "$(runuser -u "$DOOR" -- python3 -c "$t" "$IP" 22)" no
  is "the interface answers through the door" "$(curl -s -m 10 -o /dev/null -w '%{http_code}' --unix-socket "/run/hbc/door/$NAME.sock" -H "Host: ${ADDRESS#https://}" http://door/api/state)" 200
  is "only the web server's group may use the door" "$(stat -c '%a %U %G' "/run/hbc/door/$NAME.sock")" "660 root hbc-front"
}
address() { # curl refuses a certificate that is not valid; the interface refuses every address but its own
  local said code; said=$(curl -sS --noproxy '*' -m 15 --max-filesize 100000 -o "$T/state" -w '%{http_code}' "$ADDRESS/api/state" 2>"$T/why"); code=$?
  case $code in
    0|63) ok "$ADDRESS answers with a valid certificate" ;;
    35|51|58|60) bad "$ADDRESS has no valid certificate ($(head -1 "$T/why"))" ;;
    *) bad "$ADDRESS does not answer the server ($(head -1 "$T/why"))" ;;
  esac
  if [ $code = 63 ]; then bad "it leads somewhere else than this person's own container (an endless answer)"
  elif [ $code != 0 ]; then bad "so it is not known whether it leads to this container"
  elif [ "$said" = 200 ] && grep '"localOnly":false' "$T/state" >/dev/null; then ok "it leads to this person's own container"
  else bad "it leads somewhere else than this person's own container (answer $said)"; fi
}
inside() {
  # Targets that DO answer the server itself, so "blocked" means blocked and not "nothing there".
  { for a in $(ip -4 -o addr | awk '{split($4,x,"/");print x[1]}' | grep -v ^127); do for p in 22 80 443; do echo "$a $p"; done; done
    docker ps -q 2>/dev/null | xargs -r docker inspect -f '{{$p := .Config.ExposedPorts}}{{range .NetworkSettings.Networks}}{{$ip := .IPAddress}}{{range $k, $v := $p}}{{$ip}} {{$k}}{{"\n"}}{{end}}{{end}}' | sed -n 's#^\([0-9.]\+ [0-9]\+\)/tcp$#\1#p'
    sed -n 's/^PREFIX=//p' /etc/home-base-containers/c??????.conf | grep -vxF "$PREFIX" | sed 's/$/.2 8080/'   # the other people
    echo "169.254.169.254 80"; echo "100.100.100.100 80"
    tailscale status 2>/dev/null | awk '$1 ~ /^100\./{print $1, 22}'
  } | sort -u >"$T/all"
  cat >"$T/probe.py" <<'P'
import socket,sys
from concurrent.futures import ThreadPoolExecutor as E
def t(x):
    h,p=x.split()
    try: s=socket.create_connection((h,int(p)),3); s.close(); return x,"open"
    except ConnectionRefusedError: return x,"refused"
    except OSError as e: return x,"no"
L=[l for l in sys.argv[1].split("\n") if l.strip()]
with E(64) as e:
    for x,r in e.map(t,L): print(r,x)
P
  python3 "$T/probe.py" "$(cat "$T/all")" >"$T/host"
  awk '$1=="open"||$1=="refused"{print $2,$3}' "$T/host" >"$T/live"
  incus exec "$NAME" -- python3 - "$(cat "$T/all")" <"$T/probe.py" >"$T/in"
  local hit; hit=$(grep -vc '^no ' "$T/in")
  is "from inside: none of $(wc -l <"$T/all") private targets answers ($(wc -l <"$T/live") answer the server)" "$hit" 0
  [ "$hit" = 0 ] || grep -v '^no ' "$T/in"
  [ "$(wc -l <"$T/live")" -ge 5 ] && [ -s "$T/in" ] || bad "too few live targets to prove blocking"
  incus exec "$NAME" -- python3 - $'api.anthropic.com 443\nclaude.ai 443\nregistry.npmjs.org 443\npypi.org 443\ngithub.com 443' <"$T/probe.py" >"$T/net"
  is "from inside: internet works" "$(grep -c '^open' "$T/net")" 5
}
inside2() {
  incus exec "$NAME" -- bash -s "$PREFIX.1" "$(ip -4 -o addr show "$WAN" | awk '!d{split($4,x,"/");d=x[1]} END{print d}')" <<'I'
is() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got '$2', want '$3')"; fi; }
m() { runuser -l maker -c "$1" 2>&1; }
for a in $1 $2; do ping -c1 -W2 $a >/dev/null 2>&1 && r=answers || r=silent; is "from inside: ping to the server" $r silent; done
is "no IPv6 address or route" "$(ip -6 -o addr show dev eth0; ip -6 route show default)" ""
for s in 127.0.0.53; do is "names resolve" "$(getent ahostsv4 github.com >/dev/null && echo yes)" yes; done
is "maker cannot become root" "$(m 'sudo -n id -u' | grep -cx 0)" 0
is "no user namespaces for maker" "$(m 'unshare -U true && echo made one' | grep -c 'made one')" 0
for u in root maker; do is "$u cannot make a btrfs subvolume (would escape the quota)" "$(runuser -u $u -- python3 - <<'P' 2>&1
import fcntl,os,struct,tempfile
r=[]; d=os.open(tempfile.mkdtemp(dir=os.path.expanduser("~")),os.O_RDONLY)
for c in (0x5000940e,0x50009418,0x50009401,0x50009417):
    for c in (c,c|1<<40):   # the kernel ignores the high half, so the filter must too
        try:
            import ctypes; l=ctypes.CDLL(None,use_errno=True)
            v2=c&0xff in (0x17,0x18); name=b"sub%d"%(c&0xff)
            b=ctypes.create_string_buffer((struct.pack("qQQ",d,0,0)+bytes(32)+name if v2 else struct.pack("q",d)+name).ljust(4096,b"\0"),4096)
            x=l.syscall(ctypes.c_long(16),ctypes.c_long(d),ctypes.c_ulong(c),b); r.append(str(ctypes.get_errno()) if x else "MADE")
        except OSError as e: r.append(str(e.errno))
p=os.readlink("/proc/self/fd/%d"%d)
for n in os.listdir(p): os.rmdir(p+"/"+n)
os.rmdir(p); print(*sorted(set(r)))
P
)" 25; done
is "no login or key inside" "$(find /home /root \( -name .credentials.json -o -name 'id_*' -o -name authorized_keys -o -name .netrc \) 2>/dev/null)" ""
is "no Docker or Incus socket" "$(ls -d /var/run/docker.sock /dev/incus /dev/lxd 2>/dev/null)" ""
is "only the way in listens on the network" "$(ss -Hltun | awk '{print $5}' | grep -vE '^(127\.|\[::1\])' | tr '\n' ' ')" "0.0.0.0:8080 "
for c in claude git node npm python3; do is "$c runs as maker" "$(m "$c --version >/dev/null && echo yes" | tail -1)" yes; done
is "maker can write in apps" "$(m 'touch ~/apps/.t && rm ~/apps/.t && echo yes')" yes
I
}
# How many answers each part must give. One that breaks off halfway says nothing wrong, so that counts as wrong here.
declare -A WANT=([settings]=15 [storage]=8 [firewall]=11 [door]=5 [inside]=2 [inside2]=17)
[ "${1:-}" != address ] || WANT[address]=2
for f in "${!WANT[@]}"; do $f >"$T/$f.out" 2>&1 & done; wait
for f in "${!WANT[@]}"; do
  cat "$T/$f.out"; got=$(grep -cE '^(PASS|FAIL)' "$T/$f.out")
  [ "$got" -ge "${WANT[$f]}" ] || bad "$f gave $got of its ${WANT[$f]} answers"
done | tee "$T/total"
n=$(grep -vc '^PASS' "$T/total"); echo "server side: $(grep -c '^PASS' "$T/total") passed, $n not"
[ "${1:-}" != address ] || echo "The address was only tried from the server itself, which does not prove that it works from outside. To see that: open $ADDRESS on a phone with wifi off."
[ "$n" = 0 ]
