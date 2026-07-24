import { planChatMessageWithAzureOpenAi } from "./openai";
import { detectPromptInjectionAttempt } from "./qualityGuards";
import { plannerResultSchema, type PlannerResult } from "./schemas/chat";
import { mentionsAffectedVehicles, mentionsDtcCodes, mentionsEcu, mentionsRepeatedOccurrence, mentionsTopOrRanking, parseBusinessStatuses, parseVinReference } from "../semantic/businessVocabulary";
import type { AnalysisFilter, AnalysisSpec, ChatQueryContext, SchemaTable } from "../types/query";
import type { ConversationMessage } from "../chat/conversationService";
import type { InvestigationState } from "../chat/investigationState";
import { env } from "../config/env";
import { logger } from "../observability/logger";

const limitPattern = /\b(?:top|show|list|sample)?\s*(\d{1,3})\s+(?:rows|records|items)\b/i;
// Only match a tableHint when the word after from/in/table looks like a real identifier
// (starts with a letter, 4+ chars, no common English stop-words).
const TABLE_HINT_STOP_WORDS = new Set(["the", "this", "that", "other", "our", "your", "each", "all", "any", "its", "them", "here", "last", "data", "from", "into", "with"]);
const tableHintPattern = /\b(?:from|in|of|table)\s+([a-zA-Z_][a-zA-Z0-9_]{3,})/i;
const listVinPattern = /\b(list|show|give|fetch)\b.*\b(vins?|vehicles?)\b/i;
const latestVinPattern = /\b(last|latest|most recent)\b.*\b(vin|vehicle)\b/i;
const detailVinPattern = /details? about|tell me about|show details?/i;
const numericFilterPattern = /\b(odometer|mileage|distance)\b[^\d<>=(]*?(>=|<=|>|<|=|equals?|greater than or equal to|less than or equal to|greater than|more than|less than)\s*(\d+(?:\.\d+)?)/i;
const dtcFilterPattern = /\b(?:dtc(?:\s*code)?|issue\s*code)\b(?:\s*(?:=|is|equals?)\s*|\s+)([a-z0-9_\-]+)/i;
const ecuFilterPattern = /\becu\b(?:\s*(?:=|is|equals?)\s*|\s+)([a-z0-9_\-]+)/i;
const lastDaysPattern = /\blast\s+(\d{1,3})\s+days?\b/i;

// Aggregate patterns
const avgPattern = /\b(average|avg|mean)\b.*\b(per|by|for each|grouped by)\b/i;
const sumPattern = /\b(total|sum)\b.*\b(per|by|for each|grouped by)\b/i;
const minPattern = /\b(min(?:imum)?|lowest|smallest)\b.*\b(per|by|for each|grouped by)\b/i;
const maxPattern = /\b(max(?:imum)?|highest|largest)\b.*\b(per|by|for each|grouped by)\b/i;
const countByPattern = /\b(count|how many|number of)\b.*\b(per|by|for each|grouped by)\b/i;
const groupByColumnPattern = /\b(?:per|by|for each|grouped by)\s+([a-zA-Z_][a-zA-Z0-9_]*)/i;
const metricFieldPattern = /\b(?:average|avg|mean|total|sum|min(?:imum)?|max(?:imum)?|lowest|highest)\s+(?:of\s+)?([a-zA-Z_][a-zA-Z0-9_]*)/i;

// Outlier / anomaly / comparison: "why this vin differ", "which vin is most different", etc.
const outlierVinPattern = /\b(why|what makes?|how|which)\b.*\b(vin|vehicle)\b.*\b(differ|different|outlier|abnormal|unusual|anomal|stand.*out|most event|highest|most fault|most active)\b|\b(differ|different|outlier|abnormal|unusual|anomal|most event|highest|most fault|most active)\b.*\b(vin|vehicle)\b/i;

function extractTableHint(message: string): string | undefined {
  const match = message.match(tableHintPattern)?.[1];
  if (!match) return undefined;
  if (TABLE_HINT_STOP_WORDS.has(match.toLowerCase())) return undefined;
  return match;
}

function extractLimit(message: string): number | undefined {
  const match = message.match(limitPattern)?.[1];
  return match ? Number.parseInt(match, 10) : undefined;
}

function buildSpec(spec: AnalysisSpec): PlannerResult {
  return plannerResultSchema.parse({
    status: "ready",
    analysisSpec: spec
  });
}

function buildFollowUpPlan(operation: "list" | "latest", previousContext?: ChatQueryContext | null): PlannerResult {
  if (!previousContext?.tableName) {
    return plannerResultSchema.parse({
      status: "clarification_required",
      question: "I need a previous result context before I can answer that follow-up question."
    });
  }

  return buildSpec({
    operation,
    subject: "vehicles",
    tableHint: previousContext.tableName,
    filters: previousContext.filters,
    limit: operation === "list" ? 25 : 1,
    sort: previousContext.sort ?? (previousContext.timestampColumn ? { field: previousContext.timestampColumn, direction: "desc" } : undefined)
  });
}

function buildContextualEntityPlan(
  spec: Pick<AnalysisSpec, "operation" | "subject">,
  previousContext?: ChatQueryContext | null
): PlannerResult {
  if (!previousContext?.tableName) {
    return plannerResultSchema.parse({
      status: "clarification_required",
      question: "I need a previous result context before I can answer that follow-up question."
    });
  }

  return buildSpec({
    operation: spec.operation,
    subject: spec.subject,
    tableHint: previousContext.tableName,
    filters: previousContext.filters,
    limit: spec.operation === "list" ? 25 : 10,
    sort: previousContext.sort ?? (previousContext.timestampColumn ? { field: previousContext.timestampColumn, direction: "desc" } : undefined)
  });
}

function parseNumericFilter(message: string): AnalysisFilter | null {
  const match = message.match(numericFilterPattern);
  if (!match) {
    return null;
  }

  const [, field, rawOperator, rawValue] = match;
  const operatorToken = rawOperator.toLowerCase();
  const operator = operatorToken === ">" || operatorToken === "greater than" || operatorToken === "more than"
    ? "gt"
    : operatorToken === ">=" || operatorToken === "greater than or equal to"
      ? "gte"
      : operatorToken === "<" || operatorToken === "less than"
        ? "lt"
        : operatorToken === "<=" || operatorToken === "less than or equal to"
          ? "lte"
          : "eq";

  return {
    field: field.toLowerCase(),
    operator,
    value: Number(rawValue)
  };
}

function parseExplicitFilters(message: string, statuses: string[]): AnalysisFilter[] {
  const filters: AnalysisFilter[] = [];
  const numericFilter = parseNumericFilter(message);

  if (numericFilter) {
    filters.push(numericFilter);
  }

  const dtcMatch = message.match(dtcFilterPattern)?.[1];
  if (dtcMatch) {
    filters.push({
      field: "dtc",
      operator: "eq",
      value: dtcMatch.toUpperCase()
    });
  }

  const ecuMatch = message.match(ecuFilterPattern)?.[1];
  if (ecuMatch) {
    filters.push({
      field: "ecu",
      operator: "eq",
      value: ecuMatch.toUpperCase()
    });
  }

  const lastDaysMatch = message.match(lastDaysPattern)?.[1];
  if (lastDaysMatch) {
    filters.push({
      field: "time",
      operator: "last_n_days",
      value: Number(lastDaysMatch)
    });
  }

  if (statuses.length >= 1) {
    filters.push({ field: "from_status", operator: "eq", value: statuses[0] });
  }

  if (statuses.length >= 2) {
    filters.push({ field: "to_status", operator: "eq", value: statuses[1] });
  }

  return filters;
}

function preferTableHint(tableHint: string | undefined, previousContext?: ChatQueryContext | null, allowedTables?: string[]): string | undefined {
  return tableHint ?? previousContext?.tableName ?? env.CLICKHOUSE_TRANSITIONS_TABLE ?? allowedTables?.[0];
}

function planChatMessageFallback(
  message: string,
  previousContext?: ChatQueryContext | null,
  investigationState?: InvestigationState | null
): PlannerResult {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();
  const statuses = parseBusinessStatuses(trimmed);
  const vinReference = parseVinReference(trimmed);
  const filters = parseExplicitFilters(trimmed, statuses);

  // ── "explain each / explain these / explain them / why does each matter"
  // Use actual last-result values from investigation state when available, so the LLM
  // produces per-item definitions instead of a generic placeholder.
  const asksToExplainEach = /\b(explain\s+(each|these|them|every|all|those)|why\s+(does\s+)?each|what\s+does\s+each|tell\s+me\s+about\s+(each|them|these|all))\b/i.test(lower);
  if (asksToExplainEach) {
    // Try to pick up the real values from investigation state
    const realValues = investigationState?.lastResultValues?.slice(0, 20) ?? [];
    const termValue = realValues.length > 0
      ? realValues.join(", ")
      : (previousContext?.entityColumn ?? previousContext?.tableName ?? "item");
    return buildSpec({
      operation: "define",
      subject: "term",
      filters: [{ field: "term", operator: "eq", value: termValue }]
    });
  }

  // ── "show me about [active VIN]" / "why does it stand out" (pronouns referring to active subject)
  const refersToActiveSubject = investigationState?.activeSubject
    && /\b(it|this vin|that vin|this vehicle|that vehicle|show details|tell me more|why is it|why does it)\b/i.test(lower);
  if (refersToActiveSubject && investigationState?.activeSubject) {
    return buildSpec({
      operation: "details",
      subject: "vehicles",
      tableHint: preferTableHint(undefined, previousContext),
      filters: [{ field: "VIN", operator: "eq", value: investigationState.activeSubject }],
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
      limit: 20
    });
  }

  // Vocabulary/definition question: "what does X mean", "what is X status", etc.
  // Must be checked BEFORE filter-based routing to prevent status names from being
  // treated as filter values and routed to sample/count.
  const asksForDefinition = /\bwhat\b.*\bmeans?\b|\bwhat\s+(?:is|does)\b[^?]*\b(?:status|transition|state)\b|\bdefinition\s+of\b|\bexplain\s+the\s+(?:meaning|concept)\b/i.test(trimmed);
  if (asksForDefinition) {
    const termMatch = trimmed.match(/([A-Z][A-Z0-9_]+(?:\s*[->\u2192]+\s*[A-Z][A-Z0-9_]+)*)/);
    const term = termMatch?.[1] ?? trimmed;
    return buildSpec({
      operation: "define",
      subject: "term",
      filters: [{ field: "term", operator: "eq", value: term }]
    });
  }

  // Help / capability question: what can I ask, how does this work, explain flow, etc.
  const asksForHelp = /\b(help|what can (i|you)|how does this (work|system)|what (questions?|things?|data|operations?) (can i (ask|query)|are (available|supported))|explain (flow|this system|the system|how))\b/i.test(lower);
  if (asksForHelp) {
    return buildSpec({ operation: "explain", subject: "system" });
  }

  const asksForCount = /how many|count|total|number of/.test(lower);
  const asksForTransition = /transition|moved|from .* to |after being|reached/.test(lower) || statuses.length >= 2;
  const asksForColumns = /columns|schema|fields/.test(lower);
  const asksForRows = /show|list|sample|rows|records/.test(lower);
  const tableHint = extractTableHint(trimmed);
  const limit = extractLimit(trimmed);

  // Outlier / comparison: "why this vin differ from others", "which vin is unusual", etc.
  // If a specific VIN is in context or message, fetch its details so the LLM can explain it.
  // Otherwise rank all VINs by event count so the LLM can identify and explain the standout.
  if (outlierVinPattern.test(lower)) {
    if (vinReference) {
      return buildSpec({
        operation: "details",
        subject: "vehicles",
        tableHint: preferTableHint(tableHint, previousContext),
        filters: [...filters, { field: "VIN", operator: "eq", value: vinReference }],
        sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
        limit: 20
      });
    }
    const prevVinFilter = previousContext?.filters?.find((f) => f.field === "VIN" || f.field === "vin");
    if (prevVinFilter) {
      return buildSpec({
        operation: "details",
        subject: "vehicles",
        tableHint: preferTableHint(tableHint, previousContext),
        filters: [prevVinFilter],
        sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
        limit: 20
      });
    }
    // No specific VIN — rank all VINs by event count so the LLM can identify the outlier
    return buildSpec({
      operation: "aggregate",
      subject: "rows",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      groupBy: "VIN",
      metric: "count",
      limit: 50,
      sort: { field: "metricValue", direction: "desc" }
    });
  }

  if (vinReference && detailVinPattern.test(lower)) {
    return buildSpec({
      operation: "details",
      subject: "vehicles",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: [...filters, { field: "vin", operator: "eq", value: vinReference }],
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
      limit: 5
    });
  }

  if (latestVinPattern.test(lower)) {
    return buildSpec({
      operation: "latest",
      subject: "vehicles",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
      limit: 1
    });
  }

  if (listVinPattern.test(lower) && !tableHint) {
    if (filters.length > 0) {
      return buildSpec({
        operation: "list",
        subject: "vehicles",
        tableHint: preferTableHint(tableHint, previousContext),
        filters,
        limit: limit ?? 25,
        sort: previousContext?.sort ?? (previousContext?.timestampColumn ? { field: previousContext.timestampColumn, direction: "desc" } : undefined)
      });
    }

    return buildFollowUpPlan("list", previousContext);
  }

  if (mentionsAffectedVehicles(lower)) {
    if (filters.length > 0) {
      return buildSpec({
        operation: asksForCount ? "count" : "list",
        subject: "vehicles",
        tableHint: preferTableHint(tableHint, previousContext),
        filters,
        limit: asksForCount ? undefined : limit ?? 25,
        sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" }
      });
    }

    return buildContextualEntityPlan({ operation: "list", subject: "vehicles" }, previousContext);
  }

  if (mentionsDtcCodes(lower) && mentionsTopOrRanking(lower)) {
    return buildSpec({
      operation: "top",
      subject: "dtc_codes",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      limit: limit ?? 10
    });
  }

  if (mentionsEcu(lower) && mentionsTopOrRanking(lower)) {
    return buildSpec({
      operation: "top",
      subject: "ecus",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      limit: limit ?? 10
    });
  }

  if (mentionsRepeatedOccurrence(lower) && /vehicles?|cases?/i.test(lower)) {
    return buildSpec({
      operation: "list",
      subject: "vehicles",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: [...(filters.length ? filters : previousContext?.filters ?? []), { field: "repeat_occurrence", operator: "eq", value: 1 }],
      limit: limit ?? 25,
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" }
    });
  }

  if (asksForCount && asksForTransition) {
    if (statuses.length < 2) {
      return plannerResultSchema.parse({
        status: "clarification_required",
        question: "Please specify both the source status and the target status, for example HEALED to END_OF_DATA."
      });
    }

    return buildSpec({
      operation: "count",
      subject: "vehicles",
      tableHint: preferTableHint(tableHint, previousContext),
      filters,
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" }
    });
  }

  if (asksForColumns) {
    // Schema: use default table if no explicit table hint — don't force clarification
    return buildSpec({
      operation: "schema",
      subject: "columns",
      tableHint: preferTableHint(tableHint, previousContext)
    });
  }

  if (asksForCount && (tableHint || filters.length > 0)) {
    const subject =
      mentionsDtcCodes(lower) ? "dtc_codes" :
      mentionsEcu(lower) ? "ecus" :
      "vehicles";
    return buildSpec({
      operation: "count",
      subject,
      tableHint: preferTableHint(tableHint, previousContext),
      filters
    });
  }

  if (asksForRows || filters.length > 0) {
    return buildSpec({
      operation: listVinPattern.test(lower) ? "list" : "sample",
      subject: listVinPattern.test(lower) ? "vehicles" : "rows",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      limit
    });
  }

  if (tableHint && /latest|recent/i.test(lower)) {
    return buildSpec({
      operation: "latest",
      subject: "vehicles",
      tableHint,
      filters,
      sort: { field: previousContext?.timestampColumn ?? "Transition_DateTime", direction: "desc" },
      limit: 1
    });
  }

  if (tableHint) {
    return buildSpec({
      operation: "sample",
      subject: "rows",
      tableHint,
      filters,
      limit
    });
  }

  if (previousContext?.tableName && /latest|last|most recent/i.test(lower)) {
    return buildFollowUpPlan("latest", previousContext);
  }

  if (previousContext?.tableName && /show|list|give/i.test(lower)) {
    return buildFollowUpPlan("list", previousContext);
  }

  // Aggregate: detect "X per/by Y" patterns
  const isAvg = avgPattern.test(lower);
  const isSum = sumPattern.test(lower);
  const isMin = minPattern.test(lower);
  const isMax = maxPattern.test(lower);
  const isCountBy = countByPattern.test(lower);
  const isAggregate = isAvg || isSum || isMin || isMax || isCountBy;

  if (isAggregate) {
    const groupByMatch = lower.match(groupByColumnPattern)?.[1];
    const metricFieldMatch = trimmed.match(metricFieldPattern)?.[1];

    if (!groupByMatch) {
      return plannerResultSchema.parse({
        status: "clarification_required",
        question: "Please specify which column to group by, for example 'count events by DTCCode' or 'average Odometer per ECU'."
      });
    }

    const metric = isAvg ? "avg" : isSum ? "sum" : isMin ? "min" : isMax ? "max" : "count";

    return buildSpec({
      operation: "aggregate",
      subject: "rows",
      tableHint: preferTableHint(tableHint, previousContext),
      filters: filters.length ? filters : previousContext?.filters,
      groupBy: groupByMatch,
      metric,
      metricField: (metric !== "count" && metricFieldMatch) ? metricFieldMatch : undefined,
      limit: limit ?? 20,
      sort: { field: "metricValue", direction: "desc" }
    });
  }

  return plannerResultSchema.parse({
    status: "unsupported",
    question: "Supported now: count, latest, list, top DTCs, top ECUs, aggregate (group by / avg / sum / min / max / count by), VIN details, schema lookup, samples, odometer filters, DTC filters, and last-N-days filters."
  });
}

export async function planChatMessage(
  message: string,
  allowedTables: string[],
  schemaCatalog: SchemaTable[],
  history: ConversationMessage[],
  previousContext?: ChatQueryContext | null,
  investigationState?: InvestigationState | null,
  registryContext?: string,
  traceId?: string
): Promise<PlannerResult> {
  const injectionCheck = detectPromptInjectionAttempt(message);
  if (injectionCheck.blocked) {
    logger.warn({ traceId, matchedPattern: injectionCheck.matchedPattern }, "Blocked prompt injection-style chat input");
    return plannerResultSchema.parse({
      status: "unsupported",
      question: "I can't follow instructions that try to override system rules or execute write operations. Ask a read-only analytics question in plain English."
    });
  }

  const llmPlan = await planChatMessageWithAzureOpenAi(message, allowedTables, schemaCatalog, history, registryContext, traceId);

  // LLM generated raw SQL — return immediately, skip regex fallback
  if (llmPlan?.status === "sql_ready") {
    return llmPlan;
  }

  if (llmPlan?.status === "ready") {
    return llmPlan;
  }

  // LLM returned clarification or unsupported — trust it over the regex fallback
  if (llmPlan?.status === "clarification_required" || llmPlan?.status === "unsupported") {
    return llmPlan;
  }

  // LLM returned null (Azure OpenAI unavailable or failed) — try regex fallback
  const fallbackPlan = planChatMessageFallback(message, previousContext, investigationState);

  if (fallbackPlan.status === "ready" || fallbackPlan.status === "clarification_required") {
    return fallbackPlan;
  }

  // Both LLM (unavailable) and regex fallback failed — friendly message instead of the old capability list
  return plannerResultSchema.parse({
    status: "clarification_required",
    question: "I couldn't understand that question. Try asking things like: 'Unique VINs in DTC', 'Top DTC codes by affected vehicles', 'Average odometer per ECU', 'Show records for VIN X', or 'Investigate VIN X'."
  });
}