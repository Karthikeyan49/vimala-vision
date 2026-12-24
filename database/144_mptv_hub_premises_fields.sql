-- MP TV: what a hub costs and how the building is identified.
--
-- Column notes:
--   eb_service_number  the TNEB service connection number for the premises —
--        how the electricity bill is looked up, and the only handle the board
--        recognises.
--   phone              the landline or number that reaches the hub itself,
--        distinct from whichever technician is currently posted there
--        (`technician_id`, migration 126).
--   rent_amount / rent_due_day / landlord_name / landlord_phone   rent tracking.
--        A hub is rented premises and somebody has to be paid every month;
--        due_day is the day of the month (1–31), 0 meaning "not set".
--   other_materials    the odds and ends kept at the hub that are nobody's
--        serialised asset — ladders, drums, spare connectors. Free text on
--        purpose: the moment a thing is worth counting it belongs in Inventory
--        with a serial, not in a note.
--
-- The hub's actual equipment is NOT stored here. `machines.hub_id` already says
-- which unit sits at which hub, so "this hub's inventory" is a query, not a
-- column — the same rule the rest of this schema follows.

SET @mptv_hub_premises_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hubs' AND COLUMN_NAME = 'eb_service_number'
);

SET @sql = IF(@mptv_hub_premises_done = 0,
  'ALTER TABLE `hubs`
     ADD COLUMN `eb_service_number` VARCHAR(60)   NOT NULL DEFAULT '''',
     ADD COLUMN `phone`             VARCHAR(20)   NOT NULL DEFAULT '''',
     ADD COLUMN `rent_amount`       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
     ADD COLUMN `rent_due_day`      TINYINT(4)    NOT NULL DEFAULT 0,
     ADD COLUMN `landlord_name`     VARCHAR(150)  NOT NULL DEFAULT '''',
     ADD COLUMN `landlord_phone`    VARCHAR(20)   NOT NULL DEFAULT '''',
     ADD COLUMN `other_materials`   TEXT          DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
