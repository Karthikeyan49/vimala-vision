-- Migration 191: the picker lists every page, so every page needs a grant.
--
-- WHY
--
-- Access Control offers one badge per module, and the owner reads that list
-- while looking at the sidebar. Five sidebar entries had no badge of their own:
--
--   Operations → Overview     came free with Tickets
--   Operations → Work Board   came free with Tickets
--   Inventory  → Overview     came free with Assets
--   Inventory  → Stock        came free with Items
--   Dashboard  → Mark Attendance   followed the Dashboard grant
--
-- "Show the desk the ticket list but not the Work Board" was not a thing the
-- owner could express, and neither was "let this person count stock without
-- editing the catalogue". Each of those is a page in the menu, so each is now a
-- key in the catalogue.
--
-- ## These four are page grants, not record grants
--
-- Unlike migration 190's five, four of these have no API prefix of their own —
-- the Work Board calls /admin/tickets, Stock calls /admin/products. So the key
-- decides whether the PAGE is shown, and StaffAccess::PAGE_OF caps it at the
-- module whose records it draws: the Work Board can never be more open than
-- Tickets, Stock never more open than Items. Turn the parent off and the page
-- goes with it, whatever its own row says. There is no arrangement of these
-- rows that shows a person a record the parent module refuses them.
--
-- `inventory_overview` is the exception: it has /admin/inventory/dashboard to
-- itself, so hiding that page closes its data too. It is still capped at
-- Assets, which is the grant it used to ride on.
--
-- `dashboard_attendance` is an older key that has been in the catalogue all
-- along; it is seeded here only because it spent a build following the
-- Dashboard grant, and a role that gained the punch card that way must not lose
-- it on the day the badge reappears.
--
-- ## Nobody gains or loses anything today
--
-- A new key defaults to hidden, because absence IS hidden. Left alone this
-- would quietly take five pages away from every role that has them. So each key
-- is seeded from the grant that used to cover it, at the same level, for every
-- role AND for every person carrying their own map (migration 138) — including
-- a level of `hidden`, so a page deliberately taken away from one person cannot
-- come back through the new key.
--
-- Guarded per key: one that already has a row is left alone, so re-running this
-- cannot overwrite a decision somebody has since made on that screen.

-- ── Roles ──────────────────────────────────────────────────────────────────

INSERT INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`, `access_level`)
SELECT s.tenant_id, s.staff_role, n.new_key, s.access_level
  FROM `staff_role_modules` s
  JOIN (
              SELECT 'tickets'   AS from_key, 'operations_overview'  AS new_key
        UNION SELECT 'tickets',                'tickets_workspace'
        UNION SELECT 'machines',               'inventory_overview'
        UNION SELECT 'products',               'stock'
        UNION SELECT 'dashboard',              'dashboard_attendance'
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
-- map at all, so seeding the roles above would not reach them.

INSERT INTO `staff_user_modules` (`tenant_id`, `user_id`, `module_key`, `access_level`)
SELECT s.tenant_id, s.user_id, n.new_key, s.access_level
  FROM `staff_user_modules` s
  JOIN (
              SELECT 'tickets'   AS from_key, 'operations_overview'  AS new_key
        UNION SELECT 'tickets',                'tickets_workspace'
        UNION SELECT 'machines',               'inventory_overview'
        UNION SELECT 'products',               'stock'
        UNION SELECT 'dashboard',              'dashboard_attendance'
       ) n
    ON n.from_key = s.module_key
 WHERE NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_user_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.user_id    = s.user_id
            AND x.module_key = n.new_key
       );
