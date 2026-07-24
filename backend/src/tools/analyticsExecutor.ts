/**
 * Analytics executor — translates a validated AnalysisSpec into ClickHouse queries.
 *
 * Design contract:
 *  - Accepts any AnalysisSpec with any number of typed filters.
 *  - All SQL is parameterised; no string interpolation of user values.
 *  - Policy (table access, column visibility, user scopes) is enforced here, not by callers.
 *  - Returns AnalyticsResult; raw rows are included for the LLM answer composer to use.
 */

import { env } from "../config/env";
import { queryJsonRows } from "../db/clickhouse";
import { getTableSchema } from "../db/schemaCatalog";
import { loadUserDataScopes } from "../policy/accessScopeService";
import { canAccessTable, getAllowedColumns, getAllowedTables, shouldApplyTenantFilter } from "../policy/policyEngine";
import { buildSemanticQuery, buildSecurityClauses, type SemanticIntent } from "../semantic/queryBuilder";
import { assertSafeIdentifier, buildAnalysisFilterSQL, extractTableNamesFromSql, injectWhereClause, normalizeLimit, quoteIdentifier, validateApprovedTablesOnly, validateReadOnlySql, validateSemanticPlan } from "../security/sqlValidator";
import type { ActorContext } from "../types/auth";
import type { AnalysisFilter, AnalysisSpec, AnalyticsResult } from "../types/query";

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Maps alias field names used by the regex fallback planner to actual schema column names.
 * LLM planner always sends exact column names; this only matters for fallback paths.
 */
const FILTER_FIELD_ALIASES: Record<string, string[]> = {
  VIN: ["vin", "vehicle", "car"],
  DTCCode: ["dtc", "dtccode", "fault_code", "issue_code", "faultcode", "issuecode"],
  ECU: ["ecu"],
  From_Status: ["from_status", "from", "source_status"],
  To_Status: ["to_status", "to", "target_status", "destination_status"],
  Odometer: ["odometer", "mileage", "distance", "km", "odo_meter"],
  Transition_DateTime: ["time", "date", "timestamp", "transition_datetime", "event_time", "created_at"],
  Is_Repeat_Occurrence: ["repeat_occurrence", "is_repeat_occurrence"],
  DTC_Occurrence_Count: ["dtc_occurrence_count", "occurrence_count"]
};

/**
 * Case-insensitive column lookup — returns the actual column name with its original casing,
 * or undefined if not found. Use this instead of Array.includes() for all schema column checks
 * because new tables use mixed casing (e.g. fctVehicleData uses `vin` not `VIN`).
 */
function findColumn(cols: string[], name: string): string | undefined {
  const lower = name.toLowerCase();
  return cols.find((c) => c.toLowerCase() === lower);
}

function resolveFilterField(field: string, tableColumns: string[]): string | null {
  // 1. Exact match (LLM always sends these)
  if (tableColumns.includes(field)) {
    return field;
  }
  // 2. Case-insensitive exact match
  const lf = field.toLowerCase();
  const caseMatch = tableColumns.find((c) => c.toLowerCase() === lf);
  if (caseMatch) return caseMatch;
  // 3. Alias map (fallback planner sends aliases like "dtc", "from_status")
  for (const [colName, aliases] of Object.entries(FILTER_FIELD_ALIASES)) {
    if (aliases.includes(lf) && tableColumns.includes(colName)) {
      return colName;
    }
  }
  return null;
}

function resolveTableName(tableHint: string, allowedTables: string[]): string | null {
  const normalized = tableHint.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  return (
    allowedTables.find((t) => t.toLowerCase() === normalized) ??
    allowedTables.find((t) => t.toLowerCase().includes(normalized) || normalized.includes(t.toLowerCase())) ??
    null
  );
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function buildColumnReference(columnName: string, tableAlias?: string): string {
  const qualifiedColumn = quoteIdentifier(columnName);
  if (!tableAlias) {
    return qualifiedColumn;
  }

  assertSafeIdentifier(tableAlias);
  return `${tableAlias}.${qualifiedColumn}`;
}

function extractMainTableAlias(sql: string, tableName: string): string | null {
  const escapedTableName = tableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    "\\bFROM\\s+`?" + escapedTableName + "`?(?:\\s+(?:AS\\s+)?)?([A-Za-z_][A-Za-z0-9_]*)?",
    "i"
  );
  const match = sql.match(pattern);
  const alias = match?.[1];

  if (!alias) {
    return null;
  }

  const stopWords = new Set(["WHERE", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "CROSS", "GROUP", "ORDER", "LIMIT", "HAVING", "SETTINGS", "PREWHERE"]);
  return stopWords.has(alias.toUpperCase()) ? null : alias;
}

