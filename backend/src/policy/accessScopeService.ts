import type { RowDataPacket } from "mysql2/promise";
import { mysqlPool } from "../db/mysql";
import type { ActorContext } from "../types/auth";
import type { DataScopeRule } from "../types/query";

interface DataScopeRow extends RowDataPacket {
  table_name: string;
  scope_type: "vin" | "vin_prefix" | "ecu" | "dtc";
  scope_value: string;
}

export async function loadUserDataScopes(actor: ActorContext, tableName: string): Promise<DataScopeRule[]> {
  if (actor.roles.includes("manager") || actor.roles.includes("platform_admin")) {
    return [];
  }

  const [rows] = await mysqlPool.query<DataScopeRow[]>(
    `
      SELECT table_name, scope_type, scope_value
      FROM user_data_scopes
      WHERE user_id = :userId AND tenant_id = :tenantId AND table_name = :tableName
      ORDER BY id ASC
    `,
    {
      userId: actor.userId,
      tenantId: actor.tenantId,
      tableName
    }
  );

  return rows.map((row) => ({
    tableName: row.table_name,
    scopeType: row.scope_type,
    scopeValue: row.scope_value
  }));
}