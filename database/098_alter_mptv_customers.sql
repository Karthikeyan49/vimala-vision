-- MP TV: extend the base `customers` table for the MSO / LCO model (req.md §1)
-- Run AFTER create_customers.sql, 096_create_mptv_hubs_table.sql,
--            097_create_mptv_operators_table.sql
--
-- Guarded so the file is safe to re-run. `customer_code` is the sentinel column:
-- if it is absent the whole MP TV column set is added in one ALTER.

SET @mptv_customers_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'customer_code'
);

SET @sql = IF(@mptv_customers_done = 0,
  'ALTER TABLE `customers`
     ADD COLUMN `customer_code`     VARCHAR(40)   NOT NULL DEFAULT ''''  COMMENT ''CUS-0001 — unique Customer ID, req.md §1.4'',
     ADD COLUMN `belongs_to`        VARCHAR(20)   NOT NULL DEFAULT ''direct'' COMMENT ''direct | operator — req.md §1.4'',
     ADD COLUMN `operator_id`       INT(11)       DEFAULT NULL COMMENT ''NULL when belongs_to=direct — req.md §1.6'',
     ADD COLUMN `customer_type`     VARCHAR(60)   NOT NULL DEFAULT ''Cable'' COMMENT ''dropdown_options key customer_type'',
     ADD COLUMN `customer_sub_type` VARCHAR(60)   DEFAULT NULL COMMENT ''dropdown_options key customer_sub_type'',
     ADD COLUMN `line_type`         VARCHAR(30)   DEFAULT NULL COMMENT ''local_line | main_line | sub_line — req.md §1.12'',
     ADD COLUMN `is_cctv`           TINYINT(1)    NOT NULL DEFAULT 0 COMMENT ''req.md §1.13'',
     ADD COLUMN `code`              VARCHAR(60)   NOT NULL DEFAULT '''' COMMENT ''req.md §1.10'',
     ADD COLUMN `area`              VARCHAR(150)  NOT NULL DEFAULT '''',
     ADD COLUMN `hub_id`            INT(11)       NOT NULL DEFAULT 0 COMMENT ''req.md §1.8 mandatory'',
     ADD COLUMN `latitude`          DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
     ADD COLUMN `longitude`         DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
     ADD COLUMN `connection_date`   DATE          DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- `email` is NOT NULL in the base table but MP TV customers often have no email.
SET @sql = IF(
  (SELECT IS_NULLABLE FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'email') = 'NO',
  'ALTER TABLE `customers` MODIFY COLUMN `email` VARCHAR(100) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Indexes
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'uq_customers_t_code') = 0,
  'CREATE UNIQUE INDEX `uq_customers_t_code` ON `customers` (`tenant_id`, `customer_code`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_operator') = 0,
  'CREATE INDEX `idx_customers_operator` ON `customers` (`operator_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_hub') = 0,
  'CREATE INDEX `idx_customers_hub` ON `customers` (`hub_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_belongs_to') = 0,
  'CREATE INDEX `idx_customers_belongs_to` ON `customers` (`tenant_id`, `belongs_to`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
