# AI Fleet Chatbot — Azure VM Deployment

An AI-powered fleet analytics assistant that lets users ask plain-English questions about vehicle diagnostics (DTCs, ECUs, signals, transitions) and get grounded, data-backed answers in real time.

---

## Features

- **Natural language queries** — Ask about vehicles, DTC fault codes, ECU statuses, and telemetry signals without writing SQL
- **Live ClickHouse analytics** — Queries execute against real fleet data in ClickHouse
- **Azure OpenAI GPT-4o** — Plans queries, composes grounded answers from evidence only
- **Multi-turn conversations** — Remembers context across follow-up questions
- **Role-based access control** — manager, service, inspection, platform_admin roles with different data access
- **Multi-tenant isolation** — Each tenant's data is strictly separated
- **Anti-hallucination guardrails** — Composer answers only from query result evidence
- **Fallback planner** — Regex-based planner activates if Azure OpenAI is unavailable
- **Self-correction** — One automatic SQL retry if ClickHouse returns an error

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18 + TypeScript + Vite |
| Backend | Node.js + Express + TypeScript |
| LLM | Azure OpenAI GPT-4o |
| Analytics DB | ClickHouse |
| Identity DB | MySQL 8 |
| Auth | JWT + session validation |
| Process manager | PM2 |
| Reverse proxy | Nginx |
| Hosting | Azure VM (Ubuntu) |

---

## Project Structure

```
AICHATBOT_azurevm/
├── backend/
│   ├── src/
│   │   ├── app/           # Express app, server, middleware, routes
│   │   ├── auth/          # JWT, bcrypt, session management
│   │   ├── chat/          # Conversation history, investigation state
│   │   ├── config/        # Zod env config
│   │   ├── db/            # MySQL pool, ClickHouse client, schema cache
│   │   ├── llm/           # OpenAI planner, composer, prompt registry, quality guards
│   │   ├── policy/        # RBAC engine, row-level access scopes
│   │   ├── security/      # SQL validator
│   │   ├── semantic/      # Domain router, query builder, table registry, join resolver
│   │   ├── tools/         # Analytics executor, entity investigator
│   │   └── knowledge/     # Glossary definitions
│   └── sql/               # MySQL migration scripts (001–012)
├── frontend/
│   └── src/
│       ├── components/    # AuthPanel, ChatPanel, AdminPage
│       ├── api/           # Fetch client with auth
│       └── types/         # Shared TypeScript types
└── scripts/
    ├── deploy/            # first-deploy.sh, update-vm.sh
    ├── nginx/             # aichatbot.conf
    └── pm2/               # ecosystem.config.cjs
```

---

## How It Works

```
User question
     │
     ▼
Frontend (React)  ──POST /api/chat/message──▶  Backend (Express)
                                                     │
                                          JWT auth + session check
                                                     │
                                          Load conversation history
                                          + schema catalog + investigation state
                                                     │
                                          Classify domain (dtc/signal/vehicle)
                                                     │
                                          LLM Planner (GPT-4o)
                                          → generates ClickHouse SQL
                                                     │
                                          Validate SQL (read-only + approved tables)
                                          Inject security filters (tenant + row scopes)
                                                     │
                                          Execute in ClickHouse
                                                     │
                                          LLM Composer (GPT-4o)
                                          → answer from evidence only
                                                     │
                                          Quality guard (no hallucination)
                                                     │
                                     ◀── Return response + table + follow-up chips
```

---

## Quick Start

### Prerequisites

- Node.js 20+
- MySQL 8
- ClickHouse
- Azure OpenAI resource (GPT-4o deployment)

### 1. Clone the repository

```bash
git clone https://github.com/Vijayarajan-S/AI_fleet_chat_bot_deploy_azurevm.git
cd AI_fleet_chat_bot_deploy_azurevm
```

### 2. Configure backend environment

```bash
cp backend/.env.example backend/.env
```

Edit `backend/.env`:

