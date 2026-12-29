#!/bin/sh
# Adds home base as one new site to an nginx that runs in a Docker container on this machine.
#
#     sh setup/nginx-container.sh home.example.org          add it
#     sh setup/nginx-container.sh home.example.org undo     take it away again
#
# It adds one file and one folder in conf.d and one certificate. It changes no existing file and
# restarts no container; nginx only reads its settings again, after checking them. If the new site
# does not work, it takes it away again by itself.
# More than one such container? Put NGINX=<its name> in front.
set -u
cd "$(dirname "$0")/.." || exit 1
NAME=${1:-}; OWN=home-base$(sed 's/^/-/' .place 2>/dev/null); SITE=/etc/nginx/conf.d/zz-$OWN.conf; SOCKETS=/etc/nginx/conf.d/$OWN; ACME=/etc/letsencrypt/acme
OWN_CERTIFICATE="# Its certificate was made along with it, and goes with it."
stop() { echo "$*" >&2; exit 1; }
echo "$NAME" | grep -Eq '^([a-z0-9-]+\.)+[a-z0-9-]+$' || stop "Give the name, for example: sh setup/nginx-container.sh home.example.org"

# --- look, change nothing ---
D=docker; $D ps >/dev/null 2>&1 || D="sudo docker"
[ -n "${NGINX:-}" ] || NGINX=$($D ps --filter publish=443 --format '{{.Names}} {{.Image}}' | awk '/nginx/ { print $1 }')
[ "$(echo "$NGINX" | wc -w)" = 1 ] || stop "Which container is it? Found: ${NGINX:-none}. Put NGINX=<name> in front of this command."
in_it() { $D exec "$NGINX" "$@"; }
from() { $D inspect -f "{{range .Mounts}}{{if eq .Destination \"$1\"}}{{.Source}}{{end}}{{end}}" "$NGINX"; }
CONF=$(from /etc/nginx/conf.d); LE=$(from /etc/letsencrypt)
[ -n "$CONF" ] && [ -n "$LE" ] || stop "This container does not have conf.d and letsencrypt as folders of this machine. See ./home-base address for what it needs."
if in_it sh -c 'command -v certbot' >/dev/null; then CERTBOT="$D exec $NGINX certbot"; HOOK="nginx -s reload"
elif command -v certbot >/dev/null && [ "$LE" = /etc/letsencrypt ]; then CERTBOT="sudo certbot"; HOOK="docker exec $NGINX nginx -s reload"
else stop "No certbot found, in the container or here, so this cannot get a certificate. See ./home-base address for what is needed."; fi

works() { curl -s -m 8 "https://$NAME/api/state" | grep -q '"localOnly":false'; }
# The wait is for the old parts of nginx, which still answer for a moment.
reload() { in_it nginx -t 2>/dev/null && in_it nginx -s reload 2>/dev/null && sleep 1; }
# Only what this script made: its file, and the certificate when that file says so.
take_away() {
  made=$(in_it sh -c "grep -sxF '$OWN_CERTIFICATE' $SITE")
  in_it rm -f "$SITE"; reload || return 1
  [ -z "$made" ] || in_it test ! -e "/etc/letsencrypt/renewal/$NAME.conf" || $CERTBOT delete --cert-name "$NAME" --non-interactive
}
have=$(in_it sh -c "sed -n 's/^ *server_name \(.*\);.*/\1/p' $SITE 2>/dev/null" | head -n 1)
if [ "${2:-}" = undo ]; then
  [ "$have" = "$NAME" ] || stop "Nothing is changed. The site this script made is: ${have:-none}."
  take_away || stop "Not everything went well. Look at: $D exec $NGINX nginx -t"
  echo "The site is gone. Home base itself still runs."
  in_it test ! -e "/etc/letsencrypt/renewal/$NAME.conf" || echo "The certificate for $NAME was not made by this script, so it is still there. Does nothing else use it? It cannot renew without a site: $CERTBOT delete --cert-name $NAME"
  exit 0
fi
again="sh setup/nginx-container.sh $have undo"
[ -z "$have" ] || [ "$have" = "$NAME" ] || stop "Nothing is changed. Home base already has a site here, $have, and can have one. To take that away first: $again"
if [ -n "$have" ]; then
  works || stop "Nothing is changed. The site is there already, but https://$NAME does not lead to home base now. Look at ./home-base health. To make the site anew: $again, and then this again."
  echo "https://$NAME is there already, and works."; exit 0
fi
in_it nginx -t 2>/dev/null || stop "nginx already has a mistake in its settings. Solve that first: $D exec $NGINX nginx -t"
settings=$(in_it nginx -T 2>/dev/null | sed 's/#.*//')
echo "$settings" | grep -Eq '^[[:space:]]*include +/etc/nginx/conf.d/\*\.conf;' || stop "This nginx does not read conf.d/*.conf. See ./home-base address for what it needs."
! echo "$settings" | grep -E 'listen[[:space:]]+([0-9]+\.){3}[0-9]+:(80|443)[^0-9]' | grep -qv '[[:space:]]0\.0\.0\.0:' ||
  stop "The sites in this nginx listen at one address of the machine only, and the new one would have to as well. This script cannot do that. See ./home-base address for what it needs."
! echo "$settings" | tr '\n' ' ' | grep -oE 'server_name[^;]*' | tr -s ' \t' '\n' | grep -qxF "$NAME" || stop "nginx already has a site for $NAME."

