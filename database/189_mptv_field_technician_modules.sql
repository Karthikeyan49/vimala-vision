-- Migration 189: Field Technician joins the module matrix.
--
-- WHY
--
-- Access Control has always listed the modules for four roles and skipped the
-- fifth. The page even said so in a footnote: "Field Technician is not listed:
-- that login runs the fixed technician portal, so no module map applies to it."
--
-- The first half of that is true and stays true — App.tsx hands a technician
-- the /tech portal before the module guard ever runs, so the phone app is not
-- something the owner can switch off from this screen.
--
-- The second half was never true of the API. A technician's requests were
-- checked against the forty-odd route guards that happen to name the role, and
-- that list lives in api/index.php where the owner cannot see it, never mind
-- change it. "Stop technicians raising purchase requests" was a code change and
-- a deploy.
--
-- So `field_technician` is now a configurable role like the rest, and this
-- backfill writes down what those route guards already allowed. Nothing about
-- anybody's access changes on the day this runs: it is the same access, written
-- somewhere it can be read and edited.
--
-- ## How the levels below were decided
--
-- Read off api/index.php, one module at a time:
--
--   `edit` where a guard naming field_technician is on a POST, PUT or DELETE
--   `view` where every such guard is a GET
--
-- so a technician keeps exactly what they could do and loses nothing they had.
--
--   dashboard             view   dashboard-stats, mptv/dashboard*, all GET
--   dashboard_attendance  edit   hr/attendance/check-in and check-out are POST
--   hr_attendance         view   the register itself is GET only for them
--   customers             view   index, facets, show — and /admin/search maps here
--   machines              view   index and show, no writes
--   machine_movements     edit   POST /admin/machine-movements — issuing a unit
--   tickets               edit   store, update, notes, accept, complete, materials
--   hubs                  view   hubs, hubs/map, hubs/nearest, and trunk links
--   job_visits            edit   /admin/attendance check-in, check-out, proof
--   vehicles              edit   POST movements — taking a van out and back
--   stock_issues          edit   POST {id}/return — handing cable back
--   purchase_requests     edit   POST /admin/mptv-purchase-requests
--
-- Modules NOT listed are hidden, which is what they already were: operators,
-- sales, recharges, products, patrols, employees, reports, user_management,
-- settings and asset_purchases have no route a technician can reach.
--
-- Web push (`/admin/web-push/...`) is deliberately absent: it maps to no module
-- at all, so it falls through to its own route guard exactly as before. A
-- technician cannot lose their notifications by being edited on this screen.
--
-- ## Idempotent, and it will not overwrite a decision
--
-- The insert is guarded on the role having NO rows. Once the owner has edited
-- Field Technician even once, re-running this migration leaves their choices
-- alone rather than resetting them to these defaults.

SET @tenant := (SELECT MIN(tenant_id) FROM staff_role_modules);
SET @tenant := COALESCE(@tenant, 1);

SET @already := (
  SELECT COUNT(*) FROM staff_role_modules WHERE staff_role = 'field_technician'
);

INSERT INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`, `access_level`)
SELECT @tenant, 'field_technician', m.module_key, m.access_level
  FROM (
          SELECT 'dashboard'            AS module_key, 'view' AS access_level
    UNION SELECT 'dashboard_attendance',       'edit'
    UNION SELECT 'hr_attendance',              'view'
    UNION SELECT 'customers',                  'view'
    UNION SELECT 'machines',                   'view'
    UNION SELECT 'machine_movements',          'edit'
    UNION SELECT 'tickets',                    'edit'
    UNION SELECT 'hubs',                       'view'
    UNION SELECT 'job_visits',                 'edit'
    UNION SELECT 'vehicles',                   'edit'
    UNION SELECT 'stock_issues',               'edit'
    UNION SELECT 'purchase_requests',          'edit'
  ) m
 WHERE @already = 0;
