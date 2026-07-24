-- Deployment reset: remove all mutable identity data while preserving schema and role definitions.
-- Safe to run before production deployment when you want a clean MySQL state.

USE identity_db;

SET FOREIGN_KEY_CHECKS = 0;

DELETE FROM chat_query_contexts;
DELETE FROM user_data_scopes;
DELETE FROM conversation_messages;
DELETE FROM investigation_state;
DELETE FROM sessions;
DELETE FROM auth_audit_logs;
DELETE FROM user_roles;
DELETE FROM user_tenants;
DELETE FROM users;
DELETE FROM tenants;

ALTER TABLE user_data_scopes AUTO_INCREMENT = 1;
ALTER TABLE conversation_messages AUTO_INCREMENT = 1;
ALTER TABLE auth_audit_logs AUTO_INCREMENT = 1;

SET FOREIGN_KEY_CHECKS = 1;