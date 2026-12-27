#!/usr/bin/env bash
set -euo pipefail

# One-time Ubuntu 24.04 VPS setup for DRVO_AI_Providers Dedicated Real Chrome (Tier 2 Warm-Tab Engine)
# Isolated on Display :20, CDP 127.0.0.1:9222, noVNC 127.0.0.1:6082

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

echo ">>> [1/5] Installing Xvfb, Fluxbox, x11vnc, noVNC, websockify & Google Chrome Stable..."
apt-get update -y
apt-get install -y xvfb fluxbox x11vnc novnc websockify curl gnupg

if ! command -v google-chrome-stable >/dev/null 2>&1; then
  echo ">>> Installing google-chrome-stable..."
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list
  apt-get update -y
  apt-get install -y google-chrome-stable
fi

chmod +x "$APP_DIR/scripts/start-auth-chrome.sh"
mkdir -p "$APP_DIR/profiles/pool-primary"

echo ">>> [2/5] Updating .env with Real Chrome CDP & Auth Console settings..."
touch "$APP_DIR/.env"

upsert_env() {
  local key="$1"
  local val="$2"
  if grep -q "^${key}=" "$APP_DIR/.env"; then
    echo "    (keeping existing ${key})"
  else
    echo "${key}=${val}" >> "$APP_DIR/.env"
    echo "    added ${key}"
  fi
}

TOKEN="$(openssl rand -hex 20)"
upsert_env "REAL_CHROME_CDP_URL" "http://127.0.0.1:9222"
upsert_env "WARM_TAB_ENABLED" "true"
upsert_env "WARM_TAB_MAX_TURNS" "25"
upsert_env "WARM_TAB_MAX_AGE_MINUTES" "60"
upsert_env "WARM_TAB_PROVIDERS" "qwen,deepseek,mistral,claude,grok,gemini-web,chatgpt"
upsert_env "AUTH_CONSOLE_TOKEN" "$TOKEN"
upsert_env "AUTH_CONSOLE_NOVNC_URL" "/auth-vnc/vnc.html?autoconnect=true&resize=scale&path=auth-vnc/websockify"

echo ">>> [3/5] Starting isolated Real Chrome under PM2 (drvo-auth-chrome)..."
pm2 delete drvo-auth-chrome >/dev/null 2>&1 || true
pm2 start bash --name drvo-auth-chrome --cwd "$APP_DIR" -- "$APP_DIR/scripts/start-auth-chrome.sh"
pm2 save

echo ">>> [4/5] Waiting for CDP on 127.0.0.1:9222..."
sleep 4
curl -s http://127.0.0.1:9222/json/version || echo "WARNING: CDP not ready yet, check: pm2 logs drvo-auth-chrome"

echo ">>> [5/5] Restarting drvo-ai-providers with updated env..."
pm2 restart drvo-ai-providers --update-env || pm2 start ecosystem.config.cjs
pm2 save

CURRENT_TOKEN="$(grep '^AUTH_CONSOLE_TOKEN=' "$APP_DIR/.env" | cut -d'=' -f2-)"

echo ""
echo "=================================================================="
echo "  DRVO Real Chrome Warm-Tab Engine is READY!"
echo "=================================================================="
echo "  1) Open Auth Console: https://ai-providers.drvotech.com/playground/auth-console.html"
echo "  2) AUTH_CONSOLE_TOKEN: $CURRENT_TOKEN"
echo "  3) Add this location block inside CloudPanel Nginx Vhost for ai-providers.drvotech.com"
echo "     to embed the live noVNC browser viewer inside Auth Console:"
echo ""
echo "     location /auth-vnc/ {"
echo "       proxy_pass http://127.0.0.1:6082/;"
echo "       proxy_http_version 1.1;"
echo "       proxy_set_header Upgrade \$http_upgrade;"
echo "       proxy_set_header Connection \"upgrade\";"
echo "       proxy_read_timeout 3600;"
echo "     }"
echo "=================================================================="
