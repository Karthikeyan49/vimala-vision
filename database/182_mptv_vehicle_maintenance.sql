-- MP TV: what was actually done to a vehicle, and when.
-- Run AFTER 121_mptv_v2_vehicles.sql and 142_inventory_pool.sql
--
-- WHY
--
-- Migration 142 gave `vehicles` a service SCHEDULE — `maintenance_required`,
-- `maintenance_frequency`, `last_maintenance_date` and `next_maintenance_date`,
-- stamped by the same Mptv::nextMaintenanceDate() that schedules a GPON node so
-- a van and a headend cannot report their servicing differently. That schedule
-- answers exactly one question, and answers it well:
--
--     is this vehicle due?
--
-- It cannot answer any of the questions somebody standing at the workshop
-- actually asks:
--
--     what was done to TN-33-AB-1234 in March, and where?
--     is this the third clutch this year, or the first?
--     what has this van cost to keep on the road?
--     what was the odometer at the last service?
--
-- because `last_maintenance_date` is ONE DATE and the next service OVERWRITES
-- it. Four services in a year leave one date behind, and the three that explain
-- why the van keeps coming back have already been thrown away. A date is not a
-- history; it is the last line of one, with the rest deleted.
--
-- So: one row per service event, which is what a service is — an event, with a
-- day, a garage, a bill and a reading on the clock. `vehicle_movements`
-- (migration 121) is already the event ledger for trips, for exactly the same
-- reason: a vehicle is a thing that persists and what happens to it is not.
--
-- ## Why the 142 columns stay, and are not moved in here
--
-- The obvious-looking tidy-up is to drop `last_maintenance_date` and read it
-- back as MAX(service_date) instead. That would be wrong, and 161 already made
-- the same call the other way round for the papers:
--
--   * The 142 columns are the SCHEDULE — the rule (`maintenance_required`,
--     `maintenance_frequency`) and the answer it produces (`next_maintenance_date`).
--     "Which vehicles are overdue this week" is a dashboard query against an
--     indexed column (idx_vehicles_next_maint), not a GROUP BY over history.
--   * This table is the RECORD — what happened. It carries no schedule and
--     computes no due date.
--
-- They are two different facts, not two copies of one, so this is not the
-- duplication DB-NORMALIZATION Rule B forbids. What WOULD be duplication is a
-- second `next_service_date` on these rows: there is none, deliberately. The
-- controller writes the history row and re-stamps the vehicle's two schedule
-- columns in the same transaction, through the same helper as everywhere else,
-- so the schedule cannot drift from the record that moved it.
--
-- Vehicles already in the fleet are NOT backfilled with a synthetic row from
-- `last_maintenance_date`. That date says a service happened; it does not say
-- what was done, where, or what it cost, and inventing a row with an empty
-- garage and a zero cost would put a fiction into the cost total the first
-- report sums. The history starts empty and starts honest.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

CREATE TABLE IF NOT EXISTS `mptv_vehicle_maintenance` (
  `id`           INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)       NOT NULL DEFAULT 1,
  `vehicle_id`   INT(11)       NOT NULL COMMENT 'vehicles.id — the van this was done to',
  `service_date` DATE          NOT NULL COMMENT 'the day it went in, not the day it was typed',
  `service_type` VARCHAR(40)   NOT NULL DEFAULT 'routine'
                 COMMENT 'routine | repair | inspection — a scheduled service, a breakdown, or an FC/pollution check',
  `odometer`     INT(11)       DEFAULT NULL
                 COMMENT 'km on the clock at the service — NULL when nobody wrote it down, never 0',
  `garage`       VARCHAR(150)  NOT NULL DEFAULT '' COMMENT 'who did the work',
  `cost`         DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'what the bill came to',
  `notes`        TEXT          DEFAULT NULL COMMENT 'what was actually done',
  `created_by`   INT(11)       DEFAULT NULL COMMENT 'users.id — who recorded it',
  `created_at`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- The only read there is: this vehicle's services, newest first. tenant_id
  -- leads because every query is tenant-scoped before it is anything else.
  KEY `idx_mptv_veh_maint_vehicle` (`tenant_id`, `vehicle_id`, `service_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
