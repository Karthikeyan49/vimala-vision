-- MP TV: a serial number is known when the asset ARRIVES, not when it is ordered.
--
-- THE CHANGE
--
-- Make and Serial No used to be typed onto the Add New Item form, at the moment
-- a purchase was raised. That is the wrong moment: the box has not been made
-- yet, let alone shipped, so the serial being typed was either invented or left
-- for later on a paper note. The serial is now captured at RECEIVING, per unit,
-- the same way serial-tracked stock already is — which is the one moment the
-- unit is physically in somebody's hand.
--
-- THE BUG THIS AVOIDS
--
-- `machines.serial_no` is VARCHAR(120) NOT NULL DEFAULT '' with a UNIQUE index
-- `uq_machines_t_serial` on (tenant_id, serial_no). An asset created `on_order`
-- with no serial yet would store '', and the SECOND such asset would collide on
-- that unique index with a bare 1062 duplicate-key 500. There was no value the
-- controller could write for "serial not known yet".
--
-- THE FIX
--
-- The same shape as migrations 163 and 169 for the FK columns next door: make
-- the column NULLABLE, so "no serial yet" has an honest spelling. MySQL's unique
-- index permits any number of NULLs, so ten unreceived assets coexist; receiving
-- writes the real serial, and the unique index then does its job on real values.
--
-- Nothing that reads the column has to change. Every asset already on file has a
-- real serial (the column was NOT NULL, enforcing it), so nothing is nulled by
-- this. The API formats the column as a string, and NULL reaches the browser as
-- "" exactly as an empty serial did.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── serial_no becomes optional ─────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND COLUMN_NAME = 'serial_no' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `machines` MODIFY COLUMN `serial_no` VARCHAR(120) NULL DEFAULT NULL
     COMMENT ''captured at receiving, per unit; NULL while on_order''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── an on_order asset with no serial yet stores NULL, not '' ────────────────
-- Only the units still on order: a received asset keeps the serial it was booked
-- in with. '' on an on_order unit is the old default leaking through, and it is
-- exactly the value that would collide on the next insert.
UPDATE `machines` SET `serial_no` = NULL
 WHERE `status` = 'on_order' AND (`serial_no` = '' OR `serial_no` IS NULL);

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
