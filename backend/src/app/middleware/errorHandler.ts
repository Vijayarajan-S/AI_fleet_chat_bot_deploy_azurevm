import type { NextFunction, Request, Response } from "express";
import { logger } from "../../observability/logger";

export function errorHandler(error: unknown, request: Request, response: Response, _next: NextFunction): void {
  const message = error instanceof Error ? error.message : "Unexpected error";
  const statusCode = (error as any)?.statusCode ?? 400;

  logger.error({ err: error, traceId: request.traceId, statusCode }, "Request failed");

  // Map well-known error messages to proper HTTP codes.
  // NOTE: "scope" must be checked before the generic "access" keyword because
  // "No data access scope is configured" contains "access" and must NOT be
  // treated as FORBIDDEN (403) — that would incorrectly log the user out.
  const code =
    message.includes("already exists") ? "CONFLICT" :
    message.includes("not found") || message.includes("could not be resolved") ? "NOT_FOUND" :
    message.includes("scope") ? "ACCESS_SCOPE_MISSING" :
    message.includes("access") || message.includes("role") || message.includes("forbidden") ? "FORBIDDEN" :
    message.includes("Invalid email or password") ? "INVALID_CREDENTIALS" :
    message.includes("token") || message.includes("session") ? "UNAUTHENTICATED" :
    "REQUEST_FAILED";

  const httpStatus =
    code === "CONFLICT" ? 409 :
    code === "NOT_FOUND" ? 404 :
    code === "FORBIDDEN" ? 403 :
    code === "INVALID_CREDENTIALS" ? 401 :
    code === "UNAUTHENTICATED" ? 401 :
    code === "ACCESS_SCOPE_MISSING" ? 400 :
    statusCode;

  response.status(httpStatus).json({
    status: "error",
    requestId: request.traceId,
    traceId: request.traceId,
    error: {
      code,
      message,
      retryable: httpStatus >= 500 || httpStatus === 429,
      userAction: code === "ACCESS_SCOPE_MISSING"
        ? "Your account does not have a data access scope configured for this dataset. Contact your administrator."
        : httpStatus === 403
          ? "Use an account with the required role."
          : httpStatus === 401
            ? "Log in again."
            : httpStatus === 404
              ? "Check the requested resource exists."
              : "Review the request and try again."
    }
  });
}