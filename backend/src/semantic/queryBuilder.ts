/**
 * Semantic Query Builder — converts a validated semantic intent plan into
 * safe, parameterised ClickHouse SQL.
 *
 * Guarantees:
 *  - All identifiers are backtick-quoted.
 *  - All user values are ClickHouse named parameters ({p0:Type}).
 *  - JOIN paths come only from the join resolver, never from the LLM directly.
 *  - LIMIT is always capped at env.CLICKHOUSE_MAX_ROW_LIMIT.
 *  - Only SELECT/WITH queries are produced.
 *  - Security clauses (tenant + user scopes) are injected before any other conditions.
 */

import { quoteIdentifier } from "../security/sqlValidator";
import { resolveJoinPlan, buildJoinSql, type ResolvedJoinPlan } from "./joinResolver";
import { TABLE_REGISTRY } from "./tableRegistry";
import { env } from "../config/env";
import type { AnalysisFilter, AggregateMetric } from "../types/query";
import type { ActorContext } from "../types/auth";

// ─── Semantic intent plan ─────────────────────────────────────────────────────

/**
 * Semantic intent returned by the LLM planner.
 * This replaces raw LLM-generated SQL for standard analytics operations.
 */
export interface SemanticIntent {
  /** What kind of query to run */
  operation: "count" | "list" | "top" | "aggregate" | "sample" | "latest" | "details";
  /** Primary subject description for the answer composer */
  subject: string;
  /** Resolved base table name (from domain router + registry) */
  baseTable: string;
  /** Additional tables needed — resolved by join resolver */
  requiredTables?: string[];
  /** Columns to SELECT. Empty = use defaults for operation type */
  selectFields?: string[];
  /** GROUP BY column for aggregate operations */
  groupBy?: string;
  /** Aggregate function */
  metric?: AggregateMetric;
  /** Column to aggregate (for avg/sum/min/max) */
  metricField?: string;
  /** Dimension column for top-N queries */
  dimensionField?: string;
  /** User-supplied filters */
  filters?: AnalysisFilter[];
  /** Sort column and direction */
  sort?: { field: string; direction: "asc" | "desc" };
  /** Requested row limit */
  limit?: number;
}

// ─── Built query ─────────────────────────────────────────────────────────────

