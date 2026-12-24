-- Migration 177: MP TV TICK spelling correction.
-- The network is called TICK, and one dropdown had it as TIC.
--
-- THE PROBLEM
--
-- `mptv_line_provider` was seeded as ["TIC","RailWire","BSNL"] in TWO places:
-- the built-in map in AdminDropdownOptionsController, and a `settings` row
-- written by the original MP TV migration. The controller MERGES the two — the
-- built-ins first, then whatever `settings` holds — so correcting only the code
-- would have left the stale saved "TIC" merging straight back in, and the
-- dropdown would then have offered both spellings, which is worse than the typo.
--
-- Neither could be removed from the desk either: the merge marks a value custom
-- only when it is absent from the built-ins, so after the code fix "TIC" would
-- have gained an × — and the fix must not depend on somebody noticing that and
-- clicking it on every tenant.
--
-- THE FIX
--
-- Rewrite the saved lists to match the corrected built-ins. Both historical key
-- forms are updated (`dropdown_{key}` and `dropdown_options_{key}`), because the
-- controller reads and mirrors both.
--
-- No record data is touched. `operators.line_provider` holds no "TIC" — the
-- column is blank on every row but one, which reads "RailWire" — so there is
-- nothing to migrate on the records themselves. If a later import does write
-- "TIC" onto a row, it still DISPLAYS as typed: the combobox falls back to the
-- stored value when it is not in the list, so no operator's line silently
-- changes meaning because of this.
--
-- Idempotent: re-running finds no "TIC" left and changes nothing.

-- ── the saved copies of the line-provider list ─────────────────────────────
UPDATE `settings`
   SET `setting_value` = REPLACE(`setting_value`, '"TIC"', '"TICK"'),
       `updated_at` = NOW()
 WHERE `setting_key` IN ('dropdown_mptv_line_provider', 'dropdown_options_mptv_line_provider')
   AND `setting_value` LIKE '%"TIC"%';

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
