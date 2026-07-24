import { randomUUID } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { withTransaction, mysqlPool } from "../db/mysql";
import { hashPassword, verifyPassword } from "./password";
import type { ActorContext, RoleName } from "../types/auth";

const publicRoleNames = ["manager", "service", "inspection"] as const;
const loginRoleNames = ["manager", "service", "inspection", "platform_admin"] as const;

const registerSchema = z.object({
  fullName: z.string().min(2).max(150),
  email: z.email(),
  role: z.enum(publicRoleNames),
  password: z.string().min(8).max(72)
});

const loginSchema = z.object({
  email: z.email(),
  role: z.enum(loginRoleNames),
  password: z.string().min(8).max(72)
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

interface MembershipRow extends RowDataPacket {
  userId: string;
  email: string;
  fullName: string;
  passwordHash: string | null;
  tenantId: string;
  tenantName: string;
  roles: string | null;
}

function slugifyTenantName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function buildWorkspaceName(fullName: string, email: string): string {
  const trimmedName = fullName.trim();
  const fallbackName = email.split("@")[0]?.trim() || "User";
  const baseName = (trimmedName || fallbackName).slice(0, 106).trim() || "User";

  return `${baseName} Workspace`.slice(0, 120);
}

async function writeAuditLog(
  connection: PoolConnection,
  eventType: string,
  eventMessage: string,
  userId?: string,
  tenantId?: string,
  userAgent?: string,
  ipAddress?: string
): Promise<void> {
  await connection.execute(
    `
      INSERT INTO auth_audit_logs (user_id, tenant_id, event_type, event_message, user_agent, ip_address)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    [userId ?? null, tenantId ?? null, eventType, eventMessage, userAgent ?? null, ipAddress ?? null]
  );
}

async function createSession(
  connection: PoolConnection,
  actor: Omit<ActorContext, "sessionId">,
  userAgent?: string,
  ipAddress?: string
): Promise<ActorContext> {
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);

  await connection.execute(
    `
      INSERT INTO sessions (id, user_id, tenant_id, expires_at, user_agent, ip_address)
      VALUES (?, ?, ?, ?, ?, ?)
    `,
    [sessionId, actor.userId, actor.tenantId, expiresAt, userAgent ?? null, ipAddress ?? null]
  );

  return {
    ...actor,
    sessionId
  };
}

export async function registerUser(input: RegisterInput, userAgent?: string, ipAddress?: string): Promise<ActorContext> {
  const values = registerSchema.parse(input);

  return withTransaction(async (connection) => {
    const [existingUsers] = await connection.query<RowDataPacket[]>("SELECT id FROM users WHERE email = ? LIMIT 1", [values.email]);

    if (existingUsers.length > 0) {
      throw new Error("A user with this email already exists.");
    }

    const tenantId = randomUUID();
    const userId = randomUUID();
    const tenantName = buildWorkspaceName(values.fullName, values.email);
    const tenantSlug = `${slugifyTenantName(tenantName)}-${tenantId.slice(0, 8)}`;
    const passwordHash = await hashPassword(values.password);

    await connection.execute(
      "INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)",
      [tenantId, tenantName, tenantSlug]
    );
    await connection.execute(
      "INSERT INTO users (id, email, full_name, password_hash, is_active, is_verified) VALUES (?, ?, ?, ?, 1, 1)",
      [userId, values.email, values.fullName.trim(), passwordHash]
    );
    await connection.execute(
      "INSERT INTO user_tenants (user_id, tenant_id, is_default) VALUES (?, ?, 1)",
      [userId, tenantId]
    );
    await connection.execute(
      `
        INSERT INTO user_roles (user_id, tenant_id, role_id)
        SELECT ?, ?, id FROM roles WHERE name = ?
      `,
      [userId, tenantId, values.role]
    );

    await writeAuditLog(connection, "user_registered", `Self-service account created with role ${values.role}`, userId, tenantId, userAgent, ipAddress);

    return createSession(
      connection,
      {
        userId,
        tenantId,
        roles: [values.role],
        email: values.email
      },
      userAgent,
      ipAddress
    );
  });
}

export async function loginUser(input: LoginInput, userAgent?: string, ipAddress?: string): Promise<ActorContext> {
  const values = loginSchema.parse(input);

  return withTransaction(async (connection) => {
    const [rows] = await connection.query<MembershipRow[]>(
      `
        SELECT
          u.id AS userId,
          u.email AS email,
          u.full_name AS fullName,
          u.password_hash AS passwordHash,
          t.id AS tenantId,
          t.name AS tenantName,
          GROUP_CONCAT(r.name ORDER BY r.name SEPARATOR ',') AS roles
        FROM users u
        JOIN user_tenants ut ON ut.user_id = u.id AND ut.is_default = 1
        JOIN tenants t ON t.id = ut.tenant_id
        LEFT JOIN user_roles ur ON ur.user_id = ut.user_id AND ur.tenant_id = ut.tenant_id
        LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.email = ? AND u.is_active = 1
        GROUP BY u.id, u.email, u.full_name, u.password_hash, t.id, t.name
        LIMIT 1
      `,
      [values.email]
    );

    if (rows.length === 0) {
      throw new Error("Invalid email or password.");
    }

    const row = rows[0];
    if (!row.passwordHash) {
      await writeAuditLog(connection, "login_failed", "Password login attempted for account without a stored password", row.userId, row.tenantId, userAgent, ipAddress);
      throw new Error("Invalid email or password.");
    }

    const isValid = await verifyPassword(values.password, row.passwordHash);

    if (!isValid) {
      await writeAuditLog(connection, "login_failed", "Invalid password", row.userId, row.tenantId, userAgent, ipAddress);
      throw new Error("Invalid email or password.");
    }

    const roles = (row.roles?.split(",").filter(Boolean) ?? ["service"]) as RoleName[];

    if (!roles.includes(values.role)) {
      await writeAuditLog(connection, "login_failed", `User attempted login with unassigned role ${values.role}`, row.userId, row.tenantId, userAgent, ipAddress);
      throw new Error("Invalid email, role, or password.");
    }

    await writeAuditLog(connection, "login_succeeded", "User authenticated", row.userId, row.tenantId, userAgent, ipAddress);

    return createSession(
      connection,
      {
        userId: row.userId,
        tenantId: row.tenantId,
        roles,
        email: row.email
      },
      userAgent,
      ipAddress
    );
  });
}

export async function revokeSession(sessionId: string): Promise<void> {
  await mysqlPool.execute(
    "UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL",
    [sessionId]
  );
}

export async function getActorBySession(sessionId: string): Promise<ActorContext | null> {
  const [rows] = await mysqlPool.query<(RowDataPacket & {
    userId: string;
    tenantId: string;
    email: string;
    roles: string | null;
    revokedAt: Date | null;
    expiresAt: Date;
  })[]>(
    `
      SELECT
        s.id AS sessionId,
        s.user_id AS userId,
        s.tenant_id AS tenantId,
        s.revoked_at AS revokedAt,
        s.expires_at AS expiresAt,
        u.email AS email,
        GROUP_CONCAT(r.name ORDER BY r.name SEPARATOR ',') AS roles
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN user_roles ur ON ur.user_id = s.user_id AND ur.tenant_id = s.tenant_id
      LEFT JOIN roles r ON r.id = ur.role_id
      WHERE s.id = ?
      GROUP BY s.id, s.user_id, s.tenant_id, s.revoked_at, s.expires_at, u.email
      LIMIT 1
    `,
    [sessionId]
  );

  if (rows.length === 0) {
    return null;
  }

  const row = rows[0];

  if (row.revokedAt || row.expiresAt.getTime() <= Date.now()) {
    return null;
  }

  return {
    userId: row.userId,
    tenantId: row.tenantId,
    email: row.email,
    sessionId,
    roles: (row.roles?.split(",").filter(Boolean) ?? ["service"]) as RoleName[]
  };
}