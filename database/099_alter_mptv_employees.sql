-- MP TV: extend `employees` with the role + hub mapping of req.md §2 and §9.2
-- Run AFTER create_employees.sql and 096_create_mptv_hubs_table.sql

SET @mptv_employees_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'staff_role'
);

SET @sql = IF(@mptv_employees_done = 0,
  'ALTER TABLE `employees`
     ADD COLUMN `staff_role` VARCHAR(40) NOT NULL DEFAULT ''field_technician''
       COMMENT ''field_technician | executive_manager | report_manager | admin'',
     ADD COLUMN `hub_id`     INT(11)     NOT NULL DEFAULT 0
       COMMENT ''Technician is mapped to a hub — req.md §9.2''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND INDEX_NAME = 'idx_employees_hub') = 0,
  'CREATE INDEX `idx_employees_hub` ON `employees` (`hub_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
                 AND INDEX_NAME = 'idx_employees_staff_role') = 0,
  'CREATE INDEX `idx_employees_staff_role` ON `employees` (`tenant_id`, `staff_role`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
