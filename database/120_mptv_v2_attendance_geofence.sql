-- MP TV v2 §3.3 / §3.4 — attendance can only be marked from an allowed place.
--
-- Two rules, one mechanism:
--   §3.3 office staff must be inside a boundary the Owner/L3 defines
--   §3.4 a field technician must be inside THEIR OWN assigned hub
-- Both are circles, so both are the same Haversine test; only the circle differs
-- by role. A technician's hub already is a circle (lat/lng + radius_km, §9.1).
--
-- The verdict is stored per row. A boundary moved next month must not silently
-- rewrite whether last month's check-in was legitimate.

CREATE TABLE IF NOT EXISTS `attendance_boundaries` (
  `id`         INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)       NOT NULL DEFAULT 1,
  `name`       VARCHAR(150)  NOT NULL,
  `latitude`   DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
  `longitude`  DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
  `radius_m`   INT(11)       NOT NULL DEFAULT 200,
  `status`     VARCHAR(20)   NOT NULL DEFAULT 'active',
  `notes`      VARCHAR(255)  DEFAULT NULL,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_att_bound_tenant` (`tenant_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_in_lat') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_in_lat` DECIMAL(10,7) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_in_lng') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_in_lng` DECIMAL(10,7) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_out_lat') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_out_lat` DECIMAL(10,7) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_out_lng') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_out_lng` DECIMAL(10,7) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_in_within') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_in_within` TINYINT(1) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'check_out_within') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `check_out_within` TINYINT(1) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hr_attendance' AND COLUMN_NAME = 'boundary_name') = 0,
  'ALTER TABLE `hr_attendance` ADD COLUMN `boundary_name` VARCHAR(150) DEFAULT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

