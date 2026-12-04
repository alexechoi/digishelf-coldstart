#!/usr/bin/env bash
# Private browser-only display. Publish only the noVNC port through Boat's protected gateway.
set -euo pipefail
umask 077
state="$HOME/.digishelf/browser"
mkdir -p "$state"
exec 9>"$state/desktop.lock"
flock -n 9
export DISPLAY=:93 XAUTHORITY="$state/Xauthority"
touch "$XAUTHORITY"
xauth add "$DISPLAY" MIT-MAGIC-COOKIE-1 "$(mcookie)"
children=()
cleanup() {
  if (("${#children[@]}")); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 0' TERM INT
Xvfb "$DISPLAY" -auth "$XAUTHORITY" -screen 0 1440x960x24 -nolisten tcp 9>&- &
children+=("$!")
for _ in $(seq 1 50); do
  xdpyinfo >/dev/null 2>&1 && break
  sleep .2
done
xdpyinfo >/dev/null
"$1" --user-data-dir="$state/profile" --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port=9227 --no-first-run --no-default-browser-check \
  --disable-extensions --window-size=1440,960 --window-position=0,0 about:blank 9>&- &
children+=("$!")
x11vnc -display "$DISPLAY" -auth "$XAUTHORITY" -localhost -no6 -rfbport 5904 \
  -forever -shared -nosel -safer -nopw 9>&- &
children+=("$!")
PYTHONPATH="$state" websockify --web /usr/share/novnc \
  --auth-plugin browser_viewer_auth.ViewerOrigin 127.0.0.1:6082 127.0.0.1:5904 9>&- &
children+=("$!")
wait -n "${children[@]}"
