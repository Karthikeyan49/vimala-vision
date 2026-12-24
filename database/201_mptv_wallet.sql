-- MP TV: a single company wallet. Staff top it up; every recharge draws its
-- amount down automatically. One balance per tenant (this is THE wallet), with a
-- transaction ledger behind it so the running figure can always be explained.

CREATE TABLE IF NOT EXISTS `mptv_wallet` (
  `id`         INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`  INT(11)       NOT NULL DEFAULT 1,
  `balance`    DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  `created_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_wallet_tenant` (`tenant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mptv_wallet_transactions` (
  `id`            INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)       NOT NULL DEFAULT 1,
  -- Signed: positive is money in (top-up), negative is money out (a recharge).
  `amount`        DECIMAL(14,2) NOT NULL,
  `kind`          VARCHAR(20)   NOT NULL COMMENT 'topup | recharge | adjustment',
  `reference`     VARCHAR(120)  DEFAULT NULL,
  `recharge_id`   INT(11)       DEFAULT NULL COMMENT 'set when the movement is a recharge',
  `balance_after` DECIMAL(14,2) NOT NULL,
  `notes`         TEXT          DEFAULT NULL,
  `created_by`    INT(11)       DEFAULT NULL,
  `created_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_wallet_tx_tenant` (`tenant_id`, `created_at`),
  KEY `idx_mptv_wallet_tx_recharge` (`tenant_id`, `recharge_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed the single wallet row so the balance is always readable.
INSERT IGNORE INTO `mptv_wallet` (`tenant_id`, `balance`) VALUES (1, 0.00);