function buildAggregateSummary(
  rawRows: Array<Record<string, unknown>>,
  groupBy: string,
  metricAlias: string,
  metricType: string
): Record<string, number | string> {
  const summary: Record<string, number | string> = {
    groupBy,
    metric: metricAlias,
    metricAlias,
    metricType,
    rowCount: rawRows.length
  };

  const topRow = rawRows[0];
  if (topRow?.[groupBy] != null) {
    summary.topGroup = String(topRow[groupBy]);
  }

  const topMetricValue = toFiniteNumber(topRow?.metricValue);
  if (topMetricValue != null) {
    summary.topMetricValue = topMetricValue;
  }

  const metricValues = rawRows
    .map((row) => toFiniteNumber(row.metricValue))
    .filter((value): value is number => value != null);

  if (metricValues.length === 0) {
    return summary;
  }

  const averageMetricValue = metricValues.reduce((sum, value) => sum + value, 0) / metricValues.length;
  summary.averageMetricValue = Number(averageMetricValue.toFixed(2));

  if (
    groupBy.toLowerCase() === "vin"
    && topRow?.[groupBy] != null
    && topMetricValue != null
    && averageMetricValue > 0
    && topMetricValue > averageMetricValue * 2
  ) {
    summary.outlierGroup = String(topRow[groupBy]);
    summary.outlierMetricValue = topMetricValue;
    summary.outlierRatio = Number((topMetricValue / averageMetricValue).toFixed(2));
  }

  return summary;
}

function buildTopSummary(rows: Array<Record<string, unknown>>, dimensionColumn: string): Record<string, number | string> {
  const summary: Record<string, number | string> = {
    dimensionColumn,
    rowCount: rows.length
  };

  const topRow = rows[0];
  if (!topRow) {
    return summary;
  }

  if (topRow[dimensionColumn] != null) {
    summary.topGroup = String(topRow[dimensionColumn]);
  }

  const topAffectedVehicles = toFiniteNumber(topRow.affectedVehicles);
  if (topAffectedVehicles != null) {
    summary.topAffectedVehicles = topAffectedVehicles;
  }

  const topTotalEvents = toFiniteNumber(topRow.totalEvents);
  if (topTotalEvents != null) {
    summary.topTotalEvents = topTotalEvents;
  }

  return summary;
}

function applyAnalysisFilters(
  filters: AnalysisFilter[] | undefined,
  tableColumns: string[],
  whereClauses: string[],
  queryParams: Record<string, string | number>
): void {
  if (!filters?.length) {
    return;
  }

  filters.forEach((filter, index) => {
    // Resolve alias → real column name before building SQL
    const resolvedField = resolveFilterField(filter.field, tableColumns);
    if (!resolvedField) {
      return; // column not in this table — skip silently
    }
    const resolvedFilter: AnalysisFilter = { ...filter, field: resolvedField };
    const built = buildAnalysisFilterSQL(resolvedFilter, tableColumns, index);
    if (!built) {
      return;
    }
    whereClauses.push(built.sql);
    Object.assign(queryParams, built.params);
  });
}

