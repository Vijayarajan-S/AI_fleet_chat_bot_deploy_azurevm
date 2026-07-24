/**
 * Investigation State Service
 *
 * Stores and retrieves a lightweight structured investigation context per session.
 * Used by the planner to resolve follow-up questions such as:
 *   "why does it stand out?" / "show me more about that vehicle" /
 *   "now filter by last week" / "which ECUs are most affected in this group?"
 *
 * This is a higher-level abstraction on top of the raw conversation history.
 * It tracks the "active entity" (e.g. the VIN the user is investigating),
 * the last set of result values, and the active filter chain.
 */

import type { RowDataPacket } from "mysql2/promise";
import { mysqlPool } from "../db/mysql";
import type { AnalysisFilter } from "../types/query";

export interface InvestigationState {
  sessionId: string;
  /** The specific value being investigated, or null if none (e.g. "MA1VP271BR6K81724") */
  activeSubject: string | null;
  /** Which column the subject comes from (e.g. "VIN", "DTCCode", "ECU") */
  subjectColumn: string | null;
  /** The last list/aggregate/top result values — at most 50 */
  lastResultValues: string[];
  /** What kind of result produced those values */
  lastResultType: string | null;
  /** The last applied filter set — carried forward for follow-up narrowing */
  activeFilters: AnalysisFilter[];
  /** The table used in the last query */
  lastTable: string | null;
}

interface InvestigationStateRow extends RowDataPacket {
  session_id: string;
  active_subject: string | null;
  subject_column: string | null;
  last_result_values: string | null;
  last_result_type: string | null;
  active_filters: string | null;
  last_table: string | null;
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function loadInvestigationState(sessionId: string): Promise<InvestigationState | null> {
  const [rows] = await mysqlPool.query<InvestigationStateRow[]>(
    `SELECT session_id, active_subject, subject_column, last_result_values,
            last_result_type, active_filters, last_table
     FROM investigation_state
     WHERE session_id = :sessionId
     LIMIT 1`,
    { sessionId }
  );

  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    sessionId: row.session_id,
    activeSubject: row.active_subject ?? null,
    subjectColumn: row.subject_column ?? null,
    lastResultValues: safeParseJson<string[]>(row.last_result_values, []),
    lastResultType: row.last_result_type ?? null,
    activeFilters: safeParseJson<AnalysisFilter[]>(row.active_filters, []),
    lastTable: row.last_table ?? null
  };
}

export async function saveInvestigationState(state: InvestigationState, userId: string, tenantId: string): Promise<void> {
  await mysqlPool.query(
    `INSERT INTO investigation_state
       (session_id, user_id, tenant_id, active_subject, subject_column,
        last_result_values, last_result_type, active_filters, last_table, expires_at)
     VALUES
       (:sessionId, :userId, :tenantId, :activeSubject, :subjectColumn,
        :lastResultValues, :lastResultType, :activeFilters, :lastTable, :expiresAt)
     ON DUPLICATE KEY UPDATE
       active_subject      = VALUES(active_subject),
       subject_column      = VALUES(subject_column),
       last_result_values  = VALUES(last_result_values),
       last_result_type    = VALUES(last_result_type),
       active_filters      = VALUES(active_filters),
       last_table          = VALUES(last_table),
       expires_at          = VALUES(expires_at)`,
    {
      sessionId: state.sessionId,
      userId,
      tenantId,
      activeSubject: state.activeSubject ?? null,
      subjectColumn: state.subjectColumn ?? null,
      lastResultValues: JSON.stringify(state.lastResultValues.slice(0, 50)),
      lastResultType: state.lastResultType ?? null,
      activeFilters: JSON.stringify(state.activeFilters),
      lastTable: state.lastTable ?? null,
      // Expire after 24 hours — matches typical session lifetime.
      // The cleanup event in 007_cleanup_jobs.sql will purge rows past this date.
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    }
  );
}

/**
 * Derive and persist investigation state from a completed query result.
 * Called after executeAnalysisPlan succeeds.
 */
export function deriveInvestigationState(
  sessionId: string,
  operation: string,
  rows: Array<Record<string, unknown>> | undefined,
  filters: AnalysisFilter[],
  tableName: string | null,
  subjectColumnHint?: string
): InvestigationState {
  // Decide what column identifies the "entities" in this result
  const subjectColumn = subjectColumnHint ?? detectSubjectColumn(rows);

  // Extract the actual values from the result rows
  const lastResultValues = extractResultValues(rows, subjectColumn);

  // If there is exactly one unique entity in filters, that's the active subject
  const vinFilter = filters.find(
    (f) => f.field.toLowerCase() === "vin" && f.operator === "eq"
  );
  const activeSubject = vinFilter ? String(vinFilter.value) : null;

  return {
    sessionId,
    activeSubject,
    subjectColumn,
    lastResultValues,
    lastResultType: operation,
    activeFilters: filters,
    lastTable: tableName
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function detectSubjectColumn(rows: Array<Record<string, unknown>> | undefined): string | null {
  if (!rows?.length) {
    return null;
  }
  const keys = Object.keys(rows[0]);
  // Prefer meaningful entity columns in order of preference
  for (const col of ["VIN", "DTCCode", "ECU", "From_Status", "To_Status"]) {
    if (keys.includes(col)) {
      return col;
    }
  }
  return keys[0] ?? null;
}

function extractResultValues(
  rows: Array<Record<string, unknown>> | undefined,
  column: string | null
): string[] {
  if (!rows?.length || !column) {
    return [];
  }
  const seen = new Set<string>();
  const values: string[] = [];
  for (const row of rows) {
    const v = row[column];
    if (v != null) {
      const s = String(v);
      if (!seen.has(s)) {
        seen.add(s);
        values.push(s);
      }
    }
    if (values.length >= 50) {
      break;
    }
  }
  return values;
}
