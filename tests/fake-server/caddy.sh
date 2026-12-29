# A real Caddy, as its package sets it up, with a certificate authority of our own.
start_caddy() {
  mkdir -p /etc/caddy "$PLACE/own"
  # An older one is the same one that gives another number.
  printf '#!/bin/sh\n[ "$1" != version ] || { echo "%s"; exit; }\nexec "%s" "$@"\n' "$1" "$CADDY_PROGRAM" > "$PLACE/own/caddy"; chmod +x "$PLACE/own/caddy"
  { echo "{"; echo " skip_install_trust"; echo " local_certs"; echo " pki {"; echo "  ca local {"; echo "   root {"
    echo "    cert $PLACE/ca.pem"; echo "    key $PLACE/ca.key"; echo "   }"; echo "  }"; echo " }"; echo "}"; cat "$PLACE/sites" 2>/dev/null; } > /etc/caddy/Caddyfile
  "$PLACE/own/caddy" run --config /etc/caddy/Caddyfile --adapter caddyfile >"$PLACE/caddy.log" 2>&1 &
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
    /usr/bin/curl -s -o /dev/null http://127.0.0.1:2019/config/ && break; sleep 0.1; done
}
[ ! -e "$PLACE/old-caddy" ] || start_caddy v2.6.2
