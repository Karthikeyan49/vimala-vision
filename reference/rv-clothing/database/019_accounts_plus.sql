-- RV Clothing ERP — Accounts, GST and Tally (docs/ERP-GAP-ANALYSIS.md §7, AC-a … AC-k).
--
--   invoices           customer credit / debit notes without goods (doc_type, source_type 'manual', link to the
--                      invoice they correct, GST place of supply)
--   payments           the cash / bank account the money went through, on-account money, refunds, TDS deducted
--   expenses           categories, expenses (GST input, approval above the limit), recurring (rent)
--   contra / cheques   cash deposited to the bank, cheques received and issued, bank clearance (reconciliation)
--   job-work bills     the work-order receipts billed on a supplier bill (a receipt is billed once)
--   Tally              ledger-name mapping and a log of the files exported
--
-- Parties' opening_balance / opening_as_of already exist (013_erp_foundation.sql).

SET NAMES utf8mb4;

-- ── Customer credit / debit notes ───────────────────────────────────────────────────────────
ALTER TABLE `invoices`
  MODIFY `doc_type`    ENUM('sales','credit_note','debit_note') NOT NULL DEFAULT 'sales',
  MODIFY `source_type` ENUM('dispatch','pos_bill','sales_return','manual') NOT NULL,
  ADD COLUMN `ref_invoice_id`  INT UNSIGNED NULL COMMENT 'a note: the invoice it corrects',
  ADD COLUMN `note_reason`     VARCHAR(30)  NULL COMMENT 'rate_difference, discount, other, bounce_charges, extra_charge …',
  ADD COLUMN `tax_rate`        DECIMAL(5,2) NULL COMMENT 'a manual note: the GST rate on its taxable value',
  ADD COLUMN `place_of_supply` CHAR(2)      NULL COMMENT 'a manual note: GST state code, as on the invoice it corrects',
  ADD COLUMN `remarks`         VARCHAR(255) NULL,
  ADD COLUMN `cancel_reason`   VARCHAR(255) NULL,
  ADD KEY `idx_invoice_ref` (`ref_invoice_id`);

-- ── Payments: account, on-account money, refunds, TDS ───────────────────────────────────────
ALTER TABLE `payments`
  ADD COLUMN `account_id`   INT UNSIGNED NULL COMMENT 'money_accounts: where the money went in or came out of',
  ADD COLUMN `location_id`  INT UNSIGNED NULL COMMENT 'the counter / office the cash was handled at',
  ADD COLUMN `refund_of_id` INT UNSIGNED NULL COMMENT 'a refund of unallocated money: the payment it returns',
  ADD COLUMN `tds_amount`   DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'TDS deducted from a vendor payment (settles the bill beside the cash)',
  ADD KEY `idx_payment_account` (`account_id`, `payment_date`),
  ADD KEY `idx_payment_refund` (`refund_of_id`);

ALTER TABLE `payment_allocations`
  ADD COLUMN `created_by` INT UNSIGNED NULL,
  ADD COLUMN `created_at` DATETIME NULL DEFAULT CURRENT_TIMESTAMP;

-- ── Supplier bills: input credit, job-work billing ──────────────────────────────────────────
ALTER TABLE `supplier_bills`
  ADD COLUMN `itc_eligible` TINYINT(1) NOT NULL DEFAULT 1 COMMENT '0: the GST on this bill is not claimed (blocked credit)',
  ADD KEY `idx_sb_source` (`source_type`, `source_id`);

