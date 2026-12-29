#!/bin/bash
# sudo hbc uninstall : takes the program away, not the packages. Only when nobody is left.
set -euo pipefail
ETC=/etc/home-base-containers DATA=/var/lib/home-base-containers
if compgen -G "$ETC/c??????.conf" >/dev/null; then echo "There are still people, perhaps removed ones: sudo hbc list, then remove and purge them." >&2; exit 1; fi
[ ! -e $DATA/shared ] || { echo "The shared data is still on. Taking that away deletes everything in it: sudo hbc shared off" >&2; exit 1; }
read -r -p 'This switches containers for other people off. Home base itself stays. Type "uninstall": ' word
[ "$word" = uninstall ] || { echo "Nothing was changed."; exit 1; }
owner=$(cat $ETC/owner)
runuser -l "$owner" -c 'claude mcp remove --scope user hbc' >/dev/null 2>&1 </dev/null || true
systemctl disable -q --now hbc-helper hbc-web
if [ -e $ETC/caddy ]; then
  rm -f /etc/caddy/conf.d/hbc-*.caddy
  gpasswd -d caddy hbc-front >/dev/null || true
  systemctl reload caddy || true
fi
cd /; rm -rf $ETC $DATA /usr/local/lib/home-base-containers /usr/local/bin/hbc /usr/local/bin/hbc-mcp /etc/systemd/system/hbc-* /etc/udev/rules.d/90-hbc-pool.rules /run/hbc
systemctl daemon-reload; udevadm control --reload
for a in hbc-web hbc-door; do userdel $a; done
groupdel hbc-front
echo "Gone. These packages stay, because something else may use them: incus-base incus-client btrfs-progs python3-fido2 qrencode caddy"
echo "Caddy keeps its package source and automatic updates: /etc/apt/sources.list.d/home-base-caddy.sources, /etc/apt/apt.conf.d/52home-base-caddy"
echo "It also stays closed to other programs here: the lines at the top of /etc/caddy/Caddyfile and /etc/systemd/system/caddy.service.d/home-base-admin.conf belong together"
