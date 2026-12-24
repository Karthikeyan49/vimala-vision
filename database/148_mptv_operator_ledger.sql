-- MP TV: box replacement, and the money that sometimes stands in for one.
--
-- An operator's box gets old and the company swaps it. Sometimes no box is
-- given and the operator is paid cash instead. Either way something has to be
-- remembered, and the cash case has to accumulate into "what do we owe them".
--
-- ── mptv_box_replacements ─────────────────────────────────────────────────
--   old_unit_id / old_serial   the box coming back. Nullable and free-text
--        respectively, because the operator's existing box very often predates
--        this system: we still have to record its number even when there is no
--        row to point at. One or the other is always present.
--   new_unit_id  the box going out, NULL when cash was given instead.
--   mode         'swap' | 'cash'. Derivable from new_unit_id being NULL, but
--        stored because it is the thing somebody chose, and a swap whose new
--        unit was later voided must not silently reread as a cash payment.
--   cash_amount  what was paid in lieu. Zero on a swap.
--
-- ── mptv_operator_ledger ──────────────────────────────────────────────────
-- One line per event. The balance is SUM(amount) and is NEVER stored — same
-- rule as every other total in this schema.
--
-- SIGN CONVENTION, and it only works if it is obeyed everywhere:
--   amount > 0  the operator owes MP TV more  (a credit sale, an adjustment
--               in the company's favour)
--   amount < 0  the operator owes MP TV less  (cash paid to them in lieu of a
--               box, a payment they made, a write-off)
--
-- So SUM(amount) is the outstanding: positive means they owe us, negative
-- means we owe them. Reports must not take ABS() of it — the sign is the
-- direction, and losing it turns money owed into money held.
--
--   kind        'sale'         a credit sale, debiting the operator
--               'cash_in_lieu' cash paid instead of replacing a box
--               'settlement'   the operator paid
--               'adjustment'   a manual correction, which is why notes exist
--   reference   the human-readable code of whatever caused the line —
--               SAL-0007, a receipt number. Free text: some causes are pieces
--               of paper that live outside this system.

CREATE TABLE IF NOT EXISTS `mptv_box_replacements` (
  `id`          INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`   INT(11)       NOT NULL DEFAULT 1,
  `operator_id` INT(11)       NOT NULL,
  `old_unit_id` INT(11)       DEFAULT NULL COMMENT 'machines.id, when the old box is one of ours',
  `old_serial`  VARCHAR(80)   NOT NULL DEFAULT '' COMMENT 'the old box number when it is not',
  `new_unit_id` INT(11)       DEFAULT NULL COMMENT 'machines.id, NULL when cash was given instead',
  `mode`        VARCHAR(10)   NOT NULL DEFAULT 'swap' COMMENT 'swap | cash',
  `cash_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `replaced_on` DATE          NOT NULL,
  `notes`       TEXT          DEFAULT NULL,
  `created_by`  INT(11)       DEFAULT NULL,
  `created_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_box_repl_tenant` (`tenant_id`),
  KEY `idx_mptv_box_repl_operator` (`operator_id`),
  KEY `idx_mptv_box_repl_date` (`tenant_id`, `replaced_on`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mptv_operator_ledger` (
  `id`             INT(11)       NOT NULL AUTO_INCREMENT,
  `tenant_id`      INT(11)       NOT NULL DEFAULT 1,
  `operator_id`    INT(11)       NOT NULL,
  `entry_date`     DATE          NOT NULL,
  `kind`           VARCHAR(20)   NOT NULL COMMENT 'sale | cash_in_lieu | settlement | adjustment',
  `amount`         DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'signed: + operator owes more, - owes less',
  `reference`      VARCHAR(60)   NOT NULL DEFAULT '',
  `sale_id`        INT(11)       DEFAULT NULL,
  `replacement_id` INT(11)       DEFAULT NULL,
  `notes`          TEXT          DEFAULT NULL,
  `created_by`     INT(11)       DEFAULT NULL,
  `created_at`     DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_mptv_op_ledger_tenant` (`tenant_id`),
  KEY `idx_mptv_op_ledger_operator` (`tenant_id`, `operator_id`, `entry_date`),
  KEY `idx_mptv_op_ledger_sale` (`sale_id`),
  KEY `idx_mptv_op_ledger_replacement` (`replacement_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
