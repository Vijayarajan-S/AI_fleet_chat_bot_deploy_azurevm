# AI Tool-Based LLM Analytics Platform

Current Architecture Reference
Last updated: 2026-04-06

## 1. Purpose

This file is the current-state architecture reference for the project in this repository.

It replaces older planning assumptions that are no longer true in the codebase, especially:

- the system is now SQL-first for most analytics questions
- the LLM does generate ClickHouse SQL
- backend security is enforced after SQL generation, before execution
- the frontend includes a dedicated AI SQL Debug Console for explainability

Use this document as the source of truth for future maintenance, onboarding, and design discussions.

---

## 2. System Snapshot

This project is a multi-tenant, read-only fleet telemetry analytics assistant.

Users ask plain-English questions about:

- VINs and vehicle populations
- DTC faults and status transitions
- ECU issues
- signal telemetry
- aggregates, rankings, comparisons, and investigations

The system answers by combining:

- a React frontend
- an Express + TypeScript backend
- MySQL for identity, session, policy, and chat state
- ClickHouse for analytics data
- Azure OpenAI GPT-4o for planning and answer composition

Primary design choice:

- the LLM usually writes the SQL
- the backend validates, scopes, executes, and explains the result safely

---

## 3. Runtime Stack

### Frontend

- React 19
- TypeScript
- Vite
- sessionStorage for login session and chat state
- localStorage for frequently used prompt history

### Backend

- Node.js
- Express 5
- TypeScript
- Zod for validation
- Pino and pino-http for logs
- JWT for access tokens
- bcrypt for passwords

### Databases

- MySQL: control plane and state store
- ClickHouse: read-only analytics execution store

### LLM

- Azure OpenAI
- deployment-specific base URL
- GPT-4o used for planner, composer, and SQL self-correction

---

## 4. Repository Layout

```text
backend/
  sql/                     MySQL schema and maintenance migrations
  src/
    app/                   Express server, middleware, routes
    auth/                  Passwords, tokens, session-backed auth
    chat/                  Conversation, query context, investigation state
    config/                Env parsing and investigation profiles
    db/                    MySQL, ClickHouse, schema catalog
    knowledge/             Glossary lookup
    llm/                   Planner, composer, schemas
    observability/         Logger
    policy/                Role/table/column access and user scopes
    security/              SQL validation and safe injection helpers
    semantic/              Domain router, registry, join/query builders
    tools/                 Analytics executor and investigation tools
    types/                 Shared backend types

frontend/
  src/
    api/                   Typed HTTP client
    components/            AuthPanel, ChatPanel
    styles/                Global CSS
    types/                 Shared frontend API types
```

---

## 5. High-Level Architecture

```text
Browser
  -> React UI
  -> POST /auth/* or /api/chat/message

Express Backend
  -> auth/session validation
  -> tenant + role resolution
  -> schema catalog lookup
  -> conversation/context loading
  -> LLM planner
  -> security validation
  -> ClickHouse execution
  -> LLM composer
  -> persistence of conversation and state
  -> JSON response with debug metadata

MySQL
  -> users, tenants, roles, sessions
  -> audit logs
  -> chat history and context
  -> user data scopes

ClickHouse
  -> DTC, VIN, signal, mapping, and gold-layer analytics tables
```

---

## 6. End-to-End Flow

### 6.1 Authentication Flow

1. The frontend sends self-registration to `/auth/register` or role-based login to `/auth/login`.
2. The backend validates credentials in MySQL.
3. A session row is created in `sessions`.
4. The backend signs a JWT containing `sub`, `sid`, `tenantId`, `email`, and `roles`.
5. The frontend stores the auth response in `sessionStorage`.
6. Every chat request sends the JWT as a Bearer token.

Important detail:

- authentication is not JWT-only
- the backend also resolves the live session from MySQL before allowing access

### 6.2 Chat Flow

```text
User question
  -> authenticate request
  -> load allowed tables
  -> load ClickHouse schema catalog
  -> load conversation history
  -> load legacy query context
  -> load investigation state
  -> classify domain
  -> build registry context
  -> planner call
       -> sql_ready
       -> ready
       -> clarification_required
       -> unsupported
  -> execute selected path
  -> compose grounded answer
  -> persist assistant turn and state
  -> return response with rows + explainability fields
```

### 6.3 Planner Branches

The planner returns one of four shapes.

#### `sql_ready`

Used for most analytics questions.

Returns:

- `sql`
- `params`
- `description`

This path goes directly to `executeLlmGeneratedSql()`.

#### `ready`

Used only for special operations:

