-- MP TV: a registration number is known when the vehicle ARRIVES, not when it
-- is ordered.
--
-- THE CHANGE
--
-- The number plate used to be typed onto the Add New Item / Items form the
-- moment a vehicle was raised on a purchase. That is the wrong moment: the
-- vehicle has not been bought from the dealer yet, so the plate being typed was
-- invented or left for later. The registration is now captured at RECEIVING,
-- the same way a machine's serial is (migration 171) — the one moment the
-- vehicle is physically in the yard with its plate on it.
--
-- THE BUG THIS AVOIDS
--
-- `vehicles.registration` is VARCHAR(40) NOT NULL with a UNIQUE index
-- `uq_vehicles_t_reg` on (tenant_id, registration). A vehicle created `on_order`
-- with no plate yet would store '', and the SECOND such vehicle would collide on
-- that unique index with a bare 1062 duplicate-key 500. There was no value to
-- write for "plate not known yet".
--
-- THE FIX
--
-- The same shape as migration 171 for machines.serial_no: make the column
-- NULLABLE, so "no plate yet" has an honest spelling. MySQL's unique index
-- permits any number of NULLs, so many unreceived vehicles coexist; receiving
-- writes the real plate, and the unique index then does its job on real values.
--
-- Nothing that reads the column has to change. Every vehicle already on file has
-- a real registration (the column was NOT NULL, enforcing it), so nothing is
-- nulled by this. The API formats the column as a string, and NULL reaches the
-- browser as "" exactly as an empty plate did.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── registration becomes optional ──────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
                 AND COLUMN_NAME = 'registration' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `vehicles` MODIFY COLUMN `registration` VARCHAR(40) NULL DEFAULT NULL
     COMMENT ''number plate — captured at receiving; NULL while on_order''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── an on_order vehicle with no plate yet stores NULL, not '' ───────────────
UPDATE `vehicles` SET `registration` = NULL
 WHERE `status` = 'on_order' AND (`registration` = '' OR `registration` IS NULL);

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
