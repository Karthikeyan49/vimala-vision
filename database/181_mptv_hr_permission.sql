-- MP TV: "permission" — a few hours off, not a day's leave.
--
-- ## The gap this closes
--
-- Somebody asks for two hours on Thursday morning to go to a bank. Their
-- manager says yes. Until now the register had two words for that day and
-- neither was true:
--
--   `present` — says nothing happened, so the two hours are invisible and the
--               shortfall shows up later as unexplained missing hours.
--   `leave`   — says they were off all day, which burns a whole day of a paid
--               quota for two hours and reads on every report as a full
--               absence.
--
-- So a granted permission was recorded as a lie either way, and the only place
-- it existed truthfully was in somebody's memory.
--
-- ## The shape chosen
--
-- A permission is a leave request measured in HOURS on ONE day, not a second
-- kind of record. It goes through the same submit → approve → attendance
-- pipeline, with the same approver and the same audit columns, because it is
-- the same decision by the same person — only smaller. Keeping it on
-- `hr_leave_requests` is what makes "who accepted it, and when" answerable for
-- a permission exactly the way it already is for leave.
--
--   duration_unit    'day' (everything that exists today) or 'hour'.
--   requested_hours  set only when the unit is 'hour'; NULL for a day leave.
--
-- `requested_days` stays authoritative for balance arithmetic. A permission
-- writes 0 into it deliberately: an hour off does not spend a day of quota, and
-- the balance ledger must not be told otherwise.
--
-- On the attendance side, `permission` becomes a real status. The person WAS at
-- work — the check-in is genuine and stays — so unlike `leave` this status sits
-- alongside a real check-in rather than replacing it, and `permission_hours`
-- records how much of the day was excused.

-- ── hr_leave_requests: how long, in what unit ───────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_leave_requests'
      AND COLUMN_NAME = 'duration_unit') = 0,
  "ALTER TABLE `hr_leave_requests`
     ADD COLUMN `duration_unit` ENUM('day','hour') NOT NULL DEFAULT 'day'
     COMMENT 'day = leave; hour = permission' AFTER `requested_days`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_leave_requests'
      AND COLUMN_NAME = 'requested_hours') = 0,
  "ALTER TABLE `hr_leave_requests`
     ADD COLUMN `requested_hours` DECIMAL(5,2) NULL
     COMMENT 'hours excused; NULL unless duration_unit = hour' AFTER `duration_unit`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── hr_attendance: the status, and how much of the day it covers ────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance'
      AND COLUMN_NAME = 'permission_hours') = 0,
  "ALTER TABLE `hr_attendance`
     ADD COLUMN `permission_hours` DECIMAL(4,2) NULL
     COMMENT 'hours excused by an approved permission' AFTER `late_minutes`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The status column is a VARCHAR with the allowed values written in its
-- comment rather than an ENUM, so this is the whole change: the comment is the
-- only place the vocabulary was recorded, and it was missing a word.
ALTER TABLE `hr_attendance`
  MODIFY COLUMN `status` VARCHAR(20) NOT NULL DEFAULT 'present'
  COMMENT 'present | absent | half_day | leave | permission | week_off | holiday';

-- ── A leave type to file permissions against ───────────────────────────────
-- Unpaid and zero-quota by design: a permission is time excused, not time
-- drawn down from an allowance, and giving it a quota would invent a limit
-- nobody has agreed. It exists so a permission has a type to point at and so
-- it can be filtered for on its own.
INSERT INTO `hr_leave_types` (`tenant_id`, `name`, `annual_quota`, `is_paid`, `is_active`)
SELECT t.`tenant_id`, 'Permission', 0.00, 1, 1
  FROM (SELECT DISTINCT `tenant_id` FROM `hr_leave_types`
        UNION SELECT 1) AS t
 WHERE NOT EXISTS (
   SELECT 1 FROM `hr_leave_types` x
    WHERE x.`tenant_id` = t.`tenant_id` AND x.`name` = 'Permission');
