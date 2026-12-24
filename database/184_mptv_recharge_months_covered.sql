-- MP TV: how many months a recharge payment actually covers.
--
-- ## The bug this fixes
--
-- A customer eighteen months in arrears pays for seventeen of them. The desk
-- records one payment, and the customer moves to the PAID tab with a month
-- still owing. Nobody chases it, because as far as every screen is concerned
-- they are settled.
--
-- The cause is that the payment was only ever half-recorded. The Record
-- Recharge form asks how many months the money covers, but that number is used
-- for one thing — multiplying the monthly rate to fill in the amount — and is
-- then thrown away. What lands in the table is a single row against a single
-- `period_start`, carrying a large amount and no indication that it settles
-- more than one cycle.
--
-- Everything downstream then reads that row as "this cycle is paid":
--
--   * `unpaid_months` was hard-wired to 0 the moment a paid row existed for the
--     cycle, whatever was owed before it.
--   * `last_paid` took MAX(period_start), so seventeen months of arrears
--     cleared in one go looked identical to one month paid on time.
--   * splitDoneNotDone put the customer in `done` on the row's status alone.
--
-- So the seventeen-month payment and a one-month payment were indistinguishable
-- in the data, and the arrears they left behind were invisible.
--
-- ## What this adds
--
-- `months_covered` — how many billing cycles this one payment settles, counting
-- from its own `period_start`. A payment recorded for March with
-- `months_covered = 17` covers March through the following July, and the
-- customer is in arrears from August, not from March.
--
-- Defaulting to 1 makes every existing row mean exactly what it has always
-- meant: one payment, one cycle. Nothing is reinterpreted retrospectively.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
      AND COLUMN_NAME = 'months_covered') = 0,
  "ALTER TABLE `recharges`
     ADD COLUMN `months_covered` SMALLINT UNSIGNED NOT NULL DEFAULT 1
     COMMENT 'billing cycles this payment settles, counting from period_start'
     AFTER `period_due`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Arrears are read per customer over paid rows, so the index that matters is
-- the one that finds a customer's payments.
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
      AND INDEX_NAME = 'idx_recharges_customer_status_start') = 0,
  "CREATE INDEX `idx_recharges_customer_status_start`
     ON `recharges` (`tenant_id`, `customer_id`, `status`, `period_start`)",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
