-- MP TV: ticket_escalations — append-only escalation trail (req.md §2.5)
-- Run AFTER 101_alter_mptv_tickets.sql
-- One row per (ticket, level, notified_role). The UNIQUE key is what makes the
-- escalation sweep idempotent — a re-run cannot double-notify.

CREATE TABLE IF NOT EXISTS `ticket_escalations` (
  `id`            INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)      NOT NULL DEFAULT 1,
  `ticket_id`     INT(11)      NOT NULL,
  `level`         TINYINT(4)   NOT NULL COMMENT '1 = not seen in time, 2 = follow-up not started in time',
  `notified_role` VARCHAR(40)  NOT NULL COMMENT 'report_manager | executive_manager',
  `message`       VARCHAR(255) NOT NULL DEFAULT '',
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ticket_escalations` (`tenant_id`, `ticket_id`, `level`, `notified_role`),
  KEY `idx_ticket_escalations_ticket` (`ticket_id`),
  KEY `idx_ticket_escalations_tenant` (`tenant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
