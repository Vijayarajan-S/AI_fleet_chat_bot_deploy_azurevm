import OpenAI from "openai";
import { env, hasAzureOpenAiConfig } from "../config/env";
import { logger } from "../observability/logger";
import type { AnalyticsResult, AnalysisSpec, SchemaTable } from "../types/query";
import type { ConversationMessage } from "../chat/conversationService";
import { buildComposerPrompt, buildGeneralPrompt, buildPlannerCorrectionPrompt, buildPlannerPrompt, buildSchemaContext, type PromptMetadata } from "./promptRegistry";
import { generalAnswerSchema, groundedAnswerSchema, plannerResultSchema } from "./schemas/chat";

let client: OpenAI | null = null;

// Retry on transient Azure OpenAI errors (429 rate-limit, 503 service unavailable).
async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      const isRetryable = err?.status === 429 || err?.status === 503;
      if (!isRetryable || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 500 * attempt; // 500ms, 1000ms
      logger.warn({ err, attempt, delayMs }, "Azure OpenAI transient error — retrying");
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  // TypeScript requires this even though the loop always returns/throws.
  throw new Error("callWithRetry: exhausted attempts");
}

function getAzureBaseUrl(): string {
  const endpoint = env.OPENAI_ENDPOINT?.replace(/\/$/, "") ?? "";
  const deployment = env.OPENAI_MODEL ?? "";
  return `${endpoint}/openai/deployments/${deployment}`;
}

function getClient(): OpenAI {
  if (client) {
    return client;
  }

  if (!hasAzureOpenAiConfig) {
    throw new Error("Azure OpenAI configuration is incomplete.");
  }

  client = new OpenAI({
    apiKey: env.OPENAI_API_KEY,
    baseURL: getAzureBaseUrl(),
    timeout: 30_000, // 30 s — prevents hung requests from blocking the route indefinitely
    defaultQuery: {
      "api-version": env.OPENAI_API_VERSION
    },
    defaultHeaders: {
      "api-key": env.OPENAI_API_KEY ?? ""
    }
  });

  return client;
}

function extractJsonPayload(content: string): string {
  const fencedMatch = content.match(/```json\s*([\s\S]*?)\s*```/i);
  if (fencedMatch?.[1]) {
    return fencedMatch[1];
  }

  return content.trim();
}

function sanitizeEvidenceValue(value: unknown): string | number | boolean | null {
  if (value == null) {
    return null;
  }

  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  const serialized = JSON.stringify(value);
  return serialized ?? String(value);
}

function sanitizeEvidenceRows(rows: Array<Record<string, unknown>> | undefined): Array<Record<string, unknown>> {
  if (!rows?.length) {
    return [];
  }

  // Send up to 50 rows so the LLM has enough data to give meaningful answers.
  // All columns are included (no .slice on entries) so nothing is hidden from the answer.
  return rows.slice(0, 50).map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, sanitizeEvidenceValue(value)])
    )
  );
}

function buildPresentationPolicy(result: AnalyticsResult): Record<string, unknown> {
  const isExplicitList = result.operation === "list";
  const isSqlResult = result.operation === "sql_result";
  const allowSpecificVinReference = result.operation === "details" || isSqlResult;

  return {
    hideIdentifiers: false,
    allowSpecificVinReference: allowSpecificVinReference || isExplicitList,
    guidance: isExplicitList
      ? "The user explicitly requested a list. Present the VIN values from the evidence rows as a numbered or bulleted list in the answer. Also state the total count. Do not redirect to the dashboard instead of listing."
      : isSqlResult
        ? "This is a direct LLM-generated SQL query result. Answer the question directly and analytically. Reference specific VINs, values, counts, or names from the evidence as needed. Do NOT give a generic column description."
        : allowSpecificVinReference
          ? "The user explicitly asked about a specific VIN, so you may refer to that VIN. Keep the answer concise and evidence-based."
          : "Prefer analytical summaries over raw row dumps. Mention labels like DTC codes or ECU names only when they are part of the aggregate evidence."
  };
}

