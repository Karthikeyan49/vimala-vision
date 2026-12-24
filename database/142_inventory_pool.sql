-- MP TV: the inventory pool — a unit is created when it is bought, not when
-- somebody gets round to typing it in twice.
-- Run AFTER 121_mptv_v2_vehicles.sql, 118_mptv_v2_inventory_classes.sql and
-- 141_goods_receipts.sql
--
-- Until now a machine was born on the Machines page and a vehicle on the
-- Vehicles page, each asking for a make, a model and a serial number that had
-- already been typed on the purchase. Two records of the same delivery, kept
-- by two different people, disagreeing by the second week.
--
-- So purchase creates the unit and the operational page manages its life:
--
--   Purchase  →  the unit exists, identity known, nothing else
--   Receipt   →  it physically arrived and is available
--   Inward    →  where it is, who has it, when it is next serviced
--
-- `inwarded_at` is what separates the second step from the third. It is an
-- event timestamp, not a status: a unit can be in stock and not yet placed,
-- and "waiting to be inwarded" is a list somebody has to work through.

-- ── Machines: when did somebody finish the operational inward ───────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
      AND COLUMN_NAME = 'inwarded_at') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `inwarded_at` DATETIME DEFAULT NULL
       COMMENT ''when the operational inward was completed — NULL = bought, not yet placed'',
     ADD KEY `idx_machines_inwarded` (`tenant_id`, `inwarded_at`)',
  'SELECT "machines.inwarded_at already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Which delivery brought this unit in. Set on both paths: a machine bought as
-- its own purchase line, and a machine created from a serialised stock line at
-- the moment it is received. It is what lets a receipt booked in by mistake be
-- voided — without it, undoing a receipt would have to guess which units it
-- created from their timestamps.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
      AND COLUMN_NAME = 'goods_receipt_id') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `goods_receipt_id` INT(11) DEFAULT NULL
       COMMENT ''the goods receipt that brought this unit in (migration 141)'',
     ADD KEY `idx_machines_grn` (`goods_receipt_id`)',
  'SELECT "machines.goods_receipt_id already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Every machine already in the table was created through the old Machines form,
-- which is the inward. Backfilled from its own creation time rather than left
-- NULL, or the whole existing fleet would appear on the "waiting to be inwarded"
-- list on the first morning after this ships.
UPDATE `machines` SET `inwarded_at` = `created_at` WHERE `inwarded_at` IS NULL;

-- ── Vehicles: the same three steps, and the maintenance machines already had ─
--
-- v2 §3.5 gave vehicles a registration and a hub and nothing else. A van needs
-- servicing exactly as a GPON node does, and the schedule was only ever built
-- for machines — so the same four columns, the same names, and the same
-- Mptv::nextMaintenanceDate() stamping them, rather than a second scheme that
-- reports differently.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND COLUMN_NAME = 'maintenance_required') = 0,
  'ALTER TABLE `vehicles`
     ADD COLUMN `maintenance_required` TINYINT(1) NOT NULL DEFAULT 0,
     ADD COLUMN `maintenance_frequency` VARCHAR(20) NOT NULL DEFAULT ''monthly''
       COMMENT ''monthly | quarterly | half_yearly — same scale as machines'',
     ADD COLUMN `last_maintenance_date` DATE DEFAULT NULL,
     ADD COLUMN `next_maintenance_date` DATE DEFAULT NULL
       COMMENT ''last + the frequency, stamped on save — never typed by hand'',
     ADD KEY `idx_vehicles_next_maint` (`tenant_id`, `next_maintenance_date`)',
  'SELECT "vehicles maintenance columns already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND COLUMN_NAME = 'purchase_request_id') = 0,
  'ALTER TABLE `vehicles`
     ADD COLUMN `purchase_request_id` INT(11) DEFAULT NULL
       COMMENT ''the purchase this vehicle came in against'',
     ADD COLUMN `purchased_on` DATE DEFAULT NULL
       COMMENT ''the day it was received — §6 wants the purchase date on the vehicle'',
     ADD COLUMN `inwarded_at` DATETIME DEFAULT NULL
       COMMENT ''when the operational details were completed — NULL = bought, not yet set up'',
     ADD KEY `idx_vehicles_pr` (`purchase_request_id`),
     ADD KEY `idx_vehicles_inwarded` (`tenant_id`, `inwarded_at`)',
  'SELECT "vehicles.purchase_request_id already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Same reasoning as machines: everything already in the fleet was entered by
-- hand on the Vehicles page, which is the set-up step.
UPDATE `vehicles` SET `inwarded_at` = `created_at` WHERE `inwarded_at` IS NULL;

-- ── A unit that has been ordered but has not arrived ────────────────────────
--
-- No DDL: both status columns are VARCHAR, and the allowed values live in
-- Mptv::MACHINE_STATUSES and Mptv::VEHICLE_STATUSES where the controllers can
-- give a useful message instead of a truncated-value warning. `on_order` is
-- added there. It matters that it is a real status rather than a NULL date:
-- a machine on order must not be issuable, and a vehicle on order must not be
-- takeable out, and both of those rules already read the status column.
