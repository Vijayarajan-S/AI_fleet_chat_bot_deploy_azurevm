-- Migration 007: scheduled cleanup events to control storage and LLM token costs
--
-- What gets cleaned and why:
--   conversation_messages  — unbounded growth; last 12 rows sent to LLM on every call
--   investigation_state    — cache rows for dead sessions; no longer needed after expiry
--
-- Both events run nightly. No application code change needed.

USE identity_db;

-- Enable the MySQL event scheduler if not already on.
-- On cloud managed MySQL (Azure, RDS) this is usually already enabled.
SET GLOBAL event_scheduler = ON;

-- ─── Event 1: purge old conversation messages ────────────────────────────────
-- Keeps the last 30 days of history per session.
-- Older messages are never sent to the LLM anyway (planner uses last 12 turns),
-- so keeping them beyond 30 days is pure storage cost with no benefit.

DROP EVENT IF EXISTS purge_old_conversation_messages;

CREATE EVENT purge_old_conversation_messages
  ON SCHEDULE EVERY 1 DAY
  STARTS (CURRENT_DATE + INTERVAL 1 DAY + INTERVAL 2 HOUR)  -- runs at 02:00 nightly
  DO
    DELETE FROM conversation_messages
    WHERE created_at < DATE_SUB(NOW(), INTERVAL 30 DAY);

-- ─── Event 2: purge expired investigation_state rows ────────────────────────
-- investigation_state rows have an expires_at col set to session expiry.
-- Once a session is dead the cache row is worthless — purge it.

DROP EVENT IF EXISTS purge_expired_investigation_state;

CREATE EVENT purge_expired_investigation_state
  ON SCHEDULE EVERY 1 DAY
  STARTS (CURRENT_DATE + INTERVAL 1 DAY + INTERVAL 2 HOUR)
  DO
    DELETE FROM investigation_state
    WHERE expires_at < NOW();
