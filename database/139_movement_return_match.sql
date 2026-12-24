-- MP TV v2 §6.5 — "the machine that comes back must be the one that went out."
--
-- Migration 119 stored what was read off the unit and whether it matched the
-- MACHINE RECORD. That is a useful check and it stays, but it is not the
-- sentence above. Both a log-out and a log-in were compared against the same
-- master row, so a technician could take out unit A, hand back unit B, and both
-- movements would pass as long as B's sticker happened to match the record --
-- and the one question the two-sided ledger exists to answer, "is this the same
-- physical unit", was never asked.
--
-- `return_matched` is that answer, kept apart from `serial_matched` because the
-- two failures are different problems with different people to talk to:
--
--   serial_matched = 0  what is written on the unit disagrees with our record
--                       -> the record is wrong, or the label is
--   return_matched = 0  what came back is not what went out
--                       -> a unit has been swapped, and one of them is missing
--
-- NULL rather than 1 as the default, and it means "not asked": every row
-- already in the table, every `out` row (which has nothing to be compared
-- against yet), and any `in` row whose matching `out` recorded no reading. A
-- default of 1 would backfill thousands of rows as "verified, and it passed",
-- which is a claim about units nobody ever looked at.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machine_movements'
                 AND COLUMN_NAME = 'return_matched') = 0,
  'ALTER TABLE `machine_movements`
     ADD COLUMN `return_matched` TINYINT(1) NULL DEFAULT NULL
     COMMENT ''in rows only: does the unit read the same as it did on the way out. NULL = not asked''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
