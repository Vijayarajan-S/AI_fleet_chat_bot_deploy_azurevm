import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { loginUser, registerUser, revokeSession } from "../../auth/authService";
import { signAccessToken } from "../../auth/token";
import { authenticate } from "../middleware/authenticate";

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: "error", error: { code: "RATE_LIMITED", message: "Too many attempts. Please try again in 15 minutes." } }
});

const publicRoleSchema = z.enum(["manager", "service", "inspection"]);
const loginRoleSchema = z.enum(["manager", "service", "inspection", "platform_admin"]);

const registerRequestSchema = z.object({
  fullName: z.string().min(2).max(150),
  email: z.email(),
  role: publicRoleSchema,
  password: z.string().min(8).max(72)
});

const loginRequestSchema = z.object({
  email: z.email(),
  role: loginRoleSchema,
  password: z.string().min(8)
});

export const authRouter = Router();

authRouter.post("/register", async (request, response) => {
  const body = registerRequestSchema.parse(request.body);
  const actor = await registerUser(body, request.header("user-agent"), request.ip);
  const accessToken = signAccessToken(actor);

  response.status(201).json({
    status: "success",
    traceId: request.traceId,
    accessToken,
    actor
  });
});

authRouter.post("/login", loginLimiter, async (request, response) => {
  const body = loginRequestSchema.parse(request.body);
  const actor = await loginUser(body, request.header("user-agent"), request.ip);
  const token = signAccessToken(actor);

  response.json({
    status: "success",
    traceId: request.traceId,
    accessToken: token,
    actor
  });
});

authRouter.post("/logout", authenticate, async (request, response) => {
  await revokeSession(request.actor!.sessionId);

  response.json({
    status: "success",
    traceId: request.traceId,
    message: "Session revoked."
  });
});

authRouter.get("/me", authenticate, async (request, response) => {
  response.json({
    status: "success",
    traceId: request.traceId,
    actor: request.actor
  });
});
