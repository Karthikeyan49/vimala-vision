-- MP TV: what a technician used on a job, and the approval that takes it out
-- of stock.
--
-- WHY
--
-- A technician resolving a ticket burns real material — 200 m of drop wire, a
-- splitter, a handful of connectors. None of it was recorded against the job,
-- so the shelf and the system disagreed by however much had been used since the
-- last physical count, and nobody could ask what a repair had cost.
--
-- The desk asked for: a list of what was used, chosen with its specifications
-- and a quantity, recorded when the job is raised or resolved, approved by the
-- help desk as the ticket is closed, and only then taken out of inventory —
-- automatically and with a trail.
--
-- ## Why this is a separate table and not just a stock issue
--
-- `stock_issues` is the inventory truth and already carries `ticket_id`. It is
-- NOT the right place to record an unapproved claim: on-hand is derived from it
-- (`stock_qty − consumed − still out`, see AdminInventoryDashboardController),
-- so writing a row there is the same act as moving the stock. The whole point of
-- the requirement is that a technician's claim does not move stock until the
-- desk agrees.
--
-- So a claim lives here, and approval is what writes to `stock_issues`. The
-- link back is `stock_issue_id` — set on approval, cleared on reversal — which
-- is what makes the approval reversible without guessing which issue absorbed
-- which claim.
--
-- ## The two ways approval settles, and why on-hand moves in only one
--
-- 1. The technician already drew the material (an OPEN stock issue with enough
--    outstanding). Approval converts outstanding into consumed on that issue.
--    On-hand does NOT change — and must not: the material left the shelf when
--    it was issued and has been subtracted ever since. Changing it again would
--    double-count.
--
-- 2. The technician took it straight to the job with no issue behind it.
--    Approval creates a closed issue (issued = consumed = quantity), which is
--    what actually reduces on-hand. This path checks the shelf first.
--
-- Guarded and idempotent in the project's usual style: safe to re-run.

CREATE TABLE IF NOT EXISTS `ticket_materials` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `ticket_id`      INT(11)       NOT NULL,
  `product_id`     INT(11)       NOT NULL COMMENT 'products.id — the consumable',
  `quantity`       DECIMAL(14,3) NOT NULL DEFAULT 0.000,
  `uom`            VARCHAR(20)   NOT NULL DEFAULT '' COMMENT 'copied off the product when recorded',
  `status`         VARCHAR(20)   NOT NULL DEFAULT 'pending'
                   COMMENT 'pending | approved | rejected',
  `recorded_by`    INT(11)       DEFAULT NULL COMMENT 'employees.id — usually the technician',
  `recorded_at`    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `approved_by`    INT(11)       DEFAULT NULL COMMENT 'employees.id — the help desk',
  `approved_at`    DATETIME      DEFAULT NULL,
  `stock_issue_id` INT(11)       DEFAULT NULL
                   COMMENT 'the stock_issues row that absorbed it; NULL until approved',
  `reject_reason`  VARCHAR(255)  DEFAULT NULL,
  `notes`          TEXT          DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ticket_materials_ticket` (`tenant_id`, `ticket_id`),
  KEY `idx_ticket_materials_product` (`tenant_id`, `product_id`),
  -- The help desk's queue is "what is waiting on me", so the pending lookup
  -- gets its own index rather than scanning every material ever used.
  KEY `idx_ticket_materials_pending` (`tenant_id`, `status`),
  KEY `idx_ticket_materials_issue` (`stock_issue_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which claim put a consumption on an issue. Without it, reversing an approval
-- means guessing, and two claims for the same product on the same job would be
-- indistinguishable.
SET @sql := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'stock_issues'
      AND COLUMN_NAME = 'ticket_material_id') = 0,
  'ALTER TABLE `stock_issues`
     ADD COLUMN `ticket_material_id` INT(11) DEFAULT NULL
       COMMENT ''ticket_materials.id this issue was created for, when it was''',
  'SELECT "stock_issues.ticket_material_id already present"');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
