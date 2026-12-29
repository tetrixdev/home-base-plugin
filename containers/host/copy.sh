#!/bin/bash
# copy.sh out|in|on : runs as root INSIDE the container. out: this person's files, to the output. in: puts them back, from the
# input. on: after one that was cut off, repairs what it left and starts this person's things again.
# As root, because the interface keeps a key that not even its own account may read (handed.key, mode 0).
# Everything of this person is stopped for as long as it takes, so that no database is copied halfway through a change.
# It can be killed at any moment, without a trap: Incus does that when the other side goes away. So at every moment a whole
# home is there, as "maker" or as ".going"; only renames lie between those two.
set -euo pipefail
who=maker; uid=$(id -u $who); home=/home/$who new=/home/.coming-back old=/home/.going
exec 9>/run/hbc-copy.lock; flock -w 60 9 || { echo "Another copy is still busy." >&2; exit 1; }
trap 'rm -rf $new || true; systemctl start "user@$uid" 9>&-' EXIT
[ -e $home ] || [ ! -e $old ] || mv $old $home
rm -rf $old     # when both are there, the new one is whole
[ "$1" != on ] || exit 0
systemctl stop "user@$uid" 9>&-
# tar ends when this ends, also when this is killed.
if [ "$1" = out ]; then
  # Not the interface itself, which is installed anew, and not the login to Claude, wherever it is: the person signs in again.
  setpriv --pdeathsig KILL tar -C /home -czS --anchored --exclude=$who/home-base --no-anchored --exclude=.credentials.json $who 9>&-
else
  # Next to the old ones, where only root comes. They change places when all of it is there and good.
  rm -rf $new; mkdir -m 700 $new
  setpriv --pdeathsig KILL tar -C $new -xpz --same-owner $who 9>&- && [ -d $new/$who ] && [ ! -L $new/$who ] && [ "$(stat -c %u $new/$who)" = "$uid" ] ||
    { echo "This is not a whole backup of a person. Nothing was changed." >&2; exit 1; }
  # The interface as it is, so that there is one to start until create.sh has installed today's.
  [ ! -d $home/home-base ] || [ -e $new/$who/home-base ] || setpriv --pdeathsig KILL cp -a --reflink=auto $home/home-base $new/$who/ 9>&-
  mv $home $old; mv $new/$who $home; rm -rf $old
fi
