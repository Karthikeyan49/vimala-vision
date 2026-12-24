-- RV Clothing ERP — ST-03 Messages (WhatsApp / SMS outbox and provider settings).
--
-- message_outbox    transactional outbox populated inside business transactions (Messenger::queue)
--                   and drained by Messenger::flush / backend/cron/send_messages.php.
--                   Idempotent per (event, ref_type, ref_id) so retrying a sync or approval never
--                   queues a duplicate message.
-- message_settings  single-row configuration (id = 1): active provider ('off', 'log',
--                   'whatsapp_cloud', 'sms_http'), dry_run flag (for testing without live HTTP),
--                   provider endpoints/headers, AES-256-GCM encrypted credentials (keyed from
--                   JWT_SECRET, only last 4 chars shown in hints), and per-event templates.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `message_outbox` (
  `id`            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `event`         VARCHAR(40)  NOT NULL COMMENT 'pos_bill, advance_deposit, refund_approved, delivery_checked, test',
  `channel`       VARCHAR(30)  NOT NULL DEFAULT 'log' COMMENT 'log, whatsapp_cloud, sms_http',
  `to_phone`      VARCHAR(20)  NOT NULL COMMENT 'normalised 91XXXXXXXXXX',
  `body`          TEXT         NOT NULL,
  `template_name` VARCHAR(120) NULL,
  `vars`          JSON         NULL,
  `status`        ENUM('queued','sent','failed','skipped') NOT NULL DEFAULT 'queued',
  `attempts`      INT UNSIGNED NOT NULL DEFAULT 0,
  `provider_ref`  VARCHAR(190) NULL,
  `error`         VARCHAR(500) NULL,
  `ref_type`      VARCHAR(40)  NOT NULL,
  `ref_id`        INT UNSIGNED NOT NULL,
  `location_id`   INT UNSIGNED NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at`       DATETIME     NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_message_outbox_event_ref` (`event`, `ref_type`, `ref_id`),
  KEY `idx_message_outbox_status` (`status`, `attempts`, `id`),
  KEY `idx_message_outbox_created` (`created_at`),
  KEY `idx_message_outbox_phone` (`to_phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `message_settings` (
  `id`                   TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `provider`             ENUM('off','log','whatsapp_cloud','sms_http') NOT NULL DEFAULT 'off',
  `dry_run`              TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = build request and mark sent as dry-run without outbound HTTP',
  `wa_phone_number_id`   VARCHAR(80)  NOT NULL DEFAULT '',
  `wa_access_token_enc`  TEXT         NULL COMMENT 'AES-256-GCM encrypted Bearer token',
  `wa_access_token_hint` VARCHAR(12)  NOT NULL DEFAULT '' COMMENT 'last 4 chars only',
  `sms_url_template`     VARCHAR(500) NOT NULL DEFAULT '',
  `sms_http_method`      ENUM('GET','POST','POST_FORM','POST_JSON') NOT NULL DEFAULT 'GET',
  `sms_api_key_header`   VARCHAR(80)  NOT NULL DEFAULT '',
  `sms_api_key_enc`      TEXT         NULL COMMENT 'AES-256-GCM encrypted API key',
  `sms_api_key_hint`     VARCHAR(12)  NOT NULL DEFAULT '' COMMENT 'last 4 chars only',
  `sms_sender_id`        VARCHAR(30)  NOT NULL DEFAULT 'RVCLTH',
  `events`               JSON         NULL COMMENT 'per-event enabled, template, wa_template_name, wa_language, wa_params',
  `updated_by`           INT UNSIGNED NULL,
  `updated_at`           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `message_settings` (`id`, `provider`, `dry_run`, `sms_sender_id`) VALUES (1, 'off', 0, 'RVCLTH');
