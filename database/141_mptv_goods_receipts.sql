-- MP TV: goods receipts — one purchase, many deliveries.
--
-- Named `mptv_goods_receipts`, not `goods_receipts`: the template ships a
-- procurement module whose own `goods_receipts` table is keyed on `grn_id` and
-- hangs off `purchase_orders`, and CREATE TABLE IF NOT EXISTS would have
-- silently done nothing on any database that has it — leaving this code writing
-- columns that are not there. The same reason AdminMptvPurchaseRequestController
-- carries the prefix.
-- Run AFTER 105_create_mptv_purchase_requests_table.sql and 140_purchase_request_bill_lines.sql
--
-- Receiving was all-or-nothing: one call moved the whole request to `purchased`
-- and inwarded every line. Deliveries do not arrive that way. A bill for eight
-- lines turns up as two lines today, five next week and one never, and the
-- store keeper needs the request to keep saying what is still owed.
--
-- So a receipt becomes its own record — the GRN — and a request collects as
-- many as it takes. What has arrived is never stored on the line: it is
--     SUM(mptv_goods_receipt_lines.quantity) over the receipts that are not void
-- and outstanding is the ordered quantity minus that. A stored `qty_received`
-- would be a calculated column, and the first voided receipt would leave it
-- disagreeing with the receipts it was supposed to summarise.
--
-- Voiding rather than deleting, for the same reason a GRN is numbered at all:
-- it is the document that says goods physically arrived, and "this delivery was
-- booked in by mistake" is a different fact from "this delivery never happened".

CREATE TABLE IF NOT EXISTS `mptv_goods_receipts` (
  `id`                  INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`           INT(11)      NOT NULL DEFAULT 1,
  `grn_number`          VARCHAR(40)  NOT NULL DEFAULT '' COMMENT 'GRN-0001, auto-generated',
  `purchase_request_id` INT(11)      NOT NULL,
  `received_on`         DATE         NOT NULL COMMENT 'the day the goods arrived, not the day it was keyed',
  `received_by`         INT(11)      DEFAULT NULL COMMENT 'employees.id — who booked it in',
  `notes`               VARCHAR(500) DEFAULT NULL COMMENT 'vehicle no., condition, short delivery',
  `status`              VARCHAR(20)  NOT NULL DEFAULT 'recorded' COMMENT 'recorded | void',
  `voided_at`           DATETIME     DEFAULT NULL,
  `voided_by`           INT(11)      DEFAULT NULL COMMENT 'employees.id',
  `void_reason`         VARCHAR(255) DEFAULT NULL,
  `created_at`          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_goods_receipts_t_number` (`tenant_id`, `grn_number`),
  KEY `idx_mptv_goods_receipts_pr` (`tenant_id`, `purchase_request_id`),
  KEY `idx_mptv_goods_receipts_date` (`tenant_id`, `received_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What arrived, line by line. Quantity is DECIMAL for the same reason the
-- ordered quantity is: cable comes by the kilometre.
--
-- No unique key on (receipt, item): a receipt lists each ordered line at most
-- once, but that is enforced in the controller where a useful message can be
-- given, not by a constraint that surfaces as a 500 halfway through a save.
CREATE TABLE IF NOT EXISTS `mptv_goods_receipt_lines` (
  `id`                       INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`                INT(11)       NOT NULL DEFAULT 1,
  `goods_receipt_id`         INT(11)       NOT NULL,
  `purchase_request_item_id` INT(11)       NOT NULL,
  `quantity`                 DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `notes`                    VARCHAR(255)  DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_grn_lines_receipt` (`goods_receipt_id`),
  KEY `idx_mptv_grn_lines_item` (`purchase_request_item_id`),
  KEY `idx_mptv_grn_lines_tenant` (`tenant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── A purchase line can now be stock, a machine, or a vehicle ───────────────
--
-- Purchase is where an item enters the system; the operational modules manage
-- its life afterwards. A line therefore points at whichever pool its goods
-- belong to, and receiving knows what to do with it: stock moves a quantity,
-- a machine and a vehicle each become available as the unit they already are.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_request_items'
      AND COLUMN_NAME = 'item_kind') = 0,
  'ALTER TABLE `purchase_request_items`
     ADD COLUMN `item_kind` VARCHAR(10) NOT NULL DEFAULT ''stock''
       COMMENT ''stock | machine | vehicle — which pool this line lands in'',
     ADD COLUMN `machine_id` INT(11) DEFAULT NULL COMMENT ''machines.id when item_kind = machine'',
     ADD COLUMN `vehicle_id` INT(11) DEFAULT NULL COMMENT ''vehicles.id when item_kind = vehicle'',
     ADD KEY `idx_pr_items_machine` (`machine_id`),
     ADD KEY `idx_pr_items_vehicle` (`vehicle_id`)',
  'SELECT "purchase_request_items.item_kind already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- A machine line and a vehicle line have no sales item behind them, so the
-- product can no longer be compulsory. The foreign key survives untouched —
-- NULL is never checked against it.
SET @sql := IF(
  (SELECT IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_request_items'
      AND COLUMN_NAME = 'product_id') = 'NO',
  'ALTER TABLE `purchase_request_items`
     MODIFY COLUMN `product_id` INT(11) DEFAULT NULL COMMENT ''products.id when item_kind = stock''',
  'SELECT "purchase_request_items.product_id already nullable"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- ── Who sold it to us ──────────────────────────────────────────────────────
-- Per bill, not per line: one supplier issues one bill covering several goods.
-- The old asset_purchases register carried exactly this column, and losing it
-- would have meant no "what did we spend with whom" answer for new purchases.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests'
      AND COLUMN_NAME = 'vendor') = 0,
  'ALTER TABLE `purchase_requests`
     ADD COLUMN `vendor` VARCHAR(150) DEFAULT NULL COMMENT ''supplier name as written on the bill''',
  'SELECT "purchase_requests.vendor already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- Rows already in the table came from the era when receiving was all-or-nothing
-- and every line was stock, which is exactly what the column defaults say. No
-- backfill is needed, and none is done: inventing goods receipts for deliveries
-- nobody recorded would put documents in the system for events with no date.
