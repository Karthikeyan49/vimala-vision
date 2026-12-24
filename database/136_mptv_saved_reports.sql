-- MP TV: saved reports — the persistence behind the report builder.
-- Run AFTER 113_create_mptv_staff_role_modules_table.sql
--
-- The builder lets somebody assemble a report — dataset, columns, filters,
-- grouping, date window — and the whole point of assembling one is not having to
-- assemble it again next month. This is where that assembly is kept.
--
-- WHY THE DEFINITION IS ONE JSON COLUMN AND NOT A SET OF CHILD TABLES.
-- A normalised shape (saved_report_columns, saved_report_filters,
-- saved_report_groups) was the obvious first design and it is the wrong one
-- here. The definition is not queried BY the database — nothing ever asks "which
-- saved reports filter on hub_id" — it is read whole, handed to ReportEngine,
-- and compiled. Splitting it into three tables buys ordering headaches and a
-- three-way write transaction in exchange for a query nobody runs. Rule B of
-- DB-NORMALIZATION-REPORT is about derived FACTS being stored; this is a
-- document, and a document is one value.
--
-- WHAT IS *NOT* IN THE JSON, deliberately: no SQL. The definition holds only
-- catalogue KEYS — a dataset key, field keys, filter operator keys. If a
-- definition somehow carried SQL it would still never reach the database,
-- because ReportEngine resolves every identifier through ReportCatalog's
-- whitelist and binds every value. A tampered row cannot widen what it reads.
-- See api/helpers/ReportEngine.php for the full argument.
--
-- `owner_user_id` + `is_shared` is the visibility rule:
--   is_shared = 0  only the person who saved it sees it (a working draft)
--   is_shared = 1  everyone who can open Reports sees it (the team's report)
-- There is no per-role grant. Reports are already gated by the `reports` module
-- in StaffAccess, and a second, finer permission system for report visibility is
-- a thing to add when somebody actually asks for it.

CREATE TABLE IF NOT EXISTS `saved_reports` (
  `id`            INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)      NOT NULL DEFAULT 1,
  `name`          VARCHAR(150) NOT NULL,
  `description`   VARCHAR(500) NOT NULL DEFAULT '',
  `dataset`       VARCHAR(60)  NOT NULL COMMENT 'ReportCatalog dataset key — validated on write, never trusted on read',
  `definition`    LONGTEXT     NOT NULL COMMENT 'JSON: columns, filters, group_by, measures, date window, sort',
  `preset_key`    VARCHAR(80)  DEFAULT NULL COMMENT 'The curated preset this started life as, if any',
  `owner_user_id` INT(11)      NOT NULL DEFAULT 0 COMMENT 'users.user_id of whoever saved it',
  `owner_name`    VARCHAR(150) NOT NULL DEFAULT '' COMMENT 'Denormalised for display: a report outlives the login that made it',
  `is_shared`     TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = private to the owner, 1 = visible to everyone with Reports',
  `is_pinned`     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'Shown on the Reports landing without opening the library',
  `run_count`     INT(11)      NOT NULL DEFAULT 0,
  `last_run_at`   DATETIME     DEFAULT NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- Two people may not save two reports under one name inside a tenant. The name
  -- is how a report is referred to in conversation ("run the overdue one"), and
  -- two of those is a support call rather than a feature.
  UNIQUE KEY `uq_saved_reports_name` (`tenant_id`, `name`),
  KEY `idx_saved_reports_tenant` (`tenant_id`, `is_shared`),
  KEY `idx_saved_reports_owner` (`tenant_id`, `owner_user_id`),
  KEY `idx_saved_reports_dataset` (`tenant_id`, `dataset`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Indexes the report engine leans on ──────────────────────────────────────
--
-- Every dataset filters on `tenant_id` and then on a date. Without a composite
-- the optimiser reads the whole tenant partition and sorts it, which at 800
-- operators and a year of tickets is the difference between a report and a
-- timeout on shared hosting. Guarded individually because 133 already added
-- some of these and CREATE INDEX has no IF NOT EXISTS in MariaDB 10.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_report_window') = 0,
  'CREATE INDEX `idx_tickets_report_window` ON `tickets` (`tenant_id`, `created_at`, `status`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_report_resolved') = 0,
  'CREATE INDEX `idx_tickets_report_resolved` ON `tickets` (`tenant_id`, `resolved_at`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Recharge ageing reads `period_due` for everything still unpaid. Migration 130
-- added the column and no index; the overdue report is the first thing that
-- actually sorts on it.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges'
                 AND INDEX_NAME = 'idx_recharges_due') = 0,
  'CREATE INDEX `idx_recharges_due` ON `recharges` (`tenant_id`, `status`, `period_due`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND INDEX_NAME = 'idx_attendance_report') = 0,
  'CREATE INDEX `idx_attendance_report` ON `attendance_logs` (`tenant_id`, `date`, `employee_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machine_movements'
                 AND INDEX_NAME = 'idx_movements_report') = 0,
  'CREATE INDEX `idx_movements_report` ON `machine_movements` (`tenant_id`, `moved_at`, `direction`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
