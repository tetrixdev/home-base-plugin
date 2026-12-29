#!/bin/bash
# Runs once as root INSIDE the space: tools and the normal user "maker". Adds no login or key.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get -q update; apt-get -qy upgrade
apt-get -qy install --no-install-recommends ca-certificates curl git python3 python3-venv python3-pip build-essential \
  ripgrep jq unzip xz-utils less nano iputils-ping unattended-upgrades
apt-get clean
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades
# Newest Node LTS from nodejs.org, checked against its published checksums.
v=$(curl -fsS https://nodejs.org/dist/index.json | jq -r '[.[]|select(.lts)][0].version')
d=$(mktemp -d); cd "$d"; f=node-$v-linux-x64.tar.xz
curl -fsSO "https://nodejs.org/dist/$v/$f"; curl -fsS "https://nodejs.org/dist/$v/SHASUMS256.txt" | grep " $f\$" | sha256sum -c -
tar -xJf "$f" -C /usr/local --strip-components=1 --no-same-owner; cd /; rm -rf "$d"
id maker >/dev/null 2>&1 || useradd -m -s /bin/bash maker   # no password, not in sudo
runuser -l maker -c '
set -e
mkdir -p ~/apps
grep -q "npm-global" ~/.profile || echo "export PATH=\$HOME/.local/bin:\$HOME/.npm-global/bin:\$PATH" >>~/.profile
npm config set prefix ~/.npm-global
curl -fsSL https://claude.ai/install.sh | bash'
runuser -l maker -c 'echo "claude $(claude --version) | node $(node -v) | $(python3 --version) | $(git --version)"'
