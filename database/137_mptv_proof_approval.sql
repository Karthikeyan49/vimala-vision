-- MP TV: approving the technician's proof photo, on the ticket itself.
--
-- WHY
--
-- The owner removed the separate Job Visits page: a visit is not a thing you go
-- and look at on its own, it is evidence attached to a ticket. Everything that
-- page offered — the GPS session, the photo — already appears on the ticket, so
-- the only piece missing was the office deciding "yes, that photo shows the job
-- done". That decision had nowhere to live, so it is recorded here against the
-- attendance session that produced the photo.
--
--   proof_approved_at   when the office accepted the photo
--   proof_approved_by   which user accepted it — kept so a disputed job can be
--                       traced to a person, not just a timestamp
--   proof_rejected_note why it was sent back, when it was
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND COLUMN_NAME = 'proof_approved_at') = 0,
  'ALTER TABLE `attendance_logs` ADD COLUMN `proof_approved_at` DATETIME NULL DEFAULT NULL AFTER `proof_image_path`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND COLUMN_NAME = 'proof_approved_by') = 0,
  'ALTER TABLE `attendance_logs` ADD COLUMN `proof_approved_by` INT NULL DEFAULT NULL AFTER `proof_approved_at`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND COLUMN_NAME = 'proof_rejected_note') = 0,
  'ALTER TABLE `attendance_logs` ADD COLUMN `proof_rejected_note` VARCHAR(255) NULL DEFAULT NULL AFTER `proof_approved_by`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The office queue is "approved photos, newest first", so the index is on the
-- approval column rather than on the session.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_logs'
                 AND INDEX_NAME = 'idx_attendance_proof_approved') = 0,
  'CREATE INDEX `idx_attendance_proof_approved` ON `attendance_logs` (`tenant_id`, `proof_approved_at`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
