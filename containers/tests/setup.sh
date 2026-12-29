#!/bin/bash
# Once: the Ubuntu packages the tests need, unpacked in ~/.cache/hbc-test, not installed. The browser comes from home-base's tests.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
W=~/.cache/hbc-test; mkdir -p $W/deb $W/root; cd $W/deb; rm -f -- *.deb
apt-get download python3-fido2 qrencode libqrencode4 shellcheck nginx
# Caddy as setup/get-caddy.sh gets it: same source, same key, asked by a separate apt.
A=$W/apt; mkdir -p "$A"/{lists/partial,cache/archives/partial}
sed -n '/^Types: /,/^Signed-By: /p' "$repo/../setup/get-caddy.sh" | sed "s#\$KEY#$(realpath "$repo/../setup/caddy.gpg")#" >"$A/caddy.sources"
apt=(apt-get -o "Dir::State::Lists=$A/lists" -o "Dir::Cache=$A/cache" -o Dir::Etc::SourceList=/dev/null -o "Dir::Etc::SourceParts=$A" -o APT::Sandbox::User=)
"${apt[@]}" -qq update; "${apt[@]}" download caddy
for d in *.deb; do dpkg -x "$d" ../root; done
