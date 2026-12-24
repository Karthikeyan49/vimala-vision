-- MP TV: turn a one-shot "record a sale" into a sales-order lifecycle.
--
-- A sale used to be created already `confirmed`, with stock consumed and the
-- money taken in the same act. The desk wants the real chain a sale runs
-- through instead:
--
--   draft  (Sales Order)  ->  confirmed  ->  invoiced  ->  closed
--
-- - draft:     the order is written down; nothing has left the shelf yet.
-- - confirmed: stock is consumed (the units become the operator's) and the
--              whole amount posts to the operator's ledger as owed. Payments are
--              recorded against the order from here on.
-- - invoiced:  an invoice is raised — a TAX invoice or a plain one, chosen at
--              the moment — and its number is stamped on the order.
-- - closed:    the order is done.
--
-- This migration only WIDENS the table: existing rows (status 'confirmed' or
-- 'void') keep meaning exactly what they meant, and the five new columns are
-- null until the new flow fills them. Idempotent — safe to re-run.

-- status column comment, for the next reader of the schema.
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'invoice_kind');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `invoice_kind` VARCHAR(10) NULL DEFAULT NULL COMMENT 'tax | normal — chosen when the order is invoiced' AFTER `status`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'invoice_no');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `invoice_no` VARCHAR(40) NULL DEFAULT NULL COMMENT 'INV-0001 (tax) or BILL-0001 (plain), stamped at invoicing' AFTER `invoice_kind`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'confirmed_at');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `confirmed_at` DATETIME NULL DEFAULT NULL AFTER `invoice_no`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'invoiced_at');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `invoiced_at` DATETIME NULL DEFAULT NULL AFTER `confirmed_at`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'closed_at');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `closed_at` DATETIME NULL DEFAULT NULL AFTER `invoiced_at`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
