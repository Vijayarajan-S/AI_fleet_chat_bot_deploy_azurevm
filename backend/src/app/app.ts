import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "../config/env";
import { authRouter } from "./routes/auth";
import { adminRouter } from "./routes/admin";
import { chatRouter } from "./routes/chat";
import { healthRouter } from "./routes/health";
import { errorHandler } from "./middleware/errorHandler";
import { attachTraceId, requestLogger, trackMetrics } from "./middleware/requestContext";

export function createApp(): express.Express {
  const app = express();

  app.use(helmet());
  const allowedOrigins = env.FRONTEND_ORIGIN
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(cors({ origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins }));
  app.use(express.json());
  app.use(requestLogger);
  app.use(attachTraceId);
  app.use(trackMetrics);

  app.use(healthRouter);
  app.use("/auth", authRouter);
  app.use("/api/chat", chatRouter);
  app.use("/api", adminRouter);

  app.use(errorHandler);

  return app;
}