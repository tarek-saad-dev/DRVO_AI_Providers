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
SCREEN_W="${AUTH_CHROME_WIDTH:-1366}"
SCREEN_H="${AUTH_CHROME_HEIGHT:-860}"
PROFILE_DIR="${AUTH_CHROME_PROFILE_DIR:-/opt/DRVO_AI_Providers/profiles/pool-primary}"
FLUXBOX_DIR="${AUTH_CHROME_FLUXBOX_DIR:-/opt/DRVO_AI_Providers/profiles/.fluxbox}"

mkdir -p "$PROFILE_DIR" "$FLUXBOX_DIR"
rm -f "$PROFILE_DIR/SingletonLock" "$PROFILE_DIR/SingletonSocket" "$PROFILE_DIR/SingletonCookie"

# Configure Fluxbox with no window decoration and no bottom toolbar so Chrome fills
# 100% of Display :20 starting cleanly at (0,0) with its entire Tab Bar visible!
cat > "$FLUXBOX_DIR/apps" <<EOF
[app] (.*)
  [Deco] {NONE}
  [Position] (UPPERLEFT) {0 0}
  [Dimensions] {${SCREEN_W} ${SCREEN_H}}
[end]
EOF

cat > "$FLUXBOX_DIR/init" <<EOF
session.screen0.toolbar.visible: false
session.appsFile: ${FLUXBOX_DIR}/apps
session.screen0.workspaces: 1
session.screen0.defaultDeco: NONE
EOF

echo ">>> Starting Xvfb on $DISPLAY_NUM (${SCREEN_W}x${SCREEN_H}x24)..."
Xvfb "$DISPLAY_NUM" -screen 0 "${SCREEN_W}x${SCREEN_H}x24" -ac +extension GLX +render -noreset &
XVFB_PID=$!
sleep 1

export DISPLAY="$DISPLAY_NUM"

echo ">>> Starting Fluxbox (borderless, full-canvas)..."
fluxbox -rc "$FLUXBOX_DIR/init" >/dev/null 2>&1 &
sleep 1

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

echo ">>> Launching Real Chrome ($CHROME_BIN) with visible tab bar & CDP on 127.0.0.1:$CDP_PORT..."
exec "$CHROME_BIN" \
  --user-data-dir="$PROFILE_DIR" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$CDP_PORT" \
  --no-first-run \
  --no-default-browser-check \
  --disable-dev-shm-usage \
  --window-size="${SCREEN_W},${SCREEN_H}" \
  --window-position=0,0 \
  --no-sandbox \
  about:blank
