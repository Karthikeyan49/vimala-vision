-- MP TV: Returns & Service — a sold box that comes back with a problem, its trip
-- to a service centre and back, and where it ends up.
--
-- One CASE per returned unit, and one EVENT per turn it takes:
--
--   received     back from the customer / operator into inventory
--   sent         outward from inventory to a service centre
--   back         inward from the service centre into inventory
--   replacement  a unit from stock handed to the customer / operator instead
--   delivered    the serviced unit handed back to the customer / operator
--   restocked    put back on the sellable shelf
--   old_stock    kept aside as used stock (the Old stock panel)
--   scrapped     written off
--
-- At every physical turn the serial on the box is compared with the serial the
-- previous turn recorded — the one the customer was given, the one received,
-- the one sent out — and the answer is kept on the event: `serial_matched`
-- 1 = same box, 0 = a different serial was noted by hand, NULL = no comparison
-- at this step (a status change such as restocking moves nothing physical).
--
-- A mismatched serial also updates the unit's own record, because the record
-- has to describe the box that is physically on our shelf; what it said before
-- stays on the event as `expected_serial`.
--
-- `mptv_sale_items.released_at` is the other half. A unit on any non-void sale
-- line was treated as the buyer's for ever, so a box that came back could never
-- be sold again without voiding the original sale — reversing revenue that was
-- real. A released line still records the sale; it simply no longer claims the
-- unit.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS, a guarded ADD COLUMN, and grant seeds
-- that skip any row that already exists. Nothing is removed.

CREATE TABLE IF NOT EXISTS `mptv_service_cases` (
  `id`                  INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`           INT(11)      NOT NULL DEFAULT 1,
  `case_code`           VARCHAR(30)  NOT NULL COMMENT 'SRV-0001',
  `unit_id`             INT(11)      NOT NULL COMMENT 'machines.id of the returned unit',
  `source`              VARCHAR(20)  NOT NULL DEFAULT 'return' COMMENT 'return | old_stock',
  `party_type`          VARCHAR(10)  DEFAULT NULL COMMENT 'customer | operator | NULL for our own old stock',
  `customer_id`         INT(11)      DEFAULT NULL,
  `operator_id`         INT(11)      DEFAULT NULL,
  `sale_id`             INT(11)      DEFAULT NULL COMMENT 'the sale the unit had gone out on',
  `problem`             TEXT         DEFAULT NULL,
  `status`              VARCHAR(20)  NOT NULL DEFAULT 'received' COMMENT 'received | at_service | serviced | closed',
  `outcome`             VARCHAR(20)  DEFAULT NULL COMMENT 'delivered | restocked | old_stock | scrapped',
  `service_centre`      VARCHAR(150) NOT NULL DEFAULT '',
  `vendor_id`           INT(11)      DEFAULT NULL,
  `issued_serial`       VARCHAR(120) DEFAULT NULL COMMENT 'the serial the party had been given',
  `current_serial`      VARCHAR(120) DEFAULT NULL COMMENT 'the serial noted at the latest turn',
  `serial_mismatch`     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'any turn noted a different serial',
  `replacement_unit_id` INT(11)      DEFAULT NULL COMMENT 'a unit from stock given in its place',
  `received_on`         DATE         NOT NULL,
  `sent_on`             DATE         DEFAULT NULL,
  `back_on`             DATE         DEFAULT NULL,
  `closed_on`           DATE         DEFAULT NULL,
  `notes`               TEXT         DEFAULT NULL,
  `created_by`          INT(11)      DEFAULT NULL,
  `created_at`          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_mptv_service_cases_code` (`tenant_id`, `case_code`),
  KEY `idx_mptv_service_cases_status` (`tenant_id`, `status`),
  KEY `idx_mptv_service_cases_unit` (`tenant_id`, `unit_id`),
  KEY `idx_mptv_service_cases_replacement` (`tenant_id`, `replacement_unit_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mptv_service_case_events` (
  `id`              INT(11)      NOT NULL AUTO_INCREMENT,
  `tenant_id`       INT(11)      NOT NULL DEFAULT 1,
  `case_id`         INT(11)      NOT NULL,
  `unit_id`         INT(11)      NOT NULL COMMENT 'the unit this turn moved (the replacement, on a replacement)',
  `step`            VARCHAR(20)  NOT NULL,
  `event_date`      DATE         NOT NULL,
  `expected_serial` VARCHAR(120) DEFAULT NULL,
  `serial_no`       VARCHAR(120) DEFAULT NULL,
  `serial_matched`  TINYINT(1)   DEFAULT NULL,
  `service_centre`  VARCHAR(150) NOT NULL DEFAULT '',
  `result`          VARCHAR(20)  DEFAULT NULL COMMENT 'on back: repaired | replaced | not_repairable',
  `notes`           TEXT         DEFAULT NULL,
  `created_by`      INT(11)      DEFAULT NULL,
  `created_at`      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_service_events_case` (`tenant_id`, `case_id`),
  KEY `idx_mptv_service_events_unit` (`tenant_id`, `unit_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A sale line whose unit has come back and is no longer the buyer's.
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sale_items'
              AND COLUMN_NAME = 'released_at');
SET @sql := IF(@c = 0,
  'ALTER TABLE `mptv_sale_items` ADD COLUMN `released_at` DATETIME NULL DEFAULT NULL AFTER `gst_rate`',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Boxes that already came back on a box adjustment before this column existed:
-- release the sale line that sold them, when the adjustment is later than the
-- sale. Nothing else is touched — a unit in stock on a DRAFT order is claimed by
-- that draft on purpose.
UPDATE `mptv_sale_items` li
  JOIN `mptv_sales` s ON s.id = li.sale_id AND s.tenant_id = li.tenant_id
  JOIN `machines`   m ON m.id = li.unit_id AND m.tenant_id = li.tenant_id
   SET li.released_at = NOW()
 WHERE li.released_at IS NULL
   AND li.unit_id IS NOT NULL
   AND s.status <> 'void'
   AND m.status IN ('in_stock', 'returned', 'scrapped', 'under_repair')
   AND EXISTS (SELECT 1 FROM `mptv_box_replacements` r
                WHERE r.tenant_id = li.tenant_id AND r.old_unit_id = li.unit_id
                  AND r.created_at >= s.created_at);

-- ── Access: Returns & Service follows whoever may already work the Stock page ──

INSERT INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`, `access_level`)
SELECT s.tenant_id, s.staff_role, 'service_returns', s.access_level
  FROM `staff_role_modules` s
 WHERE s.module_key = 'stock'
   AND NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_role_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.staff_role = s.staff_role
            AND x.module_key = 'service_returns'
       );

INSERT INTO `staff_user_modules` (`tenant_id`, `user_id`, `module_key`, `access_level`)
SELECT s.tenant_id, s.user_id, 'service_returns', s.access_level
  FROM `staff_user_modules` s
 WHERE s.module_key = 'stock'
   AND NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_user_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.user_id    = s.user_id
            AND x.module_key = 'service_returns'
       );
