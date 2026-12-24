-- MP TV v2 §6.3 / §6.6 / §6.10 — inventory gains three axes.
--   maintenance_frequency  monthly | quarterly | half_yearly (§6.3)
--   inventory_class        asset | stock | spare (§6.10)
--   item_type              ONT | EDL | battery | transformer | ... (§6.6)
-- Defaults preserve the old behaviour: monthly, and everything is stock.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'maintenance_frequency') = 0,
  'ALTER TABLE `machines` ADD COLUMN `maintenance_frequency` VARCHAR(20) NOT NULL DEFAULT ''monthly''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'inventory_class') = 0,
  'ALTER TABLE `machines` ADD COLUMN `inventory_class` VARCHAR(20) NOT NULL DEFAULT ''stock''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'item_type') = 0,
  'ALTER TABLE `machines` ADD COLUMN `item_type` VARCHAR(40) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'idx_machines_class') = 0,
  'CREATE INDEX `idx_machines_class` ON `machines` (`tenant_id`, `inventory_class`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
