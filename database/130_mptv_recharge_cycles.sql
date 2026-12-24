-- MP TV: per-customer recharge cycles.
-- Run AFTER 128_mptv_recharge_direct_customers_only.sql
--
-- Until now a recharge was a CALENDAR MONTH: `period_month` CHAR(7) holding
-- 'YYYY-MM', with `uq_recharges_customer_period (tenant_id, customer_id,
-- period_month)` saying one recharge per customer per month. That works for a
-- customer billed on a fixed date, and it cannot represent the other cycle the
-- client asked for — every 30 days — because two 30-day cycles can both land
-- inside one calendar month (1 January and 31 January) and collide on that key.
--
-- So the cycle moves off the month and onto the DATE it starts:
--
--   customers.billing_cycle        'monthly_date' | 'rolling_30'
--   customers.billing_day          1..28, the day of the month for monthly_date
--   customers.billing_anchor_date  where the first rolling cycle began
--   customers.recharge_amount      the standing monthly figure
--
--   recharges.period_start         the day the cycle covered begins
--   recharges.period_due           the day payment is due
--
-- WHY `billing_day` IS CAPPED AT 28, not 31: a customer billed on the 30th has
-- no 30th in February. Every workaround (bill on the 28th, bill on the 1st of
-- March, skip the month) is a decision the client has not made, so the column
-- refuses to record the question. 1-28 is representable in every month.
--
-- WHY `period_month` STAYS. It is redundant once `period_start` exists, and it
-- is kept deliberately: the dashboard, AdminRechargeController::summary() and
-- the §10.2 report all GROUP BY it, and re-keying those is not part of this
-- change. It is DERIVED from period_start on write, never entered. Do not
-- "normalise" it away without moving those three consumers first.
--
-- ORDER MATTERS, twice over:
--   1. The columns must exist and be BACKFILLED before the new unique key is
--      created, or every existing row has period_start = NULL/'0000-00-00' and
--      the index collides on them.
--   2. The old key must be dropped before the new one is added, because both
--      constrain the same rows and the old one is the looser of the two.
--
-- Existing data on production: 13 recharge rows, all calendar-month. Each gets
-- period_start = the 1st of its period_month and period_due = the last day of
-- it, which is exactly what "one recharge per customer per month" meant. No row
-- changes meaning; the same fact is simply written as a date range.

-- ── customers: how this customer is billed ─────────────────────────────────

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'billing_cycle') = 0,
  'ALTER TABLE `customers` ADD COLUMN `billing_cycle` VARCHAR(20) NOT NULL DEFAULT ''monthly_date''
     COMMENT ''monthly_date = a fixed day each month | rolling_30 = every 30 days''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'billing_day') = 0,
  'ALTER TABLE `customers` ADD COLUMN `billing_day` TINYINT UNSIGNED NOT NULL DEFAULT 1
     COMMENT ''1-28. Day of the month for monthly_date. Capped at 28 so February always has it.''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'billing_anchor_date') = 0,
  'ALTER TABLE `customers` ADD COLUMN `billing_anchor_date` DATE DEFAULT NULL
     COMMENT ''Start of the first rolling cycle. NULL for monthly_date customers.''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'recharge_amount') = 0,
  'ALTER TABLE `customers` ADD COLUMN `recharge_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00
     COMMENT ''The standing figure this customer pays each cycle. 0 = not set.''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Existing customers keep the behaviour they already had: billed on the 1st of
-- the month, which is what a calendar-month recharge meant.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'billing_day') > 0,
  'UPDATE `customers` SET `billing_day` = 1 WHERE `billing_day` NOT BETWEEN 1 AND 28',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── recharges: the cycle a payment covers, as dates ────────────────────────

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND COLUMN_NAME = 'period_start') = 0,
  'ALTER TABLE `recharges` ADD COLUMN `period_start` DATE NOT NULL DEFAULT ''1970-01-01''
     COMMENT ''First day of the cycle this payment covers. The uniqueness key.''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND COLUMN_NAME = 'period_due') = 0,
  'ALTER TABLE `recharges` ADD COLUMN `period_due` DATE NOT NULL DEFAULT ''1970-01-01''
     COMMENT ''Day payment is due. Drives the follow-up list.''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- BACKFILL — must run before the new unique key exists.
--
-- Guarded on the sentinel default rather than on the column existing, so a
-- re-run does not overwrite dates that later rows legitimately set themselves.
-- CONCAT(period_month, '-01') turns '2026-08' into '2026-08-01'; LAST_DAY()
-- gives the month end, which is what the old key's "one per month" implied.
UPDATE `recharges`
   SET `period_start` = DATE(CONCAT(`period_month`, '-01')),
       `period_due`   = LAST_DAY(DATE(CONCAT(`period_month`, '-01')))
 WHERE `period_start` = '1970-01-01'
   AND `period_month` REGEXP '^[0-9]{4}-[0-9]{2}$';

-- ── swap the uniqueness rule ───────────────────────────────────────────────

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'uq_recharges_customer_period') > 0,
  'DROP INDEX `uq_recharges_customer_period` ON `recharges`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'uq_recharges_customer_cycle') = 0,
  'CREATE UNIQUE INDEX `uq_recharges_customer_cycle` ON `recharges` (`tenant_id`, `customer_id`, `period_start`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The follow-up list asks "whose payment is due on or before <date>", which
-- without this scans every recharge MP TV has ever taken.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'idx_recharges_due') = 0,
  'CREATE INDEX `idx_recharges_due` ON `recharges` (`tenant_id`, `period_due`, `status`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND INDEX_NAME = 'idx_customers_billing') = 0,
  'CREATE INDEX `idx_customers_billing` ON `customers` (`tenant_id`, `status`, `billing_cycle`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
