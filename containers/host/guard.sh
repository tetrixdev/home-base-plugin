#!/bin/bash
# guard.sh PORT : runs as root INSIDE the container, when it is made, updated or restored. Safe to repeat.
set -euo pipefail
# No user namespaces for programs in here: a common first step of kernel break-outs.
echo 'user.max_user_namespaces = 0' >/etc/sysctl.d/90-space.conf
sysctl -qp /etc/sysctl.d/90-space.conf || true   # else at its next start; check.sh tries it for real
# The image comes with a user "ubuntu" that may use sudo without a password.
if id ubuntu >/dev/null 2>&1; then userdel -r ubuntu 2>/dev/null || true; fi
rm -f /etc/sudoers.d/90-*
# The way in: from its network port to the interface's own socket.
cat >/etc/systemd/system/hbc-relay.socket <<U
[Socket]
ListenStream=0.0.0.0:$1
[Install]
WantedBy=sockets.target
U
cat >/etc/systemd/system/hbc-relay.service <<U
[Service]
User=maker
ExecStart=/usr/lib/systemd/systemd-socket-proxyd /home/maker/.local/share/home-base/proxy/web.sock
U
systemctl daemon-reload
systemctl enable -q --now hbc-relay.socket
