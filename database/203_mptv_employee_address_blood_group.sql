-- MP TV: address + blood group for staff (employees).
--
-- The staff KYC sheet carries a full postal address and a blood group per person,
-- and there was nowhere on the employee record to keep either — the "Address
-- details" that HR maintains had been landing in Notes. These give both a real
-- column, alongside the KYC/bank fields of migration 145.
--
-- Both nullable: they turn up when the sheet is filled, not when the row is first
-- created, same reasoning as every other KYC field here.
--
-- Idempotent: each ADD is guarded on the column already existing, so a re-run is a
-- no-op (mirrors migration 202).

SET @emp_addr_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'address'
);
SET @sql = IF(@emp_addr_done = 0,
  'ALTER TABLE `employees` ADD COLUMN `address` TEXT DEFAULT NULL AFTER `bank_account_name`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @emp_bg_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'blood_group'
);
SET @sql = IF(@emp_bg_done = 0,
  'ALTER TABLE `employees` ADD COLUMN `blood_group` VARCHAR(20) DEFAULT NULL AFTER `address`',
  'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
