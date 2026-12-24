-- MP TV: signed-in devices, at most 2 per login (checklist 2.5).
--
-- One row per device that signed in. A login may have MAX_DEVICES_PER_LOGIN
-- (config/app.php, default 2) rows that are not ended and not expired; a third
-- device is shown the other two and must sign one out first. Access and refresh
-- tokens carry the row id as `sid`, so ending a row signs that device out on
-- its next request, and `end_reason` lets it say why.
--
-- `expires_at` follows the refresh token: it moves forward on every refresh, so
-- a device left signed in but unused frees its slot when its refresh token
-- would have lapsed anyway (7 days on the web).
--
-- refresh_tokens.session_id ties each refresh token to its device, so signing
-- a device out also deletes the token it would have used to come back.
--
-- Additive only: the code from before this change ignores both, so this can be
-- applied before the deploy. Idempotent: re-running it is a no-op.

CREATE TABLE IF NOT EXISTS `user_sessions` (
  `id`             bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `user_id`        int(11) NOT NULL,
  `device_label`   varchar(80) NOT NULL DEFAULT '',
  `user_agent`     varchar(255) DEFAULT NULL,
  `ip_address`     varchar(45) DEFAULT NULL,
  `created_at`     datetime NOT NULL DEFAULT current_timestamp(),
  `last_active_at` datetime NOT NULL DEFAULT current_timestamp(),
  `expires_at`     datetime NOT NULL,
  `ended_at`       datetime DEFAULT NULL,
  `end_reason`     varchar(30) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_user_sessions_user_open` (`user_id`, `ended_at`, `expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @mptv_rt_session_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'refresh_tokens' AND COLUMN_NAME = 'session_id'
);

SET @sql = IF(@mptv_rt_session_done = 0,
  'ALTER TABLE `refresh_tokens` ADD COLUMN `session_id` bigint(20) unsigned DEFAULT NULL AFTER `user_id`, ADD KEY `idx_refresh_session` (`session_id`)',
  'SELECT 1');

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
