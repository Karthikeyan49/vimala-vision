-- MP TV: a sales order can be to a CUSTOMER, not only an operator.
--
-- Operators were severed from customers (migration 116) and only operators had
-- a dues ledger (mptv_operator_ledger, migration 148). The desk sells to walk-in
-- customers too, so a sale now names EITHER an operator OR a customer — exactly
-- one — and the customer's balance is kept in the SAME ledger, keyed by
-- customer_id instead of operator_id (the owner's call: reuse operator dues for
-- both rather than stand up a second ledger).
--
-- So on both tables operator_id becomes nullable and a nullable customer_id is
-- added beside it; the application guarantees exactly one is set per row.
--
-- Idempotent: MariaDB honours IF NOT EXISTS on ADD COLUMN/KEY, and re-MODIFYing
-- a column that is already nullable is a no-op. Safe to run repeatedly.

ALTER TABLE `mptv_sales`
  MODIFY COLUMN `operator_id` INT(11) NULL;
ALTER TABLE `mptv_sales`
  ADD COLUMN IF NOT EXISTS `customer_id` INT(11) NULL AFTER `operator_id`;
ALTER TABLE `mptv_sales`
  ADD KEY IF NOT EXISTS `idx_mptv_sales_customer` (`customer_id`);

ALTER TABLE `mptv_operator_ledger`
  MODIFY COLUMN `operator_id` INT(11) NULL;
ALTER TABLE `mptv_operator_ledger`
  ADD COLUMN IF NOT EXISTS `customer_id` INT(11) NULL AFTER `operator_id`;
ALTER TABLE `mptv_operator_ledger`
  ADD KEY IF NOT EXISTS `idx_mptv_op_ledger_customer` (`tenant_id`, `customer_id`, `entry_date`);
