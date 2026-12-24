-- ============================================================
-- Migration 168: what an item costs, and what it is taxed at.
--
-- WHY
--
-- The Items page is the one screen that answers "what is this thing" for
-- everything MP TV buys — assets, stock and vehicles. Two of the answers were
-- missing, and they are the two a purchase line needs most:
--
--   Price. `products.unit_price` existed. `machines` and `vehicles` had no
--   price at all, so the cost of an ONT or a bike lived only on whichever
--   purchase line last mentioned it, and adding it to a new purchase meant
--   finding an old one to copy the figure from.
--
--   GST rate. Migration 160 added `hsn_code` + `gst_rate` to `products` and
--   `machines` for the tax invoice. `vehicles` was left out — nothing was sold
--   off it — but the Items page shows the three side by side, and a column
--   that is present on two of three kinds reads as missing data rather than as
--   a deliberate difference.
--
-- WHY NULL AND NOT 0, FOR gst_rate
--
-- Migration 160 settled this and it holds here: NULL means "nobody has said"
-- and falls back to the tenant's default rate at print time. DEFAULT 0 would
-- print a tax invoice showing no tax — a worse failure than a blank, because
-- it looks finished.
--
-- `unit_price` DOES default to 0. An unpriced item is priced on the purchase
-- line, which is where the figure that matters is typed anyway; 0 there means
-- "not recorded yet" and nothing prints it as a legal figure.
--
-- Guarded per column and idempotent, in the project's usual style.
-- ============================================================

-- ── machines: what one unit cost ──────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'unit_price') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `unit_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00
       COMMENT ''indicative cost per unit; the purchase line still carries what was actually paid''',
  'SELECT "machines.unit_price already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── vehicles: price, and the two tax fields the other two kinds have ───────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles' AND COLUMN_NAME = 'unit_price') = 0,
  'ALTER TABLE `vehicles`
     ADD COLUMN `unit_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `hsn_code` VARCHAR(10) NOT NULL DEFAULT '''',
     ADD COLUMN `gst_rate` DECIMAL(5,2) DEFAULT NULL
       COMMENT ''per cent; NULL means fall back to the tenant default, never 0''',
  'SELECT "vehicles.unit_price already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
