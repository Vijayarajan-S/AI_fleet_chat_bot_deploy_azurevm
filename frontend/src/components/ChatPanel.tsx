import { useEffect, useRef, useState } from "react";
import { sendChatMessage, SessionExpiredError } from "../api/client";
import type { Actor, ChatMode, ChatResponse } from "../types/api";

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  messageType?: "answer" | "clarification" | "unsupported";
  text: string;
  timestamp: Date;
  meta?: string;
  insights?: string[];
  rows?: Array<Record<string, unknown>>;
  rowColumns?: string[];
  operation?: string;
  traceId?: string;
  appliedFilters?: Array<{ field: string; operator: string; value: string | number }>;
  /** One-line interpretation of how the question was understood */
  interpretation?: string;
  /** Contextual follow-up suggestions shown as clickable chips */
  followUpSuggestions?: string[];
  /** SQL the LLM wrote — shown in debug panel */
  generatedSql?: string;
  /** One-line description of what the SQL does */
  sqlDescription?: string;
  /** How many self-correction retries were needed (0 = first attempt worked) */
  retryCount?: number;
  /** True if SQL was auto-corrected after first failure */
  corrected?: boolean;
}

interface ChatPanelProps {
  token: string;
  actor: Actor;
  onSessionExpired: () => void;
}

const ANALYTICS_DEFAULT_PROMPTS = [
  "How many vehicles are in the dataset?",
  "Which DTC codes are most common?",
  "Which ECU is most impacted?",
  "How many vehicles moved from HEALED to END_OF_DATA?",
  "Count events by From_Status",
  "Average odometer per ECU",
  "Show latest 20 transitions",
  "Top 10 DTC codes by frequency",
  "Count vehicles stuck in FAULT status"
];

const GENERAL_DEFAULT_PROMPTS = [
  "Explain what a DTC code is in simple words.",
  "What is the difference between FAULT and HEALED status?",
  "Give an overview of Vehicle Fleet Analysis.",
  "What kinds of questions belong in analytics mode versus general mode?",
  "What is CAN bus in automotive systems?"
];

const QUICK_PROMPT_COUNT = 4;

const MODE_DETAILS: Record<ChatMode, {
  eyebrow: string;
  title: string;
  placeholder: string;
  starterHistoryLabel: string;
  starterDefaultLabel: string;
  inputHint: string;
}> = {
  analytics: {
    eyebrow: "Analytics",
    title: "Fleet Analytics",
    placeholder: "Ask about vehicles, DTCs, ECUs, or transitions",
    starterHistoryLabel: "Recent analytics questions",
    starterDefaultLabel: "Try one",
    inputHint: "Live fleet data. Enter to send.",
  },
  general: {
    eyebrow: "Assistant",
    title: "Fleet Assistant",
    placeholder: "Ask a product or domain question",
    starterHistoryLabel: "Recent questions",
    starterDefaultLabel: "Try one",
    inputHint: "Knowledge mode only. Enter to send.",
  }
};

interface WelcomeDetails {
  systemName: string;
  heroKicker: string;
  heroTitle: string;
  heroDescription: string;
  promptLabel: string;
}

const WELCOME_DETAILS: Record<ChatMode, WelcomeDetails> = {
  analytics: {
    systemName: "Fleet Analytics",
    heroKicker: "Vehicle Fleet Analysis",
    heroTitle: "Ask directly. Get fleet answers.",
    heroDescription: "Use plain English for DTCs, ECUs, vehicle counts, and transitions.",
    promptLabel: "Try one"
  },
  general: {
    systemName: "Fleet Assistant",
    heroKicker: "Vehicle Fleet Analysis",
    heroTitle: "Ask a product or domain question.",
    heroDescription: "General mode answers without querying the live dataset.",
    promptLabel: "Try one"
  }
};

function getDefaultPrompts(mode: ChatMode): string[] {
  return mode === "general" ? GENERAL_DEFAULT_PROMPTS : ANALYTICS_DEFAULT_PROMPTS;
}

function historyKey(email: string, mode: ChatMode): string {
  return `aia_query_freq_${mode}_${email}`;
}

