/**
 * Admin API — role management and data-scope management.
 * All endpoints require platform_admin role.
 */
import { Router } from "express";
import { z } from "zod";
import type { RowDataPacket, ResultSetHeader } from "mysql2/promise";
import { mysqlPool } from "../../db/mysql";
import { authenticate } from "../middleware/authenticate";
import type { ActorContext } from "../../types/auth";

export const adminRouter = Router();

// ─── Guards ──────────────────────────────────────────────────────────────────

function requirePlatformAdmin(actor: ActorContext): void {
  if (!actor.roles.includes("platform_admin")) {
    throw Object.assign(new Error("This action requires the platform_admin role."), { statusCode: 403 });
  }
}

// ─── Users & Roles ───────────────────────────────────────────────────────────

/** GET /admin/users — list all users across all tenants (platform_admin only). */
adminRouter.get("/admin/users", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const [rows] = await mysqlPool.query<(RowDataPacket & {
    userId: string;
    email: string;
    fullName: string;
    tenantId: string;
    tenantName: string;
    isActive: number;
    roles: string | null;
    createdAt: Date;
    createdVia: string | null;
    lastLoginAt: Date | null;
    lastLoginIp: string | null;
    successfulLoginCount: number;
    failedLoginCount: number;
  })[]>(
    `
      SELECT
        u.id            AS userId,
        u.email         AS email,
        u.full_name     AS fullName,
        u.is_active     AS isActive,
        u.created_at    AS createdAt,
        t.id            AS tenantId,
        t.name          AS tenantName,
        (
          SELECT audit.event_message
          FROM auth_audit_logs audit
          WHERE audit.user_id = u.id
            AND audit.event_type = 'user_registered'
          ORDER BY audit.created_at ASC, audit.id ASC
          LIMIT 1
        ) AS createdVia,
        (
          SELECT audit.created_at
          FROM auth_audit_logs audit
          WHERE audit.user_id = u.id
            AND audit.event_type = 'login_succeeded'
          ORDER BY audit.created_at DESC, audit.id DESC
          LIMIT 1
        ) AS lastLoginAt,
        (
          SELECT audit.ip_address
          FROM auth_audit_logs audit
          WHERE audit.user_id = u.id
            AND audit.event_type = 'login_succeeded'
          ORDER BY audit.created_at DESC, audit.id DESC
          LIMIT 1
        ) AS lastLoginIp,
        (
          SELECT COUNT(*)
          FROM auth_audit_logs audit
          WHERE audit.user_id = u.id
            AND audit.event_type = 'login_succeeded'
        ) AS successfulLoginCount,
        (
          SELECT COUNT(*)
          FROM auth_audit_logs audit
          WHERE audit.user_id = u.id
            AND audit.event_type = 'login_failed'
        ) AS failedLoginCount,
        GROUP_CONCAT(r.name ORDER BY r.name SEPARATOR ',') AS roles
      FROM users u
      JOIN user_tenants ut ON ut.user_id = u.id AND ut.is_default = 1
      JOIN tenants t ON t.id = ut.tenant_id
      LEFT JOIN user_roles ur ON ur.user_id = ut.user_id AND ur.tenant_id = ut.tenant_id
      LEFT JOIN roles r ON r.id = ur.role_id
      GROUP BY u.id, u.email, u.full_name, u.is_active, u.created_at, t.id, t.name
      ORDER BY u.created_at DESC
    `,
    []
  );

  response.json({
    status: "success",
    traceId: request.traceId,
    users: rows.map((r) => ({
      userId: r.userId,
      email: r.email,
      fullName: r.fullName,
      isActive: Boolean(r.isActive),
      tenantId: r.tenantId,
      tenantName: r.tenantName,
      roles: r.roles ? r.roles.split(",") : [],
      createdAt: r.createdAt,
      createdVia: r.createdVia ?? "Account record created",
      lastLoginAt: r.lastLoginAt,
      lastLoginIp: r.lastLoginIp,
      successfulLoginCount: Number(r.successfulLoginCount ?? 0),
      failedLoginCount: Number(r.failedLoginCount ?? 0)
    }))
  });
});

const updateRolesSchema = z.object({
  roles: z.array(z.enum(["manager", "service", "inspection", "platform_admin"])).min(1)
});

