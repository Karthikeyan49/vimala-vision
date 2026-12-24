-- Minutes a check-out fell short of the configured end of the working day.
--
-- Until now the register measured lateness and nothing else, because there was
-- no end of day to measure against: `hr_day_start_minutes` was a hard-coded
-- 9*60 inside AdminHrAttendanceController and no end time existed at all. With
-- the day now configurable (start, end and grace, in Settings), the other half
-- of a short day becomes a real figure and needs somewhere to live.
--
-- Guarded so a re-run is a no-op — see 163 for the same pattern.
SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance'
      AND COLUMN_NAME = 'early_minutes') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `early_minutes` INT(11) NOT NULL DEFAULT 0 AFTER `late_minutes`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
