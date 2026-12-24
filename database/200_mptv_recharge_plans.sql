-- MP TV: recharge plans. A customer is subscribed to one plan, and the plan's
-- amount is the standing monthly figure a recharge renews at — so the desk picks
-- a plan on the customer instead of typing a rupee amount on every recharge.
--
-- A plan is just a name and an amount; the amount is copied onto the customer's
-- recharge_amount when the plan is chosen, so an existing customer keeps its
-- figure and history even if a plan is later renamed or its price changes.

CREATE TABLE IF NOT EXISTS `mptv_recharge_plans` (
  `id`         INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)       NOT NULL DEFAULT 1,
  `name`       VARCHAR(120)  NOT NULL,
  `amount`     DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `is_active`  TINYINT(1)    NOT NULL DEFAULT 1,
  `created_by` INT(11)       DEFAULT NULL,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_recharge_plans_name` (`tenant_id`, `name`),
  KEY `idx_mptv_recharge_plans_active` (`tenant_id`, `is_active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The customer's subscribed plan. NULL means no plan set (older customers keep
-- whatever recharge_amount they already had).
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND COLUMN_NAME = 'plan_id');
SET @sql := IF(@c = 0,
  "ALTER TABLE `customers` ADD COLUMN `plan_id` INT(11) NULL DEFAULT NULL AFTER `recharge_amount`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @i := (SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers' AND INDEX_NAME = 'idx_customers_plan');
SET @sql := IF(@i = 0,
  'ALTER TABLE `customers` ADD KEY `idx_customers_plan` (`tenant_id`, `plan_id`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
