-- MP TV v2 §7.3 — "Return Item: field technician takes the item out and brings it back in."
-- Run AFTER create_products.sql and create_employees.sql
--
-- `machine_movements` already does exactly this for SERIALISED units — one row,
-- one machine, out and back. It cannot do it for the rest of the van: cable is
-- metres, connectors are a handful, and none of it has a serial to match on.
-- §7.3 is about that half, so this is quantity-based rather than unit-based.
--
-- One row per issue, with `qty_returned` growing as material comes back. The
-- outstanding amount is `qty_issued - qty_returned - qty_consumed`, computed
-- never stored — consumed material is legitimately gone, and conflating "used
-- on the job" with "still owed" is how a technician ends up chased for cable
-- they installed.

CREATE TABLE IF NOT EXISTS `stock_issues` (
  `id`           INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)       NOT NULL DEFAULT 1,
  `product_id`   INT(11)       NOT NULL,
  `employee_id`  INT(11)       NOT NULL COMMENT 'technician who took it',
  `ticket_id`    INT(11)       DEFAULT NULL COMMENT 'the job it went out for',
  `qty_issued`   DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `qty_returned` DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `qty_consumed` DECIMAL(14,3) NOT NULL DEFAULT 0.000 COMMENT 'used on the job — gone, not owed',
  `uom`          VARCHAR(20)   NOT NULL DEFAULT 'Piece',
  `issued_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `closed_at`    DATETIME      DEFAULT NULL COMMENT 'NULL = still outstanding',
  `notes`        TEXT          DEFAULT NULL,
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_stock_issue_emp` (`employee_id`, `closed_at`),
  KEY `idx_stock_issue_product` (`product_id`),
  KEY `idx_stock_issue_open` (`tenant_id`, `closed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
