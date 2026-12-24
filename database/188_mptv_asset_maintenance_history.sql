-- MP TV: asset maintenance and expiry marking history.
-- Run AFTER 100_alter_mptv_machines.sql and 118_mptv_v2_inventory_classes.sql.
--
-- `machines.last_maintenance_date`, `next_maintenance_date` and `expiry_date`
-- remain the current schedule used by alerts. They cannot be the history: every
-- new marking replaces the previous date. This table keeps one immutable row
-- per marking while the controller updates the current schedule in the same
-- transaction.
--
-- Existing assets are deliberately not backfilled. A current date proves that
-- something was entered, but not when it was entered or by whom; inventing an
-- audit event would make the history less trustworthy, not more complete.

CREATE TABLE IF NOT EXISTS `mptv_machine_maintenance` (
  `id`                    INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`             INT(11)      NOT NULL DEFAULT 1,
  `machine_id`            INT(11)      NOT NULL COMMENT 'machines.id; asset only',
  `maintenance_recorded`  TINYINT(1)   NOT NULL DEFAULT 0,
  `expiry_recorded`       TINYINT(1)   NOT NULL DEFAULT 0,
  `maintenance_date`      DATE         DEFAULT NULL COMMENT 'service date entered in this action',
  `expiry_date`           DATE         DEFAULT NULL COMMENT 'expiry value entered in this action; NULL may mean cleared',
  `next_maintenance_date` DATE         DEFAULT NULL COMMENT 'schedule produced by this action',
  `maintenance_frequency` VARCHAR(20)  NOT NULL DEFAULT 'monthly' COMMENT 'schedule rule at the time of the action',
  `notes`                 TEXT         DEFAULT NULL,
  `created_by`            INT(11)      DEFAULT NULL COMMENT 'users.user_id that recorded the action',
  `created_at`            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_machine_maint_asset` (`tenant_id`, `machine_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
