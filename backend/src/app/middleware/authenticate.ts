import type { NextFunction, Request, Response } from "express";
import { getActorBySession } from "../../auth/authService";
import { verifyAccessToken } from "../../auth/token";

export async function authenticate(request: Request, response: Response, next: NextFunction): Promise<void> {
  const header = request.header("authorization");

  if (!header?.startsWith("Bearer ")) {
    response.status(401).json({
      status: "error",
      requestId: request.traceId,
      traceId: request.traceId,
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
        retryable: false,
        userAction: "Log in and retry the request."
      }
    });
    return;
  }

  try {
    const token = header.slice("Bearer ".length);
    const payload = verifyAccessToken(token);
    const actor = await getActorBySession(payload.sid);

    if (!actor || actor.userId !== payload.sub || actor.tenantId !== payload.tenantId) {
      response.status(401).json({
        status: "error",
        requestId: request.traceId,
        traceId: request.traceId,
        error: {
          code: "SESSION_INVALID",
          message: "The session is invalid or expired.",
          retryable: false,
          userAction: "Log in again."
        }
      });
      return;
    }

    request.actor = actor;
    next();
  } catch {
    response.status(401).json({
      status: "error",
      requestId: request.traceId,
      traceId: request.traceId,
      error: {
        code: "TOKEN_INVALID",
        message: "The access token is invalid.",
        retryable: false,
        userAction: "Log in again."
      }
    });
  }
}