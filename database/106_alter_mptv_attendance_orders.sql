-- MP TV:
--   attendance_logs → link a GPS session to the ticket it was worked against,
--                     and hold the photo proof uploaded after the fix (req.md §3.1)
--   orders          → a Sales Order may be raised for an Operator, not only a
--                     Direct Customer (req.md §7 with §1.3)
-- Run AFTER create_attendance_logs.sql, create_orders.sql,
--            097_create_mptv_operators_table.sql, 101_alter_mptv_tickets.sql

-- ── attendance_logs ──────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND COLUMN_NAME = 'ticket_id') = 0,
  'ALTER TABLE `attendance_logs`
     ADD COLUMN `ticket_id`        INT(11)      DEFAULT NULL COMMENT ''GPS session worked against this ticket'',
     ADD COLUMN `proof_image_path` VARCHAR(255) DEFAULT NULL COMMENT ''photo uploaded after the fix — req.md §3.1''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND INDEX_NAME = 'idx_attendance_ticket') = 0,
  'CREATE INDEX `idx_attendance_ticket` ON `attendance_logs` (`ticket_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The base table has UNIQUE (tenant_id, employee_id, date), which blocks a
-- technician from working two in-person tickets in one day. Widen it to include
-- the ticket so one row per (employee, date, ticket) is allowed; the general
-- daily-attendance row keeps ticket_id = NULL.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND INDEX_NAME = 'uq_attendance_emp_date') > 0,
  'ALTER TABLE `attendance_logs` DROP INDEX `uq_attendance_emp_date`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND INDEX_NAME = 'idx_attendance_emp_date') = 0,
  'CREATE INDEX `idx_attendance_emp_date` ON `attendance_logs` (`tenant_id`, `employee_id`, `date`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── orders ───────────────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
                 AND COLUMN_NAME = 'operator_id') = 0,
  'ALTER TABLE `orders`
     ADD COLUMN `operator_id` INT(11) DEFAULT NULL COMMENT ''Sales Order raised for an Operator''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- An order may be for an Operator instead of a Customer, so customer_id must be
-- nullable; the base table declares it NOT NULL with an FK.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
                 AND CONSTRAINT_NAME = 'fk_orders_customer') > 0,
  'ALTER TABLE `orders` DROP FOREIGN KEY `fk_orders_customer`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT IS_NULLABLE FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
                 AND COLUMN_NAME = 'customer_id') = 'NO',
  'ALTER TABLE `orders` MODIFY COLUMN `customer_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
                 AND INDEX_NAME = 'idx_orders_operator') = 0,
  'CREATE INDEX `idx_orders_operator` ON `orders` (`operator_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
