-- Migration 190: five pages get a permission of their own.
--
-- WHY
--
-- Access Control lists what a role may open, and five pages in the sidebar were
-- not on the list. Not because they were forgotten, but because their API sat
-- under a prefix already mapped to a different module, so the page came free
-- with somebody else's grant:
--
--   Trunk Links      opened with Hubs
--   Vendors          opened with Purchase Requests
--   Dues             opened with Sales
--   Box Adjustments  opened with Sales
--   Leave Register   opened with Attendance
--
-- That made real requests impossible to satisfy. "Let the accounts clerk chase
-- what operators owe, but not see every sale" could not be expressed, because
-- Dues WAS Sales. "Let the supervisor check attendance without reading why
-- people asked for leave" could not be expressed either.
--
-- Each of the five has its own route prefix, which is what makes these
-- permissions rather than menu preferences — the server enforces them on the
-- same path map as everything else (StaffAccess::PATH_MAP).
--
-- ## Nobody gains or loses anything today
--
-- A new module key defaults to hidden, because absence IS hidden. Left alone,
-- this change would silently take five pages away from every role that had them
-- — which is the opposite of the intent, and the kind of change that is only
-- noticed when somebody cannot do their job on Monday.
--
-- So each new key is seeded from the grant that used to cover it, at the same
-- level, for every role AND for every person carrying their own map. After this
-- runs, everyone can open exactly what they could open before; the difference
-- is that the owner can now change it.
--
-- Guarded per key: a key that already has rows is left alone, so re-running
-- this cannot overwrite a decision somebody has since made on that screen.

-- ── Roles ──────────────────────────────────────────────────────────────────

INSERT INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`, `access_level`)
SELECT s.tenant_id, s.staff_role, n.new_key, s.access_level
  FROM `staff_role_modules` s
  JOIN (
              SELECT 'hubs'              AS from_key, 'trunk_links'      AS new_key
        UNION SELECT 'purchase_requests',                'vendors'
        UNION SELECT 'sales',                            'operator_dues'
        UNION SELECT 'sales',                            'box_replacements'
        UNION SELECT 'hr_attendance',                    'hr_leave'
       ) n
    ON n.from_key = s.module_key
 WHERE NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_role_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.staff_role = s.staff_role
            AND x.module_key = n.new_key
       );

-- ── People with their own map (migration 138) ──────────────────────────────
-- Someone singled out on the User Management screen does not read the role's
-- map at all, so seeding the roles above would not reach them. Their own rows
-- are copied the same way, including a level of `hidden` — a page deliberately
-- taken away from one person must not come back through the new key.

INSERT INTO `staff_user_modules` (`tenant_id`, `user_id`, `module_key`, `access_level`)
SELECT s.tenant_id, s.user_id, n.new_key, s.access_level
  FROM `staff_user_modules` s
  JOIN (
              SELECT 'hubs'              AS from_key, 'trunk_links'      AS new_key
        UNION SELECT 'purchase_requests',                'vendors'
        UNION SELECT 'sales',                            'operator_dues'
        UNION SELECT 'sales',                            'box_replacements'
        UNION SELECT 'hr_attendance',                    'hr_leave'
       ) n
    ON n.from_key = s.module_key
 WHERE NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_user_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.user_id    = s.user_id
            AND x.module_key = n.new_key
       );
