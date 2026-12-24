-- MP TV §5.1 — permissions per PERSON, not only per role.
--
-- `staff_role_modules` answers "what may an L2 Technical open". That is the
-- right default and stays the default, but it cannot answer the question the
-- owner actually asks at the moment of creating a login: "what may THIS person
-- open". Two L2 Technicals at different hubs are not the same job, and the only
-- way to express that until now was to invent a role.
--
-- One row per (user, module) that the owner has decided about. Unlike the role
-- table, `hidden` is stored EXPLICITLY here rather than being absence. That
-- matters: absence has to keep meaning "nobody has set this person up
-- individually — follow their role", and a person whose every module is hidden
-- would otherwise be indistinguishable from a person nobody has touched, and
-- would silently inherit the role's full access.
--
-- So the rule is:
--   no rows at all  → this login follows its role's grants (existing behaviour)
--   any rows        → this login's own map decides, hidden rows included
--
-- Nothing is seeded on purpose. Every login that exists today has no rows and
-- therefore keeps exactly the access it has right now; the owner moves a person
-- off their role's default by editing them in User Management.

CREATE TABLE IF NOT EXISTS `staff_user_modules` (
  `id`           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT UNSIGNED NOT NULL,
  `user_id`      INT UNSIGNED NOT NULL COMMENT 'users.user_id of the staff login',
  `module_key`   VARCHAR(60)  NOT NULL COMMENT 'see StaffAccess::MODULES',
  `access_level` ENUM('hidden','view','edit') NOT NULL DEFAULT 'edit'
                 COMMENT 'hidden = cannot open; view = read only; edit = read and write',
  `created_at`   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- Makes a repeated grant a no-op rather than a duplicate row, so the save
  -- endpoint can be written as delete-then-insert without a race leaving two.
  UNIQUE KEY `uq_user_module` (`tenant_id`, `user_id`, `module_key`),
  KEY `idx_tenant_user` (`tenant_id`, `user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
