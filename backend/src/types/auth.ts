export type RoleName = "manager" | "service" | "inspection" | "platform_admin";

export type ToolName = "getTransitionCount" | "getSemanticQuery";

export interface ActorContext {
  userId: string;
  tenantId: string;
  roles: RoleName[];
  sessionId: string;
  email: string;
}

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  tenantId: string;
  email: string;
  roles: RoleName[];
}