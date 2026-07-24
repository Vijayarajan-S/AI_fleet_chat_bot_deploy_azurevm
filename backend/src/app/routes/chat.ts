import { Router } from "express";
import { appendConversationMessage, loadConversationHistory } from "../../chat/conversationService";
import { loadChatQueryContext, saveChatQueryContext } from "../../chat/contextService";
import { deriveInvestigationState, loadInvestigationState, saveInvestigationState } from "../../chat/investigationState";
import { getApprovedSchemaCatalog } from "../../db/schemaCatalog";
import { explainFromResult } from "../../llm/explainer";
import { answerGeneralQuestionWithAzureOpenAi, composeGroundedAnswerWithAzureOpenAi, planWithSqlCorrection } from "../../llm/openai";
import { planChatMessage } from "../../llm/planner";
import { enforceGroundedAnswerPolicy } from "../../llm/qualityGuards";
import { chatMessageSchema } from "../../llm/schemas/chat";
import { findRelevantGlossaryEntries, formatGlossaryEntries, lookupMultipleGlossary } from "../../knowledge/glossary";
import { canUseTool, getAllowedTables } from "../../policy/policyEngine";
import { executeAnalysisPlan, executeLlmGeneratedSql, executeVinOverlap } from "../../tools/analyticsExecutor";
import { executeInvestigation } from "../../tools/entityInvestigator";
import { authenticate } from "../middleware/authenticate";
import { metrics } from "../middleware/requestContext";
import { classifyDomain } from "../../semantic/domainRouter";
import { buildRegistryContext } from "../../semantic/tableRegistry";
import type { AnalyticsResult, AnalysisSpec } from "../../types/query";

export const chatRouter = Router();

// ─── Fallback answer builder ───────────────────────────────────────────────────

function buildFallbackAnswer(result: AnalyticsResult): string {
  return explainFromResult(result);
}

function buildGeneralFallbackAnswer(glossaryContext?: string | null): string {
  if (glossaryContext) {
    return [
      "I couldn't reach GPT-4o just now, but I found relevant glossary guidance:",
      glossaryContext
    ].join("\n\n");
  }

  return "I couldn't produce a general answer just now. Try rephrasing the question, or switch to Analytics mode for live data queries.";
}

function findResultColumn(columns: string[] | undefined, ...candidates: string[]): string | undefined {
  if (!columns?.length) {
    return undefined;
  }

  for (const candidate of candidates) {
    const resolved = columns.find((column) => column.toLowerCase() === candidate.toLowerCase());
    if (resolved) {
      return resolved;
    }
  }

  return undefined;
}

function inferEntityColumn(result: AnalyticsResult, spec?: AnalysisSpec): string | undefined {
  if (spec?.operation === "aggregate" && spec.groupBy) {
    return findResultColumn(result.columns, spec.groupBy)
      ?? (typeof result.summary?.groupBy === "string" ? String(result.summary.groupBy) : undefined);
  }

  if (spec?.operation === "top") {
    return result.columns?.[0];
  }

  return findResultColumn(result.columns, "VIN", "vin", "DTCCode", "dtcCode", "ECU", "ecu", "From_Status", "To_Status");
}

function inferTimestampColumn(result: AnalyticsResult): string | undefined {
  return findResultColumn(result.columns, "Transition_DateTime", "DateTime", "event_time", "created_at");
}

function buildAggregateResponse(result: AnalyticsResult, spec: AnalysisSpec): {
  columns?: string[];
  rows?: Array<Record<string, unknown>>;
} {
  const groupByColumn = typeof result.summary?.groupBy === "string"
    ? String(result.summary.groupBy)
    : spec.groupBy;
  const metricAlias = typeof result.summary?.metricAlias === "string"
    ? String(result.summary.metricAlias)
    : typeof result.summary?.metric === "string"
      ? String(result.summary.metric)
      : "metricValue";

  const isDegenerate =
    spec.metric === "uniq" &&
    spec.groupBy != null &&
    spec.metricField != null &&
    spec.groupBy.toLowerCase() === spec.metricField.toLowerCase();

  if (!result.rows || !groupByColumn) {
    return { columns: result.columns, rows: result.rows };
  }

  if (isDegenerate) {
    return {
      columns: [groupByColumn],
      rows: result.rows.map((row) => ({ [groupByColumn]: row[groupByColumn] }))
    };
  }

  return {
    columns: [groupByColumn, metricAlias],
    rows: result.rows.map((row) => ({
      [groupByColumn]: row[groupByColumn],
      [metricAlias]: row.metricValue
    }))
  };
}

