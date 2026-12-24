-- MP TV: commercial fields that belong to the sales order itself.
--
-- - bill_number is MP TV's permanent internal bill reference. It is allocated
--   from the already race-safe SAL/PR document sequence, so it never depends on
--   a supplier's invoice number and is never re-used when an invoice is revoked.
-- - discount_amount is an order-level discount in rupees. The gross line value
--   remains derived; net = gross - discount.
-- - mptv_sale_items.gst_rate freezes the rate agreed on this order line. Reading
--   it later from the item master would rewrite an old order when the catalogue
--   rate changes.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'bill_number');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `bill_number` VARCHAR(40) NULL DEFAULT NULL AFTER `sale_code`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'discount_amount');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sales` ADD COLUMN `discount_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `payment_mode`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sale_items' AND COLUMN_NAME = 'gst_rate');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_sale_items` ADD COLUMN `gst_rate` DECIMAL(5,2) NULL DEFAULT NULL AFTER `unit_price`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests' AND COLUMN_NAME = 'internal_bill_number');
SET @sql := IF(@c = 0,
  "ALTER TABLE `purchase_requests` ADD COLUMN `internal_bill_number` VARCHAR(40) NULL DEFAULT NULL AFTER `pr_number`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Existing document codes already carry the correct permanent sequence.
UPDATE `mptv_sales`
   SET `bill_number` = CONCAT('SB-', LPAD(CAST(SUBSTRING_INDEX(`sale_code`, '-', -1) AS UNSIGNED), 4, '0'))
 WHERE (`bill_number` IS NULL OR `bill_number` = '') AND `sale_code` LIKE 'SAL-%';

UPDATE `purchase_requests`
   SET `internal_bill_number` = CONCAT('PB-', LPAD(CAST(SUBSTRING_INDEX(`pr_number`, '-', -1) AS UNSIGNED), 4, '0'))
 WHERE (`internal_bill_number` IS NULL OR `internal_bill_number` = '') AND `pr_number` LIKE 'PR-%';

SET @i := (SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND INDEX_NAME = 'uq_mptv_sales_bill_number');
SET @sql := IF(@i = 0,
  'ALTER TABLE `mptv_sales` ADD UNIQUE KEY `uq_mptv_sales_bill_number` (`tenant_id`, `bill_number`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @i := (SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND INDEX_NAME = 'uq_mptv_sales_invoice_no');
SET @sql := IF(@i = 0,
  'ALTER TABLE `mptv_sales` ADD UNIQUE KEY `uq_mptv_sales_invoice_no` (`tenant_id`, `invoice_no`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @i := (SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests' AND INDEX_NAME = 'uq_purchase_internal_bill');
SET @sql := IF(@i = 0,
  'ALTER TABLE `purchase_requests` ADD UNIQUE KEY `uq_purchase_internal_bill` (`tenant_id`, `internal_bill_number`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
