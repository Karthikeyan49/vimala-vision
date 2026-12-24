-- MP TV: make role access something the owner sets, not something we redeploy.
--
-- req.md §5.1 asks for "role-based access control across all modules". That was
-- built as a list of role names compiled into the route guards, which enforces
-- correctly but puts the decision in the source: changing what an Executive
-- Manager may open meant an edit, a build and an upload. The owner is the person
-- who knows who should see Payroll, and they were the one person who could not
-- say so.
--
-- One row per (role, module) that is GRANTED. Absence is denial, so a module
-- added later is closed to everyone until the owner opens it — the same
-- default-deny AdminMiddleware already applies to unannotated routes.
--
-- Field Technician is deliberately not configurable. That role runs on the /tech
-- portal, four screens built around the §3.1 job loop; there is no menu to hide
-- and hiding one of the four would leave the loop unfinishable.

CREATE TABLE IF NOT EXISTS `staff_role_modules` (
  `id`          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT UNSIGNED NOT NULL,
  `staff_role`  VARCHAR(40)  NOT NULL COMMENT 'executive_manager | report_manager',
  `module_key`  VARCHAR(60)  NOT NULL COMMENT 'see StaffAccess::MODULES',
  `created_at`  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- Makes a repeated grant a no-op rather than a duplicate row, so the save
  -- endpoint can be written as delete-then-insert without a race leaving two.
  UNIQUE KEY `uq_role_module` (`tenant_id`, `staff_role`, `module_key`),
  KEY `idx_tenant_role` (`tenant_id`, `staff_role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed exactly what the hardcoded lists granted the day this shipped, so
-- deploying the feature changes nobody's access. The owner moves it from here.
INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'executive_manager', m FROM (
  SELECT 'dashboard' AS m UNION ALL SELECT 'operators'         UNION ALL
  SELECT 'customers'       UNION ALL SELECT 'tickets'          UNION ALL
  SELECT 'hubs'            UNION ALL SELECT 'machines'         UNION ALL
  SELECT 'machine_movements' UNION ALL SELECT 'purchase_requests' UNION ALL
  SELECT 'recharges'       UNION ALL SELECT 'employees'        UNION ALL
  SELECT 'job_visits'      UNION ALL SELECT 'hr_attendance'    UNION ALL
  SELECT 'hr_payroll'      UNION ALL SELECT 'hr_advances'      UNION ALL
  SELECT 'reports'
) AS seed;

INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'report_manager', m FROM (
  SELECT 'dashboard' AS m UNION ALL SELECT 'operators'         UNION ALL
  SELECT 'customers'       UNION ALL SELECT 'tickets'          UNION ALL
  SELECT 'hubs'            UNION ALL SELECT 'recharges'        UNION ALL
  SELECT 'hr_attendance'   UNION ALL SELECT 'reports'
) AS seed;
