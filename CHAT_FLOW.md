# Chat Flow

## Overview

The chat system has 2 modes:

- Analytics: answers from live fleet data
- General: answers from GPT-4o only, no database query

The current analytics design is still SQL-first:

- GPT-4o usually writes the ClickHouse SQL
- the backend validates, scopes, and executes it
- GPT-4o then explains the result in plain English

The UI is now simpler:

- mode switch is inside the question box area
- the page-level debug console is removed

---

## Analytics Flow

```text
User question
   ↓
Authenticate user
   ↓
Load context
   • conversation history
   • previous query context
   • investigation state
   • approved schema
   • allowed tables
   ↓
Planner safety check
   • block prompt injection style requests
   ↓
Planner runs
   • uses versioned prompt + model config
   ↓
Planner returns one result
   • sql_ready
   • ready
   • clarification_required
   • unsupported
```

### If planner returns `sql_ready`

```text
Validate SQL
   • read-only only
   • approved tables only
   ↓
Inject security filters
   • tenant filter
   • user VIN / ECU / DTC scope
   ↓
Execute in ClickHouse
   ↓
If first SQL fails
   • ask GPT-4o to fix it once
   • retry once only
   ↓
Composer writes final answer from evidence only
   ↓
Runtime quality guard checks result
   • prevent empty-result hallucinations
   ↓
Save conversation + return response
```

### If planner returns `ready`

This path is used for:

- `define`
- `explain`
- `investigate`
- `vin_overlap`
- fallback `AnalysisSpec` execution

For fallback semantic plans, the backend builds SQL itself instead of using raw LLM SQL.

---

## General Flow

```text
User question
   ↓
Authenticate user
   ↓
Load recent conversation
   ↓
Run general GPT-4o prompt
   • no ClickHouse query
   • no live analytics data
   ↓
Return plain-language answer
```

Use General mode for:

- product questions
- domain explanations
- lead/demo summaries
- glossary-style help

---

## Safety Layers

The important protections are:

1. Authentication
   - JWT + session validation

2. Prompt injection blocking
   - obvious jailbreak / system-prompt / write-operation requests are rejected early

3. SQL safety
   - only `SELECT` or `WITH`
   - only approved tables

4. Data isolation
   - tenant filter is injected
   - row-level VIN / ECU / DTC scope is injected

5. Grounded answering
   - composer must answer only from returned evidence
   - empty results are forced into a safe “no records found” response

6. One retry only
   - failed SQL gets only one GPT correction attempt

---

## Prompt Versioning

Prompts are now versioned.

For each LLM call, the system tracks:

- prompt id
- prompt version
- prompt set version
- model config version
- deployment/model name
- API version
- request trace id

This makes rollouts easier to compare and debug.

---

## Tests Added

The chat system now has AI regression coverage for:

- no hallucination on empty results
- correct access control by role
- prompt injection resistance
- correct answers for known questions
- prompt/version stability after changes

---

## Key Files

| File | Purpose |
|---|---|
| `backend/src/app/routes/chat.ts` | main chat route and branch handling |
| `backend/src/llm/planner.ts` | planner orchestration and fallback planner |
| `backend/src/llm/openai.ts` | planner, correction, general, and composer LLM calls |
| `backend/src/llm/promptRegistry.ts` | prompt versions and model release metadata |
| `backend/src/llm/qualityGuards.ts` | prompt injection and no-hallucination guards |
| `backend/src/tools/analyticsExecutor.ts` | SQL execution, validation path, semantic executor |
| `backend/src/security/sqlValidator.ts` | SQL read-only and allowlist checks |
| `backend/src/policy/policyEngine.ts` | role, table, and column access rules |
| `frontend/src/components/ChatPanel.tsx` | simplified chat UI with mode control in composer |

---

## Current Summary

In simple words:

- Analytics mode asks GPT-4o to plan the query
- backend checks the query is safe
- backend adds access-control filters
- ClickHouse returns the data
- GPT-4o explains the result
- extra guards stop unsafe prompts and fake empty-result answers
