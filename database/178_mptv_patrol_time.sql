-- Migration 178: MP TV patrol time.
-- The time a patrol is planned for, not just the day.
--
-- WHY
--
-- `patrol_days.patrol_date` is a DATE. The detail page has always shown a
-- "Planned time" field, and with no time on the record it had nothing to show —
-- it printed `created_at`, the moment somebody typed the patrol in, which is a
-- different fact wearing the right label. A round planned for Tuesday and
-- entered on Monday evening read as "planned 8:47 pm Monday".
--
-- A round genuinely has a time: the morning sweep and the evening sweep are two
-- different patrols of the same hubs on the same day, and the team is told when
-- to be there. So the time is stored, alongside the date it belongs to.
--
-- NULL, not a default, because most patrols recorded so far were planned as a
-- day's work and never had a time. NULL means "no particular time" and the page
-- says so; a default of 00:00 would invent a midnight round for every patrol
-- already on file.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME   = 'patrol_days'
      AND COLUMN_NAME  = 'patrol_time') = 0,
  'ALTER TABLE `patrol_days` ADD COLUMN `patrol_time` TIME NULL DEFAULT NULL COMMENT ''When the round starts. NULL = no particular time.'' AFTER `patrol_date`',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
