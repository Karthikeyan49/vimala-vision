-- Pay later, paid in advance, and company network issues: the new columns for a database made before 25-12-2026.
-- New installs get them from install.sql. Running this file twice changes nothing. Works on MySQL 8 and MariaDB.
--   php database/run_migration.php 021_pay_later_network.sql

SET NAMES utf8mb4;

-- Recharges: when the customer promised to pay, and the day the recharge is due in the provider's portal.
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recharges' AND COLUMN_NAME = 'pay_on') > 0, 'DO 0', 'ALTER TABLE `recharges` ADD `pay_on` date DEFAULT NULL AFTER `carried`, ADD `pay_next` tinyint(1) NOT NULL DEFAULT 0 AFTER `pay_on`, ADD `portal_due` date DEFAULT NULL AFTER `pay_next`, ADD `portal_done_at` datetime DEFAULT NULL AFTER `portal_due`, ADD `portal_done_by` varchar(120) NOT NULL DEFAULT \'\' AFTER `portal_done_at`, ADD `before_end` date DEFAULT NULL AFTER `portal_done_by`, ADD `ticket_id` int(11) DEFAULT NULL AFTER `before_end`, ADD KEY `idx_recharges_pay` (`tenant_id`,`status`,`pay_on`), ADD KEY `idx_recharges_portal` (`tenant_id`,`portal_done_at`,`portal_due`)');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;

-- Months that were given with "will pay next month" before: they are asked for when their own period ends.
UPDATE `recharges` SET `pay_next` = 1, `pay_on` = `period_end` WHERE `carried` = 1 AND `pay_on` IS NULL AND `status` IN ('unpaid','part');

-- Tickets: what a Recharge ticket asks for, and the place of a company network issue.
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets' AND COLUMN_NAME = 'asked_by') > 0, 'DO 0', 'ALTER TABLE `tickets` ADD `asked_by` varchar(120) NOT NULL DEFAULT \'\' AFTER `photos_after`, ADD `ask_plan_id` int(11) DEFAULT NULL AFTER `asked_by`, ADD `ask_plan_name` varchar(150) NOT NULL DEFAULT \'\' AFTER `ask_plan_id`, ADD `ask_months` smallint(5) unsigned NOT NULL DEFAULT 0 AFTER `ask_plan_name`, ADD `ask_amount` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `ask_months`, ADD `pay_on` date DEFAULT NULL AFTER `ask_amount`, ADD `place` varchar(255) NOT NULL DEFAULT \'\' AFTER `pay_on`, ADD `place_lat` decimal(10,7) DEFAULT NULL AFTER `place`, ADD `place_lng` decimal(10,7) DEFAULT NULL AFTER `place_lat`');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;
