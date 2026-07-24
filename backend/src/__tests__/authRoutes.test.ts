import express from "express";
import request from "supertest";
import type { ActorContext } from "../types/auth";

const mockRegisterUser = jest.fn();
const mockLoginUser = jest.fn();
const mockRevokeSession = jest.fn();
const mockSignAccessToken = jest.fn();

const mockActor: ActorContext = {
  userId: "user-1",
  tenantId: "tenant-1",
  roles: ["manager"],
  sessionId: "session-1",
  email: "user@example.com"
};

jest.mock("../auth/authService", () => ({
  registerUser: (...args: unknown[]) => mockRegisterUser(...args),
  loginUser: (...args: unknown[]) => mockLoginUser(...args),
  revokeSession: (...args: unknown[]) => mockRevokeSession(...args)
}));

jest.mock("../auth/token", () => ({
  signAccessToken: (...args: unknown[]) => mockSignAccessToken(...args)
}));

jest.mock("../app/middleware/authenticate", () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.actor = mockActor;
    next();
  }
}));

import { authRouter } from "../app/routes/auth";
import { errorHandler } from "../app/middleware/errorHandler";
import { attachTraceId } from "../app/middleware/requestContext";

function buildTestApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(attachTraceId);
  app.use("/auth", authRouter);
  app.use(errorHandler);
  return app;
}

describe("auth routes", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("registers a new account and returns an access token", async () => {
    mockRegisterUser.mockResolvedValue(mockActor);
    mockSignAccessToken.mockReturnValue("signed-register-token");

    const response = await request(buildTestApp())
      .post("/auth/register")
      .send({
        fullName: "New User",
        email: "new.user@example.com",
        password: "Password@123",
        role: "service"
      });

    expect(response.status).toBe(201);
    expect(mockRegisterUser).toHaveBeenCalledWith(
      {
        fullName: "New User",
        email: "new.user@example.com",
        password: "Password@123",
        role: "service"
      },
      undefined,
      expect.any(String)
    );
    expect(response.body.accessToken).toBe("signed-register-token");
  });

  test("logs in with email, role, and password", async () => {
    mockLoginUser.mockResolvedValue(mockActor);
    mockSignAccessToken.mockReturnValue("signed-login-token");

    const response = await request(buildTestApp())
      .post("/auth/login")
      .send({
        email: "user@example.com",
        role: "manager",
        password: "Password@123"
      });

    expect(response.status).toBe(200);
    expect(mockLoginUser).toHaveBeenCalledWith(
      {
        email: "user@example.com",
        role: "manager",
        password: "Password@123"
      },
      undefined,
      expect.any(String)
    );
    expect(response.body.accessToken).toBe("signed-login-token");
  });
});