#!/usr/bin/env bash
# Install an observer for the existing Boat X11 display. Run as the Boat desktop user.
set -euo pipefail
umask 077
export DISPLAY=:0
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends x11vnc websockify x11-utils
xdpyinfo >/dev/null || { echo "The current user needs access to the Boat X11 display." >&2; exit 1; }
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
cat > "$unit_dir/digishelf-watch-rfb.service" <<'UNIT'
[Unit]
Description=DigiShelf read-only desktop
[Service]
ExecStart=/usr/bin/x11vnc -display :0 -auth guess -localhost -listen 127.0.0.1 -rfbport 5903 -forever -shared -viewonly -nosel -safer -no6 -nopw
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
UNIT
cat > "$unit_dir/digishelf-watch-ws.service" <<'UNIT'
[Unit]
Description=DigiShelf read-only desktop WebSocket
Requires=digishelf-watch-rfb.service
After=digishelf-watch-rfb.service
[Service]
ExecStart=/usr/bin/websockify 127.0.0.1:6081 127.0.0.1:5903
Restart=on-failure
RestartSec=5
[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable digishelf-watch-rfb.service digishelf-watch-ws.service
systemctl --user restart digishelf-watch-rfb.service digishelf-watch-ws.service
# Check the actual RFB listener, independently of systemd startup and restart timers.
timeout 12 bash -c 'until head -c 4 </dev/tcp/127.0.0.1/5903 2>/dev/null | grep -q "^RFB "; do sleep 1; done'
systemctl --user is-active --quiet digishelf-watch-ws.service
