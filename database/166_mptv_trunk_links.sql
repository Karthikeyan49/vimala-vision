-- ============================================================
-- Migration 166: Trunk Links — the named fibre runs between hubs.
--
-- A backbone fault is raised against MP TV's own operator and describes a
-- stretch of fibre running FROM one hub TO another (migration 150 added
-- tickets.from_hub_id / to_hub_id for exactly that). But the stretch itself had
-- no name and no record: the desk re-picked the same two hubs from two long
-- dropdowns on every ticket, and "Nemili to Panapakkam" existed only as a pair
-- of ids that happened to repeat.
--
-- A trunk link names that pair once. Raising a fault then means choosing one
-- link instead of two hubs, and — because the link is now a row — it becomes
-- possible to ask how often a given trunk has failed.
--
-- tickets.trunk_link_id is ADDITIVE and nullable:
--   • from_hub_id / to_hub_id are still written on every backbone ticket, copied
--     from the link. Every existing query, report and escalation rule reads
--     those two columns and keeps working without knowing links exist — the
--     same trick migration 150 used to keep hub_id working.
--   • a fault on an unnamed stretch still saves with the two hubs and no link.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS, and each ALTER guarded on its column.
-- ============================================================

CREATE TABLE IF NOT EXISTS `mptv_trunk_links` (
  `id`          INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)      NOT NULL DEFAULT 1,
  `link_code`   VARCHAR(40)  NOT NULL DEFAULT '' COMMENT 'TRK-0001, auto-generated',
  `name`        VARCHAR(180) NOT NULL COMMENT 'e.g. Nemili to Senthamangalam Trunk',

  -- The two hubs the fibre runs between. A link is directional only in how it
  -- is named; the fault is on the stretch, so order carries no other meaning.
  `from_hub_id` INT(11)      NOT NULL,
  `to_hub_id`   INT(11)      NOT NULL,

  `fibre_type`  VARCHAR(60)  NOT NULL DEFAULT '' COMMENT 'e.g. 24F, 48F — free text',
  `length_km`   DECIMAL(8,2) DEFAULT NULL,
  `status`      VARCHAR(20)  NOT NULL DEFAULT 'active' COMMENT 'active | inactive',
  `notes`       TEXT         DEFAULT NULL,
  `created_by`  INT(11)      DEFAULT NULL,
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME     DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- Two hubs may be joined by more than one physical run, so the PAIR is not
  -- unique. The name is, because that is what the desk picks from a list and
  -- two identically named links would be a coin toss.
  UNIQUE KEY `uq_mptv_trunk_links_name` (`tenant_id`, `name`),
  KEY `idx_mptv_trunk_links_code` (`tenant_id`, `link_code`),
  KEY `idx_mptv_trunk_links_from` (`from_hub_id`),
  KEY `idx_mptv_trunk_links_to`   (`to_hub_id`),
  KEY `idx_mptv_trunk_links_status` (`tenant_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── tickets.trunk_link_id ───────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'trunk_link_id') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `trunk_link_id` INT(11) DEFAULT NULL
     COMMENT ''mptv_trunk_links.id; NULL for a fault on an unnamed stretch''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_trunk_link') = 0,
  'CREATE INDEX `idx_tickets_trunk_link` ON `tickets` (`trunk_link_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
