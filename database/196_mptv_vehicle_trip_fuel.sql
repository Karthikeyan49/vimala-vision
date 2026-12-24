-- MP TV: the petrol/oil section of the physical vehicle trip register.
-- Recorded on return, when the trip sheet is completed and the receipt/quantity
-- are known. NULL litres means no quantity was written; zero cost is a real zero.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicle_movements' AND COLUMN_NAME = 'fuel_quantity');
SET @sql := IF(@c = 0,
  "ALTER TABLE `vehicle_movements` ADD COLUMN `fuel_quantity` DECIMAL(10,2) NULL DEFAULT NULL COMMENT 'litres purchased during the trip' AFTER `odometer_end`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicle_movements' AND COLUMN_NAME = 'fuel_cost');
SET @sql := IF(@c = 0,
  "ALTER TABLE `vehicle_movements` ADD COLUMN `fuel_cost` DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'amount paid for fuel during the trip' AFTER `fuel_quantity`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