- `define`
- `explain`
- `investigate`
- `vin_overlap`
- fallback semantic plans when Azure OpenAI is unavailable

#### `clarification_required`

Returns a question back to the user without executing analytics.

#### `unsupported`

Used for rejected write-like requests or truly unsupported requests.

---

## 7. LLM Architecture

### 7.1 Planner

File: `backend/src/llm/openai.ts`

The planner prompt receives:

- the approved schema catalog with exact table and column names
- optional registry context from the table registry
- recent conversation history
- the current user question

Current planner behavior:

- for normal analytics questions, it writes ClickHouse SQL directly
- for special non-SQL operations, it returns an `AnalysisSpec`
- it uses named ClickHouse parameters for user-supplied values

The planner is deterministic by design:

- `temperature: 0`
- strict JSON-only output
- validated through Zod

### 7.2 Composer

File: `backend/src/llm/openai.ts`

The composer receives:

- the original question
- the operation/spec
- evidence rows
- summaries and warnings
- presentation policy guidance

The composer must:

- answer only from evidence
- avoid inventing values
- avoid arithmetic that is not already in summary fields
- produce `assistantMessage`, `insights`, `interpretation`, and `followUpSuggestions`

### 7.3 Self-Correction Retry

Files:

- `backend/src/app/routes/chat.ts`
- `backend/src/llm/openai.ts`

If LLM-generated SQL fails on first execution:

1. the backend captures the error
2. it sends the original question, failed SQL, error message, approved schema, and approved tables back to GPT-4o
3. GPT-4o returns corrected `sql_ready` JSON
4. the backend retries once

Important constraints:

- only one retry is attempted
- this avoids infinite loops and runaway cost
- retry metadata is returned to the frontend as `retryCount` and `corrected`

### 7.4 Fallback Planner

File: `backend/src/llm/planner.ts`

If Azure OpenAI is unavailable or returns invalid JSON:

- a regex and business-vocabulary-based fallback planner creates an `AnalysisSpec`
- the request then follows the semantic query-builder path instead of the SQL-first path

---

## 8. Security Model

The system is deliberately permissive in what the LLM may propose, but strict in what the backend will execute.

### 8.1 Authentication and Session Enforcement

Files:

- `backend/src/auth/token.ts`
- `backend/src/auth/authService.ts`
- `backend/src/app/middleware/authenticate.ts`

Security model:

- JWT is verified first
- session is then looked up in MySQL
- revoked or expired sessions are rejected
- actor context is built from the live session and role memberships

### 8.2 Role-Based Tool Access

File: `backend/src/policy/policyEngine.ts`

Current tool policy:

- `getSemanticQuery`: manager, service, inspection, platform_admin
- `getTransitionCount`: manager, service, platform_admin

Current table policy:

- manager and platform_admin use `CLICKHOUSE_ALLOWED_TABLES`
- service and inspection use `CLICKHOUSE_SERVICE_ALLOWED_TABLES`

### 8.3 Column-Level Restrictions

File: `backend/src/policy/policyEngine.ts`

Current behavior:

- manager/platform_admin can see all available columns
- service gets table-specific readable column sets
- inspection gets narrower column sets and intentionally excludes VIN and odometer from DTC analytics

### 8.4 SQL Execution Guardrails

Files:

- `backend/src/security/sqlValidator.ts`
- `backend/src/tools/analyticsExecutor.ts`

Every LLM-generated SQL query goes through this sequence:

1. `validateReadOnlySql()`
   - only `SELECT` and `WITH` are allowed
   - rejects insert, update, delete, drop, truncate, alter, create, attach, detach, optimize

2. `validateApprovedTablesOnly()`
   - extracts `FROM` and `JOIN` table names
   - rejects any table not in the actor's allowlist

3. tenant filter injection
   - if the actor is not manager or platform_admin
   - injects `tenant_id = {_tenantId:String}` before existing conditions

4. row-level scope injection
   - loads rows from `user_data_scopes`
   - injects VIN, VIN-prefix, ECU, or DTC filters
   - blocks non-manager users with no applicable scope on scoped datasets

5. parameterized execution
   - merges LLM params with backend system params
   - backend system params win on collision

This means the LLM can suggest SQL, but it cannot bypass backend controls.

---

## 9. Data Stores and Persistence

### 9.1 MySQL: `identity_db`

MySQL is the control plane and state store.

Created by migrations in `backend/sql/`.

#### Identity tables

- `tenants`
- `users`
- `roles`
- `user_tenants`
- `user_roles`
- `sessions`
- `auth_audit_logs`

#### Chat and access-state tables

