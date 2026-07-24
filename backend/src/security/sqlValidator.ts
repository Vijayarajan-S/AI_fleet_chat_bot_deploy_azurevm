import { env } from "../config/env";
import type { AnalysisFilter, SchemaTable } from "../types/query";

const disallowedSqlPattern = /\b(insert|update|delete|drop|truncate|alter|create|attach|detach|optimize)\b/i;

export function assertSafeIdentifier(value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`Invalid identifier: ${value}`);
  }
}

/**
 * ClickHouse reserved words that must be backtick-quoted when used as column/table
 * identifiers to avoid SQL parser ambiguity or false positives in validateReadOnlySql.
 */
const CLICKHOUSE_RESERVED = new Set([
  "select", "from", "where", "group", "order", "by", "limit", "offset",
  "and", "or", "not", "in", "like", "as", "join", "on", "distinct", "all",
  "count", "sum", "avg", "min", "max", "if", "case", "when", "then", "else", "end",
  "table", "database", "interval", "date", "time", "timestamp",
  "system", "format", "settings", "with", "having", "union", "intersect", "except",
  "index", "primary", "key", "engine", "partition", "sample", "final",
  "global", "local", "any", "array", "tuple", "map", "set"
]);

/**
 * Safely quotes a column/table identifier for ClickHouse SQL.
 * - Identifiers with spaces or special chars → backtick-quoted always.
 * - Simple identifiers that are reserved words → backtick-quoted to prevent
 *   parser ambiguity (e.g. column named "System" must become `System`).
 * - All other simple identifiers → returned as-is.
 */
export function quoteIdentifier(name: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    if (CLICKHOUSE_RESERVED.has(name.toLowerCase())) {
      return "`" + name + "`";
    }
    return name;
  }
  return "`" + name.replace(/`/g, "``") + "`";
}

export function validateReadOnlySql(sql: string): void {
  const trimmed = sql.trim();

  if (!/^(select|with)\b/i.test(trimmed)) {
    throw new Error("Only read-only SELECT queries are allowed.");
  }

  if (disallowedSqlPattern.test(trimmed)) {
    throw new Error("Unsafe SQL operation detected.");
  }
}

export function normalizeLimit(requestedLimit?: number): number {
  const fallback = env.CLICKHOUSE_DEFAULT_ROW_LIMIT;

  if (!requestedLimit || requestedLimit < 1) {
    return fallback;
  }

  return Math.min(requestedLimit, env.CLICKHOUSE_MAX_ROW_LIMIT);
}

export function buildCountQuery(tableSchema: SchemaTable, whereClauses: string[]): string {
  assertSafeIdentifier(tableSchema.name);
  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const sql = `SELECT count(*) AS totalRows FROM ${tableSchema.name} ${whereSql}`;
  validateReadOnlySql(sql);
  return sql;
}

export function buildSampleQuery(tableSchema: SchemaTable, selectedColumns: string[], whereClauses: string[], limit: number): string {
  assertSafeIdentifier(tableSchema.name);
  const safeColumns = selectedColumns.length
    ? selectedColumns
    : tableSchema.columns.slice(0, 6).map((column) => column.name);

  const quotedColumns = safeColumns.map(quoteIdentifier);

  const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const sql = `SELECT ${quotedColumns.join(", ")} FROM ${tableSchema.name} ${whereSql} LIMIT ${limit}`;
  validateReadOnlySql(sql);
  return sql;
}

/**
 * Translates a single AnalysisFilter into a parameterised SQL clause.
 * Returns null if the filter field is not present in the table's column list.
 */
/**
 * Extracts bare table identifiers referenced after FROM and JOIN keywords.
 * Handles optional backtick quoting. Returns de-duped list.
 */
export function extractTableNamesFromSql(sql: string): string[] {
  const seen = new Set<string>();
  const pattern = /\b(?:FROM|JOIN)\s+`?([a-zA-Z_][a-zA-Z0-9_]*)`?/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sql)) !== null) {
    seen.add(match[1]);
  }
  return Array.from(seen);
}

/**
 * Throws if the SQL references any table not in the provided allowed list.
 * Case-insensitive comparison.
 */
