-- Migration 010: Remove obsolete OTP auth artifacts
-- Run against identity_db after migration 008 if your database previously used OTP login.

USE identity_db;

DROP TABLE IF EXISTS otps;

SET @null_password_count := (SELECT COUNT(*) FROM users WHERE password_hash IS NULL);
SET @alter_password_sql := IF(
  @null_password_count = 0,
  'ALTER TABLE users MODIFY COLUMN password_hash VARCHAR(255) NOT NULL',
  'SELECT ''Skipped users.password_hash NOT NULL change because legacy rows still contain NULL values. Reset those passwords first.'' AS warning'
);

PREPARE password_stmt FROM @alter_password_sql;
EXECUTE password_stmt;
DEALLOCATE PREPARE password_stmt;