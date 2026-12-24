-- MP TV: operator profile fields taken from the client's live Google Sheet
-- ("GOOGLE SHEET OPERATORS PROFILE (ALL DATA).xlsx", sheets "Profile" and
-- "hUB WISE OPERATORS"). Run AFTER 115_add_mptv_address_fields.sql
--
-- Column notes, kept here rather than in COMMENT clauses because the outer
-- ALTER is a quoted string and every nested quote has to be doubled:
--   tcoa_id / tic_id / railwire_id / bsnl_id  the operator's ID on each of the
--        four other networks they also carry. Sparse by nature — an operator
--        who is not on RailWire simply has no RailWire ID.
--   network_name        the operator's own trading name for their network.
--   aadhaar_no / pan_no / date_of_birth / blood_group   KYC the client already
--        holds in the sheet. Aadhaar is displayed masked everywhere except the
--        operator's own detail page.
--   taluk               sits below district in the Tamil Nadu hierarchy; the
--        sheet keeps them as separate columns and so do we.
--   service_incharge_id employees.id of the staff member who services this
--        operator. 0 = unassigned, matching how hub_id already spells "none".
--   stb_count / internet_count / pon_amount   the size of the operator's own
--        network. MP TV never bills the operator's customers (§8.1), so these
--        are descriptive figures, not billing inputs.
--
-- `code` is NOT added here — it already exists and now carries the TCCL ID NO,
-- which is the sheet's real primary key. It gets an index so the duplicate
-- check in AdminOperatorController stays cheap. Deliberately NOT unique:
-- existing rows may hold blanks or duplicates and a unique key would abort this
-- migration on live data. The controller rejects duplicates instead, and can
-- name the operator already holding the ID.

SET @mptv_op_profile_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND COLUMN_NAME = 'tcoa_id'
);

SET @sql = IF(@mptv_op_profile_done = 0,
  'ALTER TABLE `operators`
     ADD COLUMN `tcoa_id`             VARCHAR(60)   NOT NULL DEFAULT '''',
     ADD COLUMN `tic_id`              VARCHAR(60)   NOT NULL DEFAULT '''',
     ADD COLUMN `railwire_id`         VARCHAR(60)   NOT NULL DEFAULT '''',
     ADD COLUMN `bsnl_id`             VARCHAR(60)   NOT NULL DEFAULT '''',
     ADD COLUMN `network_name`        VARCHAR(150)  NOT NULL DEFAULT '''',
     ADD COLUMN `aadhaar_no`          VARCHAR(12)   NOT NULL DEFAULT '''',
     ADD COLUMN `pan_no`              VARCHAR(10)   NOT NULL DEFAULT '''',
     ADD COLUMN `date_of_birth`       DATE          DEFAULT NULL,
     ADD COLUMN `blood_group`         VARCHAR(5)    NOT NULL DEFAULT '''',
     ADD COLUMN `taluk`               VARCHAR(120)  NOT NULL DEFAULT '''',
     ADD COLUMN `service_incharge_id` INT(11)       NOT NULL DEFAULT 0,
     ADD COLUMN `stb_count`           INT(11)       NOT NULL DEFAULT 0,
     ADD COLUMN `internet_count`      INT(11)       NOT NULL DEFAULT 0,
     ADD COLUMN `pon_amount`          DECIMAL(12,2) NOT NULL DEFAULT 0.00',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_taluk') = 0,
  'CREATE INDEX `idx_operators_taluk` ON `operators` (`tenant_id`, `taluk`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_service_incharge') = 0,
  'CREATE INDEX `idx_operators_service_incharge` ON `operators` (`service_incharge_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_code') = 0,
  'CREATE INDEX `idx_operators_code` ON `operators` (`tenant_id`, `code`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
