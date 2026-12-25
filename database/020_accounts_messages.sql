-- Accounts, messages and photo clean-up: the tables for a database made before they existed.
-- New installs get them from install.sql. Running this file twice changes nothing.
--   php database/run_migration.php 020_accounts_messages.sql

SET NAMES utf8mb4;

-- Accounts: the first tables. An older database that has some of them already keeps them as they are.
CREATE TABLE IF NOT EXISTS `cash_handovers` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `handover_no` varchar(20) NOT NULL,
  `employee_id` int(11) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `handed_on` date NOT NULL,
  `account_id` int(11) NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `note` varchar(255) NOT NULL DEFAULT '',
  `received_by` int(11) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_cash_handovers_no` (`tenant_id`,`handover_no`),
  KEY `idx_cash_handovers` (`tenant_id`,`employee_id`,`handed_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `money_accounts` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `name` varchar(80) NOT NULL,
  `kind` varchar(10) NOT NULL DEFAULT 'bank',
  `opening` decimal(14,2) NOT NULL DEFAULT 0.00,
  `opening_on` date DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `sort` int(11) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_money_accounts` (`tenant_id`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `expenses` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `expense_no` varchar(20) NOT NULL,
  `type` varchar(120) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `gst_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `expense_on` date NOT NULL,
  `account_id` int(11) NOT NULL,
  `paid_to` varchar(150) NOT NULL DEFAULT '',
  `gstin` varchar(15) NOT NULL DEFAULT '',
  `bill_no` varchar(60) NOT NULL DEFAULT '',
  `employee_id` int(11) DEFAULT NULL,
  `note` varchar(500) NOT NULL DEFAULT '',
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `cancel_reason` varchar(255) NOT NULL DEFAULT '',
  `created_by` int(11) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_expenses_no` (`tenant_id`,`expense_no`),
  KEY `idx_expenses` (`tenant_id`,`status`,`expense_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `other_incomes` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `income_no` varchar(20) NOT NULL,
  `type` varchar(120) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `income_on` date NOT NULL,
  `account_id` int(11) NOT NULL,
  `received_from` varchar(150) NOT NULL DEFAULT '',
  `note` varchar(500) NOT NULL DEFAULT '',
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `cancel_reason` varchar(255) NOT NULL DEFAULT '',
  `created_by` int(11) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_other_incomes_no` (`tenant_id`,`income_no`),
  KEY `idx_other_incomes` (`tenant_id`,`status`,`income_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `provider_shares` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `service` varchar(12) NOT NULL,
  `percent` decimal(5,2) NOT NULL,
  `from_date` date NOT NULL,
  `created_by` int(11) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_provider_shares` (`tenant_id`,`service`,`from_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS `provider_payments` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `tenant_id` int(11) NOT NULL DEFAULT 1,
  `service` varchar(12) NOT NULL,
  `direction` varchar(8) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `paid_on` date NOT NULL,
  `account_id` int(11) NOT NULL,
  `reference` varchar(80) NOT NULL DEFAULT '',
  `note` varchar(255) NOT NULL DEFAULT '',
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `cancel_reason` varchar(255) NOT NULL DEFAULT '',
  `created_by` int(11) DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_provider_payments` (`tenant_id`,`service`,`paid_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What the accounts pages need besides. Each is added once.
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'expenses' AND COLUMN_NAME = 'cancelled_at') > 0, 'DO 0', 'ALTER TABLE `expenses` ADD `gst_rate` decimal(5,2) DEFAULT NULL AFTER `gst_amount`, ADD `cancelled_by` int DEFAULT NULL, ADD `cancelled_at` datetime DEFAULT NULL');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'other_incomes' AND COLUMN_NAME = 'cancelled_at') > 0, 'DO 0', 'ALTER TABLE `other_incomes` ADD `customer_id` int DEFAULT NULL AFTER `account_id`, ADD `reference` varchar(80) NOT NULL DEFAULT '''' AFTER `received_from`, ADD `gst_rate` decimal(5,2) DEFAULT NULL AFTER `note`, ADD `hsn_code` varchar(10) NOT NULL DEFAULT '''' AFTER `gst_rate`, ADD `cancelled_by` int DEFAULT NULL, ADD `cancelled_at` datetime DEFAULT NULL');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;
-- A share can be cancelled and set again for the same day.
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'provider_shares' AND COLUMN_NAME = 'cancelled_at') > 0, 'DO 0', 'ALTER TABLE `provider_shares` ADD `note` varchar(255) NOT NULL DEFAULT '''', ADD `status` varchar(12) NOT NULL DEFAULT ''posted'', ADD `cancel_reason` varchar(255) NOT NULL DEFAULT '''', ADD `cancelled_by` int DEFAULT NULL, ADD `cancelled_at` datetime DEFAULT NULL, DROP INDEX `uq_provider_shares`, ADD KEY `idx_provider_shares` (`tenant_id`,`service`,`status`,`from_date`)');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'provider_payments' AND COLUMN_NAME = 'cancelled_at') > 0, 'DO 0', 'ALTER TABLE `provider_payments` ADD `cancelled_by` int DEFAULT NULL, ADD `cancelled_at` datetime DEFAULT NULL');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;

