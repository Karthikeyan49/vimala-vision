-- MP TV v2 §2.7 — how a complaint is actually resolved.
-- Comments are omitted from the ALTER strings on purpose: they sit inside an
-- outer single-quoted string, so every quote in them would need doubling and
-- one missed pair is a 1064 at deploy time. The intent lives here instead.
--   line_category    which line the fault is on (main/sub/local)
--   defect_category  what caused it; options live in `settings`
--   self_assigned    found by the technician while on another job
--   parent_ticket_id the job they were on when they found it

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'line_category') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `line_category` VARCHAR(30) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'defect_category') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `defect_category` VARCHAR(80) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'self_assigned') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `self_assigned` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'parent_ticket_id') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `parent_ticket_id` INT(11) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_defect') = 0,
  'CREATE INDEX `idx_tickets_defect` ON `tickets` (`tenant_id`, `defect_category`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
