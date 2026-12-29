#!/bin/bash
# shellcheck disable=SC2010   # the names here are our own
# setup/get-caddy.sh with the real apt, which only says what it would install. There is no network in here: that is the moment
# at which the makers' source can not be reached. The lists are those that tests/setup.sh fetched.
set -uo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd); CACHE=${CACHE:-$HOME/.cache/hbc-test}
if [ "${INSIDE:-}" != yes ]; then exec 5</var/lib/dpkg/status 6< <(apt-cache show caddy=2.6.2*); export CACHE; exec "$repo/tests/sandbox.sh" "$0"; fi
failed=0
t() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 (got '$2', want '$3')"; cat /run/said /run/err; failed=1; fi; }
mkdir -p /var/lib/dpkg /var/lib/apt/lists/partial /run/ubuntu/dists/resolute/universe/binary-amd64; cat <&5 >/var/lib/dpkg/status
rm -rf /etc/apt/sources.list /etc/apt/sources.list.d/* /etc/apt/preferences.d/*
# Ubuntu's own old Caddy, always within reach, and without what it depends on: that must not be why it is not taken.
u=/run/ubuntu/dists/resolute; sed '/^Depends\|^Recommends/d' <&6 >$u/universe/binary-amd64/Packages
printf 'Origin: Ubuntu\nSuite: resolute\nCodename: resolute\nArchitectures: amd64\nComponents: universe\nSHA256:\n %s %s universe/binary-amd64/Packages\n' "$(sha256sum <$u/universe/binary-amd64/Packages | cut -d' ' -f1)" "$(stat -c %s $u/universe/binary-amd64/Packages)" >$u/Release
echo "deb [trusted=yes arch=amd64] file:/run/ubuntu resolute universe" >/etc/apt/sources.list.d/ubuntu.list
cat >/usr/local/bin/apt-get <<'A'
#!/bin/bash
o=(-o APT::Sandbox::User= -o Acquire::Retries=0 -o Dir::Cache=/run/cache)
case "$*" in *install*) /usr/bin/apt-get "${o[@]}" -s "${@/#-qq/-y}" | tee /run/said; exit "${PIPESTATUS[0]}" ;; *) /usr/bin/apt-get "${o[@]}" "$@" ;; esac
A
chmod +x /usr/local/bin/apt-get; export PATH=/usr/local/bin:$PATH; mkdir -p /run/cache/archives/partial; touch /run/said
would() { grep -o '^Inst caddy ([^ ]*' /run/said | cut -d'(' -f2; }
ours() { find /etc/apt -name '*home-base-caddy*' ! -path "$other" | wc -l; }
other=/etc/apt/keyrings/by-hand.gpg
makers() { rm -f /var/lib/apt/lists/*cloudsmith*; [ "$1" = away ] || cp "$CACHE"/apt/lists/dl.cloudsmith* /var/lib/apt/lists/; }
# What it tells the person on the way is not looked at; what it says when it stops is in /run/err.
try() { : >/run/said; sh "$repo/../setup/get-caddy.sh" >/dev/null 2>/run/err; echo $?; }

makers away
apt-get -qq update 2>/dev/null; apt-get -qq install -y caddy >/dev/null 2>&1
t "asked for plainly, apt takes Ubuntu's old one here: the danger is real" "$(would)" 2.6.2-14
t "makers' source out of reach: stops" "$(try)" 1
t "nothing would be installed" "$(would)" ""
t "it says so" "$(grep -c 'could not be fetched from its makers' /run/err)" 1
t "and leaves nothing behind" "$(ours)" 0
makers there
t "with their source: goes on" "$(try)" 0
t "and takes theirs" "$(would)" "$(sed -n 's/^Version: //p' "$CACHE"/apt/lists/*Packages | sort -V | tail -1)"
t "source, key and updates are there" "$(ours)" 3
t "a second time too" "$(try)" 0
# The same source, there already with its key in another file.
U=https://dl.cloudsmith.io/public/caddy/stable/deb/debian
install -D -m 644 "$repo/../setup/caddy.gpg" $other
fresh() { rm -f /etc/apt/sources.list.d/*caddy* /etc/apt/apt.conf.d/52home* /etc/apt/keyrings/home-base*; }
sources() { printf 'Types: deb\nURIs: %s\nSuites: any-version\nComponents: main\nSigned-By: %s\n%s' $U "$1" "${2:-}" >/etc/apt/sources.list.d/by-hand-caddy.sources; }
list() { echo "$1 [signed-by=$other] $U any-version main" >/etc/apt/sources.list.d/caddy-stable.list; }
sources $other
t "two with different keys: apt refuses everything, the danger is real" "$(apt-get -qq update 2>&1 | grep -c 'Conflicting values set for option Signed-By')" 1
for form in sources list; do
  fresh; if [ $form = list ]; then list deb; else sources $other; fi
  t "there already as .$form: goes on, with theirs" "$(try) $(would | cut -d. -f1,2)" "0 2.11"
  t "and adds no second one" "$(ls /etc/apt/sources.list.d | grep -c caddy) $(ls /etc/apt/keyrings | grep -c home-base)" "1 0"
done
fresh; list "# deb"; t "one that is commented out: adds ours" "$(try) $(ls /etc/apt/sources.list.d | grep -c home-base)" "0 1"
fresh; sources $other $'Enabled: no\n'; t "one that is switched off: adds ours" "$(try) $(ls /etc/apt/sources.list.d | grep -c home-base)" "0 1"
fresh; sources $other; makers away
t "there already, and out of reach: stops, takes nothing else" "$(try) $(would)" "1 "
t "names that file, and leaves it" "$(grep -c '/by-hand-caddy.sources$' /run/err) $(ls /etc/apt/sources.list.d | grep caddy)" "1 by-hand-caddy.sources"
t "and leaves no setting of ours" "$(ours)" 0
exit $failed
