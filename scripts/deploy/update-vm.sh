#!/usr/bin/env bash
set -euo pipefail

APP_ROOT="/opt/aichatbot"
BACKEND_DIR="$APP_ROOT/backend"
FRONTEND_DIR="$APP_ROOT/frontend"
PM2_CONFIG="$APP_ROOT/scripts/pm2/ecosystem.config.cjs"

echo "[1/6] Pulling latest code"
cd "$APP_ROOT"
git pull --ff-only

echo "[2/6] Installing backend dependencies"
cd "$BACKEND_DIR"
npm install

echo "[3/6] Building backend"
npm run build

echo "[4/6] Installing frontend dependencies"
cd "$FRONTEND_DIR"
npm install

echo "[5/6] Building frontend"
npm run build

echo "[6/6] Restarting backend with PM2"
if pm2 describe aichatbot-backend > /dev/null 2>&1; then
  pm2 restart aichatbot-backend
else
  pm2 start "$PM2_CONFIG"
fi

pm2 save

echo "Deployment update complete."