function loadFrequency(email: string, mode: ChatMode): Record<string, number> {
  try {
    const raw = localStorage.getItem(historyKey(email, mode));
    return raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function saveFrequency(email: string, mode: ChatMode, freq: Record<string, number>): void {
  try {
    localStorage.setItem(historyKey(email, mode), JSON.stringify(freq));
  } catch {
    // storage full or unavailable — ignore
  }
}

// ── Session-level chat history (persists across page refresh, cleared on tab close) ──

const SESSION_MAX_MESSAGES = 50;

function chatSessionKey(email: string): string {
  return `aia_chat_${email}`;
}

function saveSession(email: string, msgs: ChatMessage[]): void {
  try {
    const toSave = msgs.slice(-SESSION_MAX_MESSAGES);
    sessionStorage.setItem(
      chatSessionKey(email),
      JSON.stringify(toSave.map((m) => ({ ...m, timestamp: m.timestamp.toISOString() })))
    );
  } catch {
    // storage unavailable — ignore
  }
}

function loadSession(email: string): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(chatSessionKey(email));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<ChatMessage & { timestamp: string }>;
    return parsed.map((m) => ({ ...m, timestamp: new Date(m.timestamp) }));
  } catch {
    return [];
  }
}

function getTopPrompts(email: string, count: number, mode: ChatMode): { prompts: string[]; fromHistory: boolean } {
  const freq = loadFrequency(email, mode);
  const historySorted = Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .map(([q]) => q);

  const combined = [
    ...historySorted,
    ...getDefaultPrompts(mode).filter((p) => !historySorted.includes(p))
  ].slice(0, count);

  return { prompts: combined, fromHistory: historySorted.length > 0 };
}

const CSV_DOWNLOAD_THRESHOLD = 20;

// ── Industrial welcome card ────────────────────────────────────────────────────

