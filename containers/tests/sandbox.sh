#!/bin/bash
# sandbox.sh COMMAND... : runs it as "root" with a network, /etc, /usr/local and /var/lib of its own, as an ordinary user.
# Nothing outside changes. Real here: nftables, iptables, bridges, routing. Not here: Incus, systemd, other accounts.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
if [ "${INSIDE:-}" != yes ]; then INSIDE=yes exec unshare -Urnm --pid --fork --kill-child --propagation private "$0" "$@"; fi
mount -t proc proc /proc
# /etc as a copy of what this user may read; the others empty.
for d in /usr/local /var/lib /mnt; do mount -t tmpfs tmpfs "$d"; done
cp -r --preserve=mode /etc/. /mnt 2>/dev/null || true
mount --move /mnt /etc
mount -t tmpfs tmpfs /run
mount -t sysfs sysfs /sys 2>/dev/null || true
mkdir -p /usr/local/bin /usr/local/lib/home-base-containers /etc/home-base-containers /var/lib/home-base-containers /run/hbc/door /run/hbc/web
cp "$repo"/host/*.* "$repo"/helper/*.py /usr/local/lib/home-base-containers/
ip link set lo up
export REPO=$repo
"$@"
