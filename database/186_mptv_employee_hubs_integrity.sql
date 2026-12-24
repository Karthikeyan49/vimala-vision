-- MP TV: stop a deleted hub leaving a technician unsaveable.
--
-- ## The bug
--
-- A field technician's record could not be saved at all. Opening the edit page,
-- adding a hub, pressing Save — "Hub not found", 404, nothing written. Nothing
-- on screen explained it, and the hub the user had just picked was perfectly
-- real.
--
-- The refused hub was one they could not see. `employee_hubs` held a link to
-- hub 45, which had been deleted. The edit form seeds its hub picker from
-- `hub_ids`, which included 45; the picker draws a row per hub it can look up,
-- so 45 appeared nowhere and could not be removed; and on save the server ran
-- Mptv::requireHub over every id it was sent and refused the whole request on
-- the one that no longer existed.
--
-- So the API handed the form an id and then rejected the form for sending it
-- back, and the record was permanently uneditable through the UI.
--
-- ## Why the link outlived the hub
--
-- AdminHubController::destroy blocks a delete while operators, customers or
-- technicians still point at the hub — but it counted technicians as
-- `employees.hub_id`, the PRIMARY hub only. Migration 151 added multi-hub
-- coverage in `employee_hubs` and the delete guard was never taught about it.
-- A hub that was nobody's primary, but was secondary coverage for three
-- technicians, therefore deleted cleanly and left three dangling rows.
--
-- `employee_hubs` had no foreign keys at all, so nothing below the application
-- objected either.
--
-- ## What this does
--
--   1. Clears links that already point at a hub or an employee that is gone.
--      Three rows on the client's data (employees 14, 15 and 20 → hub 45).
--   2. Adds the two foreign keys, both ON DELETE CASCADE, so the database
--      cannot hold a dangling link again whatever the application does.
--
-- CASCADE, not RESTRICT, is right for the join table specifically: the guard in
-- AdminHubController is where a delete should be REFUSED and explained to
-- somebody, and it now counts this table (see the same commit). This is the
-- backstop for every other path — a manual DELETE, a future endpoint, a
-- restore — where the alternative to cascading is not "the hub survives" but
-- "the link survives its hub", which is the bug being fixed.

-- ── 1. the orphans already on file ──────────────────────────────────────
DELETE eh FROM `employee_hubs` eh
  LEFT JOIN `hubs` h ON h.`id` = eh.`hub_id` AND h.`tenant_id` = eh.`tenant_id`
 WHERE h.`id` IS NULL;

DELETE eh FROM `employee_hubs` eh
  LEFT JOIN `employees` e ON e.`id` = eh.`employee_id` AND e.`tenant_id` = eh.`tenant_id`
 WHERE e.`id` IS NULL;

-- ── 2. the keys that stop it happening again ────────────────────────────
SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_hubs'
      AND CONSTRAINT_NAME = 'fk_employee_hubs_hub') = 0,
  "ALTER TABLE `employee_hubs`
     ADD CONSTRAINT `fk_employee_hubs_hub`
     FOREIGN KEY (`hub_id`) REFERENCES `hubs` (`id`) ON DELETE CASCADE",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_hubs'
      AND CONSTRAINT_NAME = 'fk_employee_hubs_employee') = 0,
  "ALTER TABLE `employee_hubs`
     ADD CONSTRAINT `fk_employee_hubs_employee`
     FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
