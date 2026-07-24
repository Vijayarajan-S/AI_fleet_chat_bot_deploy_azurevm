import type { RowDataPacket } from "mysql2/promise";
import { mysqlPool } from "../db/mysql";
import type { AnalysisFilter, AnalysisOperation, AnalysisSort, AnalysisSubject, ChatQueryContext } from "../types/query";

interface ChatQueryContextRow extends RowDataPacket {
  session_id: string;
  user_id: string;
  tenant_id: string;
  table_name: string;
  intent: AnalysisOperation;
  filters_json: string | null;
  entity_column: string | null;
  timestamp_column: string | null;
}

function parseFilters(value: string | AnalysisFilter[] | null): AnalysisFilter[] {
  if (!value) {
    return [];
  }

  if (typeof value === "string") {
    return JSON.parse(value) as AnalysisFilter[];
  }

  return value;
}

function inferSubject(intent: AnalysisOperation, entityColumn?: string | null): AnalysisSubject {
  if (intent === "schema") {
    return "columns";
  }

  if (entityColumn === "DTCCode") {
    return "dtc_codes";
  }

  if (entityColumn === "ECU") {
    return "ecus";
  }

  if (intent === "sample") {
    return "rows";
  }

  return "vehicles";
}

function inferSort(timestampColumn?: string | null): AnalysisSort | undefined {
  if (!timestampColumn) {
    return undefined;
  }

  return {
    field: timestampColumn,
    direction: "desc"
  };
}

export async function loadChatQueryContext(sessionId: string): Promise<ChatQueryContext | null> {
  const [rows] = await mysqlPool.query<ChatQueryContextRow[]>(
    `
      SELECT session_id, user_id, tenant_id, table_name, intent, filters_json, entity_column, timestamp_column
      FROM chat_query_contexts
      WHERE session_id = :sessionId
    `,
    { sessionId }
  );

  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    tenantId: row.tenant_id,
    tableName: row.table_name,
    intent: row.intent,
    subject: inferSubject(row.intent, row.entity_column),
    filters: parseFilters(row.filters_json as string | AnalysisFilter[] | null),
    sort: inferSort(row.timestamp_column),
    entityColumn: row.entity_column ?? undefined,
    timestampColumn: row.timestamp_column ?? undefined
  };
}

export async function saveChatQueryContext(context: ChatQueryContext): Promise<void> {
  await mysqlPool.query(
    `
      INSERT INTO chat_query_contexts (
        session_id,
        user_id,
        tenant_id,
        table_name,
        intent,
        filters_json,
        entity_column,
        timestamp_column
      ) VALUES (
        :sessionId,
        :userId,
        :tenantId,
        :tableName,
        :intent,
        :filtersJson,
        :entityColumn,
        :timestampColumn
      )
      ON DUPLICATE KEY UPDATE
        table_name = VALUES(table_name),
        intent = VALUES(intent),
        filters_json = VALUES(filters_json),
        entity_column = VALUES(entity_column),
        timestamp_column = VALUES(timestamp_column)
    `,
    {
      sessionId: context.sessionId,
      userId: context.userId,
      tenantId: context.tenantId,
      tableName: context.tableName,
      intent: context.intent,
      filtersJson: JSON.stringify(context.filters),
      entityColumn: context.entityColumn ?? null,
      timestampColumn: context.timestampColumn ?? null
    }
  );
}