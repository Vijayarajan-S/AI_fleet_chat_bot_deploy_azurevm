-- Migration 005: investigation_state
-- Stores per-session structured investigation context for follow-up resolution.
-- One row per session. UPSERT pattern via ON DUPLICATE KEY UPDATE.
-- expires_at mirrors the parent session so stale rows are cheap to purge.

USE identity_db;

CREATE TABLE IF NOT EXISTS investigation_state (
  session_id        VARCHAR(128)  NOT NULL,
  user_id           VARCHAR(64)   NOT NULL,
  tenant_id         VARCHAR(64)   NOT NULL,

  -- The primary entity being investigated (e.g. a VIN value or a DTC code)
  active_subject    VARCHAR(256)  NULL,

  -- Column name that identifies the entity (VIN, DTCCode, ECU, …)
  subject_column    VARCHAR(64)   NULL,

  -- Last set of entity values returned (JSON array of strings, max 50)
  last_result_values TEXT         NULL,

  -- What type of result last came back (count | list | top | aggregate | details | …)
  last_result_type  VARCHAR(32)   NULL,

  -- Active filters applied in the last query (JSON array, mirrors AnalysisFilter[])
  active_filters    TEXT         NULL,

  -- Table used in the last query
  last_table        VARCHAR(128)  NULL,

  -- Expiry mirrors the parent session — used by the cleanup job to delete stale rows
  expires_at        DATETIME      NOT NULL DEFAULT (DATE_ADD(NOW(), INTERVAL 24 HOUR)),

  -- ISO timestamp of when this state was last written
  updated_at        DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  PRIMARY KEY (session_id),
  INDEX idx_expires_at (expires_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;
