#!/usr/bin/env bash
# Install the browser service on an owner VM. Safe to rerun without replacing its profile.
set -euo pipefail
umask 077
export PATH="$HOME/.local/bin:$PATH"
agents=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
state="$HOME/.digishelf/browser"
mkdir -p "$state" "$HOME/.config/systemd/user"

if ! command -v x11vnc >/dev/null || ! command -v Xvfb >/dev/null \
  || ! command -v xdpyinfo >/dev/null || ! command -v xauth >/dev/null \
  || ! command -v websockify >/dev/null || [[ ! -f /usr/share/novnc/vnc.html ]]; then
  sudo -n apt-get update -qq
  sudo -n apt-get install -y --no-install-recommends xvfb x11vnc x11-utils xauth novnc websockify
fi
uv run --frozen --project "$agents" playwright install --with-deps chromium
browser=$(uv run --frozen --project "$agents" python - <<'PY_BROWSER'
from playwright.sync_api import sync_playwright

with sync_playwright() as playwright:
    print(playwright.chromium.executable_path)
PY_BROWSER
)
[[ -x "$browser" ]]
install -m 700 "$agents/boat/browser-desktop.sh" "$state/desktop.sh"
install -m 600 "$agents/boat/browser_viewer_auth.py" "$state/browser_viewer_auth.py"
sudo -n loginctl enable-linger "$(id -un)"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
for _ in $(seq 1 30); do
  [[ -S "$XDG_RUNTIME_DIR/bus" ]] && break
  sleep 1
done
unit="$HOME/.config/systemd/user/digishelf-browser.service"
cat > "$unit" <<UNIT
[Unit]
Description=DigiShelf private browser and desktop

[Service]
ExecStart="/bin/bash" "$state/desktop.sh" "$browser"
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable digishelf-browser.service
systemctl --user restart digishelf-browser.service
for _ in $(seq 1 45); do
  if curl -fsS --max-time 1 http://127.0.0.1:9227/json/version >/dev/null \
    && curl -fsS --max-time 1 http://127.0.0.1:6082/vnc.html >/dev/null; then
    touch "$state/installed"
    exit 0
  fi
  sleep 1
done
echo 'The DigiShelf browser failed its readiness checks.' >&2
exit 1