-- Which account the money of a way of payment goes to, from a date on. Customer and supplier payments carry only the way of payment.
CREATE TABLE IF NOT EXISTS `money_method_accounts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `method` varchar(10) NOT NULL,
  `account_id` int NOT NULL,
  `starts_on` date NOT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_money_method` (`tenant_id`,`method`,`starts_on`),
  CONSTRAINT `fk_money_method_account` FOREIGN KEY (`account_id`) REFERENCES `money_accounts` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cash put in the bank, or taken from it.
CREATE TABLE IF NOT EXISTS `money_transfers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `from_account_id` int NOT NULL,
  `to_account_id` int NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `moved_on` date NOT NULL,
  `note` varchar(255) NOT NULL DEFAULT '',
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `cancel_reason` varchar(255) NOT NULL DEFAULT '',
  `cancelled_by` int DEFAULT NULL,
  `cancelled_at` datetime DEFAULT NULL,
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_money_transfers` (`tenant_id`,`status`,`moved_on`),
  CONSTRAINT `fk_money_transfers_from` FOREIGN KEY (`from_account_id`) REFERENCES `money_accounts` (`id`),
  CONSTRAINT `fk_money_transfers_to` FOREIGN KEY (`to_account_id`) REFERENCES `money_accounts` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What the supplier ledger has no room for: the account a payment left from, and a cancelled payment.
-- The payment itself and the balance stay in mptv_vendor_ledger.
CREATE TABLE IF NOT EXISTS `supplier_payment_info` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `ledger_id` int NOT NULL,
  `account_id` int DEFAULT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'posted',
  `reversal_id` int DEFAULT NULL,
  `purchase_request_id` int DEFAULT NULL,
  `cancel_reason` varchar(255) NOT NULL DEFAULT '',
  `cancelled_by` int DEFAULT NULL,
  `cancelled_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_supplier_payment_info` (`ledger_id`),
  KEY `idx_supplier_payment_reversal` (`reversal_id`),
  CONSTRAINT `fk_supplier_payment_ledger` FOREIGN KEY (`ledger_id`) REFERENCES `mptv_vendor_ledger` (`id`),
  CONSTRAINT `fk_supplier_payment_account` FOREIGN KEY (`account_id`) REFERENCES `money_accounts` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One message to the customers of an area, and what became of it for each of them.
