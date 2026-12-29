#!/bin/bash
# Switches it on with the real install.sh in the sandbox and uses it with a real web server and browser. See whole.mjs.
# Needs tests/setup.sh once.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${INSIDE:-}" != yes ]; then
  export CACHE=${CACHE:-$HOME/.cache/hbc-test} NODE_MODULES=${NODE_MODULES:-$(realpath ../node_modules)} REAL_HOME=$HOME
  HBC_REF=$(git stash create); export HBC_REF=${HBC_REF:-HEAD}      # the files as they are now, committed or not
  exec tests/sandbox.sh "$PWD/tests/whole.sh"
fi
cp -r "$CACHE"/root/usr/lib/python3 /usr/local/lib/python3.14
cp "$CACHE"/root/usr/bin/qrencode /usr/local/bin/qrencode-real
printf '#!/bin/sh\nLD_LIBRARY_PATH=%s exec /usr/local/bin/qrencode-real "$@"\n' "$CACHE/root/usr/lib/x86_64-linux-gnu" >/usr/local/bin/qrencode; chmod +x /usr/local/bin/qrencode
for n in systemctl systemd-run systemd-detect-virt apt-get dpkg udevadm losetup fallocate id stat df useradd usermod groupadd runuser; do ln -s "$PWD/tests/stand-ins/install" /usr/local/bin/$n; done
ln -s "$PWD/tests/stand-ins/incus" /usr/local/bin/incus
export PATH=/usr/local/bin:$PATH
mkdir -p /run/systemd/system /etc/udev/rules.d /etc/systemd/system
ip link add wan0 type dummy; ip addr add 203.0.114.1/24 dev wan0; ip link set wan0 up; ip route add default via 203.0.114.2
echo "someone:x:1002:1002::/run:/bin/sh" >>/etc/passwd; echo "someone:x:1002:" >>/etc/group; unset SUDO_USER
rm -rf /usr/local/lib/home-base-containers /etc/home-base-containers

sed "s/^hosts:.*/hosts: files/" /etc/nsswitch.conf >/run/names; cat /run/names >/etc/nsswitch.conf      # there is no DNS in here to wait for
refuses() { local words=$1; shift; ! ./install.sh "$@" >/run/refused 2>&1 </dev/null && grep -- "$words" /run/refused >/dev/null || { echo "not refused with: $words"; cat /run/refused; exit 1; }; }
untouched() { [ ! -e /etc/home-base-containers ] && [ ! -e /usr/local/lib/home-base-containers ] && ! grep -q hbc /etc/passwd || { echo "something was changed"; exit 1; }; }
echo "--- refuses, and changes nothing"
refuses "Give the name under which" "bad name" home.example.org
refuses "address of home base" people.example.org
for pair in "home.example.org home.example.org" "people.home.example.org home.example.org" "example.org home.example.org"; do refuses "may not be under each other" $pair; done
refuses "The name home.example.org does not exist" people.example.org home.example.org
echo "127.0.0.1 home.example.org" >>/etc/hosts
refuses "Make a DNS record: name approve.home.example.org, type A, value 127.0.0.1 (it is not there yet)" people.example.org home.example.org
refuses 'Make a DNS record: name \*.people.example.org, type A, value 127.0.0.1 (it is not there yet)' people.example.org home.example.org
echo "203.0.113.9 approve.home.example.org" >>/etc/hosts; echo "127.0.0.1 cabcdef.people.example.org" >>/etc/hosts
refuses "now it leads to 203.0.113.9" people.example.org home.example.org
sed 's/^203.0.113.9 /127.0.0.1 /' /etc/hosts >/run/hosts; cat /run/hosts >/etc/hosts
refuses "Run this yourself, in your own terminal" people.example.org home.example.org
untouched
typed() { script -qec "$1 people.example.org home.example.org" /dev/null <<<"$2"; }      # as in a terminal
echo "--- the names are asked, and nothing is changed without a yes"
for answer in "" no 1; do ! typed ./install.sh "$answer" >/run/refused 2>&1 || exit 1; grep "under: *people.example.org" /run/refused >/dev/null; untouched; done
echo "--- a Caddy with settings of its own, open to every program: says what to add"
mkdir -p /etc/caddy; cp "$CACHE/root/usr/bin/caddy" /usr/local/bin/
for block in 'email me@example.org' 'admin localhost:2020' 'admin off'; do
  printf '{\n\t%s\n}\n' "$block" >/etc/caddy/Caddyfile
  refuses "admin unix//run/caddy-admin/admin.sock" people.example.org home.example.org