function logPromptInvocation(operation: string, traceId: string | undefined, metadata: PromptMetadata): void {
  logger.info({ traceId, operation, llm: metadata }, "LLM prompt configuration selected");
}

export async function planChatMessageWithAzureOpenAi(
  message: string,
  allowedTables: string[],
  schemaCatalog: SchemaTable[],
  history: ConversationMessage[],
  registryContext?: string,
  traceId?: string
): Promise<ReturnType<typeof plannerResultSchema.parse> | null> {
  if (!hasAzureOpenAiConfig) {
    return null;
  }

  try {
    const schemaContext = buildSchemaContext(schemaCatalog);
    const recentHistory = history.slice(-8);
    const { text: systemPrompt, metadata } = buildPlannerPrompt(schemaContext, registryContext);
    logPromptInvocation("planner", traceId, metadata);

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: systemPrompt },
      ...recentHistory.map((h) => ({ role: h.role, content: h.content })),
      {
        role: "user",
        content: JSON.stringify({ approvedTables: allowedTables, question: message })
      }
    ];

    const completion = await callWithRetry(() =>
      getClient().chat.completions.create({
        model: env.OPENAI_MODEL ?? "gpt-4o",
        messages,
        temperature: 0, // deterministic JSON output from planner — no creativity wanted
        max_tokens: 1000, // SQL queries can be longer than AnalysisSpec JSON
        response_format: { type: "json_object" }
      })
    );

    const usage = completion.usage;
    if (usage) {
      logger.info(
        { traceId, operation: "planner", llm: metadata, promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens },
        "OpenAI token usage"
      );
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      return null;
    }

    return plannerResultSchema.parse(JSON.parse(extractJsonPayload(content)));
  } catch (error: any) {
    if (error?.name === "ZodError") {
      logger.error({ err: error }, "Planner returned unexpected JSON shape — falling back to regex planner");
    } else {
      logger.warn({ err: error, status: error?.status }, "Azure OpenAI planner failed; using fallback planner");
    }
    return null;
  }
}

/**
 * Self-correction: the LLM previously wrote SQL that failed validation or execution.
 * Send the original question + failed SQL + error back so it can fix it.
 * Returns a corrected sql_ready plan, or null if Azure OpenAI is unavailable.
 */
export async function planWithSqlCorrection(
  originalQuestion: string,
  failedSql: string,
  errorMessage: string,
  allowedTables: string[],
  schemaCatalog: SchemaTable[],
  traceId?: string
): Promise<ReturnType<typeof plannerResultSchema.parse> | null> {
  if (!hasAzureOpenAiConfig) return null;

  try {
    const schemaContext = buildSchemaContext(schemaCatalog);
    const { text: correctionPrompt, metadata } = buildPlannerCorrectionPrompt({
      originalQuestion,
      failedSql,
      errorMessage,
      schemaContext,
      allowedTables
    });
    logPromptInvocation("planner_correction", traceId, metadata);

    const completion = await callWithRetry(() =>
      getClient().chat.completions.create({
        model: env.OPENAI_MODEL ?? "gpt-4o",
        messages: [
          { role: "system", content: correctionPrompt },
          { role: "user", content: "Fix the SQL and return the corrected sql_ready JSON." }
        ],
        temperature: 0,
        max_tokens: 1000,
        response_format: { type: "json_object" }
      })
    );

    const content = completion.choices[0]?.message?.content;
    if (!content) return null;

    const parsed = plannerResultSchema.parse(JSON.parse(extractJsonPayload(content)));
    logger.info({ originalQuestion, errorMessage }, "SQL self-correction succeeded");
    return parsed;
  } catch (error: any) {
    logger.warn({ err: error }, "SQL self-correction failed");
    return null;
  }
}

