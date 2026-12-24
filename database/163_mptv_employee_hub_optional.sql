-- MP TV: a staff member who is not a field technician has no hub, and the
-- employees table has to be able to say so.
--
-- THE BUG
--
-- Creating any staff member other than a Field Technician failed with a bare
-- "Internal server error". Five of the six roles — L1 Helpdesk, L2 Technical,
-- L3 Lead, Account Manager and Admin — could not be added to the system at all.
--
-- `employees.hub_id` is INT NOT NULL DEFAULT 0 with a foreign key to `hubs.id`.
-- Only a Field Technician is asked for a hub (§9.2: tickets are assigned by
-- hub, so a technician without one can never be picked). Every other role
-- therefore reached the INSERT with hub_id = 0 — and 0 is not a hub, so the
-- foreign key rejected the row:
--
--   SQLSTATE[23000]: 1452 Cannot add or update a child row: a foreign key
--   constraint fails (`employees`, CONSTRAINT `fk_employees_hub`
--   FOREIGN KEY (`hub_id`) REFERENCES `hubs` (`id`))
--
-- NULL was no escape either, because the column forbids it. There was no value
-- the controller could have written. The column was asserting that every member
-- of staff belongs to a hub, which was never true.
--
-- THE FIX
--
-- Make the column nullable, so "no hub" has a spelling. NULL is the honest one:
-- 0 would be a hub id that does not exist, which is how this started.
--
-- Nothing else has to change to read it. Every query that joins a hub to an
-- employee already uses LEFT JOIN, except one in Mptv::nearestTechnician, and
-- that one is filtered to `staff_role = 'field_technician'` — the role that
-- still must have a hub, enforced in the controller. The API formats the column
-- as (int), so NULL reaches the browser as 0 exactly as it does today, and the
-- Staff list already only warns about a missing hub for technicians.
--
-- No backfill: every existing row points at a real hub (the foreign key saw to
-- that). The UPDATE at the end is only for a database where the constraint was
-- dropped at some point and zeroes got in.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── hub_id becomes optional ─────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND COLUMN_NAME = 'hub_id' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `employees` MODIFY COLUMN `hub_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── and 0, if any ever got in, means "none" ────────────────────────────────
UPDATE `employees` SET `hub_id` = NULL WHERE `hub_id` = 0;
