-- Migration 008: Self-service auth foundation
-- Run against identity_db

USE identity_db;

-- Add account verification status for newer auth flows.
ALTER TABLE users
  ADD COLUMN is_verified TINYINT(1) NOT NULL DEFAULT 1 AFTER is_active;

UPDATE users SET is_verified = 1 WHERE is_verified = 0;