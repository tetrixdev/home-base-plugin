#!/bin/bash
# The home base of this same version, installed by the real scripts for inside a container; and a
# backup of it put back; and its address, through a real Caddy. Pretended: Incus, systemd, the internet, and Claude Code. The person is a real other account
# without rights, except that its files belong to "root" in here; who owns what is tried at the end, with fakeroot.
set -uo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
if [ "${INSIDE:-}" != yes ]; then
  export CACHE=${CACHE:-$HOME/.cache/hbc-test} NODE_MODULES=${NODE_MODULES:-$(realpath "$repo/../node_modules")}
  exec 5< <("$repo/tests/files.sh"); exec "$repo/tests/sandbox.sh" "$0"
fi
failed=0
t() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got '$2', want '$3')"; tail -25 /run/said; failed=1; fi; }
has() { t "$1" "$(grep -c -- "$2" "$3")" "${4:-1}"; }
LIB=/usr/local/lib/home-base-containers ID=cabcdef ADDRESS=https://cabcdef.people.example.org B=/usr/local/bin H=/home/maker
cat <&5 >$LIB/home-base.tar.gz; [ -s $LIB/home-base.tar.gz ] || { echo "FAIL  no files: see tests/files.sh"; exit 1; }
printf 'PREFIX=192.168.210\nADDRESS=%s\n' "$ADDRESS" >/etc/home-base-containers/$ID.conf
mkdir -p /run/packages/node_modules /run/system; cp "$repo"/tests/stand-ins/incus /run/incus-stand-in
mount --bind "$NODE_MODULES" /run/packages/node_modules     # under this name its packages find each other
tar -xzf $LIB/home-base.tar.gz -C /run/system --strip-components=3 home-base/tests/fake-system
cp "$CACHE/root/usr/bin/caddy" /run/caddy
mount -t tmpfs tmpfs /home; mount -t tmpfs tmpfs /root; mkdir $H; export HOME=/root; cd / || exit 1
# By name it has the number that its files have in here; by number there is one too, for who runs as 1001.
printf 'maker:x:%s:0::%s:/bin/bash\n' 0 $H 1001 $H >>/etc/passwd; echo "maker:x:1001:" >>/etc/group

put() { cat >"$B/$1"; chmod +x "$B/$1"; }
put runuser <<'E2'
#!/bin/bash
# runuser -l maker -c COMMAND, as a real account without rights, with nothing of what surrounds us
exec 5<&- 7<&- 8>&-; cd /home/maker || exit 1
exec unshare -U --map-user=1001 --map-group=1001 env -i HOME=/home/maker USER=maker LOGNAME=maker PATH=/usr/local/bin:/usr/bin:/bin bash -lc "$4"
E2
put curl <<'E2'
#!/bin/bash
# The internet: Node.js as it is on this computer, and an installer that puts down a Claude Code. Writes down what was asked for.
url=${*: -1}; echo "$url" >>/run/asked; f=node-v24.99.0-linux-x64
[ -e /run/$f.tar.xz ] || { mkdir -p /run/$f/bin; ln -s /usr/bin/node /run/$f/bin/node; tar -C /run -cJf /run/$f.tar.xz $f; }
case $url in
  */index.json) echo '[{"version":"v24.99.0","lts":"x"}]' ;;
  */SHASUMS256.txt) (cd /run && sha256sum $f.tar.xz) ;;
  */$f.tar.xz) cp /run/$f.tar.xz . ;;
  https://claude.ai/install.sh) echo 'mkdir -p ~/.local/bin; printf "#!/bin/sh\n[ \"\$1\" = --version ] && echo 2.1.358\n" >~/.local/bin/claude; chmod +x ~/.local/bin/claude' ;;
  *) exit 6 ;;
