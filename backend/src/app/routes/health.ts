import { Router } from "express";
import { pingAnalyticsDb } from "../../db/clickhouse";
import { pingIdentityDb } from "../../db/mysql";
import { invalidateSchemaCatalogCache, getSchemaCacheStatus } from "../../db/schemaCatalog";
import { env } from "../../config/env";
import { authenticate } from "../middleware/authenticate";
import { metrics } from "../middleware/requestContext";

export const healthRouter = Router();

// Liveness probe — always 200 if the process is running (used by Kubernetes/Azure App Service).
healthRouter.get("/health/live", (_request, response) => {
  response.json({ status: "alive" });
});

// Readiness probe — 200 when all dependencies are up, 503 with degraded info when any are down.
healthRouter.get("/health/ready", async (_request, response) => {
  const checks: Record<string, string> = {};
  let ready = true;

  try {
    await pingIdentityDb();
    checks.identityDb = "up";
  } catch (err) {
    checks.identityDb = "down";
    ready = false;
  }

  try {
    if (env.ANALYTICS_MODE === "clickhouse") {
      await pingAnalyticsDb();
      checks.analyticsDb = "up";
    } else {
      checks.analyticsDb = "stub";
    }
  } catch (err) {
    checks.analyticsDb = "degraded";
    // Analytics degraded is non-fatal — app can still serve auth
  }

  response.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    checks
  });
});

// Full health summary — includes DB status, schema cache info and env mode.
healthRouter.get("/health", async (_request, response) => {
  const checks: Record<string, string> = {};
  let allUp = true;

  try {
    await pingIdentityDb();
    checks.identityDb = "up";
  } catch {
    checks.identityDb = "down";
    allUp = false;
  }

  try {
    if (env.ANALYTICS_MODE === "clickhouse") {
      await pingAnalyticsDb();
      checks.analyticsDb = "up";
    } else {
      checks.analyticsDb = "stub";
    }
  } catch {
    checks.analyticsDb = "degraded";
  }

  response.status(allUp ? 200 : 503).json({
    status: allUp ? "ok" : "degraded",
    services: {
      ...checks,
      analyticsMode: env.ANALYTICS_MODE,
      nodeEnv: env.NODE_ENV
    },
    schemaCache: getSchemaCacheStatus(),
    metrics: {
      requests: metrics.requests,
      errors: metrics.errors,
      policyDenials: metrics.policyDenials,
      chatMessages: metrics.chatMessages,
      avgLatencyMs: metrics.requests > 0 ? Math.round(metrics.totalLatencyMs / metrics.requests) : 0
    }
  });
});

// Force schema cache refresh — useful after a ClickHouse migration/column change.
// Requires authentication so it cannot be called anonymously.
healthRouter.post("/schema/refresh", authenticate, (_request, response) => {
  invalidateSchemaCatalogCache();
  response.json({ status: "ok", message: "Schema cache invalidated. Next query will re-fetch from ClickHouse." });
});

// Runtime metrics snapshot (authenticated, no sensitive data).
healthRouter.get("/health/metrics", authenticate, (_request, response) => {
  response.json({
    status: "ok",
    metrics: {
      ...metrics,
      avgLatencyMs: metrics.requests > 0 ? Math.round(metrics.totalLatencyMs / metrics.requests) : 0
    },
    schemaCache: getSchemaCacheStatus()
  });
});