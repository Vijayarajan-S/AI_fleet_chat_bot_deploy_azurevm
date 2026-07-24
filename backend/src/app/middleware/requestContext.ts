import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import pinoHttp from "pino-http";
import { logger } from "../../observability/logger";

// ─── Simple in-memory metrics counters (reset on restart) ───────────────────
interface AppMetrics {
  requests: number;
  errors: number;
  policyDenials: number;
  plannerFallbacks: number;
  llmPlannerCalls: number;
  llmComposerCalls: number;
  totalLatencyMs: number;
  chatMessages: number;
  // Planner quality
  plannerLlmSuccess: number;
  plannerFallbackUsed: number;
  clarificationRequired: number;
  unsupportedQuestions: number;
  composerFailures: number;
  zeroResultAnswers: number;
  plannerLatencyMs: number;
  composerLatencyMs: number;
  executorLatencyMs: number;
  // Semantic layer
  domainClassifications: number;
  lastDomain: string;
  semanticJoinQueries: number;
  joinResolverWarnings: number;
  // Validation
  validationRejections: number;
}

export const metrics: AppMetrics = {
  requests: 0,
  errors: 0,
  policyDenials: 0,
  plannerFallbacks: 0,
  llmPlannerCalls: 0,
  llmComposerCalls: 0,
  totalLatencyMs: 0,
  chatMessages: 0,
  // Planner quality
  plannerLlmSuccess: 0,
  plannerFallbackUsed: 0,
  clarificationRequired: 0,
  unsupportedQuestions: 0,
  composerFailures: 0,
  zeroResultAnswers: 0,
  plannerLatencyMs: 0,
  composerLatencyMs: 0,
  executorLatencyMs: 0,
  // Semantic layer
  domainClassifications: 0,
  lastDomain: "unknown",
  semanticJoinQueries: 0,
  joinResolverWarnings: 0,
  // Validation
  validationRejections: 0,
};

export const requestLogger = pinoHttp({
  logger,
  genReqId(request) {
    return request.headers["x-request-id"]?.toString() ?? randomUUID();
  },
  customSuccessMessage() {
    return "Request completed";
  },
  customErrorMessage() {
    return "Request failed";
  }
});

export function attachTraceId(request: Request, response: Response, next: NextFunction): void {
  const traceId = String(request.id ?? randomUUID());
  request.traceId = traceId;
  response.setHeader("x-trace-id", traceId);
  next();
}

/** Tracks route latency and increments global request counter. */
export function trackMetrics(request: Request, response: Response, next: NextFunction): void {
  const startedAt = Date.now();
  metrics.requests++;

  response.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    metrics.totalLatencyMs += durationMs;
    if (response.statusCode >= 400) {
      metrics.errors++;
    }
    if (response.statusCode === 403) {
      metrics.policyDenials++;
    }
    logger.debug(
      { method: request.method, path: request.path, status: response.statusCode, durationMs },
      "Route completed"
    );
  });
  next();
}