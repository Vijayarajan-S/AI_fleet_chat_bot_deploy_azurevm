import type { ActorContext } from "./auth";

declare global {
  namespace Express {
    interface Request {
      actor?: ActorContext;
      traceId?: string;
    }
  }
}

export {};