-- ============================================================
-- Migration 170: an asset gets a name and a unit; a purchase line gets a rate.
--
-- ── machines.name ─────────────────────────────────────────────────────────
--
-- An asset had no name. Every screen that had to show one built it by joining
-- make and model together — "Sunrise SR-2000" — which works until the make is
-- blank, and then the row reads as its serial number. The desk calls the thing
-- a "24-port node", and there was nowhere to write that down.
--
-- Blank by default, and the display still falls back to make + model, so
-- nothing changes for the 21 assets already on file until somebody names one.
--
-- ── machines.unit ─────────────────────────────────────────────────────────
--
-- Stock has always had one (`products.unit`). Assets are bought by the same
-- purchase lines, off the same bills, in the same units — "2 No's", "1 set" —
-- and the line had a unit while the asset it created did not, so the unit was
-- lost the moment the goods were received.
--
-- ── purchase_request_items.gst_rate ───────────────────────────────────────
--
-- The line carried `cgst`, `sgst` and `igst` as AMOUNTS, typed separately. Two
-- boxes for one number: the bill says 18%, and the desk had to divide it by two
-- and type 9% worth of rupees twice, on every line.
--
-- The rate is now the field, and the three amount columns are DERIVED from it
-- on save. They are deliberately kept rather than dropped:
--
--   • The GST returns, the purchase dashboard and ReportCatalog all read
--     cgst/sgst/igst directly. Deriving into the existing columns means every
--     one of them keeps working without being touched.
--   • CGST+SGST versus IGST stays decided by the place of supply, never typed
--     — migration 160 settled that, and guessing on a tax document is not an
--     option.
--
-- Existing rows keep the amounts they were typed with. `gst_rate` is NULL for
-- them, meaning "this line was written before the rate was recorded"; the
-- backfill below recovers the rate wherever the arithmetic is unambiguous, and
-- leaves it NULL where it is not rather than inventing one.
--
-- Guarded per column and idempotent, in the project's usual style.
-- ============================================================

-- ── machines: name and unit ───────────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'name') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `name` VARCHAR(150) NOT NULL DEFAULT ''''
       COMMENT ''what the desk calls it; blank falls back to make + model'',
     ADD COLUMN `unit` VARCHAR(30) NOT NULL DEFAULT ''''
       COMMENT ''the unit it is bought in — nos, set, box''',
  'SELECT "machines.name already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── purchase line: the GST rate ───────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_request_items'
      AND COLUMN_NAME = 'gst_rate') = 0,
  'ALTER TABLE `purchase_request_items`
     ADD COLUMN `gst_rate` DECIMAL(5,2) DEFAULT NULL
       COMMENT ''per cent for the whole line; cgst/sgst/igst are derived from it'',
     ADD COLUMN `rate` DECIMAL(12,2) DEFAULT NULL
       COMMENT ''price of ONE unit; amount = rate x quantity''',
  'SELECT "purchase_request_items.gst_rate already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Recover the rate on existing lines, where it is unambiguous ────────────
--
-- tax / taxable = rate. Only where a taxable amount was actually recorded, and
-- only where the result is one of the rates GST actually has — anything else
-- is a line whose numbers were typed by hand and do not reconcile, and a made-up
-- rate on those would be worse than a blank one.
UPDATE `purchase_request_items`
   SET `gst_rate` = ROUND(((COALESCE(`cgst`,0) + COALESCE(`sgst`,0) + COALESCE(`igst`,0)) / `amount`) * 100, 2)
 WHERE `gst_rate` IS NULL
   AND `amount` > 0
   AND ROUND(((COALESCE(`cgst`,0) + COALESCE(`sgst`,0) + COALESCE(`igst`,0)) / `amount`) * 100, 2)
       IN (0, 0.25, 3, 5, 12, 18, 28);

-- A line with no tax at all is 0%, not "unknown" — it was priced and taxed.
UPDATE `purchase_request_items`
   SET `gst_rate` = 0
 WHERE `gst_rate` IS NULL
   AND `amount` > 0
   AND COALESCE(`cgst`,0) = 0 AND COALESCE(`sgst`,0) = 0 AND COALESCE(`igst`,0) = 0;

-- ── and the unit rate, where the quantity divides cleanly ─────────────────
UPDATE `purchase_request_items`
   SET `rate` = ROUND(`amount` / `quantity`, 2)
 WHERE `rate` IS NULL AND `quantity` > 0 AND `amount` > 0;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
