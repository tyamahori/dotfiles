#!/bin/bash
# Run once on the Mac. Never clone dev-base: it forwards the SSH agent.
set -euo pipefail
umask 077
orb=$HOME/.orbstack/bin/orb
state=$HOME/.local/state/srt-vms
tools=$(cd -P "$(dirname "$0")/.." && pwd)
cd /
unset ORBENV
[[ -f $tools/playwright/node_modules/playwright-core/index.mjs ]] || { echo 'Run scripts/playwright-setup first' >&2; exit 1; }
[[ ! -e $state/srt-base ]] || { echo 'srt-base is already registered' >&2; exit 1; }
"$orb" create --isolated --isolate-network --forward-ssh-agent=false --memory 4096 --cpus 3 --disk 32G debian:13 srt-base
id=$("$orb" info -f json srt-base | jq -er '.record | select(.config.isolated and .config.isolate_network and .config.forward_ssh_agent == false) | .id')
guest=("$orb" run -m "$id" -p=false -u root -w /)
"${guest[@]}" bash -eu <<'ENGINE'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends curl ca-certificates chromium chromium-sandbox nodejs fonts-noto-cjk
# Use Docker's packaged runtime: Debian 13's runc fails to start containers in isolated machines.
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc
chmod 0644 /etc/apt/keyrings/docker.asc
echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian trixie stable" > /etc/apt/sources.list.d/docker.list
apt-get update -qq
apt-get install -y --no-install-recommends docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now containerd.service docker.socket docker.service
docker compose version
useradd --create-home --shell /bin/bash srt-browser
install -d /opt/srt/node_modules
install -d -m 700 /srv/srt
ENGINE
/usr/bin/tar --no-xattrs --no-mac-metadata -C "$tools/playwright/node_modules" -cf - playwright-core |
	"${guest[@]}" tar -C /opt/srt/node_modules -xf -
"$orb" stop srt-base
mkdir -p "$state"
set -C
printf '%s\n' "$id" > "$state/srt-base"
