-- MP TV: the warranty PERIOD on a unit, alongside the date it runs out.
--
-- WHY
--
-- `machines.warranty_expiry` has existed since the original table and the
-- controller has always read and written it — but no form ever offered a field
-- for it, so on live data it is NULL on every row. The Stock page filled the
-- gap by putting `expiry_date` under a heading that said "Warranty", which is a
-- different column meaning a different thing (req.md §6.1: when the unit itself
-- comes off the network). One wrong number under one right-sounding heading.
--
-- The desk asks the question two ways and both have to be answerable:
--
--   "how long is the warranty on this ONT"  → a period: 12 months, 24 months
--   "is this box still under warranty"      → a date to compare against today
--
-- A period alone cannot answer the second without knowing what it counts from,
-- and a date alone loses what was actually sold — a box bought with 24 months
-- and one bought with 12 look identical the day before they both expire. So
-- both are stored, and the date is derived from the period when the period is
-- what was entered.
--
-- WHAT IT COUNTS FROM, and why the column is not enough by itself:
--
-- The controller derives `warranty_expiry` as `on_date` + N months, falling
-- back to `installed_date`, then to the day the row was created. `on_date`
-- (migration 146) is the day the unit came on, which is the day a vendor's
-- warranty is argued from — not the day it was bought and not the day it
-- reached the store, both of which can be months earlier.
--
-- The derived date stays EDITABLE. A vendor who honours a warranty from the
-- invoice date rather than the install date is common enough that overriding
-- the computed date has to be possible, and a stored date that can be corrected
-- is worth more than a computed one that cannot.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
      AND COLUMN_NAME = 'warranty_months') = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `warranty_months` SMALLINT(5) UNSIGNED DEFAULT NULL
       COMMENT ''the warranty as sold, in months; warranty_expiry is derived from it''',
  'SELECT "machines.warranty_months already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- "Whose warranty runs out this month" is a report, and without this it is a
-- full scan of every unit MP TV has ever owned.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
      AND INDEX_NAME = 'idx_machines_warranty') = 0,
  'CREATE INDEX `idx_machines_warranty` ON `machines` (`tenant_id`, `warranty_expiry`)',
  'SELECT "idx_machines_warranty already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Nothing is back-filled. Every existing row has warranty_expiry NULL because
-- no form ever set it, and inventing a period for units already in the field
-- would put a number on screen that nobody entered and nobody can vouch for.
