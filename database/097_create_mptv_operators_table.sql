-- MP TV: operators — Local Cable Operators (LCOs). MP TV's own clients. (req.md §1)
-- Run AFTER 096_create_mptv_hubs_table.sql
-- No FK constraints — referential integrity enforced in application code.

CREATE TABLE IF NOT EXISTS `operators` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `operator_code`  VARCHAR(40)   NOT NULL DEFAULT '' COMMENT 'OPR-0001, auto-generated — the unique Operator ID of req.md §1.5',
  `name`           VARCHAR(150)  NOT NULL,
  `contact_person` VARCHAR(120)  DEFAULT NULL,
  `phone`          VARCHAR(20)   NOT NULL DEFAULT '',
  `email`          VARCHAR(120)  DEFAULT NULL,
  `code`           VARCHAR(60)   NOT NULL DEFAULT '' COMMENT 'Client-side internal code — req.md §1.9',
  `area`           VARCHAR(150)  NOT NULL DEFAULT '',
  `hub_id`         INT(11)       NOT NULL DEFAULT 0 COMMENT 'req.md §1.8 mandatory',
  `latitude`       DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
  `longitude`      DECIMAL(10,7) NOT NULL DEFAULT 0.0000000,
  `address`        TEXT          DEFAULT NULL,
  `status`         VARCHAR(30)   NOT NULL DEFAULT 'active',
  `user_id`        INT(11)       DEFAULT NULL COMMENT 'FK to users — operator portal login (req.md §5.2)',
  `notes`          TEXT          DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_operators_t_code` (`tenant_id`, `operator_code`),
  KEY `idx_operators_tenant` (`tenant_id`),
  KEY `idx_operators_hub` (`hub_id`),
  KEY `idx_operators_status` (`status`),
  KEY `idx_operators_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
