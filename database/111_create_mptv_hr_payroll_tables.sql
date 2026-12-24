-- MP TV: HR payroll and salary advances.
--
-- The template and realestate-crm both key these on an `employee_key` VARCHAR.
-- This build's `employees` table has no such column (create_employees.sql), so
-- both tables key on `employees.id` like every other MP TV table, and the FK
-- makes an orphaned payroll row impossible.

-- ── Salary terms live on the employee ────────────────────────────────────────
-- Monthly figures, not annual — that is how they are quoted and paid here.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees'
      AND COLUMN_NAME = 'basic_salary') = 0,
  'ALTER TABLE `employees`
     ADD COLUMN `basic_salary` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `hra`          DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `allowances`   DECIMAL(12,2) NOT NULL DEFAULT 0.00',
  'SELECT "employees salary columns already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Salary advances ──────────────────────────────────────────────────────────
-- An advance is paid out on one date and recovered from one payroll month. Both
-- are recorded, because they are frequently not the same month: money handed
-- over on the 28th is normally recovered from the following month's salary.
CREATE TABLE IF NOT EXISTS `employee_advances` (
  `id`            INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`     INT(11)       NOT NULL DEFAULT 1,
  `employee_id`   INT(11)       NOT NULL,
  `advance_date`  DATE          NOT NULL,
  `payroll_month` VARCHAR(7)    NOT NULL COMMENT 'YYYY-MM this is recovered from',
  `amount`        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `status`        VARCHAR(20)   NOT NULL DEFAULT 'pending'
                  COMMENT 'pending | recovered — set to recovered when payroll is paid',
  `notes`         VARCHAR(255)  DEFAULT NULL,
  `created_by`    INT(11)       DEFAULT NULL COMMENT 'users.user_id',
  `created_at`    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_advances_month` (`tenant_id`, `payroll_month`),
  KEY `idx_advances_employee` (`tenant_id`, `employee_id`),
  CONSTRAINT `fk_advances_employee`
    FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── Payroll ──────────────────────────────────────────────────────────────────
-- One row per employee per month. UNIQUE on (tenant, employee, month) so
-- generating a month twice corrects the draft rather than paying twice.
--
-- earned_* and net_pay are stored rather than derived: they are what was
-- actually paid, and recomputing them later from today's basic_salary or a
-- since-corrected attendance register would rewrite history.
CREATE TABLE IF NOT EXISTS `payroll` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `employee_id`    INT(11)       NOT NULL,
  `month`          VARCHAR(7)    NOT NULL COMMENT 'YYYY-MM',
  `working_days`   DECIMAL(5,1)  NOT NULL DEFAULT 0.0,
  `payable_days`   DECIMAL(5,1)  NOT NULL DEFAULT 0.0 COMMENT 'present + leave + half at 0.5',
  `basic_salary`   DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'the month rate, snapshotted',
  `hra`            DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `allowances`     DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `gross_pay`      DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'pro-rated by payable_days',
  `advance_deduction` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `other_deductions`  DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `net_pay`        DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `status`         VARCHAR(20)   NOT NULL DEFAULT 'draft' COMMENT 'draft | paid',
  `notes`          VARCHAR(255)  DEFAULT NULL,
  `paid_at`        DATETIME      DEFAULT NULL,
  `created_at`     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payroll_emp_month` (`tenant_id`, `employee_id`, `month`),
  KEY `idx_payroll_month` (`tenant_id`, `month`),
  CONSTRAINT `fk_payroll_employee`
    FOREIGN KEY (`employee_id`) REFERENCES `employees` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
