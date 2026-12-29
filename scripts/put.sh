#!/bin/sh
# Used by to-test.sh and to-live.sh: puts one commit in a folder on a server, and has home base there update to it.
#     sh scripts/put.sh me@server folder commit
# The commit goes straight there, over ssh. The rest is `home-base update`: it saves the data first, and
# if the new version does not run it puts all of the old one back.
set -eu
server=$1; folder=$2; commit=$3
GIT_SSH_COMMAND="ssh -o BatchMode=yes" git push --quiet --force "$server:$folder" "$commit:refs/heads/release"
ssh -o BatchMode=yes "$server" sh -l -s -- "$folder" "$commit" <<'THERE'
set -eu
cd "$1"
if git rev-parse --quiet --verify HEAD >/dev/null; then
  # A branch of its own at what is there now, which follows what was just sent.
  git checkout --quiet -B running
  git branch --quiet --set-upstream-to=release
  ./home-base update --yes </dev/null
else
  git checkout --quiet -b running --track release
  ./home-base install </dev/null
fi
[ "$(git rev-parse HEAD)" = "$2" ] || { echo "The folder is not at $2." >&2; exit 1; }
./home-base health </dev/null
THERE
echo "$commit runs in $folder on $server."
