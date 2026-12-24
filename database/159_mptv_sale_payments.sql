-- MP TV: paying for a sale in parts, and by more than one method.
--
-- WHY
--
-- `mptv_sales.payment_mode` is one word for the whole sale: 'cash' means it was
-- settled at the counter and nothing is owed, 'credit' means the whole amount
-- is owed. There is no way to say what actually happens most days — the
-- operator hands over ₹2,000 of a ₹5,400 sale, half of it in cash and half by
-- UPI, and the rest goes on their account.
--
-- Under the old shape that sale had to be recorded as one lie or the other:
-- 'cash' and the ₹3,400 debt vanishes, or 'credit' and the ₹2,000 already
-- collected is invisible until somebody remembers to post a settlement by hand.
--
-- ## Why a table and not two more columns on the sale
--
-- "Multiple methods" is the requirement, and a `paid_amount` + `paid_method`
-- pair can hold exactly one. It also cannot hold the SECOND payment, made a
-- fortnight later against the same sale, which is the normal way a credit sale
-- ends. One row per payment answers all three: how much, by what method, and
-- when — and the sale's paid figure is SUM over them, derived like every other
-- total in this system rather than stored and kept in step by hand.
--
-- ## How this meets the ledger, which is the part that has to be right
--
-- `mptv_operator_ledger` (migration 148) is the balance: SUM(amount) IS what
-- the operator owes, positive when they owe MP TV. The rule this migration
-- keeps is that the LEDGER never double-counts:
--
--   * A sale that is fully paid at the counter posts NOTHING, exactly as
--     before. Nothing is owed, so nothing belongs on a ledger of debts.
--   * A sale with anything outstanding posts the FULL sale as a `sale` debit,
--     and each payment as a `settlement` credit against the same sale. The net
--     is what is owed, and both facts stay visible — which matters, because
--     "they bought ₹5,400 and paid ₹2,000" and "they owe ₹3,400" are different
--     sentences and an auditor wants the first.
--   * A payment recorded LATER posts its own settlement line, so the balance
--     falls the day the money arrives and not the day somebody remembers.
--
-- Voiding a sale reverses every one of those lines, payments included. The
-- reversal is an opposite entry, never a delete: a ledger that forgets is a
-- ledger nobody can audit.
--
-- `ledger_id` is the link that makes the reversal exact rather than a guess at
-- which credit line belonged to which payment.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

CREATE TABLE IF NOT EXISTS `mptv_sale_payments` (
  `id`         INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)       NOT NULL DEFAULT 1,
  `sale_id`    INT(11)       NOT NULL,
  `paid_on`    DATE          NOT NULL,
  `amount`     DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'always positive — this is money coming in',
  `method`     VARCHAR(30)   NOT NULL DEFAULT 'Cash'
               COMMENT 'from dropdown_mptv_payment_method — Cash, UPI, Bank Transfer, Cheque…',
  `reference`  VARCHAR(80)   NOT NULL DEFAULT ''
               COMMENT 'UTR, cheque number, or whatever identifies the transfer',
  `ledger_id`  INT(11)       DEFAULT NULL
               COMMENT 'the mptv_operator_ledger settlement line this posted; NULL when the sale owed nothing',
  `notes`      TEXT          DEFAULT NULL,
  `created_by` INT(11)       DEFAULT NULL,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_sale_pay_sale` (`sale_id`),
  KEY `idx_mptv_sale_pay_tenant` (`tenant_id`, `paid_on`),
  KEY `idx_mptv_sale_pay_ledger` (`ledger_id`),
  -- Deleting a sale outright is not a thing this system does — a sale is
  -- voided. The cascade is here for the same reason the items table has one:
  -- if a row ever does go, its payments must not outlive it as orphans.
  CONSTRAINT `fk_mptv_sale_pay_sale` FOREIGN KEY (`sale_id`)
    REFERENCES `mptv_sales` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The methods list. Migration 156 seeds the same key for vendor payments; this
-- is INSERT IGNORE so whichever migration runs first wins and the other is a
-- no-op. One list, because "how did the money move" has the same answer whether
-- it moved to a vendor or from an operator.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_payment_method', '["Cash","UPI","Bank Transfer","Cheque","Card"]');

-- Back-fill: every sale already marked 'cash' was settled in full at the
-- counter, and that is exactly what a single payment row for the full amount
-- says. Without this, a cash sale recorded last month would show as unpaid the
-- moment this screen goes live, and the desk would chase money it already has.
--
-- Only sales that are still confirmed, and only where no payment row exists —
-- so re-running adds nothing.
INSERT INTO `mptv_sale_payments`
  (`tenant_id`, `sale_id`, `paid_on`, `amount`, `method`, `reference`, `ledger_id`, `notes`)
SELECT s.`tenant_id`, s.`id`, s.`sold_on`,
       (SELECT COALESCE(SUM(li.`quantity` * li.`unit_price`), 0)
          FROM `mptv_sale_items` li WHERE li.`sale_id` = s.`id`),
       'Cash', '', NULL,
       'Back-filled by migration 159 — this sale was recorded as settled at the counter.'
  FROM `mptv_sales` s
 WHERE s.`payment_mode` = 'cash'
   AND s.`status` = 'confirmed'
   AND NOT EXISTS (SELECT 1 FROM `mptv_sale_payments` p WHERE p.`sale_id` = s.`id`)
   -- A zero-value sale needs no payment row, and one would read as a ₹0
   -- receipt somebody would have to explain.
   AND (SELECT COALESCE(SUM(li.`quantity` * li.`unit_price`), 0)
          FROM `mptv_sale_items` li WHERE li.`sale_id` = s.`id`) > 0;

-- Credit sales are deliberately NOT back-filled. They owed the full amount
-- under the old shape and they still do; inventing a payment for them would
-- wipe out debts nobody collected.

-- ── Selling something that is NOT serialised ──────────────────────────────
--
-- A sale line names either a numbered unit or a catalogue product. The unit
-- half already leaves stock — `store()` flips `machines.status` to 'issued' and
-- every "what can we sell" query reads `in_stock`, so a sold box disappears
-- from the shelf the moment it is sold.
--
-- The catalogue half did not. On-hand is derived as
-- `products.stock_qty − consumed − still out`, all of it out of `stock_issues`
-- (see AdminInventoryDashboardController::GONE_SUBQUERY), and a sale wrote
-- nothing there. Fifty metres of cable sold to an operator stayed on the shelf
-- in the system for ever, and the low-stock alert that is supposed to catch it
-- reads the same wrong number.
--
-- The fix is for a sale to write a CLOSED issue — issued and consumed in one
-- act, nothing outstanding — which is exactly the row shape the ticket-material
-- approval already writes for material used on a job. Same ledger, same
-- arithmetic, so on-hand needs no special case for a sale.
--
-- `sale_id` is what makes voiding exact rather than a guess at which issue
-- belonged to which sale, in the same way `ticket_material_id` does for a job.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_issues'
      AND COLUMN_NAME = 'sale_id') = 0,
  'ALTER TABLE `stock_issues`
     ADD COLUMN `sale_id` INT(11) DEFAULT NULL
       COMMENT ''mptv_sales.id this issue was written for, when it was'',
     ADD KEY `idx_stock_issues_sale` (`sale_id`)',
  'SELECT "stock_issues.sale_id already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Sales already recorded are NOT back-filled. Writing consumption rows for them
-- now would drop on-hand by everything ever sold, in one step, on a shelf count
-- that has been physically corrected in the meantime — turning a known
-- overstatement into an unknown understatement. From here forward it is right;
-- what is already there is a stock-take question, not a migration's.
