# Dashboard + Chatbot FAB Integration Plan

## Current Implementation Status (as of March 30 2026)

The chat system has been significantly upgraded. The dashboard FAB integration described below is the **next planned phase**. It has not been implemented yet.

---

## What Was Built (March 2026 Upgrade — Phases 1–5)

### Phase 1 — Quality Observability
| File | Change |
|------|--------|
| `backend/src/app/middleware/requestContext.ts` | Added 9 quality counters: `plannerLlmSuccess`, `plannerFallbackUsed`, `clarificationRequired`, `unsupportedQuestions`, `composerFailures`, `zeroResultAnswers`, `plannerLatencyMs`, `composerLatencyMs`, `executorLatencyMs` |
| `backend/src/llm/schemas/chat.ts` | Added `interpretation?: string` and `followUpSuggestions: string[]` to `groundedAnswerSchema` |
| `backend/src/llm/openai.ts` | Composer prompt updated to produce `interpretation` (≤20-word query summary) and `followUpSuggestions` (3 contextual next questions) |
| `backend/src/app/routes/chat.ts` | Timing wrappers around planner/executor/composer; all new metrics recorded; new fields passed through all response branches |

### Phase 2 — Better Follow-Up Memory
| File | Change |
|------|--------|
| `backend/sql/005_investigation_state.sql` | New MySQL table: `active_subject`, `subject_column`, `last_result_values`, `active_filters`, `last_table`, `expires_at` |
| `backend/sql/007_cleanup_jobs.sql` | MySQL scheduled events: purge `investigation_state` rows nightly (on `expires_at`), purge `conversation_messages` older than 30 days |
| `backend/src/chat/investigationState.ts` | New service: `loadInvestigationState`, `saveInvestigationState`, `deriveInvestigationState` |
| `backend/src/llm/planner.ts` | Fallback planner accepts `InvestigationState`; "explain each" uses real `lastResultValues`; pronoun follow-ups ("it", "this vehicle") resolve to `activeSubject` |
| `backend/src/app/routes/chat.ts` | Loads investigation state before planning, saves it after every successful query |

### Phase 3 — Curated Glossary Engine
| File | Change |
|------|--------|
| `backend/src/knowledge/glossary.ts` | New module: 20 ECUs, 7 status values, 5 transitions, 5 concepts — each with `definition`, `whyItMatters`, `checkNext` |
| `backend/src/app/routes/chat.ts` | Define path injects `glossaryDefinitions` from curated glossary as evidence; composer instructed to prefer it over prompt memory |
| `backend/src/llm/openai.ts` | Composer prompt updated: check `glossaryDefinitions` in evidence rows first for define operations |

### Phase 4 — Guided UI Follow-Up Prompts
| File | Change |
|------|--------|
| `frontend/src/types/api.ts` | `ChatResponse` extended with `interpretation?` and `followUpSuggestions?` |
| `frontend/src/components/ChatPanel.tsx` | Follow-up suggestion chips render as clickable pills below each assistant message and trigger `sendMessage` directly |
| `frontend/src/styles/index.css` | `.followup-chip` styles: amber accent, hover state, disabled state |

### Bug Fixes (same session)
| Fix | Files |
|-----|-------|
| Aggregate `metricValue` key mismatch — column header `uniq_VIN` didn't match row key `metricValue` → blank cells | `analyticsExecutor.ts` |
| Degenerate `uniq(VIN) grouped by VIN` showing useless metric column (always 1) — stripped to plain VIN list | `chat.ts` |
| Summary data (`totalVehicles: 42`, `groupBy: VIN`) showing below answers — removed from meta bar | `ChatPanel.tsx` |
| Interpretation line duplicating the answer text — removed from UI (still sent by backend for analytics) | `ChatPanel.tsx` |
| Large result tables rendering full table + download button — now shows download button only when rows > 20 | `ChatPanel.tsx` |
| `investigation_state` table missing `USE identity_db` — migration fixed | `005_investigation_state.sql` |

---

## Current Architecture (live)

```
User → Login → ChatPanel (full-page)
              ↓
           chat.ts route
              ↓
     loadConversationHistory()     ← MySQL conversation_messages (30-day window)
     loadChatQueryContext()         ← MySQL chat_query_contexts
     loadInvestigationState()       ← MySQL investigation_state (24h cache)
              ↓
     planChatMessage()              ← LLM planner → fallback regex planner
              ↓
     executeAnalysisPlan()          ← ClickHouse
              ↓
     composeGroundedAnswerWithAzureOpenAi()  ← LLM composer
              ↓
     deriveInvestigationState()     ← save updated cache
              ↓
     response: { assistantMessage, followUpSuggestions, insights, ... }
```

---

## Upcoming: Dashboard FAB Integration

### Overview

Replace the current post-login full-page chat layout with a `DashboardView` that embeds the BI dashboard and adds a floating **Ask AI** button. Clicking it opens a slide-in drawer containing the existing `ChatPanel`. Every message sent from the drawer includes a `dashboardContext` payload. The backend validates the table against RBAC, then injects it into the LLM planner prompt so the chatbot automatically queries the correct table — no user configuration needed.

