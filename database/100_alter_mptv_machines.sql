-- MP TV: extend `machines` for inventory tracking (req.md §6)
--   §6.1 expiry date · §6.3 monthly maintenance · §6.7 Make + Serial No compulsory
-- Run AFTER create_machines.sql and 096_create_mptv_hubs_table.sql

SET @mptv_machines_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'serial_no'
);

SET @sql = IF(@mptv_machines_done = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `make`                  VARCHAR(120) NOT NULL DEFAULT '''' COMMENT ''req.md §6.7 compulsory'',
     ADD COLUMN `serial_no`             VARCHAR(120) NOT NULL DEFAULT '''' COMMENT ''req.md §6.7 compulsory'',
     ADD COLUMN `hub_id`                INT(11)      NOT NULL DEFAULT 0,
     ADD COLUMN `expiry_date`           DATE         DEFAULT NULL COMMENT ''req.md §6.1'',
     ADD COLUMN `maintenance_required`  TINYINT(1)   NOT NULL DEFAULT 0 COMMENT ''req.md §6.3'',
     ADD COLUMN `last_maintenance_date` DATE         DEFAULT NULL,
     ADD COLUMN `next_maintenance_date` DATE         DEFAULT NULL COMMENT ''last + 1 month, stamped on save'',
     ADD COLUMN `purchase_request_id`   INT(11)      DEFAULT NULL COMMENT ''PR this unit came in against — req.md §6.8''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- A machine sits in stock before it is issued to a customer, so customer_id
-- must be nullable. The base table declares it NOT NULL with an FK.
SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
     AND CONSTRAINT_NAME = 'fk_machines_customer') > 0,
  'ALTER TABLE `machines` DROP FOREIGN KEY `fk_machines_customer`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT IS_NULLABLE FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'customer_id') = 'NO',
  'ALTER TABLE `machines` MODIFY COLUMN `customer_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- location_name is NOT NULL in the base table; stock units have no location yet.
SET @sql = IF(
  (SELECT IS_NULLABLE FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'location_name') = 'NO',
  'ALTER TABLE `machines` MODIFY COLUMN `location_name` VARCHAR(150) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Default status for a newly inwarded unit is in_stock, not active.
SET @sql = 'ALTER TABLE `machines` MODIFY COLUMN `status` VARCHAR(30) NOT NULL DEFAULT ''in_stock''';
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'uq_machines_t_serial') = 0,
  'CREATE UNIQUE INDEX `uq_machines_t_serial` ON `machines` (`tenant_id`, `serial_no`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'idx_machines_next_maint') = 0,
  'CREATE INDEX `idx_machines_next_maint` ON `machines` (`tenant_id`, `next_maintenance_date`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'idx_machines_expiry') = 0,
  'CREATE INDEX `idx_machines_expiry` ON `machines` (`tenant_id`, `expiry_date`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
