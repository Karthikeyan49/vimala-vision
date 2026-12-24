-- MP TV: request keys, so a retried save is done once (checklist 3.3 / 3.4).
--
-- The app sends an Idempotency-Key header on every save and re-sends the same
-- key when it retries after a dropped connection or a "busy" answer. The first
-- request with a key claims the row (status_code NULL while it runs) and stores
-- its answer; a retry gets that answer back instead of saving a second time.
-- See backend/helpers/RequestKeys.php. Rows older than a day are deleted as
-- new ones arrive.
--
-- New table only: the code from before this change never reads it, and the new
-- code works as before while it is missing. Idempotent.

CREATE TABLE IF NOT EXISTS `request_keys` (
  `id`            bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `user_id`       int(11) NOT NULL DEFAULT 0,
  `request_key`   varchar(64) NOT NULL,
  `method`        varchar(7) NOT NULL,
  `path`          varchar(255) NOT NULL,
  `status_code`   smallint(5) unsigned DEFAULT NULL,
  `response_body` mediumtext DEFAULT NULL,
  `created_at`    datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_request_keys_user_key` (`user_id`, `request_key`),
  KEY `idx_request_keys_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
