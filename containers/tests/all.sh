#!/bin/bash
# Everything about containers, side by side; part of `npm run check all`. Needs tests/setup.sh once.
cd "$(dirname "$0")/.." || exit 1
R=~/.cache/hbc-test/root; export PYTHONPATH=$R/usr/lib/python3/dist-packages PYTHONDONTWRITEBYTECODE=1
[ -d "$R" ] || { echo "Run this once: containers/tests/setup.sh"; exit 1; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; bad=0; declare -A job
run() { local n=$1; shift; timeout 120 "$@" >"$T/$n" 2>&1 & job[$n]=$!; }
run scripts $R/usr/bin/shellcheck -S warning -e SC1091,SC2034,SC2154,SC1090,SC2148,SC2053 install.sh uninstall.sh host/*.sh tests/*.sh ../setup/get-caddy.sh
run firewall tests/sandbox.sh python3 "$PWD/tests/firewall.py"
run helper tests/sandbox.sh python3 "$PWD/tests/helper_test.py"
run nginx tests/nginx.sh
run caddy tests/caddy_test.sh
run inside tests/inside_test.sh
run card node --test --test-reporter=spec tests/card.test.ts
run check tests/sandbox.sh "$PWD/tests/check_test.sh"
run server python3 "$PWD/tests/server_test.py"
run whole tests/whole.sh
for n in scripts firewall helper nginx caddy inside card check server whole; do
  if wait "${job[$n]}"; then echo "ok    $n  $(grep -c ^PASS "$T/$n") passed"; else echo "WRONG $n"; bad=1; grep '^FAIL' "$T/$n"; grep -v '^PASS\|^Claude:\|^window:\|^root:' "$T/$n" | tail -30; fi
done
exit $bad