done
{ for _ in $(seq 20000); do echo '# a long file'; done; printf '{\n\temail me@example.org\n}\n'; } >/etc/caddy/Caddyfile
refuses "admin unix//run/caddy-admin/admin.sock" people.example.org home.example.org
printf ':80 {\n\trespond hello\n}\n' >/etc/caddy/Caddyfile; echo /etc/caddy/Caddyfile >/run/writable
refuses "sudo chown root: /etc/caddy/Caddyfile" people.example.org home.example.org
rm -r /etc/caddy /usr/local/bin/caddy /run/writable; untouched
echo "--- Claude's account can become administrator: one question, and nothing is changed without a 1"
echo " sudo docker" >/run/groups
for choice in "" 2 yes; do
  ! typed ./install.sh "$choice" >/run/refused 2>&1 || exit 1
  grep "the group sudo, the group docker" /run/refused >/dev/null; grep "gpasswd -d someone docker" /run/refused >/dev/null; grep "Nothing was changed" /run/refused >/dev/null
  untouched
done
echo "--- switches on"
typed ./install.sh 1 >/run/said || { cat /run/said; exit 1; }
[ -z "$(ss -Hltn 'sport = :2019')" ] && [ -S /run/caddy-admin/admin.sock ] || { echo "Caddy still takes orders from everybody"; exit 1; }
[ "$(grep -c 'admin unix' /etc/caddy/Caddyfile)" = 1 ]
[ "$(cat /etc/home-base-containers/rights)" = kept ]
grep "sudo hbc link" /run/said >/dev/null
[ ! -e /usr/local/lib/home-base-containers/source/.git ] && [ -e /usr/local/lib/home-base-containers/source/containers/install.sh ]
tar -tzf /usr/local/lib/home-base-containers/home-base.tar.gz >/run/list
grep -x "home-base/home-base" /run/list >/dev/null; ! grep "home-base/containers/" /run/list >/dev/null || exit 1
echo "--- again, from root's own copy: the owner, names and choice stay, and only the names are asked"
typed /usr/local/lib/home-base-containers/source/containers/install.sh yes >/run/said || { cat /run/said; exit 1; }
! grep "You choose" /run/said >/dev/null || exit 1
[ "$(grep -c 'admin unix' /etc/caddy/Caddyfile)" = 1 ]
[ "$(cat /etc/home-base-containers/{owner,base,home,folder} | tr '\n' ' ')" = "someone people.example.org home.example.org $(realpath ..) " ]
rm /run/groups
opened() { bash -c '. /usr/local/lib/home-base-containers/rights.sh; web_open'; }
[ -z "$(opened)" ]; cp /etc/caddy/Caddyfile /run/kept; sed -i 's#admin unix.*#admin localhost:2020#' /etc/caddy/Caddyfile
opened | grep "no longer close it" >/dev/null; cat /run/kept >/etc/caddy/Caddyfile
# From here on the owner's home base only has to say which passkeys it has. In its own folder, which root runs nothing from.
mkdir /run/folder; printf '#!/bin/sh\n[ "$1" = passkeys ] && cat /run/keys\n' >/run/folder/home-base; chmod +x /run/folder/home-base; echo /run/folder >/etc/home-base-containers/folder
echo "PASS  the installer: refusals, the one question, on, and again"
HOME=$REAL_HOME node tests/whole.mjs || { grep -v "\"level\"" /run/log | tail -40; tail -20 /run/called; exit 1; }
