-- MP TV: a box swap can now also collect cash FROM the operator (an
-- out-of-warranty / upgrade charge), on top of the replacement box. That is the
-- opposite direction to the existing cash-in-lieu, where MP TV pays the operator
-- when it has no box to give.
--
-- cash_direction records which way the money on a row went, so the register can
-- say "collected" or "paid" without guessing from the mode:
--   'in'  operator paid MP TV (a swap with additional cash)
--   'out' MP TV paid the operator (cash instead of a box)
-- NULL on the historical rows, which are all cash-in-lieu ('out') by definition;
-- the read defaults them accordingly.

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_box_replacements'
              AND COLUMN_NAME = 'cash_direction');
SET @sql := IF(@c = 0,
  "ALTER TABLE `mptv_box_replacements` ADD COLUMN `cash_direction` VARCHAR(4) NULL DEFAULT NULL AFTER `cash_amount`",
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Every existing cash row was money paid out to the operator.
UPDATE `mptv_box_replacements`
   SET `cash_direction` = 'out'
 WHERE `mode` = 'cash' AND (`cash_direction` IS NULL OR `cash_direction` = '');
