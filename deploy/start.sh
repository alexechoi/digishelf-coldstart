#!/usr/bin/env bash
# Runs inside the Boat sandbox, from a versioned release directory.
set -euo pipefail
cd "$(dirname "$0")/.."
load_release_env() {
  set -a
  source deploy/runtime.env
  # The app operator can provision live settings on this Boat when the release
  # runner cannot manage GitHub production secrets. An explicit release wins.
  local live_settings="/home/user/digishelf/live-creem.env"
  if [[ -z "${CREEM_LIVE_FROM:-}" && -f "$live_settings" ]]; then
    [[ ! -L "$live_settings" && -O "$live_settings" && "$(stat -c '%a' "$live_settings")" == 600 ]] \
      || { echo "Live settings must be an owner-only file." >&2; return 1; }
    source "$live_settings"
  fi
  set +a
}
load_release_env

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
    (cd "$previous"; load_release_env
     docker compose --file deploy/compose.yml up --detach --remove-orphans --wait --wait-timeout 180)
  fi
  exit 1
fi
ln -sfn "$PWD" /home/user/digishelf/current
roster_update=/home/user/digishelf/.willowbay-agent-names-v1
if [[ ! -f "$roster_update" ]]; then
  "${compose[@]}" exec -T api /app/.venv/bin/python - < deploy/rename_willowbay_agents.py
  touch "$roster_update"
fi
"${compose[@]}" ps
# Rebuildable images/caches must not fill the app disk after repeated releases.
python3 deploy/cleanup.py "$RELEASE" "${previous##*/}" || echo "Docker cache cleanup deferred; release remains healthy."
