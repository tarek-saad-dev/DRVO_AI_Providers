#!/usr/bin/env bash
set -euo pipefail

# Dedicated Isolated Plane-A Real Chrome launcher for DRVO_AI_Providers
# Runs on Display :20 (completely isolated from Instinct's browser plane!)
# - Real google-chrome-stable with persistent userDataDir
# - CDP strictly bound to 127.0.0.1:9222 (never exposed publicly!)
# - x11vnc strictly bound to 127.0.0.1:5920
# - noVNC/websockify strictly bound to 127.0.0.1:6082

DISPLAY_NUM="${AUTH_CHROME_DISPLAY:-:20}"
CDP_PORT="${AUTH_CHROME_CDP_PORT:-9222}"
VNC_PORT="${AUTH_CHROME_VNC_PORT:-5920}"
NOVNC_PORT="${AUTH_CHROME_NOVNC_PORT:-6082}"
PROFILE_DIR="${AUTH_CHROME_PROFILE_DIR:-/opt/DRVO_AI_Providers/profiles/pool-primary}"

mkdir -p "$PROFILE_DIR"
rm -f "$PROFILE_DIR/SingletonLock" "$PROFILE_DIR/SingletonSocket" "$PROFILE_DIR/SingletonCookie"

echo ">>> Starting Xvfb on $DISPLAY_NUM (1366x860x24)..."
Xvfb "$DISPLAY_NUM" -screen 0 1366x860x24 -ac +extension GLX +render -noreset &
XVFB_PID=$!
sleep 1

export DISPLAY="$DISPLAY_NUM"

echo ">>> Starting Fluxbox window manager..."
fluxbox >/dev/null 2>&1 &

echo ">>> Starting x11vnc on 127.0.0.1:$VNC_PORT..."
x11vnc -display "$DISPLAY_NUM" -localhost -rfbport "$VNC_PORT" -forever -shared -nopw -quiet &

echo ">>> Starting noVNC websockify on 127.0.0.1:$NOVNC_PORT..."
websockify --web=/usr/share/novnc "127.0.0.1:$NOVNC_PORT" "127.0.0.1:$VNC_PORT" >/dev/null 2>&1 &

CHROME_BIN="$(command -v google-chrome-stable || command -v google-chrome || command -v chromium-browser || true)"
if [ -z "$CHROME_BIN" ]; then
  echo "ERROR: google-chrome-stable not found. Run scripts/setup-auth-chrome.sh first." >&2
  kill "$XVFB_PID" 2>/dev/null || true
  exit 1
fi

echo ">>> Launching Real Chrome ($CHROME_BIN) with CDP on 127.0.0.1:$CDP_PORT..."
exec "$CHROME_BIN" \
  --user-data-dir="$PROFILE_DIR" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$CDP_PORT" \
  --no-first-run \
  --no-default-browser-check \
  --disable-dev-shm-usage \
  --window-size=1366,860 \
  --window-position=0,0 \
  --start-maximized \
  --no-sandbox \
  about:blank
