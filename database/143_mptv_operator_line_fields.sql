-- MP TV: operator line provider, activation window and network counts.
--
-- Column notes (kept here rather than in COMMENT clauses because the outer
-- ALTER is a quoted string and every nested quote has to be doubled):
--   line_provider     which internet line this operator carries — TIC, RailWire,
--        BSNL, or anything added later from the form. Free text backed by a
--        `dropdown_options` list rather than an ENUM, because the client adds
--        providers themselves and an ENUM would need a migration each time.
--        The four *_id columns from migration 125 hold the operator's ID *on*
--        each network; this holds which one they actually sell.
--   activation_date / deactivation_date   when the line went live and when it
--        was cut. Deactivation NULL = still running. These are the record of
--        what happened; `status` is the switch somebody flips by hand, and the
--        two are deliberately independent — an operator can be suspended today
--        without losing the date they were originally activated.
--   railwire_count / olt_count   the size of the operator's own network,
--        alongside the stb_count / internet_count added in 125. Descriptive
--        figures: MP TV never bills the operator's customers (req.md §8.1).
--   service_date      when this operator is next due a service visit.
--
-- `pon_amount` (migration 125) is NOT dropped here. It comes off the form and
-- out of the API, but the column keeps whatever the client's sheet already put
-- in it — dropping it would destroy data to remove a field from a screen.

SET @mptv_op_line_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators' AND COLUMN_NAME = 'line_provider'
);

SET @sql = IF(@mptv_op_line_done = 0,
  'ALTER TABLE `operators`
     ADD COLUMN `line_provider`     VARCHAR(60) NOT NULL DEFAULT '''',
     ADD COLUMN `activation_date`   DATE        DEFAULT NULL,
     ADD COLUMN `deactivation_date` DATE        DEFAULT NULL,
     ADD COLUMN `railwire_count`    INT(11)     NOT NULL DEFAULT 0,
     ADD COLUMN `olt_count`         INT(11)     NOT NULL DEFAULT 0,
     ADD COLUMN `service_date`      DATE        DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Filtering "who is on RailWire" and "who is due a service" are both list
-- screens, so both get an index.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_line_provider') = 0,
  'CREATE INDEX `idx_operators_line_provider` ON `operators` (`tenant_id`, `line_provider`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_service_date') = 0,
  'CREATE INDEX `idx_operators_service_date` ON `operators` (`tenant_id`, `service_date`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The starting list. INSERT IGNORE so re-running never clobbers providers the
-- client has since added from the form.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_line_provider', '["TIC","RailWire","BSNL","TCOA"]');
