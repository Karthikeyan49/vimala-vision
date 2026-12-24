-- ═══════════════════════════════════════════════════════════════════════════
-- 180 — v2 §2.6: record whether a ticket was raised inside the raising window
-- ═══════════════════════════════════════════════════════════════════════════
--
-- §2.6 says a ticket raised outside the window is still ACCEPTED, and simply
-- must not count against anybody's response KPI. The first half was built; the
-- second half never was. `within_window` existed only as a value recomputed on
-- every read from `created_at` against the CURRENT setting, which has two
-- consequences that are both wrong:
--
--   1. No report could exclude those tickets, because there was nothing in the
--      table to filter on. A 01:30 fault counted in the response average like
--      any other, which is exactly what §2.6 says must not happen.
--   2. Changing the window in Settings silently relabelled history. Move the
--      hours to 09:00–17:00 and every ticket ever raised at 08:30 becomes
--      "out of hours" retrospectively.
--
-- Storing the verdict at raise time fixes both: the flag is a fact about what
-- happened, decided by the rule that was in force at the time, and it never
-- changes afterwards.
--
-- Backfill uses the window in force today, because it is the only one this
-- database has ever recorded — the same answer the old code computed, now
-- frozen instead of drifting.

ALTER TABLE tickets
  ADD COLUMN within_window TINYINT(1) NOT NULL DEFAULT 1
    COMMENT 'v2 2.6 - raised inside the ticket window; 0 is excluded from response KPI'
    AFTER self_assigned;

-- Backfill from created_at against the configured window.
--
-- The two settings are minutes-from-midnight. A window whose end is at or
-- before its start wraps midnight (20:00 to 08:00 is "overnight", not empty) —
-- the same reading Mptv::withinTicketWindow() applies, kept identical here so
-- the stored history matches what the screen has been showing.
UPDATE tickets t
JOIN (
  SELECT
    COALESCE(MAX(CASE WHEN s.setting_key = 'ticket_window_start_minutes' THEN CAST(s.setting_value AS UNSIGNED) END), 480)  AS win_start,
    COALESCE(MAX(CASE WHEN s.setting_key = 'ticket_window_end_minutes'   THEN CAST(s.setting_value AS UNSIGNED) END), 1200) AS win_end
  FROM settings s
) w
SET t.within_window = CASE
  WHEN w.win_end > w.win_start
    THEN (HOUR(t.created_at) * 60 + MINUTE(t.created_at)) >= w.win_start
     AND (HOUR(t.created_at) * 60 + MINUTE(t.created_at)) <  w.win_end
  ELSE (HOUR(t.created_at) * 60 + MINUTE(t.created_at)) >= w.win_start
     OR (HOUR(t.created_at) * 60 + MINUTE(t.created_at)) <  w.win_end
END
WHERE t.created_at IS NOT NULL;

-- Reports filter on it, and a report is always scoped to one tenant.
CREATE INDEX idx_tickets_within_window ON tickets (tenant_id, within_window);
