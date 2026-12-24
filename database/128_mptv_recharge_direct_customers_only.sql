-- MP TV: recharge is for direct customers only.
-- Run AFTER 116_sever_mptv_operators_from_customers.sql
--
-- req.md §8.1 had MP TV collecting from Direct Customers AND Operators, and the
-- recharges table was shaped around that: a `payer_type` discriminator with a
-- `customer_id`/`operator_id` pair, exactly one of which was ever set. The
-- client has since corrected the rule — operators are never billed — which
-- leaves `payer_type` holding one possible value and `operator_id` holding 0.
-- Both are dropped here rather than left as columns that can only lie.
--
-- The UNIQUE key goes with them. It spread "one recharge per payer per month"
-- across three columns, two of which are being removed; the replacement states
-- the surviving rule directly: one recharge per customer per month.
--
-- ORDER MATTERS. The DELETE must happen before the DROP. Drop the columns first
-- and every operator recharge silently becomes a customer recharge pointing at
-- customer_id 0, and the new UNIQUE key then collides on them.

-- Operator recharges. On the live database these are 10 rows belonging to the
-- OPR-0001..OPR-0005 demo operators seeded by 109_seed_mptv_demo_data.sql — no
-- real collection history is lost. Guarded on the column existing so a re-run
-- after the DROP is a no-op rather than an error.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND COLUMN_NAME = 'payer_type') > 0,
  'DELETE FROM `recharges` WHERE `payer_type` = ''operator''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The old key must go before its columns can.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'uq_recharges_payer_period') > 0,
  'DROP INDEX `uq_recharges_payer_period` ON `recharges`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'idx_recharges_operator') > 0,
  'DROP INDEX `idx_recharges_operator` ON `recharges`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND COLUMN_NAME = 'payer_type') > 0,
  'ALTER TABLE `recharges` DROP COLUMN `payer_type`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND COLUMN_NAME = 'operator_id') > 0,
  'ALTER TABLE `recharges` DROP COLUMN `operator_id`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- What the rule actually is, now that there is only one kind of payer.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'uq_recharges_customer_period') = 0,
  'CREATE UNIQUE INDEX `uq_recharges_customer_period` ON `recharges` (`tenant_id`, `customer_id`, `period_month`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