export async function answerGeneralQuestionWithAzureOpenAi(
  question: string,
  history: ConversationMessage[],
  glossaryContext?: string,
  traceId?: string
): Promise<ReturnType<typeof generalAnswerSchema.parse> | null> {
  if (!hasAzureOpenAiConfig) {
    return null;
  }

  try {
    const recentHistory = history.slice(-8);
    const { text: systemPrompt, metadata } = buildGeneralPrompt(glossaryContext);
    logPromptInvocation("general", traceId, metadata);
    const completion = await callWithRetry(() =>
      getClient().chat.completions.create({
        model: env.OPENAI_MODEL ?? "gpt-4o",
        messages: [
          { role: "system", content: systemPrompt },
          ...recentHistory.map((entry) => ({ role: entry.role, content: entry.content })),
          { role: "user", content: question }
        ],
        temperature: 0.4,
        max_tokens: 900,
        response_format: { type: "json_object" }
      })
    );

    const usage = completion.usage;
    if (usage) {
      logger.info(
        { traceId, operation: "general", llm: metadata, promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens },
        "OpenAI token usage"
      );
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      return null;
    }

    return generalAnswerSchema.parse(JSON.parse(extractJsonPayload(content)));
  } catch (error: any) {
    if (error?.name === "ZodError") {
      logger.error({ err: error }, "General mode returned unexpected JSON shape");
    } else {
      logger.warn({ err: error, status: error?.status }, "Azure OpenAI general answer failed");
    }

    return null;
  }
}

export async function composeGroundedAnswerWithAzureOpenAi(
  question: string,
  spec: AnalysisSpec,
  result: AnalyticsResult,
  traceId?: string
): Promise<ReturnType<typeof groundedAnswerSchema.parse> | null> {
  if (!hasAzureOpenAiConfig) {
    return null;
  }

  try {
    const evidencePayload = JSON.stringify({
      question,
      plan: spec,
      result: {
        operation: result.operation,
        subject: result.subject,
        tableName: result.tableName,
        // schema operation needs ALL columns so the LLM can describe every field;
        // other operations cap at 12 to keep the evidence payload compact.
        columns: result.operation === "schema" ? result.columns : result.columns?.slice(0, 12),
        summary: result.summary,
        warnings: result.warnings,
        rows: sanitizeEvidenceRows(result.rows),
        // For investigate operations — structured sections of evidence per table role
        ...(result.investigationSections
          ? { investigationSections: Object.fromEntries(
              Object.entries(result.investigationSections).map(([role, rows]) => [role, sanitizeEvidenceRows(rows)])
            ) }
          : {})
      },
      presentationPolicy: buildPresentationPolicy(result)
    });
    const { text: composerPrompt, metadata } = buildComposerPrompt();
    logPromptInvocation("composer", traceId, metadata);

    const completion = await callWithRetry(() =>
      getClient().chat.completions.create({
        model: env.OPENAI_MODEL ?? "gpt-4o",
        max_tokens: result.operation === "investigate" ? 1600 : result.operation === "sql_result" ? 1200 : 800,
        messages: [
          {
            role: "system",
          content: composerPrompt
        },
          {
            role: "user",
            content: evidencePayload
          }
        ],
        temperature: 0.2,
        response_format: { type: "json_object" }
      })
    );

    const usage = completion.usage;
    if (usage) {
      logger.info(
        { traceId, operation: "composer", llm: metadata, promptTokens: usage.prompt_tokens, completionTokens: usage.completion_tokens },
        "OpenAI token usage"
      );
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      return null;
    }

    return groundedAnswerSchema.parse(JSON.parse(extractJsonPayload(content)));
  } catch (error: any) {
    if (error?.name === "ZodError") {
      logger.error({ err: error }, "Composer returned unexpected JSON shape — falling back to explainer");
    } else {
      logger.warn({ err: error, status: error?.status }, "Azure OpenAI grounded answer composer failed; using fallback explainer");
    }
    return null;
  }
}