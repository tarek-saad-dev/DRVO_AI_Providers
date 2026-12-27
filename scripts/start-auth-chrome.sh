#!/usr/bin/env bash
set -euo pipefail

# Dedicated Isolated Plane-A Real Chrome launcher for DRVO_AI_Providers
# Matches Instinct's clean desktop environment (Xvnc + Openbox + non-root sandboxed Chrome + Noto fonts):
# - Runs on Display :20 (completely isolated from Instinct's Display :1!)
# - Runs Chrome as unprivileged user "drvochrome" so real Chrome sandbox works cleanly (no --no-sandbox!)
# - CDP strictly bound to 127.0.0.1:9222 (never exposed publicly!)
# - Xvnc strictly bound to 127.0.0.1:5920
# - noVNC/websockify strictly bound to 127.0.0.1:6082

DISPLAY_NUM="${AUTH_CHROME_DISPLAY:-:20}"
CDP_PORT="${AUTH_CHROME_CDP_PORT:-9222}"
VNC_PORT="${AUTH_CHROME_VNC_PORT:-5920}"
NOVNC_PORT="${AUTH_CHROME_NOVNC_PORT:-6082}"
SCREEN_W="${AUTH_CHROME_WIDTH:-1366}"
SCREEN_H="${AUTH_CHROME_HEIGHT:-860}"
CHROME_USER="${AUTH_CHROME_USER:-drvochrome}"
PROFILE_DIR="${AUTH_CHROME_PROFILE_DIR:-/opt/DRVO_AI_Providers/profiles/pool-primary}"
OPENBOX_DIR="${AUTH_CHROME_OPENBOX_DIR:-/opt/DRVO_AI_Providers/profiles/.config/openbox}"

mkdir -p "$PROFILE_DIR" "$OPENBOX_DIR"
rm -f "$PROFILE_DIR/SingletonLock" "$PROFILE_DIR/SingletonSocket" "$PROFILE_DIR/SingletonCookie"
rm -f /tmp/.X20-lock /tmp/.X11-unix/X20 2>/dev/null || true

# Ensure unprivileged user owns profile directory (preserves existing logins!)
if id "$CHROME_USER" >/dev/null 2>&1; then
  chown -R "$CHROME_USER:$CHROME_USER" "/opt/DRVO_AI_Providers/profiles"
fi

# Openbox config: borderless maximized Chrome so Chrome's own Tab Bar is 100% visible at (0,0)
cat > "$OPENBOX_DIR/rc.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <applications>
    <application class="*">
      <decor>no</decor>
      <maximized>yes</maximized>
    </application>
  </applications>
</openbox_config>
EOF

if id "$CHROME_USER" >/dev/null 2>&1; then
  chown -R "$CHROME_USER:$CHROME_USER" "$OPENBOX_DIR"
fi

echo ">>> Starting TigerVNC Xvnc on $DISPLAY_NUM (${SCREEN_W}x${SCREEN_H}x24, localhost:$VNC_PORT)..."
Xvnc "$DISPLAY_NUM" \
  -geometry "${SCREEN_W}x${SCREEN_H}" \
  -depth 24 \
  -rfbport "$VNC_PORT" \
  -SecurityTypes None \
  -AlwaysShared \
  -AcceptSetDesktopSize=0 \
  -localhost >/tmp/drvo-xvnc.log 2>&1 &
XVNC_PID=$!
sleep 1.5

export DISPLAY="$DISPLAY_NUM"
export LANG="C.UTF-8"

echo ">>> Starting Openbox window manager..."
openbox --config-file "$OPENBOX_DIR/rc.xml" >/tmp/drvo-openbox.log 2>&1 &
sleep 0.5

echo ">>> Starting noVNC websockify on 127.0.0.1:$NOVNC_PORT..."
websockify --web=/usr/share/novnc "127.0.0.1:$NOVNC_PORT" "127.0.0.1:$VNC_PORT" >/tmp/drvo-novnc.log 2>&1 &

CHROME_BIN="$(command -v google-chrome-stable || command -v google-chrome || command -v chromium || command -v chromium-browser || true)"
if [ -z "$CHROME_BIN" ]; then
  echo "ERROR: Chrome/Chromium not found. Run scripts/setup-auth-chrome.sh first." >&2
  kill "$XVNC_PID" 2>/dev/null || true
  exit 1
fi

CHROME_ARGS=(
  --user-data-dir="$PROFILE_DIR"
  --remote-debugging-address=127.0.0.1
  --remote-debugging-port="$CDP_PORT"
  --no-first-run
  --no-default-browser-check
  --disable-dev-shm-usage
  --disable-gpu
  --disable-background-timer-throttling
  --disable-renderer-backgrounding
  --disable-backgrounding-occluded-windows
  --disable-extensions
  --disable-component-extensions-with-background-pages
  --disable-background-networking
  --disable-sync
  --metrics-recording-only
  --disable-default-apps
  --mute-audio
  --password-store=basic
  --hide-crash-restore-bubble
  --lang="${BROWSER_LANG:-ar}"
  --webrtc-ip-handling-policy=disable_non_proxied_udp
  --start-maximized
  --window-position=0,0
  --window-size="${SCREEN_W},${SCREEN_H}"
  about:blank
)

if id "$CHROME_USER" >/dev/null 2>&1; then
  # Allow local drvochrome user to connect to Display :20 Xvnc
  xhost +SI:localuser:"$CHROME_USER" >/dev/null 2>&1 || true
  echo ">>> Launching Real Chrome ($CHROME_BIN) as unprivileged user '$CHROME_USER' (native sandbox ON)..."
  exec runuser -u "$CHROME_USER" -- env DISPLAY="$DISPLAY_NUM" HOME="/opt/DRVO_AI_Providers/profiles" LANG="C.UTF-8" \
    "$CHROME_BIN" "${CHROME_ARGS[@]}"
else
  echo ">>> Launching Real Chrome ($CHROME_BIN) as root fallback (--no-sandbox)..."
  exec "$CHROME_BIN" --no-sandbox "${CHROME_ARGS[@]}"
fi
