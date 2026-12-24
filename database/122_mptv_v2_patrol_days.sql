-- MP TV v2 §9.5 — Patrol Day.
-- Run AFTER 096_create_mptv_hubs_table.sql and create_employees.sql
--
-- "A designated day on which the Admin, along with a few staff, patrols all hubs
-- to monitor what is currently happening."
--
-- So: a dated plan, a party of staff, and a per-hub record of what was found.
-- The visit rows are what make it useful afterwards — a patrol with no findings
-- per hub is just a calendar entry, and the point of §9.5 is the monitoring.

CREATE TABLE IF NOT EXISTS `patrol_days` (
  `id`           INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)      NOT NULL DEFAULT 1,
  `patrol_date`  DATE         NOT NULL,
  `title`        VARCHAR(150) NOT NULL DEFAULT '',
  `led_by`       INT(11)      DEFAULT NULL COMMENT 'employees.id — the Admin leading it',
  `status`       VARCHAR(20)  NOT NULL DEFAULT 'planned' COMMENT 'planned | in_progress | completed | cancelled',
  `notes`        TEXT         DEFAULT NULL,
  `created_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_patrol_date` (`tenant_id`, `patrol_date`),
  KEY `idx_patrol_status` (`tenant_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who went. Separate rather than a comma list on the patrol so a person's
-- patrol history is a query, not a LIKE.
CREATE TABLE IF NOT EXISTS `patrol_day_staff` (
  `id`            INT(11) NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11) NOT NULL DEFAULT 1,
  `patrol_day_id` INT(11) NOT NULL,
  `employee_id`   INT(11) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_patrol_staff` (`patrol_day_id`, `employee_id`),
  KEY `idx_patrol_staff_emp` (`employee_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What was found at each hub. `visited_at` NULL = planned but not yet reached,
-- which is what makes a patrol trackable while it is happening (§9.5's "monitor
-- what is currently happening").
CREATE TABLE IF NOT EXISTS `patrol_day_visits` (
  `id`            INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)      NOT NULL DEFAULT 1,
  `patrol_day_id` INT(11)      NOT NULL,
  `hub_id`        INT(11)      NOT NULL,
  `visited_at`    DATETIME     DEFAULT NULL,
  `findings`      TEXT         DEFAULT NULL,
  `hub_condition` VARCHAR(20)  NOT NULL DEFAULT 'ok' COMMENT 'ok | attention | critical',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_patrol_hub` (`patrol_day_id`, `hub_id`),
  KEY `idx_patrol_visit_hub` (`hub_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
