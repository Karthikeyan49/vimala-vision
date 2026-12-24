-- MP TV: structured address fields on `customers` and `operators`.
-- Run AFTER 097_create_mptv_operators_table.sql and 098_alter_mptv_customers.sql
--
-- Purely additive. The existing free-text `address` column stays exactly as it
-- is and keeps holding the street part, so no row needs migrating and nothing
-- can be lost. `area` also stays: it is the locality, it is mandatory under
-- req.md §1.9/§1.10, and duplicating it as `city` would leave two fields that
-- disagree the first time somebody edits one of them.
--
-- What is added is only what reports and filters actually need to group by:
-- city, district, state, pincode.
--
-- IMPORTANT — the two tables do NOT start from the same place. `customers` is a
-- template table that already carries `city` and `state` (create_customers.sql,
-- both varchar(80) NULL); `operators` is MP TV's own and carries neither.
-- Verified against the live database before this file was written. Each column
-- is therefore added on its own guard rather than in one block per table, so
-- re-running cannot hit a duplicate-column error and the existing `city` /
-- `state` values on customers are left exactly as they are.
--
-- `state` defaults to Tamil Nadu on operators because every hub MP TV runs is in
-- it. Customers' existing `state` is left NULLable and untouched — backfilling
-- it would invent data for 24 live rows.

-- ── customers: only district + pincode are missing ──────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'district') = 0,
  'ALTER TABLE `customers` ADD COLUMN `district` VARCHAR(120) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'pincode') = 0,
  'ALTER TABLE `customers` ADD COLUMN `pincode` VARCHAR(10) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Reports group by these; without an index a district roll-up scans the table.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_pincode') = 0,
  'CREATE INDEX `idx_customers_pincode` ON `customers` (`tenant_id`, `pincode`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_district') = 0,
  'CREATE INDEX `idx_customers_district` ON `customers` (`tenant_id`, `district`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── operators: all four are missing ─────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'city') = 0,
  'ALTER TABLE `operators` ADD COLUMN `city` VARCHAR(120) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'district') = 0,
  'ALTER TABLE `operators` ADD COLUMN `district` VARCHAR(120) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'state') = 0,
  'ALTER TABLE `operators` ADD COLUMN `state` VARCHAR(120) NOT NULL DEFAULT ''Tamil Nadu''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'pincode') = 0,
  'ALTER TABLE `operators` ADD COLUMN `pincode` VARCHAR(10) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_district') = 0,
  'CREATE INDEX `idx_operators_district` ON `operators` (`tenant_id`, `district`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
