-- MP TV: hub profile fields taken from the client's live Google Sheet
-- ("GOOGLE SHEET OPERATORS PROFILE (ALL DATA).xlsx", sheet "HUB").
-- Run AFTER 096_create_mptv_hubs_table.sql
--
-- Column notes, kept out of COMMENT clauses because the outer ALTER is a quoted
-- string and every nested quote has to be doubled:
--   address        the hub's postal address. The sheet stores it as one blob
--                  ("Bakkiyammal, Kamarajar Nagar, ... Thiruppathi Dt.") and it
--                  stays one blob — hubs are few and nobody filters on it.
--   taluk / district / state   the sheet packs these into a single
--                  "Taluk / DT / STATE" column; they are split here because the
--                  operator table already keeps district and state separate and
--                  a hub that cannot be compared to its operators is no use.
--   technician_id  employees.id of the hub's technician — the sheet's
--                  "Technical Team". 0 = unassigned. `employees`.`hub_id`
--                  already maps staff to hubs; this names the lead among them.
--   tcoa_incharge  plain text on purpose. TCOA is an outside association and
--                  its incharge is not on MP TV's payroll, so there is no
--                  employee row to point at.

SET @mptv_hub_profile_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hubs' AND COLUMN_NAME = 'taluk'
);

SET @sql = IF(@mptv_hub_profile_done = 0,
  'ALTER TABLE `hubs`
     ADD COLUMN `address`       TEXT         DEFAULT NULL,
     ADD COLUMN `taluk`         VARCHAR(120) NOT NULL DEFAULT '''',
     ADD COLUMN `district`      VARCHAR(120) NOT NULL DEFAULT '''',
     ADD COLUMN `state`         VARCHAR(120) NOT NULL DEFAULT ''Tamil Nadu'',
     ADD COLUMN `technician_id` INT(11)      NOT NULL DEFAULT 0,
     ADD COLUMN `tcoa_incharge` VARCHAR(120) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hubs'
                 AND INDEX_NAME = 'idx_hubs_district') = 0,
  'CREATE INDEX `idx_hubs_district` ON `hubs` (`tenant_id`, `district`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hubs'
                 AND INDEX_NAME = 'idx_hubs_technician') = 0,
  'CREATE INDEX `idx_hubs_technician` ON `hubs` (`technician_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