- `chat_query_contexts`
  - one row per session
  - stores last table, intent, filters, entity column, timestamp column

- `user_data_scopes`
  - per-user, per-tenant scope rules
  - used for row-level security injection

- `conversation_messages`
  - full chat turn history
  - used for multi-turn LLM context

- `investigation_state`
  - structured per-session follow-up state
  - stores active subject, last values, filters, and last table

#### Maintenance

- nightly cleanup events delete old `conversation_messages`
- nightly cleanup events delete expired `investigation_state`

### 9.2 ClickHouse

ClickHouse is the analytics execution store.

Current logical database usage:

- `DWIN_AUTO_SILVER`
  - fact and dimension tables for DTC and signal data
- `DWIN_AUTO_GOLD`
  - mapping and rules tables used by investigations

Typical tables referenced by the system:

- `fctDTCCode`
- `DimVIN`
- `DimDTCCode`
- `fctVehicleData`
- `DimVin`
- `DImSignal13793`
- `MappingTable`
- `MappingTable_DTC`
- `MappingRules_DTC_Dim`
- `ComprDTCTracking` as a legacy/demo dataset

### 9.3 Schema Catalog

File: `backend/src/db/schemaCatalog.ts`

The backend introspects `system.columns` in ClickHouse to build the live approved schema catalog.

Behavior:

- only actor-approved tables are returned to the planner
- results are cached in memory
- cache TTL defaults to 5 minutes
- stub mode returns fixed mock columns instead of real ClickHouse schema

---

## 10. Semantic Layer

The semantic layer is used both to enrich the planner prompt and to power the fallback executor path.

### 10.1 Domain Router

File: `backend/src/semantic/domainRouter.ts`

Classifies questions into domains such as:

- `dtc`
- `signal`
- `vehicle`
- `cross`
- `unknown`

This classification is recorded in metrics and helps build the registry context.

### 10.2 Table Registry

File: `backend/src/semantic/tableRegistry.ts`

Provides metadata such as:

- business role of each table
- canonical keys
- join hints
- measures and timestamp fields
- domain grouping

### 10.3 Query Builder and Join Resolver

Files:

- `backend/src/semantic/queryBuilder.ts`
- `backend/src/semantic/joinResolver.ts`

These are used mainly for the fallback `AnalysisSpec` path, not for the primary LLM-generated SQL path.

### 10.4 Business Vocabulary

File: `backend/src/semantic/businessVocabulary.ts`

Contains parsers and normalizers for business terms such as VIN references, DTC mentions, statuses, and related analytics phrases.

---

## 11. Analytics Execution Model

### 11.1 Primary Path: LLM-Generated SQL

File: `backend/src/tools/analyticsExecutor.ts`

`executeLlmGeneratedSql()` is the primary executor for:

- counts
- lists
- top-N queries
- aggregates
- filters
- joins
- most direct data questions

The executor returns a normalized `AnalyticsResult` with:

- `operation: sql_result`
- `columns`
- `rows`
- `tableName`
- `warnings`

### 11.2 Fallback Path: `AnalysisSpec`

File: `backend/src/tools/analyticsExecutor.ts`

`executeAnalysisPlan()` handles semantic operations such as:

- count
- list
- latest
- details
- top
- schema
- sample
- aggregate

This is mainly used when the Azure planner is unavailable or when the planner explicitly returns `ready`.

### 11.3 Investigation Path

Files:

- `backend/src/tools/entityInvestigator.ts`
- `backend/src/config/investigationProfiles.ts`

Investigation profiles currently include:

- `dtc`
- `multisignal`

Each profile defines multiple tables, filter fields, roles, and limits. The executor queries them in parallel and returns named evidence sections.

### 11.4 VIN Overlap Path

File: `backend/src/tools/analyticsExecutor.ts`

`executeVinOverlap()` computes VINs present in both DTC and signal datasets by reading distinct VIN sets and intersecting them in Node.js.

---

## 12. Frontend Architecture

### 12.1 Root App

File: `frontend/src/App.tsx`

Responsibilities:

- load persisted auth session from `sessionStorage`
- render `AuthPanel` when logged out
- render `ChatPanel` when logged in
- clear session on logout or auth expiry

### 12.2 Auth Panel

File: `frontend/src/components/AuthPanel.tsx`

Responsibilities:

- role-based sign-in form
- self-service account creation form
- accessibility-friendly autocomplete attributes

### 12.3 Chat Panel

File: `frontend/src/components/ChatPanel.tsx`

Responsibilities:

