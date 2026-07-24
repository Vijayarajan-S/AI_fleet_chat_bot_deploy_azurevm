import { shouldApplyTenantFilter } from "../policy/policyEngine";
import type { ActorContext } from "../types/auth";

function buildActor(roles: ActorContext["roles"]): ActorContext {
  return {
    userId: "user-1",
    tenantId: "tenant-1",
    email: "user@example.com",
    sessionId: "session-1",
    roles
  };
}

describe("policy engine", () => {
  test("applies tenant filters for manager-scoped accounts", () => {
    expect(shouldApplyTenantFilter(buildActor(["manager"]))).toBe(true);
    expect(shouldApplyTenantFilter(buildActor(["service"]))).toBe(true);
    expect(shouldApplyTenantFilter(buildActor(["inspection"]))).toBe(true);
  });

  test("skips tenant filters only for platform admins", () => {
    expect(shouldApplyTenantFilter(buildActor(["platform_admin"]))).toBe(false);
  });
});