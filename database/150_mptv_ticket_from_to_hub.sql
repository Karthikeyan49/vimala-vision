-- MP TV: From / To hubs on a ticket.
--
-- A fault reported against MP TV's own backbone operator is a line fault that
-- runs FROM one hub TO another (req.md — MP TV operator flow). A normal
-- customer/operator ticket leaves both NULL and keeps using `hub_id` as before,
-- so these are additive and nullable; existing rows are untouched.
--
-- `hub_id` still exists and still drives routing/escalation. For a backbone
-- ticket the controller copies the From hub into it, so every hub-based query
-- keeps working without knowing about these two columns.
--
-- Guarded on from_hub_id being absent, and each index guarded on its own name,
-- so the migration is safe to re-run.

SET @mptv_ticket_from_to_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'from_hub_id'
);

SET @sql = IF(@mptv_ticket_from_to_done = 0,
  'ALTER TABLE `tickets`
     ADD COLUMN `from_hub_id` INT(11) DEFAULT NULL COMMENT ''origin hub of a backbone line fault'',
     ADD COLUMN `to_hub_id`   INT(11) DEFAULT NULL COMMENT ''destination hub of a backbone line fault''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_from_hub') = 0,
  'CREATE INDEX `idx_tickets_from_hub` ON `tickets` (`from_hub_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_to_hub') = 0,
  'CREATE INDEX `idx_tickets_to_hub` ON `tickets` (`to_hub_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
