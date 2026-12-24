-- MP TV: remove Payroll, Salary and the Advance Register.
--
-- ─────────────────────────────────────────────────────────────────────────
--  THIS MIGRATION DESTROYS DATA AND CANNOT BE UNDONE.
--
--  It drops four tables and three columns. Every payslip, every advance and
--  every salary figure recorded against an employee goes with them. There is
--  no backfill and no reverse migration; the only way back is a dump taken
--  before it runs. Take one:
--
--      mysqldump -u USER -p DB payroll employee_advances \
--                payroll_runs payroll_bank_advices > payroll-backup.sql
--
--  Requested explicitly, with the consequence stated, on 2026-08-31.
-- ─────────────────────────────────────────────────────────────────────────
--
-- Nothing references these tables by foreign key — checked before writing this
-- — so the drops need no ordering and leave no orphans behind.
--
-- IMPORTANT, and the reason this file is not the whole job: `migrate.php`
-- applies `create_payroll_extra.sql` from its featureSchemas list, which
-- recreates `payroll_runs` and `payroll_bank_advices` with CREATE TABLE IF NOT
-- EXISTS. Run this migration and then run migrate.php and two of the four
-- tables come straight back, empty. That entry is removed from migrate.php in
-- the same change as this file; if you are cherry-picking this SQL on its own,
-- remove it there too or the drop will not stick.

DROP TABLE IF EXISTS `payroll_bank_advices`;
DROP TABLE IF EXISTS `payroll_runs`;
DROP TABLE IF EXISTS `employee_advances`;
DROP TABLE IF EXISTS `payroll`;

-- The salary terms on the employee record. Guarded individually so a partial
-- earlier run still completes instead of aborting on the first missing column.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND COLUMN_NAME = 'basic_salary') > 0,
  'ALTER TABLE `employees` DROP COLUMN `basic_salary`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND COLUMN_NAME = 'hra') > 0,
  'ALTER TABLE `employees` DROP COLUMN `hra`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND COLUMN_NAME = 'allowances') > 0,
  'ALTER TABLE `employees` DROP COLUMN `allowances`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The grants themselves. Migrations 113 and 129 seeded 'hr_payroll' and
-- 'hr_advances' into the role and per-user module tables; with the modules gone
-- from StaffAccess::MODULES those rows are inert, but they still show up when
-- anybody reads the tables directly and invite the question of why a permission
-- exists for a page that does not. Guarded on the table existing, because a
-- tenant seeded before migration 138 has only the role table.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLES
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_role_modules') > 0,
  'DELETE FROM `staff_role_modules` WHERE `module_key` IN (''hr_payroll'', ''hr_advances'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLES
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_user_modules') > 0,
  'DELETE FROM `staff_user_modules` WHERE `module_key` IN (''hr_payroll'', ''hr_advances'')',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
