import jwt from "jsonwebtoken";
import { env } from "../config/env";
import type { AccessTokenPayload, ActorContext } from "../types/auth";

export function signAccessToken(actor: ActorContext): string {
  const payload: AccessTokenPayload = {
    sub: actor.userId,
    sid: actor.sessionId,
    tenantId: actor.tenantId,
    email: actor.email,
    roles: actor.roles
  };

  return jwt.sign(payload, env.JWT_SECRET as jwt.Secret, {
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"]
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, env.JWT_SECRET) as AccessTokenPayload;
}