-- ============================================================
-- Migration 187: what an item COST to buy, kept apart from what it SELLS for.
--
-- WHY
--
-- The Items form asked one "Price" question and one "GST %". For stock that is
-- two different figures wearing one label: what MP TV pays the supplier (with
-- the tax the supplier charges) and what the operator is billed (with the tax
-- on the sale). `unit_price` + `gst_rate` were doing the selling job all along —
-- they drive the Stock "Selling price" column, the sale line rate, and the tax
-- invoice — so the buying figures get their own columns rather than overloading
-- those two.
--
--   buy_price     — what one unit cost to buy. Sits beside `unit_price` (sell).
--   buy_gst_rate  — the GST the SUPPLIER charged. Sits beside `gst_rate` (sale).
--
-- WHY NULL AND NOT 0, FOR buy_gst_rate
--
-- The same rule migration 160 settled for `gst_rate`: NULL means "nobody has
-- said" and the tenant default answers; a stored 0 reads as genuinely nil-rated.
-- `buy_price` DOES default to 0 — an unpriced item is 0 "not recorded yet",
-- exactly as `unit_price` does.
--
-- Both `products` (counted stock, catalogue) and `machines` (the serialised
-- units the Stock page edits) get the pair, so a box and a reel of cable answer
-- the buying question the same way. Guarded per table and idempotent, in the
-- project's usual style: safe to re-run.
-- ============================================================

-- ── products: the catalogue half ──────────────────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'buy_price') = 0,
  'ALTER TABLE `products`
     ADD COLUMN `buy_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00
       COMMENT ''what one unit cost to buy; the purchase line still carries what was actually paid'',
     ADD COLUMN `buy_gst_rate` DECIMAL(5,2) DEFAULT NULL
       COMMENT ''GST the supplier charged, per cent; NULL means fall back to the tenant default, never 0''',
  'SELECT "products.buy_price already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── machines: the serialised half the Stock page edits ────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'buy_price') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `buy_price` DECIMAL(12,2) NOT NULL DEFAULT 0.00
       COMMENT ''what this unit cost to buy'',
     ADD COLUMN `buy_gst_rate` DECIMAL(5,2) DEFAULT NULL
       COMMENT ''GST the supplier charged, per cent; NULL falls back to the tenant default, never 0''',
  'SELECT "machines.buy_price already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
