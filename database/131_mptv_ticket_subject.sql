-- MP TV: a ticket can be raised against an OPERATOR, not only a customer.
-- Run AFTER 101_alter_mptv_tickets.sql and 116_sever_mptv_operators_from_customers.sql
--
-- The client's Help Desk takes calls from both. An operator rings about their
-- feed the same way a direct customer rings about their box, and until now the
-- only way to log that was to pick some customer and hope whoever read it later
-- understood. `tickets.customer_id` is NOT NULL with a foreign key, so an
-- operator ticket had nowhere to go.
--
-- `tickets.operator_id` was SUPPOSED to already exist: 101 adds it as "NULL for
-- Direct-customer tickets", back when a customer belonged to an operator, and
-- 116 severed that relationship and left the column unused.
--
-- It does NOT exist on this database. 101 guards its whole ADD COLUMN block on
-- `resolution_type` being absent, so on any host where resolution_type arrived
-- by another route the block was skipped in full and operator_id never landed.
-- This file therefore adds it rather than assuming it — guarded, so a host
-- where 101 did run is unaffected.
--
-- What changes:
--   subject_type   'customer' | 'operator' — which of the two ids is the subject
--   customer_id    becomes NULLable, and loses its foreign key
--
-- WHY THE FOREIGN KEY GOES. An operator ticket has customer_id NULL. MySQL does
-- permit NULL under a foreign key, so the constraint could technically stay —
-- but it would then be a constraint that silently applies to half the table and
-- not the other half, which is worse than no constraint at all because it reads
-- as a guarantee. The controller validates the subject explicitly instead, and
-- validates BOTH kinds, which the key never did.
--
-- Every existing row is a customer ticket. The column default says so and the
-- backfill makes it explicit rather than relying on the default having been
-- applied — a column added to a table with rows takes the default, but stating
-- it costs one statement and removes the doubt.

-- ── subject_type ───────────────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'subject_type') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `subject_type` VARCHAR(20) NOT NULL DEFAULT ''customer''
     COMMENT ''customer | operator — which id below is the subject of this ticket''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE `tickets` SET `subject_type` = 'customer'
 WHERE `subject_type` NOT IN ('customer', 'operator') OR `subject_type` = '';

-- ── the foreign key must go before the column can be made NULLable ────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND CONSTRAINT_NAME = 'fk_tickets_customer') > 0,
  'ALTER TABLE `tickets` DROP FOREIGN KEY `fk_tickets_customer`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Guarded on IS_NULLABLE so a re-run is a no-op rather than a rewrite of the
-- whole table — MODIFY COLUMN rebuilds it, which is not free on a live box.
SET @sql = IF((SELECT IS_NULLABLE FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'customer_id') = 'NO',
  'ALTER TABLE `tickets` MODIFY COLUMN `customer_id` INT(11) DEFAULT NULL
     COMMENT ''NULL when subject_type = operator''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- A customer ticket carrying customer_id 0 rather than NULL would read as
-- "customer number zero" everywhere downstream. Normalise the two rows-worth of
-- ambiguity now rather than teaching every query to treat 0 as absent.
UPDATE `tickets` SET `customer_id` = NULL WHERE `customer_id` = 0;

-- ── operator_id — see the note above on why this is not assumed ───────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND COLUMN_NAME = 'operator_id') = 0,
  'ALTER TABLE `tickets` ADD COLUMN `operator_id` INT(11) DEFAULT NULL
     COMMENT ''NULL when subject_type = customer''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Same normalisation as customer_id above: 0 is not "operator number zero".
UPDATE `tickets` SET `operator_id` = NULL WHERE `operator_id` = 0;

-- ── indexes the board actually filters on ─────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_subject') = 0,
  'CREATE INDEX `idx_tickets_subject` ON `tickets` (`tenant_id`, `subject_type`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_operator') = 0,
  'CREATE INDEX `idx_tickets_operator` ON `tickets` (`tenant_id`, `operator_id`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
