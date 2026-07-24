USE identity_db;

CREATE TABLE IF NOT EXISTS chat_query_contexts (
  session_id CHAR(36) NOT NULL PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  table_name VARCHAR(128) NOT NULL,
  intent VARCHAR(64) NOT NULL,
  filters_json JSON NULL,
  entity_column VARCHAR(128) NULL,
  timestamp_column VARCHAR(128) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_chat_query_contexts_session FOREIGN KEY (session_id) REFERENCES sessions(id),
  CONSTRAINT fk_chat_query_contexts_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_chat_query_contexts_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);