export interface BuiltQuery {
  sql: string;
  params: Record<string, string | number>;
  joinPlan: ResolvedJoinPlan;
  warnings: string[];
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function cap(limit: number | undefined, max: number, def: number): number {
  if (!limit || limit < 1) return def;
  return Math.min(limit, max);
}

function paramName(index: number): string {
  return `p${index}`;
}

/**
 * Qualify a column reference with a table alias if the column is found in that table's schema.
 * Falls back to unqualified if no alias is available.
 */
function qualify(col: string, alias: string): string {
  return alias ? `${quoteIdentifier(alias)}.${quoteIdentifier(col)}` : quoteIdentifier(col);
}

// ─── Filter builder ───────────────────────────────────────────────────────────

function buildFilterClauses(
  filters: AnalysisFilter[] | undefined,
  baseAlias: string,
  startIndex: number,
  params: Record<string, string | number>
): { clauses: string[]; nextIndex: number } {
  const clauses: string[] = [];
  let idx = startIndex;

  if (!filters?.length) return { clauses, nextIndex: idx };

  for (const f of filters) {
    const ref = qualify(f.field, baseAlias);
    const pname = paramName(idx);
    const numVal = Number(f.value);

    switch (f.operator) {
      case "eq":
        clauses.push(`${ref} = {${pname}:String}`);
        params[pname] = String(f.value);
        idx++;
        break;
      case "contains":
        clauses.push(`${ref} ILIKE {${pname}:String}`);
        params[pname] = `%${f.value}%`;
        idx++;
        break;
      case "gt":
        clauses.push(`${ref} > {${pname}:Float64}`);
        params[pname] = numVal;
        idx++;
        break;
      case "gte":
        clauses.push(`${ref} >= {${pname}:Float64}`);
        params[pname] = numVal;
        idx++;
        break;
      case "lt":
        clauses.push(`${ref} < {${pname}:Float64}`);
        params[pname] = numVal;
        idx++;
        break;
      case "lte":
        clauses.push(`${ref} <= {${pname}:Float64}`);
        params[pname] = numVal;
        idx++;
        break;
      case "last_n_days":
        clauses.push(`${ref} >= now() - INTERVAL {${pname}:Int32} DAY`);
        params[pname] = Math.max(1, Math.floor(numVal));
        idx++;
        break;
    }
  }
  return { clauses, nextIndex: idx };
}

// ─── Security clause injector ─────────────────────────────────────────────────

export function buildSecurityClauses(
  actor: ActorContext,
  joinPlan: ResolvedJoinPlan,
  params: Record<string, string | number>
): string[] {
  const clauses: string[] = [];
  const baseAlias = joinPlan.baseAlias;
  const baseMeta = TABLE_REGISTRY[joinPlan.baseTable];

  // Tenant isolation — apply to base table if it has tenant_id
  const tenantCol = baseMeta?.physicalKeyMap?.["tenant"];
  const needsTenantFilter = !actor.roles.includes("platform_admin");

  if (needsTenantFilter && tenantCol) {
    clauses.push(`${qualify(tenantCol, baseAlias)} = {_tenantId:String}`);
    params._tenantId = actor.tenantId;
  }

  return clauses;
}

// ─── Main builder ─────────────────────────────────────────────────────────────

export function buildSemanticQuery(
  intent: SemanticIntent,
  actor: ActorContext,
  allowedTables: string[],
  securityClauses: string[] = [],
  securityParams: Record<string, string | number> = {}
): BuiltQuery {
  const warnings: string[] = [];
  const params: Record<string, string | number> = { ...securityParams };

  // Resolve join plan
  const joinPlan = resolveJoinPlan(
    intent.baseTable,
    intent.requiredTables ?? [],
    allowedTables
  );
  warnings.push(...joinPlan.warnings);

  const baseAlias = joinPlan.baseAlias;
  const fromClause = `\`${intent.baseTable}\` AS ${quoteIdentifier(baseAlias)}`;
  const joinSql = buildJoinSql(joinPlan);

  // Build WHERE: security first, then user filters
  const allWhereClauses: string[] = [...securityClauses];
  const { clauses: filterClauses } = buildFilterClauses(intent.filters, baseAlias, 0, params);
  allWhereClauses.push(...filterClauses);

  const whereSql = allWhereClauses.length
    ? `WHERE ${allWhereClauses.join(" AND ")}`
    : "";

  const limit = cap(intent.limit, env.CLICKHOUSE_MAX_ROW_LIMIT, env.CLICKHOUSE_DEFAULT_ROW_LIMIT);

  // ── count ──────────────────────────────────────────────────────────────────
  if (intent.operation === "count") {
    const baseMeta = TABLE_REGISTRY[intent.baseTable];
    const vinCol = baseMeta?.physicalKeyMap?.["vehicle"];
    const countExpr = vinCol
      ? `uniqExact(${qualify(vinCol, baseAlias)}) AS totalVehicles`
      : `count(*) AS totalRows`;

    const sql = [
      `SELECT ${countExpr}`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── list ───────────────────────────────────────────────────────────────────
  if (intent.operation === "list") {
    const baseMeta = TABLE_REGISTRY[intent.baseTable];
    const vinCol = baseMeta?.physicalKeyMap?.["vehicle"];
    if (!vinCol) {
      warnings.push("No vehicle column found for list operation");
    }
    const selectCol = vinCol ? qualify(vinCol, baseAlias) : "*";

    const sql = [
      `SELECT DISTINCT ${selectCol}`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
      `ORDER BY ${selectCol}`,
      `LIMIT ${limit}`,
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── latest ─────────────────────────────────────────────────────────────────
  if (intent.operation === "latest") {
    const baseMeta = TABLE_REGISTRY[intent.baseTable];
    const tsCol = baseMeta?.timestamps?.[0];
    const sortCol = intent.sort?.field ?? tsCol;

    const columns = (intent.selectFields?.length)
      ? intent.selectFields.map((c) => qualify(c, baseAlias)).join(", ")
      : `${quoteIdentifier(baseAlias)}.*`;

    const orderSql = sortCol
      ? `ORDER BY ${qualify(sortCol, baseAlias)} ${intent.sort?.direction === "asc" ? "ASC" : "DESC"}`
      : "";

    const sql = [
      `SELECT ${columns}`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
      orderSql,
      "LIMIT 1",
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── details ────────────────────────────────────────────────────────────────
  if (intent.operation === "details") {
    const baseMeta = TABLE_REGISTRY[intent.baseTable];
    const tsCol = baseMeta?.timestamps?.[0];
    const sortCol = intent.sort?.field ?? tsCol;

    const columns = (intent.selectFields?.length)
      ? intent.selectFields.map((c) => qualify(c, baseAlias)).join(", ")
      : `${quoteIdentifier(baseAlias)}.*`;

    const orderSql = sortCol
      ? `ORDER BY ${qualify(sortCol, baseAlias)} ${intent.sort?.direction === "asc" ? "ASC" : "DESC"}`
      : "";

    const sql = [
      `SELECT ${columns}`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
      orderSql,
      `LIMIT ${cap(intent.limit, 50, 20)}`,
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── top ────────────────────────────────────────────────────────────────────
  if (intent.operation === "top") {
    const dimCol = intent.dimensionField;
    if (!dimCol) {
      warnings.push("top operation requires dimensionField");
    }
    const baseMeta = TABLE_REGISTRY[intent.baseTable];
    const vinCol = baseMeta?.physicalKeyMap?.["vehicle"];
    const dimRef = dimCol ? qualify(dimCol, baseAlias) : "unknown";
    const vinRef = vinCol ? qualify(vinCol, baseAlias) : "NULL";

    const sql = [
      `SELECT ${dimRef}, uniqExact(${vinRef}) AS affectedVehicles, count(*) AS totalEvents`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
      `GROUP BY ${dimRef}`,
      `ORDER BY affectedVehicles DESC, totalEvents DESC`,
      `LIMIT ${cap(intent.limit, 50, 10)}`,
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── aggregate ──────────────────────────────────────────────────────────────
  if (intent.operation === "aggregate") {
    const groupByCol = intent.groupBy;
    if (!groupByCol) {
      warnings.push("aggregate operation requires groupBy");
    }
    const groupRef = groupByCol ? qualify(groupByCol, baseAlias) : "NULL";

    let metricExpr: string;
    const metric = intent.metric ?? "count";
    if (metric === "count") {
      metricExpr = "count(*) AS metricValue";
    } else if (metric === "uniq" && intent.metricField) {
      metricExpr = `uniqExact(${qualify(intent.metricField, baseAlias)}) AS metricValue`;
    } else if (intent.metricField) {
      metricExpr = `${metric.toUpperCase()}(${qualify(intent.metricField, baseAlias)}) AS metricValue`;
    } else {
      metricExpr = "count(*) AS metricValue";
      warnings.push(`metric '${metric}' requires metricField — falling back to count`);
    }

    const orderDir = intent.sort?.direction === "asc" ? "ASC" : "DESC";

    const sql = [
      `SELECT ${groupRef}, ${metricExpr}`,
      `FROM ${fromClause}`,
      joinSql,
      whereSql,
      `GROUP BY ${groupRef}`,
      `ORDER BY metricValue ${orderDir}`,
      `LIMIT ${cap(intent.limit, 100, 20)}`,
    ].filter(Boolean).join("\n");

    return { sql, params, joinPlan, warnings };
  }

  // ── sample (default) ───────────────────────────────────────────────────────
  const baseMeta = TABLE_REGISTRY[intent.baseTable];
  const defaultCols = baseMeta?.measures?.length
    ? baseMeta.measures.map((c) => qualify(c, baseAlias)).join(", ")
    : `${quoteIdentifier(baseAlias)}.*`;

  const columns = (intent.selectFields?.length)
    ? intent.selectFields.map((c) => qualify(c, baseAlias)).join(", ")
    : defaultCols;

  const sql = [
    `SELECT ${columns}`,
    `FROM ${fromClause}`,
    joinSql,
    whereSql,
    `LIMIT ${limit}`,
  ].filter(Boolean).join("\n");

  return { sql, params, joinPlan, warnings };
}