// ─── Route ─────────────────────────────────────────────────────────────────────

chatRouter.post("/message", authenticate, async (request, response) => {
  const actor = request.actor!;
  const body = chatMessageSchema.parse(request.body);
  metrics.chatMessages++;

  // 1. Load multi-turn conversation history (replaces single-row previous context)
  const history = await loadConversationHistory(actor.sessionId);

  if (body.mode === "general") {
    const glossaryEntries = findRelevantGlossaryEntries(body.message);
    const glossaryContext = glossaryEntries.length > 0 ? formatGlossaryEntries(glossaryEntries) : null;

    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "user",
      content: body.message
    });

    const generalStart = Date.now();
    const general = await answerGeneralQuestionWithAzureOpenAi(body.message, history, glossaryContext ?? undefined, request.traceId);
    metrics.composerLatencyMs += Date.now() - generalStart;
    if (!general) {
      metrics.composerFailures++;
    }

    const assistantMessage = general?.assistantMessage ?? buildGeneralFallbackAnswer(glossaryContext);

    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "general"
    });

    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: general?.interpretation ?? (glossaryEntries.length > 0
        ? "Answered a general question using glossary-grounded domain knowledge without querying analytics data."
        : "Answered a general GPT-4o question without querying analytics data."),
      followUpSuggestions: general?.followUpSuggestions ?? [],
      data: {
        operation: "general",
        subject: "system",
        tableName: "",
        columns: [],
        rows: undefined,
        summary: { mode: "general", groundedBy: glossaryEntries.length > 0 ? "glossary" : "model" },
        insights: undefined,
        dashboardHint: ".",
        appliedFilters: [],
        warnings: []
      }
    });
    return;
  }

  // 2. Load schema catalog so the planner sees actual column names
  const allowedTables = getAllowedTables(actor);
  const schemaCatalog = await getApprovedSchemaCatalog(allowedTables);

  // 3. Keep legacy context for backward-compatible fallback planner
  const previousContext = await loadChatQueryContext(actor.sessionId);

  // 3b. Load richer investigation state for follow-up resolution
  const investigationState = await loadInvestigationState(actor.sessionId);

  // 3c. Domain routing — classify question before planning so registry context is domain-aware
  const domainClassification = classifyDomain(body.message);
  const registryContext = buildRegistryContext(allowedTables);
  metrics.domainClassifications = (metrics.domainClassifications ?? 0) + 1;
  metrics.lastDomain = domainClassification.primary;

  // 4. Plan: LLM → AnalysisSpec, with deterministic fallback
  const plannerStart = Date.now();
  const plan = await planChatMessage(
    body.message,
    allowedTables,
    schemaCatalog,
    history,
    previousContext,
    investigationState,
    registryContext,
    request.traceId
  );
  metrics.plannerLatencyMs += Date.now() - plannerStart;

  // Track whether LLM or fallback planner was used (plan carrying a spec from LLM has no
  // special marker, but the fallback planner is synchronous and very fast; we approximate by
  // checking if Azure config is present and the plan came back as "ready" with very low latency).
  if (plan.status === "ready" || plan.status === "sql_ready") {
    // Both ready and sql_ready mean the LLM planner succeeded
    metrics.plannerLlmSuccess++;
  } else if (plan.status === "clarification_required") {
    metrics.clarificationRequired++;
  } else if (plan.status === "unsupported") {
    metrics.unsupportedQuestions++;
  }

  // Persist user turn to conversation history
  await appendConversationMessage({
    sessionId: actor.sessionId,
    userId: actor.userId,
    tenantId: actor.tenantId,
    role: "user",
    content: body.message
  });

  // ── Non-ready responses ────────────────────────────────────────────────────
  if (plan.status === "unsupported" || plan.status === "clarification_required") {
    const msg = plan.question;
    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: msg
    });

    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: plan.status === "unsupported" ? "unsupported" : "clarification",
      assistantMessage: msg,
      interpretation: null,
      followUpSuggestions: [],
      data: null
    });
    return;
  }

  // 5. Authorise tool access
  if (!canUseTool(actor, "getSemanticQuery")) {
    response.status(403).json({
      status: "error",
      requestId: request.traceId,
      traceId: request.traceId,
      error: {
        code: "TOOL_FORBIDDEN",
        message: "This role cannot access the analytics tool.",
        retryable: false,
        userAction: "Use an authorised account or request access."
      }
    });
    return;
  }

  // 6a. LLM-generated SQL: skip AnalysisSpec executor, run the SQL directly
  if (plan.status === "sql_ready") {
    let activePlan = plan;
    let retryCount = 0;
    let sqlError: string | null = null;
    let sqlResult;

    // ── First attempt ──────────────────────────────────────────────────────
    try {
      const sqlStart = Date.now();
      sqlResult = await executeLlmGeneratedSql(actor, activePlan.sql, (activePlan.params ?? {}) as Record<string, string | number>);
      metrics.executorLatencyMs += Date.now() - sqlStart;
    } catch (firstErr: any) {
      sqlError = firstErr?.message ?? "SQL execution failed";
      request.log.warn({ sql: activePlan.sql, err: sqlError }, "SQL first attempt failed — trying self-correction");

      // ── Self-correction retry ────────────────────────────────────────────
      const corrected = await planWithSqlCorrection(
        body.message,
        activePlan.sql,
        sqlError ?? "unknown error",
        allowedTables,
        schemaCatalog,
        request.traceId
      );

      if (corrected?.status === "sql_ready") {
        retryCount = 1;
        activePlan = corrected;
        try {
          const retryStart = Date.now();
          sqlResult = await executeLlmGeneratedSql(actor, corrected.sql, (corrected.params ?? {}) as Record<string, string | number>);
          metrics.executorLatencyMs += Date.now() - retryStart;
          sqlError = null; // correction succeeded
          request.log.info({ correctedSql: corrected.sql }, "SQL self-correction succeeded");
        } catch (retryErr: any) {
          sqlError = retryErr?.message ?? "SQL correction also failed";
          request.log.error({ sql: corrected.sql, err: sqlError }, "SQL self-correction also failed");
          throw new Error(`Query failed after correction: ${sqlError}`);
        }
      } else {
        throw new Error(`Query failed: ${sqlError}`);
      }
    }

    if (!sqlResult!.warnings.some((w) => w.startsWith("NO_RESULTS"))) {
      // OK
    } else {
      metrics.zeroResultAnswers++;
    }

    // Build a minimal synthetic spec so the grounded answer composer has context
    const syntheticSpec = {
      operation: "sql_result" as const,
      subject: "rows" as const,
      tableHint: sqlResult!.tableName
    };

    const composerStart = Date.now();
    const composed = await composeGroundedAnswerWithAzureOpenAi(
      body.message,
      { ...syntheticSpec, _sqlDescription: activePlan.description } as any,
      { ...sqlResult!, summary: { ...sqlResult!.summary, sqlDescription: activePlan.description } },
      request.traceId
    );
    const safeComposed = enforceGroundedAnswerPolicy(syntheticSpec, sqlResult!, composed);
    metrics.composerLatencyMs += Date.now() - composerStart;
    if (!safeComposed) {
      metrics.composerFailures++;
    }

    const assistantMessage = safeComposed?.assistantMessage ?? buildFallbackAnswer(sqlResult!);
    const insights = safeComposed?.insights?.length ? safeComposed.insights : undefined;

    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "sql_result"
    });

    if (sqlResult!.tableName) {
      await saveChatQueryContext({
        sessionId: actor.sessionId,
        userId: actor.userId,
        tenantId: actor.tenantId,
        tableName: sqlResult!.tableName,
        intent: "sample",
        subject: "rows",
        filters: [],
        entityColumn: inferEntityColumn(sqlResult!),
        timestampColumn: inferTimestampColumn(sqlResult!)
      });
    }

    // Save investigation state so follow-up questions can reference the sql_ready result
    const sqlInvestigationState = deriveInvestigationState(
      actor.sessionId,
      "sql_result",
      sqlResult!.rows,
      [],
      sqlResult!.tableName ?? null,
      inferEntityColumn(sqlResult!)
    );
    await saveInvestigationState(sqlInvestigationState, actor.userId, actor.tenantId).catch(() => {});

    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: safeComposed?.interpretation ?? activePlan.description,
      followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
      // ── Debug fields — visible in frontend SQL panel ─────────────────────
      generatedSql: activePlan.sql,
      sqlDescription: activePlan.description,
      retryCount,
      corrected: retryCount > 0,
      data: {
        operation: "sql_result",
        subject: "rows",
        tableName: sqlResult!.tableName,
        columns: sqlResult!.columns,
        rows: sqlResult!.rows,
        summary: sqlResult!.summary,
        insights,
        dashboardHint: safeComposed?.dashboardHint ?? "Use the dashboard for full record-level details.",
        appliedFilters: [],
        warnings: sqlResult!.warnings
      }
    });
    return;
  }

  // 6. Execute: generic analysis plan → ClickHouse
  const spec = plan.analysisSpec;

  // "define" operation: domain vocabulary question — skip DB, answer from glossary + LLM domain knowledge
  if (spec.operation === "define") {
    const termValue = String(spec.filters?.[0]?.value ?? body.message);

    // Look up curated glossary entries for the requested terms. When found, inject them
    // as evidence rows so the LLM uses the exact managed definitions rather than prompt memory.
    const glossaryEntries = lookupMultipleGlossary(termValue);
    const glossaryText = glossaryEntries.length > 0 ? formatGlossaryEntries(glossaryEntries) : null;

    const defineResult: AnalyticsResult = {
      operation: "define",
      subject: "term",
      tableName: "",
      columns: [],
      rows: glossaryText
        ? [{ term: termValue, glossaryDefinitions: glossaryText }]
        : [{ term: termValue }],
      summary: {},
      warnings: []
    };
    const composed = await composeGroundedAnswerWithAzureOpenAi(body.message, spec, defineResult, request.traceId);
    const safeComposed = enforceGroundedAnswerPolicy(spec, defineResult, composed);
    const assistantMessage = safeComposed?.assistantMessage
      ?? `"${termValue}" is not a term I have a specific definition for in this system.`;
    const insights = safeComposed?.insights?.length ? safeComposed.insights : undefined;
    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "define"
    });
    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: safeComposed?.interpretation ?? null,
      followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
      data: {
        operation: "define",
        subject: "term",
        tableName: "",
        columns: [],
        rows: undefined,
        summary: {},
        insights,
        dashboardHint: ".",
        appliedFilters: spec.filters ?? [],
        warnings: []
      }
    });
    return;
  }

  // "explain" operation: system/help question — skip DB, answer from LLM domain knowledge
  if (spec.operation === "explain") {
    const explainResult: AnalyticsResult = {
      operation: "explain",
      subject: "system",
      tableName: "",
      columns: [],
      rows: [],
      summary: {},
      warnings: []
    };
    const composed = await composeGroundedAnswerWithAzureOpenAi(body.message, spec, explainResult, request.traceId);
    const safeComposed = enforceGroundedAnswerPolicy(spec, explainResult, composed);
    const assistantMessage = safeComposed?.assistantMessage
      ?? "I can answer questions about vehicles, DTC codes, ECUs, status transitions, and odometer data. Try asking: 'How many vehicles are in FAULT status?' or 'Top 10 DTC codes'.";
    const insights = safeComposed?.insights?.length ? safeComposed.insights : undefined;
    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "explain"
    });
    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: safeComposed?.interpretation ?? null,
      followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
      data: {
        operation: "explain",
        subject: "system",
        tableName: "",
        columns: [],
        rows: undefined,
        summary: {},
        insights,
        dashboardHint: ".",
        appliedFilters: [],
        warnings: []
      }
    });
    return;
  }

  // "investigate" operation: holistic multi-table deep-dive on a specific entity (VIN/model)
  if (spec.operation === "investigate") {
    const investigationStart = Date.now();
    const investigationResult = await executeInvestigation(actor, spec);
    metrics.executorLatencyMs += Date.now() - investigationStart;

    const composerStart = Date.now();
    const composed = await composeGroundedAnswerWithAzureOpenAi(body.message, spec, investigationResult, request.traceId);
    const safeComposed = enforceGroundedAnswerPolicy(spec, investigationResult, composed);
    metrics.composerLatencyMs += Date.now() - composerStart;

    const assistantMessage = safeComposed?.assistantMessage
      ?? `Investigation complete for ${spec.entityType?.toUpperCase() ?? "entity"} '${spec.entityValue}'. Found data across ${Object.keys(investigationResult.investigationSections ?? {}).length} section(s).`;
    const insights = safeComposed?.insights?.length ? safeComposed.insights : undefined;

    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "investigate"
    });

    // Persist investigation state so follow-ups can reference this entity
    const newState = deriveInvestigationState(
      actor.sessionId,
      "investigate",
      undefined,
      spec.filters ?? [],
      spec.investigationFamily ?? null,
      undefined
    );
    if (spec.entityValue) {
      newState.activeSubject = spec.entityValue;
    }
    await saveInvestigationState(newState, actor.userId, actor.tenantId).catch(() => {});

    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: safeComposed?.interpretation ?? null,
      followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
      data: {
        operation: "investigate",
        subject: spec.subject,
        tableName: spec.investigationFamily ?? "",
        columns: [],
        rows: undefined,
        summary: investigationResult.summary,
        insights,
        dashboardHint: safeComposed?.dashboardHint ?? "Use the dashboard for full record-level details.",
        appliedFilters: spec.filters ?? [],
        warnings: investigationResult.warnings,
        investigationSections: investigationResult.investigationSections
      }
    });
    return;
  }

  // "vin_overlap" operation: find VINs common to DTC fault data and signal telemetry data
  if (spec.operation === "vin_overlap") {
    const overlapResult = await executeVinOverlap(actor);
    const composed = await composeGroundedAnswerWithAzureOpenAi(body.message, spec, overlapResult, request.traceId);
    const safeComposed = enforceGroundedAnswerPolicy(spec, overlapResult, composed);
    const assistantMessage = safeComposed?.assistantMessage
      ?? `Found ${overlapResult.summary?.sharedVins ?? 0} VINs shared between the DTC and signal telemetry datasets (${overlapResult.summary?.totalDtcVins ?? 0} DTC VINs, ${overlapResult.summary?.totalSignalVins ?? 0} signal VINs).`;

    await appendConversationMessage({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      role: "assistant",
      content: assistantMessage,
      analysisOp: "vin_overlap"
    });

    response.json({
      requestId: request.traceId,
      traceId: request.traceId,
      status: "success",
      messageType: "answer",
      assistantMessage,
      interpretation: safeComposed?.interpretation ?? null,
      followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
      data: {
        operation: "vin_overlap",
        subject: "vehicles",
        columns: overlapResult.columns,
        rows: overlapResult.rows,
        summary: overlapResult.summary,
        insights: safeComposed?.insights,
        dashboardHint: safeComposed?.dashboardHint ?? ".",
        appliedFilters: [],
        warnings: overlapResult.warnings
      }
    });
    return;
  }

  const executorStart = Date.now();
  const queryResult = await executeAnalysisPlan(actor, spec);
  metrics.executorLatencyMs += Date.now() - executorStart;

  // Inject an explicit warning when the query matched zero rows so the LLM
  // never fabricates data — it will see "NO_RESULTS" and respond accordingly.
  const hasRows = (queryResult.rows?.length ?? 0) > 0;
  const hasSummaryData = queryResult.summary && Object.values(queryResult.summary).some((v) => Number(v) > 0);
  if (!hasRows && !hasSummaryData && spec.operation !== "schema") {
    queryResult.warnings = [...(queryResult.warnings ?? []), "NO_RESULTS: The query returned zero records. Do not guess or invent data."];
    metrics.zeroResultAnswers++;
  }

  // 7. Compose grounded answer from evidence (LLM → readable business answer)
  const composerStart = Date.now();
  const composed = await composeGroundedAnswerWithAzureOpenAi(body.message, spec, queryResult, request.traceId);
  const safeComposed = enforceGroundedAnswerPolicy(spec, queryResult, composed);
  metrics.composerLatencyMs += Date.now() - composerStart;
  if (!safeComposed) {
    metrics.composerFailures++;
  }
  const assistantMessage = safeComposed?.assistantMessage ?? buildFallbackAnswer(queryResult);
  const insights = safeComposed?.insights?.length ? safeComposed.insights : undefined;
  const dashboardHint =
    safeComposed?.dashboardHint ?? "Use the dashboard for full record-level details and drill-down views.";

  // 8. Save conversation turn
  await appendConversationMessage({
    sessionId: actor.sessionId,
    userId: actor.userId,
    tenantId: actor.tenantId,
    role: "assistant",
    content: assistantMessage,
    analysisOp: spec.operation
  });

  // 9. Persist legacy context for backward-compat fallback planner
  if (queryResult.tableName) {
    await saveChatQueryContext({
      sessionId: actor.sessionId,
      userId: actor.userId,
      tenantId: actor.tenantId,
      tableName: queryResult.tableName,
      intent: spec.operation,
      subject: spec.subject,
      filters: spec.filters ?? [],
      sort: spec.sort,
      entityColumn: inferEntityColumn(queryResult, spec),
      timestampColumn: spec.sort?.field ?? inferTimestampColumn(queryResult)
    });
  }

  // 10. Persist investigation state for richer follow-up resolution
  const newInvestigationState = deriveInvestigationState(
    actor.sessionId,
    spec.operation,
    queryResult.rows,
    spec.filters ?? [],
    queryResult.tableName ?? null,
    inferEntityColumn(queryResult, spec)
  );
  await saveInvestigationState(newInvestigationState, actor.userId, actor.tenantId).catch(() => {
    // Non-fatal — don't fail the chat response if state persistence fails
  });

  // Build response rows and columns.
  // schema: convert ["ColName (Type)"] strings → [{Column, Type}] rows for table rendering.
  // aggregate/top/sample/list/details/latest: pass rows through directly.
  let responseRows: Array<Record<string, unknown>> | undefined;
  let responseColumns: string[] | undefined = queryResult.columns;

  if (spec.operation === "schema" && queryResult.columns?.length) {
    responseColumns = ["Column", "Type"];
    responseRows = queryResult.columns.map((col) => {
      const parenIdx = col.lastIndexOf(" (");
      const name = parenIdx >= 0 ? col.slice(0, parenIdx) : col;
      const type = parenIdx >= 0 ? col.slice(parenIdx + 2, -1) : "unknown";
      return { Column: name, Type: type };
    });
  } else if (spec.operation === "aggregate") {
    const aggregateResponse = buildAggregateResponse(queryResult, spec);
    responseColumns = aggregateResponse.columns;
    responseRows = aggregateResponse.rows;
  } else if (
    spec.operation === "details" ||
    spec.operation === "latest" ||
    spec.operation === "list" ||
    spec.operation === "top" ||
    spec.operation === "sample"
  ) {
    responseRows = queryResult.rows;
  }

  // Build a human-readable spec summary so the frontend SQL debug panel has something to show
  // even when the query went through the AnalysisSpec path (no raw LLM SQL).
  const specLines: string[] = [
    `operation : ${spec.operation}`,
    `subject   : ${spec.subject}`,
    `table     : ${queryResult.tableName ?? spec.tableHint ?? "auto-resolved"}`,
  ];
  if (spec.groupBy) specLines.push(`groupBy   : ${spec.groupBy}`);
  if (spec.metric)  specLines.push(`metric    : ${spec.metric}${spec.metricField ? ` of ${spec.metricField}` : ""}`);
  if (spec.limit)   specLines.push(`limit     : ${spec.limit}`);
  if (spec.sort)    specLines.push(`sort      : ${spec.sort.field} ${spec.sort.direction}`);
  if (spec.filters?.length) {
    specLines.push(`filters   :`);
    for (const f of spec.filters) specLines.push(`  ${f.field} ${f.operator} ${f.value}`);
  }

  response.json({
    requestId: request.traceId,
    traceId: request.traceId,
    status: "success",
    messageType: "answer",
    assistantMessage,
    interpretation: safeComposed?.interpretation ?? null,
    followUpSuggestions: safeComposed?.followUpSuggestions ?? [],
    // ── Debug: analysis plan visible in frontend SQL debug panel ──────────
    generatedSql: specLines.join("\n"),
    sqlDescription: `${spec.operation} · ${spec.subject} · via AnalysisSpec`,
    retryCount: 0,
    corrected: false,
    data: {
      operation: spec.operation,
      subject: spec.subject,
      tableName: queryResult.tableName,
      columns: responseColumns,
      rows: responseRows,
      summary: queryResult.summary,
      insights,
      dashboardHint,
      appliedFilters: spec.filters ?? [],
      warnings: queryResult.warnings
    }
  });
});