esac
E2
printf '#!/bin/sh\nexit 0\n' | tee $B/apt-get >$B/sysctl; printf '#!/bin/sh\ncat >/dev/null; echo v24.99.0\n' >$B/jq; chmod +x $B/apt-get $B/sysctl $B/jq
put systemctl <<'E2'
#!/bin/bash
echo "$*" >>/run/systemctl
case "$*" in
  --user*) exec /run/system/systemctl "$@" ;;
  "stop user@"*) [ ! -s /home/maker/service.pid ] || { p=$(cat /home/maker/service.pid); kill "$p" 2>/dev/null; while kill -0 "$p" 2>/dev/null; do sleep 0.05; done; } ;;
  "start user@"*) [ ! -x /home/maker/home-base/home-base ] || runuser -l maker -c '/run/system/systemctl --user restart home-base.service' ;;
esac
E2
ln -s /run/system/loginctl $B/loginctl
put npm <<'E2'
#!/bin/sh
# What npm would fetch lies ready already.
case "$1" in ci) mkdir node_modules && ln -s /run/packages/node_modules/* node_modules/ && cp package-lock.json node_modules/.package-lock.json ;; esac
E2
put incus <<'E2'
#!/bin/bash
# exec: for real, right here. The rest: the stand-in that remembers.
if [ "$1" = exec ]; then shift 3; exec "$@"; fi
exec python3 /run/incus-stand-in "$@"
E2
export PATH=$B:$PATH
echo "{\"c\":{\"$ID\":{\"status\":\"Running\",\"snaps\":{},\"old\":{},\"devices\":{},\"config\":{}}},\"pool\":[]}" >/run/incus.json
interface() { ( set -euo pipefail; NAME=$ID CONF=/run/$ID.conf; echo this >$LIB/version; eval "$(sed -n '/^interface()/,/^}/p' $LIB/create.sh)"; interface ) >/run/said 2>&1 </dev/null; echo $?; }
box() { $LIB/create.sh $ID "$@"; }
maker() { runuser -l maker -c "$1"; }
state() { /usr/bin/curl -s -m 5 -o /dev/null -w '%{http_code}' --unix-socket $H/.local/share/home-base/proxy/web.sock -H "Host: ${ADDRESS#https://}" http://x/api/state; }
until_up() { for _ in $(seq 60); do [ "$(state)" != 200 ] || break; sleep 0.2; done; state; }

echo "--- the tools, then the interface"
bash -s <$LIB/inside.sh >/run/said 2>&1; t "the tools" $? 0
t "the interface installs" "$(interface)" 0
[ $failed = 0 ] || exit 1
has "it says that the server manages the address" "$ADDRESS, managed by the server" /run/said
t "and gives no advice about a web server or sudo" "$(grep -ciE 'caddy|sudo|web server' /run/said)" 0
t "and answers at its address" "$(until_up)" 200
t "Claude Code was fetched once, by us" "$(grep -c claude.ai /run/asked)" 1
has "the interface did not want to fetch it" "Claude Code, with its own installer" /run/said 0
maker 'home-base/home-base claude; home-base/home-base chat' >/run/said 2>&1
has "Claude is on" "The Claude page is on" /run/said
has "the chat is off" "The chat is off" /run/said
maker 'home-base/home-base health' >/run/said 2>&1; t "health is good" $? 0
t "its first line says that it runs, with more lines after it" "$(head -1 /run/said | grep -c "^Home base .* is running at $ADDRESS") $([ "$(wc -l </run/said)" -gt 3 ] && echo more)" "1 more"
has "health says so too" "ok     Address: $ADDRESS, managed by the server" /run/said
t "without that advice" "$(grep -ciE 'caddy|sudo|web server' /run/said)" 0
maker 'home-base/home-base link' >/run/said 2>&1
t "one first link, as the helper wants it" "$(grep -oE "$ADDRESS/#setup=[A-Za-z0-9_-]{43}" /run/said | sort -u | wc -l)" 1
t "nothing of the part for containers came along, and it cannot be switched on in here" "$([ -e $H/home-base/containers ] || echo no) $(maker 'home-base/home-base containers people.example.org' 2>&1 | grep -c 'belong on that server')" "no 1"
t "Claude is not at work, it says" "$(maker 'home-base/home-base busy'; echo $?)" "$(printf 'Nothing goes on now.\n1')"
rm $H/.local/bin/claude
t "again, now without Claude Code: works" "$(interface)" 0
t "then the interface fetches it" "$(grep -c claude.ai /run/asked) $(maker 'claude --version')" "2 2.1.358"

echo "--- the address, as sudo hbc check tries it"
caddy() { # HOW: starts it anew, with a certificate of its own maker
  [ -z "${web:-}" ] || { kill "$web"; wait "$web" 2>/dev/null; }
  printf '{\n\tlocal_certs\n\tskip_install_trust\n\tadmin off\n}\n%s {\n\t%s\n}\n' "${ADDRESS#https://}" "$1" >/run/Caddyfile
  XDG_DATA_HOME=/run/caddy-data HOME=/run /run/caddy run --config /run/Caddyfile --adapter caddyfile >/run/caddy.log 2>&1 &
  web=$!; for _ in $(seq 50); do /usr/bin/curl -sk -m 2 -o /dev/null "$ADDRESS"; case $? in 0|28) break ;; esac; sleep 0.1; done     # 28: an answer without an end
}
CA=/run/caddy-data/caddy/pki/authorities/local/root.crt
tries() { # the real check.sh, of which only the part about the address can work here
  env PATH="/usr/bin:$PATH" CURL_CA_BUNDLE="$1" bash -c 'NAME=x; T=$(mktemp -d); ADDRESS=$0; eval "$(sed -n "/^ok()/p; /^address()/,/^}/p" '$LIB'/check.sh)"; address; rm -r $T' "$ADDRESS" >/run/said 2>&1
  cut -c1-4 /run/said | tr -d '\n'; }
way="reverse_proxy unix/$H/.local/share/home-base/proxy/web.sock"
t "no DNS record" "$(tries /dev/null) $(grep -c 'does not answer the server' /run/said)" "FAILFAIL 1"
echo "127.0.0.1 ${ADDRESS#https://}" >>/etc/hosts
t "no web server" "$(tries /dev/null) $(grep -c 'does not answer the server' /run/said)" "FAILFAIL 1"
caddy "$way"
t "a good address" "$(tries $CA)" PASSPASS
t "a certificate that nobody trusts" "$(tries /etc/ssl/certs/ca-certificates.crt) $(grep -c 'no valid certificate' /run/said)" "FAILFAIL 1"
caddy "$way {
	header_up Host cother1.people.example.org
	}"
t "somebody else's container, which has another address" "$(tries $CA) $(grep -c 'somewhere else' /run/said)" "PASSFAIL 1"
caddy "respond hello 200"
t "something else that answers" "$(tries $CA) $(grep -c 'somewhere else' /run/said)" "PASSFAIL 1"
cat >/run/endless.py <<'E2'
import http.server
class Visit(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.end_headers()
        while True: self.wfile.write(b"x" * 65536)
http.server.HTTPServer(("127.0.0.1", 9999), Visit).serve_forever()
E2
python3 /run/endless.py 2>/dev/null & endless=$!
caddy "reverse_proxy 127.0.0.1:9999"
t "an answer without an end is not taken in" "$(timeout 10 bash -c "$(declare -f tries); LIB=$LIB ADDRESS=$ADDRESS; tries $CA") $(grep -c 'somewhere else' /run/said)" "PASSFAIL 1"
kill "$web" "$endless"

echo "--- a backup, put back"
maker 'home-base/home-base chat on' >/dev/null; t "with the chat, which makes the key" "$(interface)" 0; until_up >/dev/null
KEY=$H/.local/share/home-base/handed.key
t "the key may be read by nobody" "$(/usr/bin/stat -c %a $KEY)" 0
key=$(sha256sum <$KEY)
maker 'mkdir -p apps/one .claude; echo keep >apps/one/kept; ln -s kept apps/one/link; echo secret >.claude/.credentials.json; mkdir elsewhere; cp .claude/.credentials.json elsewhere/; truncate -s 50M holes'
maker 'tar -C /home -cz maker 2>/dev/null' | tar -tz >/run/plain 2>/dev/null
t "a copy by the same account misses the key: this test can fail" "$(grep -c apps/one/kept /run/plain) $(grep -c handed.key /run/plain)" "1 0"
box backup >/run/backup 2>/run/said </dev/null; t "backup" $? 0
tar -tzf /run/backup >/run/list
has "the key is in it" "^maker/.local/share/home-base/handed.key$" /run/list
has "not the login to Claude" "credentials" /run/list 0
has "nor the interface itself" "^maker/home-base/" /run/list 0
t "it runs again afterwards" "$(until_up)" 200
maker 'rm -rf .local/share/home-base/handed.key apps; echo new >later'
head -c $(($(/usr/bin/stat -c %s /run/backup) / 2)) /run/backup >/run/half; box restore-backup </run/half >/run/said 2>&1; t "half a backup: refused" "$?" 1
has "and says so" "Nothing was changed" /run/said
t "nothing was changed, and it runs" "$(cat $H/later) $(ls -A /home) $(until_up)" "new maker 200"
echo nonsense | box restore-backup >/run/said 2>&1; t "something else: refused" "$? $(cat $H/later)" "1 new"
for kind in link file; do
  mkdir -p /run/bad; rm -rf /run/bad/maker; if [ $kind = link ]; then ln -s /etc /run/bad/maker; else echo x >/run/bad/maker; fi
  tar -C /run/bad -cz maker | box restore-backup >/run/said 2>&1; t "a $kind instead of a home: refused" "$? $(cat $H/later)" "1 new"
done
box restore-backup </run/backup >/run/said 2>&1; t "the whole one: put back" $? 0
t "the interface answers" "$(until_up)" 200
has "it says which snapshot was made" "sudo hbc restore $ID before-" /run/said
t "holes stay holes" "$(/usr/bin/stat -c '%s' $H/holes) $([ "$(/usr/bin/stat -c %b $H/holes)" -lt 100 ] && echo small)" "52428800 small"
# Cut off halfway: the reader does not read, so tar stands still. Then what Incus does, and the command on the server too.
maker 'head -c 3000000 /dev/urandom >noise'
for cut in "the one inside" "both"; do
  mkfifo /run/slow
  # shellcheck disable=SC2217   # that it does not read is the point
  sleep 60 </run/slow & slow=$!
  box backup >/run/slow 2>/run/said </dev/null & server=$!
  for _ in $(seq 100); do ! pgrep -x tar >/dev/null || break; sleep 0.05; done; sleep 0.3
  off=$(state)
  [ "$cut" != both ] || kill -TERM $server
  pkill -9 -f '^bash -c #!/bin/bash.*copy out$'
  wait $server; code=$?; kill $slow; rm /run/slow
  t "a backup cut off, $cut killed: was off, fails, and it answers again" "$off $([ $code != 0 ] && echo fails) $(until_up)" "000 fails 200"
done
# Cut off between the two: the homes have changed places, and today's interface is not installed yet.
bash $LIB/copy.sh in </run/backup >/run/said 2>&1; t "without the installing that follows, there is still one that answers" "$? $(until_up)" "0 200"
t "the key is the same, and again for nobody" "$(sha256sum <$KEY) $(/usr/bin/stat -c %a $KEY)" "$key 0"
t "the files are as they were" "$(cat $H/apps/one/link) $(readlink $H/apps/one/link) $([ -e $H/later ] || echo gone)" "keep kept gone"
kill "$(cat $H/service.pid)"

echo "--- owners, which this corner does not really have"
sed -i '/^maker:x:0:/d' /etc/passwd
rm -rf /home/maker; mkdir -p $H/data; echo key >$H/data/handed.key; echo x >$H/data/of-root; chmod 0 $H/data/handed.key; chmod 644 $H/data/of-root; chmod 750 $H
cat >/run/owners <<'E2'
chown -R maker:maker /home/maker; chown root:root /home/maker/data/of-root
bash /usr/local/lib/home-base-containers/copy.sh out >/run/owned
rm -rf /home/maker; mkdir /home/maker; chown maker:maker /home/maker
bash /usr/local/lib/home-base-containers/copy.sh in </run/owned
cd /home/maker; /usr/bin/stat -c '%a %U:%G %n' . data/handed.key data/of-root
E2
put systemctl </dev/null
t "each file has its owner and rights back" "$(FAKEROOTDONTTRYCHOWN=1 fakeroot bash /run/owners 2>/run/said | tr '\n' ' ')" "750 maker:maker . 0 maker:maker data/handed.key 644 root:root data/of-root "

echo "--- putting back, killed before each of its commands"
cat >/run/killed <<'E2'
copy() { bash /usr/local/lib/home-base-containers/copy.sh "$@"; }
home() { rm -rf /home/maker; mkdir -p /home/maker; echo "$1" >/home/maker/one; echo "$1" >/home/maker/two; chown -R maker:maker /home/maker; }
home new; copy out >/run/good
for ((n=1; n<200; n++)); do
  home old; echo off >/run/things
  bash -Tc 'n=0; trap "((++n == '$n')) && kill -9 \$\$" DEBUG; . /usr/local/lib/home-base-containers/copy.sh' copy in </run/good; code=$?
  [ $code != 0 ] || break
  copy on
  now="$(cat /home/maker/one /home/maker/two | tr '\n' ' ')$(ls -A /home) $(cat /run/things)"
  case $now in "old old maker on"|"new new maker on") ;; *) echo "step $n: $now" ;; esac
  # And without that repair: the same backup again.
  home old; bash -Tc 'n=0; trap "((++n == '$n')) && kill -9 \$\$" DEBUG; . /usr/local/lib/home-base-containers/copy.sh' copy in </run/good
  copy in </run/good; now="$? $(cat /home/maker/one /home/maker/two | tr '\n' ' ')$(ls -A /home)"
  [ "$now" = "0 new new maker" ] || echo "step $n, again: $now"
done
echo "$n steps" >&2; [ $n -gt 15 ] && [ $n -lt 200 ] && echo "all steps"
E2
put systemctl <<'E2'
#!/bin/sh
case $1 in start) echo on ;; stop) echo off ;; esac >/run/things
[ "$1" != stop ] || [ ! -e /run/hangs ] || exec sleep 100
E2
t "always a whole home, old or new; and the same backup goes in after it" "$(FAKEROOTDONTTRYCHOWN=1 fakeroot bash /run/killed 2>/run/said)" "all steps"; tail -1 /run/said

echo "--- a program of this person that does not want to stop"
cat >/run/hanging <<'E2'
rm -rf /home/maker; mkdir /home/maker; chown maker:maker /home/maker; touch /run/hangs; echo on >/run/things
for what in out in; do
  bash /usr/local/lib/home-base-containers/copy.sh $what </run/good >/dev/null & copy=$!
  for _ in $(seq 100); do [ "$(cat /run/things)" != off ] || break; sleep 0.05; done
  was=$(cat /run/things); kill -9 $copy; wait $copy
  # The stop still hangs. Starting again must not wait for it.
  timeout 5 bash /usr/local/lib/home-base-containers/copy.sh on; echo "$was $? $(cat /run/things) $(ls -A /home)"
done
E2
t "cut off while the stop hangs: starts again at once" "$(FAKEROOTDONTTRYCHOWN=1 fakeroot bash /run/hanging 2>/run/said | tr '\n' ' ')" "off 0 on maker off 0 on maker "
pkill -x sleep; rm /run/hangs

echo "--- killed while the interface is being copied"
cat >/run/copying <<'E2'
rm -rf /home/maker; mkdir -p /home/maker/home-base; touch /home/maker/home-base/{1..6000}; chown -R maker:maker /home/maker
for ((n=0; n<15; n++)); do
  bash /usr/local/lib/home-base-containers/copy.sh in </run/good & copy=$!
  while kill -0 $copy 2>/dev/null && [ ! -e /home/.coming-back/maker/home-base ]; do :; done
  kill -9 $copy; wait $copy; killed=$?
  bash /usr/local/lib/home-base-containers/copy.sh on; echo "$killed $(cat /run/things) $(ls /home/maker/home-base | wc -l)"
done
E2
t "15 times: always starts again, with a whole one" "$(FAKEROOTDONTTRYCHOWN=1 fakeroot bash /run/copying 2>/run/said | sort | uniq -c | tr -s ' ')" " 15 137 on 6000"
exit $failed
