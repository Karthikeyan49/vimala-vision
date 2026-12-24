-- MP TV: sever Operators from Customers.
-- Run AFTER 098_alter_mptv_customers.sql and 101_alter_mptv_tickets.sql
--
-- ⚠ DESTRUCTIVE AND IRREVERSIBLE. Take a database snapshot from hPanel first.
--
-- Client decision: an Operator no longer holds a customer list. Every customer
-- becomes one MP TV serves directly, and the ticket's link back to an operator
-- goes with it.
--
-- Measured on the live database on 2026-08-11, BEFORE running this:
--     24 customers — 12 direct, 12 belonging to 5 operators
--     12 tickets   —  6 carrying an operator_id
--     23 recharges — 13 from customers, 10 from operators
--
-- So this converts 12 customers to MP TV Direct and drops the operator link
-- from 6 tickets. That association cannot be recovered afterwards: the columns
-- holding it are dropped. Step 0 writes it to a side table first so the mapping
-- survives as a record even though the relationship does not.
--
-- What this does NOT touch: `operators` itself, and recharge. Operators remain
-- MP TV's clients and MP TV still bills them (req.md §8.1) — all 10 operator
-- recharge rows are untouched.

-- ── 0. Preserve the mapping before destroying it ────────────────────────────
-- Not a backup of the whole table, just the association being dropped. Cheap,
-- and it is the one thing that becomes unanswerable once the columns are gone
-- ("which operator did customer 7 belong to?").
CREATE TABLE IF NOT EXISTS `mptv_severed_operator_links` (
  `id`          INT(11)     NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)     NOT NULL DEFAULT 1,
  `record_type` VARCHAR(20) NOT NULL COMMENT 'customer | ticket',
  `record_id`   INT(11)     NOT NULL,
  `operator_id` INT(11)     NOT NULL,
  `severed_at`  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_severed_record` (`record_type`, `record_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Guarded on the source column still existing, so a re-run does not error and
-- does not append a second copy of the same rows.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'operator_id') > 0,
  'INSERT INTO `mptv_severed_operator_links` (tenant_id, record_type, record_id, operator_id)
     SELECT c.tenant_id, ''customer'', c.id, c.operator_id
       FROM customers c
      WHERE c.operator_id IS NOT NULL AND c.operator_id > 0',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'operator_id') > 0,
  'INSERT INTO `mptv_severed_operator_links` (tenant_id, record_type, record_id, operator_id)
     SELECT t.tenant_id, ''ticket'', t.id, t.operator_id
       FROM tickets t
      WHERE t.operator_id IS NOT NULL AND t.operator_id > 0',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── 1. customers: drop belongs_to and operator_id ───────────────────────────
-- Indexes first: dropping a column that an index covers is slower and, on some
-- MariaDB builds, refuses outright.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_operator') > 0,
  'DROP INDEX `idx_customers_operator` ON `customers`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_belongs_to') > 0,
  'DROP INDEX `idx_customers_belongs_to` ON `customers`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'operator_id') > 0,
  'ALTER TABLE `customers` DROP COLUMN `operator_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'belongs_to') > 0,
  'ALTER TABLE `customers` DROP COLUMN `belongs_to`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── 2. tickets: drop operator_id ────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_operator') > 0,
  'DROP INDEX `idx_tickets_operator` ON `tickets`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'operator_id') > 0,
  'ALTER TABLE `tickets` DROP COLUMN `operator_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- `tickets.raised_by` keeps 'operator' as a legal value. Six live rows were
-- raised that way and re-labelling them would rewrite history that did happen.
