#!/usr/bin/env bash
# Runs inside the Boat sandbox, from a versioned release directory.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
source deploy/runtime.env
set +a

# Serialize deploys, including manual runs outside GitHub Actions.
mkdir -p /home/user/digishelf
exec 9>/home/user/digishelf/deploy.lock
flock -w 1200 9
sudo systemctl enable --now docker
compose=(docker compose --file deploy/compose.yml)
previous=$(readlink -f /home/user/digishelf/current || true)

# A build failure leaves the running release intact.
"${compose[@]}" build
if ! "${compose[@]}" up --detach --remove-orphans --wait --wait-timeout 180; then
  "${compose[@]}" logs --tail 100
  if [[ -n "$previous" && "$previous" != "$PWD" && -f "$previous/deploy/runtime.env" ]]; then
    echo "Restoring previous release: $previous"
    (cd "$previous"; set -a; source deploy/runtime.env; set +a
     docker compose --file deploy/compose.yml up --detach --remove-orphans --wait --wait-timeout 180)
  fi
  exit 1
fi
ln -sfn "$PWD" /home/user/digishelf/current
"${compose[@]}" ps
# Rebuildable images/caches must not fill the app disk after repeated releases.
python3 deploy/cleanup.py "$RELEASE" "${previous##*/}" || echo "Docker cache cleanup deferred; release remains healthy."