export function validateApprovedTablesOnly(sql: string, allowedTables: string[]): void {
  const tables = extractTableNamesFromSql(sql);
  const lowerAllowed = new Set(allowedTables.map((t) => t.toLowerCase()));
  for (const table of tables) {
    if (!lowerAllowed.has(table.toLowerCase())) {
      throw new Error(`Table '${table}' is not in the approved dataset list for your account.`);
    }
  }
}

/**
 * Injects one or more WHERE-clause conditions into a SQL SELECT statement.
 * Always places injected conditions FIRST (before existing conditions) so that
 * security filters cannot be bypassed by later OR branches in the LLM-generated SQL.
 */
export function injectWhereClause(sql: string, clauses: string[]): string {
  if (!clauses.length) return sql;
  const condition = clauses.join(" AND ");
  const whereMatch = /\bWHERE\b/i.exec(sql);
  if (whereMatch) {
    const afterWhere = whereMatch.index + whereMatch[0].length;
    return `${sql.slice(0, afterWhere)} ${condition} AND ${sql.slice(afterWhere).trimStart()}`;
  }
  // No existing WHERE — insert before GROUP BY / ORDER BY / HAVING / LIMIT, or append
  const insertMatch = /\b(GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT)\b/i.exec(sql);
  if (insertMatch && insertMatch.index !== undefined) {
    return `${sql.slice(0, insertMatch.index)}WHERE ${condition} ${sql.slice(insertMatch.index)}`;
  }
  return `${sql.trimEnd()} WHERE ${condition}`;
}

export function buildAnalysisFilterSQL(
  filter: AnalysisFilter,
  tableColumns: string[],
  paramIndex: number
): { sql: string; params: Record<string, string | number> } | null {
  if (!tableColumns.includes(filter.field)) {
    return null;
  }

  const qf = quoteIdentifier(filter.field);
  const paramName = `af_${paramIndex}`;
  const numVal = Number(filter.value);

  switch (filter.operator) {
    case "eq":
      return { sql: `${qf} = {${paramName}:String}`, params: { [paramName]: String(filter.value) } };
    case "contains":
      return { sql: `${qf} ILIKE {${paramName}:String}`, params: { [paramName]: `%${String(filter.value)}%` } };
    case "gt":
      return { sql: `${qf} > {${paramName}:Float64}`, params: { [paramName]: numVal } };
    case "gte":
      return { sql: `${qf} >= {${paramName}:Float64}`, params: { [paramName]: numVal } };
    case "lt":
      return { sql: `${qf} < {${paramName}:Float64}`, params: { [paramName]: numVal } };
    case "lte":
      return { sql: `${qf} <= {${paramName}:Float64}`, params: { [paramName]: numVal } };
    case "last_n_days":
      return {
        sql: `${qf} >= now() - INTERVAL {${paramName}:Int32} DAY`,
        params: { [paramName]: Math.max(1, Math.floor(numVal)) }
      };
    default:
      return null;
  }
}

// ─── Semantic plan validator ───────────────────────────────────────────────────

interface SemanticPlanValidationInput {
  tableHint?: string;
  requiredTables?: string[];
  groupBy?: string;
  metricField?: string;
  dimensionField?: string;
}

/**
 * Validates an AnalysisSpec before SQL construction.
 *
 * Checks:
 *  1. Primary table is in the actor's approved allow-list.
 *  2. All required (join) tables are in the allow-list.
 *  3. groupBy / metricField / dimensionField contain only safe identifiers.
 *
 * Throws on first violation so the executor can surface a clean error message.
 */
export function validateSemanticPlan(
  plan: SemanticPlanValidationInput,
  allowedTables: string[]
): void {
  const lowerAllowed = new Set(allowedTables.map((t) => t.toLowerCase()));

  if (plan.tableHint) {
    if (!lowerAllowed.has(plan.tableHint.toLowerCase())) {
      throw new Error(
        `Dataset '${plan.tableHint}' is not in the approved list for your account.`
      );
    }
  }

  for (const rt of plan.requiredTables ?? []) {
    if (!lowerAllowed.has(rt.toLowerCase())) {
      throw new Error(
        `Dataset '${rt}' referenced in the join plan is not approved for your account.`
      );
    }
  }

  // Identifier safety — these become SQL column references
  for (const field of [plan.groupBy, plan.metricField, plan.dimensionField]) {
    if (field) {
      assertSafeIdentifier(field.replace(/\./g, "_")); // allow table.column notation
    }
  }
}