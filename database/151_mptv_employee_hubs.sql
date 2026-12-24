-- MP TV: a field technician can serve more than one hub ("org").
--
-- employees.hub_id stays the PRIMARY hub — every existing query (technician
-- suggestion §9.3, same-hub grouping, "no hub mapped") keeps using it unchanged.
-- This table records the FULL set of hubs a technician is mapped to; the primary
-- is also stored here so the set is complete in one place. Only field
-- technicians get more than one; other roles keep a single hub (or none).
--
-- No FK constraints — this codebase enforces referential integrity in
-- application code (see the operators/hubs tables). Unique (tenant, employee,
-- hub) so a hub cannot be listed twice for the same person.

CREATE TABLE IF NOT EXISTS `employee_hubs` (
  `id`          INT(11) NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11) NOT NULL DEFAULT 1,
  `employee_id` INT(11) NOT NULL,
  `hub_id`      INT(11) NOT NULL,
  `created_at`  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_employee_hubs` (`tenant_id`, `employee_id`, `hub_id`),
  KEY `idx_employee_hubs_employee` (`employee_id`),
  KEY `idx_employee_hubs_hub` (`hub_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Backfill: every technician's existing single hub becomes their first mapping,
-- so the new table is not empty for anyone already in the system. INSERT IGNORE
-- makes the backfill safe to re-run.
INSERT IGNORE INTO `employee_hubs` (`tenant_id`, `employee_id`, `hub_id`)
SELECT `tenant_id`, `id`, `hub_id` FROM `employees` WHERE `hub_id` > 0;
