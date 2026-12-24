-- MP TV: who approves job material, and what a purchase confirmer changed.
--
-- 1. MATERIAL APPROVALS — a grant of its own (no table change).
--
--    A technician records what they used on a job; approving the line takes it
--    out of stock. That used to ride on the Tickets grant, which the whole help
--    desk holds, so anybody working the ticket queue could empty a shelf. It is
--    now `material_approvals` in StaffAccess::MODULES (section Inventory):
--    admins always have it, and the owner ticks it in Access Control for
--    whoever looks after the inventory. Deliberately NOT seeded to any role —
--    no role here is "the store keeper", and copying it from Stock would hand
--    it straight back to the help desk, which holds Stock edit today.
--
-- 2. WHAT THE CONFIRMER CHANGED — purchase_requests.confirm_changes.
--
--    One person raises a purchase request, somebody else confirms it into an
--    order, and may change the vendor, quantities, rates or GST while doing so.
--    Until now the order simply overwrote the request, and the requester could
--    not see what had been changed. confirm_changes is a JSON list of plain
--    sentences ("RG-6 Cable: quantity 100 → 80") written at confirmation;
--    NULL means the request was taken exactly as asked.
--
-- 3. TECHNICIANS NEVER HOLD THE CHECKER SIDE.
--
--    Migration 207 seeded Purchase Orders from Purchase Requests for every
--    role — field_technician included — and a technician's token is governed by
--    its module grants, so it could confirm, edit or cancel purchase orders
--    through the API. StaffAccess::PHONE_ONLY_DENIED now strips purchase_orders
--    and material_approvals from phone-only roles at runtime; the stored rows are
--    removed here so Access Control shows what is actually enforced.
--
-- Idempotent: the ADD COLUMN is guarded; the DELETEs remove nothing a second time.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests' AND COLUMN_NAME = 'confirm_changes');
SET @sql := IF(@c = 0,
  'ALTER TABLE `purchase_requests` ADD COLUMN `confirm_changes` TEXT NULL DEFAULT NULL AFTER `review_note`',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

DELETE FROM `staff_role_modules`
 WHERE `staff_role` = 'field_technician' AND `module_key` IN ('purchase_orders', 'material_approvals');

DELETE m FROM `staff_user_modules` m
  JOIN `employees` e ON e.`user_id` = m.`user_id` AND e.`tenant_id` = m.`tenant_id`
 WHERE e.`staff_role` = 'field_technician' AND m.`module_key` IN ('purchase_orders', 'material_approvals');
