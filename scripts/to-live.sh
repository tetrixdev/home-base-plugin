#!/bin/sh
# Puts a commit in production. Only the very commit that passed the release test, `npm run check all`, and that runs in the test place now.
#     sh scripts/to-live.sh me@server commit
# It restarts home base, which cuts off what Claude is doing there.
set -eu
cd "$(dirname "$0")/.."
stop() { echo "Nothing was changed. $*" >&2; exit 1; }
[ -n "${2:-}" ] || stop "Usage: sh scripts/to-live.sh me@server commit"
commit=$(git rev-parse --verify "$2^{commit}")
git rev-parse --quiet --verify "refs/passed/$commit" >/dev/null || stop "The release test did not pass for $commit. In a clean copy at that commit: npm run check all"
there=$(ssh -o BatchMode=yes "$1" 'sh -lc "cd home-base-test && git rev-parse HEAD && ./home-base health </dev/null >/dev/null 2>&1 && echo runs"') || stop "Home base does not run in the test place."
[ "$there" = "$commit
runs" ] || stop "The test place does not have this commit: $there"
exec sh scripts/put.sh "$1" home-base "$commit"
