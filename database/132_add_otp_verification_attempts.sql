-- Authentication hardening: cap OTP guesses before a code is burned.
-- Guarded so the migration is safe to re-run on every deployment target.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otp_verifications'
                 AND COLUMN_NAME = 'attempts') = 0,
  'ALTER TABLE `otp_verifications` ADD COLUMN `attempts` INT NOT NULL DEFAULT 0',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
