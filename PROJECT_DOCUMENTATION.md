# AI Chatbot Project Documentation

Current-state reference for the repository in this workspace.

This document consolidates what the project does, how it is built, how the main flows work, what infrastructure it depends on, and how it is deployed and operated.

## Start Here

If you are reading this project for the first time, understand it like this:

This project is an AI-powered fleet data assistant.

Instead of asking a data team to write a query, a user can type a question such as:

- How many vehicles are in FAULT status?
- Which DTC codes are most common?
- Show the latest transitions for a VIN

The system then decides how to answer that question safely.

In simple words, the project has five main parts:

1. Frontend: the screen where the user logs in and chats.
2. Backend: the brain that receives the question and decides what to do.
3. MySQL: the system database that stores users, roles, sessions, and chat state.
4. ClickHouse: the analytics database that stores the fleet data.
5. Azure OpenAI: the AI service that helps understand questions and explain results.

So the project is not just a chatbot UI. It is a complete secured analytics platform where:

- the frontend collects the question
- the backend checks who the user is
- the backend checks what data the user is allowed to access
- the system converts the question into a safe analytics request
- the analytics database returns the real data
- the AI explains the result in business language

### Project In One Line

This project lets users ask fleet analytics questions in plain English and receive grounded answers from real data with role-based access control.

### What Problem It Solves

Normally, business users cannot directly work with raw analytics tables because:

- they do not know SQL
- they do not know which tables to use
- they may not have permission to see all data
- raw database output is not easy to understand

This project solves that by acting as a secure middle layer between the user and the analytics database.

### How To Think About The System

The easiest mental model is:

```text
User asks a question
  -> backend understands the intention
  -> backend checks permissions and safety
  -> backend fetches the right data
  -> AI explains the answer
```

That is the core theory of the whole project.

Everything else in the repository exists to make those four steps reliable, secure, and production-ready.

### System Flow Chart

The following chart shows the main runtime flow of the system from user request to final answer:

```mermaid
flowchart TD
   A[User Opens Frontend] --> B[Login or Register]
   B --> C[Backend Auth Routes]
   C --> D[MySQL Validates User Session and Roles]
   D --> E[User Enters Question in Chat]
   E --> F[Frontend Sends Request to Backend]
   F --> G[Backend Authenticates Request]
   G --> H[Load Conversation History and Context]
   H --> I{Which Mode?}

   I -->|General| J[Build General Prompt]
   J --> K[Azure OpenAI Generates General Answer]
   K --> L[Save Conversation in MySQL]
   L --> M[Return Answer to Frontend]

   I -->|Analytics| N[Load Allowed Tables and Schema]
   N --> O[Classify Domain and Build Planner Context]
   O --> P[Planner Decides Execution Path]
   P --> Q{Planner Result}

   Q -->|clarification_required| R[Ask User for Clarification]
   R --> M

   Q -->|unsupported| S[Reject Unsafe or Unsupported Request]
   S --> M

   Q -->|ready| T[Build Deterministic AnalysisSpec Execution]
   T --> U[Apply Policy Checks and Security Filters]
   U --> V[Execute Safe Query in ClickHouse]
   V --> W[Compose Grounded Answer]
   W --> X[Save Conversation and Investigation State]
   X --> M

   Q -->|sql_ready| Y[Validate LLM Generated SQL]
   Y --> Z[Inject Tenant and User Scope Filters]
   Z --> AA[Execute Query in ClickHouse]
   AA --> AB{Query Success?}
   AB -->|No| AC[Attempt One SQL Self Correction]
   AC --> AD[Retry Query Once]
   AD --> W
   AB -->|Yes| W
```

### How To Read This Flow Chart

Read the chart in three blocks:

1. Entry block
  The user logs in, the backend validates the session, and the user submits a question.

2. Decision block
  The backend checks whether the request belongs to General mode or Analytics mode.

3. Execution block
  General mode goes directly to an AI answer.
  Analytics mode goes through planning, policy enforcement, safe query execution, and grounded answer composition.

This chart is the easiest way to understand how all major parts of the system connect to each other.

### Simple Real-Life Flow

Suppose a service user asks:

```text
Which DTC codes are most common?
```

