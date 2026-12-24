-- MP TV: extend `tickets` for the operator/hub model and escalation timers
--   §2.2 operator on the ticket · §2.4 resolution type · §2.5 escalation
--   §3.1 photo proof for in-person work
-- Run AFTER create_tickets.sql, 096_create_mptv_hubs_table.sql,
--            097_create_mptv_operators_table.sql

SET @mptv_tickets_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'resolution_type'
);

SET @sql = IF(@mptv_tickets_done = 0,
  'ALTER TABLE `tickets`
     ADD COLUMN `operator_id`         INT(11)     DEFAULT NULL COMMENT ''NULL for Direct-customer tickets — req.md §2.2'',
     ADD COLUMN `hub_id`              INT(11)     NOT NULL DEFAULT 0 COMMENT ''copied from the customer'',
     ADD COLUMN `resolution_type`     VARCHAR(20) NOT NULL DEFAULT ''remote'' COMMENT ''remote | in_person — req.md §2.4'',
     ADD COLUMN `raised_by_user_id`   INT(11)     DEFAULT NULL,
     ADD COLUMN `first_viewed_at`     DATETIME    DEFAULT NULL COMMENT ''stops escalation timer 1 — req.md §2.5'',
     ADD COLUMN `followup_started_at` DATETIME    DEFAULT NULL COMMENT ''stops escalation timer 2 — req.md §2.5'',
     ADD COLUMN `escalation_level`    TINYINT(4)  NOT NULL DEFAULT 0 COMMENT ''0 | 1 | 2 — idempotency guard'',
     ADD COLUMN `proof_image_path`    VARCHAR(255) DEFAULT NULL COMMENT ''photo uploaded after in-person fix — req.md §3.1''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- MP TV tickets are raised against a CONNECTION, not always a machine.
SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
     AND CONSTRAINT_NAME = 'fk_tickets_machine') > 0,
  'ALTER TABLE `tickets` DROP FOREIGN KEY `fk_tickets_machine`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(
  (SELECT IS_NULLABLE FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'machine_id') = 'NO',
  'ALTER TABLE `tickets` MODIFY COLUMN `machine_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- raised_by now carries a role, not just customer/admin — widen it.
SET @sql = 'ALTER TABLE `tickets` MODIFY COLUMN `raised_by` VARCHAR(30) NOT NULL DEFAULT ''field_technician''';
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_operator') = 0,
  'CREATE INDEX `idx_tickets_operator` ON `tickets` (`operator_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_hub') = 0,
  'CREATE INDEX `idx_tickets_hub` ON `tickets` (`hub_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_escalation') = 0,
  'CREATE INDEX `idx_tickets_escalation` ON `tickets` (`tenant_id`, `escalation_level`, `status`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
