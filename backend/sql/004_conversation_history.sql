-- Conversation history for multi-turn analytics chat
-- Each user turn and assistant turn is stored as a full message.
-- This replaces the single-row chat_query_contexts approach for LLM context passing.

CREATE TABLE IF NOT EXISTS conversation_messages (
  id           BIGINT UNSIGNED    AUTO_INCREMENT PRIMARY KEY,
  session_id   CHAR(36)           NOT NULL,
  user_id      CHAR(36)           NOT NULL,
  tenant_id    CHAR(36)           NOT NULL,
  role         ENUM('user','assistant') NOT NULL,
  content      TEXT               NOT NULL,
  analysis_op  VARCHAR(32)        NULL COMMENT 'operation from AnalysisPlan if available',
  created_at   TIMESTAMP          NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_session_created (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
