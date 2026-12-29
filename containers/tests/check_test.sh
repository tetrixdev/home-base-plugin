#!/bin/bash
# check.sh must not say "good" when a part of it broke off. Run through sandbox.sh.
set -uo pipefail
cd /usr/local/lib/home-base-containers || exit 1
printf 'PREFIX=192.168.210\nADDRESS=https://cabcdef.people.example.org\n' >/etc/home-base-containers/cabcdef.conf
failed=0
t() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got '$2', want '$3')"; failed=1; fi; }
parts="settings storage firewall door inside inside2"
# with CHANGE : the real check.sh with parts that all say PASS as often as they must, and one change to that
with() {
  { sed '/^declare -A WANT/q' check.sh
    for p in $parts; do echo "$p() { for ((i=0; i<WANT[$p]; i++)); do ok $p; done; }"; done; echo "$1"
    sed '1,/^declare -A WANT/d' check.sh; } >try.sh
  bash try.sh cabcdef ${2:-} >said 2>&1; echo $?
}
t "all answers there and good" "$(with :) $(tail -1 said)" "0 server side: 58 passed, 0 not"
t "with the address: two more, and what that does not prove" "$(with 'address() { ok a; ok b; }' address) $(grep -c '^server side: 60 passed, 0 not' said) $(grep -c 'does not prove that it works from outside' said)" "0 1 1"
t "a bad address counts" "$(with 'address() { ok a; bad b; }' address)" 1
t "one that breaks off too" "$(with 'address() { ok a; }' address)" 1
t "but not for who does not ask, such as making a container" "$(with 'address() { bad a; bad b; }')" 0
for p in $parts; do
  t "$p breaks off halfway" "$(with "$p() { ok one; exit 1; }")" 1
  t "$p says nothing at all" "$(with "$p() { :; }")" 1
done
t "one wrong answer" "$(with 'door() { for i in 1 2 3 4; do ok x; done; bad y; }')" 1
# The numbers themselves: every real part, on a machine where nothing is there, gives exactly its number of answers.
mount -t tmpfs tmpfs /home; mount -t tmpfs tmpfs /root
printf '#!/bin/bash\ncase "$*" in *"-- bash -s"*) while [ "$1" != -s ]; do shift; done; shift; exec timeout 60 bash -s "$@";; esac\n' >/usr/local/bin/incus; chmod +x /usr/local/bin/incus
export PATH=/usr/local/bin:$PATH
. ./common.sh cabcdef; T=$(mktemp -d); WAN=lo IMG=/etc/passwd   # an address and a file that do exist
eval "$(sed -n '/^ok()/,/^# How many/p' check.sh)"; eval "$(grep '^declare -A WANT' check.sh)"
for p in $parts; do t "$p has ${WANT[$p]} checks" "$($p 2>/dev/null </dev/null | grep -E '^(PASS|FAIL)' | grep -vc 'too few live targets')" "${WANT[$p]}"; done
exit $failed
