-- machines.hub_id: replace the sentinel 0 with NULL, then enforce the relation.
--
-- The column was INT NOT NULL, and the controller wrote 0 whenever no hub was
-- chosen (`$body['hub_id'] ?? 0`). A foreign key treats 0 as a reference to a
-- row that does not exist, so those three rows blocked the constraint in
-- migration 133 — and more importantly, 0 is a magic value every reader had to
-- know meant "unassigned". NULL says it in the type system instead.
--
-- Safe on the existing data and on the code:
--   * the list query already uses LEFT JOIN hubs, so NULL joins cleanly
--   * the frontend already reads it as `item.hub_id ? String(item.hub_id) : ""`,
--     which treats 0 and NULL identically
--   * AdminMachineController is updated in the same change to write NULL
--     rather than 0, so no new zeros can appear
--
-- Guarded and re-runnable.

-- 1 · allow NULL
SET @sql = IF((SELECT IS_NULLABLE FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND COLUMN_NAME = 'hub_id') = 'NO',
  'ALTER TABLE `machines` MODIFY `hub_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- 2 · retire the sentinel
UPDATE `machines` SET `hub_id` = NULL WHERE `hub_id` = 0;

-- 3 · now the relation can be enforced
SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_machines_hub') = 0,
  'ALTER TABLE `machines` ADD CONSTRAINT `fk_machines_hub` FOREIGN KEY (`hub_id`) REFERENCES `hubs`(`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
