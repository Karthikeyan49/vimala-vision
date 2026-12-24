-- MP TV: the ACCEPT step, and the escalation clock that hangs off it.
-- Run AFTER 101_alter_mptv_tickets.sql and 102_create_mptv_ticket_escalations_table.sql
--
-- WHAT CHANGED AND WHY
--
-- The owner's flow is: L1 raises a ticket and puts a Field Technician on it, and
-- NOTHING starts until that technician ACCEPTS the job from their own portal. If
-- they have not accepted within escalation_timer_1_minutes the ticket becomes
-- L2 Technical's problem; if L2 has not resolved it within
-- escalation_timer_2_minutes it becomes the L3 Lead's.
--
-- The old sweep keyed off `first_viewed_at` and `followup_started_at` — both of
-- which a manager could stamp from a desk without the technician having agreed
-- to anything. Opening a page is not accepting a job, so the timer was measuring
-- the wrong event. These three columns record the right one.
--
--   accepted_at              when the assigned technician took the job
--   accepted_by_employee_id  who took it — kept separately from
--                            assigned_employee_id so a later reassignment does
--                            not rewrite who actually accepted
--   accept_due_at            the T1 deadline, stamped at assignment time so a
--                            later change to the setting cannot retroactively
--                            move a deadline somebody was already working to
--   escalated_at             when the ticket LAST escalated. Timer 2 counts from
--                            here, because "L2 did not resolve it in time" can
--                            only be measured from the moment it reached L2.
--
-- Every ALTER is guarded on information_schema so a re-run is a no-op, and the
-- comment text is kept out of the quoted ALTER strings on purpose — see the note
-- at the top of 117_mptv_v2_ticket_resolution.sql for why.

-- ── accepted_at ─────────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'accepted_at') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `accepted_at` DATETIME DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── accepted_by_employee_id ─────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'accepted_by_employee_id') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `accepted_by_employee_id` INT(11) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── accept_due_at ───────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'accept_due_at') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `accept_due_at` DATETIME DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── escalated_at ────────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'escalated_at') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `escalated_at` DATETIME DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill escalated_at for tickets that escalated before this file existed.
-- Without it every already-escalated ticket would look like it escalated "just
-- now" or "never", and the level-2 sweep would either fire on all of them at
-- once or on none. ticket_escalations is the append-only trail, so the first
-- level-1 row IS the moment it reached L2.
UPDATE `tickets` t
   SET t.`escalated_at` = (
         SELECT MIN(e.`created_at`) FROM `ticket_escalations` e
          WHERE e.`ticket_id` = t.`id` AND e.`tenant_id` = t.`tenant_id` AND e.`level` = 1
       )
 WHERE t.`escalation_level` > 0 AND t.`escalated_at` IS NULL;

-- A ticket that escalated but has no trail row (the trail insert is
-- best-effort and never rolls back the business action) still needs a clock.
-- created_at is the honest fallback: it is the earliest moment it could have
-- escalated from.
UPDATE `tickets` SET `escalated_at` = `created_at`
 WHERE `escalation_level` > 0 AND `escalated_at` IS NULL;

-- ── the sweep's index ───────────────────────────────────────────────────────
-- The level-1 pass filters on tenant + status + accepted_at, and the level-2
-- pass on tenant + escalation_level + escalated_at. idx_tickets_escalation
-- already covers (tenant_id, escalation_level, status); this covers the
-- acceptance half so neither pass has to scan the board.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_acceptance') = 0,
  'CREATE INDEX `idx_tickets_acceptance` ON `tickets` (`tenant_id`, `accepted_at`, `accept_due_at`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── status vocabulary ───────────────────────────────────────────────────────
-- `tickets.status` is a VARCHAR(20) with no CHECK, so 'accepted' needs no DDL —
-- Mptv::TICKET_STATUSES is the whitelist and it now carries it. Recorded here
-- so the vocabulary change is findable from the migration that introduced it:
--
--   open → assigned → accepted → in_progress → resolved → closed
--
-- 'assigned' now means "a technician has been named but has not agreed yet",
-- which is precisely the state the T1 timer runs against. Nothing needs
-- rewriting: an existing 'assigned' row with accepted_at NULL reads correctly
-- under the new meaning.