What happens internally:

1. The frontend sends the question to the backend.
2. The backend checks the JWT and the active session.
3. The backend loads the user's role and data access rules.
4. The planner decides how to answer the question.
5. If needed, SQL is generated or a structured query plan is built.
6. The backend validates that the query is read-only and only uses approved tables.
7. Tenant and user-specific filters are added.
8. ClickHouse runs the query.
9. The result rows are given to the AI composer.
10. The AI writes a human-friendly answer from the real evidence.
11. The backend stores the conversation and returns the response.

So the AI is not directly trusted to do everything by itself.

The backend is the control layer. It makes sure the system stays safe, explainable, and correct.

### Two User Experiences

There are two major ways the user interacts with the system:

1. Analytics mode
  The system uses live analytics data from ClickHouse.

2. General mode
  The system answers domain or product questions without running analytics queries.

This distinction is very important for understanding the project.

If the question needs real fleet data, it goes through the analytics pipeline.

If the question is only informational, it goes through the general AI pipeline.

### Why The Architecture Matters

At first look, this may seem like a normal chatbot.

It is not.

This repository is really a controlled AI analytics application with:

- authentication
- authorization
- tenant isolation
- row-level data scoping
- SQL validation
- prompt-injection resistance
- conversation memory
- admin controls
- deployment automation

That is why the backend is large and why the project includes MySQL migrations, policy code, health endpoints, tests, Nginx config, and PM2 scripts.

### Key Terms For Freshers

Before reading the rest of the document, keep these meanings in mind:

- Frontend: the user interface shown in the browser.
- Backend: the server that handles business logic.
- Tenant: one customer or workspace boundary in the system.
- Role: the permission level of a user, such as manager or service.
- LLM: the AI model used to understand and generate text.
- Planner: the AI or fallback logic that decides how to answer a question.
- Composer: the AI step that turns raw result data into a readable answer.
- ClickHouse: the analytics database that stores fleet datasets.
- MySQL: the operational database that stores users, sessions, and chat state.
- Grounded answer: an answer based only on returned evidence, not guessed facts.

### How A Fresher Should Read This Document

Use this order:

1. Read `Start Here` completely.
2. Read `Project Overview` to understand the official system summary.
3. Read `High-Level Architecture` to see the major building blocks.
4. Read `Authentication and Session Model`, `Chat Modes`, and `End-to-End Chat Flow`.
5. Read `SQL Safety Model` and `Authorization and Access Control` to understand why the system is safe.
6. Read `Deployment Architecture` only after the application flow is clear.

If you understand the sections above, you will already have the correct mental model of the whole project.

## 1. Project Overview

This project is a multi-tenant AI chatbot for vehicle fleet analysis.

It allows authenticated users to:

- ask analytics questions in plain English about vehicles, DTCs, ECUs, status transitions, and related fleet data
- ask general product or domain questions without querying live analytics data
- manage user access from a platform-admin interface

The system combines:

- a React frontend for authentication, chat, and administration
- an Express and TypeScript backend for routing, policy enforcement, chat orchestration, and health monitoring
- MySQL as the identity, session, policy, and chat-state database
- ClickHouse as the analytics database
- Azure OpenAI for planning, answer composition, and general AI responses

The current analytics architecture is SQL-first:

- the LLM usually plans the analytics request and may generate ClickHouse SQL directly
- the backend validates and constrains that SQL before execution
- the backend injects tenant and user scope filters
- ClickHouse returns the evidence rows
- the LLM composes a grounded explanation from the result

When the LLM is unavailable or unsuitable for a request, the backend can fall back to deterministic planning logic for known patterns.

## 2. Business Purpose

The chatbot is designed to help users work with fleet telemetry and diagnostics data without requiring them to write SQL manually.

Typical use cases include:

- counting affected vehicles
- finding top DTC codes or ECUs
- inspecting recent transitions or details for a specific VIN
- comparing operational patterns across diagnostic data
- asking glossary and system-help questions in a general mode

The platform also supports tenant isolation, role-based access, row-level scoping, and operational monitoring required for production use.

## 3. High-Level Architecture

