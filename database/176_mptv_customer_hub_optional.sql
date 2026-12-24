-- Migration 176: MP TV customer hub optional for drafts.
-- A draft customer has not been given a hub yet, and the customers
-- table has to be able to say so.
--
-- THE BUG
--
-- Exactly the one migration 163 fixed for `employees` and 169 fixed for
-- `operators`, in the table next door. "Save as Draft" is for the customer
-- whose paperwork has not come back — no code allocated, no coordinates, and
-- often no hub decided. The controller relaxes all of those to optional for a
-- draft, and the INSERT then fails with a bare "Internal server error":
--
--   SQLSTATE[23000]: 1452 Cannot add or update a child row: a foreign key
--   constraint fails (`customers`, CONSTRAINT `fk_customers_hub`
--   FOREIGN KEY (`hub_id`) REFERENCES `hubs` (`id`))
--
-- `customers.hub_id` is INT NOT NULL DEFAULT 0 with a foreign key to `hubs.id`.
-- 0 is not a hub, so the key rejects the row; NULL is no escape either, because
-- the column forbids it. There is no value the controller could write for
-- "not decided yet".
--
-- THE FIX
--
-- The same one: make the column nullable, so "no hub" has a spelling. NULL is
-- the honest one — 0 is a hub id that does not exist, which is how this
-- started.
--
-- Nothing else has to change to read it. Every query that brings a hub back
-- with a customer uses LEFT JOIN, the API formats the column as (int) so NULL
-- reaches the browser as 0 exactly as it does today, and a finished customer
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
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customers'
                 AND COLUMN_NAME = 'hub_id' AND IS_NULLABLE = 'NO') = 1,
  'ALTER TABLE `customers` MODIFY COLUMN `hub_id` INT(11) NULL DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── and 0, if any ever got in, means "none" ────────────────────────────────
UPDATE `customers` SET `hub_id` = NULL WHERE `hub_id` = 0;

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
