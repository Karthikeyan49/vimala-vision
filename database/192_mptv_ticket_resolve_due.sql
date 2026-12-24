-- 192 — resolve-SLA: escalate a job the technician ACCEPTED but did not RESOLVE
--
-- Migration 135 gave tickets an ACCEPT deadline (accept_due_at): a technician
-- who does not accept within escalation_timer_1_minutes is escalated to L2. But
-- the moment they accepted, escalationSweep() lost sight of the ticket — Level 1
-- required accepted_at IS NULL, and Level 2 required Level 1 first, so a job a
-- technician accepted and then sat on never escalated at all.
--
-- This adds the missing half: a RESOLVE deadline, stamped when the job is
-- accepted (accepted_at + escalation_timer_2_minutes). The sweep now escalates
-- an accepted job past that deadline to L2 Technical, and from there the
-- existing Level-2 timer carries it to L3 Lead — the same ladder, now reachable
-- from the accepted path too.
--
-- Written to the row, not derived, for the same reason accept_due_at is: a
-- later change to the timer must not move a deadline somebody is already
-- working to. Cleared when a job is handed to someone else or unassigned.
--
-- Idempotent: guarded ADD COLUMN, and a backfill that only touches accepted,
-- still-open rows that have no deadline yet.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
      AND COLUMN_NAME = 'resolve_due_at') = 0,
  "ALTER TABLE `tickets`
     ADD COLUMN `resolve_due_at` DATETIME NULL
     COMMENT 'accepted_at + resolve timer; escalates an accepted-but-unresolved job'
     AFTER `accept_due_at`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill accepted, still-open jobs so an already-accepted ticket is covered
-- from the first sweep after deploy. Uses the configured resolve timer, with the
-- same 60-minute default the code falls back to.
SET @resolve_timer := (
  SELECT COALESCE(MAX(CAST(setting_value AS UNSIGNED)), 60)
    FROM settings WHERE setting_key = 'escalation_timer_2_minutes'
);

UPDATE tickets
   SET resolve_due_at = DATE_ADD(accepted_at, INTERVAL @resolve_timer MINUTE)
 WHERE accepted_at IS NOT NULL
   AND resolve_due_at IS NULL
   AND status NOT IN ('resolved','closed');