```text
Browser
  -> React frontend
  -> /auth/* and /api/chat/message

Nginx
  -> serves frontend static build
  -> proxies /auth, /api, /health to backend

Express backend
  -> authentication and session validation
  -> role and scope resolution
  -> conversation/context loading
  -> domain classification and planning
  -> SQL validation and security filter injection
  -> ClickHouse query execution
  -> grounded answer composition
  -> persistence of chat history and investigation state

MySQL
  -> users, tenants, roles, sessions
  -> audit logs
  -> user data scopes
  -> conversation history
  -> query context and investigation state

ClickHouse
  -> analytics fact, dimension, and reference tables

Azure OpenAI
  -> analytics planner
  -> SQL self-correction
  -> general-mode answers
  -> grounded analytics answer composer
```

## 4. Repository Structure

```text
backend/
  package.json                  Backend scripts and dependencies
  sql/                          MySQL schema and maintenance migrations
  src/
    app/                        Express app, routes, middleware, server entry
    auth/                       Password hashing, tokens, auth service
    chat/                       Conversation history and investigation state
    config/                     Environment parsing and investigation profiles
    db/                         MySQL and ClickHouse access
    knowledge/                  Glossary data and lookup helpers
    llm/                        Planner, composer, prompt registry, guards
    observability/              Logging
    policy/                     Table, column, and tool access policy
    security/                   SQL validation and safe clause injection
    semantic/                   Domain routing, table registry, joins, query building
    tools/                      Analytics executor and entity investigation
    types/                      Shared backend types

frontend/
  package.json                  Frontend scripts and dependencies
  src/
    api/                        HTTP client and typed API helpers
    components/                 Auth, chat, admin, illustration components
    styles/                     Global CSS
    types/                      Shared frontend API types

scripts/
  deploy/                       VM deployment and update scripts
  nginx/                        Nginx config used in production
  pm2/                          PM2 process config

Top-level docs
  CHAT_FLOW.md
  ai_tool_based_analytics_architecture.md
  DOMAIN_DNS_DEPLOYMENT.md
  command_to_deploy.txt
```

## 5. Technology Stack

### Frontend

- React 19
- TypeScript
- Vite
- browser `sessionStorage` for authenticated session persistence
- browser `localStorage` for prompt frequency history

### Backend

- Node.js
- Express 5
- TypeScript
- Zod for runtime validation
- Pino and pino-http for logging
- JWT for access tokens
- bcryptjs for password hashing

### Datastores

- MySQL for identity, sessions, audit, chat history, query context, and data scopes
- ClickHouse for read-only analytics execution

### AI Layer

- Azure OpenAI
- GPT-4o for planner, grounded composer, general answers, and SQL self-correction

## 6. Runtime Requirements

### Application Requirements

To run the full platform, the following are required:

- Node.js and npm for backend and frontend builds
- MySQL server reachable by the backend
- ClickHouse reachable by the backend when analytics mode is `clickhouse`
- Azure OpenAI credentials for LLM planning and composition features
- Nginx for production static hosting and reverse proxy
- PM2 for backend process supervision in production

### Backend Environment Requirements

The backend expects environment variables for:

- `NODE_ENV`
- `PORT`
- `LOG_LEVEL`
- `FRONTEND_ORIGIN`
- `IDENTITY_DB_HOST`
- `IDENTITY_DB_PORT`
- `IDENTITY_DB_USER`
- `IDENTITY_DB_PASSWORD`
- `IDENTITY_DB_NAME`
- `JWT_SECRET`
- `JWT_EXPIRES_IN`
- `OPENAI_API_KEY`
- `OPENAI_ENDPOINT`
- `OPENAI_MODEL`
- `OPENAI_API_VERSION`
- `ANALYTICS_MODE`
- `CLICKHOUSE_HOST` or `CLICKHOUSE_URL`
- `CLICKHOUSE_PORT`
- `CLICKHOUSE_USER` or `CLICKHOUSE_USERNAME`
- `CLICKHOUSE_PASS` or `CLICKHOUSE_PASSWORD`
- `CLICKHOUSE_DATABASE`
- `CLICKHOUSE_GOLD_DATABASE`
- `CLICKHOUSE_ALLOWED_TABLES`
- `CLICKHOUSE_SERVICE_ALLOWED_TABLES`
- `CLICKHOUSE_DEFAULT_ROW_LIMIT`
- `CLICKHOUSE_MAX_ROW_LIMIT`
- `CLICKHOUSE_QUERY_TIMEOUT_MS`
- `CLICKHOUSE_SCHEMA_CACHE_TTL_MS`
- `CLICKHOUSE_TRANSITIONS_TABLE`

