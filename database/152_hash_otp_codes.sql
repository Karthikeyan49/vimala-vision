-- Authentication hardening: store OTPs as a SHA-256 hash at rest, never the raw
-- 6-digit code. A hex SHA-256 digest is 64 chars, so `otp_code` must be widened
-- from its original VARCHAR(6). NOT NULL is preserved; the column has no default.
-- Guarded so the migration is safe to re-run on every deployment target.

SET @sql = IF((SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otp_verifications'
                 AND COLUMN_NAME = 'otp_code') < 64,
  'ALTER TABLE `otp_verifications` MODIFY `otp_code` VARCHAR(64) NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
