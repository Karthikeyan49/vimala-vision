-- MP TV: the fields the split Asset and Stock pages need on the unit table.
--
-- `machines` is already the per-unit pool for everything a purchase put into
-- the system — migration 118 gave it `inventory_class` (asset | stock | spare)
-- and `item_type`. Splitting the one Stocks-and-Assets screen into an Asset
-- page and a Stock page is therefore a UI split over data that already
-- distinguishes them, not a new table.
--
-- Column notes:
--   brand         who badged it, as distinct from `make` (who manufactured it).
--        The client asks for both on batteries and the two genuinely differ —
--        an Exide-branded cell made by someone else is the normal case.
--   item_subtype  the variant within a type. Today only Transmitter uses it
--        (external / internal), which is exactly why it is a column on the unit
--        and not two more entries in the type list: an external transmitter is
--        a transmitter, and any report grouping by type must see it as one.
--   on_date       the date the unit came on — what the client calls the "on
--        date" and asks for on every asset insert. Distinct from `purchased_on`
--        (when it was bought) and `inwarded_at` (when it reached the store):
--        a unit can be bought in March, inwarded in April and put on in May.
--   mac_address   ONT only. Held at unit level because it identifies the
--        physical box, like the serial, and is what support asks for first.
--
-- Serial number becomes mandatory for every asset and stock unit. That is
-- enforced in the controller, not with a UNIQUE key: existing rows may already
-- hold blanks or duplicates and a unique index would abort this migration on
-- live data. The index below just keeps the controller's duplicate check cheap
-- — the same trade-off migration 125 made for `operators`.`code`.

SET @mptv_unit_fields_done = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines' AND COLUMN_NAME = 'on_date'
);

SET @sql = IF(@mptv_unit_fields_done = 0,
  'ALTER TABLE `machines`
     ADD COLUMN `brand`        VARCHAR(120) NOT NULL DEFAULT '''',
     ADD COLUMN `item_subtype` VARCHAR(40)  NOT NULL DEFAULT '''',
     ADD COLUMN `on_date`      DATE         DEFAULT NULL,
     ADD COLUMN `mac_address`  VARCHAR(17)  NOT NULL DEFAULT ''''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'idx_machines_serial') = 0,
  'CREATE INDEX `idx_machines_serial` ON `machines` (`tenant_id`, `serial_no`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'machines'
                 AND INDEX_NAME = 'idx_machines_mac') = 0,
  'CREATE INDEX `idx_machines_mac` ON `machines` (`tenant_id`, `mac_address`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The Asset page and the Stock page each get their own type list, rather than
-- both filtering the one `dropdown_mptv_item_type` seeded in migration 124.
-- Two lists because they answer to two different people and grow apart: the
-- headend list gains equipment, the stock list stays ONT and box. The old key
-- is left alone so rows already carrying its values keep reading correctly.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_asset_type',
   '["OLT","Switch","EDFA","Transmitter","Splitter","Battery","UPS","QAM","Splicing Machine","OTDR","Power Meter","Fibre Cleaver","Other"]');

INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_stock_type', '["ONT","Set-top Box"]');

-- Transmitter is the only type with a variant today; the list exists so the
-- form has something to offer and so a second type can join without a migration.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_item_subtype', '["External","Internal"]');
