-- MP TV v2 §3.5 — company vehicle movements are tracked.
-- Run AFTER create_employees.sql and 096_create_mptv_hubs_table.sql
--
-- Modelled on `machine_movements` rather than as a GPS trail: §3.5 asks for
-- movements, and what MP TV can actually record by hand is who took which
-- vehicle, when, where to and the odometer at each end. A live tracker would
-- need hardware nobody has specified.
--
-- Two tables because a vehicle is a thing that persists and a trip is an event.
-- Putting "current driver" on the vehicle would be a cached answer that goes
-- stale; it is derived from the last open trip instead, the same rule
-- machine_movements already follows for a machine's whereabouts.

CREATE TABLE IF NOT EXISTS `vehicles` (
  `id`            INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)      NOT NULL DEFAULT 1,
  `vehicle_code`  VARCHAR(40)  NOT NULL DEFAULT '' COMMENT 'VEH-0001, auto-generated',
  `registration`  VARCHAR(40)  NOT NULL COMMENT 'number plate — what everyone actually calls it',
  `make`          VARCHAR(120) NOT NULL DEFAULT '',
  `model`         VARCHAR(120) NOT NULL DEFAULT '',
  `vehicle_type`  VARCHAR(40)  NOT NULL DEFAULT 'bike' COMMENT 'bike | car | van | truck',
  `hub_id`        INT(11)      NOT NULL DEFAULT 0 COMMENT 'hub it is based at',
  `status`        VARCHAR(20)  NOT NULL DEFAULT 'active' COMMENT 'active | in_service | retired',
  `notes`         TEXT         DEFAULT NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vehicles_t_code` (`tenant_id`, `vehicle_code`),
  UNIQUE KEY `uq_vehicles_t_reg`  (`tenant_id`, `registration`),
  KEY `idx_vehicles_hub` (`hub_id`),
  KEY `idx_vehicles_status` (`tenant_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per trip. `returned_at` NULL means the vehicle is still out, which is
-- the same open/closed shape a machine movement uses — one query answers "what
-- is out right now" for either.
CREATE TABLE IF NOT EXISTS `vehicle_movements` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `vehicle_id`     INT(11)       NOT NULL,
  `employee_id`    INT(11)       NOT NULL COMMENT 'who took it',
  `ticket_id`      INT(11)       DEFAULT NULL COMMENT 'the job it went out for, when there is one',
  `purpose`        VARCHAR(200)  NOT NULL DEFAULT '',
  `destination`    VARCHAR(200)  NOT NULL DEFAULT '',
  `taken_at`       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `returned_at`    DATETIME      DEFAULT NULL COMMENT 'NULL = still out',
  `odometer_start` INT(11)       DEFAULT NULL COMMENT 'km on the clock when taken',
  `odometer_end`   INT(11)       DEFAULT NULL,
  `notes`          TEXT          DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_veh_mov_vehicle` (`vehicle_id`, `taken_at`),
  KEY `idx_veh_mov_employee` (`employee_id`),
  KEY `idx_veh_mov_open` (`tenant_id`, `returned_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
