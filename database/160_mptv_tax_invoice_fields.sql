-- MP TV: the fields a tax invoice cannot be printed without.
--
-- WHY
--
-- The desk asked for two documents off a sale: a plain invoice — what the
-- operator was sold and what it came to — and a TAX invoice, which is a legal
-- document with a fixed set of fields. A plain invoice can be printed from what
-- the system already holds. A tax invoice cannot: it needs the buyer's GSTIN,
-- an HSN code per line, and a rate per line, and none of the three existed
-- anywhere.
--
-- ## Why the rate lives on the item and not on the sale
--
-- A sale can carry a set-top box and a reel of cable, and they are not
-- necessarily taxed alike. Putting one rate on the header would force the
-- desk to raise two invoices for one delivery, or to print a wrong one.
--
-- ## Why NULL is not 0
--
-- `gst_rate` is nullable and NULL means "nobody has said" — it falls back to
-- the tenant's default rate at print time. A DEFAULT 0 would silently print a
-- tax invoice showing no tax, which is a worse failure than a rate that has to
-- be filled in: it looks finished.
--
-- ## Intra-state or inter-state is DERIVED, never typed
--
-- CGST+SGST when the buyer's state matches ours, IGST when it does not, and the
-- state is the first two digits of the GSTIN. `mptv_place_of_supply` records
-- MP TV's own state code (33, Tamil Nadu) for the case where our own GSTIN is
-- not filled in yet — without it the document cannot decide which pair of taxes
-- to show, and guessing on a tax document is not an option.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── The buyer ─────────────────────────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND COLUMN_NAME = 'gstin') = 0,
  'ALTER TABLE `operators`
     ADD COLUMN `gstin` VARCHAR(15) NOT NULL DEFAULT ''''
       COMMENT ''the operator''''s GSTIN; blank means unregistered, which is a valid B2C sale''',
  'SELECT "operators.gstin already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── What is being sold: the catalogue half ────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'hsn_code') = 0,
  'ALTER TABLE `products`
     ADD COLUMN `hsn_code` VARCHAR(10) NOT NULL DEFAULT '''' COMMENT ''HSN/SAC for the tax invoice'',
     ADD COLUMN `gst_rate` DECIMAL(5,2) DEFAULT NULL
       COMMENT ''per cent; NULL means fall back to the tenant default, never 0''',
  'SELECT "products.hsn_code already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── and the serialised half ───────────────────────────────────────────────
-- A sold ONT is a line on the same invoice as a reel of cable and needs the
-- same two fields. It carries them on the unit rather than on a catalogue row
-- because a serialised unit has no catalogue row to carry them.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'hsn_code') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `hsn_code` VARCHAR(10) NOT NULL DEFAULT '''',
     ADD COLUMN `gst_rate` DECIMAL(5,2) DEFAULT NULL',
  'SELECT "machines.hsn_code already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Tenant defaults ───────────────────────────────────────────────────────
--
-- The default RATE is not seeded here: `settings.gst_rate` already exists,
-- already defaults to 18, and is already served by AdminSettingsController.
-- Adding a second key for the same number would be two places to change it and
-- one of them would get missed.
--
-- 33 is Tamil Nadu. Used only when MP TV's own GSTIN is blank, so the document
-- can still tell an intra-state sale (CGST + SGST) from an inter-state one
-- (IGST). Guessing that on a tax document is not an option, and refusing to
-- print because a GSTIN field is empty would be worse.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'mptv_place_of_supply', '33');
