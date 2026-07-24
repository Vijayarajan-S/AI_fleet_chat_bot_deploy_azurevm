# Cloud VM Deployment Plan

This document describes a practical prototype deployment for this project using:

- Git repository for code distribution
- one App VM for frontend, backend, Nginx, MySQL, and ClickHouse

This is a testing and prototype-grade deployment, not a full production platform.

## Quick Recommendation

For your current prototype, use a single VM.

Copy the full project to one cloud VM, install the dependencies on that VM, run MySQL and ClickHouse on the same VM, run the backend on `127.0.0.1:4000`, and use Nginx to expose the web app in the browser.

This is the simplest working deployment shape for your project.

## 1. Target Architecture

Use one machine:

1. App VM
    - Clone the Git repo
    - Build the frontend
    - Run the backend on port `4000`
    - Run Nginx on port `80` or `443`
    - Host MySQL for `identity_db`
    - Host ClickHouse for analytics tables

Request flow:

`Browser -> Nginx on App VM -> Backend on App VM -> MySQL / ClickHouse on App VM -> Azure OpenAI`

## 2. What Each VM Does

### App VM

- Stores application code cloned from Git
- Builds frontend files from `frontend/`
- Runs backend from `backend/dist/`
- Runs MySQL for identity, auth, sessions, and chat state
- Runs ClickHouse for analytics data
- Exposes one browser URL through Nginx
- Should be the only machine exposed to the browser

## 3. Git-Based Deployment Model

Use Git as the source of truth.

Basic flow:

1. Make changes on local machine
2. Test locally
3. Commit and push to Git
4. SSH into App VM
5. Run `git pull`
6. Rebuild backend and frontend
7. Restart backend service
8. Keep Nginx in front as the public entry point

This means the VM always runs code pulled from the Git repository.

## 4. Repo Placement On App VM

Example layout on Linux:

```text
/opt/aichatbot/
  backend/
  frontend/
  SETUP_GUIDE.md
  cloudevm_deployment.md
```

Recommended working path:

```bash
/opt/aichatbot
```

Deployment artifacts added to this repo:

- `scripts/nginx/aichatbot.conf`
- `scripts/pm2/ecosystem.config.cjs`
- `scripts/deploy/first-deploy.sh`
- `scripts/deploy/update-vm.sh`

## 5. App VM Setup Steps

### Step 1. Install required software

Install:

- Git
- Node.js 20+
- Nginx
- MySQL 8+
- ClickHouse
- PM2

Example PM2 install:

```bash
sudo npm install -g pm2
```

Optional but recommended:

- PM2 or systemd service for backend process management

### Step 2. Clone the repo

```bash
git clone <your-repo-url> /opt/aichatbot
cd /opt/aichatbot
```

### Step 3. Create backend env file

Create `backend/.env` using `backend/.env.example` as the base.

Example prototype config:

```env
NODE_ENV=production
PORT=4000
LOG_LEVEL=info

FRONTEND_ORIGIN=http://YOUR_APP_VM_PUBLIC_IP

IDENTITY_DB_HOST=127.0.0.1
IDENTITY_DB_PORT=3306
IDENTITY_DB_USER=your_mysql_user
IDENTITY_DB_PASSWORD=your_mysql_password
IDENTITY_DB_NAME=identity_db

JWT_SECRET=replace_with_a_long_random_secret_value
JWT_EXPIRES_IN=12h

OPENAI_API_KEY=your_azure_openai_key
OPENAI_ENDPOINT=https://your-resource.openai.azure.com/
OPENAI_MODEL=gpt-4o
OPENAI_API_VERSION=2024-10-21

ANALYTICS_MODE=clickhouse
CLICKHOUSE_URL=http://127.0.0.1:8123
CLICKHOUSE_USER=default
CLICKHOUSE_PASSWORD=
CLICKHOUSE_DATABASE=DWIN_AUTO_SILVER
CLICKHOUSE_GOLD_DATABASE=DWIN_AUTO_GOLD

CLICKHOUSE_ALLOWED_TABLES=fctDTCCode,ComprDTCTracking,DimVIN,DimDTCCode,fctVehicleData,DImSignal13793
CLICKHOUSE_SERVICE_ALLOWED_TABLES=fctDTCCode,ComprDTCTracking,DimVIN,DimDTCCode
CLICKHOUSE_TRANSITIONS_TABLE=ComprDTCTracking

CLICKHOUSE_DEFAULT_ROW_LIMIT=25
CLICKHOUSE_MAX_ROW_LIMIT=100
CLICKHOUSE_QUERY_TIMEOUT_MS=10000
CLICKHOUSE_SCHEMA_CACHE_TTL_MS=300000
```

### Step 4. Create frontend env file

For same-domain Nginx deployment, keep the API URL empty so the frontend calls relative paths.

Create `frontend/.env`:

```env
VITE_API_URL=
```

### Step 5. Install dependencies and build

```bash
cd /opt/aichatbot/backend
npm install
npm run build

cd /opt/aichatbot/frontend
npm install
npm run build
```

### Step 6. Start backend

For prototype only:

```bash
cd /opt/aichatbot/backend
npm run start
```

Better prototype option:

