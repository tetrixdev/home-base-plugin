#!/bin/sh
# Puts a commit in the test place on a server, beside the ordinary home base. The first time it makes that place.
#     sh scripts/to-test.sh me@server [commit]
# An install there without .place, or of a version that does not know it, would take over the service and data of the ordinary one.
set -eu
cd "$(dirname "$0")/.."
stop() { echo "$*" >&2; exit 1; }
[ -n "${1:-}" ] || stop "Usage: sh scripts/to-test.sh me@server [commit]"
commit=$(git rev-parse --verify "${2:-HEAD}^{commit}")
git merge-base --is-ancestor e025fcf "$commit" || stop "Nothing was changed. This version does not know .place yet."
# What the ordinary one is: its service file, its process and its commit.
ordinary() { ssh -o BatchMode=yes "$1" 'sh -lc "systemctl --user cat home-base.service; systemctl --user show -p MainPID home-base.service; git -C home-base rev-parse HEAD" 2>&1 || true'; }
before=$(ordinary "$1")
ssh -o BatchMode=yes "$1" sh -l -s <<'THERE' || stop "Nothing was changed. The test place is not safe to use: its .place has to say test, and no HOME_BASE_ setting may be in the surroundings."
[ -d home-base-test ] || { git init --quiet home-base-test && echo test > home-base-test/.place; }
[ "$(cat home-base-test/.place)" = test ] && ! env | grep -q '^HOME_BASE_'
THERE
code=0; sh scripts/put.sh "$1" home-base-test "$commit" || code=$?
[ "$(ordinary "$1")" = "$before" ] || stop "The ordinary home base is not as it was: its service, its process or its version changed. Look at that first."
exit $code
