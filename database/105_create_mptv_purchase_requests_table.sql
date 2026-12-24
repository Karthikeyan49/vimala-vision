-- MP TV: lean purchase requests (req.md §6.8 — Purchase Request → Purchased →
-- Inventory → Sales Order → Sales). Deliberately NOT the template's vendor/PO/
-- approval/finance procurement stack: MP TV has no Finance module.
-- Run AFTER create_employees.sql and create_products.sql
--
-- NOTE: no `total_amount` column. The PR total is always
--   SUM(quantity * estimated_unit_price) over purchase_request_items
-- — a stored total would be a 3NF-violating calculated column.

CREATE TABLE IF NOT EXISTS `purchase_requests` (
  `id`           INT(11)     NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)     NOT NULL DEFAULT 1,
  `pr_number`    VARCHAR(40) NOT NULL DEFAULT '' COMMENT 'PR-0001, auto-generated',
  `requested_by` INT(11)     NOT NULL COMMENT 'employees.id',
  `request_date` DATE        NOT NULL,
  `status`       VARCHAR(30) NOT NULL DEFAULT 'draft'
                 COMMENT 'draft | submitted | approved | rejected | purchased',
  `notes`        TEXT        DEFAULT NULL,
  `created_at`   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_purchase_requests_t_number` (`tenant_id`, `pr_number`),
  KEY `idx_purchase_requests_tenant` (`tenant_id`),
  KEY `idx_purchase_requests_status` (`tenant_id`, `status`),
  KEY `idx_purchase_requests_employee` (`requested_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `purchase_request_items` (
  `id`                  INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`           INT(11)       NOT NULL DEFAULT 1,
  `purchase_request_id` INT(11)       NOT NULL,
  `product_id`          INT(11)       NOT NULL,
  `quantity`            DECIMAL(14,3) NOT NULL DEFAULT 1.000,
  `estimated_unit_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `notes`               VARCHAR(255)  DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pr_items_tenant` (`tenant_id`),
  KEY `idx_pr_items_pr` (`purchase_request_id`),
  KEY `idx_pr_items_product` (`product_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
