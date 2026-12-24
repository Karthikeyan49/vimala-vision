-- MP TV: a patrol checks both hubs and the fibre trunk lines between them.
-- One row is the durable checklist result for one trunk on one patrol.

CREATE TABLE IF NOT EXISTS `patrol_day_trunk_visits` (
  `id`              INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`       INT(11)      NOT NULL DEFAULT 1,
  `patrol_day_id`   INT(11)      NOT NULL,
  `trunk_link_id`   INT(11)      NOT NULL,
  `checked_at`      DATETIME     DEFAULT NULL COMMENT 'NULL = still to be checked',
  `has_defect`      TINYINT(1)   NOT NULL DEFAULT 0,
  `defect_details`  TEXT         DEFAULT NULL,
  `work_done`       TEXT         DEFAULT NULL,
  `created_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_patrol_trunk_visit` (`tenant_id`, `patrol_day_id`, `trunk_link_id`),
  KEY `idx_patrol_trunk_round` (`tenant_id`, `patrol_day_id`, `checked_at`),
  KEY `idx_patrol_trunk_link` (`tenant_id`, `trunk_link_id`),
  CONSTRAINT `fk_patrol_trunk_day` FOREIGN KEY (`patrol_day_id`) REFERENCES `patrol_days` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_patrol_trunk_link` FOREIGN KEY (`trunk_link_id`) REFERENCES `mptv_trunk_links` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
