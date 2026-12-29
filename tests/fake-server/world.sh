#!/bin/sh
# A small server in a closed-off corner of this machine, without rights on it: its own network,
# /etc and processes, a real nginx on ports 80 and 443 with another site, and stand-ins for
# docker, certbot and the service manager.   world.sh <folder> <name of nginx> <commands>
if [ "${INSIDE:-}" = "" ]; then
  INSIDE=1 exec unshare -U --map-current-user --keep-caps -n -m -p -f --kill-child --mount-proc sh "$0" "$@"
fi
PLACE=$1; export PLACE; NGINX_PROGRAM=$2; export NGINX_PROGRAM; HERE=$(cd "$(dirname "$0")" && pwd)
set -e
ip link set lo up
mkdir -p "$PLACE/etc" "$PLACE/conf.d" "$PLACE/letsencrypt/renewal" "$PLACE/home" "$PLACE/tmp"
for each in passwd group nsswitch.conf ld.so.cache ssl alternatives localtime; do [ ! -e /etc/$each ] || cp -r /etc/$each "$PLACE/etc/" 2>/dev/null || true; done
mkdir -p "$PLACE/etc/nginx/conf.d" "$PLACE/etc/letsencrypt" "$PLACE/etc/cron.d"
echo '0 0 * * * certbot renew --quiet' > "$PLACE/etc/cron.d/certbot"
echo "127.0.0.1 localhost another.example.org $([ -e "$PLACE/no-dns" ] || echo home.example.org)" > "$PLACE/etc/hosts"
mount --bind "$PLACE/etc" /etc
mount --bind "$PLACE/conf.d" /etc/nginx/conf.d; mount --bind "$PLACE/letsencrypt" /etc/letsencrypt
cd "$PLACE"
new_ec() { openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes "$@" 2>/dev/null; }
[ -e ca.pem ] || new_ec -x509 -days 30 -subj /CN=test -keyout ca.key -out ca.pem
CURL_CA_BUNDLE=$PLACE/ca.pem; NODE_EXTRA_CA_CERTS=$PLACE/ca.pem; HOME=$PLACE/home; HOME_BASE_DATA=$PLACE/home/data
export CURL_CA_BUNDLE NODE_EXTRA_CA_CERTS HOME HOME_BASE_DATA
PATH=$HERE:$HERE/../fake-system:$PATH; export PATH
# For Caddy instead of nginx: nothing on the ports, and no curl.
if [ -e "$PLACE/empty" ]; then
  mkdir -p "$PLACE/srv" "$PLACE/bin" etc/apt/sources.list.d etc/apt/apt.conf.d; mount --bind "$PLACE/srv" /srv
  ln -s /usr/bin/* "$PLACE/bin/"; ln -sf "$(command -v node)" "$PLACE/bin/node"; rm "$PLACE/bin/curl"
  echo "caddy:x:$(id -g):" >> /etc/group
  PATH=$HERE:$HERE/../fake-system:$PLACE/own:$PLACE/bin
  set +e; . "$HERE/caddy.sh"; sh -c "$3"; exit
fi
{ echo "daemon on; pid $PLACE/pid; worker_processes 1; error_log $PLACE/error.log; events {}"
  echo "http { access_log $PLACE/access.log;"
  for each in client_body proxy fastcgi uwsgi scgi; do echo "${each}_temp_path $PLACE/tmp/$each;"; done
  echo "    include /etc/nginx/conf.d/*.conf;"; echo "}"; } > /etc/nginx/nginx.conf
[ -e conf.d/default.conf ] || printf 'server { listen 80; listen 443 ssl; server_name another.example.org;\n ssl_certificate %s/ca.pem; ssl_certificate_key %s/ca.key;\n location / { return 200 other; } }\n' "$PLACE" "$PLACE" > conf.d/default.conf
"$NGINX_PROGRAM" -e "$PLACE/error.log" -c /etc/nginx/nginx.conf
set +e
sh -c "$3"
