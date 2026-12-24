-- MP TV: the staff KYC and bank details the client keeps by hand today.
--
-- Column notes:
--   bank_account_no / bank_ifsc / bank_name / bank_account_name   where this
--        person is paid. account_name is held separately because it is often
--        not the employee's own name as spelled in `employees.name`, and a
--        transfer fails on the mismatch.
--   date_of_birth, pan_no, aadhaar_no, epf_no   statutory identifiers.
--
-- Aadhaar is displayed masked everywhere except the employee's own detail page,
-- matching how `operators.aadhaar_no` is already handled (migration 125).
--
-- Sizes are the real ones, so a wrong value fails on entry rather than being
-- silently truncated: PAN is exactly 10, Aadhaar exactly 12, IFSC exactly 11.
-- EPF UANs are 12 digits but the older member IDs are longer and alphanumeric,
-- so that one is generous.

SET @mptv_emp_kyc_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employees' AND COLUMN_NAME = 'pan_no'
);

SET @sql = IF(@mptv_emp_kyc_done = 0,
  'ALTER TABLE `employees`
     ADD COLUMN `date_of_birth`       DATE        DEFAULT NULL,
     ADD COLUMN `pan_no`              VARCHAR(10) NOT NULL DEFAULT '''',
     ADD COLUMN `aadhaar_no`          VARCHAR(12) NOT NULL DEFAULT '''',
     ADD COLUMN `epf_no`              VARCHAR(30) NOT NULL DEFAULT '''',
     ADD COLUMN `bank_account_no`     VARCHAR(30) NOT NULL DEFAULT '''',
     ADD COLUMN `bank_ifsc`           VARCHAR(11) NOT NULL DEFAULT '''',
     ADD COLUMN `bank_name`           VARCHAR(150) NOT NULL DEFAULT '''',
     ADD COLUMN `bank_account_name`   VARCHAR(150) NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