async function applyUserDataScopes(
  actor: ActorContext,
  tableName: string,
  tableColumns: string[],
  whereClauses: string[],
  queryParams: Record<string, string | number>
): Promise<void> {
  const scopes = await loadUserDataScopes(actor, tableName);
  const vinColumn = findColumn(tableColumns, "vin");
  const ecuColumn = findColumn(tableColumns, "ecu");
  const dtcColumn = findColumn(tableColumns, "dtcCode");

  if (scopes.length === 0) {
    if (!actor.roles.includes("manager") && !actor.roles.includes("platform_admin") && vinColumn) {
      throw new Error("No data access scope is configured for this user on the requested dataset.");
    }
    return;
  }

  const scopeClauses: string[] = [];

  scopes.forEach((scope, index) => {
    if (scope.scopeType === "vin" && vinColumn) {
      scopeClauses.push(`${buildColumnReference(vinColumn)} = {scope_vin_${index}:String}`);
      queryParams[`scope_vin_${index}`] = scope.scopeValue;
    }
    if (scope.scopeType === "vin_prefix" && vinColumn) {
      scopeClauses.push(`startsWith(${buildColumnReference(vinColumn)}, {scope_vin_prefix_${index}:String})`);
      queryParams[`scope_vin_prefix_${index}`] = scope.scopeValue;
    }
    if (scope.scopeType === "ecu" && ecuColumn) {
      scopeClauses.push(`${buildColumnReference(ecuColumn)} = {scope_ecu_${index}:String}`);
      queryParams[`scope_ecu_${index}`] = scope.scopeValue;
    }
    if (scope.scopeType === "dtc" && dtcColumn) {
      scopeClauses.push(`${buildColumnReference(dtcColumn)} = {scope_dtc_${index}:String}`);
      queryParams[`scope_dtc_${index}`] = scope.scopeValue;
    }
  });

  if (scopeClauses.length === 0) {
    throw new Error("No compatible data access scope is configured for this user.");
  }

  whereClauses.push(`(${scopeClauses.join(" OR ")})`);
}

