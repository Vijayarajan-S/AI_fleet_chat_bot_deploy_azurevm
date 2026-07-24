import express from "express";
import request from "supertest";
import type { ActorContext } from "../types/auth";

const mockQuery = jest.fn();
const mockExecute = jest.fn();

const mockActor: ActorContext = {
  userId: "platform-admin-1",
  tenantId: "tenant-1",
  roles: ["platform_admin"],
  sessionId: "session-1",
  email: "admin@example.com"
};

jest.mock("../db/mysql", () => ({
  mysqlPool: {
    query: (...args: unknown[]) => mockQuery(...args),
    execute: (...args: unknown[]) => mockExecute(...args)
  }
}));

jest.mock("../app/middleware/authenticate", () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.actor = mockActor;
    next();
  }
}));

import { adminRouter } from "../app/routes/admin";
import { errorHandler } from "../app/middleware/errorHandler";
import { attachTraceId } from "../app/middleware/requestContext";

function buildTestApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(attachTraceId);
  app.use("/api", adminRouter);
  app.use(errorHandler);
  return app;
}

describe("admin routes", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("lists users with creation and login activity metadata", async () => {
    mockQuery.mockResolvedValueOnce([
      [
        {
          userId: "user-1",
          email: "user@example.com",
          fullName: "User One",
          tenantId: "tenant-1",
          tenantName: "User One Workspace",
          isActive: 1,
          roles: "service,manager",
          createdAt: new Date("2026-04-01T09:15:00.000Z"),
          createdVia: "Self-service account created with role service",
          lastLoginAt: new Date("2026-04-09T18:45:00.000Z"),
          lastLoginIp: "203.0.113.4",
          successfulLoginCount: 3,
          failedLoginCount: 1
        }
      ]
    ]);

    const response = await request(buildTestApp()).get("/api/admin/users");

    expect(response.status).toBe(200);
    expect(response.body.users).toEqual([
      {
        userId: "user-1",
        email: "user@example.com",
        fullName: "User One",
        tenantId: "tenant-1",
        tenantName: "User One Workspace",
        isActive: true,
        roles: ["service", "manager"],
        createdAt: "2026-04-01T09:15:00.000Z",
        createdVia: "Self-service account created with role service",
        lastLoginAt: "2026-04-09T18:45:00.000Z",
        lastLoginIp: "203.0.113.4",
        successfulLoginCount: 3,
        failedLoginCount: 1
      }
    ]);
  });
});