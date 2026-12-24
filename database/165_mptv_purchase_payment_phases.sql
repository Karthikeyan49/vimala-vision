-- ============================================================
-- Migration 165: phase-wise payment plan for a purchase request.
--
-- A supplier bill is regularly settled in stages — "40% advance, 40% on
-- delivery, 20% after installation". mptv_vendor_ledger records money that HAS
-- MOVED (kind = purchase | payment | adjustment) and nothing else, so the
-- arrangement itself lived only in someone's head: the purchase detail page had
-- no payment section at all, and nothing anywhere could say what falls due next.
--
-- WHY A SEPARATE TABLE, not a new ledger `kind`:
-- every balance query on mptv_vendor_ledger sums `amount` to work out what MP TV
-- owes. A planned phase is not money — adding it as a ledger row would reduce
-- the vendor balance for a payment nobody has made, and every one of those
-- queries would have to learn to exclude it. This table holds ONLY the plan.
--
-- Settling a phase writes a real kind='payment' row to mptv_vendor_ledger
-- carrying this purchase_request_id, and stores that row's id here. So there is
-- still exactly one source of truth for money, the vendor balance keeps working
-- untouched, and a phase can never claim to be paid without a ledger entry
-- behind it.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS.
-- ============================================================

CREATE TABLE IF NOT EXISTS `mptv_purchase_payment_phases` (
  `id`                  INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`           INT(11)       NOT NULL DEFAULT 1,
  `purchase_request_id` INT(11)       NOT NULL,
  `seq`                 INT(11)       NOT NULL DEFAULT 1 COMMENT 'Display / due order, 1-based',
  `label`               VARCHAR(80)   NOT NULL COMMENT 'Advance | On delivery | Final …',
  `amount`              DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `due_date`            DATE          DEFAULT NULL COMMENT 'NULL = agreed but undated',
  `payment_method`      VARCHAR(30)   NOT NULL DEFAULT ''
                        COMMENT 'Planned mode: cash | bank_transfer | upi | cheque | card',
  `notes`               VARCHAR(255)  DEFAULT NULL,

  -- Set when the phase is settled. The ledger row is the proof of payment; this
  -- is only the pointer to it, so deleting that row leaves the phase unpaid
  -- rather than falsely settled.
  `ledger_entry_id`     INT(11)       DEFAULT NULL,
  `paid_on`             DATE          DEFAULT NULL,

  `created_by`          INT(11)       DEFAULT NULL,
  `created_at`          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME      DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_pp_tenant` (`tenant_id`),
  KEY `idx_mptv_pp_pr`     (`tenant_id`, `purchase_request_id`, `seq`),
  KEY `idx_mptv_pp_due`    (`due_date`),
  KEY `idx_mptv_pp_ledger` (`ledger_entry_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