function resolveTimestampColumn(tableColumns: string[], preferred?: string): string | null {
  const candidates = [preferred, "Transition_DateTime", "event_time", "created_at"].filter(Boolean) as string[];
  for (const candidate of candidates) {
    const resolved = findColumn(tableColumns, candidate);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

// ─── Main executor ────────────────────────────────────────────────────────────

export async function executeAnalysisPlan(actor: ActorContext, spec: AnalysisSpec): Promise<AnalyticsResult> {
  const allowedTables = getAllowedTables(actor);

  // Validate table allow-list and identifier safety before any SQL is built
  validateSemanticPlan(
    {
      tableHint: spec.tableHint,
      requiredTables: spec.requiredTables,
      groupBy: spec.groupBy,
      metricField: spec.metricField,
      dimensionField: spec.dimensionField,
    },
    allowedTables
  );

  // Resolve table — fall back to first allowed table when no hint given
  // Also fall back when the LLM/planner emits a tableHint that doesn't match any
  // allowed table (e.g. LLM hallucinates "vin_data" for a question about VINs).
  const hint = spec.tableHint ?? env.CLICKHOUSE_TRANSITIONS_TABLE ?? allowedTables[0];
  if (!hint) {
    throw new Error("No dataset is available for your account.");
  }

  const resolvedHint = resolveTableName(hint, allowedTables)
    ?? resolveTableName(env.CLICKHOUSE_TRANSITIONS_TABLE ?? "", allowedTables)
    ?? (allowedTables[0] ? resolveTableName(allowedTables[0], allowedTables) : null);

  const tableName = resolvedHint;
  if (!tableName || !canAccessTable(actor, tableName)) {
    throw new Error("You do not have access to that dataset.");
  }

  const tableSchema = await getTableSchema(tableName, allowedTables);
  if (!tableSchema) {
    throw new Error("The requested dataset could not be resolved.");
  }

  const tableColumns = tableSchema.columns.map((c) => c.name);
  const readableColumns = getAllowedColumns(actor, tableName, tableColumns);
  const whereClauses: string[] = [];
  const queryParams: Record<string, string | number> = {};
  const tenantColumn = findColumn(tableColumns, "tenant_id");

  // Tenant isolation
  if (shouldApplyTenantFilter(actor) && tenantColumn) {
    whereClauses.push(`${buildColumnReference(tenantColumn)} = {tenantId:String}`);
    queryParams.tenantId = actor.tenantId;
  }

  // Row-level user scope
  await applyUserDataScopes(actor, tableName, tableColumns, whereClauses, queryParams);

  // Plan filters (any column, any operator)
  applyAnalysisFilters(spec.filters, tableColumns, whereClauses, queryParams);

  // ── Multi-table semantic path ──────────────────────────────────────────────
  // When the LLM planner identifies required tables for a join, delegate to the
  // deterministic semantic query builder instead of the single-table builders below.
  if (spec.requiredTables && spec.requiredTables.length > 0) {
    // Validate all required tables are allowed
    for (const rt of spec.requiredTables) {
      if (!canAccessTable(actor, rt)) {
        throw new Error(`You do not have access to dataset '${rt}'.`);
      }
    }

    const intent: SemanticIntent = {
      operation: spec.operation as SemanticIntent["operation"],
      subject: spec.subject,
      baseTable: tableName,
      requiredTables: spec.requiredTables,
      groupBy: spec.groupBy,
      metric: spec.metric,
      metricField: spec.metricField,
      dimensionField: spec.dimensionField,
      filters: spec.filters,
      sort: spec.sort,
      limit: spec.limit,
    };

    // Build security clauses from the join plan (tenant + scope already partially built above)
    // Pass the pre-built whereClauses as security context
    const { sql, params, joinPlan, warnings: builderWarnings } = buildSemanticQuery(
      intent,
      actor,
      allowedTables,
      whereClauses,   // already contains tenant + scope clauses
      queryParams
    );

    validateReadOnlySql(sql);
    validateApprovedTablesOnly(sql, allowedTables);

    const rows = await queryJsonRows<Record<string, unknown>>(sql, params);
    const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

    const resultWarnings: string[] = [...builderWarnings];
    if (joinPlan.warnings.length > 0) {
      resultWarnings.push(...joinPlan.warnings.map((w) => `JOIN_WARN: ${w}`));
    }
    if (rows.length === 0) {
      resultWarnings.push("NO_RESULTS: The query returned zero records. Do not guess or invent data.");
    }

    return {
      operation: spec.operation,
      subject: spec.subject,
      tableName,
      columns,
      rows: rows.slice(0, 500),
      warnings: resultWarnings,
    };
  }

  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";

  // ── schema ──────────────────────────────────────────────────────────────────
  if (spec.operation === "schema") {
    return {
      operation: "schema",
      subject: "columns",
      tableName,
      columns: tableSchema.columns
        .filter((c) => readableColumns.includes(c.name))
        .map((c) => `${c.name} (${c.type})`),
      warnings: []
    };
  }

  // ── count ────────────────────────────────────────────────────────────────────
  if (spec.operation === "count") {
    // count distinct DTC codes
    const dtcCol = findColumn(readableColumns, "dtcCode");
    if (spec.subject === "dtc_codes" && dtcCol) {
      const sql = `SELECT uniqExact(${quoteIdentifier(dtcCol)}) AS totalDtcCodes FROM ${tableName} ${whereSql}`;
      validateReadOnlySql(sql);
      const rows = await queryJsonRows<{ totalDtcCodes: number }>(sql, queryParams);
      return { operation: "count", subject: "dtc_codes", tableName, summary: { totalDtcCodes: rows[0]?.totalDtcCodes ?? 0 }, warnings: [] };
    }

    // count distinct ECUs
    const ecuCol = findColumn(readableColumns, "ecu");
    if (spec.subject === "ecus" && ecuCol) {
      const sql = `SELECT uniqExact(${quoteIdentifier(ecuCol)}) AS totalEcus FROM ${tableName} ${whereSql}`;
      validateReadOnlySql(sql);
      const rows = await queryJsonRows<{ totalEcus: number }>(sql, queryParams);
      return { operation: "count", subject: "ecus", tableName, summary: { totalEcus: rows[0]?.totalEcus ?? 0 }, warnings: [] };
    }

    const vinCol = findColumn(readableColumns, "vin");
    if (spec.subject === "vehicles" && vinCol) {
      const sql = `SELECT uniqExact(${quoteIdentifier(vinCol)}) AS totalVehicles FROM ${tableName} ${whereSql}`;
      validateReadOnlySql(sql);
      const rows = await queryJsonRows<{ totalVehicles: number }>(sql, queryParams);
      return {
        operation: "count",
        subject: "vehicles",
        tableName,
        summary: { totalVehicles: rows[0]?.totalVehicles ?? 0 },
        warnings: []
      };
    }

    const sql = `SELECT count(*) AS totalRows FROM ${tableName} ${whereSql}`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<{ totalRows: number }>(sql, queryParams);
    return {
      operation: "count",
      subject: spec.subject,
      tableName,
      summary: { totalRows: rows[0]?.totalRows ?? 0 },
      warnings: []
    };
  }

  // ── list ─────────────────────────────────────────────────────────────────────
  if (spec.operation === "list") {
    const vinCol = findColumn(readableColumns, "vin");
    if (!vinCol) {
      throw new Error("The approved dataset does not expose VIN values for your account.");
    }

    const limit = normalizeLimit(spec.limit);
    const countSql = `SELECT uniqExact(${quoteIdentifier(vinCol)}) AS totalVehicles FROM ${tableName} ${whereSql}`;
    validateReadOnlySql(countSql);
    const countRows = await queryJsonRows<{ totalVehicles: number }>(countSql, queryParams);

    const sql = `SELECT DISTINCT ${quoteIdentifier(vinCol)} FROM ${tableName} ${whereSql} ORDER BY ${quoteIdentifier(vinCol)} LIMIT ${limit}`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

    return {
      operation: "list",
      subject: "vehicles",
      tableName,
      columns: [vinCol],
      rows,
      summary: { totalVehicles: countRows[0]?.totalVehicles ?? rows.length },
      warnings: []
    };
  }

  // ── latest ────────────────────────────────────────────────────────────────────
  if (spec.operation === "latest") {
    const vinCol = findColumn(readableColumns, "vin");
    if (!vinCol) {
      throw new Error("The approved dataset does not expose VIN values for your account.");
    }

    const sortField = spec.sort?.field
      ? (findColumn(tableColumns, spec.sort.field) ?? spec.sort.field)
      : resolveTimestampColumn(tableColumns);
    if (!sortField) {
      throw new Error("No timestamp column found to determine the latest record.");
    }

    // Use all readable columns (capped at 15) so any schema is covered
    const latestCols = readableColumns.slice(0, 15);
    if (!latestCols.includes(sortField) && findColumn(readableColumns, sortField)) {
      latestCols.push(sortField);
    }
    const sql = `SELECT ${latestCols.map(quoteIdentifier).join(", ")} FROM ${tableName} ${whereSql} ORDER BY ${quoteIdentifier(sortField)} DESC LIMIT 1`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

    return {
      operation: "latest",
      subject: "vehicles",
      tableName,
      columns: latestCols,
      rows,
      warnings: []
    };
  }

  // ── details ───────────────────────────────────────────────────────────────────
  if (spec.operation === "details") {
    // Use all readable columns (up to 15) — works for any schema, not just ComprDTCTracking
    const detailColumns = readableColumns.slice(0, 15);

    const vinCol = findColumn(detailColumns, "vin");
    if (!vinCol) {
      throw new Error("The approved dataset does not expose VIN details for your account.");
    }

    const limit = Math.min(normalizeLimit(spec.limit), 20);
    const rawSortField = spec.sort?.field ?? resolveTimestampColumn(detailColumns);
    const sortField = rawSortField ? (findColumn(detailColumns, rawSortField) ?? rawSortField) : null;
    const orderSql = sortField ? `ORDER BY ${quoteIdentifier(sortField)} DESC` : "";

    assertSafeIdentifier(tableName);
    const sql = `SELECT ${detailColumns.map(quoteIdentifier).join(", ")} FROM ${tableName} ${whereSql} ${orderSql} LIMIT ${limit}`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

    return {
      operation: "details",
      subject: "vehicles",
      tableName,
      columns: detailColumns,
      rows,
      warnings: []
    };
  }

  // ── top ────────────────────────────────────────────────────────────────────────
  if (spec.operation === "top") {
    // Resolve dimension column case-insensitively against actual schema
    const dimensionColName =
      spec.subject === "dtc_codes" ? "dtcCode" :
      spec.subject === "ecus" ? "ecu" :
      null;

    const dimensionCol = dimensionColName ? findColumn(readableColumns, dimensionColName) : null;
    if (!dimensionCol) {
      throw new Error(`The approved dataset does not expose ${spec.subject} analytics for your account.`);
    }

    const vinCol = findColumn(readableColumns, "vin");
    if (!vinCol) {
      throw new Error("VIN column is required for affectedVehicles aggregation.");
    }

    const limit = Math.min(normalizeLimit(spec.limit), 50);
    assertSafeIdentifier(tableName);

    const sql = `SELECT ${quoteIdentifier(dimensionCol)}, uniqExact(${quoteIdentifier(vinCol)}) AS affectedVehicles, count(*) AS totalEvents FROM ${tableName} ${whereSql} GROUP BY ${quoteIdentifier(dimensionCol)} ORDER BY affectedVehicles DESC, totalEvents DESC LIMIT ${limit}`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

    return {
      operation: "top",
      subject: spec.subject,
      tableName,
      columns: [dimensionCol, "affectedVehicles", "totalEvents"],
      rows,
      summary: buildTopSummary(rows, dimensionCol),
      warnings: []
    };
  }

  // ── aggregate ─────────────────────────────────────────────────────────────────
  if (spec.operation === "aggregate") {
    const groupByCol = spec.groupBy;
    if (!groupByCol) {
      throw new Error("Aggregate queries require a groupBy column.");
    }

    // Normalise to actual case from schema
    const resolvedGroupBy = findColumn(readableColumns, groupByCol);
    if (!resolvedGroupBy) {
      throw new Error(`Column '${groupByCol}' is not available in this dataset for your account.`);
    }

    const metric = spec.metric ?? "count";
    let metricSql: string;
    let metricAlias: string;

    if (metric === "count") {
      metricSql = "count(*) AS metricValue";
      metricAlias = "count";
    } else if (metric === "uniq") {
      const mf = spec.metricField
        ? findColumn(readableColumns, spec.metricField!)
        : findColumn(readableColumns, "vin");
      if (!mf) throw new Error(`Column '${spec.metricField}' is not available for uniq aggregation.`);
      metricSql = `uniqExact(${quoteIdentifier(mf)}) AS metricValue`;
      metricAlias = `uniq_${mf}`;
    } else {
      const mf = spec.metricField
        ? findColumn(readableColumns, spec.metricField!)
        : null;
      if (!mf) {
        throw new Error(`'metricField' is required for '${metric}' aggregation and must be an allowed column.`);
      }
      const fn = metric.toUpperCase();
      metricSql = `${fn}(${quoteIdentifier(mf)}) AS metricValue`;
      metricAlias = `${metric}_${mf}`;
    }

    assertSafeIdentifier(tableName);

    const limit = Math.min(normalizeLimit(spec.limit), 100);
    const orderDir = spec.sort?.direction === "asc" ? "ASC" : "DESC";

    const sql = `SELECT ${quoteIdentifier(resolvedGroupBy)}, ${metricSql} FROM ${tableName} ${whereSql} GROUP BY ${quoteIdentifier(resolvedGroupBy)} ORDER BY metricValue ${orderDir} LIMIT ${limit}`;
    validateReadOnlySql(sql);
    const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

    return {
      operation: "aggregate",
      subject: spec.subject,
      tableName,
      columns: [resolvedGroupBy, "metricValue"],
      rows,
      summary: buildAggregateSummary(rows, resolvedGroupBy, metricAlias, metric),
      warnings: []
    };
  }

  // ── sample (fallback) ─────────────────────────────────────────────────────────
  const limit = normalizeLimit(spec.limit);
  const safeCols = readableColumns.slice(0, 12); // up from 8 — show more context
  assertSafeIdentifier(tableName);
  const sql = `SELECT ${safeCols.map(quoteIdentifier).join(", ")} FROM ${tableName} ${whereSql} LIMIT ${limit}`;
  validateReadOnlySql(sql);
  const rows = await queryJsonRows<Record<string, unknown>>(sql, queryParams);

  return {
    operation: "sample",
    subject: "rows",
    tableName,
    columns: safeCols,
    rows,
    warnings: []
  };
}

// ─── LLM-generated SQL executor ─────────────────────────────────────────────

/**
 * Executes a raw ClickHouse SQL query generated by the LLM planner.
 *
 * Security guarantees:
 *  - Read-only enforcement: only SELECT / WITH statements are allowed.
 *  - Table allowlist: every table referenced in the SQL must be in the actor's approved list.
 *  - Tenant isolation: if the actor requires tenant filtering, a `tenant_id` clause is
 *    injected BEFORE any existing WHERE conditions so it cannot be bypassed.
 *  - Row-level scopes: user-specific VIN / ECU / DTC scopes are injected the same way.
 *  - User-supplied filter values must be passed as ClickHouse named parameters
 *    (`{p0:Type}`, `{p1:Type}`, …) by the LLM — never interpolated into the SQL string.
 */
export async function executeLlmGeneratedSql(
  actor: ActorContext,
  sql: string,
  llmParams: Record<string, string | number> = {}
): Promise<AnalyticsResult> {
  // 1. Read-only check
  validateReadOnlySql(sql);

  // 2. Approved-tables check
  const allowedTables = getAllowedTables(actor);
  validateApprovedTablesOnly(sql, allowedTables);

  // 3. Build security injection clauses (tenant + row-level scopes)
  const securityClauses: string[] = [];
  const systemParams: Record<string, string | number> = {};

  const mainTable = extractTableNamesFromSql(sql)[0] ?? "";
  const mainTableSchema = mainTable ? await getTableSchema(mainTable, allowedTables) : null;
  const tableColumns = mainTableSchema?.columns.map((column) => column.name) ?? [];
  const mainTableAlias = mainTable ? extractMainTableAlias(sql, mainTable) : null;
  const tenantColumn = findColumn(tableColumns, "tenant_id");
  const vinColumn = findColumn(tableColumns, "vin");
  const ecuColumn = findColumn(tableColumns, "ecu");
  const dtcColumn = findColumn(tableColumns, "dtcCode");

  // Only inject tenant isolation when the table actually has a tenant_id column.
  // Injecting a hardcoded column reference when the column doesn't exist causes
  // ClickHouse to return "Unknown identifier" errors on every LLM-generated query.
  if (shouldApplyTenantFilter(actor) && tenantColumn) {
    const tenantReference = buildColumnReference(tenantColumn, mainTableAlias ?? undefined);
    securityClauses.push(`${tenantReference} = {_tenantId:String}`);
    systemParams._tenantId = actor.tenantId;
  }

  // Row-level data scopes (VIN / ECU / DTC)
  const scopes = await loadUserDataScopes(actor, mainTable);
  if (
    scopes.length === 0 &&
    !actor.roles.includes("manager") &&
    !actor.roles.includes("platform_admin")
  ) {
    if (vinColumn) {
      throw new Error("No data access scope is configured for this user on the requested dataset.");
    }
  }

  const scopeClauses: string[] = [];
  scopes.forEach((scope, i) => {
    if (scope.scopeType === "vin" && vinColumn) {
      scopeClauses.push(`${buildColumnReference(vinColumn, mainTableAlias ?? undefined)} = {_sv${i}:String}`);
      systemParams[`_sv${i}`] = scope.scopeValue;
    } else if (scope.scopeType === "vin_prefix" && vinColumn) {
      scopeClauses.push(`startsWith(${buildColumnReference(vinColumn, mainTableAlias ?? undefined)}, {_svp${i}:String})`);
      systemParams[`_svp${i}`] = scope.scopeValue;
    } else if (scope.scopeType === "ecu" && ecuColumn) {
      scopeClauses.push(`${buildColumnReference(ecuColumn, mainTableAlias ?? undefined)} = {_se${i}:String}`);
      systemParams[`_se${i}`] = scope.scopeValue;
    } else if (scope.scopeType === "dtc" && dtcColumn) {
      scopeClauses.push(`${buildColumnReference(dtcColumn, mainTableAlias ?? undefined)} = {_sd${i}:String}`);
      systemParams[`_sd${i}`] = scope.scopeValue;
    }
  });
  if (scopeClauses.length > 0) {
    securityClauses.push(`(${scopeClauses.join(" OR ")})`);
  }

  // 4. Inject security filters into the SQL
  const finalSql = securityClauses.length > 0
    ? injectWhereClause(sql, securityClauses)
    : sql;

  // Re-validate after injection (belt-and-suspenders)
  validateReadOnlySql(finalSql);

  // 5. Merge params: LLM user params + system security params (system wins on collision)
  const queryParams: Record<string, string | number> = { ...llmParams, ...systemParams };

  // 6. Execute
  const rows = await queryJsonRows<Record<string, unknown>>(finalSql, queryParams);
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return {
    operation: "sql_result",
    subject: "rows",
    tableName: mainTable,
    columns,
    rows: rows.slice(0, 500),
    warnings:
      rows.length === 0
        ? ["NO_RESULTS: The query returned zero records. Do not guess or invent data."]
        : []
  };
}

// ─── VIN overlap (cross-table) ────────────────────────────────────────────────

/**
 * Finds VINs that appear in BOTH fctDTCCode (DTC fault data) and fctVehicleData
 * (multisignal telemetry). Requires manager or platform_admin access since it
 * spans both datasets. Results are computed in Node.js by fetching distinct VINs
 * from each table separately and computing the intersection.
 */
export async function executeVinOverlap(actor: ActorContext): Promise<import("../types/query").AnalyticsResult> {
  const allowedTables = getAllowedTables(actor);

  const dtcTableName = resolveTableName("fctDTCCode", allowedTables);
  const signalTableName = resolveTableName("fctVehicleData", allowedTables);

  if (!dtcTableName || !canAccessTable(actor, dtcTableName)) {
    throw new Error("DTC fault table (fctDTCCode) is not accessible for your account.");
  }
  if (!signalTableName || !canAccessTable(actor, signalTableName)) {
    throw new Error("Signal telemetry table (fctVehicleData) requires manager access. Your role can only query DTC data.");
  }

  const dtcSchema = await getTableSchema(dtcTableName, allowedTables);
  const signalSchema = await getTableSchema(signalTableName, allowedTables);

  const dtcVinCol = dtcSchema ? findColumn(dtcSchema.columns.map((c) => c.name), "vin") : null;
  const signalVinCol = signalSchema ? findColumn(signalSchema.columns.map((c) => c.name), "vin") : null;

  if (!dtcVinCol) throw new Error("VIN column not found in fctDTCCode.");
  if (!signalVinCol) throw new Error("VIN column not found in fctVehicleData.");

  assertSafeIdentifier(dtcTableName);
  assertSafeIdentifier(signalTableName);

  // Tenant filter for DTC table (signal table has no tenant_id)
  const dtcParams: Record<string, string> = {};
  let dtcWhere = "";
  const dtcTenantColumn = dtcSchema ? findColumn(dtcSchema.columns.map((c) => c.name), "tenant_id") : null;
  if (shouldApplyTenantFilter(actor) && dtcTenantColumn) {
    dtcWhere = `WHERE ${quoteIdentifier(dtcTenantColumn)} = {tenantId:String}`;
    dtcParams.tenantId = actor.tenantId;
  }

  const dtcSql = `SELECT DISTINCT ${quoteIdentifier(dtcVinCol)} AS vin FROM ${dtcTableName} ${dtcWhere} LIMIT 100000`;
  validateReadOnlySql(dtcSql);
  const dtcRows = await queryJsonRows<{ vin: string }>(dtcSql, dtcParams);

  const signalSql = `SELECT DISTINCT ${quoteIdentifier(signalVinCol)} AS vin FROM ${signalTableName} LIMIT 100000`;
  validateReadOnlySql(signalSql);
  const signalRows = await queryJsonRows<{ vin: string }>(signalSql, {});

  const dtcVinSet = new Set(dtcRows.map((r) => r.vin?.toUpperCase()).filter(Boolean) as string[]);
  const signalVinSet = new Set(signalRows.map((r) => r.vin?.toUpperCase()).filter(Boolean) as string[]);
  const sharedVins = [...dtcVinSet].filter((v) => signalVinSet.has(v)).sort();

  return {
    operation: "vin_overlap",
    subject: "vehicles",
    columns: ["VIN"],
    rows: sharedVins.slice(0, 200).map((v) => ({ VIN: v })),
    summary: {
      sharedVins: sharedVins.length,
      totalDtcVins: dtcVinSet.size,
      totalSignalVins: signalVinSet.size
    },
    warnings: sharedVins.length === 0
      ? ["No VINs found in common between the DTC fault dataset and the signal telemetry dataset."]
      : []
  };
}