### Architecture Diagram

```
┌─────────────────────────────────────────────────────┐
│  DashboardView  (new component)                      │
│                                                      │
│  ┌──────────────────────────────┐  ┌──────────────┐ │
│  │  Superset embed (iframe)     │  │  ChatDrawer  │ │
│  │                              │  │  (new)       │ │
│  │                              │  │ ┌──────────┐ │ │
│  │                              │  │ │ChatPanel │ │ │
│  │                              │  │ │(existing)│ │ │
│  └──────────────────────────────┘  └──────────────┘ │
│                                    ^ toggle via FAB  │
└─────────────────────────────────────────────────────┘
                       │
          dashboardContext prop flows down
          { dashboardId, tableName, label }
                       │
            ┌──────────▼──────────┐
            │  POST /api/chat/message  │
            │  + dashboardContext  │
            └──────────┬──────────┘
                       │
         ┌─────────────▼────────────────┐
         │  chat.ts route               │
         │  Validates tableName against │
         │  getAllowedTables(actor)      │
         │  → injects into planner      │
         │    prompt as default table   │
         └──────────────────────────────┘
```

---

## Table Access Control Flow

```
Frontend                        Backend
─────────────────────────────────────────────────────────
DashboardView                   chat.ts route
  activeDashboard.tableName  ──► dashboardContext.tableName
  = "ComprDTCTracking"          ▼
                             getAllowedTables(actor)
                                ▼
                             tableName ∈ allowed?
                             No → 403      Yes → pass to planner
                                                ▼
                                           openai.ts: inject into
                                           LLM system prompt
                                                ▼
                                           planner.ts: fallback uses
                                           tableName as default
```

The client-supplied `tableName` is **never trusted** until checked against `getAllowedTables(actor)` on the server — same RBAC that gates every other query.

---

## Implementation Steps

### Implementation Steps (Not Yet Built)

#### Phase 1 — Types + Config *(no dependencies)*

#### Step 1: `frontend/src/types/api.ts`
Add `DashboardContext` interface:
```typescript
export interface DashboardContext {
  dashboardId: string;
  tableName: string;
  label: string;
}
```

#### Step 2: `frontend/src/config/dashboards.ts` *(new file)*
Static dashboard config map:
```typescript
export interface DashboardConfig {
  id: string;
  label: string;
  tableName: string;
  supersetUuid?: string;   // optional — set when Superset embed is ready
}

export const DASHBOARDS: DashboardConfig[] = [
  {
    id: "fleet-overview",
    label: "Fleet Overview",
    tableName: "ComprDTCTracking",
    // supersetUuid: "your-superset-embed-uuid-here"
  }
];
```

---

### Phase 2 — Backend

#### Step 3: `backend/src/llm/schemas/chat.ts`
Add `dashboardContextSchema` and extend `chatMessageSchema`:
```typescript
export const dashboardContextSchema = z.object({
  dashboardId: z.string().min(1),
  tableName: z.string().min(1),
  label: z.string().min(1)
});

export const chatMessageSchema = z.object({
  message: z.string().min(3).max(1000),
  dashboardContext: dashboardContextSchema.optional()
});
```

#### Step 4: `backend/src/llm/openai.ts`
Add `dashboardHint?` parameter to `planChatMessageWithAzureOpenAi()`. Inject at top of system prompt:
```
DASHBOARD CONTEXT: The user is currently viewing the "${label}" dashboard
(table: ${tableName}). Default to this table for all queries unless the user
explicitly mentions a different table.
```

#### Step 5: `backend/src/llm/planner.ts`
- Thread `dashboardHint?: { tableName: string; label: string }` through `planChatMessage()`
- Pass to `planChatMessageWithAzureOpenAi()`
- In `preferTableHint()`: use `dashboardHint.tableName` as the default instead of hardcoded `"ComprDTCTracking"` when no explicit tableHint is extracted from the message

#### Step 6: `backend/src/app/routes/chat.ts`
```typescript
const { message, dashboardContext } = chatMessageSchema.parse(request.body);

// Validate table access if dashboardContext provided
if (dashboardContext) {
  const allowed = getAllowedTables(actor);
  if (!allowed.includes(dashboardContext.tableName)) {
    response.status(403).json({ status: "error", error: { message: "You do not have access to that dashboard." } });
    return;
  }
}

const dashboardHint = dashboardContext
  ? { tableName: dashboardContext.tableName, label: dashboardContext.label }
  : undefined;

const plan = await planChatMessage(message, allowedTables, schemaCatalog, history, previousContext, dashboardHint);
```

---

### Phase 3 — Frontend

#### Step 7: `frontend/src/api/client.ts`
```typescript
export async function sendChatMessage(
  token: string,
  message: string,
  dashboardContext?: DashboardContext
): Promise<ChatResponse> {
  return request<ChatResponse>("/api/chat/message", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message, dashboardContext })
  });
}
```

