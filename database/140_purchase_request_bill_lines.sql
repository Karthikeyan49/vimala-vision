-- MP TV: a purchase request becomes the purchase register itself.
-- Run AFTER 105_create_mptv_purchase_requests_table.sql
--
-- The client keeps purchases in one sheet — "PRECIOUS MATERAIL PURCHASE
-- DETAILS" — with a date, a bill number, a description of goods, a quantity
-- with its unit, and then Amount / CGST / SGST / Total. That is the shape of
-- the only purchase record anybody at MP TV actually writes, and it was split
-- across two modules: `purchase_requests` carried the approval flow but no
-- money detail, `asset_purchases` carried the bill but had no lines and no
-- flow. One bill in the sheet spans several rows (G-3246/2023-24 has six), so
-- the bill number belongs on the request and the goods belong on its lines.
-- This migration puts the sheet's columns where they can be one record.
--
-- `amount` is stored, and the unit price is not derived back from it. The
-- sheet's amount is a printed figure on a supplier bill: 90.273 km of OFC at
-- 510042 does not divide into a 2-decimal unit price and multiply back to the
-- same rupee. The bill total is what a GST return has to agree with, so the
-- bill total is what is kept, and any per-unit figure is a display convenience
-- computed from it. `estimated_unit_price` stays for the rows written before
-- today; nothing writes it any more.
--
-- No `total` column, for the reason 105 and 127 both give: the total is always
-- amount + cgst + sgst + igst, and a stored copy is a calculated column that
-- can drift out of step with its own parts.

-- ── The bill number lives on the request: one bill, many lines ──────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests'
      AND COLUMN_NAME = 'bill_no') = 0,
  'ALTER TABLE `purchase_requests`
     ADD COLUMN `bill_no` VARCHAR(60) NOT NULL DEFAULT ''''
       COMMENT ''supplier bill, e.g. G-3150/2023-24 — blank until the goods are billed''',
  'SELECT "purchase_requests.bill_no already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests'
      AND INDEX_NAME = 'idx_purchase_requests_bill') = 0,
  'ALTER TABLE `purchase_requests`
     ADD KEY `idx_purchase_requests_bill` (`tenant_id`, `bill_no`)',
  'SELECT "idx_purchase_requests_bill already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── The goods, the unit, and the money, on the line ────────────────────────
-- Quantity is already split from its unit here (105), which is what the sheet
-- glues together as "10-km" and could never sum.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_request_items'
      AND COLUMN_NAME = 'uom') = 0,
  'ALTER TABLE `purchase_request_items`
     ADD COLUMN `uom` VARCHAR(20) NOT NULL DEFAULT ''''
       COMMENT ''km, nos, mtr — the unit half of the sheet quantity'',
     ADD COLUMN `amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00
       COMMENT ''taxable value of this line as printed on the bill, before GST'',
     ADD COLUMN `cgst` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `sgst` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `igst` DECIMAL(12,2) NOT NULL DEFAULT 0.00
       COMMENT ''interstate supply; the sheet has none but Andhra hubs make it reachable''',
  'SELECT "purchase_request_items money columns already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Carry the old lines forward so no total changes ────────────────────────
-- Every total in the app now reads `amount`. Without this the requests already
-- in the system would all read as zero the moment the new code goes live.
-- Idempotent: once a line has an amount it is never recomputed, and nothing
-- writes `estimated_unit_price` from here on, so a genuinely free line stays
-- free.
UPDATE `purchase_request_items`
   SET `amount` = ROUND(`quantity` * `estimated_unit_price`, 2)
 WHERE `amount` = 0 AND `estimated_unit_price` > 0;

-- The unit the item is already measured in beats an empty box on an old row.
UPDATE `purchase_request_items` i
  JOIN `products` p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
   SET i.`uom` = COALESCE(p.`unit`, '')
 WHERE i.`uom` = '' AND COALESCE(p.`unit`, '') <> '';
