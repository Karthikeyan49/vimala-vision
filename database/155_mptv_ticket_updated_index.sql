-- MP TV: an index for the ticket change feed.
--
-- WHY
--
-- Every live ticket screen — the board, the Job Queue, the Operations page —
-- now keeps itself current by asking GET /admin/tickets/changes "what has moved
-- since this moment", instead of re-downloading the whole ticket table every
-- twenty seconds. The query behind it is
--
--     WHERE t.tenant_id = ? AND t.updated_at >= ?
--
-- and `tickets` has an index on `tenant_id` alone. Without the composite, every
-- poll from every open tab reads all of that tenant's tickets to find the two
-- that changed — which is cheaper than the full list it replaced, but only by
-- the bandwidth, not by the work the database does. With it, the poll touches
-- the handful of rows in the range and nothing else, which is the whole point.
--
-- `tenant_id` leads because it is an equality on every query in this codebase
-- and `updated_at` is the range; a composite index can only use one range and
-- it has to be last.
--
-- Nothing else changes: no column is added, no data is written, no existing
-- index is dropped. Guarded on information_schema in the project's usual style,
-- so it is safe to re-run and safe on a database that already has it.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                 AND INDEX_NAME = 'idx_tickets_tenant_updated') = 0,
  'ALTER TABLE `tickets` ADD KEY `idx_tickets_tenant_updated` (`tenant_id`, `updated_at`)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
