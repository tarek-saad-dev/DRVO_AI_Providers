#!/usr/bin/env bash
set -euo pipefail

# Hostinger Ubuntu 24.04 VPS bootstrap script for DRVO_AI_Providers
# Run as root or with sudo: bash scripts/setup-ubuntu.sh

echo ">>> Updating apt packages & installing xvfb..."
apt-get update -y
apt-get install -y xvfb curl git

if ! command -v node >/dev/null 2>&1; then
  echo ">>> Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo ">>> Installing PM2 globally..."
  npm install -g pm2
fi

echo ">>> Installing npm dependencies..."
npm ci --omit=dev

echo ">>> Installing Playwright Chromium & system dependencies..."
npx playwright install --with-deps chromium

if [ ! -f .env ]; then
  cp .env.example .env
  echo ">>> Created .env from .env.example"
fi

echo ">>> Starting service with PM2 under xvfb-run..."
pm2 start ecosystem.config.cjs
pm2 save

echo ">>> Done! Service is running on http://127.0.0.1:3055"
echo ">>> In CloudPanel, create a Reverse Proxy site pointing your domain to http://127.0.0.1:3055"