CREATE TABLE IF NOT EXISTS `area_messages` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `hub_id` int DEFAULT NULL,
  `area_name` varchar(150) NOT NULL DEFAULT '',
  `service` varchar(12) NOT NULL DEFAULT '',
  `body` text NOT NULL,
  `channel` varchar(10) NOT NULL DEFAULT '',
  `sender` varchar(20) NOT NULL DEFAULT '',
  `created_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_area_messages` (`tenant_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `area_message_people` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `message_id` int NOT NULL,
  `customer_id` int NOT NULL,
  `name` varchar(150) NOT NULL,
  `phone` varchar(20) NOT NULL,
  `status` varchar(10) NOT NULL DEFAULT 'waiting',
  `error` varchar(255) NOT NULL DEFAULT '',
  `provider_ref` varchar(120) NOT NULL DEFAULT '',
  `tries` smallint NOT NULL DEFAULT 0,
  `sent_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_area_message_people` (`message_id`,`phone`),
  KEY `idx_area_message_people` (`tenant_id`,`message_id`,`status`),
  CONSTRAINT `fk_area_message_people` FOREIGN KEY (`message_id`) REFERENCES `area_messages` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every clean-up: who, how old, how many photos and how much space.
CREATE TABLE IF NOT EXISTS `photo_cleanups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `tenant_id` int NOT NULL DEFAULT 1,
  `before_date` date NOT NULL,
  `photos` int NOT NULL DEFAULT 0,
  `bytes` bigint NOT NULL DEFAULT 0,
  `done_by` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_photo_cleanups` (`tenant_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- A database from before had this table with another day column and a name instead of the login. Nothing ever wrote into it.
SET @s = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'photo_cleanups' AND COLUMN_NAME = 'done_at') = 0, 'DO 0', 'ALTER TABLE `photo_cleanups` DROP COLUMN `done_by`, ADD `done_by` int DEFAULT NULL AFTER `bytes`, CHANGE `done_at` `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD KEY `idx_photo_cleanups` (`tenant_id`,`created_at`)');
PREPARE p FROM @s;
EXECUTE p;
DEALLOCATE PREPARE p;

-- Two accounts to start with. Cash goes to the cash box, everything else to the bank. Change both on Cash and bank.
INSERT INTO `money_accounts` (`tenant_id`, `name`, `kind`, `sort`) SELECT 1, 'Cash', 'cash', 1 FROM (SELECT 1 AS x) one WHERE NOT EXISTS (SELECT 1 FROM (SELECT `id` FROM `money_accounts` WHERE `kind` = 'cash') a);
INSERT INTO `money_accounts` (`tenant_id`, `name`, `kind`, `sort`) SELECT 1, 'Bank', 'bank', 2 FROM (SELECT 1 AS x) one WHERE NOT EXISTS (SELECT 1 FROM (SELECT `id` FROM `money_accounts` WHERE `kind` = 'bank') a);
INSERT IGNORE INTO `money_method_accounts` (`tenant_id`, `method`, `account_id`, `starts_on`) SELECT 1, 'cash', MIN(`id`), '2000-01-01' FROM `money_accounts` WHERE `tenant_id` = 1 AND `kind` = 'cash';
INSERT IGNORE INTO `money_method_accounts` (`tenant_id`, `method`, `account_id`, `starts_on`) SELECT 1, 'other', MIN(`id`), '2000-01-01' FROM `money_accounts` WHERE `tenant_id` = 1 AND `kind` = 'cash';
INSERT IGNORE INTO `money_method_accounts` (`tenant_id`, `method`, `account_id`, `starts_on`) SELECT 1, 'gpay', MIN(`id`), '2000-01-01' FROM `money_accounts` WHERE `tenant_id` = 1 AND `kind` = 'bank';
INSERT IGNORE INTO `money_method_accounts` (`tenant_id`, `method`, `account_id`, `starts_on`) SELECT 1, 'online', MIN(`id`), '2000-01-01' FROM `money_accounts` WHERE `tenant_id` = 1 AND `kind` = 'bank';
INSERT IGNORE INTO `money_method_accounts` (`tenant_id`, `method`, `account_id`, `starts_on`) SELECT 1, 'bank', MIN(`id`), '2000-01-01' FROM `money_accounts` WHERE `tenant_id` = 1 AND `kind` = 'bank';