```bash
chmod +x /opt/aichatbot/scripts/deploy/first-deploy.sh
/opt/aichatbot/scripts/deploy/first-deploy.sh
```

### Step 7. Prepare MySQL on the same VM

Install MySQL 8.x on the App VM.

Create:

- database: `identity_db`
- app user with password

Example MySQL idea:

```sql
CREATE DATABASE identity_db;
CREATE USER 'aichatbot'@'localhost' IDENTIFIED BY 'strong_password';
GRANT ALL PRIVILEGES ON identity_db.* TO 'aichatbot'@'localhost';
FLUSH PRIVILEGES;
```

Run the required scripts from `backend/sql/` in order.

Minimum required:

1. `001_identity_db.sql`
2. `002_chat_query_contexts.sql`
3. `003_user_data_scopes.sql`
4. `004_conversation_history.sql`
5. `005_investigation_state.sql`
6. `008_self_service_auth.sql`
7. `010_remove_otp_artifacts.sql`
8. `011_drop_legacy_auth_artifacts.sql`

Use `009_bootstrap_platform_admin_template.sql` only when you want to bootstrap a platform admin account.

Do not run `012_reset_identity_db_for_deployment.sql` unless you intentionally want to reset the identity database.

### Step 8. Prepare ClickHouse on the same VM

Install ClickHouse server on the App VM and load the analytics data.

Make sure the required tables exist and contain data.

Based on current repo configuration, expected tables may include:

- `ComprDTCTracking`
- `fctDTCCode`
- `DimVIN`
- `DimDTCCode`
- `fctVehicleData`
- `DImSignal13793`

## 6. Nginx Setup On App VM

Nginx should:

- serve frontend static files from `frontend/dist`
- proxy `/auth`, `/api`, and `/health` to the backend at `127.0.0.1:4000`

Use the repo file:

```text
/opt/aichatbot/scripts/nginx/aichatbot.conf
```

Example Nginx config:

```nginx
server {
    listen 80;
    server_name _;

    root /opt/aichatbot/frontend/dist;
    index index.html;

    location / {
        try_files $uri /index.html;
    }

    location /auth/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /health {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
    }

    location /health/ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
    }
}
```

After adding config:

```bash
sudo cp /opt/aichatbot/scripts/nginx/aichatbot.conf /etc/nginx/sites-available/aichatbot
sudo ln -sf /etc/nginx/sites-available/aichatbot /etc/nginx/sites-enabled/aichatbot
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

If you use the first-time deployment script, it performs these Nginx steps automatically.

## 7. Firewall Rules

Open:

- `80` for HTTP
- `443` for HTTPS if TLS is enabled
- `22` for SSH administration

Do not expose backend port `4000` publicly unless you are testing temporarily.

Do not expose MySQL `3306` or ClickHouse `8123` publicly unless you explicitly need remote database access for testing.

## 8. Verification Checklist

After deployment, verify in this order:

1. Backend health:

```bash
curl http://127.0.0.1:4000/health
```

2. Nginx public page:

Open:

```text
http://YOUR_APP_VM_PUBLIC_IP/
```

3. Login and registration:

- register a user
- login successfully
- verify JWT-based session works

4. Chat flow:

- ask one general question
- ask one analytics question
- confirm backend can reach local MySQL, local ClickHouse, and Azure OpenAI

## 9. Update Flow After Code Changes

When code changes locally:

1. Commit locally
2. Push to Git
3. SSH into App VM
4. Pull latest code
5. Rebuild backend and frontend
6. Restart backend process

Example:

```bash
chmod +x /opt/aichatbot/scripts/deploy/update-vm.sh
/opt/aichatbot/scripts/deploy/update-vm.sh
```

If dependencies did not change, `npm install` can be skipped.

## 10. What Changes Are Needed Before Deployment

This repo already has most application logic ready. Before deployment, add or configure these items:

1. `backend/.env`
2. `frontend/.env`
3. Nginx config on App VM
4. PM2 or systemd for backend runtime management
5. MySQL schema setup on the same VM
6. ClickHouse data and table verification on the same VM
7. Firewall rules on the App VM

No major application code rewrite is required for this prototype deployment model.

## 11. Recommended Prototype Deployment Order

Use this order:

1. Prepare the App VM
2. Install MySQL and ClickHouse on the App VM
3. Clone repo on the App VM
4. Configure env files
5. Build backend and frontend
6. Run MySQL schema setup
7. Start backend
8. Configure Nginx
9. Test browser access
10. Test login and chat end to end

## 12. Alternative Architecture

If later you want a more split deployment, you can move MySQL and ClickHouse to separate VMs and only change the backend env values:

- `IDENTITY_DB_HOST=<mysql-vm-ip>`
- `CLICKHOUSE_URL=http://<clickhouse-vm-ip>:8123`

The application structure already supports that.

## 13. Summary

Yes, for your current prototype the simplest and correct deployment is:

- push code to Git
- clone repo on one cloud VM
- install MySQL, ClickHouse, Node.js, and Nginx on that VM
- build backend and frontend on that VM
- run backend locally on the VM
- use Nginx for browser access

This is the recommended deployment model for your current stage.