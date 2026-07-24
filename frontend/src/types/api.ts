export interface Actor {
  userId: string;
  tenantId: string;
  roles: string[];
  sessionId: string;
  email: string;
}

export interface AuthResponse {
  status: "success";
  traceId: string;
  accessToken: string;
  actor: Actor;
}

export type ChatMode = "analytics" | "general";

export type AnalysisOperation = "count" | "list" | "latest" | "details" | "top" | "schema" | "sample" | "aggregate" | "define" | "explain" | "general";

export interface ChatResponse {
  requestId: string;
  traceId: string;
  status: "success";
  messageType: "answer" | "clarification" | "unsupported";
  assistantMessage: string;
  /** One-line summary of how the system interpreted the question */
  interpretation?: string | null;
  /** Follow-up question chips to show below the answer */
  followUpSuggestions?: string[];
  /** The exact SQL query the LLM wrote (only present for sql_ready responses) */
  generatedSql?: string;
  /** One-line description of what the SQL does */
  sqlDescription?: string;
  /** Number of self-correction retries (0 = first attempt succeeded) */
  retryCount?: number;
  /** True if the SQL was auto-corrected after a failure */
  corrected?: boolean;
  data: {
    intent?: string;
    operation?: AnalysisOperation | string;
    subject?: string;
    tableName?: string;
    filters?: Record<string, string>;
    appliedFilters?: Array<{ field: string; operator: string; value: string | number }>;
    columns?: string[];
    rows?: Array<Record<string, unknown>>;
    summary?: Record<string, number | string>;
    insights?: string[];
    dashboardHint?: string;
    warnings: string[];
  } | null;
}