-- MP TV: a draft operator has not been given a hub yet, and the operators
-- table has to be able to say so.
--
-- THE BUG
--
-- Exactly the one migration 163 fixed for `employees`, in the table next door.
-- "Save as Draft" is for the operator whose paperwork has not come back — no
-- TCCL ID yet, no coordinates, and often no hub decided. The controller
-- relaxed all of those to optional and the INSERT then failed with a bare
-- "Internal server error":
--
--   SQLSTATE[23000]: 1452 Cannot add or update a child row: a foreign key
--   constraint fails (`operators`, CONSTRAINT `fk_operators_hub`
--   FOREIGN KEY (`hub_id`) REFERENCES `hubs` (`id`))
--
-- `operators.hub_id` is INT NOT NULL DEFAULT 0 with a foreign key to `hubs.id`.
-- 0 is not a hub, so the key rejected the row; NULL was no escape either,
-- because the column forbade it. There was no value the controller could have
-- written for "not decided yet".
--
-- THE FIX
--
-- The same one: make the column nullable, so "no hub" has a spelling. NULL is
-- the honest one — 0 is a hub id that does not exist, which is how this
-- started.
--
-- Nothing else has to change to read it. Every query that brings a hub back
-- with an operator uses LEFT JOIN, the API formats the column as (int) so NULL
-- reaches the browser as 0 exactly as it does today, and a finished operator
-- still cannot be saved without a hub — that requirement lives in the
-- controller and applies to every status except `draft`, including the moment
-- a draft is promoted out of it.
--
-- No backfill: every existing row points at a real hub, because the foreign key
-- has been there enforcing it. The UPDATE at the end is only for a database
-- where the constraint was dropped at some point and zeroes got in.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

-- ── hub_id becomes optional ────────────────────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'hub_id' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `operators` MODIFY COLUMN `hub_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── and 0, if any ever got in, means "none" ────────────────────────────────
UPDATE `operators` SET `hub_id` = NULL WHERE `hub_id` = 0;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
