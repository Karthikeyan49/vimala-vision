-- MP TV: a team on a ticket, purchase requests that become purchase orders,
-- the supplier's bill number on the delivery, and terms & conditions on bills.
--
-- 1. TICKET TEAM
--
--    A ticket could name one technician. Line work and big installs need more
--    than one person, so a ticket now carries a TEAM:
--
--      tickets.assigned_employee_id   the LEAD — unchanged. The acceptance and
--                                     resolve clocks, the escalation sweep, the
--                                     reports and the "Technician" column all
--                                     keep reading this one column.
--      ticket_technicians             everybody else on the job. They see it in
--                                     their portal, get the push, can accept it,
--                                     record material, add notes and finish it.
--
--    The lead is deliberately NOT repeated in ticket_technicians: one person in
--    two places is two places to disagree.
--
-- 2. PURCHASE REQUEST → PURCHASE ORDER
--
--    One page used to be both the request and the order, so whoever raised a
--    request also had to know the vendor, the price and the bill number. It is
--    two stages of the SAME record now:
--
--      draft / submitted / rejected   a purchase REQUEST — what is needed. A
--                                     vendor and prices are optional.
--      approved (shown as "confirmed") a purchase ORDER — somebody with the
--                                     Purchase Orders grant reviewed it, edited
--                                     what needed editing, and confirmed it. It
--                                     gets its own PO number here.
--      partially_received / purchased goods arriving, exactly as before.
--
--    One record rather than two tables, because the receipts, the payments, the
--    vendor ledger and every link into a purchase already key on
--    purchase_requests.id; a second table would mean re-pointing all of them.
--
--      po_number        PO-0001, given at confirmation
--      origin           'request' (raised, then confirmed) or 'order' (created
--                       directly as an order by a purchaser)
--      needed_by        when the requester needs it
--      confirmed_by/at  who turned the request into an order
--      sent_at/by       when the order was sent to the vendor
--      review_note      the confirmer's note — why a request was sent back
--      terms            this order's own terms & conditions; NULL = the default
--                       from Settings
--
-- 3. THE SUPPLIER'S BILL NUMBER
--
--    It was asked for when the order was created, which is before the vendor has
--    issued one. It belongs on the DELIVERY: mptv_goods_receipts.supplier_bill_no.
--    purchase_requests.bill_no stays — the first delivery's bill number is copied
--    up to it, and it can still be edited on the order.
--
-- 4. TERMS & CONDITIONS on a sale: mptv_sales.terms, NULL = the Settings default.
--
-- 5. ACCESS: a new `purchase_orders` grant, seeded from `purchase_requests` so
--    nobody loses what they can do today. The owner can then take Purchase
--    Orders away from roles that should only RAISE requests.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS, guarded ADD COLUMNs, guarded seeds.

-- ── 1. Ticket team ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `ticket_technicians` (
  `id`          INT(11)  NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)  NOT NULL DEFAULT 1,
  `ticket_id`   INT(11)  NOT NULL,
  `employee_id` INT(11)  NOT NULL,
  `added_by`    INT(11)  NULL DEFAULT NULL COMMENT 'users.user_id of whoever added them',
  `added_at`    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ticket_technician` (`ticket_id`, `employee_id`),
  KEY `idx_tt_employee` (`tenant_id`, `employee_id`),
  CONSTRAINT `fk_tt_ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tickets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ── 2. Purchase request → purchase order ────────────────────────────────────
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'purchase_requests' AND COLUMN_NAME = 'po_number');
SET @sql := IF(@c = 0,
  'ALTER TABLE `purchase_requests`
     ADD COLUMN `po_number`    VARCHAR(40)  NULL DEFAULT NULL AFTER `pr_number`,
     ADD COLUMN `origin`       VARCHAR(10)  NOT NULL DEFAULT ''request'' AFTER `status`,
     ADD COLUMN `needed_by`    DATE         NULL DEFAULT NULL AFTER `request_date`,
     ADD COLUMN `confirmed_by` INT(11)      NULL DEFAULT NULL,
     ADD COLUMN `confirmed_at` DATETIME     NULL DEFAULT NULL,
     ADD COLUMN `sent_by`      INT(11)      NULL DEFAULT NULL,
     ADD COLUMN `sent_at`      DATETIME     NULL DEFAULT NULL,
     ADD COLUMN `review_note`  VARCHAR(500) NULL DEFAULT NULL,
     ADD COLUMN `terms`        TEXT         NULL DEFAULT NULL,
     ADD KEY `idx_pr_po_number` (`tenant_id`, `po_number`)',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Requests already past approval ARE orders. They get a PO number in the same
-- sequence their PR number is in (PR-0007 -> PO-0007), so nothing printed about
-- them changes meaning, and the next new order continues after the highest.
UPDATE `purchase_requests`
   SET `po_number`    = CONCAT('PO-', SUBSTRING_INDEX(`pr_number`, '-', -1)),
       `confirmed_at` = COALESCE(`confirmed_at`, `updated_at`)
 WHERE `po_number` IS NULL
   AND `status` IN ('approved', 'partially_received', 'purchased');

-- ── 3. The supplier's bill number, on the delivery ──────────────────────────
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_goods_receipts' AND COLUMN_NAME = 'supplier_bill_no');
SET @sql := IF(@c = 0,
  'ALTER TABLE `mptv_goods_receipts` ADD COLUMN `supplier_bill_no` VARCHAR(60) NULL DEFAULT NULL AFTER `received_on`',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── 4. Terms on a sale ──────────────────────────────────────────────────────
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'terms');
SET @sql := IF(@c = 0,
  'ALTER TABLE `mptv_sales` ADD COLUMN `terms` TEXT NULL DEFAULT NULL',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ── 5. Access: Purchase Orders follows whoever may work purchases today ─────
INSERT INTO `staff_role_modules` (`tenant_id`, `staff_role`, `module_key`, `access_level`)
SELECT s.tenant_id, s.staff_role, 'purchase_orders', s.access_level
  FROM `staff_role_modules` s
 WHERE s.module_key = 'purchase_requests'
   AND NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_role_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.staff_role = s.staff_role
            AND x.module_key = 'purchase_orders'
       );

INSERT INTO `staff_user_modules` (`tenant_id`, `user_id`, `module_key`, `access_level`)
SELECT s.tenant_id, s.user_id, 'purchase_orders', s.access_level
  FROM `staff_user_modules` s
 WHERE s.module_key = 'purchase_requests'
   AND NOT EXISTS (
         SELECT 1 FROM (SELECT * FROM `staff_user_modules`) x
          WHERE x.tenant_id  = s.tenant_id
            AND x.user_id    = s.user_id
            AND x.module_key = 'purchase_orders'
       );
