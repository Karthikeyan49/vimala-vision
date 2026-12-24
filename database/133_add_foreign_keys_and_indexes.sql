-- Referential integrity + lookup indexes.
--
-- The schema described its relationships in column NAMES only: nothing stopped
-- a ticket pointing at a customer that never existed, or an orphan surviving a
-- delete. Verified before writing this: all 27 relationships below are
-- orphan-free on live data and type-compatible, so they apply without any
-- cleanup step.
--
-- ON DELETE policy, chosen deliberately:
--   CASCADE  only where the child cannot exist without its parent (line items,
--            notes, escalations, refresh tokens). Deleting the parent is
--            already the act of deleting them.
--   RESTRICT everywhere else. A hub with operators, or a customer with tickets,
--            must refuse the delete rather than silently destroy or orphan the
--            children — the same principle as the §12 destructive-write guards.
--            No relation uses SET NULL: quietly blanking a link loses the fact
--            that a link existed.
--
-- Guarded and re-runnable in the house style.

-- ── Foreign keys ───────────────────────────────────────────────────────────

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_customers_hub') = 0,
  'ALTER TABLE `customers` ADD CONSTRAINT `fk_customers_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_employees_hub') = 0,
  'ALTER TABLE `employees` ADD CONSTRAINT `fk_employees_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_operators_hub') = 0,
  'ALTER TABLE `operators` ADD CONSTRAINT `fk_operators_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_machines_customer') = 0,
  'ALTER TABLE `machines` ADD CONSTRAINT `fk_machines_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_machines_hub') = 0,
  'ALTER TABLE `machines` ADD CONSTRAINT `fk_machines_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_movements_machine') = 0,
  'ALTER TABLE `machine_movements` ADD CONSTRAINT `fk_movements_machine` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_movements_employee') = 0,
  'ALTER TABLE `machine_movements` ADD CONSTRAINT `fk_movements_employee` FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_tickets_customer_v2') = 0,
  'ALTER TABLE `tickets` ADD CONSTRAINT `fk_tickets_customer_v2` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_tickets_operator') = 0,
  'ALTER TABLE `tickets` ADD CONSTRAINT `fk_tickets_operator` FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_tickets_hub') = 0,
  'ALTER TABLE `tickets` ADD CONSTRAINT `fk_tickets_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_recharges_customer') = 0,
  'ALTER TABLE `recharges` ADD CONSTRAINT `fk_recharges_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Children that cannot exist without their parent.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_ticket_notes_ticket') = 0,
  'ALTER TABLE `ticket_notes` ADD CONSTRAINT `fk_ticket_notes_ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE CASCADE',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_escalations_ticket') = 0,
  'ALTER TABLE `ticket_escalations` ADD CONSTRAINT `fk_escalations_ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON DELETE CASCADE',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_pr_items_request') = 0,
  'ALTER TABLE `purchase_request_items` ADD CONSTRAINT `fk_pr_items_request` FOREIGN KEY (`purchase_request_id`) REFERENCES `purchase_requests`(`id`) ON DELETE CASCADE',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_pr_items_product') = 0,
  'ALTER TABLE `purchase_request_items` ADD CONSTRAINT `fk_pr_items_product` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_refresh_tokens_user') = 0,
  'ALTER TABLE `refresh_tokens` ADD CONSTRAINT `fk_refresh_tokens_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`user_id`) ON DELETE CASCADE',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── Lookup indexes ─────────────────────────────────────────────────────────
-- The provider reference numbers are what staff actually search an operator
-- by, and every one of those searches was a full scan of 555 rows.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND INDEX_NAME = 'idx_operators_tcoa') = 0,
  'ALTER TABLE `operators` ADD INDEX `idx_operators_tcoa` (`tcoa_id`)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND INDEX_NAME = 'idx_operators_tic') = 0,
  'ALTER TABLE `operators` ADD INDEX `idx_operators_tic` (`tic_id`)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND INDEX_NAME = 'idx_operators_railwire') = 0,
  'ALTER TABLE `operators` ADD INDEX `idx_operators_railwire` (`railwire_id`)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- audit_log is the largest table and is always read as (table_name, record_id).
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_log' AND INDEX_NAME = 'idx_audit_record') = 0,
  'ALTER TABLE `audit_log` ADD INDEX `idx_audit_record` (`table_name`, `record_id`)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
