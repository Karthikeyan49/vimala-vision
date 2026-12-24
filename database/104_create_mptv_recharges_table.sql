-- MP TV: recharges — MP TV collects ONLY from Direct Customers and from
-- Operators. An Operator's own customers are never billed by MP TV. (req.md §8.1)
-- Run AFTER 097_create_mptv_operators_table.sql and 098_alter_mptv_customers.sql
--
-- customer_id / operator_id use 0 (not NULL) for "not applicable" so the UNIQUE
-- key actually enforces one recharge per payer per period — MySQL treats NULLs
-- as distinct and a nullable column would silently allow duplicates.

CREATE TABLE IF NOT EXISTS `recharges` (
  `id`           INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)       NOT NULL DEFAULT 1,
  `payer_type`   VARCHAR(20)   NOT NULL COMMENT 'customer | operator',
  `customer_id`  INT(11)       NOT NULL DEFAULT 0 COMMENT '0 when payer_type = operator. MUST be a belongs_to=direct customer',
  `operator_id`  INT(11)       NOT NULL DEFAULT 0 COMMENT '0 when payer_type = customer',
  `period_month` CHAR(7)       NOT NULL COMMENT 'YYYY-MM',
  `amount`       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `paid_on`      DATE          DEFAULT NULL,
  `method`       VARCHAR(30)   NOT NULL DEFAULT 'cash' COMMENT 'cash | upi | bank | cheque | other',
  `status`       VARCHAR(20)   NOT NULL DEFAULT 'pending' COMMENT 'pending | paid',
  `reference_no` VARCHAR(80)   DEFAULT NULL,
  `notes`        TEXT          DEFAULT NULL,
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_recharges_payer_period`
    (`tenant_id`, `payer_type`, `customer_id`, `operator_id`, `period_month`),
  KEY `idx_recharges_tenant` (`tenant_id`),
  KEY `idx_recharges_period` (`tenant_id`, `period_month`, `status`),
  KEY `idx_recharges_customer` (`customer_id`),
  KEY `idx_recharges_operator` (`operator_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
