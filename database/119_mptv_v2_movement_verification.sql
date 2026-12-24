-- MP TV v2 §6.5 — the machine that comes back must be the one that went out.
-- Stores what was READ off the unit at the counter, not just a pass/fail, so a
-- mismatch can be argued about afterwards with the actual values to hand.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machine_movements' AND COLUMN_NAME = 'verified_make') = 0,
  'ALTER TABLE `machine_movements` ADD COLUMN `verified_make` VARCHAR(120) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machine_movements' AND COLUMN_NAME = 'verified_serial_no') = 0,
  'ALTER TABLE `machine_movements` ADD COLUMN `verified_serial_no` VARCHAR(120) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machine_movements' AND COLUMN_NAME = 'serial_matched') = 0,
  'ALTER TABLE `machine_movements` ADD COLUMN `serial_matched` TINYINT(1) NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

