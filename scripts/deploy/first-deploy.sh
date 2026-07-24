#!/usr/bin/env bash
set -euo pipefail

APP_ROOT="/opt/aichatbot"
BACKEND_DIR="$APP_ROOT/backend"
FRONTEND_DIR="$APP_ROOT/frontend"
PM2_CONFIG="$APP_ROOT/scripts/pm2/ecosystem.config.cjs"
NGINX_SOURCE="$APP_ROOT/scripts/nginx/aichatbot.conf"
NGINX_TARGET="/etc/nginx/sites-available/aichatbot"

echo "[1/8] Installing backend dependencies"
cd "$BACKEND_DIR"
npm install

echo "[2/8] Building backend"
npm run build

echo "[3/8] Installing frontend dependencies"
cd "$FRONTEND_DIR"
npm install

echo "[4/8] Building frontend"
npm run build

echo "[5/8] Starting backend with PM2"
if pm2 describe aichatbot-backend > /dev/null 2>&1; then
  pm2 restart aichatbot-backend
else
  pm2 start "$PM2_CONFIG"
fi
pm2 save

echo "[6/8] Installing Nginx site config"
sudo cp "$NGINX_SOURCE" "$NGINX_TARGET"
sudo ln -sf "$NGINX_TARGET" /etc/nginx/sites-enabled/aichatbot
sudo rm -f /etc/nginx/sites-enabled/default

echo "[7/8] Validating and reloading Nginx"
sudo nginx -t
sudo systemctl reload nginx

echo "[8/8] Checking backend health"
curl -fsS http://127.0.0.1:4000/health

echo "First deployment complete."