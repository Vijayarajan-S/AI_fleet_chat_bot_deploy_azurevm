USE identity_db;

CREATE TABLE IF NOT EXISTS user_data_scopes (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id CHAR(36) NOT NULL,
  tenant_id CHAR(36) NOT NULL,
  table_name VARCHAR(128) NOT NULL,
  scope_type VARCHAR(32) NOT NULL,
  scope_value VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_scope (user_id, tenant_id, table_name, scope_type, scope_value),
  CONSTRAINT fk_user_data_scopes_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_user_data_scopes_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);