function WelcomeCard({
  mode,
  prompts,
  isSending,
  onPromptClick
}: {
  mode: ChatMode;
  prompts: string[];
  isSending: boolean;
  onPromptClick: (p: string) => void;
}) {
  const isGeneral = mode === "general";
  const details = WELCOME_DETAILS[mode];

  return (
    <div className="welcome-card">
      <div className="welcome-card-header">
        <div className="welcome-system-id">
          <span className="welcome-status-dot" />
          <span className="welcome-system-name">{details.systemName}</span>
        </div>
        <div className="welcome-header-right">
          <span className={`welcome-badge ${isGeneral ? "welcome-badge--general" : ""}`}>
            {isGeneral ? "General" : "Analytics"}
          </span>
          <span className="welcome-role-tag">Fleet</span>
        </div>
      </div>

      <div className="welcome-hero">
        <div className="welcome-hero-copy">
          <span className="welcome-kicker">{details.heroKicker}</span>
          <h3 className="welcome-hero-title">{details.heroTitle}</h3>
          <p className="welcome-tagline">{details.heroDescription}</p>
        </div>
      </div>

      <div className="welcome-prompts">
        <span className="welcome-prompts-label">{details.promptLabel}</span>
        <div className="starter-pills">
          {prompts.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={isSending}
              onClick={() => onPromptClick(prompt)}
            >
              {prompt}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const OPERATION_LABELS: Record<string, string> = {
  count: "Count",
  list: "List",
  latest: "Latest",
  details: "Details",
  top: "Top N",
  schema: "Schema",
  sample: "Sample",
  aggregate: "Aggregate",
  define: "Definition",
  explain: "Help",
  general: "General"
};

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function downloadCsv(columns: string[], rows: Array<Record<string, unknown>>, filename: string): void {
  const escape = (v: unknown): string => {
    const s = v == null ? "" : String(v);
    return /[,"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map(escape).join(",");
  const body = rows.map((row) => columns.map((col) => escape(row[col])).join(",")).join("\n");
  const blob = new Blob([`${header}\n${body}`], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const WELCOME_ID = "welcome";

export function ChatPanel({ token, actor, onSessionExpired }: ChatPanelProps) {
  const [chatMode, setChatMode] = useState<ChatMode>("analytics");
  const [isModeMenuOpen, setIsModeMenuOpen] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const saved = loadSession(actor.email ?? "");
    return saved.length > 0
      ? saved
      : [
          {
            id: WELCOME_ID,
            role: "assistant",
            timestamp: new Date(),
            text: "Hi! I'm your fleet analytics assistant. Ask me anything about vehicles, DTC codes, ECUs, or transitions in plain English.",
          },
        ];
  });
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [topPrompts, setTopPrompts] = useState<{ prompts: string[]; fromHistory: boolean }>(
    () => getTopPrompts(actor.email ?? "", QUICK_PROMPT_COUNT, "analytics")
  );
  const listEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modeMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending]);

  useEffect(() => {
    saveSession(actor.email ?? "", messages);
  }, [messages, actor.email]);

  useEffect(() => {
    setTopPrompts(getTopPrompts(actor.email ?? "", QUICK_PROMPT_COUNT, chatMode));
  }, [actor.email, chatMode]);

  useEffect(() => {
    if (!isModeMenuOpen) {
      return;
    }

    function handleOutsidePointerDown(event: MouseEvent): void {
      if (modeMenuRef.current && !modeMenuRef.current.contains(event.target as Node)) {
        setIsModeMenuOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setIsModeMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", handleOutsidePointerDown);
    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("mousedown", handleOutsidePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isModeMenuOpen]);

  function autoResizeTextarea(): void {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  function handleClearConversation(): void {
    try { sessionStorage.removeItem(chatSessionKey(actor.email ?? "")); } catch { /* ignore */ }
    setMessages([
      {
        id: WELCOME_ID,
        role: "assistant",
        timestamp: new Date(),
        text: "Conversation cleared. Ask me anything about your fleet."
      }
    ]);
    setError(null);
    setLastFailedQuestion(null);
  }

  async function sendMessage(question: string, modeOverride?: ChatMode): Promise<void> {
    if (!question.trim() || isSending) return;

    const activeMode = modeOverride ?? chatMode;
    setIsModeMenuOpen(false);

    setMessages((current) => [
      ...current,
      { id: crypto.randomUUID(), role: "user", text: question.trim(), timestamp: new Date() }
    ]);
    setInput("");
    setError(null);
    setLastFailedQuestion(null);
    setIsSending(true);

    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    try {
      // track frequency before sending so pills update even on error
      const freq = loadFrequency(actor.email ?? "", activeMode);
      const key = question.trim();
      freq[key] = (freq[key] ?? 0) + 1;
      saveFrequency(actor.email ?? "", activeMode, freq);
      setTopPrompts(getTopPrompts(actor.email ?? "", QUICK_PROMPT_COUNT, activeMode));

      const response = await sendChatMessage(token, question.trim(), activeMode);
      setMessages((current) => [...current, toAssistantMessage(response)]);
    } catch (sendError) {
      if (sendError instanceof SessionExpiredError) {
        onSessionExpired();
        return;
      }
      setLastFailedQuestion(question.trim());
      setError(sendError instanceof Error ? sendError.message : "Request failed. Please try again.");
    } finally {
      setIsSending(false);
    }
  }

  async function handleSend(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await sendMessage(input);
  }

  async function handleCopy(id: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // clipboard permission denied — silently ignore
    }
  }

  function handleModeChange(nextMode: ChatMode): void {
    setChatMode(nextMode);
    setIsModeMenuOpen(false);
  }

  const userInitial = actor.email?.[0]?.toUpperCase() ?? "U";
  const roleLabel = actor.roles.length ? actor.roles.join(" · ") : "viewer";
  const hasConversation = messages.length > 1;
  const modeDetails = MODE_DETAILS[chatMode];
  const welcomePrompts = getDefaultPrompts(chatMode).slice(0, QUICK_PROMPT_COUNT);
  const modeSummary =
    chatMode === "analytics"
      ? "Live fleet data analytics."
      : "Knowledge mode without live data.";  

  return (
    <section className="panel chat-panel">
      <div className="chat-header">
        <div className="chat-header-info">
          <p className="eyebrow">{modeDetails.eyebrow}</p>
          <div className="chat-title-row">
            <h2>{modeDetails.title}</h2>
            <span className={`chat-header-pill ${chatMode === "general" ? "chat-header-pill--general" : ""}`}>
              {chatMode === "analytics" ? "Analytics" : "General"}
            </span>
          </div>
          <p className="chat-subtitle">{modeSummary}</p>
        </div>
        <div className="chat-header-actions">
          <div className="actor-badge">
            <span className="actor-initial">{userInitial}</span>
            <div className="actor-details">
              <span className="actor-email">{actor.email}</span>
              <span className="actor-role">{roleLabel}</span>
            </div>
          </div>
          {hasConversation ? (
            <button
              className="clear-button"
              type="button"
              title="Start a new chat"
              onClick={handleClearConversation}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14H6L5 6" />
                <path d="M10 11v6M14 11v6" />
              </svg>
              New chat
            </button>
          ) : null}
        </div>
      </div>

      {hasConversation ? (
        <div className="starter-section">
          <span className="starter-label">
            {topPrompts.fromHistory ? modeDetails.starterHistoryLabel : modeDetails.starterDefaultLabel}
          </span>
          <div className="starter-pills">
            {topPrompts.prompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={isSending}
                onClick={() => sendMessage(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="message-list">
        {messages.map((message) => {
          if (message.id === WELCOME_ID) {
            if (hasConversation) {
              return null;
            }

            return (
              <WelcomeCard
                key={message.id}
                mode={chatMode}
                prompts={welcomePrompts}
                isSending={isSending}
                onPromptClick={sendMessage}
              />
            );
          }
          return (
          <article
            key={message.id}
            className={[
              "message",
              message.role,
              message.messageType === "clarification" ? "message-clarification" : "",
              message.messageType === "unsupported" ? "message-unsupported" : ""
            ].filter(Boolean).join(" ")}
          >
            <div className="message-meta-row">
              <div className="message-meta-left">
                <span className="message-time">{formatTime(message.timestamp)}</span>
                {message.operation && OPERATION_LABELS[message.operation] ? (
                  <span className="op-badge">{OPERATION_LABELS[message.operation]}</span>
                ) : null}
                {message.messageType === "clarification" ? (
                  <span className="type-badge type-badge--clarification">Clarification needed</span>
                ) : null}
                {message.messageType === "unsupported" ? (
                  <span className="type-badge type-badge--unsupported">Unsupported</span>
                ) : null}
              </div>
              {message.role === "assistant" ? (
                <button
                  className="copy-button"
                  type="button"
                  aria-label="Copy message"
                  onClick={() => handleCopy(message.id, message.text)}
                >
                  {copiedId === message.id ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  )}
                </button>
              ) : null}
            </div>

            <p className="message-body">{message.text}</p>

            {message.interpretation ? (
              <p className="message-interpretation">{message.interpretation}</p>
            ) : null}

            {message.appliedFilters?.length ? (
              <div className="filter-badges">
                {message.appliedFilters.map((f, i) => (
                  <span key={i} className="filter-badge">
                    {f.field} {f.operator} {String(f.value)}
                  </span>
                ))}
              </div>
            ) : null}

            {message.meta ? <small>{message.meta}</small> : null}

            {message.insights?.length ? (
              <div className="insight-list">
                {message.insights.map((insight) => (
                  <p key={`${message.id}-${insight}`}>{insight}</p>
                ))}
              </div>
            ) : null}

            {message.rows?.length && message.rowColumns?.length ? (
              <div className="table-preview">
                {message.rows.length > CSV_DOWNLOAD_THRESHOLD ? (
                  // Large result — show only the download button, no table rendered
                  <div className="table-toolbar">
                    <span className="table-row-count">{message.rows.length} rows</span>
                    <button
                      className="csv-download-button"
                      type="button"
                      onClick={() =>
                        downloadCsv(
                          message.rowColumns!,
                          message.rows!,
                          `analytics-${message.operation ?? "result"}-${Date.now()}.csv`
                        )
                      }
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                      Download CSV
                    </button>
                  </div>
                ) : (
                  // Small result — show row count + full table
                  <>
                    <div className="table-toolbar">
                      <span className="table-row-count">{message.rows.length} rows</span>
                    </div>
                <table>
                  <thead>
                    <tr>
                      {message.rowColumns.map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {message.rows.map((row, i) => (
                      <tr key={i}>
                        {message.rowColumns!.map((col) => (
                          <td key={col}>{String(row[col] ?? "")}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                  </>
                )}
              </div>
            ) : null}

            {message.role === "assistant" && message.followUpSuggestions?.length ? (
              <div className="followup-chips">
                {message.followUpSuggestions.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="followup-chip"
                    disabled={isSending}
                    onClick={() => sendMessage(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            ) : null}
          </article>
          );
        })}

        {isSending ? (
          <article className="message assistant typing-indicator">
            <span /><span /><span />
          </article>
        ) : null}

        <div ref={listEndRef} />
      </div>

      {error ? (
        <div className="chat-error-bar">
          <p className="error-text">{error}</p>
          {lastFailedQuestion ? (
            <button
              className="retry-button"
              type="button"
              onClick={() => sendMessage(lastFailedQuestion)}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}

      <form className="chat-form" onSubmit={handleSend}>
        <div className="chat-composer-topbar">
          <div className="chat-mode-dropdown" ref={modeMenuRef}>
            <button
              type="button"
              className={`chat-mode-trigger ${isModeMenuOpen ? "chat-mode-trigger--open" : ""}`}
              onClick={() => setIsModeMenuOpen((current) => !current)}
              disabled={isSending}
              aria-haspopup="menu"
              aria-expanded={isModeMenuOpen}
              aria-label="Chat mode"
            >
              <span>{chatMode === "analytics" ? "Analytics" : "General"}</span>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="3 6 8 11 13 6" />
              </svg>
            </button>
            {isModeMenuOpen ? (
              <div className="chat-mode-menu" role="menu" aria-label="Chat mode options">
                <button
                  type="button"
                  className={`chat-mode-option ${chatMode === "analytics" ? "active" : ""}`}
                  role="menuitemradio"
                  aria-checked={chatMode === "analytics"}
                  onClick={() => handleModeChange("analytics")}
                >
                  <strong>Analytics</strong>
                  <span>Live fleet data answers</span>
                </button>
                <button
                  type="button"
                  className={`chat-mode-option ${chatMode === "general" ? "active" : ""}`}
                  role="menuitemradio"
                  aria-checked={chatMode === "general"}
                  onClick={() => handleModeChange("general")}
                >
                  <strong>General</strong>
                  <span>AI knowledge mode</span>
                </button>
              </div>
            ) : null}
          </div>
          <span className={`chat-mode-status ${chatMode === "general" ? "chat-mode-status--general" : ""}`}>
            {chatMode === "analytics" ? "Live fleet data" : "AI knowledge mode"}
          </span>
        </div>
        <div className="chat-input-row">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              autoResizeTextarea();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={modeDetails.placeholder}
            rows={1}
          />
          <button className="send-button" disabled={isSending || !input.trim()} type="submit" aria-label="Send">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </div>
        <p className="chat-hint muted">{modeDetails.inputHint}</p>
      </form>
    </section>
  );
}

function toAssistantMessage(response: ChatResponse): ChatMessage {
  const warningText = response.data?.warnings?.length
    ? `⚠ ${response.data.warnings.filter((w) => !w.startsWith("NO_RESULTS")).join(" ")}`
    : undefined;
  const dashboardHint =
    response.data?.dashboardHint && response.data.dashboardHint !== "."
      ? response.data.dashboardHint
      : undefined;
  const metaParts = [warningText, dashboardHint].filter(Boolean);

  const rawRows = response.data?.rows;
  const rawColumns = response.data?.columns;
  const showTable = !!(rawRows?.length && rawColumns?.length);

  // Only show meaningful query filters (hide internal define/explain term filters)
  const appliedFilters = response.data?.appliedFilters?.filter(
    (f) => f.field !== "term"
  );

  return {
    id: response.traceId,
    role: "assistant",
    messageType: response.messageType,
    timestamp: new Date(),
    text: response.assistantMessage,
    meta: metaParts.length ? metaParts.join(" · ") : undefined,
    insights: response.data?.insights,
    rows: showTable ? rawRows : undefined,
    rowColumns: showTable ? rawColumns : undefined,
    operation: response.data?.operation,
    traceId: response.traceId,
    appliedFilters: appliedFilters?.length ? appliedFilters : undefined,
    interpretation: response.interpretation ?? undefined,
    followUpSuggestions: response.followUpSuggestions?.length ? response.followUpSuggestions : undefined,
    generatedSql: response.generatedSql,
    sqlDescription: response.sqlDescription,
    retryCount: response.retryCount,
    corrected: response.corrected,
  };
}
