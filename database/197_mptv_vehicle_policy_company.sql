-- MP TV: the company a vehicle's insurance policy is held under.
--
-- Distinct from insurance_provider (migration 161), which names the insurer the
-- desk buys from. The policy company is who the policy is issued in the name of
-- — the owning/financing entity on the certificate — and the renewal form asks
-- for it alongside the provider and the expiry.

SET @sql := IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicles'
      AND COLUMN_NAME = 'insurance_company') = 0,
  "ALTER TABLE `vehicles` ADD COLUMN `insurance_company` VARCHAR(120) NOT NULL DEFAULT '' AFTER `insurance_provider`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
