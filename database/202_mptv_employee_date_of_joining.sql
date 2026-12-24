-- MP TV: date of joining for staff (employees).
--
-- Captured on the Employee create/edit form beside date of birth. Nullable — it
-- is not always known when a record is first entered, and refusing to save an
-- employee because their start date has not been confirmed would just get them
-- entered with a placeholder (same reasoning as the KYC dates in migration 145).
--
-- Idempotent: guarded on the column already existing, so a re-run is a no-op.

SET @mptv_emp_doj_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'date_of_joining'
);

SET @sql = IF(@mptv_emp_doj_done = 0,
  'ALTER TABLE `employees` ADD COLUMN `date_of_joining` DATE DEFAULT NULL AFTER `date_of_birth`',
  'SELECT 1');

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
