-- MP TV: hubs — a headend / coverage area with a radius (req.md §9)
-- Run AFTER auth_tables.sql
-- No FK constraints — referential integrity enforced in application code.

CREATE TABLE IF NOT EXISTS `hubs` (
  `id`         INT(11)        NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)        NOT NULL DEFAULT 1,
  `hub_code`   VARCHAR(40)    NOT NULL DEFAULT '' COMMENT 'HUB-0001, auto-generated',
  `name`       VARCHAR(150)   NOT NULL,
  `area`       VARCHAR(150)   NOT NULL DEFAULT '',
  `latitude`   DECIMAL(10,7)  NOT NULL DEFAULT 0.0000000,
  `longitude`  DECIMAL(10,7)  NOT NULL DEFAULT 0.0000000,
  `radius_km`  DECIMAL(6,2)   NOT NULL DEFAULT 20.00 COMMENT 'Coverage radius in km',
  `status`     VARCHAR(30)    NOT NULL DEFAULT 'active',
  `notes`      TEXT           DEFAULT NULL,
  `created_at` DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_hubs_t_code` (`tenant_id`, `hub_code`),
  KEY `idx_hubs_tenant` (`tenant_id`),
  KEY `idx_hubs_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