#### Step 8: `frontend/src/components/ChatPanel.tsx`
- Add `dashboardContext?: DashboardContext` to `ChatPanelProps`
- Pass `dashboardContext` to `sendChatMessage()`
- Customise welcome message when present:
  > *"Hi! I'm your analytics assistant for the **Fleet Overview** dashboard. Ask me anything about the data you're viewing."*

#### Step 9: `frontend/src/components/ChatDrawer.tsx` *(new file)*
Slide-in drawer wrapping ChatPanel:
```tsx
interface ChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  dashboardContext: DashboardContext;
  token: string;
  actor: Actor;
  onSessionExpired: () => void;
}
```
- Renders: `.chat-drawer-overlay` (click to close) + `.chat-drawer` (slides from right)
- Header: dashboard label + X button
- Body: `<ChatPanel dashboardContext={dashboardContext} ...>`

#### Step 10: `frontend/src/components/DashboardView.tsx` *(new file)*
Main post-login page:
- State: `isChatOpen: boolean`, `activeDashboard: DashboardConfig` (default: `DASHBOARDS[0]`)
- Renders:
  - `.dashboard-embed`: Superset iframe if `supersetUuid` set, else placeholder panel
  - `.chat-fab`: fixed bottom-right button — chat bubble icon + "Ask AI" label
  - `<ChatDrawer>` receiving `activeDashboard` as `dashboardContext`

#### Step 11: `frontend/src/App.tsx`
Replace `<ChatPanel …>` with `<DashboardView token actor onSessionExpired>`.
Remove `layout-grid` wrapper for authenticated state (DashboardView is full-width).

#### Step 12: `frontend/src/styles/index.css`
New CSS classes needed:
```css
/* Floating action button */
.chat-fab { position: fixed; bottom: 28px; right: 28px; z-index: 100; }

/* Slide-in drawer */
.chat-drawer { position: fixed; right: 0; top: 0; width: 420px; height: 100vh; z-index: 200; }
.chat-drawer-overlay { position: fixed; inset: 0; z-index: 199; }
.chat-drawer-header { /* title + close button */ }

/* Dashboard layout */
.dashboard-shell { display: flex; flex-direction: column; height: 100vh; }
.dashboard-embed { flex: 1; }
.dashboard-embed iframe { width: 100%; height: 100%; border: none; }
```

---

## Files to Change (Pending)

| File | Type | Change |
|------|------|--------|
| `frontend/src/types/api.ts` | Edit | Add `DashboardContext` interface |
| `frontend/src/config/dashboards.ts` | **New** | Dashboard config map |
| `frontend/src/api/client.ts` | Edit | Add `dashboardContext` param to `sendChatMessage` |
| `frontend/src/components/ChatPanel.tsx` | Edit | Add `dashboardContext` prop + welcome message |
| `frontend/src/components/ChatDrawer.tsx` | **New** | Slide-in drawer |
| `frontend/src/components/DashboardView.tsx` | **New** | Dashboard page with FAB |
| `frontend/src/styles/index.css` | Edit | FAB + drawer + dashboard layout CSS |
| `frontend/src/App.tsx` | Edit | Use `DashboardView` |
| `backend/src/llm/schemas/chat.ts` | Edit | Add `dashboardContextSchema` |
| `backend/src/app/routes/chat.ts` | Edit | Validate table + pass `dashboardHint` |
| `backend/src/llm/openai.ts` | Edit | Inject dashboard hint into planner prompt |
| `backend/src/llm/planner.ts` | Edit | Thread `dashboardHint` through `planChatMessage` |

---

## Verification Checklist (Run After Implementation)

- [ ] `cd backend && npm run build` — no errors
- [ ] `cd frontend && npm run build` — no errors
- [ ] Login → see dashboard embed area + FAB button bottom-right
- [ ] Click FAB → drawer slides in from right with dashboard label in header
- [ ] Type "how many vehicles?" → planner uses `ComprDTCTracking` automatically (no need to mention table)
- [ ] Close + reopen drawer → chat history still present (sessionStorage persistence)
- [ ] Security: POST `/api/chat/message` with `dashboardContext.tableName = "secret_table"` → 403 response

---

## Design Decisions

- `dashboardContext` is sent with **every** message, not just the first — idempotent, handles dashboard switching cleanly
- `ChatPanel` stays backward-compatible — `dashboardContext` is optional; standalone use works exactly as before
- `supersetUuid` is optional in dashboard config — when not set, a placeholder renders; the FAB and chat still work fully
- No pre-seeding of `contextService` at drawer-open time — planner prompt injection is sufficient
- Superset filter-bar → pre-filling chat filters is **out of scope** (future enhancement)

---

## Future Enhancements (Out of Scope Now)

- Superset chart filter sync → auto pre-fill chatbot filters when user clicks a chart element
- Multiple dashboard tabs with independent chat contexts per tab
- Dashboard switcher in the drawer header
- Chatbot response pinning back to dashboard as annotations