### Operational Notes

- Production deploy path on the VM is `/opt/aichatbot`.
- The backend health endpoint depends on MySQL identity database availability.
- The frontend is not a separate long-running process in production; Nginx serves the built files from `frontend/dist`.
- The deployment scripts wait for the backend `/health` endpoint before declaring success.

## 7. Data Model and Persistence

### MySQL Responsibilities

MySQL acts as the control plane and state store. It persists:

- tenants
- users
- roles
- user to tenant memberships
- user role assignments
- sessions
- authentication audit logs
- user data scopes
- chat query contexts
- conversation history
- investigation state

### Core Tables

The initial schema creates:

- `tenants`
- `users`
- `roles`
- `user_tenants`
- `user_roles`
- `sessions`
- `auth_audit_logs`

Additional migrations create:

- `user_data_scopes`
- `chat_query_contexts`
- `conversation_messages`
- `investigation_state`

### Why This Matters

The chatbot is not stateless. It stores enough conversation and investigation context to support:

- multi-turn chat continuity
- follow-up question handling
- legacy query context fallback
- per-session investigation of a VIN or related entity
- data access enforcement through user-specific scopes

## 8. Authentication and Session Model

Authentication is handled by the backend auth routes.

### Supported Auth Endpoints

- `POST /auth/register`
- `POST /auth/login`
- `POST /auth/logout`
- `GET /auth/me`

### Auth Behavior

The authentication model is session-backed, not JWT-only.

Flow:

1. The user registers or logs in from the frontend.
2. The backend validates input with Zod.
3. Passwords are hashed and verified with bcrypt.
4. A session row is created in MySQL.
5. The backend signs a JWT containing user and tenant context.
6. The frontend stores the resulting auth payload in `sessionStorage`.
7. Subsequent API calls send the JWT as a Bearer token.
8. The backend resolves the live MySQL session during authenticated requests.

### Roles

The base role set is:

- `manager`
- `service`
- `inspection`
- `platform_admin`

Role selection matters at login time. A user must possess the selected role to authenticate under that role.

### Rate Limiting

- login attempts are rate-limited
- registration attempts are rate-limited

## 9. Authorization and Access Control

Access control is enforced in multiple layers.

### Tool Access

Analytics is treated as a tool capability. The backend checks whether the actor can use the analytics tool before executing requests.

### Table Access

Allowed ClickHouse tables are resolved from environment configuration and user role.

- `manager` and `platform_admin` use the full allowed table list
- `service` and `inspection` use the restricted service allowed table list

### Column Access

Column visibility is further restricted per role.

- managers and platform admins can read all available columns on allowed tables
- service users have a curated column allowlist for supported DTC tables
- inspection users have a more restricted view designed to avoid sensitive fields such as VIN and odometer in some datasets

### Tenant Isolation

Tenant filtering is applied automatically for all roles except `platform_admin`.

### Row-Level Data Scopes

The system can enforce per-user scopes such as:

- exact VIN
- VIN prefix
- ECU
- DTC

These scopes are stored in `user_data_scopes` and injected into analytics queries during execution.

## 10. Chat Modes

The frontend exposes two chat modes.

### Analytics Mode

Analytics mode uses live fleet data.

Typical questions:

- How many vehicles are in the dataset?
- Which DTC codes are most common?
- Which ECU is most impacted?
- Show the latest transitions
- Count vehicles in FAULT status

### General Mode

General mode answers knowledge questions without querying ClickHouse.

Typical questions:

- Explain what a DTC code is
- What is the difference between FAULT and HEALED?
- What kinds of questions belong in analytics mode?

## 11. End-to-End Chat Flow

### Analytics Flow

