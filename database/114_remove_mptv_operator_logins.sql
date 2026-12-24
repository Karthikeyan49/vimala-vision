-- MP TV: withdraw the Operator portal login.
-- Reverses 108_add_mptv_operator_user_type.sql and drops `operators.user_id`.
-- Run AFTER 108_add_mptv_operator_user_type.sql and 097_create_mptv_operators_table.sql
--
-- The Operator RECORD is untouched. Operators are still MP TV's clients, still
-- hold their own customer lists, and are still billed for recharge (req.md
-- §8.1). What goes is only their ability to sign in: MP TV staff now raise their
-- tickets and maintain their customers from the admin app, so §2.1's second
-- branch and §5.2 are served by staff instead of by the operator themselves.
--
-- Guarded throughout so the file is safe to re-run and safe on a database where
-- no operator login was ever created.

-- ── 1. Retire any existing operator accounts ────────────────────────────────
-- Must happen BEFORE the enum is narrowed: MySQL coerces a row holding a value
-- the new enum does not list to '', which would leave an unauthenticatable row
-- with an empty user_type rather than a clean removal.
--
-- Deactivated, not deleted. `audit_log.user_id`, `tickets.raised_by_user_id`
-- and `ticket_notes` all point back at these rows, and deleting them would
-- orphan the history of every ticket an operator ever raised.
--
-- `is_active = 0` is the part that actually stops a sign-in: AuthController
-- rejects an inactive user before any token is issued. Re-typing them to
-- 'customer' is what lets step 3 narrow the enum without coercing anything to
-- ''; on its own it would not be enough, because a 'customer' row still
-- authenticates (it is simply refused a shell by the browser afterwards).
UPDATE `users`
   SET `user_type` = 'customer',
       `is_active` = 0
 WHERE `user_type` = 'operator';

-- ── 2. Drop operators.user_id and its index ─────────────────────────────────
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND INDEX_NAME = 'idx_operators_user') > 0,
  'DROP INDEX `idx_operators_user` ON `operators`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operators'
                 AND COLUMN_NAME = 'user_id') > 0,
  'ALTER TABLE `operators` DROP COLUMN `user_id`',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ── 3. Narrow users.user_type back to what 108 widened ──────────────────────
-- Conditional on no operator row surviving step 1, so a partial run cannot
-- silently blank somebody's user_type.
SET @operators_left = (SELECT COUNT(*) FROM `users` WHERE `user_type` = 'operator');

SET @sql = IF(@operators_left = 0,
  'ALTER TABLE `users`
     MODIFY COLUMN `user_type` enum(''customer'',''dealer'',''admin'',''employee'')
     NOT NULL DEFAULT ''customer''',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
