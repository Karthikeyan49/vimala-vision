-- MP TV: structured ticket intake without turning growing business vocabulary
-- into database enums. Type and work are settings-backed dropdown values in the
-- UI; the row stores the chosen wording so history does not change when an
-- option is later renamed or removed.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'ticket_type');
SET @sql := IF(@c = 0,
  "ALTER TABLE `tickets` ADD COLUMN `ticket_type` VARCHAR(60) NULL DEFAULT NULL AFTER `title`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'work_type');
SET @sql := IF(@c = 0,
  "ALTER TABLE `tickets` ADD COLUMN `work_type` VARCHAR(100) NULL DEFAULT NULL AFTER `ticket_type`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'internet_provider');
SET @sql := IF(@c = 0,
  "ALTER TABLE `tickets` ADD COLUMN `internet_provider` VARCHAR(30) NULL DEFAULT NULL AFTER `line_category`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @i := (SELECT COUNT(*) FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND INDEX_NAME = 'idx_tickets_tenant_type');
SET @sql := IF(@i = 0,
  'ALTER TABLE `tickets` ADD KEY `idx_tickets_tenant_type` (`tenant_id`, `ticket_type`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
