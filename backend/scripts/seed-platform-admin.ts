/**
 * One-time bootstrap: create vijayarajan@digitsthra.com and grant platform_admin.
 * Run with:  npx tsx scripts/seed-platform-admin.ts
 */
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { createPool } from "mysql2/promise";
import bcrypt from "bcryptjs";
import * as dotenv from "dotenv";

dotenv.config({ path: path.join(__dirname, "../.env") });

const EMAIL       = "vijayarajan@digitsthra.com";
const FULL_NAME   = "vijayarajan";
const TEMP_PASS   = "Admin@2026!";          // change after first login

async function main(): Promise<void> {
  const pool = createPool({
    host:     process.env.IDENTITY_DB_HOST     ?? "127.0.0.1",
    port:     Number(process.env.IDENTITY_DB_PORT ?? 3306),
    user:     process.env.IDENTITY_DB_USER     ?? "root",
    password: process.env.IDENTITY_DB_PASSWORD ?? "",
    database: process.env.IDENTITY_DB_NAME     ?? "identity_db",
  });

  const conn = await pool.getConnection();
  try {
    // ── 1. Find or create the user ────────────────────────────────────────────
    const [existing] = await conn.query<any[]>(
      "SELECT id FROM users WHERE email = ? LIMIT 1",
      [EMAIL]
    );

    let userId: string;
    let tenantId: string;

    if (existing.length > 0) {
      userId = existing[0].id;
      console.log(`User ${EMAIL} already exists — skipping creation.`);

      const [tenantRow] = await conn.query<any[]>(
        "SELECT tenant_id FROM user_tenants WHERE user_id = ? AND is_default = 1 LIMIT 1",
        [userId]
      );
      if (tenantRow.length === 0) {
        throw new Error("User has no default tenant — cannot promote.");
      }
      tenantId = tenantRow[0].tenant_id;
    } else {
      userId   = randomUUID();
      tenantId = randomUUID();
      const hash = await bcrypt.hash(TEMP_PASS, 12);
      const tenantName = `${FULL_NAME} Workspace`;
      const tenantSlug = `${FULL_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${tenantId.slice(0, 8)}`;

      await conn.beginTransaction();
      try {
        await conn.execute(
          "INSERT INTO tenants (id, name, slug) VALUES (?, ?, ?)",
          [tenantId, tenantName, tenantSlug]
        );
        await conn.execute(
          "INSERT INTO users (id, email, full_name, password_hash, is_active, is_verified) VALUES (?, ?, ?, ?, 1, 1)",
          [userId, EMAIL, FULL_NAME, hash]
        );
        await conn.execute(
          "INSERT INTO user_tenants (user_id, tenant_id, is_default) VALUES (?, ?, 1)",
          [userId, tenantId]
        );
        await conn.commit();
        console.log(`✓ Created new user: ${EMAIL}`);
      } catch (err) {
        await conn.rollback();
        throw err;
      }
    }

    // ── 2. Grant platform_admin role ──────────────────────────────────────────
    await conn.execute(
      `INSERT IGNORE INTO user_roles (user_id, tenant_id, role_id)
       SELECT ?, ?, id FROM roles WHERE name = 'platform_admin'`,
      [userId, tenantId]
    );

    // ── 3. Audit entry ────────────────────────────────────────────────────────
    await conn.execute(
      `INSERT INTO auth_audit_logs (user_id, tenant_id, event_type, event_message)
       VALUES (?, ?, 'role_bootstrap', 'platform_admin granted via seed script')`,
      [userId, tenantId]
    );

    console.log("");
    console.log("════════════════════════════════════════════════════");
    console.log("  Platform admin ready");
    console.log("  Email   :", EMAIL);
    console.log("  Password:", existing.length > 0 ? "(your existing password)" : TEMP_PASS);
    console.log("  Role    : platform_admin");
    console.log("════════════════════════════════════════════════════");
    if (existing.length === 0) {
      console.log("  ⚠  Change the password after your first login.");
    }
    console.log("");
  } finally {
    conn.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err.message ?? err);
  process.exit(1);
});