```env
# Server
PORT=4000
NODE_ENV=production
FRONTEND_ORIGIN=http://your-vm-ip

# MySQL
IDENTITY_DB_HOST=localhost
IDENTITY_DB_PORT=3306
IDENTITY_DB_USER=your_user
IDENTITY_DB_PASSWORD=your_password
IDENTITY_DB_NAME=identity_db

# JWT
JWT_SECRET=your-long-random-secret
JWT_EXPIRES_IN=12h

# Azure OpenAI
OPENAI_API_KEY=your-azure-openai-key
OPENAI_ENDPOINT=https://your-resource.openai.azure.com/
OPENAI_MODEL=gpt-4o
OPENAI_API_VERSION=2024-10-21

# ClickHouse
ANALYTICS_MODE=clickhouse
CLICKHOUSE_URL=http://localhost:8123
CLICKHOUSE_USERNAME=default
CLICKHOUSE_PASSWORD=
CLICKHOUSE_DATABASE=DWIN_AUTO_SILVER
CLICKHOUSE_ALLOWED_TABLES=fctDTCCode,DimVIN,DimDTCCode,fctVehicleData,DImSignal13793,MappingTable
CLICKHOUSE_DEFAULT_ROW_LIMIT=25
CLICKHOUSE_MAX_ROW_LIMIT=100
CLICKHOUSE_QUERY_TIMEOUT_MS=10000
```

> Set `ANALYTICS_MODE=stub` to run without ClickHouse (uses mock data for testing).

### 3. Run MySQL migrations

```bash
mysql -u root -p identity_db < backend/sql/001_identity_db.sql
mysql -u root -p identity_db < backend/sql/002_chat_query_contexts.sql
mysql -u root -p identity_db < backend/sql/003_user_data_scopes.sql
mysql -u root -p identity_db < backend/sql/004_conversation_history.sql
mysql -u root -p identity_db < backend/sql/005_investigation_state.sql
mysql -u root -p identity_db < backend/sql/008_self_service_auth.sql
```

### 4. Build and start backend

```bash
cd backend
npm install
npm run build
npm start
```

### 5. Build frontend

```bash
cd frontend
npm install
npm run build
```

### 6. Serve with Nginx

Copy the Nginx config and serve the built frontend:

```bash
sudo cp scripts/nginx/aichatbot.conf /etc/nginx/sites-available/aichatbot
sudo ln -s /etc/nginx/sites-available/aichatbot /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### 7. Manage backend with PM2

```bash
cd backend
pm2 start ../scripts/pm2/ecosystem.config.cjs
pm2 save
pm2 startup
```

---

## Deployment on Azure VM

Use the provided deployment scripts for a full automated setup:

```bash
# First-time deployment
bash scripts/deploy/first-deploy.sh

# Update running deployment
bash scripts/deploy/update-vm.sh
```

---

## API Reference

| Endpoint | Method | Auth | Description |
|----------|--------|------|-------------|
| `/auth/register` | POST | No | Create account |
| `/auth/login` | POST | No | Login and get JWT |
| `/auth/logout` | POST | Yes | Revoke session |
| `/auth/me` | GET | Yes | Get current user |
| `/api/chat/message` | POST | Yes | Send chat message |
| `/api/admin/users` | GET | Admin | List all users |
| `/health/live` | GET | No | Liveness probe |
| `/health/ready` | GET | No | Readiness probe |

### Chat request example

```json
POST /api/chat/message
Authorization: Bearer <token>

{
  "message": "How many vehicles are in FAULT status?",
  "mode": "analytics"
}
```

### Chat response example

```json
{
  "assistantMessage": "27 unique vehicles are in FAULT status.",
  "interpretation": "Counted vehicles in FAULT status",
  "followUpSuggestions": ["Which ECU?", "List their VINs", "Show related DTCs"],
  "data": {
    "operation": "count",
    "columns": ["vehicle_count"],
    "rows": [{ "vehicle_count": 27 }]
  }
}
```

---

## User Roles

| Role | Data Access | Capabilities |
|------|------------|--------------|
| `manager` | All tables | Full analytics + all tools |
| `service` | DTC tables (fctDTCCode, DimVIN, DimDTCCode) | DTC analytics |
| `inspection` | DTC codes only (no VIN) | Anonymized DTC analytics |
| `platform_admin` | All tables | Full access + user management |

---

## Running Tests

```bash
cd backend
npm test                   # All tests
npm run test:ai            # AI regression tests (hallucination, prompt injection)
npm run test:coverage      # With coverage report
```

---

## Security

- All JWT tokens validated against live MySQL sessions on every request
- LLM-generated SQL validated as read-only before execution
- Tenant isolation enforced via injected `WHERE tenant_id = ?` clause
- Named ClickHouse parameters prevent SQL injection
- Prompt injection detection on all user inputs
- Passwords hashed with bcrypt (salt rounds: 12)
- Login rate limited to 10 attempts per 15 minutes

---

## License

MIT
