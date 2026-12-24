-- MP TV v2 — settings and dropdown seeds for §2.6, §2.7 and §6.3.
-- Run AFTER 107_seed_mptv_settings.sql
--
-- MP TV's dropdowns live in `settings` as a JSON array under a key — that is
-- what AdminDropdownOptionsController already reads and writes, and it is why
-- "Custom Add, saved for reuse" needs no new table. Seeding the keys here just
-- gives each list a sensible starting point.
--
-- INSERT IGNORE throughout: re-running must not wipe a list the client has
-- since added their own values to.

-- §2.6 ticket raising window. Stored as minutes-from-midnight rather than
-- "08:00" so the comparison in PHP is integer arithmetic and cannot be tripped
-- by a stray timezone or a 12-hour string.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'ticket_window_start_minutes', '480'),   -- 08:00
  (1, 'ticket_window_end_minutes',   '1200');  -- 20:00

-- §3.3 how far from a boundary still counts as "at" it. A single default so the
-- feature works before anyone draws a boundary; each boundary overrides it.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'attendance_boundary_default_radius_m', '200');

-- §2.7 defect categories. The three the client named, plus the obvious ones a
-- cable fault actually gets logged as. Every one is editable and the list grows
-- from the UI.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_defect_category',
   '["Water bottle","Manual cut","Animal bite","Cable cut","Connector fault","Power failure","Signal loss","Equipment failure","Weather damage","Other"]');

-- §6.6 what a stock item can be, beyond machines.
INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'dropdown_mptv_item_type',
   '["Machine","ONT","EDL","Battery","Transformer","Set-top Box","Modem","Cable","Connector","Other"]');