```text
User submits analytics question
  -> authenticate request
  -> load conversation history
  -> load previous query context
  -> load investigation state
  -> resolve allowed tables
  -> load approved schema catalog
  -> classify domain and build registry context
  -> run planner
       -> sql_ready
       -> ready
       -> clarification_required
       -> unsupported
  -> validate authorization to use analytics tool
  -> execute selected path
  -> compose grounded answer
  -> persist assistant response and state
  -> return response payload with answer and metadata
```

### General Flow

```text
User submits general question
  -> authenticate request
  -> load recent conversation history
  -> optionally load glossary context
  -> call Azure OpenAI general prompt
  -> persist conversation messages
  -> return plain-language answer
```

## 12. Planner and Routing Model

The chat planner is responsible for turning a user message into an executable path.

### Planner Result Types

- `sql_ready`: the planner produced raw SQL, parameters, and a description
- `ready`: the planner produced an `AnalysisSpec` for deterministic execution
- `clarification_required`: the planner requires more information
- `unsupported`: the request is rejected as unsafe or unsupported

### Planner Inputs

The planner can receive:

- approved schema catalog
- allowed tables
- recent conversation history
- legacy query context
- investigation state
- domain-aware registry context

### Fallback Planner

When Azure OpenAI is unavailable or fails schema validation, the backend uses fallback pattern-based planning for known query shapes.

This fallback logic detects patterns such as:

- counts
- top-N requests
- list and latest queries
- VIN detail queries
- definition and help requests
- explicit filters such as DTC, ECU, odometer, and last N days
- follow-up phrasing such as pronoun-based references to prior results

## 13. Domain Routing and Semantic Layer

Before planning is finalized, the backend classifies questions into a domain.

The supported domains are:

- `dtc`
- `signal`
- `vehicle`
- `cross`
- `unknown`

This classification helps choose the right table context and join strategy.

### Canonical Table Registry

The semantic layer maintains a central table registry with metadata such as:

- table role: fact, dimension, reference, bridge, or gold
- domain membership
- canonical business keys
- physical column mappings
- measures
- timestamps
- human-readable descriptions

### Currently Registered Analytics Tables

DTC domain:

- `fctDTCCode`
- `DimVIN`
- `DimDTCCode`

Signal domain:

- `fctVehicleData`
- `DImSignal13793`
- `DimVin`
- `MappingTable`

### Join Behavior

The semantic layer supports:

- explicit join overrides for ambiguous joins
- canonical key-based join discovery
- multi-table investigation profiles

## 14. Analytics Execution Paths

There are two main analytics execution models.

### Path A: LLM-Generated SQL

When the planner returns `sql_ready`:

1. The backend validates the SQL as read-only.
2. The backend verifies all referenced tables are approved.
3. The backend injects tenant and user-scope filters.
4. The query is executed in ClickHouse.
5. If the first execution fails, the system asks the LLM to correct the SQL once.
6. The corrected SQL is retried once only.
7. The result is sent to the grounded answer composer.

### Path B: Deterministic `AnalysisSpec`

When the planner returns `ready`, the backend may execute:

- `count`
- `list`
- `latest`
- `details`
- `top`
- `schema`
- `sample`
- `aggregate`
- `define`
- `explain`
- `investigate`
- `vin_overlap`

Some of these operations query ClickHouse directly through deterministic builders, while others such as `define` and `explain` can skip database execution.

## 15. SQL Safety Model

The platform is intentionally read-only.

### SQL Protections

The backend validates that SQL:

