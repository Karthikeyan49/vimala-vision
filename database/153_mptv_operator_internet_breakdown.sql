-- MP TV: the internet count, broken down by the line it is carried on, plus a
-- setup-box count.
--
-- WHY
--
-- "Internet connections" was a single figure, and beside it sat a lone
-- `railwire_count` — one provider promoted to its own column while TIC and BSNL
-- had none. So the two numbers could not be reconciled: an operator with 40
-- internet lines and 12 on RailWire said nothing about the other 28, and adding
-- a fourth provider meant another column and another migration.
--
-- The breakdown moves to its own table, one row per operator per provider. The
-- providers are the `mptv_line_provider` dropdown list (TIC, RailWire, BSNL) —
-- the list the client already edits from the form — so signing up with a new
-- provider adds a field on the operator form and a column to this table's data,
-- with no migration and no code change.
--
--   operator_internet_counts   how many internet lines this operator carries on
--        each provider. `line_count` rather than `count`, which reads badly in
--        a query next to COUNT().
--
-- `operators.internet_count` is KEPT and kept in sync: it is the sum of the
-- rows here, written by the controller on every save. Six report definitions
-- and the operator list read that column, and none of them should have to learn
-- about this table to go on working. `railwire_count` is kept and synced for
-- the same reason — the operator export still offers it as a column.
--
--   setup_box_count   asked for alongside stb_count as its own figure.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── setup_box_count ─────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'setup_box_count') = 0,
  'ALTER TABLE `operators` ADD COLUMN `setup_box_count` INT(11) NOT NULL DEFAULT 0 AFTER `stb_count`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── the breakdown ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `operator_internet_counts` (
  `id`          INT(11)     NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)     NOT NULL DEFAULT 1,
  `operator_id` INT(11)     NOT NULL,
  `provider`    VARCHAR(60) NOT NULL COMMENT 'a value from the mptv_line_provider list',
  `line_count`  INT(11)     NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_operator_provider` (`operator_id`, `provider`),
  KEY `idx_oic_tenant` (`tenant_id`, `operator_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── backfill ────────────────────────────────────────────────────────────────
-- What is already known is moved across rather than left behind:
--
--   1. `railwire_count` becomes the RailWire row.
--   2. Whatever is left of `internet_count` after that is attributed to the
--      provider on `line_provider`, when there is one — that column records the
--      line this operator actually sells, so it is the best answer available and
--      a great deal better than dropping the figure.
--
--   3. Anything still unattributed — an operator with internet lines and no
--      `line_provider` at all, which is most of an imported sheet — goes to an
--      'Unallocated' row.
--
-- Step 3 is the one that matters. `internet_count` becomes the SUM of these
-- rows the first time the operator is saved from the form, so a figure with no
-- row behind it would be silently zeroed by somebody opening the record and
-- pressing Save. Parking it against 'Unallocated' keeps the total true, puts
-- the number on screen where it can be assigned to a provider, and makes
-- "internet_count equals the sum of the breakdown" hold in the database rather
-- than only in the form.
--
-- INSERT IGNORE against the unique key makes every statement re-runnable.

INSERT IGNORE INTO `operator_internet_counts` (`tenant_id`, `operator_id`, `provider`, `line_count`)
SELECT o.`tenant_id`, o.`id`, 'RailWire', o.`railwire_count`
  FROM `operators` o
 WHERE o.`railwire_count` > 0;

INSERT IGNORE INTO `operator_internet_counts` (`tenant_id`, `operator_id`, `provider`, `line_count`)
SELECT o.`tenant_id`, o.`id`, o.`line_provider`,
       GREATEST(o.`internet_count` - o.`railwire_count`, 0)
  FROM `operators` o
 WHERE o.`line_provider` <> ''
   AND o.`line_provider` <> 'RailWire'
   AND (o.`internet_count` - o.`railwire_count`) > 0;

INSERT IGNORE INTO `operator_internet_counts` (`tenant_id`, `operator_id`, `provider`, `line_count`)
SELECT o.`tenant_id`, o.`id`, 'Unallocated',
       GREATEST(o.`internet_count` - o.`railwire_count`, 0)
  FROM `operators` o
 WHERE o.`line_provider` = ''
   AND (o.`internet_count` - o.`railwire_count`) > 0;

-- The provider list this breakdown is driven by. Already seeded by migration
-- 143; repeated here so a database that skipped 143 still gets the three
-- providers the operator form needs. INSERT IGNORE never clobbers a list the
-- client has since edited.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_line_provider', '["TIC","RailWire","BSNL"]');
