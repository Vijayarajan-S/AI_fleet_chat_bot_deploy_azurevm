# Fleet Analytics AI Assistant — Complete Setup Guide

This guide walks you through setting up and running the entire project from scratch.  
No prior knowledge required — every step is explained.

---

## Table of Contents

1. [What This System Does](#1-what-this-system-does)
2. [How It All Works Together](#2-how-it-all-works-together)
3. [What You Need to Install First](#3-what-you-need-to-install-first)
4. [Project Structure Explained](#4-project-structure-explained)
5. [Database Setup (MySQL)](#5-database-setup-mysql)
6. [Analytics Database Setup (ClickHouse)](#6-analytics-database-setup-clickhouse)
7. [Backend Configuration (.env)](#7-backend-configuration-env)
8. [Running the Backend](#8-running-the-backend)
9. [Running the Frontend](#9-running-the-frontend)
10. [Creating Your First User](#10-creating-your-first-user)
11. [User Roles Explained](#11-user-roles-explained)
12. [How a Chat Question Works (Step by Step)](#12-how-a-chat-question-works-step-by-step)
13. [API Reference](#13-api-reference)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. What This System Does

This is an **AI-powered fleet analytics chatbot**. It lets users ask plain-English questions about vehicle data and get real answers backed by a live database — no SQL knowledge needed.

**Example questions a user can ask:**

- *"How many vehicles are in the dataset?"*
- *"Which DTC codes are most common?"*
- *"Show me the latest 20 transitions"*
- *"Which ECU has the highest fault rate?"*
- *"What does HISTORY → END_OF_DATA mean?"*

The system translates each question into a database query using AI (Azure OpenAI GPT-4o), runs it against a ClickHouse analytics database, and writes a plain-English answer back to the user.

---

## 2. How It All Works Together

```
┌─────────────────────────────────────────────────────────────────────┐
│  Browser (React frontend)                                            │
│                                                                      │
│  User types: "How many vehicles are in FAULT status?"               │
│                          │                                           │
│                          ▼                                           │
│              POST /api/chat/message                                  │
│              Bearer token (JWT)                                      │
└─────────────────────┬───────────────────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────────────────┐
│  Backend (Express + TypeScript)                                      │
│                                                                      │
│  Step 1: Authenticate user (JWT)                                     │
│  Step 2: Check RBAC — can this user query this table?                │
│  Step 3: Load schema — what columns exist?                           │
│  Step 4: AI Planner (Azure OpenAI) → produces AnalysisSpec          │
│          e.g. { operation:"count", subject:"vehicles",               │
│                 filters:[{field:"From_Status", value:"FAULT"}] }     │
│  Step 5: Execute against ClickHouse                                  │
│  Step 6: AI Composer (Azure OpenAI) → writes human answer           │
│  Step 7: Return JSON to frontend                                     │
└─────────────────────┬───────────────────────────────────────────────┘
                      │
         ┌────────────┴─────────────┐
         ▼                          ▼
┌─────────────────┐      ┌──────────────────────┐
│  MySQL          │      │  ClickHouse           │
│  (identity_db)  │      │  (fleet data)         │
│                 │      │                       │
│  users          │      │  ComprDTCTracking     │
│  roles          │      │  (VIN, ECU, DTCCode,  │
│  sessions       │      │   From_Status,        │
│  tenants        │      │   To_Status, etc.)    │
│  conversation   │      │                       │
│  history        │      └──────────────────────┘
└─────────────────┘
         │
         ▼
┌─────────────────────┐
│  Azure OpenAI       │
│  GPT-4o             │
│                     │
│  Stage 1: Planner   │
│  Stage 2: Composer  │
└─────────────────────┘
```

**In plain English:**
1. User sends a question from the browser
2. Backend verifies who they are (JWT token)
3. Backend checks what data they are allowed to see (RBAC)
4. GPT-4o reads the question and decides what kind of query to make
5. ClickHouse runs the actual query on the fleet data
6. GPT-4o writes a human answer using the query results
7. Answer goes back to the browser

---

## 3. What You Need to Install First

### Required software

| Software | Version | What it's for | Download |
|---|---|---|---|
| **Node.js** | v20 or later | Running the backend and frontend | https://nodejs.org |
| **MySQL** | v8.0 or later | Storing users, roles, sessions | https://dev.mysql.com/downloads |
| **ClickHouse** | v24 or later | Storing fleet analytics data | https://clickhouse.com/docs/install |
| **Git** | Any | Getting the code | https://git-scm.com |

### Verify your installations

Open a terminal and run:

```bash
node --version        # should print v20.x.x or higher
npm --version         # should print 10.x.x or higher
mysql --version       # should print 8.x.x
clickhouse-client --version   # should print 24.x.x or similar
```

If any command says "not found", install that software first before continuing.

---

## 4. Project Structure Explained

```
aitool_agent/
│
├── backend/                   ← Node.js API server
│   ├── src/
│   │   ├── app/
│   │   │   ├── server.ts      ← Entry point — starts the HTTP server
│   │   │   ├── middleware/    ← Auth check, error handling, request logging
│   │   │   └── routes/        ← HTTP endpoints (auth, chat, admin, health)
│   │   ├── auth/              ← Registration, login, session, JWT token logic
│   │   ├── chat/              ← Saves/loads conversation history per user
│   │   ├── config/
│   │   │   └── env.ts         ← All environment variables in one place
│   │   ├── db/
│   │   │   ├── mysql.ts       ← MySQL connection pool
│   │   │   ├── clickhouse.ts  ← ClickHouse connection
│   │   │   └── schemaCatalog.ts ← Reads ClickHouse table structure
│   │   ├── llm/
│   │   │   ├── planner.ts     ← Decides what query to run (AI + regex fallback)
│   │   │   ├── openai.ts      ← Calls Azure OpenAI API
│   │   │   └── explainer.ts   ← Fallback answer builder (no AI)
│   │   ├── policy/
│   │   │   └── policyEngine.ts ← Who can see which tables and columns
│   │   ├── security/
│   │   │   └── sqlValidator.ts ← Prevents dangerous SQL injection
│   │   └── tools/
│   │       └── analyticsExecutor.ts ← Runs the actual ClickHouse queries
│   ├── sql/                   ← Database setup scripts (run once)
│   │   ├── 001_identity_db.sql
│   │   ├── 002_chat_query_contexts.sql
│   │   ├── 003_user_data_scopes.sql
│   │   └── 004_conversation_history.sql
│   ├── package.json
│   └── .env                  ← Your private configuration (create this)
│
└── frontend/                  ← React web application
    ├── src/
    │   ├── App.tsx            ← Root component — handles login/logout state
    │   ├── api/
    │   │   └── client.ts      ← All HTTP calls to the backend
    │   ├── components/
    │   │   ├── AuthPanel.tsx  ← Email/password login form
    │   │   └── ChatPanel.tsx  ← The main chat interface
    │   ├── styles/
    │   │   └── index.css      ← All visual styling
    │   └── types/
    │       └── api.ts         ← TypeScript types matching backend responses
    ├── package.json
    └── vite.config.ts
```

---

## 5. Database Setup (MySQL)

MySQL stores users, roles, tenants, sessions, and conversation history.

### Step 1 — Start MySQL

```bash
# On Windows (if installed as a service):
net start mysql

# On Mac:
brew services start mysql

# On Linux:
sudo systemctl start mysql
```

### Step 2 — Log in to MySQL

```bash
mysql -u root -p
# Enter your MySQL root password when prompted
```

### Step 3 — Run the setup scripts in order

Copy and paste each file's contents into the MySQL console, **in this exact order**:

```sql
-- Script 1: Creates the database, all tables, and inserts the 4 roles
SOURCE /path/to/aitool_agent/backend/sql/001_identity_db.sql;

-- Script 2: Creates the chat context memory table
SOURCE /path/to/aitool_agent/backend/sql/002_chat_query_contexts.sql;

-- Script 3: Creates the user data scopes table (for row-level access control)
SOURCE /path/to/aitool_agent/backend/sql/003_user_data_scopes.sql;

-- Script 4: Creates the conversation history table (multi-turn memory)
SOURCE /path/to/aitool_agent/backend/sql/004_conversation_history.sql;
```

> **Windows path example:** `SOURCE C:/Users/yourname/Desktop/aitool_agent/backend/sql/001_identity_db.sql;`

### Step 4 — Verify it worked

```sql
USE identity_db;
SHOW TABLES;
```

You should see these 8 tables:

```
auth_audit_logs
chat_query_contexts
conversation_messages
roles
sessions
tenants
user_data_scopes
user_roles
user_tenants
users
```

Also verify the 4 roles were inserted:

```sql
SELECT * FROM roles;
```

Expected output:

```
+----+----------------+
| id | name           |
+----+----------------+
|  1 | manager        |
|  2 | service        |
|  3 | inspection     |
|  4 | platform_admin |
+----+----------------+
```

---

## 6. Analytics Database Setup (ClickHouse)

ClickHouse stores the actual fleet data the chatbot queries.

### Step 1 — Start ClickHouse

```bash
# Check it's running:
clickhouse-client --query "SELECT 1"
# Should print: 1
```

### Step 2 — Create the fleet data table

Connect to ClickHouse and run:

```sql
CREATE DATABASE IF NOT EXISTS default;

CREATE TABLE IF NOT EXISTS default.ComprDTCTracking (
    tenant_id          String,
    VIN                String,
    DTCCode            String,
    ECU                String,
    From_Status        String,
    To_Status          String,
    Transition         String,
    Transition_DateTime DateTime,
    DTC_Occurrence_Count UInt32,
    Is_Repeat_Occurrence UInt8,
    Odometer           Float64
)
ENGINE = MergeTree()
ORDER BY (tenant_id, VIN, Transition_DateTime);
```

### Step 3 — Load your data

If you have a CSV file of fleet data, import it:

```bash
clickhouse-client \
  --query "INSERT INTO default.ComprDTCTracking FORMAT CSVWithNames" \
  < your_fleet_data.csv
```

If you don't have real data yet, insert some sample rows to test with:

```sql
INSERT INTO default.ComprDTCTracking VALUES
('tenant-1', 'VIN001', 'P0300', 'ENGINE_ECU', 'FAULT', 'HEALED',
 'FAULT->HEALED', '2024-01-15 10:30:00', 3, 1, 45210.5),
('tenant-1', 'VIN002', 'U0100', 'BCM', 'HISTORY', 'END_OF_DATA',
 'HISTORY->END_OF_DATA', '2024-01-16 08:15:00', 1, 0, 12340.0),
('tenant-1', 'VIN003', 'P0420', 'CATALYST', 'NOTPRESENT', 'FAULT',
 'NOTPRESENT->FAULT', '2024-01-17 14:45:00', 5, 1, 88750.2);
```

### Step 4 — Verify

```sql
SELECT count() FROM default.ComprDTCTracking;
```

---

## 7. Backend Configuration (.env)

The backend reads all its settings from a `.env` file in the `backend/` folder.

### Step 1 — Create the file

```bash
# In the aitool_agent/backend/ folder, create a file called .env
```

### Step 2 — Add this content (edit the values to match your setup)

```env
# ── Server ────────────────────────────────────────────────────────────────────
NODE_ENV=development
PORT=4000
LOG_LEVEL=info
FRONTEND_ORIGIN=http://127.0.0.1:5173

# ── MySQL (identity database) ─────────────────────────────────────────────────
IDENTITY_DB_HOST=127.0.0.1
IDENTITY_DB_PORT=3306
IDENTITY_DB_USER=root
IDENTITY_DB_PASSWORD=your_mysql_password
IDENTITY_DB_NAME=identity_db

# ── JWT (session security — change this to a long random string) ──────────────
JWT_SECRET=change-this-to-a-random-64-character-string-in-production
JWT_EXPIRES_IN=12h

# ── Azure OpenAI ───────────────────────────────────────────────────────────────
# Get these from your Azure OpenAI resource in the Azure Portal
OPENAI_API_KEY=your-azure-openai-api-key
OPENAI_ENDPOINT=https://your-resource-name.openai.azure.com/
OPENAI_MODEL=gpt-4o
OPENAI_API_VERSION=2024-10-21

# ── ClickHouse ─────────────────────────────────────────────────────────────────
ANALYTICS_MODE=clickhouse
CLICKHOUSE_URL=http://127.0.0.1:8123
CLICKHOUSE_USERNAME=default
CLICKHOUSE_PASSWORD=
CLICKHOUSE_DATABASE=default

# Tables that managers and admins can query (comma-separated)
CLICKHOUSE_ALLOWED_TABLES=ComprDTCTracking

# Tables that service and inspection roles can query (comma-separated, subset of above)
CLICKHOUSE_SERVICE_ALLOWED_TABLES=ComprDTCTracking

# Query limits
CLICKHOUSE_DEFAULT_ROW_LIMIT=25
CLICKHOUSE_MAX_ROW_LIMIT=100
CLICKHOUSE_QUERY_TIMEOUT_MS=10000
```

### Important .env notes

| Variable | What to change | Example |
|---|---|---|
| `IDENTITY_DB_PASSWORD` | Your actual MySQL root password | `mypassword123` |
| `JWT_SECRET` | Any long random string — keep it secret | `k9x2mPq...` (64+ chars) |
| `OPENAI_API_KEY` | Your Azure OpenAI key from Azure Portal | `abc123...` |
| `OPENAI_ENDPOINT` | Your Azure OpenAI endpoint URL | `https://myresource.openai.azure.com/` |
| `OPENAI_MODEL` | The deployment name in Azure OpenAI | `gpt-4o` |

> **Stub mode:** If you don't have Azure OpenAI yet, remove the OPENAI lines and the system will work in fallback mode (rule-based planner, template answers). Set `ANALYTICS_MODE=stub` to skip ClickHouse too.

---

## 8. Running the Backend

### Step 1 — Install dependencies

```bash
cd aitool_agent/backend
npm install
```

### Step 2 — Start in development mode

```bash
npm run dev
```

You should see:

```
{"level":"info","msg":"Backend server listening","port":4000}
```

### Step 3 — Verify it's working

Open a browser or run:

```bash
curl http://localhost:4000/health
```

Expected response:

```json
{
  "status": "ok",
  "services": {
    "mysql": "ok",
    "clickhouse": "ok"
  }
}
```

If `mysql` shows `"error"`, check your MySQL credentials in `.env`.  
If `clickhouse` shows `"error"`, check your ClickHouse URL.

### Production build

When deploying, build first, then start:

```bash
npm run build      # compiles TypeScript to JavaScript in dist/
npm run start      # runs the compiled server
```

---

## 9. Running the Frontend

### Step 1 — Install dependencies

```bash
cd aitool_agent/frontend
npm install
```

### Step 2 — (Optional) Set the API URL

By default the frontend talks to `http://127.0.0.1:4000`. If your backend is on a different address, create `frontend/.env`:

```env
VITE_API_URL=http://your-backend-address:4000
```

### Step 3 — Start development server

```bash
npm run dev
```

You should see:

```
  VITE v7.x.x  ready in 300ms

  ➜  Local:   http://localhost:5173/
```

Open `http://localhost:5173` in your browser. You will see the login screen.

### Production build

```bash
npm run build      # outputs to frontend/dist/
```

Serve the `dist/` folder from any static host (Azure Static Web Apps, Netlify, etc.).

---

## 10. Creating Your First User

The application now supports direct self-service account creation from the login screen:

1. Open the frontend app.
2. Switch to `Create account`.
3. Enter user name, role, email, password, and confirm password.
4. Submit the form to create the account and start the first session immediately.

No default login IDs or seeded admin credentials ship with the deployment package.

If you need a `platform_admin`, first register a normal account and then run `backend/sql/009_bootstrap_platform_admin_template.sql` after replacing the placeholder email.

Use the auth API if you prefer automation:

```bash
curl -X POST http://localhost:4000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"fullName":"John Smith","role":"manager","email":"john@mycompany.com","password":"SecurePassword123!"}'
```

---

## 11. User Roles Explained

The system uses four roles to control what each user can see and do.

### Role comparison

| Capability | `manager` | `service` | `inspection` | `platform_admin` |
|---|:---:|:---:|:---:|:---:|
| Use the chatbot | ✅ | ✅ | ✅ | ✅ |
| See VIN numbers | ✅ | ✅ | ❌ | ✅ |
| See Odometer data | ✅ | ✅ | ❌ | ✅ |
| See all tenants' data | ❌ | ❌ | ❌ | ✅ |
| Manage user roles | ❌ | ❌ | ❌ | ✅ |
| Access admin API | ❌ | ❌ | ❌ | ✅ |

### Role descriptions

**`manager`**  
Fleet operations manager. Can see all data for their organisation including VINs and odometer readings.

**`service`**  
Workshop / service technician. Can see fault data and transitions but is limited to allowed tables. Can see VINs and odometer.

**`inspection`**  
External inspector or auditor. Can see fault codes, ECU names, status transitions, and timestamps — but **cannot see VINs or odometer readings** (privacy constraint).

**`platform_admin`**  
System administrator. Can see all organisations' data, manage user roles, and access audit logs. Use this for internal staff only.

### Assigning roles via the Admin API

```bash
# Assign roles to a user (platform_admin only)
curl -X PUT http://localhost:4000/api/admin/users/{userId}/roles \
  -H "Authorization: Bearer {your-admin-token}" \
  -H "Content-Type: application/json" \
  -d '{"roles": ["service"]}'
```

---

## 12. How a Chat Question Works (Step by Step)

This section walks through exactly what happens internally when a user sends a message.

### User sends: *"How many vehicles moved from FAULT to HEALED?"*

**Step 1 — Authentication check**

The request arrives at `POST /api/chat/message` with a JWT Bearer token.  
The `authenticate` middleware decodes the token to get `userId`, `tenantId`, `roles`, `sessionId`.

**Step 2 — Policy check**

`policyEngine.getAllowedTables(actor)` returns which ClickHouse tables this user can query.  
`policyEngine.canUseTool(actor, "getSemanticQuery")` confirms they have chatbot access.

**Step 3 — Schema loading**

`schemaCatalog.getApprovedSchemaCatalog(allowedTables)` fetches all column names and types from ClickHouse (cached in memory for 5 minutes). This is passed to the AI so it knows what columns exist.

**Step 4 — Conversation history**

`conversationService.loadConversationHistory(sessionId)` loads previous messages so the AI can understand follow-up questions like *"show me their VINs"* (it knows "their" means the vehicles from the previous answer).

**Step 5 — AI Planner (first LLM call)**

Azure OpenAI GPT-4o receives a system prompt containing:
- The full database schema (table names + column types)
- The conversation history (last N messages)
- The allowed operations (count, list, top, aggregate, latest, details, schema, define, explain)
- Strict rules (only query approved tables, always filter by tenant_id)

The model returns a structured JSON `AnalysisSpec`:

```json
{
  "operation": "count",
  "subject": "vehicles",
  "tableHint": "ComprDTCTracking",
  "filters": [
    { "field": "From_Status", "operator": "eq", "value": "FAULT" },
    { "field": "To_Status",   "operator": "eq", "value": "HEALED" }
  ]
}
```

If the AI call fails or returns something invalid, the system falls back to a regex-based planner that parses the question using keyword patterns.

**Step 6 — SQL generation and execution**

`analyticsExecutor.executeAnalysisPlan(actor, spec)` translates the `AnalysisSpec` into a ClickHouse SQL query:

```sql
SELECT count(DISTINCT VIN) AS count
FROM default.ComprDTCTracking
WHERE tenant_id = 'tenant-1'
  AND From_Status = 'FAULT'
  AND To_Status = 'HEALED'
```

The query is validated against an allowlist of safe patterns before running.  
Row access is filtered by `tenant_id` automatically.  
Column access is filtered by the user's role (e.g. inspection role does not get VIN).

**Step 7 — AI Composer (second LLM call)**

Azure OpenAI GPT-4o receives:
- The original question
- The `AnalysisSpec` (what was queried)
- The actual query results (up to 50 rows as evidence)

The model writes a human answer like:

> *"42 vehicles transitioned from FAULT to HEALED in the dataset. This represents approximately 12% of all vehicles with recorded fault events."*

**Step 8 — Response sent back**

The backend returns:

```json
{
  "status": "success",
  "traceId": "abc-123",
  "assistantMessage": "42 vehicles transitioned from FAULT to HEALED...",
  "data": {
    "operation": "count",
    "rows": [{ "count": 42 }],
    "summary": { "count": 42 },
    "insights": ["Represents ~12% of fault-recorded vehicles"]
  }
}
```

The frontend renders this as a chat bubble with the answer, a count badge, and the insights list.

---

## 13. API Reference

All requests require a `Bearer` token in the `Authorization` header (except `/auth/*` and `/health*`).

### Authentication

| Method | Path | Description |
|---|---|---|
| `POST` | `/auth/register` | Create an account and return JWT |
| `POST` | `/auth/login` | Log in with email, role, and password |
| `POST` | `/auth/logout` | Revoke the current session |
| `GET` | `/auth/me` | Return the authenticated actor |

**Register body:**
```json
{ "fullName": "John Smith", "role": "service", "email": "john@company.com", "password": "SecurePassword123!" }
```

**Login body:**
```json
{ "email": "john@company.com", "role": "service", "password": "SecurePassword123!" }
```

**Register and login return:**
```json
{
  "status": "success",
  "accessToken": "eyJ...",
  "actor": {
    "userId": "uuid...",
    "tenantId": "uuid...",
    "roles": ["manager"],
    "sessionId": "uuid...",
    "email": "john@company.com"
  }
}
```

---

### Chat

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/chat/message` | Send a question, get an AI answer |

**Body:**
```json
{ "message": "How many vehicles are in FAULT status?" }
```

**Response:**
```json
{
  "status": "success",
  "traceId": "abc-123",
  "messageType": "answer",
  "assistantMessage": "There are 17 vehicles currently in FAULT status.",
  "data": {
    "operation": "count",
    "subject": "vehicles",
    "tableName": "ComprDTCTracking",
    "rows": [{ "count": 17 }],
    "summary": { "count": 17 },
    "insights": [],
    "warnings": []
  }
}
```

---

### Health Checks

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health/live` | None | Always 200 — is the process running? |
| `GET` | `/health/ready` | None | 200 if DBs are reachable, 503 if not |
| `GET` | `/health` | None | Full status with DB + schema cache info |
| `GET` | `/health/metrics` | Bearer | Request counters + latency stats |

---

### Admin (platform_admin only)

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/admin/users` | List all users with roles |
| `PUT` | `/api/admin/users/:userId/roles` | Replace a user's roles |
| `PATCH` | `/api/admin/users/:userId/active` | Activate or deactivate a user |
| `GET` | `/api/admin/users/:userId/scopes` | List data access scopes |
| `POST` | `/api/admin/users/:userId/scopes` | Add a data scope (VIN/ECU/DTC filter) |
| `DELETE` | `/api/admin/users/:userId/scopes/:scopeId` | Remove a scope |
| `GET` | `/api/admin/audit` | Auth audit log |

---

## 14. Troubleshooting

### Backend won't start

**Error:** `Cannot find module 'tsx'`  
**Fix:** Run `npm install` inside the `backend/` folder.

**Error:** `IDENTITY_DB_HOST is required`  
**Fix:** Check that your `backend/.env` file exists and has `IDENTITY_DB_HOST=127.0.0.1`.

**Error:** `ER_ACCESS_DENIED_ERROR`  
**Fix:** Double-check `IDENTITY_DB_USER` and `IDENTITY_DB_PASSWORD` in `.env`.

---

### MySQL connection fails

**Check MySQL is running:**
```bash
# Windows
net start mysql

# Mac
brew services list | grep mysql
```

**Check the database was created:**
```bash
mysql -u root -p -e "SHOW DATABASES;"
# Should include: identity_db
```

---

### ClickHouse connection fails

**Check ClickHouse is running:**
```bash
curl http://localhost:8123/ping
# Should print: Ok.
```

**Check the table exists:**
```bash
clickhouse-client --query "SHOW TABLES FROM default"
# Should list: ComprDTCTracking
```

---

### AI returns the same answer every time

This means Azure OpenAI is not configured or is returning errors.

1. Check the backend logs — look for lines containing `openai` or `Azure`
2. Verify `OPENAI_API_KEY`, `OPENAI_ENDPOINT`, and `OPENAI_MODEL` in `.env`
3. The endpoint must end with a `/` and must be the base resource URL:
   - ✅ `https://myresource.openai.azure.com/`
   - ❌ `https://myresource.openai.azure.com/openai/deployments/gpt-4o` (too specific)
4. The model name must match **exactly** the deployment name in Azure Portal

---

### "You do not have access to that dataset"

The logged-in user's role does not have access to the table being queried.

1. Check what tables are in `CLICKHOUSE_ALLOWED_TABLES` and `CLICKHOUSE_SERVICE_ALLOWED_TABLES` in `.env`
2. Check the user's role:
   ```bash
   mysql -u root -p -e "
     SELECT u.email, r.name as role
     FROM identity_db.users u
     JOIN identity_db.user_roles ur ON ur.user_id = u.id
     JOIN identity_db.roles r ON r.id = ur.role_id
     LIMIT 20;
   "
   ```
3. Use the admin API to assign a higher-access role if needed

---

### Frontend shows blank page

1. Confirm the backend is running on port 4000: `curl http://localhost:4000/health`
2. Check the browser console (F12) for network errors
3. Confirm `VITE_API_URL` in `frontend/.env` points to the right backend address
4. Try clearing the browser's sessionStorage: F12 → Application → Session Storage → Clear

---

### Conversation doesn't remember previous messages

The conversation history is stored per `sessionId` in MySQL under the `conversation_messages` table. Check:

```sql
SELECT session_id, role, LEFT(content, 60), created_at
FROM identity_db.conversation_messages
ORDER BY created_at DESC
LIMIT 10;
```

If the table is empty, the session token may have expired (default: 12 hours) or MySQL writes are failing.
