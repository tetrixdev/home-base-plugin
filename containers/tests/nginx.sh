#!/bin/bash
# The lines that install.sh shows for an existing nginx, as shown, in a real nginx. Needs tests/setup.sh once.
set -euo pipefail
cd "$(dirname "$0")/.."; S=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$S"' EXIT
mkdir -p "$S"/{door,web}; BASE=people.example.org HOME_NAME=home.example.org
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$S/k.pem" -out "$S/c.pem" -days 2 -subj /CN=x 2>/dev/null
shown=$(eval "$(sed -n '/cat <<N$/,/^N$/p' install.sh)")
{ echo "daemon off; pid $S/p; events {} http { access_log off;"
  for t in client_body proxy fastcgi uwsgi scgi; do echo "${t}_temp_path $S/$t;"; done
  sed -n '/^map /p; /^server /,/^}$/p' <<<"$shown" | sed "s#/path/to/fullchain.pem#$S/c.pem#; s#/path/to/privkey.pem#$S/k.pem#; s#/run/hbc/#$S/#; s/listen 443/listen 127.0.0.1:18443/"; echo "}"; } >"$S/n.conf"
python3 - "$S" <<'P' &
import http.server, socketserver, sys, threading
def answer(path, name):
    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(s):
            b = f"{name} {s.path} {s.headers['Host']} {s.headers['X-Real-IP']} {s.headers['Upgrade']}/{s.headers['Connection']}".encode()
            s.send_response(200); s.send_header("Content-Length", str(len(b))); s.end_headers(); s.wfile.write(b)
        address_string = lambda s: ""
        log_message = lambda s, *a: None
    threading.Thread(target=socketserver.ThreadingUnixStreamServer(path, H).serve_forever).start()
answer(sys.argv[1] + "/web/web.sock", "window"); answer(sys.argv[1] + "/door/cabcdef.sock", "person")
P
~/.cache/hbc-test/root/usr/sbin/nginx -e "$S/e" -c "$S/n.conf" &
for _ in $(seq 50); do [ -s "$S/p" ] && [ -S "$S/door/cabcdef.sock" ] && break; sleep 0.1; done
get() { curl -sk -m 3 -H 'X-Real-IP: 6.6.6.6' "${@:2}" --resolve "$1:18443:127.0.0.1" "https://$1:18443/live/x?y=1"; }
is() { if [[ $2 == $3 ]]; then echo "PASS  $1"; else echo "FAIL  $1: $2"; bad=1; fi; }
is "the window" "$(get approve.$HOME_NAME)" "window /live/x?y=1 approve.$HOME_NAME 127.0.0.1 None/*"
is "a person, with the visitor's real address" "$(get cabcdef.$BASE)" "person /live/x?y=1 cabcdef.$BASE 127.0.0.1 None/*"
is "WebSockets pass" "$(get cabcdef.$BASE -H 'Connection: Upgrade' -H 'Upgrade: websocket')" "person * websocket/upgrade"
is "someone who is not there" "$(get cother2.$BASE)" "*502 Bad Gateway*"
exit "${bad:-0}"
