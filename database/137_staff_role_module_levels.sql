-- MP TV §5.1 — give a module grant a LEVEL instead of only an existence.
--
-- Until now a row in `staff_role_modules` meant "this role has this module",
-- and that meant everything: open the Recharge module for the Help Desk so
-- they can look a payment up, and they can also delete one. There was no way
-- to say "read this, do not change it", which is the shape most of these
-- permissions actually want.
--
-- A grant now carries a level, following the model already proven in the
-- realestate CRM:
--
--   edit    read and write   (GET, POST, PUT, PATCH, DELETE)
--   view    read only        (GET / HEAD)
--   hidden  no row at all    — absence is the third state, so nothing to store
--
-- Existing rows migrate to 'edit'. That is deliberate and is the only value
-- that changes nothing: today every granted module is already read-write, so
-- stamping 'edit' preserves exactly the access each role has right now. A
-- migration to permissions is the wrong place to surprise somebody, in either
-- direction — silently tightening to 'view' would break live work, and would
-- do it as a 403 nobody could trace back to this file.
--
-- Idempotent, like every migration here: re-running it must not fail on a
-- column that already exists, hence the information_schema guard.

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'staff_role_modules'
     AND COLUMN_NAME  = 'access_level'
);

SET @sql := IF(@col_exists = 0,
  "ALTER TABLE `staff_role_modules`
     ADD COLUMN `access_level` ENUM('view','edit') NOT NULL DEFAULT 'edit'
     COMMENT 'view = read only; edit = read and write. Hidden is the absence of the row.'
     AFTER `module_key`",
  "SELECT 'staff_role_modules.access_level already present' AS note"
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Any row written before this column existed is read-write by definition.
UPDATE `staff_role_modules` SET `access_level` = 'edit' WHERE `access_level` IS NULL;