# What visitors get who ask for a name that no site has. Without a site marked default_server that is
# the first one nginx read, and that could now be ours.
unknown() {
  for at in http:80 https:443; do
    got=$(curl -sk -m 10 -o /dev/null -w '%{http_code} %{redirect_url}' --resolve "nobody.invalid:${at#*:}:127.0.0.1" "${at%:*}://nobody.invalid/")
    # 7: nothing listens there, so nothing is taken from anybody. Closing without an answer is a choice, and counts.
    # Of a redirect only where it leads: the rest can differ each time.
    [ $? = 7 ] || echo "${at%:*} $got" | sed 's#\(://[^/?]*\).*#\1#'
  done
}
before=$(unknown)
same() { now=$(unknown); [ -z "$(echo "$before" | grep -vxF "$now")" ]; }

# --- from here on, everything can be taken back ---
moved=
failed() {
  trap '' INT TERM HUP; echo "$*" >&2; take_away >&2 && echo "The new site is taken away again. nginx is as it was before." >&2
  [ -z "$moved" ] || echo "Home base itself is set to https://$NAME now. To have it only on this machine: ./home-base address off, and then ./home-base install" >&2
  exit 1
}
trap 'failed "Stopped."' INT TERM HUP
v6() { ! echo "$settings" | grep -Eq "listen +\[::\]:$1" || echo "    listen [::]:$1$2;"; }
write() { $D exec -i "$NGINX" sh -c "cat > $SITE"; }
http="server {
    listen 80;
$(v6 80 '')
    server_name $NAME;
    location /.well-known/acme-challenge/ { root $ACME; }
    location / { return 301 https://\$host\$request_uri; }
}"
if in_it test ! -e "/etc/letsencrypt/live/$NAME/fullchain.pem"; then
  http="$OWN_CERTIFICATE
$http"
  # First without https: with a certificate that is not there, all sites would stay away after a restart of nginx.
  echo "$http" | write && reload || failed "nginx does not accept the new site."
  word=$(id -u)-$$; there=$ACME/.well-known/acme-challenge
  in_it sh -c "mkdir -p $there && echo $word > $there/test"
  got=$(curl -s -m 8 "http://$NAME/.well-known/acme-challenge/test")
  in_it rm -f "$there/test"
  [ "$got" = "$word" ] || failed "$NAME does not lead to this nginx. Does its DNS record point to this machine? A new one can take a while."
  # With several accounts certbot wants to know which: the one most of the other certificates use.
  account=$(in_it sh -c "sed -n 's/^account = //p' /etc/letsencrypt/renewal/*.conf 2>/dev/null" | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }')
  $CERTBOT certonly --webroot -w "$ACME" -d "$NAME" --deploy-hook "$HOOK" --non-interactive ${account:+--account "$account"} ||
    failed "There is no certificate. No account at Let's Encrypt yet? Make one with: $CERTBOT register"
fi
# Last, so that home base only moves to the address when that leads here.
in_it install -d -o "$(id -u)" -g "$(in_it id -g nginx)" -m 710 "$SOCKETS" || failed "The folder for the socket could not be made."
[ -x "$CONF/$OWN" ] || failed "Your account cannot get to $CONF/$OWN."
moved=1
./home-base install "https://$NAME" "$CONF/$OWN" >/dev/null || failed "Home base does not run."
$D exec -u nginx "$NGINX" test -w "$SOCKETS/web.sock" || failed "nginx cannot get to the socket of home base."

extra=$(in_it sh -c 'cd /etc/letsencrypt; [ ! -e options-ssl-nginx.conf ] || echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"; [ ! -e ssl-dhparams.pem ] || echo "    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;"')
site() { echo "$http"; ./home-base address | sed -n '/^server {/,/^}/p' | while IFS= read -r line; do case $line in
    *"listen 443 ssl;") echo "$line"; v6 443 " ssl";;
    *"# http2 on;"*) [ -z "$1" ] || echo "    $1";;
    *"ssl_certificate "*) echo "    ssl_certificate     /etc/letsencrypt/live/$NAME/fullchain.pem;";;
    *"ssl_certificate_key "*) echo "    ssl_certificate_key /etc/letsencrypt/live/$NAME/privkey.pem;"; echo "$extra";;
    *) printf '%s\n' "$line";;
  esac; done; }
# HTTP/2 only where nginx has it for one site. Before 1.25.1 it is for a whole address, so for the other sites too.
{ site "http2 on;" | write && reload; } || { site "" | write && reload; } || failed "nginx does not accept the new site."
works || { sleep 3; works; } || failed "https://$NAME does not lead to home base."
same || { sleep 3; same; } || failed "Visitors with an unknown name now get something else than before, probably home base. Mark the site they should get as default_server first, and run this again."
trap - INT TERM HUP

in_it sh -c 'cat /etc/crontabs/* /etc/cron.d/* /var/spool/cron/crontabs/* 2>/dev/null' | grep -q 'certbot.*renew' || systemctl list-timers 2>/dev/null | grep -q certbot ||
  echo "Note: nothing here seems to renew certificates by itself. This one ends in 90 days."
echo "https://$NAME works. Your other sites were not changed; look at one of them to be sure."
echo "To take it away again: sh setup/nginx-container.sh $NAME undo"
./home-base link 2>/dev/null || true
