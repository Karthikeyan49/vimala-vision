-- MP TV: a vehicle's papers, and when it was last looked after.
--
-- WHY
--
-- `vehicles` (migration 121) records what a vehicle IS — plate, make, model,
-- which hub it lives at. It records nothing about keeping it legal or keeping
-- it running, and both are things somebody is responsible for:
--
--   insurance_expiry     the date that makes a vehicle illegal to drive, and
--                        the one nobody remembers until it has passed
--   fitness_expiry       the FC, which expires on its own schedule
--
-- SERVICE DATES ARE DELIBERATELY NOT HERE. Migration 142 already gave vehicles
-- `maintenance_required`, `maintenance_frequency`, `last_maintenance_date` and
-- `next_maintenance_date`, stamped by the same helper that schedules a GPON
-- node — so a van and a headend node cannot report their servicing
-- differently. Adding `last_service_date` beside `last_maintenance_date` would
-- be two columns for one fact and one of them would go stale. What was missing
-- was not the dates; it was anywhere on the screen that showed them, and the
-- distance the vehicle has actually run, which is summable from the movement
-- odometer readings migration 121 already records at both ends of every trip.
--
-- The two documents themselves — the insurance certificate and the RC book —
-- ride the existing `attachments` table under entity_type 'vehicle', the same
-- way an operator's Aadhaar does. No new table: a document is a document, and
-- the fourth copy of that machinery is the one that goes wrong.
--
-- ## Why the dates are columns and not read off the certificate
--
-- Because the alerting is the point. "Which vehicles fall out of insurance this
-- month" is a query, and it cannot be a query if the date only exists inside a
-- scanned PDF. The document is the proof; the column is the reminder.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND COLUMN_NAME = 'insurance_expiry') = 0,
  'ALTER TABLE `vehicles`
     ADD COLUMN `insurance_provider`  VARCHAR(120) NOT NULL DEFAULT '''',
     ADD COLUMN `insurance_policy_no` VARCHAR(60)  NOT NULL DEFAULT '''',
     ADD COLUMN `insurance_expiry`    DATE DEFAULT NULL
       COMMENT ''renewal date — the one that makes it illegal to drive'',
     ADD COLUMN `fitness_expiry`      DATE DEFAULT NULL COMMENT ''FC expiry''',
  'SELECT "vehicles.insurance_expiry already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- "What expires in the next thirty days" is the whole point of the columns
-- above, and without these it is a full scan of the fleet every time the
-- dashboard loads.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND INDEX_NAME = 'idx_vehicles_insurance') = 0,
  'CREATE INDEX `idx_vehicles_insurance` ON `vehicles` (`tenant_id`, `insurance_expiry`)',
  'SELECT "idx_vehicles_insurance already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- `attachments` needs no change: entity_type is already free text, and the
-- vehicle slots ('insurance', 'rc_book') are declared in the controller beside
-- the operator's three. Employee Aadhaar and PAN ride the same table under
-- entity_type 'employee' for the same reason.
