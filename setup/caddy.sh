#!/bin/sh
# For a machine without a web server: installs Caddy and lets it pass one name on to home base.
# Caddy gets and renews the certificate by itself. It comes from the package source of its makers,
# see get-caddy.sh. A Caddy that is there already is left as it is.
#
#     sh setup/caddy.sh home.example.org
#
# It adds one file, /etc/caddy/conf.d/home-base.caddy, and one line to the Caddyfile that includes it.
set -u
cd "$(dirname "$0")/.." || exit 1
NAME=${1:-}; SOCKETS=/srv/home-base; CONF=/etc/caddy
stop() { echo "$*" >&2; exit 1; }
echo "$NAME" | grep -Eq '^([a-z0-9-]+\.)+[a-z0-9-]+$' || stop "Give the name, for example: sh setup/caddy.sh home.example.org"
command -v curl >/dev/null || sudo apt-get install -y curl || stop "This needs curl."
if ! command -v caddy >/dev/null; then
  for port in 80 443; do
    curl -s -m 3 -o /dev/null "http://127.0.0.1:$port/"
    [ $? = 7 ] || stop "Something here already uses port $port. See ./home-base address for what it needs."
  done
  command -v apt-get >/dev/null || stop "Install Caddy first (https://caddyserver.com/docs/install), and run this again."
  sudo sh setup/get-caddy.sh || exit 1
elif ! caddy version | grep -Eq '^v?(2\.(1[1-9]|[2-9][0-9])|[3-9])'; then
  echo "Your Caddy is $(caddy version | cut -d' ' -f1), an old one with known holes. It is left as it is. For a newer one: https://caddyserver.com/docs/install"
fi
sudo install -d -o "$(id -un)" -g caddy -m 710 "$SOCKETS" || stop "The folder for the socket could not be made."
./home-base install "https://$NAME" "$SOCKETS" >/dev/null || stop "Home base does not run."
sudo mkdir -p "$CONF/conf.d"
printf '%s {\n\treverse_proxy unix/%s/web.sock {\n\t\theader_up X-Real-IP {remote_host}\n\t}\n}\n' "$NAME" "$SOCKETS" |
  sudo tee "$CONF/conf.d/home-base.caddy" >/dev/null
grep -qs '^import .*conf\.d/\*\.caddy' "$CONF/Caddyfile" || printf '\nimport %s/conf.d/*.caddy\n' "$CONF" | sudo tee -a "$CONF/Caddyfile" >/dev/null
sudo caddy validate --adapter caddyfile --config "$CONF/Caddyfile" >/dev/null 2>&1 && sudo systemctl reload caddy || {
  sudo rm "$CONF/conf.d/home-base.caddy"; stop "Caddy does not accept this. The new file is removed again."; }
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  if curl -s -m 5 "https://$NAME/api/state" | grep -q '"localOnly":false'; then echo "https://$NAME works."; ./home-base link 2>/dev/null; exit 0; fi
  sleep 2
done
stop "https://$NAME does not work yet. Does its DNS record point to this machine, and are ports 80 and 443 open in its firewall? Caddy keeps trying: journalctl -u caddy"
