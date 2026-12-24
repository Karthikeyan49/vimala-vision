-- RV Clothing ERP — ERP standard foundation (docs/ERP-GAP-ANALYSIS.md §11).
--
-- Only what MORE THAN ONE workstream reads or writes lives here; each workstream keeps its own
-- tables in its own migration (014 purchase … 021 admin):
--   parties (KYC)          GST state, PAN, MSME, bank, TDS, opening balance — Purchase, Sales, Accounts
--   party_contacts         several contact people per party — Vendors and Customers screens
--   money_accounts         cash (per counter / office) and bank accounts — Accounts, Counter, HR
--   debit_notes (+ lines)  a vendor debit note (return, rate difference, shortage) — written by
--                          Purchase, read by Accounts (statements, GST, Tally)
--   doc_settlements        what settles an invoice or supplier bill other than a payment (debit /
--                          credit note, TDS, write-off); InvoiceService::refreshPaid adds them up
--   stock_cost_adjustments extra cost put on stock already received (landed cost) — Purchase writes,
--                          Inventory valuation reads
--   item_variants.standard_cost  cost of a piece made here — Costing writes, valuation reads
--   supplier_bills.bill_type / source_*  a bill for goods, job work, a service or an expense

SET NAMES utf8mb4;

-- ── Parties: everything a GST invoice, a statement and a payment need ─────────────────────────
ALTER TABLE `parties`
  ADD COLUMN `pan`              VARCHAR(10)  NULL AFTER `gstin`,
  ADD COLUMN `state_code`       CHAR(2)      NULL COMMENT 'GST state code (33 = Tamil Nadu). NULL: taken from the GSTIN, else the business state' AFTER `pan`,
  ADD COLUMN `gst_registration` ENUM('regular','composition','unregistered','consumer','sez','overseas') NOT NULL DEFAULT 'unregistered' AFTER `state_code`,
  ADD COLUMN `shipping_address` VARCHAR(255) NULL AFTER `pin`,
  ADD COLUMN `msme_type`        ENUM('micro','small','medium') NULL COMMENT 'MSMED Act: pay within 45 days',
  ADD COLUMN `msme_no`          VARCHAR(30)  NULL COMMENT 'Udyam registration number',
  ADD COLUMN `bank_name`        VARCHAR(80)  NULL,
  ADD COLUMN `bank_account`     VARCHAR(30)  NULL,
  ADD COLUMN `bank_ifsc`        VARCHAR(11)  NULL,
  ADD COLUMN `tds_section`      VARCHAR(10)  NULL COMMENT '194C job work, 194Q goods, 194J professional',
  ADD COLUMN `tds_rate`         DECIMAL(5,2) NULL,
  ADD COLUMN `opening_balance`  DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT '+ they owe us (receivable), - we owe them (payable), as on opening_as_of',
  ADD COLUMN `opening_as_of`    DATE         NULL,
  ADD COLUMN `notes`            TEXT         NULL;

UPDATE `parties` SET `gst_registration` = 'regular' WHERE `gstin` IS NOT NULL AND `gstin` <> '';
UPDATE `parties` SET `state_code` = LEFT(`gstin`, 2) WHERE `gstin` REGEXP '^[0-9]{2}' AND `state_code` IS NULL;

