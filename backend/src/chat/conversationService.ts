import { mysqlPool } from "../db/mysql";

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export async function loadConversationHistory(
  sessionId: string,
  limit = 12
): Promise<ConversationMessage[]> {
  const [rows] = await mysqlPool.query<
    Array<{ role: "user" | "assistant"; content: string } & import("mysql2").RowDataPacket>
  >(
    `SELECT role, content
     FROM conversation_messages
     WHERE session_id = :sessionId
     ORDER BY created_at DESC
     LIMIT :limit`,
    { sessionId, limit }
  );

  return rows.slice().reverse();
}

export async function appendConversationMessage(params: {
  sessionId: string;
  userId: string;
  tenantId: string;
  role: "user" | "assistant";
  content: string;
  analysisOp?: string;
}): Promise<void> {
  await mysqlPool.query(
    `INSERT INTO conversation_messages
       (session_id, user_id, tenant_id, role, content, analysis_op)
     VALUES
       (:sessionId, :userId, :tenantId, :role, :content, :analysisOp)`,
    {
      sessionId: params.sessionId,
      userId: params.userId,
      tenantId: params.tenantId,
      role: params.role,
      content: params.content,
      analysisOp: params.analysisOp ?? null
    }
  );
}
