-- MP TV: how many of an operator's connections are activated, and how many are
-- deactivated — as NUMBERS the desk types, not as dates.
--
-- WHY
--
-- The operator record already carried `activation_date` and `deactivation_date`:
-- the day this operator was switched on, and the day they were switched off.
-- The detail page printed those two dates under "Internet connections" labelled
-- "Activated" and "Deactivated", which read as though they were counts of
-- connections sitting beside the Total — and that is the figure the client
-- actually wants there. Two different facts had one pair of names.
--
-- So the counts get columns of their own and the dates keep theirs. Both are
-- real and neither replaces the other:
--
--   activated_count / deactivated_count   how many connections are live and how
--        many have been switched off. Typed by the desk, like stb_count.
--   activation_date / deactivation_date   WHEN this operator was switched on and
--        off. Untouched by this migration, still shown, now labelled as dates.
--
-- Deliberately NOT derived from `internet_count`. That column is the sum of the
-- per-provider breakdown (migration 153) and answers "how many lines do they
-- carry"; these answer "how many are running", which the breakdown does not
-- know. Making one a formula over the other would force them to agree when the
-- client's own sheet keeps them apart.
--
-- INT(11) NOT NULL DEFAULT 0, matching stb_count and setup_box_count, so every
-- existing operator reads as zero rather than blank and no backfill is needed.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── activated_count ─────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'activated_count') = 0,
  'ALTER TABLE `operators` ADD COLUMN `activated_count` INT(11) NOT NULL DEFAULT 0 AFTER `internet_count`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── deactivated_count ───────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'deactivated_count') = 0,
  'ALTER TABLE `operators` ADD COLUMN `deactivated_count` INT(11) NOT NULL DEFAULT 0 AFTER `activated_count`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
