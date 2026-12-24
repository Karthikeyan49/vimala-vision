-- MP TV: asset_purchases — the "PRECIOUS MATERAILS" register from the client's
-- Google Sheet ("PRECIOUS MATERAIL PURCHASE DETAILS"). Capital equipment bought
-- against a supplier bill: OFC cable, stay wire, and the like.
-- Run AFTER 105_create_mptv_purchase_requests_table.sql
--
-- This is NOT the purchase_requests pipeline. A PR is a request that may be
-- approved and later purchased; these are bills that have already been paid,
-- most of them years old. Forcing them through a request/approval flow they
-- never went through would invent history.
--
-- No `total` column, for the same reason 105 has no `total_amount`: the total is
-- always amount + cgst + sgst + igst and a stored copy is a 3NF-violating
-- calculated column that can silently disagree with its own parts.
--
-- Quantity is split into a number and a unit because the sheet writes it as one
-- string ("10-km", "1-km") and "10" cannot be summed while it is glued to "km".

CREATE TABLE IF NOT EXISTS `asset_purchases` (
  `id`            INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)       NOT NULL DEFAULT 1,
  `purchase_code` VARCHAR(40)   NOT NULL DEFAULT '' COMMENT 'PM-0001, auto-generated',
  `purchase_date` DATE          NOT NULL,
  `bill_no`       VARCHAR(60)   NOT NULL DEFAULT '' COMMENT 'supplier bill, e.g. G-3150/2023-24',
  `description`   VARCHAR(255)  NOT NULL DEFAULT '' COMMENT 'description of goods',
  `quantity`      DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `uom`           VARCHAR(20)   NOT NULL DEFAULT '' COMMENT 'km, nos, mtr — the unit half of the sheet quantity',
  `amount`        DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'taxable value, before GST',
  `cgst`          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `sgst`          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `igst`          DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'interstate supply; the sheet has none but Andhra hubs make it reachable',
  `vendor`        VARCHAR(150)  DEFAULT NULL,
  `notes`         TEXT          DEFAULT NULL,
  `created_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_asset_purchases_t_code` (`tenant_id`, `purchase_code`),
  KEY `idx_asset_purchases_tenant` (`tenant_id`),
  KEY `idx_asset_purchases_date` (`tenant_id`, `purchase_date`),
  KEY `idx_asset_purchases_bill` (`tenant_id`, `bill_no`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