- chat conversation UI
- prompt pills and prompt frequency tracking
- local session persistence of chat history
- assistant table rendering and CSV export for results
- copy-to-clipboard for assistant text and SQL
- follow-up suggestion chips
- page-level AI SQL Debug Console

### 12.4 AI SQL Debug Console

Files:

- `frontend/src/components/ChatPanel.tsx`
- `frontend/src/styles/index.css`

Purpose:

- make the analytics pipeline visible during demos and debugging
- show how a plain-English question became a query and an answer

The console displays the latest assistant response with:

- latest user question
- planner/execution description
- generated SQL or readable query plan
- copy SQL button
- row count
- retry count
- correction status
- trace ID
- final assistant answer summary

### 12.5 Frontend API Client

File: `frontend/src/api/client.ts`

Behavior:

- typed fetch wrapper
- 30-second timeout
- `VITE_API_URL` override support
- throws `SessionExpiredError` on 401 responses

---

## 13. API Surface

### Auth

- `POST /auth/register`
- `POST /auth/login`
- `POST /auth/logout`

### Chat

- `POST /api/chat/message`

### Admin

- `GET /api/admin/users`
- `PUT /api/admin/users/:userId/roles`
- `PATCH /api/admin/users/:userId/active`
- `GET /api/admin/users/:userId/scopes`
- `POST /api/admin/users/:userId/scopes`
- `DELETE /api/admin/users/:userId/scopes/:scopeId`

### Health and Runtime

- `GET /health/live`
- `GET /health/ready`
- `GET /health`
- `GET /health/metrics`
- `POST /schema/refresh`

---

## 14. Observability and Operational Behavior

### Logging

- Pino logger
- pino-http request logging
- per-request trace IDs
- explicit logs for SQL self-correction success and failure

### In-Memory Metrics

Tracked in `requestContext.ts`, including:

- request count
- error count
- policy denials
- chat message count
- total latency
- planner latency
- executor latency
- composer latency
- domain classifications
- clarification and unsupported counts
- zero-result answer count

### Health Endpoints

Health routes report:

- MySQL availability
- ClickHouse availability or stub mode
- schema cache state
- runtime metrics snapshot

---

## 15. Environment and Local Runtime Assumptions

File: `backend/src/config/env.ts`

Important environment controls:

- `PORT` defaults to `4000`
- frontend origins allow both `5173` and `5174`
- `ANALYTICS_MODE` can be `stub` or `clickhouse`
- `OPENAI_*` values enable Azure planner/composer flow
- `CLICKHOUSE_ALLOWED_TABLES` and `CLICKHOUSE_SERVICE_ALLOWED_TABLES` drive table access
- `CLICKHOUSE_SCHEMA_CACHE_TTL_MS` controls schema cache lifetime

Local dev expectation:

- backend usually runs on `http://127.0.0.1:4000`
- frontend usually runs on `http://127.0.0.1:5173`
- if `5173` is busy, Vite may move to `5174`

---

## 16. Important Current-State Design Decisions

These points are important because they differ from earlier planning docs.

1. The primary analytics path is LLM-generated SQL.

2. The backend does not trust the SQL blindly. It validates read-only behavior, approved tables, tenant isolation, and row scopes before execution.

3. There is no separate orchestrator or tool-router service. The chat route coordinates planning, execution, composition, and persistence inline.

4. The fallback semantic executor still exists and is important for degraded-mode behavior.

5. The system supports three layers of chat memory:
   - full conversation history
   - last query context
   - structured investigation state

6. Explainability is now a first-class UX feature through the AI SQL Debug Console.

7. Manager and platform_admin roles bypass tenant filter injection, but table allowlists and backend validation still apply.

8. The architecture currently focuses on chat analytics. Dashboard access control and dashboard embedding governance are documented elsewhere, not fully implemented inside this chat flow.

---

## 17. Recent Changes Captured in This Reference

As of 2026-04-06, the architecture now includes:

- SQL-first planner prompt for normal analytics questions
- `sql_ready` planner contract as the primary path
- automatic SQL self-correction and single retry on first execution failure
- response debug fields:
  - `generatedSql`
  - `sqlDescription`
  - `retryCount`
  - `corrected`
- frontend AI SQL Debug Console that shows the latest question-to-SQL-to-answer flow

---

## 18. Companion Documents

Use these documents alongside this file:

- `CHAT_FLOW.md`
  - request-by-request chat flow and security summary

- `SETUP_GUIDE.md`
  - environment and local setup

- `security_role_access.md`
  - role and access model notes

- `dashboard_chatbot_integration_plan.md`
  - dashboard + chatbot integration direction

This file should be treated as the architecture baseline. The other documents should support it, not contradict it.
