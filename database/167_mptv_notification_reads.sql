-- ============================================================
-- Migration 167: "Mark all as read" needs somewhere to remember it.
--
-- WHY THIS TABLE EXISTS
--
-- MP TV's bell does not read a message table. AdminNotificationController
-- DERIVES its alerts on every poll — tickets that crossed an escalation timer,
-- tickets nobody has opened yet — and returns them with is_read always false.
-- That is the right shape for a live condition: an alert stops appearing when
-- the ticket is picked up, so nothing has to be written or cleaned up.
--
-- It also meant "Mark all as read" could not work. It set a flag in the
-- browser's own state and the next 60-second poll rebuilt the list from the
-- database, so every notification came straight back and the unread badge never
-- moved. There was nothing to write the acknowledgement to.
--
-- WHAT IS STORED
--
-- One row per (user, alert) saying "this person has seen this". Not per tenant:
-- an escalation is a team-wide condition, and one person clearing their bell
-- must not hide it from everybody else's.
--
-- `notif_key` identifies the CONDITION, not the ticket:
--
--   escalation:412:2   — ticket 412, escalated to level 2
--   ticket:412         — ticket 412, still waiting to be picked up
--
-- The level is part of the key on purpose. Dismissing "escalated to level 2"
-- must not also dismiss the level 3 that follows it — that is a new and worse
-- condition, and it deserves to come back. A key nobody can reach again (the
-- ticket got resolved) simply stops being asked about; the row costs a few
-- bytes and is never read again.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS.
-- ============================================================

CREATE TABLE IF NOT EXISTS `mptv_notification_reads` (
  `id`        INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id` INT(11)      NOT NULL DEFAULT 1,
  `user_id`   INT(11)      NOT NULL COMMENT 'who acknowledged it — reads are per person, never shared',
  `notif_key` VARCHAR(120) NOT NULL COMMENT 'escalation:<ticket>:<level> or ticket:<ticket>',
  `read_at`   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- Marking read twice is not an error, it is the same statement again. The
  -- unique key is what lets the write be an INSERT IGNORE.
  UNIQUE KEY `uq_mptv_notification_reads` (`tenant_id`, `user_id`, `notif_key`),
  KEY `idx_mptv_notification_reads_user` (`tenant_id`, `user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
