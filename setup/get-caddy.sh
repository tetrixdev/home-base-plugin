#!/bin/sh
# Installs Caddy, the web server, from the package source of its makers, or not at all. Run by setup/caddy.sh and
# containers/install.sh, as root. Ubuntu 26.04 has the one of 2022 without security updates. "caddy/any-version" names the
# makers' source: when that can not be reached, apt has no such version and stops, instead of taking Ubuntu's.
set -u; umask 022
KEY=/etc/apt/keyrings/home-base-caddy.gpg; SOURCE=/etc/apt/sources.list.d/home-base-caddy.sources; UPDATES=/etc/apt/apt.conf.d/52home-base-caddy
# The same source twice, with keys in two places, makes apt refuse everything. So one that is there is used as it is. Asked
# of apt, which knows each way to write or switch off one; --no-release-info: also when it was never reached yet.
# shellcheck disable=SC2016   # apt fills that in
there=$(apt-get indextargets --no-release-info --format '$(REPO_URI)' 2>/dev/null | grep -F 'dl.cloudsmith.io/public/caddy/stable/deb/debian')
[ -e "$UPDATES" ] && had=yes || had=
if [ -z "$there" ]; then
  echo "This adds the package source of Caddy's makers, so that Caddy also gets its updates."
  install -D -m 644 "$(dirname "$0")/caddy.gpg" "$KEY" && cat >"$SOURCE" <<S || exit 1
Types: deb
URIs: https://dl.cloudsmith.io/public/caddy/stable/deb/debian
Suites: any-version
Components: main
Signed-By: $KEY
S
fi
echo 'Unattended-Upgrade::Origins-Pattern { "origin=cloudsmith/caddy/stable"; };' >"$UPDATES"
apt-get update -qq; apt-get install -y caddy/any-version >/dev/null && exit
[ -n "$there" ] || rm -f "$KEY" "$SOURCE"
[ -n "$had" ] || rm -f "$UPDATES"
echo "Stopped: Caddy, the web server, could not be fetched from its makers (dl.cloudsmith.io). Ubuntu's own is old and has known
holes, so that one was not installed instead. Try again later: the same command." >&2
if [ -n "$there" ]; then
  echo "Their package source was here already and was used as it is. Look whether it is right, or take it away and try again:" >&2
  grep -rlF dl.cloudsmith.io/public/caddy/stable /etc/apt/sources.list /etc/apt/sources.list.d >&2
else echo "Their package source is taken away again." >&2; fi
exit 1