/** PUT /admin/users/:userId/roles — replace the role set for a user (platform_admin only). */
adminRouter.put("/admin/users/:userId/roles", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId } = request.params;
  const { roles } = updateRolesSchema.parse(request.body);

  // Verify the target user exists
  const [users] = await mysqlPool.query<RowDataPacket[]>(
    "SELECT id FROM users WHERE id = ?",
    [userId]
  );
  if (users.length === 0) {
    response.status(404).json({ status: "error", error: { code: "USER_NOT_FOUND", message: "User not found." } });
    return;
  }

  // Resolve tenant for this user (default tenant)
  const [tenants] = await mysqlPool.query<(RowDataPacket & { tenantId: string })[]>(
    "SELECT tenant_id AS tenantId FROM user_tenants WHERE user_id = ? AND is_default = 1",
    [userId]
  );
  if (tenants.length === 0) {
    response.status(404).json({ status: "error", error: { code: "TENANT_NOT_FOUND", message: "User has no default tenant." } });
    return;
  }
  const tenantId = tenants[0].tenantId;

  // Resolve role IDs
  const placeholders = roles.map(() => "?").join(",");
  const [roleRows] = await mysqlPool.query<(RowDataPacket & { id: number; name: string })[]>(
    `SELECT id, name FROM roles WHERE name IN (${placeholders})`,
    roles
  );

  // Replace all roles atomically
  const connection = await mysqlPool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      "DELETE FROM user_roles WHERE user_id = ? AND tenant_id = ?",
      [userId, tenantId]
    );
    for (const role of roleRows) {
      await connection.execute(
        "INSERT IGNORE INTO user_roles (user_id, tenant_id, role_id) VALUES (?, ?, ?)",
        [userId, tenantId, role.id]
      );
    }
    await connection.commit();
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }

  response.json({
    status: "success",
    traceId: request.traceId,
    userId,
    roles: roleRows.map((r) => r.name)
  });
});

/** PATCH /admin/users/:userId/active — activate or deactivate a user (platform_admin only). */
adminRouter.patch("/admin/users/:userId/active", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId } = request.params;
  const { isActive } = z.object({ isActive: z.boolean() }).parse(request.body);

  const [result] = await mysqlPool.execute<ResultSetHeader>(
    "UPDATE users SET is_active = ? WHERE id = ?",
    [isActive ? 1 : 0, userId]
  );

  if (result.affectedRows === 0) {
    response.status(404).json({ status: "error", error: { code: "USER_NOT_FOUND", message: "User not found." } });
    return;
  }

  response.json({ status: "success", traceId: request.traceId, userId, isActive });
});

/** DELETE /admin/users/:userId — permanently remove a user and all their data (platform_admin only). */
adminRouter.delete("/admin/users/:userId", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId } = request.params;

  // Prevent self-deletion
  if (userId === actor.userId) {
    response.status(400).json({ status: "error", error: { code: "CANNOT_DELETE_SELF", message: "You cannot delete your own account." } });
    return;
  }

  // Verify the target user exists
  const [userRows] = await mysqlPool.query<RowDataPacket[]>(
    "SELECT id FROM users WHERE id = ?",
    [userId]
  );
  if (userRows.length === 0) {
    response.status(404).json({ status: "error", error: { code: "USER_NOT_FOUND", message: "User not found." } });
    return;
  }

  // Collect tenant IDs owned by this user so we can clean up exclusive tenants
  const [tenantRows] = await mysqlPool.query<(RowDataPacket & { tenantId: string })[]>(
    "SELECT tenant_id AS tenantId FROM user_tenants WHERE user_id = ?",
    [userId]
  );
  const tenantIds = tenantRows.map((r) => r.tenantId);

  const connection = await mysqlPool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Remove roles (FK → user_tenants)
    await connection.execute("DELETE FROM user_roles WHERE user_id = ?", [userId]);

    // 2. Remove data scopes (FK → users)
    await connection.execute("DELETE FROM user_data_scopes WHERE user_id = ?", [userId]);

    // 3. Remove chat query contexts (FK → sessions AND users — must go before sessions)
    await connection.execute("DELETE FROM chat_query_contexts WHERE user_id = ?", [userId]);

    // 4. Revoke all sessions (FK → users)
    await connection.execute("DELETE FROM sessions WHERE user_id = ?", [userId]);

    // 5. Nullify audit log references (no FK constraint — preserve history but detach identity)
    await connection.execute("UPDATE auth_audit_logs SET user_id = NULL WHERE user_id = ?", [userId]);

    // 6. Remove tenant memberships (FK → users AND tenants)
    await connection.execute("DELETE FROM user_tenants WHERE user_id = ?", [userId]);

    // 6. Delete any exclusive tenants (tenants with no remaining members)
    for (const tenantId of tenantIds) {
      const [remaining] = await connection.query<RowDataPacket[]>(
        "SELECT 1 FROM user_tenants WHERE tenant_id = ? LIMIT 1",
        [tenantId]
      );
      if (remaining.length === 0) {
        await connection.execute("DELETE FROM tenants WHERE id = ?", [tenantId]);
      }
    }

    // 7. Delete the user record
    await connection.execute("DELETE FROM users WHERE id = ?", [userId]);

    await connection.commit();
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }

  response.json({ status: "success", traceId: request.traceId, userId, deleted: true });
});

