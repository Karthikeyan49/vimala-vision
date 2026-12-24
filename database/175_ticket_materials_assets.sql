-- MP TV: a ticket's materials can be ASSETS, not only stock.
--
-- A material line used to be a stock product (products.id) whose approval draws
-- the quantity off the shelf. The desk asked for the technician's picker to list
-- ASSETS instead — headend/kit units tracked as serialised machines — chosen by
-- type with a quantity, and for approval to take that many in-stock units of the
-- type out of inventory (owner's call: assets only, type + quantity).
--
-- So a line now carries a kind. An `asset` line names an `asset_type` and a
-- quantity, has no product_id, and on approval records the exact machine ids it
-- consumed (so a reject can put them back). A `stock` line is unchanged.
--
-- Idempotent: MariaDB honours IF NOT EXISTS on ADD COLUMN, and re-MODIFYing a
-- column already nullable is a no-op. Safe to run repeatedly.

ALTER TABLE `ticket_materials`
  MODIFY COLUMN `product_id` INT(11) NULL;
ALTER TABLE `ticket_materials`
  ADD COLUMN IF NOT EXISTS `item_kind` VARCHAR(10) NOT NULL DEFAULT 'stock' AFTER `product_id`;
ALTER TABLE `ticket_materials`
  ADD COLUMN IF NOT EXISTS `asset_type` VARCHAR(150) NULL AFTER `item_kind`;
ALTER TABLE `ticket_materials`
  ADD COLUMN IF NOT EXISTS `consumed_machine_ids` TEXT NULL AFTER `stock_issue_id`;
