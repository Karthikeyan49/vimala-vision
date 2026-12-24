-- Migration 179: MP TV customer subtype options.
-- The customer Sub Type dropdown offers the lines, and only the lines.
--
-- THE PROBLEM
--
-- Sub Type is asked only of an Internet customer — it is which line the
-- connection runs on — but the list it offered was eight values:
--
--   TICK, Internet, BSNL, Failover, Cable Thick, Rail Wire, Other 1, Other 2
--
-- Three of those are lines. "Internet" restated the customer type the field
-- already sits under; "Failover", "Other 1" and "Other 2" name no line at all;
-- "Cable Thick" is a cable, on a field a cable customer is never shown. And
-- "Rail Wire" is RailWire under a second spelling — the same network is spelled
-- one way here and another in `mptv_line_provider`, which is two providers to
-- anything that groups by it.
--
-- THE FIX
--
-- The built-in list in AdminDropdownOptionsController is now the three real
-- lines: TICK, BSNL, RailWire — matching `mptv_line_provider` exactly, so the
-- customer's line and the operator's line are the same words.
--
-- This migration handles the two things the code fix cannot:
--
--  1. The SAVED copy of the list. The controller MERGES built-ins with a
--     `settings` row, so a tenant whose row still holds the dropped values
--     would see them merge straight back in — and worse, marked custom (with an
--     ×), because the merge calls a value custom whenever the built-ins do not
--     mention it. Both historical key forms are cleaned, because the controller
--     reads and mirrors both.
--
--  2. The one real rename. `customers.customer_sub_type` = 'Rail Wire' becomes
--     'RailWire' — the same line, one spelling. This is the only record data
--     touched.
--
-- What is deliberately NOT touched: the customers carrying 'Cable Thick',
-- 'Other 1' or 'Other 2'. Those are cable and "others" customers, on a field
-- their type does not show, and the combobox displays a stored value whether or
-- not the list still offers it — so nothing on those records is stranded or
-- silently reinterpreted. Blanking them would be deleting data to tidy a list.
--
-- Idempotent: re-running finds nothing left to change.

-- ── 1. the saved copies of the sub-type list ───────────────────────────────
-- Rewritten to the empty set: the built-ins are the whole list now, and
-- anything a tenant genuinely adds from the form is appended here again.
UPDATE `settings`
   SET `setting_value` = '[]',
       `updated_at` = NOW()
 WHERE `setting_key` IN ('dropdown_mptv_customer_sub_type',
                         'dropdown_options_mptv_customer_sub_type')
   AND `setting_value` <> '[]';

-- ── 2. one spelling for the RailWire line ──────────────────────────────────
UPDATE `customers`
   SET `customer_sub_type` = 'RailWire',
       `updated_at` = NOW()
 WHERE `customer_sub_type` = 'Rail Wire';

-- ============================================================
-- DONE — restart PHP (opcache) after running this migration
-- ============================================================
