-- MP TV: a vendor master, and what is owed to each one.
--
-- WHY
--
-- A purchase currently records its supplier as free text on the request
-- (`purchase_requests.vendor`, migration 141). That is enough to print a bill
-- and nothing else: "Sun Cables" and "SUN CABLES " are two suppliers, nobody
-- can be asked what MP TV has bought from one of them this year, and there is
-- nowhere to keep a GSTIN, a phone number or payment terms. The desk asked for
-- a vendor page showing purchases done and credit remaining per vendor — none
-- of that is answerable from a VARCHAR.
--
--   mptv_vendors        the supplier as a record, with the details a bill needs.
--   mptv_vendor_ledger  signed money movements against a vendor.
--
-- The ledger is deliberately the same shape as `mptv_operator_ledger`
-- (migration 148), which is the pattern this codebase already uses for "what is
-- outstanding with this party":
--
--     amount > 0   MP TV owes the vendor more   (a purchase)
--     amount < 0   MP TV owes the vendor less   (a payment)
--
-- so `SUM(amount)` IS the balance and cannot drift from a separately maintained
-- total. `payment_method` is on the row rather than on the vendor, because the
-- desk's question is "what was paid, when, and how" — one vendor is settled by
-- cheque one month and UPI the next, and a column on the vendor could not say so.
--
-- The existing `vendors` table in `create_procurement_phase1.sql` is NOT reused.
-- It is Kynetropo template scaffolding: its primary key is `vendor_id`, it has
-- no `tenant_id` at all, and tenancy is not optional here. Namespaced `mptv_`
-- like every other table this product owns.
--
-- `purchase_requests.vendor` is KEPT. Dropping it would destroy the supplier
-- names already written against historical bills, and it stays as the name as
-- printed — the same call migration 143 made for `pon_amount`.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

CREATE TABLE IF NOT EXISTS `mptv_vendors` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `vendor_code`    VARCHAR(40)   NOT NULL DEFAULT '' COMMENT 'VEN-0001, auto-generated',
  `name`           VARCHAR(150)  NOT NULL,
  `contact_person` VARCHAR(120)  NOT NULL DEFAULT '',
  `phone`          VARCHAR(20)   NOT NULL DEFAULT '',
  `email`          VARCHAR(120)  DEFAULT NULL,
  `gstin`          VARCHAR(20)   NOT NULL DEFAULT '' COMMENT '15 chars when present; a bill needs it',
  `address`        TEXT          DEFAULT NULL,
  `city`           VARCHAR(80)   NOT NULL DEFAULT '',
  `district`       VARCHAR(80)   NOT NULL DEFAULT '',
  `state`          VARCHAR(80)   NOT NULL DEFAULT 'Tamil Nadu',
  `pincode`        VARCHAR(10)   NOT NULL DEFAULT '',
  `payment_terms`  VARCHAR(60)   NOT NULL DEFAULT '' COMMENT 'free text — "30 days", "on delivery"',
  `credit_limit`   DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT '0 = no limit set, not a limit of zero',
  `status`         VARCHAR(20)   NOT NULL DEFAULT 'active' COMMENT 'active | inactive',
  `notes`          TEXT          DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_vendors_t_code` (`tenant_id`, `vendor_code`),
  KEY `idx_mptv_vendors_tenant` (`tenant_id`, `status`),
  KEY `idx_mptv_vendors_name` (`tenant_id`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mptv_vendor_ledger` (
  `id`                  INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`           INT(11)       NOT NULL DEFAULT 1,
  `vendor_id`           INT(11)       NOT NULL,
  `entry_date`          DATE          NOT NULL,
  `kind`                VARCHAR(20)   NOT NULL COMMENT 'purchase | payment | adjustment',
  `amount`              DECIMAL(12,2) NOT NULL DEFAULT 0.00
                        COMMENT 'signed: + MP TV owes more, - owes less',
  `payment_method`      VARCHAR(30)   NOT NULL DEFAULT ''
                        COMMENT 'cash | bank_transfer | upi | cheque | card — payments only',
  `reference`           VARCHAR(60)   NOT NULL DEFAULT '' COMMENT 'bill no., cheque no., UTR',
  `purchase_request_id` INT(11)       DEFAULT NULL,
  `notes`               TEXT          DEFAULT NULL,
  `created_by`          INT(11)       DEFAULT NULL,
  `created_at`          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_vendor_ledger_tenant` (`tenant_id`),
  KEY `idx_mptv_vendor_ledger_vendor` (`tenant_id`, `vendor_id`, `entry_date`),
  KEY `idx_mptv_vendor_ledger_pr` (`purchase_request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── the link from a purchase to its vendor ──────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests'
      AND COLUMN_NAME = 'vendor_id') = 0,
  'ALTER TABLE `purchase_requests`
     ADD COLUMN `vendor_id` INT(11) DEFAULT NULL
       COMMENT ''mptv_vendors.id — NULL on rows raised before the vendor master'',
     ADD KEY `idx_purchase_requests_vendor` (`tenant_id`, `vendor_id`)',
  'SELECT "purchase_requests.vendor_id already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── backfill ────────────────────────────────────────────────────────────────
-- Every supplier name already written on a bill becomes a vendor, so the new
-- dropdown opens with the real list rather than empty and the history links up.
-- Names are trimmed and matched case-insensitively, which is the whole point:
-- "Sun Cables" and "SUN CABLES " have been two suppliers until now.
--
-- The code is derived from the row id rather than a counter, so re-running
-- cannot mint a second code for the same vendor.

INSERT INTO `mptv_vendors` (`tenant_id`, `vendor_code`, `name`, `status`)
SELECT t.tenant_id, '', t.nm, 'active'
  FROM (
    SELECT DISTINCT pr.`tenant_id` AS tenant_id, TRIM(pr.`vendor`) AS nm
      FROM `purchase_requests` pr
     WHERE pr.`vendor` IS NOT NULL AND TRIM(pr.`vendor`) <> ''
  ) t
 WHERE NOT EXISTS (
   SELECT 1 FROM `mptv_vendors` v
    WHERE v.`tenant_id` = t.tenant_id AND LOWER(v.`name`) = LOWER(t.nm)
 );

UPDATE `mptv_vendors`
   SET `vendor_code` = CONCAT('VEN-', LPAD(`id`, 4, '0'))
 WHERE `vendor_code` = '';

UPDATE `purchase_requests` pr
  JOIN `mptv_vendors` v
    ON v.`tenant_id` = pr.`tenant_id`
   AND LOWER(v.`name`) = LOWER(TRIM(pr.`vendor`))
   SET pr.`vendor_id` = v.`id`
 WHERE pr.`vendor_id` IS NULL
   AND pr.`vendor` IS NOT NULL
   AND TRIM(pr.`vendor`) <> '';

-- How a payment to a vendor was made. Creatable from the form like every other
-- MP TV dropdown, so the desk can add one without waiting for a release.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_payment_method', '["Cash","Bank Transfer","UPI","Cheque","Card"]');
