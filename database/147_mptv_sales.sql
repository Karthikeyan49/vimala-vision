-- MP TV: selling an ONT or a set-top box to an operator.
--
-- Header plus lines, and NO stored total. `mptv_sales` carries who bought it
-- and when; `mptv_sale_items` carries what. The amount of a sale is
-- SUM(quantity * unit_price) over its lines, derived on every read — the same
-- rule the purchase requests follow, and the reason a corrected line can never
-- leave a header disagreeing with its own arithmetic.
--
--   payment_mode  'cash'   settled at the counter, nothing owed afterwards.
--                 'credit' the operator owes it — the sale posts a debit to
--                          `mptv_operator_ledger` (migration 148) and shows in
--                          their outstanding balance until it is settled.
--   unit_id       the exact ONT or box that left the building, as a row in
--                 `machines`. Serialised stock is sold by unit, not by count:
--                 "which box does this operator have" has to be answerable
--                 years later, when the warranty claim arrives.
--   product_id    the catalogue line, for a sale of something unserialised.
--                 Exactly one of unit_id / product_id is set per line; the
--                 controller enforces that.

CREATE TABLE IF NOT EXISTS `mptv_sales` (
  `id`           INT(11)     NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)     NOT NULL DEFAULT 1,
  `sale_code`    VARCHAR(40) NOT NULL DEFAULT '' COMMENT 'SAL-0001, auto-generated',
  `operator_id`  INT(11)     NOT NULL,
  `sold_on`      DATE        NOT NULL,
  `payment_mode` VARCHAR(10) NOT NULL DEFAULT 'cash' COMMENT 'cash | credit',
  `status`       VARCHAR(20) NOT NULL DEFAULT 'confirmed' COMMENT 'confirmed | void',
  `notes`        TEXT        DEFAULT NULL,
  `voided_at`    DATETIME    DEFAULT NULL,
  `voided_by`    INT(11)     DEFAULT NULL,
  `void_reason`  VARCHAR(255) DEFAULT NULL,
  `created_by`   INT(11)     DEFAULT NULL,
  `created_at`   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_sales_t_code` (`tenant_id`, `sale_code`),
  KEY `idx_mptv_sales_tenant` (`tenant_id`),
  KEY `idx_mptv_sales_operator` (`operator_id`),
  KEY `idx_mptv_sales_sold_on` (`tenant_id`, `sold_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mptv_sale_items` (
  `id`         INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)       NOT NULL DEFAULT 1,
  `sale_id`    INT(11)       NOT NULL,
  `unit_id`    INT(11)       DEFAULT NULL COMMENT 'machines.id — the serialised ONT or box',
  `product_id` INT(11)       DEFAULT NULL COMMENT 'products.id — unserialised catalogue line',
  `quantity`   DECIMAL(12,3) NOT NULL DEFAULT 1.000,
  `unit_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_sale_items_sale` (`sale_id`),
  KEY `idx_mptv_sale_items_unit` (`unit_id`),
  KEY `idx_mptv_sale_items_tenant` (`tenant_id`),
  CONSTRAINT `fk_mptv_sale_items_sale` FOREIGN KEY (`sale_id`) REFERENCES `mptv_sales` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