// ─── Data Scopes ─────────────────────────────────────────────────────────────

/** GET /admin/users/:userId/scopes — list data scopes for a user. */
adminRouter.get("/admin/users/:userId/scopes", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId } = request.params;

  const [rows] = await mysqlPool.query<(RowDataPacket & {
    id: number;
    tableName: string;
    scopeType: string;
    scopeValue: string;
    createdAt: Date;
  })[]>(
    `
      SELECT id, table_name AS tableName, scope_type AS scopeType, scope_value AS scopeValue, created_at AS createdAt
      FROM user_data_scopes
      WHERE user_id = ?
      ORDER BY id ASC
    `,
    [userId]
  );

  response.json({ status: "success", traceId: request.traceId, scopes: rows });
});

const addScopeSchema = z.object({
  tableName: z.string().min(1).max(128),
  scopeType: z.enum(["vin", "vin_prefix", "ecu", "dtc"]),
  scopeValue: z.string().min(1).max(255)
});

/** POST /admin/users/:userId/scopes — grant a data scope to a user (platform_admin only). */
adminRouter.post("/admin/users/:userId/scopes", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId } = request.params;
  const body = addScopeSchema.parse(request.body);

  // Verify user exists and resolve their default tenant
  const [users] = await mysqlPool.query<(RowDataPacket & { tenantId: string })[]>(
    `SELECT u.id, ut.tenant_id AS tenantId
     FROM users u
     JOIN user_tenants ut ON ut.user_id = u.id AND ut.is_default = 1
     WHERE u.id = ?`,
    [userId]
  );
  if (users.length === 0) {
    response.status(404).json({ status: "error", error: { code: "USER_NOT_FOUND", message: "User not found." } });
    return;
  }

  const tenantId = users[0].tenantId;

  await mysqlPool.execute(
    `INSERT IGNORE INTO user_data_scopes (user_id, tenant_id, table_name, scope_type, scope_value)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, tenantId, body.tableName, body.scopeType, body.scopeValue]
  );

  response.status(201).json({ status: "success", traceId: request.traceId, ...body });
});

/** DELETE /admin/users/:userId/scopes/:scopeId — remove a data scope. */
adminRouter.delete("/admin/users/:userId/scopes/:scopeId", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const { userId, scopeId } = request.params;
  const numericId = Number(scopeId);

  if (!Number.isInteger(numericId) || numericId <= 0) {
    response.status(400).json({ status: "error", error: { code: "INVALID_SCOPE_ID", message: "Scope ID must be a positive integer." } });
    return;
  }

  const [result] = await mysqlPool.execute<ResultSetHeader>(
    `DELETE FROM user_data_scopes WHERE id = ? AND user_id = ?`,
    [numericId, userId]
  );

  if (result.affectedRows === 0) {
    response.status(404).json({ status: "error", error: { code: "SCOPE_NOT_FOUND", message: "Scope not found or not accessible." } });
    return;
  }

  response.json({ status: "success", traceId: request.traceId, scopeId: numericId, deleted: true });
});

// ─── Audit Log ───────────────────────────────────────────────────────────────

/** GET /admin/audit — recent auth audit log entries (platform_admin only). */
adminRouter.get("/admin/audit", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const limit = Math.min(Number(request.query["limit"] ?? 50), 200);

  const [rows] = await mysqlPool.query<RowDataPacket[]>(
    `SELECT id, user_id AS userId, tenant_id AS tenantId, event_type AS eventType,
            event_message AS eventMessage, ip_address AS ipAddress, created_at AS createdAt
     FROM auth_audit_logs
     ORDER BY id DESC
     LIMIT ${limit}`
  );

  response.json({ status: "success", traceId: request.traceId, entries: rows });
});

// ─── Tenants ──────────────────────────────────────────────────────────────────

/** GET /admin/tenants — list all tenants (platform_admin only). */
adminRouter.get("/admin/tenants", authenticate, async (request, response) => {
  const actor = request.actor!;
  requirePlatformAdmin(actor);

  const [rows] = await mysqlPool.query<RowDataPacket[]>(
     "SELECT id, name, slug, created_at AS createdAt FROM tenants ORDER BY name ASC, created_at ASC"
  );

  response.json({ status: "success", traceId: request.traceId, tenants: rows });
});