CREATE TABLE IF NOT EXISTS `party_contacts` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `party_id`    INT UNSIGNED NOT NULL,
  `name`        VARCHAR(120) NOT NULL,
  `designation` VARCHAR(80)  NULL,
  `phone`       VARCHAR(15)  NULL,
  `email`       VARCHAR(190) NULL,
  `is_primary`  TINYINT(1)   NOT NULL DEFAULT 0,
  `notes`       VARCHAR(255) NULL,
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_party_contacts_party` (`party_id`, `is_primary`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Cash and bank accounts ──────────────────────────────────────────────────────────────────
-- A counter's cash drawer is a cash account tied to its location; the office cash box and each bank
-- account are accounts too. Every money movement (payment, expense, counter cash in / out, salary)
-- names the account it went through, so the cash book and the bank book add up.
CREATE TABLE IF NOT EXISTS `money_accounts` (
  `id`              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `code`            VARCHAR(30)  NOT NULL,
  `name`            VARCHAR(120) NOT NULL,
  `type`            ENUM('cash','bank','upi','card') NOT NULL,
  `location_id`     INT UNSIGNED NULL COMMENT 'cash: the counter or office it sits at',
  `bank_name`       VARCHAR(80)  NULL,
  `account_no`      VARCHAR(30)  NULL,
  `ifsc`            VARCHAR(11)  NULL,
  `opening_balance` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `opening_date`    DATE         NULL,
  `is_active`       TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_money_accounts_code` (`code`),
  KEY `idx_money_accounts_type` (`type`, `is_active`),
  KEY `idx_money_accounts_location` (`location_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `money_accounts` (`code`, `name`, `type`, `location_id`)
  SELECT CONCAT('CASH-', `code`), CONCAT('Cash - ', `name`), 'cash', `id` FROM `locations` WHERE `pos_enabled` = 1;
INSERT IGNORE INTO `money_accounts` (`code`, `name`, `type`) VALUES
  ('CASH-OFFICE', 'Cash - office', 'cash'),
  ('BANK-MAIN',   'Bank - current account', 'bank'),
  ('UPI-MAIN',    'UPI collections', 'upi');

-- ── Vendor debit notes ─────────────────────────────────────────────────────────────────────
-- A debit note lowers what we owe a vendor: goods sent back (a purchase return), a rate charged
-- above the PO, a shortage or a quality claim. It is settled against the vendor's open bills
-- (doc_settlements) or refunded by the vendor. Purchase writes them; Accounts reads them.
CREATE TABLE IF NOT EXISTS `debit_notes` (
  `id`                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `dn_no`              VARCHAR(30)  NOT NULL,
  `supplier_id`        INT UNSIGNED NOT NULL,
  `dn_date`            DATE         NOT NULL,
  `reason`             ENUM('purchase_return','rate_difference','shortage','quality_claim','other') NOT NULL,
  `purchase_return_id` INT UNSIGNED NULL,
  `bill_id`            INT UNSIGNED NULL COMMENT 'the supplier bill it corrects (GST: original invoice)',
  `supplier_bill_no`   VARCHAR(60)  NULL,
  `supplier_bill_date` DATE         NULL,
  `place_of_supply`    CHAR(2)      NULL,
  `taxable`            DECIMAL(14,2) NOT NULL,
  `tax_amount`         DECIMAL(14,2) NOT NULL DEFAULT 0,
  `total`              DECIMAL(14,2) NOT NULL,
  `adjusted`           DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'settled against bills or refunded',
  `status`             ENUM('open','part_adjusted','adjusted','cancelled') NOT NULL DEFAULT 'open',
  `remarks`            TEXT         NULL,
  `cancel_reason`      VARCHAR(255) NULL,
  `created_by`         INT UNSIGNED NULL,
  `created_at`         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_debit_notes_no` (`dn_no`),
  KEY `idx_debit_notes_supplier` (`supplier_id`, `status`),
  KEY `idx_debit_notes_date` (`dn_date`),
  KEY `idx_debit_notes_return` (`purchase_return_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `debit_note_lines` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `debit_note_id` INT UNSIGNED NOT NULL,
  `variant_id`    INT UNSIGNED NULL,
  `description`   VARCHAR(160) NOT NULL,
  `hsn_code`      VARCHAR(10)  NULL,
  `qty`           DECIMAL(14,3) NULL,
  `rate`          DECIMAL(14,2) NULL,
  `tax_rate`      DECIMAL(5,2)  NOT NULL DEFAULT 0,
  `taxable`       DECIMAL(14,2) NOT NULL,
  `tax_amount`    DECIMAL(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_debit_note_lines_note` (`debit_note_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Settlements other than payments ──────────────────────────────────────────────────────────
-- invoices.paid / supplier_bills.paid = posted payment allocations + active settlements below
-- (InvoiceService::refreshPaid). Never write `paid` directly: add a row here, then refresh.
CREATE TABLE IF NOT EXISTS `doc_settlements` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `doc_type`    ENUM('invoice','supplier_bill') NOT NULL,
  `doc_id`      INT UNSIGNED NOT NULL,
  `source_type` ENUM('debit_note','credit_note','tds','write_off','round_off','voucher') NOT NULL,
  `source_id`   INT UNSIGNED NULL,
  `amount`      DECIMAL(14,2) NOT NULL,
  `status`      ENUM('active','reversed') NOT NULL DEFAULT 'active',
  `note`        VARCHAR(255) NULL,
  `created_by`  INT UNSIGNED NULL,
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reversed_by` INT UNSIGNED NULL,
  `reversed_at` DATETIME     NULL,
  PRIMARY KEY (`id`),
  KEY `idx_doc_settlements_doc` (`doc_type`, `doc_id`, `status`),
  KEY `idx_doc_settlements_source` (`source_type`, `source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Stock cost ─────────────────────────────────────────────────────────────────────────────
-- Cost added to stock after it was received (landed cost: freight, loading, transport). Valuation
-- spreads `amount` over `qty_basis` units of the variant received by the source document.
CREATE TABLE IF NOT EXISTS `stock_cost_adjustments` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `variant_id`  INT UNSIGNED NOT NULL,
  `location_id` INT UNSIGNED NULL,
  `lot_no`      VARCHAR(40)  NOT NULL DEFAULT '',
  `source_type` VARCHAR(30)  NOT NULL COMMENT 'landed_cost, revaluation',
  `source_id`   INT UNSIGNED NULL,
  `qty_basis`   DECIMAL(14,3) NOT NULL,
  `amount`      DECIMAL(14,2) NOT NULL,
  `adj_date`    DATE         NOT NULL,
  `created_by`  INT UNSIGNED NULL,
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_stock_cost_adj_variant` (`variant_id`, `adj_date`),
  KEY `idx_stock_cost_adj_source` (`source_type`, `source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `item_variants`
  ADD COLUMN `standard_cost` DECIMAL(14,2) NULL COMMENT 'cost of one unit made here (Costing); purchased stock is valued from receipts';

-- ── Supplier bills: what the bill is for ────────────────────────────────────────────────────
ALTER TABLE `supplier_bills`
  ADD COLUMN `bill_type`   ENUM('goods','job_work','service','expense') NOT NULL DEFAULT 'goods' AFTER `supplier_id`,
  ADD COLUMN `source_type` VARCHAR(30)  NULL COMMENT 'work_order, expense …' AFTER `grn_id`,
  ADD COLUMN `source_id`   INT UNSIGNED NULL AFTER `source_type`;

INSERT IGNORE INTO `document_sequences` (`doc_type`, `prefix`, `next_value`, `padding`) VALUES
  ('debit_note', 'DN-', 1, 5);

-- Defaults for the ERP-standard settings (helpers/Settings.php::EDITABLE); 0 / empty = off.
INSERT IGNORE INTO `settings` (`setting_key`, `setting_value`) VALUES
  ('business_state_code', '33'), ('fy_start_month', '4'), ('print_invoice_copies', '2'), ('print_paper', 'A4'),
  ('po_approval_amount', '0'), ('grn_over_receipt_pct', '0'), ('count_approval_value', '0'),
  ('credit_check_mode', 'warn'), ('pos_cash_out_limit', '0'), ('voucher_validity_days', '90'),
  ('expense_approval_amount', '0'), ('weekly_off_day', '0'), ('work_start_time', '09:30'),
  ('late_after_minutes', '15'), ('pf_pct', '0'), ('esi_pct', '0');
