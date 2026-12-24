-- MP TV: seed settings — company profile and the escalation timers of req.md §2.5.
--
-- NOTE on dropdown options: the Custom-Add lists of req.md §1.10 / §1.11 / §7.1
-- (customer type, customer sub type, sales items, machine category, machine make)
-- are NOT seeded here. They ship as built-in defaults inside
-- AdminDropdownOptionsController::builtInMap() under the mptv_* keys, and any
-- value the user adds through the UI is appended to a
-- `dropdown_options_mptv_*` row in this table and merged on read. Seeding them
-- twice would list every value as user-added and make the defaults deletable.
--
-- Run AFTER auth_tables.sql. Safe to re-run — INSERT IGNORE preserves edits.

INSERT IGNORE INTO `settings` (`tenant_id`, `setting_key`, `setting_value`) VALUES
  (1, 'company_name',               'Vimala Vision'),
  (1, 'company_phone',              ''),
  (1, 'company_email',              ''),
  (1, 'company_address',            ''),
  -- req.md §2.5 — configurable, valid range 30–60 minutes.
  (1, 'escalation_timer_1_minutes', '30'),
  (1, 'escalation_timer_2_minutes', '60');
