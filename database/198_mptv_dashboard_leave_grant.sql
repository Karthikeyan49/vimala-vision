-- MP TV: everyone who can mark their own attendance can also apply for their own
-- leave. `dashboard_leave` is the leave sibling of `dashboard_attendance`; seed
-- it to the same grant so nobody has to re-tick a box that "all staff need".
--
-- Idempotent: INSERT IGNORE against the same (tenant, role/user, module) unique
-- key, and each write is guarded on the table existing so a server that has not
-- run the access-control migrations is left untouched rather than erroring.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_role_modules') > 0,
  "INSERT IGNORE INTO staff_role_modules (tenant_id, staff_role, module_key, access_level)
     SELECT tenant_id, staff_role, 'dashboard_leave', access_level
       FROM staff_role_modules WHERE module_key = 'dashboard_attendance'",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_user_modules') > 0,
  "INSERT IGNORE INTO staff_user_modules (tenant_id, user_id, module_key, access_level)
     SELECT tenant_id, user_id, 'dashboard_leave', access_level
       FROM staff_user_modules WHERE module_key = 'dashboard_attendance'",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