-- A job worker's bill raised from their work-order receipts: each receipt is billed once.
CREATE TABLE IF NOT EXISTS `job_work_bill_items` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `bill_id`    INT UNSIGNED NOT NULL,
  `receipt_id` INT UNSIGNED NOT NULL COMMENT 'wo_receipts.id',
  `wo_id`      INT UNSIGNED NOT NULL,
  `pcs`        DECIMAL(14,3) NOT NULL,
  `rate`       DECIMAL(14,2) NOT NULL,
  `amount`     DECIMAL(14,2) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_jwbi_receipt` (`receipt_id`),
  KEY `idx_jwbi_bill` (`bill_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Expenses ────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `expense_categories` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `name`         VARCHAR(80)  NOT NULL,
  `tally_ledger` VARCHAR(120) NULL COMMENT 'ledger in Tally; blank: the category name',
  `is_active`    TINYINT(1)   NOT NULL DEFAULT 1,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_expense_category` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `expense_categories` (`name`, `tally_ledger`) VALUES
  ('Rent', 'Rent'), ('Electricity', 'Electricity Charges'), ('Transport & freight', 'Freight & Transport'),
  ('Tea & refreshments', 'Tea & Refreshments'), ('Repairs & maintenance', 'Repairs & Maintenance'),
  ('Stationery & printing', 'Printing & Stationery'), ('Telephone & internet', 'Telephone & Internet Charges'),
  ('Packing material', 'Packing Material'), ('Travel', 'Travelling Expenses'), ('Advertising', 'Advertisement Expenses'),
  ('Bank charges', 'Bank Charges'), ('Professional fees', 'Professional Fees'), ('Miscellaneous', 'Miscellaneous Expenses');

CREATE TABLE IF NOT EXISTS `recurring_expenses` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `category_id`   INT UNSIGNED NOT NULL,
  `description`   VARCHAR(255) NOT NULL,
  `amount`        DECIMAL(14,2) NOT NULL COMMENT 'taxable value each time',
  `tax_rate`      DECIMAL(5,2) NOT NULL DEFAULT 0,
  `day_of_month`  TINYINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '1-28',
  `location_id`   INT UNSIGNED NULL,
  `account_id`    INT UNSIGNED NULL,
  `method`        ENUM('cash','upi','bank','cheque','card') NOT NULL DEFAULT 'bank',
  `vendor_name`   VARCHAR(160) NULL,
  `next_date`     DATE         NOT NULL,
  `end_date`      DATE         NULL,
  `active`        TINYINT(1)   NOT NULL DEFAULT 1,
  `last_generated_on` DATE     NULL,
  `created_by`    INT UNSIGNED NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_recurring_due` (`active`, `next_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `expenses` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `exp_no`        VARCHAR(30)  NOT NULL,
  `expense_date`  DATE         NOT NULL,
  `category_id`   INT UNSIGNED NOT NULL,
  `location_id`   INT UNSIGNED NULL,
  `description`   VARCHAR(255) NOT NULL,
  `taxable`       DECIMAL(14,2) NOT NULL,
  `tax_amount`    DECIMAL(14,2) NOT NULL DEFAULT 0 COMMENT 'GST input on the bill',
  `total`         DECIMAL(14,2) NOT NULL,
  `vendor_party_id` INT UNSIGNED NULL,
  `vendor_name`   VARCHAR(160) NULL,
  `vendor_gstin`  VARCHAR(15)  NULL,
  `bill_no`       VARCHAR(60)  NULL,
  `itc_eligible`  TINYINT(1)   NOT NULL DEFAULT 1,
  `account_id`    INT UNSIGNED NULL,
  `method`        ENUM('cash','upi','bank','cheque','card') NOT NULL DEFAULT 'cash',
  `status`        ENUM('draft','pending_approval','posted','rejected','cancelled') NOT NULL DEFAULT 'posted',
  `approval_id`   INT UNSIGNED NULL,
  `recurring_id`  INT UNSIGNED NULL,
  `cancel_reason` VARCHAR(255) NULL,
  `created_by`    INT UNSIGNED NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_expense_no` (`exp_no`),
  KEY `idx_expense_date` (`expense_date`, `status`),
  KEY `idx_expense_category` (`category_id`),
  KEY `idx_expense_creator` (`created_by`),
  KEY `idx_expense_recurring` (`recurring_id`, `expense_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Contra, cheques, bank clearance ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `contra_entries` (
  `id`              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `contra_no`       VARCHAR(30)  NOT NULL,
  `contra_date`     DATE         NOT NULL,
  `from_account_id` INT UNSIGNED NOT NULL,
  `to_account_id`   INT UNSIGNED NOT NULL,
  `amount`          DECIMAL(14,2) NOT NULL,
  `reference`       VARCHAR(80)  NULL,
  `notes`           VARCHAR(255) NULL,
  `status`          ENUM('posted','cancelled') NOT NULL DEFAULT 'posted',
  `cancel_reason`   VARCHAR(255) NULL,
  `created_by`      INT UNSIGNED NULL,
  `created_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_contra_no` (`contra_no`),
  KEY `idx_contra_date` (`contra_date`),
  KEY `idx_contra_from` (`from_account_id`),
  KEY `idx_contra_to` (`to_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `cheques` (
  `id`             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `direction`      ENUM('in','out') NOT NULL,
  `cheque_no`      VARCHAR(30)  NOT NULL,
  `bank_name`      VARCHAR(80)  NULL,
  `cheque_date`    DATE         NOT NULL COMMENT 'the date on the cheque (post-dated cheques are in the future)',
  `amount`         DECIMAL(14,2) NOT NULL,
  `party_id`       INT UNSIGNED NOT NULL,
  `payment_id`     INT UNSIGNED NULL,
  `account_id`     INT UNSIGNED NULL COMMENT 'the bank account it is deposited to / drawn on',
  `status`         ENUM('received','deposited','cleared','bounced','issued','cancelled') NOT NULL,
  `deposited_on`   DATE         NULL,
  `cleared_on`     DATE         NULL,
  `bounced_on`     DATE         NULL,
  `bounce_reason`  VARCHAR(255) NULL,
  `bounce_charges` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `bounce_note_id` INT UNSIGNED NULL COMMENT 'customer debit note raised for the bounce charges',
  `notes`          VARCHAR(255) NULL,
  `created_by`     INT UNSIGNED NULL,
  `created_at`     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cheque_payment` (`payment_id`),
  KEY `idx_cheque_status` (`direction`, `status`, `cheque_date`),
  KEY `idx_cheque_party` (`party_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A money line (payment, expense, contra …) that the bank statement shows, with the bank's date.
CREATE TABLE IF NOT EXISTS `bank_clearances` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `account_id` INT UNSIGNED NOT NULL,
  `doc_type`   VARCHAR(30)  NOT NULL,
  `doc_id`     INT UNSIGNED NOT NULL,
  `bank_date`  DATE         NOT NULL,
  `created_by` INT UNSIGNED NULL,
  `created_at` DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bank_clearance` (`doc_type`, `doc_id`),
  KEY `idx_bank_clearance_account` (`account_id`, `bank_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Tally ──────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `tally_ledger_map` (
  `map_key`     VARCHAR(40)  NOT NULL COMMENT 'sales, purchase, cgst_out … or account:<money account id>',
  `ledger_name` VARCHAR(120) NOT NULL,
  `updated_by`  INT UNSIGNED NULL,
  `updated_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`map_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `tally_ledger_map` (`map_key`, `ledger_name`) VALUES
  ('sales', 'Sales'), ('sales_return', 'Sales Returns'), ('debit_note_income', 'Other Charges Recovered'),
  ('purchase', 'Purchase'), ('job_work', 'Job Work Charges'), ('services', 'Purchase of Services'),
  ('freight_inward', 'Freight Inward'), ('purchase_return', 'Purchase Returns'),
  ('cgst_out', 'Output CGST'), ('sgst_out', 'Output SGST'), ('igst_out', 'Output IGST'),
  ('cgst_in', 'Input CGST'), ('sgst_in', 'Input SGST'), ('igst_in', 'Input IGST'),
  ('round_off', 'Round Off'), ('tds_payable', 'TDS Payable'),
  ('student_advance', 'Student Advances'), ('exchange_credit', 'Exchange Credit');

CREATE TABLE IF NOT EXISTS `tally_exports` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `from_date`     DATE         NOT NULL,
  `to_date`       DATE         NOT NULL,
  `types`         VARCHAR(160) NOT NULL,
  `voucher_count` INT UNSIGNED NOT NULL DEFAULT 0,
  `total_amount`  DECIMAL(16,2) NOT NULL DEFAULT 0,
  `with_masters`  TINYINT(1)   NOT NULL DEFAULT 0,
  `skipped`       INT UNSIGNED NOT NULL DEFAULT 0,
  `created_by`    INT UNSIGNED NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_tally_exports_period` (`from_date`, `to_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `document_sequences` (`doc_type`, `prefix`, `next_value`, `padding`) VALUES
  ('expense', 'EXP-', 1, 5), ('contra', 'CON-', 1, 5), ('cust_debit_note', 'CDN-', 1, 5), ('jw_bill', 'JWB-', 1, 5);
