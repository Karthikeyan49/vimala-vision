-- MP TV: staff roles the owner can add, without a deploy.
--
-- ## Why this table exists
--
-- The role on a staff record was a closed list of six, written into
-- `Mptv::STAFF_ROLES` and enforced with a 422 in AdminEmployeeController. The
-- desk asked for a seventh — "let us add our own and have it saved for next
-- time" — and the honest answer was that a freely typed role would have been
-- rejected on save, and if it had somehow been stored it would have granted
-- nothing, because module access hangs off the role key in
-- `staff_role_modules`.
--
-- So a custom role is not a label. It is a role key that has to survive four
-- separate checks: the employee form's validation, the attendance filter's
-- validation, the middleware's list of roles that may reach the admin API, and
-- the permission matrix that decides what it opens. This table is what those
-- four checks read so the answer is the same everywhere.
--
-- ## What is NOT in here
--
-- The six built-in roles. They stay in code, where the ticket lifecycle
-- (`StaffAccess::TICKET_ACTIONS`) and the /tech portal already name them
-- individually. Seeding them here would create a second, editable copy of a
-- list that other code still reads from the first one, and the two would drift.
-- A custom role is therefore always exactly what the owner typed, and deleting
-- every row in this table returns the system to how it shipped.
--
-- ## What a new role can do on the day it is created
--
-- Nothing. It is created with no rows in `staff_role_modules`, and an empty
-- module map is default-deny in AdminMiddleware — every /admin path it is
-- mapped to returns 403 until the owner ticks a box in Access Control. That is
-- deliberate: a role that arrived with access nobody chose would be a way to
-- grant permissions by typing a name into a dropdown.

CREATE TABLE IF NOT EXISTS `staff_roles` (
  `id`         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT UNSIGNED NOT NULL,
  -- Matches `employees`.`staff_role` and `staff_role_modules`.`staff_role`
  -- exactly. A wider column here would let a key be created that cannot be
  -- stored on the record it is meant for.
  `role_key`   VARCHAR(40)  NOT NULL COMMENT 'slug, as stored on employees.staff_role',
  `label`      VARCHAR(60)  NOT NULL COMMENT 'what the owner typed, shown wherever the role is read',
  `created_by` INT UNSIGNED NULL,
  `created_at` TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- The key is the identity. Two roles with the same slug would be one role
  -- with two labels as far as every permission check is concerned.
  UNIQUE KEY `uq_staff_role_key` (`tenant_id`, `role_key`),
  KEY `idx_staff_roles_tenant` (`tenant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
