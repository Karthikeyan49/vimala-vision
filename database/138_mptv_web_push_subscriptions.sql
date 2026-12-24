-- Browser push subscriptions for the Field Technician installed PWA.
-- Endpoint hashes avoid indexing a long vendor-owned URL and make the upsert
-- idempotent when Chrome refreshes a subscription.

CREATE TABLE IF NOT EXISTS `web_push_subscriptions` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `tenant_id` INT NOT NULL,
  `employee_id` INT NOT NULL,
  `endpoint_hash` CHAR(64) NOT NULL,
  `endpoint` VARCHAR(1024) NOT NULL,
  `p256dh` VARCHAR(128) NOT NULL,
  `auth_secret` VARCHAR(128) NOT NULL,
  `user_agent` VARCHAR(255) NULL DEFAULT NULL,
  `created_at` DATETIME NOT NULL,
  `updated_at` DATETIME NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_web_push_endpoint` (`tenant_id`, `endpoint_hash`),
  KEY `idx_web_push_employee` (`tenant_id`, `employee_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
