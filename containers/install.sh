#!/bin/bash
# sudo containers/install.sh PEOPLE HOME      such as: people.example.org home.example.org
# Switches on containers for other people, on the main server. `./home-base containers` gives the whole line.
# PEOPLE: everyone gets an address under it. HOME: the address of home base here, whose passkeys approve.
# First looks whether everything fits, and changes nothing when it does not.
set -euo pipefail
HERE=$(cd "$(dirname "$(readlink -f "$0")")" && pwd) LIB=/usr/local/lib/home-base-containers ETC=/etc/home-base-containers
[ "$(id -u)" = 0 ] || { echo "Use: sudo $0 people.example.org home.example.org" >&2; exit 1; }
BASE=${1:-$(cat $ETC/base 2>/dev/null || true)} HOME_NAME=${2:-$(cat $ETC/home 2>/dev/null || true)}
# The owner of the files is the account that runs home base. Set once; installing again never changes it. The folder follows
# where this is run from, because home base can move to another one (install --move).
OWNER=$(cat $ETC/owner 2>/dev/null || stat -c %U "$HERE/..")
if [ "$HERE" = "$LIB/source/containers" ]; then FOLDER=$(cat $ETC/folder); else FOLDER=$(dirname "$HERE"); fi

bad=()
no() { bad+=("$1"); }
[ "$HERE" = "$LIB/source/containers" ] || [ "$(stat -c %U "$HERE/..")" = "$OWNER" ] || no "It belongs to the account $OWNER, and this folder does not"
[ ! -e "$HERE/../.place" ] || no "This folder is of a second home base, to try something. Use the folder of the ordinary one"
name='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
[[ $BASE =~ $name && ${#BASE} -le 200 ]] || no "Give the name under which everyone gets an address, such as people.example.org"
[[ $HOME_NAME =~ $name && ${#HOME_NAME} -le 200 ]] || no "Give the address of home base on this server as well, such as home.example.org"
[[ .$BASE != *".$HOME_NAME" && .$HOME_NAME != *".$BASE" ]] || no "$BASE and $HOME_NAME may not be under each other. Use two names beside each other"
people=no; ! compgen -G "$ETC/c??????.conf" >/dev/null || people=yes
[ $people = no ] || [ "$(cat $ETC/base)" = "$BASE" ] || no "It is on for $(cat $ETC/base), and there are people in it. Changing the name would make every passkey useless."
if [ "$OWNER" = root ] || ! getent passwd "$OWNER" >/dev/null; then no "Home base has to be of an ordinary account, not of $OWNER"; fi
. /etc/os-release
[ "${ID:-} ${VERSION_ID:-}" = "ubuntu 26.04" ] || no "It is made for Ubuntu 26.04; this is ${PRETTY_NAME:-something else}"
[ "$(uname -m)" = x86_64 ] || no "It is made for x86_64 processors; this is $(uname -m)"
[ -d /run/systemd/system ] && ! systemd-detect-virt -cq || no "It needs a real or virtual server with systemd, not a container"
[[ $(iptables -V 2>/dev/null) == *nf_tables* ]] || no "iptables is missing, or not the nftables kind"
if [ $people = no ]; then
  [ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -ge 30 ] || no "The first person needs 30 GB of free disk (15 for them, 15 kept free); there is $(df --output=avail -h / | tail -1 | tr -d ' ')"
fi
[ "$(awk '/MemTotal/{print int($2/1024/1024+0.5)}' /proc/meminfo)" -ge 3 ] || no "It needs at least 3 GB of memory"
ip -4 route show default | grep . >/dev/null || no "There is no internet connection over IPv4"
if [ ${#bad[@]} = 0 ]; then
  leads() { timeout 5 getent ahostsv4 "$1" | awk '{print $1}' | sort -u || true; }
  here=$(leads "$HOME_NAME")
  [ -n "$here" ] || no "The name $HOME_NAME does not exist. Is that the address of home base?"
  for each in "approve.$HOME_NAME=approve.$HOME_NAME" "*.$BASE=cabcdef.$BASE"; do
    [ -n "$here" ] || break
    there=$(leads "${each#*=}")
    [ -n "$there" ] && [ -n "$(comm -12 <(echo "$here") <(echo "$there"))" ] ||
      no "Make a DNS record: name ${each%%=*}, type A, value ${here%%$'\n'*} ($([ -n "$there" ] && echo "now it leads to ${there%%$'\n'*}" || echo "it is not there yet"))"
  done
fi
. "$HERE/host/rights.sh"
if command -v caddy >/dev/null && [ -e $CADDYFILE ]; then
  top=$(grep -vEm1 '^[[:space:]]*(#|$)' $CADDYFILE || true)
  if [[ $top =~ ^[[:space:]]*\{[[:space:]]*(#.*)?$ ]] && ! is_closed $CADDYFILE; then
    no "$CADDYFILE has settings of its own at the top, between { and }. Now every program here can change what Caddy does. Put this line between them, in place of another that begins with admin: $CLOSED    Do not restart Caddy yourself: this script does, after making that folder"
  fi
  if getent passwd "$OWNER" >/dev/null; then
    while read -r file; do no "The account $OWNER, and so Claude, can change $file, and with that what Caddy does. Give it to root: sudo chown root: $file && sudo chmod go-w $file"; done < <(caddy_files_of "$OWNER")
  fi
fi
[ -t 0 ] && [ -t 1 ] || no "Run this yourself, in your own terminal over ssh"     # against a helpful Claude, not against a trick
if [ ${#bad[@]} -gt 0 ]; then
  echo "Nothing was changed. First:" >&2; printf -- '- %s\n' "${bad[@]}" >&2; exit 1
fi

# What the owner's Claude could use to go around every approval: rights.sh. The helper looks at the same, each time.
cat <<T

Containers for other people, on this server:
  People get addresses under:       $BASE
  Approving goes with passkeys of:  $HOME_NAME
  It will run as root from here:    $(readlink -f "$HERE/..")$([ "$HERE" = "$LIB/source/containers" ] || echo ", which Claude can change")
Are these the two names that you chose yourself?
T
rights=$(rights_of "$OWNER")
if [ -n "$rights" ] && [ "$(cat $ETC/rights 2>/dev/null || true)" != kept ]; then
  cat <<T

The account $OWNER can become administrator on this server, through: ${rights//$'\n'/, }.
Claude runs as that account, so it can too. You choose:

1. The names are right, and leave the rights so. For when you also build or run your own things here. Approving with
   your passkey then only guards against mistakes: a Claude that was tricked could get into everyone's container.
2. Take it away first. Best on a server that is mainly for other people. This script changes nothing about it; it shows
   the steps.
T
  read -r -p "Type 1 or 2: " choice || choice=
  if [ "$choice" != 1 ]; then steps_for "$OWNER"; echo; echo "Nothing was changed."; exit 1; fi
  rights=kept
else
  read -r -p "Type yes to go on: " choice || choice=
  [ "$choice" = yes ] || { echo "Nothing was changed."; exit 1; }
  rights=${rights:+kept}
fi

say() { echo; echo "== $*"; }
if [ "$HERE" != "$LIB/source/containers" ]; then
  # From here on root uses only its own copy, because the owner's Claude can change the folder of home base. Git runs as
  # the owner: what is set in that folder can start programs.
  say "Files"
  install -d -m 755 $LIB; rm -rf $LIB/source.new; mkdir -m 755 $LIB/source.new
  as_owner() { if [ "$(id -un)" = "$OWNER" ]; then "$@"; else runuser -u "$OWNER" -- "$@"; fi; }
  commit=$(cd / && as_owner git -C "$HERE/.." rev-parse "${HBC_REF:-HEAD}")
  (cd / && as_owner git -C "$HERE/.." archive "$commit") | (umask 022; tar -x --no-same-owner -C $LIB/source.new)
  [ -x $LIB/source.new/home-base ] && [ -x $LIB/source.new/containers/install.sh ] || { echo "The files of home base could not be copied. Nothing was switched on." >&2; exit 1; }
  echo "$commit" >$LIB/source.new/.commit
  rm -rf $LIB/source; mv $LIB/source.new $LIB/source
  install -d -m 755 $ETC; printf '%s' "$rights" >$ETC/rights
  HERE=$LIB/source/containers
fi

say "Packages"
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
apt-get -qq update
apt-get -qq install -y --no-install-recommends --no-upgrade python3-fido2 qrencode incus-base incus-client btrfs-progs >/dev/null
systemctl disable -q --now incus-user.socket 2>/dev/null || true
# Our own Caddy, or free ports: we do the https. Otherwise the existing web server keeps it.
if [ -e $ETC/caddy ] || [ -z "$(ss -Hltn 'sport = :80 or sport = :443')" ] || systemctl is-active -q caddy; then OURS=yes; else OURS=no; fi
CAME=no
[ $OURS = no ] || command -v caddy >/dev/null || { CAME=yes; sh "$HERE/../setup/get-caddy.sh"; }     # before anything of ours, since it may stop here

say "Accounts and settings"
for a in hbc-web hbc-door; do id -u $a >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin $a; done
getent group hbc-front >/dev/null || groupadd --system hbc-front
install -d -m 700 /var/lib/home-base-containers
cp $LIB/source/.commit $LIB/version
echo "$OWNER" >$ETC/owner; echo "$FOLDER" >$ETC/folder; echo "$BASE" >$ETC/base
# What a container gets: the same version, without the part that switches this on.
tar -C $LIB/source --exclude=./containers --exclude=./.commit --transform 's,^\.,home-base,' -czf $LIB/home-base.new . && mv $LIB/home-base.new $LIB/home-base.tar.gz
install -m 755 "$HERE"/host/*.sh "$HERE"/uninstall.sh "$HERE"/host/*.py "$HERE"/helper/*.py "$HERE"/helper/hbc "$HERE"/web/web.py "$HERE"/mcp/hbc-mcp $LIB/
install -m 644 "$HERE"/host/hbc-*@.* "$HERE"/host/*.rules "$HERE"/web/page.* "$HERE"/mcp/panel.html $LIB/
install -m 644 "$HERE"/host/hbc-*@.* "$HERE"/host/hbc-shared*.* "$HERE"/helper/hbc-helper.service "$HERE"/web/hbc-web.service /etc/systemd/system/
install -m 644 "$HERE"/host/90-hbc-pool.rules /etc/udev/rules.d/
ln -sf $LIB/hbc $LIB/hbc-mcp /usr/local/bin/

if [ $OURS = yes ]; then
  say "Web server"
  caddy version | grep -E '^v?(2\.(1[1-9]|[2-9][0-9])|[3-9])' >/dev/null || echo "Your Caddy is $(caddy version | cut -d' ' -f1), an old one with known holes. It was left as it is; https://caddyserver.com/docs/install has a newer one."
  install -d /etc/systemd/system/caddy.service.d
  printf '[Service]\nRuntimeDirectory=caddy-admin\nRuntimeDirectoryMode=0700\n' >/etc/systemd/system/caddy.service.d/home-base-admin.conf
  elsewhere=$(grep -hE '^[[:space:]]*import[[:space:]]+[/~]' $CADDYFILE /etc/caddy/conf.d/*.caddy 2>/dev/null | grep -vF 'import /etc/caddy/' || true)
  [ -z "$elsewhere" ] || printf 'Caddy also reads files from elsewhere. Only root may be able to change those, or they get around your approval:\n%s\n' "$elsewhere"
  if ! is_closed $CADDYFILE; then
    [ $CAME = yes ] || echo "Caddy was here before. Until now every program here could change what it does and read the keys of its certificates. Does Claude run here, and do you doubt it? Then a fresh server is best."
    { printf '# Only Caddy itself and root may change what it does while it runs. Containers for other people depend on this.\n{\n\t%s\n}\n\n' "$CLOSED"; cat $CADDYFILE; } >$CADDYFILE.new
    is_closed $CADDYFILE.new || { rm $CADDYFILE.new; echo "Stopped: Caddy could not be closed to other programs here. $CADDYFILE is as it was. Put this at its top, and run this again: { $CLOSED }" >&2; exit 1; }
    cat $CADDYFILE.new >$CADDYFILE; rm $CADDYFILE.new
  fi
  systemctl daemon-reload; systemctl restart caddy
  [ -z "$(web_open)" ] && [ -S /run/caddy-admin/admin.sock ] || { echo "Stopped: Caddy is not closed to other programs here. See: systemctl status caddy; ss -ltnp 'sport = :2019'" >&2; exit 1; }
  # Only now it may reach the window and the people.
  usermod -aG hbc-front caddy
  install -d -m 755 /etc/caddy/conf.d
  grep -qs '^import .*conf\.d/\*\.caddy' /etc/caddy/Caddyfile || printf '\nimport /etc/caddy/conf.d/*.caddy\n' >>/etc/caddy/Caddyfile
  printf '%s {\n\treverse_proxy unix//run/hbc/web/web.sock {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n' "approve.$HOME_NAME" >/etc/caddy/conf.d/hbc-approve.caddy
  touch $ETC/caddy
fi

say "Start"
echo "$HOME_NAME" >$ETC/home; chmod 644 $ETC/{base,home,folder}     # this is what tells home base that it is on
systemctl daemon-reload; udevadm control --reload
systemctl enable -q hbc-helper hbc-web
systemctl restart hbc-helper hbc-web
sync     # all of the above, before a power cut can leave some of it empty
for _ in $(seq 50); do hbc list >/dev/null 2>&1 && [ -S /run/hbc/web/web.sock ] && break; sleep 0.2; done
hbc list >/dev/null
# Caddy only gets its new group with a restart, not a reload.
[ $OURS = no ] || systemctl restart caddy

$LIB/shared.py update || echo "The shared data was not updated; everything else was. Try again: sudo hbc shared update" >&2     # when that is on

claude=$(runuser -l "$OWNER" -c 'command -v claude' 2>/dev/null </dev/null || true)
if [ -n "$claude" ]; then
  runuser -l "$OWNER" -c 'claude mcp get hbc >/dev/null 2>&1 || claude mcp add --scope user hbc -- /usr/local/bin/hbc-mcp >/dev/null' </dev/null && echo "Claude can use it from the next conversation on. In the chat, allow its cards once: Conversations, Outside tools, hbc, May show cards."
else
  echo "To use it from Claude, as the account $OWNER: claude mcp add --scope user hbc -- /usr/local/bin/hbc-mcp"
fi

if [ $OURS = no ]; then
  say "Your web server"
  echo "It will pass on the window and everyone's address. So only root may be able to change what it does, not the account $OWNER. Is it Caddy? Then also: $CLOSED"
  cat <<N
Ports 80 and 443 are in use, so nothing was changed there. It needs certificates for approve.$HOME_NAME and *.$BASE, and this (for nginx):

map \$http_upgrade \$hbc_connection { default upgrade; "" ""; }
server {
    listen 443 ssl;
    server_name "~^(?<hbc>c[a-z0-9]{6})\\.${BASE//./\\.}\$" approve.$HOME_NAME;
    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    set \$hbc_way /run/hbc/door/\$hbc.sock;
    if (\$host = approve.$HOME_NAME) { set \$hbc_way /run/hbc/web/web.sock; }
    location / {
        proxy_pass http://unix:\$hbc_way:;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$hbc_connection;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}

Its worker must be in the group hbc-front (number $(getent group hbc-front | cut -d: -f3)). Is it in a container? Then that also needs the folder /run/hbc, read-only.
N
fi

say "What is left for you"
echo "Two passkeys have to be able to approve, on two devices, so that losing one does not lock you out. Make both in home base"
echo "first (the small person at the top right, Add a device). Then, for each of the two: sudo hbc link"
echo "After that: ask Claude to add someone, or sudo hbc add NAME. Everything else: sudo hbc"
