-- MP TV: hr_attendance — the daily attendance register.
--
-- Deliberately NOT `attendance_logs`. That table holds §3.1 proof-of-visit
-- sessions: a technician switches GPS on at a customer's door, does the job,
-- uploads a photo and switches it off — several rows a day, each tied to a
-- ticket. Migration 106 dropped its UNIQUE (tenant, employee, date) precisely so
-- that could happen. Daily attendance is the opposite shape: exactly one row per
-- person per day, and that uniqueness is the thing that makes it a register.
-- Putting both on one table is what made "GPS Attendance" read as if a
-- technician's whole day were accounted for by the jobs they happened to visit.
--
-- Keyed on employees.id — the template's HR module keys on an `employee_key`
-- column this build's employees table does not have (see create_employees.sql).

CREATE TABLE IF NOT EXISTS `hr_attendance` (
  `id`           INT(11)        NOT NULL AUTO_INCREMENT,
  `tenant_id`    INT(11)        NOT NULL DEFAULT 1,
  `employee_id`  INT(11)        NOT NULL,
  `date`         DATE           NOT NULL,
  `status`       VARCHAR(20)    NOT NULL DEFAULT 'present'
                 COMMENT 'present | absent | half_day | leave | week_off | holiday',
  `check_in`     DATETIME       DEFAULT NULL,
  `check_out`    DATETIME       DEFAULT NULL,
  -- Stored, not derived, because it is the number payroll would be run from and
  -- a manager may correct it by hand after a missed check-out.
  `hours_worked` DECIMAL(5,2)   DEFAULT NULL,
  `late_minutes` INT(11)        NOT NULL DEFAULT 0,
  `source`       VARCHAR(20)    NOT NULL DEFAULT 'manual'
                 COMMENT 'self | manual | auto',
  `note`         VARCHAR(255)   DEFAULT NULL,
  `marked_by`    INT(11)        DEFAULT NULL COMMENT 'users.user_id who recorded it',
  `created_at`   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  -- One row per person per day. Also what makes a repeated check-in a no-op
  -- rather than a second row.
  UNIQUE KEY `uq_hr_attendance_emp_date` (`tenant_id`, `employee_id`, `date`),
  KEY `idx_hr_attendance_tenant_date` (`tenant_id`, `date`),
  KEY `idx_hr_attendance_status` (`tenant_id`, `status`),
  CONSTRAINT `fk_hr_attendance_employee`
    FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
