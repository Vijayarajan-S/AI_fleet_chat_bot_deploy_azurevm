/**
 * Entity Investigator — executes a holistic multi-table investigation for a single entity (VIN/model).
 *
 * Design:
 *  - Reads the investigation profile (family config) to know which tables to query.
 *  - Runs parallel safe queries: no LLM-generated SQL, no string interpolation of user values.
 *  - Merges results into named sections keyed by table role.
 *  - Returns AnalyticsResult with investigationSections populated.
 */

import { env } from "../config/env";
import { queryJsonRowsInDb } from "../db/clickhouse";
import { getMultiTableSchema } from "../db/schemaCatalog";
import { INVESTIGATION_PROFILES } from "../config/investigationProfiles";
import type { InvestigationTableConfig } from "../config/investigationProfiles";
import { assertSafeIdentifier } from "../security/sqlValidator";
import { logger } from "../observability/logger";
import type { ActorContext } from "../types/auth";
import type { AnalysisSpec, AnalyticsResult } from "../types/query";

const MAX_ROWS_PER_TABLE = 100;

/**
 * Build a safe parameterised SELECT for a single investigation table.
 * Returns null if the table has no columns in the schema (indicates table doesn't exist or is empty).
 */
function buildTableQuery(
  tableConfig: InvestigationTableConfig,
  entityValue: string,
  tenantId: string,
  applyTenantFilter: boolean,
  columnNames: string[]
): { query: string; params: Record<string, string | number> } | null {
  if (columnNames.length === 0) return null;

  const { db, table, filterField, limit = MAX_ROWS_PER_TABLE } = tableConfig;
  const fqTable = `${db}.${table}`;

  // Validate all identifiers before embedding in SQL
  try {
    assertSafeIdentifier(db);
    assertSafeIdentifier(table);
    if (filterField) assertSafeIdentifier(filterField);
  } catch {
    logger.warn({ db, table, filterField }, "entityInvestigator: unsafe identifier detected, skipping table");
    return null;
  }

  const conditions: string[] = [];
  const params: Record<string, string | number> = {};

  if (filterField && columnNames.includes(filterField)) {
    conditions.push(`${filterField} = {entityValue:String}`);
    params["entityValue"] = entityValue;
  }

  if (applyTenantFilter && columnNames.includes("tenant_id")) {
    conditions.push("tenant_id = {tenantId:String}");
    params["tenantId"] = tenantId;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const safeLimit = Math.min(limit, MAX_ROWS_PER_TABLE);

  const query = `SELECT * FROM ${fqTable} ${whereClause} LIMIT {limit:UInt32}`;
  params["limit"] = safeLimit;

  return { query, params };
}

export interface InvestigationResult {
  family: string;
  entityType: string;
  entityValue: string;
  sections: Record<string, Array<Record<string, unknown>>>;
  warnings: string[];
}

export async function executeInvestigation(
  actor: ActorContext,
  spec: AnalysisSpec
): Promise<AnalyticsResult> {
  const { investigationFamily, entityType = "vin", entityValue } = spec;

  if (!investigationFamily || !entityValue) {
    return {
      operation: "investigate",
      subject: "vehicles",
      warnings: ["Investigation requires investigationFamily and entityValue. Cannot proceed."],
      investigationSections: {}
    };
  }

  const profile = INVESTIGATION_PROFILES[investigationFamily];
  if (!profile) {
    return {
      operation: "investigate",
      subject: "vehicles",
      warnings: [`Unknown investigation family: '${investigationFamily}'. Supported: ${Object.keys(INVESTIGATION_PROFILES).join(", ")}.`],
      investigationSections: {}
    };
  }

  // Role-based family access control:
  //   manager / platform_admin → all families (dtc + multisignal)
  //   service / inspection     → dtc only
  const familyAccessByRole: Record<string, string[]> = {
    manager:        ["dtc", "multisignal"],
    platform_admin: ["dtc", "multisignal"],
    service:        ["dtc"],
    inspection:     ["dtc"]
  };
  const actorFamilies = new Set(actor.roles.flatMap((role) => familyAccessByRole[role] ?? []));
  if (!actorFamilies.has(investigationFamily)) {
    return {
      operation: "investigate",
      subject: "vehicles",
      warnings: [`Your role does not have access to the '${investigationFamily}' investigation family.`],
      investigationSections: {}
    };
  }

  // Fetch column schemas for all tables in the family.
  // getMultiTableSchema returns silver tables with short name (e.g. "fctVehicleData")
  // but we look up with fully-qualified name (e.g. "DWIN_AUTO_SILVER.fctVehicleData").
  // Store both keys so the lookup always hits.
  const qualifiedNames = profile.tables.map((t) => `${t.db}.${t.table}`);
  let schemaMap: Record<string, string[]> = {};

  try {
    const schemas = await getMultiTableSchema(qualifiedNames);
    for (const s of schemas) {
      const cols = s.columns.map((c) => c.name);
      schemaMap[s.name] = cols; // short name key (gold tables already have db prefix)
      if (!s.name.includes(".")) {
        // silver tables come back without db prefix — also index under full key
        schemaMap[`${env.CLICKHOUSE_DATABASE}.${s.name}`] = cols;
      }
    }
  } catch (err) {
    logger.warn({ err }, "entityInvestigator: schema fetch failed, proceeding with empty column sets");
  }

  // Run all table queries in parallel
  const applyTenantFilter = env.ANALYTICS_MODE === "clickhouse";
  const queryJobs = profile.tables.map(async (tableConfig) => {
    const fqName = `${tableConfig.db}.${tableConfig.table}`;
    const columnNames = schemaMap[fqName] ?? [];

    try {
      const built = buildTableQuery(tableConfig, entityValue, actor.tenantId, applyTenantFilter, columnNames);
      if (!built) {
        if (!tableConfig.optional) {
          logger.warn({ fqName }, "entityInvestigator: could not build query for required table");
        }
        return { role: tableConfig.role, rows: [] as Array<Record<string, unknown>>, skipped: true };
      }

      const rows = await queryJsonRowsInDb<Record<string, unknown>>(
        tableConfig.db,
        built.query,
        built.params
      );

      return { role: tableConfig.role, rows, skipped: false };
    } catch (err: any) {
      if (tableConfig.optional) {
        logger.warn({ err, fqName }, "entityInvestigator: optional table query failed, skipping");
        return { role: tableConfig.role, rows: [] as Array<Record<string, unknown>>, skipped: true };
      }
      throw err; // surface errors from required tables
    }
  });

  const results = await Promise.allSettled(queryJobs);
  const sections: Record<string, Array<Record<string, unknown>>> = {};
  const warnings: string[] = [];

  for (const result of results) {
    if (result.status === "fulfilled") {
      sections[result.value.role] = result.value.rows;
    } else {
      warnings.push(`Required table query failed: ${String(result.reason)}`);
    }
  }

  const totalRows = Object.values(sections).reduce((sum, rows) => sum + rows.length, 0);
  if (totalRows === 0) {
    warnings.push(`NO_RESULTS: No data found for ${entityType.toUpperCase()} '${entityValue}' across all ${investigationFamily} tables.`);
  }

  return {
    operation: "investigate",
    subject: "vehicles",
    tableName: investigationFamily,
    summary: {
      entityValue,
      family: investigationFamily,
      totalSections: Object.keys(sections).length,
      totalRows
    },
    warnings,
    investigationSections: sections
  };
}