- starts with `SELECT` or `WITH`
- does not contain write operations such as `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, or `CREATE`
- references only approved tables for the current actor

### Clause Injection

Security filters are injected into SQL before any existing user-generated conditions so they cannot be bypassed by later `OR` logic.

### Parameterization

User values are passed as parameters rather than interpolated directly into SQL.

### Safe Identifiers

The backend validates identifiers and quotes reserved words when constructing deterministic SQL.

## 16. Grounded Answer Composition

After analytics execution, the system asks the LLM to write a business-readable response from evidence only.

The composer receives:

- the original question
- the execution plan or synthetic plan
- result operation and summary
- evidence rows
- warnings
- presentation policy

The composer is expected to return:

- `assistantMessage`
- `insights`
- `interpretation`
- `followUpSuggestions`
- optional dashboard guidance

### Grounding Protections

The system applies answer-quality guards so that:

- empty-result queries do not hallucinate counts or findings
- unsupported or unsafe prompts are rejected early
- composition failures can fall back to deterministic explanation helpers

If a query returns no rows and no meaningful summary, the backend explicitly injects a `NO_RESULTS` warning to block fabricated answers.

## 17. Conversation and Follow-Up Handling

The chatbot persists conversation and investigation context to support follow-up questions.

### Conversation History

Each user and assistant turn is stored in `conversation_messages`.

### Legacy Query Context

The system still maintains `chat_query_contexts` for backward-compatible follow-up resolution.

### Investigation State

The `investigation_state` table stores:

- active subject such as a VIN
- subject column
- last result values
- last result type
- active filter set
- last table used

This helps the planner interpret follow-up prompts such as:

- show me more about that vehicle
- why does it stand out
- explain these results

## 18. Investigation Features

The system supports a structured investigation mode for deeper entity analysis.

### Investigation Design

- uses configured investigation profiles
- runs safe parameterized queries across multiple tables
- groups evidence into named sections
- returns a summary plus structured section payloads

### Access Rules

- `manager` and `platform_admin` can access both `dtc` and `multisignal` investigation families
- `service` and `inspection` can access `dtc` investigations only

## 19. Glossary and Knowledge Support

For non-analytics knowledge requests, the system can use glossary helpers to provide curated context.

This is used for:

- definition requests
- general-mode help
- domain explanations when live analytics data is not needed

## 20. Frontend Experience

### Authentication UI

The frontend provides:

- sign-in flow
- self-service account creation
- role selection
- session persistence across page refresh in the current browser tab

### Chat Workspace

The chat workspace provides:

- analytics and general mode selection
- starter prompts
- chat history persistence in `sessionStorage`
- frequently used prompt ranking in `localStorage`
- tabular result display for supported response types
- follow-up suggestions and interpretation metadata

### Admin UI

The current admin page allows platform administrators to:

- list users across tenants
- review sign-in activity
- activate or disable user access
- delete users

The backend admin API also supports role replacement and user scope management for future or extended admin workflows.

## 21. Backend API Surface

### Auth Routes

- `POST /auth/register`
- `POST /auth/login`
- `POST /auth/logout`
- `GET /auth/me`

### Chat Route

- `POST /api/chat/message`

### Admin Routes

- `GET /api/admin/users`
- `PUT /api/admin/users/:userId/roles`
- `PATCH /api/admin/users/:userId/active`
- `DELETE /api/admin/users/:userId`
- `GET /api/admin/users/:userId/scopes`
- additional admin scope-management routes under the same admin router

### Health and Operational Routes

- `GET /health/live`
- `GET /health/ready`
- `GET /health`
- `GET /health/metrics` (authenticated)
- `POST /schema/refresh` (authenticated)

## 22. Health, Observability, and Runtime Metrics

The backend exposes health and readiness endpoints.

### Health Endpoints

- liveness check for process availability
- readiness check for dependency availability
- full health summary with environment mode and schema cache status
- authenticated metrics snapshot

### Runtime Metrics Tracked

Examples of tracked runtime counters include:

- request count
- error count
- policy denials
- chat message count
- planner latency
- executor latency
- composer latency
- clarification count
- unsupported question count
- zero-result answer count

## 23. Testing and Quality Coverage

The backend includes automated tests covering critical slices of behavior.

### Test Areas Present in the Repository

- admin routes
- auth routes
- auth service
- chat regression
- planner safety
- policy engine
- prompt registry
- semantic layer

### Important Coverage Themes

- no hallucinated answers for empty analytics results
- prompt injection resistance
- role-based analytics access enforcement
- known-question planner stability
- prompt and regression checks for AI behavior

### Test Commands

Backend:

```bash
cd backend
npm test
```

Focused AI regression tests:

```bash
cd backend
npm run test:ai
```

Backend build:

```bash
cd backend
npm run build
```

Frontend build:

```bash
cd frontend
npm run build
```

## 24. Deployment Architecture

Production deployment is VM-based.

### Production Shape

- backend runs under PM2
- frontend is built to static assets
- Nginx serves the frontend and proxies API traffic to the backend

### PM2

The configured app name is:

- `aichatbot-backend`

### Nginx

The repository Nginx config:

- redirects HTTP to HTTPS
- serves `frontend/dist` as the web root
- proxies `/auth`, `/api`, and `/health` to `127.0.0.1:4000`

### Current Domain and TLS Assumptions

The current production config and DNS deployment guide target:

- `digitsthra.com`
- `www.digitsthra.com`

Deployment scripts support:

- self-signed certificate generation for initial IP-based access
- installing provided certificate files through `TLS_CERT_SOURCE` and `TLS_KEY_SOURCE`

## 25. Deployment Scripts

### First Deployment

`scripts/deploy/first-deploy.sh` performs:

1. backend dependency installation
2. backend build
3. frontend dependency installation
4. frontend build
5. PM2 startup or restart
6. Nginx config installation
7. certificate provisioning or copy
8. Nginx validation and reload
9. backend health check

### Update Deployment

`scripts/deploy/update-vm.sh` performs:

1. `git pull --ff-only` when the target is a Git repository
2. backend dependency installation
3. backend build
4. frontend dependency installation
5. frontend build
6. PM2 restart
7. Nginx config application
8. backend health check

## 26. Manual Operational Commands

Common commands are documented in `command_to_deploy.txt`.

Examples include:

- stopping, starting, and restarting the backend with PM2
- building backend and frontend bundles
- stopping, starting, reloading, and restarting Nginx
- full rebuild and start flow
- full stop flow
- health and status checks

## 27. DNS and HTTPS Publishing

The repository also includes a domain deployment guide for publishing the application under a custom domain with trusted HTTPS.

That guide covers:

- Azure DNS A record setup
- opening ports 80 and 443
- Certbot installation
- certificate issuance
- applying certificates through the deployment scripts
- post-deployment verification

## 28. Key Design Decisions

The current codebase reflects the following architectural decisions:

### 1. SQL-First Analytics

The LLM is trusted to plan analytics requests, but not trusted to execute unrestricted SQL. The backend remains the policy and execution boundary.

### 2. Defense in Depth

Security is layered across:

- authentication
- live session validation
- role and tool checks
- table and column policy
- tenant filtering
- row-level user scopes
- SQL validation
- prompt-injection detection
- grounded answer guards

### 3. Hybrid Planning

The system does not depend entirely on the LLM. It retains deterministic fallback logic for resilience and stability.

### 4. Stateful Follow-Ups

Conversation continuity is handled through database-backed state rather than only in-memory context.

### 5. Operational Practicality

The production model is intentionally simple:

- one backend process under PM2
- one static frontend build served by Nginx
- VM-based deployment

## 29. Current Limitations and Notes

The following are important current-state notes:

- Azure OpenAI enriches planning and responses, but some known query shapes can still work through fallback logic when the LLM is unavailable.
- The backend admin API is broader than the current admin UI surface.
- The repository contains multiple documentation files; this document is intended to act as the consolidated project reference.
- Some older documentation wording may not perfectly match the current UI presentation, especially around explainability and debug-console phrasing.

## 30. Recommended Reading Order for Maintainers

For onboarding or maintenance, the most useful reading order is:

1. `PROJECT_DOCUMENTATION.md`
2. `CHAT_FLOW.md`
3. `ai_tool_based_analytics_architecture.md`
4. `backend/src/app/routes/chat.ts`
5. `backend/src/llm/planner.ts`
6. `backend/src/tools/analyticsExecutor.ts`
7. `backend/src/security/sqlValidator.ts`
8. `backend/src/policy/policyEngine.ts`
9. `frontend/src/components/ChatPanel.tsx`
10. `scripts/deploy/first-deploy.sh`

## 31. Summary

This repository implements a production-oriented AI fleet analytics assistant with:

- authenticated multi-tenant access
- role and scope-aware analytics
- hybrid LLM and deterministic planning
- read-only validated ClickHouse querying
- grounded response composition
- persisted conversation and investigation state
- admin access management
- VM-based deployment with Nginx and PM2

The result is a chatbot that can answer live fleet analytics questions safely, support multi-turn investigation workflows, and operate as a manageable production application rather than only a demo prompt interface.