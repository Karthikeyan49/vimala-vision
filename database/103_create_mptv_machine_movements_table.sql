-- MP TV: machine_movements — two-sided out/in ledger (req.md §6.5)
-- Run AFTER create_machines.sql, create_employees.sql, 101_alter_mptv_tickets.sql
-- Never a status flag on the machine: the machine's current state is derived
-- from the LAST movement row. `machines.status` is kept in sync as a cache only.

CREATE TABLE IF NOT EXISTS `machine_movements` (
  `id`          INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)      NOT NULL DEFAULT 1,
  `machine_id`  INT(11)      NOT NULL,
  `direction`   VARCHAR(10)  NOT NULL COMMENT 'out | in',
  `employee_id` INT(11)      NOT NULL COMMENT 'technician who took it out / brought it back',
  `ticket_id`   INT(11)      DEFAULT NULL,
  `purpose`     VARCHAR(200) NOT NULL DEFAULT '',
  `moved_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `notes`       TEXT         DEFAULT NULL,
  `created_at`  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_machine_movements_tenant` (`tenant_id`),
  KEY `idx_machine_movements_machine` (`machine_id`, `moved_at`),
  KEY `idx_machine_movements_employee` (`employee_id`),
  KEY `idx_machine_movements_ticket` (`ticket_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
