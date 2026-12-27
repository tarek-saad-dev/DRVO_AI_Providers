#!/usr/bin/env bash
set -euo pipefail

# One-time Ubuntu 24.04 VPS setup for DRVO_AI_Providers Dedicated Real Chrome (Tier 2 Warm-Tab Engine)
# Matches Instinct's clean desktop stack:
# - TigerVNC (Xvnc) + Openbox + noVNC + full Noto/Emoji/Liberation fonts
# - Unprivileged 'drvochrome' user so Real Chrome runs with native sandbox ON
# - Isolated on Display :20, CDP 127.0.0.1:9222, noVNC 127.0.0.1:6082

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

echo ">>> [1/5] Installing TigerVNC (Xvnc), Openbox, noVNC, websockify, X11 utils & Noto fonts..."
apt-get update -y
apt-get install -y \
  tigervnc-standalone-server openbox x11-xserver-utils novnc websockify \
  fonts-noto-core fonts-noto-color-emoji fonts-liberation curl gnupg

if ! command -v google-chrome-stable >/dev/null 2>&1; then
  echo ">>> Installing google-chrome-stable..."
  curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
  echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list
  apt-get update -y
  apt-get install -y google-chrome-stable
fi

# Create dedicated unprivileged user so Chrome runs with its real sandbox ON
if ! id drvochrome >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "$APP_DIR/profiles" --shell /bin/bash drvochrome
  echo ">>> Created unprivileged user 'drvochrome'"
fi

chmod +x "$APP_DIR/scripts/start-auth-chrome.sh"
mkdir -p "$APP_DIR/profiles/pool-primary"
chown -R drvochrome:drvochrome "$APP_DIR/profiles"

echo ">>> [2/5] Ensuring .env has Real Chrome CDP & Auth Console settings..."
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

echo ">>> [3/5] Restarting isolated Real Chrome under PM2 (drvo-auth-chrome)..."
pm2 stop drvo-auth-chrome >/dev/null 2>&1 || true
pkill -f "Xvfb :20|Xvnc :20|x11vnc.*:20|websockify.*6082|profiles/pool-primary" >/dev/null 2>&1 || true
sleep 1
pm2 delete drvo-auth-chrome >/dev/null 2>&1 || true
pm2 start bash --name drvo-auth-chrome --cwd "$APP_DIR" -- "$APP_DIR/scripts/start-auth-chrome.sh"
pm2 save

echo ">>> [4/5] Waiting for CDP on 127.0.0.1:9222..."
sleep 4
curl -s http://127.0.0.1:9222/json/version || echo "WARNING: CDP not ready yet, check: pm2 logs drvo-auth-chrome"

echo ">>> [5/5] Restarting drvo-ai-providers with updated env..."
pm2 restart drvo-ai-providers --update-env || pm2 start ecosystem.config.cjs
pm2 save

echo ""
echo "=================================================================="
echo "  DRVO Real Chrome (Xvnc + Openbox + Sandbox ON) is READY!"
echo "  Auth Console: https://ai-providers.drvotech.com/playground/auth-console.html"
echo "=================================================================="
