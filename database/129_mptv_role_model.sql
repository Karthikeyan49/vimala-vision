-- MP TV: the §5.2/§5.3 role model, finally answered by the client.
-- Run AFTER 113_create_mptv_staff_role_modules_table.sql
--
-- The old four-role model (executive_manager / report_manager /
-- field_technician / admin) was a stand-in: §5.2 and §5.3 contradicted §2.3–2.5
-- and the client had never resolved it. They have now:
--
--   l1_helpdesk      raises tickets; adds operators, customers, hubs, patrol
--                    days; marks inventory in and out. Cannot diagnose.
--   l2_technical     starts diagnosis, assigns a technician, resolves. Runs
--                    job visits and vehicles. Cannot raise a ticket.
--   l3_lead          the whole ticket flow, plus everything L2 reaches.
--   account_manager  the back office — inventory, recharge, payroll,
--                    advances, reports, settings. No tickets, no CRM.
--   admin            unchanged, all access.
--
-- `field_technician` is deliberately untouched. The client was explicit that a
-- technician is a separate login: they run the fixed /tech portal on a phone
-- and never enter the admin shell, so they sit outside this role set.
--
-- NOTE ON THE TICKET FLOW. L1 and L2 are NOT cumulative tiers on tickets — the
-- client's words were "l1 should able only raise ticket, l2 can only start to
-- diagnose it and able to resolve". The lifecycle is split by stage, so module
-- access alone cannot express it; the verb-level rule lives in
-- StaffAccess::TICKET_ACTIONS and is enforced in AdminTicketController.
-- Module access IS cumulative (L2 keeps what L1 reaches), which is the other
-- half of what the client described.
--
-- The existing seven employees carry mock roles, and the client confirmed the
-- mapping does not matter. Nearest equivalent is used so nobody is locked out.

-- ── 1. remap the people ─────────────────────────────────────────────────────
UPDATE `employees` SET `staff_role` = 'l3_lead'     WHERE `staff_role` = 'executive_manager';
UPDATE `employees` SET `staff_role` = 'l1_helpdesk' WHERE `staff_role` = 'report_manager';

-- ── 2. the retired roles' grants go with them ───────────────────────────────
DELETE FROM `staff_role_modules` WHERE `staff_role` IN ('executive_manager', 'report_manager');

-- ── 3. L1 — Help Desk ───────────────────────────────────────────────────────
-- Raises tickets and keeps the masters current. Inventory is here for the
-- "in and out items marking" the client named: movements and stock issues.
INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'l1_helpdesk', m FROM (
  SELECT 'dashboard' AS m       UNION ALL SELECT 'operators'         UNION ALL
  SELECT 'customers'            UNION ALL SELECT 'tickets'           UNION ALL
  SELECT 'hubs'                 UNION ALL SELECT 'patrols'           UNION ALL
  SELECT 'machines'             UNION ALL SELECT 'machine_movements' UNION ALL
  SELECT 'stock_issues'         UNION ALL SELECT 'products'
) AS seed;

-- ── 4. L2 — Technical ───────────────────────────────────────────────────────
-- Everything L1 reaches, plus the field work. The ticket difference is a verb
-- rule, not a module rule, so `tickets` appears here too.
INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'l2_technical', m FROM (
  SELECT 'dashboard' AS m       UNION ALL SELECT 'operators'         UNION ALL
  SELECT 'customers'            UNION ALL SELECT 'tickets'           UNION ALL
  SELECT 'hubs'                 UNION ALL SELECT 'patrols'           UNION ALL
  SELECT 'machines'             UNION ALL SELECT 'machine_movements' UNION ALL
  SELECT 'stock_issues'         UNION ALL SELECT 'products'          UNION ALL
  SELECT 'purchase_requests'    UNION ALL SELECT 'job_visits'        UNION ALL
  SELECT 'vehicles'
) AS seed;

-- ── 5. L3 — Lead ────────────────────────────────────────────────────────────
INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'l3_lead', m FROM (
  SELECT 'dashboard' AS m       UNION ALL SELECT 'operators'         UNION ALL
  SELECT 'customers'            UNION ALL SELECT 'tickets'           UNION ALL
  SELECT 'hubs'                 UNION ALL SELECT 'patrols'           UNION ALL
  SELECT 'machines'             UNION ALL SELECT 'machine_movements' UNION ALL
  SELECT 'stock_issues'         UNION ALL SELECT 'products'          UNION ALL
  SELECT 'purchase_requests'    UNION ALL SELECT 'asset_purchases'   UNION ALL
  SELECT 'job_visits'           UNION ALL SELECT 'vehicles'          UNION ALL
  SELECT 'recharges'            UNION ALL SELECT 'employees'         UNION ALL
  SELECT 'hr_attendance'        UNION ALL SELECT 'reports'
) AS seed;

-- ── 6. Account Manager ──────────────────────────────────────────────────────
-- `employees` is granted because Payroll is a list of people: without it the
-- payroll screen shows ids instead of names.
INSERT IGNORE INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`)
SELECT 1, 'account_manager', m FROM (
  SELECT 'dashboard' AS m       UNION ALL SELECT 'products'          UNION ALL
  SELECT 'purchase_requests'    UNION ALL SELECT 'machines'          UNION ALL
  SELECT 'machine_movements'    UNION ALL SELECT 'stock_issues'      UNION ALL
  SELECT 'asset_purchases'      UNION ALL SELECT 'recharges'         UNION ALL
  SELECT 'employees'            UNION ALL SELECT 'hr_payroll'        UNION ALL
  SELECT 'hr_advances'          UNION ALL SELECT 'reports'           UNION ALL
  SELECT 'settings'             UNION ALL SELECT 'vehicles'
) AS seed;
