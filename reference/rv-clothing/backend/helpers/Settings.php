<?php
declare(strict_types=1);

/**
 * Business configuration (the `settings` table). Read once per request.
 *
 * Carried over from chennis-raymondshop's Settings helper: a whitelist of
 * editable keys with a type each, per-key optimistic versions (ADR-87 there),
 * and an audit row for every change. The keys are this business's open policy
 * choices (SRS §15) — each defaults to the safe reading until the client
 * confirms otherwise.
 */
final class Settings
{
    /** key => [type, label]. Only these keys can be written through the API. */
    public const EDITABLE = [
        'business_name'                => ['string', 'Business name'],
        'business_address'             => ['text',   'Address'],
        'business_phone'               => ['string', 'Phone'],
        'business_gstin'               => ['gstin',  'GSTIN'],
        'invoice_footer'               => ['text',   'Invoice / receipt footer'],
        'default_low_stock_pcs'        => ['qty',    'Default low-stock level (pieces)'],
        'default_low_stock_m'          => ['qty',    'Default low-stock level (metres)'],
        'default_lead_days'            => ['days',   'Default supplier lead time (days)'],
        'default_buffer_days'          => ['days',   'Default delivery buffer (days)'],
        'production_min_days'          => ['days',   'Minimum production turnaround (days)'],
        'offline_oversell'             => ['policy', 'Offline bills that oversell'],
        'allow_split_tender'           => ['bool',   'Allow part cash, part UPI'],
        'overproduction_tolerance_pct' => ['pct',    'Output above plan accepted without approval (%)'],
        'adjustment_approval_qty'      => ['qty',    'Adjustments above this quantity need approval'],
        'stall_damage_approval_pcs'    => ['qty',    'Damaged pieces at a stall without approval'],
        'stock_loss_approval_value'     => ['money',  'Stock losses above this value need approval'],
        'transfer_approval'            => ['bool',   'Stock transfers need approval before dispatch'],
        'devices_per_login'            => ['devices','Devices one login may use at once'],
        // Meeting 2 (docs/IMPLEMENTATION-PLAN.md §6)
        'min_usable_remnant_m'         => ['qty',    'Shortest fabric remnant kept as usable (m)'],
        'roll_end_loss_m'              => ['qty',    'Fabric lost at the end of each roll when cutting (m)'],
        'job_card_return_days'         => ['days',   'Work card expected back from the unit (days)'],
        'size_history_min_pct'         => ['pct',    'Use last year\'s size mix when its sales are at least this much of the need (%)'],
        'velocity_days'                => ['days',   'Sales speed measured over the last (days)'],
        'cover_days_target'            => ['days',   'Days of stock a shop or stall should hold'],
        'sidebar_all_modules'          => ['bool',   'Show every module in the sidebar'],
        // ── ERP standard (docs/ERP-GAP-ANALYSIS.md) — business profile, printed on every document ──
        'business_legal_name'          => ['string', 'Legal name (as on the GST registration)'],
        'business_pan'                 => ['pan',    'PAN'],
        'business_state_code'          => ['state',  'State (place of supply)'],
        'business_email'               => ['email',  'Email'],
        'business_website'             => ['string', 'Website'],
        'business_logo_file_id'        => ['file',   'Logo'],
        'business_bank_name'           => ['string', 'Bank name'],
        'business_bank_account'        => ['bank_account', 'Bank account number'],
        'business_bank_ifsc'           => ['ifsc',   'Bank IFSC'],
        'business_bank_branch'         => ['string', 'Bank branch'],
        'business_upi_id'              => ['upi',    'UPI ID (shown as a QR code on invoices)'],
        'invoice_terms'                => ['text',   'Terms and conditions on invoices'],
        'invoice_declaration'          => ['text',   'Declaration on invoices'],
        'authorised_signatory'         => ['string', 'Authorised signatory'],
        'fy_start_month'               => ['month',  'Financial year starts in'],
        'print_invoice_copies'         => ['enum:1|2|3', 'Invoice copies (original, duplicate, triplicate)'],
        'print_paper'                  => ['enum:A4|A5', 'Paper size for printed documents'],
        // Business rules of the ERP-standard modules
        'garment_gst_limit'            => ['money',  'Garment price before GST above which the higher GST applies (0 = one rate for all)'],
        'garment_gst_above'            => ['pct',    'GST % for garments above that price'],
        'quantity_price_all_sizes'     => ['bool',   'Quantity price counts all sizes of an item together'],
        'unit_extra_days'              => ['days',   'Days added to what a stitching unit promises'],
        'booking_min_advance'          => ['money',  'Least advance on a hostel or later-collection booking (0 = not needed)'],
        'po_approval_amount'           => ['money',  'Purchase orders above this amount need approval (0 = never)'],
        'grn_over_receipt_pct'         => ['pct',    'Goods may be received above the ordered quantity by (%)'],
        'purchase_default_margin_pct'  => ['pct',    'Default margin % added to cost at goods receipt (empty = no pricing by default)'],
        'count_approval_value'         => ['money',  'Stock count differences worth more than this need approval (0 = use the stock loss limit)'],
        'stock_writeoff_approval_value' => ['money', 'Value losses and receipt write-offs above this amount need approval (0 = approve every write-off)'],
        'credit_check_mode'            => ['enum:off|warn|block', 'Customer credit limit check on orders'],
        'pos_cash_out_limit'           => ['money',  'Cash a cashier may pay out in one shift (0 = no limit)'],
        'pos_require_open_shift'       => ['bool',   'Counters must have an open shift to bill'],
        'pos_max_bill_discount_pct'    => ['pct',    'POS discount ceiling (%) before supervisor approval'],
        'voucher_validity_days'        => ['days',   'Credit vouchers are valid for (days)'],
        'voucher_approval_above'       => ['money',  'Goodwill credit vouchers above this amount need approval'],
        'expense_approval_amount'      => ['money',  'Expenses above this amount need approval (0 = never)'],
        'write_off_approval_amount'    => ['money',  'Invoice write-offs above this amount need a second approval (0 = approve every write-off)'],
        'weekly_off_day'               => ['enum:0|1|2|3|4|5|6', 'Weekly off (0 = Sunday … 6 = Saturday)'],
        'work_start_time'              => ['time',   'Work starts at'],
        'late_after_minutes'           => ['minutes','Late after this many minutes past the start'],
        'field_location_interval_minutes' => ['minutes', 'Duty location update interval (minutes; 0 = off)'],
        'pf_pct'                       => ['pct',    'PF deducted from salary (%; 0 = none)'],
        'esi_pct'                      => ['pct',    'ESI deducted from salary (%; 0 = none)'],
        'pf_wage_cap'                  => ['money',  'PF is worked out on at most this much pay (e.g. 15000; 0 = no cap)'],
        'esi_wage_cap'                 => ['money',  'No ESI when pay is above this amount (e.g. 21000; 0 = no cap)'],
        'employer_pf_pct'              => ['pct',    'Employer PF share (%; kept on the line, never taken from pay; 0 = none)'],
        'employer_esi_pct'             => ['pct',    'Employer ESI share (%; kept on the line, never taken from pay; 0 = none)'],
        // Developer brief v2.0 (docs/BRIEF-V2-PLAN.md)
        'reservation_priority'         => ['enum:required_date|order_date', 'Free stock goes first to the order needed first, or the order placed first'],
        'reservation_expiry_days'      => ['days',   'A reservation not delivered is released after (days; 0 = never)'],
        'current_season'               => ['string', 'Current school uniform season (e.g. 2026-27)'],
        'label_cost_code_letters'      => ['cost_code', 'Sticker cost-code letters (10 unique letters for digits 0–9; empty = off)'],
        'sales_order_discount_approval_pct' => ['pct', 'Sales order discounts above (%) need approval (empty = approve any discount exception)'],
        'sales_freight_tax_rate'       => ['pct',    'Default GST % on sales order freight'],
    ];

    public const OVERSELL_POLICIES = ['allow_review' => 'Accept and flag for review', 'block' => 'Refuse on sync (needs manager)'];

    /** Payment methods money can be recorded in (AC-02). POS uses cash and UPI only (FR-045). */
    public const PAYMENT_METHODS = ['cash' => 'Cash', 'upi' => 'UPI / GPay', 'bank' => 'Bank transfer', 'cheque' => 'Cheque', 'card' => 'Card'];

    private static ?array $cache = null;

    /** setting key => version, for the Settings form; 0 for a key never saved. */
    public static function versions(): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT setting_key, version FROM settings') as $row) {
            $out[$row['setting_key']] = (int)$row['version'];
        }
        return $out;
    }

    public static function all(): array
    {
        if (self::$cache === null) {
            self::$cache = [];
            foreach (Database::fetchAll('SELECT setting_key, setting_value FROM settings') as $row) {
                self::$cache[$row['setting_key']] = $row['setting_value'];
            }
        }
        return self::$cache;
    }

    public static function get(string $key, ?string $default = null): ?string
    {
        $v = self::all()[$key] ?? null;
        return ($v === null || $v === '') ? $default : $v;
    }

    public static function bool(string $key): bool
    {
        return in_array(strtolower((string)self::get($key, '0')), ['1', 'true', 'yes', 'on'], true);
    }

    public static function num(string $key, float $default = 0): float
    {
        $v = self::get($key);
        return ($v === null || !is_numeric($v)) ? $default : (float)$v;
    }

    /**
     * Validate and store a batch of settings in one transaction.
     * $versions: setting key => the version the form loaded for it; a key changed
     * by someone else since gets 409.
     */
    public static function update(array $values, Request $request, array $versions = []): array
    {
        $errors = [];
        $clean  = [];
        foreach ($values as $key => $raw) {
            if (!isset(self::EDITABLE[$key])) {
                $errors[$key] = 'Unknown setting';
                continue;
            }
            [$type] = self::EDITABLE[$key];
            $val = is_bool($raw) ? ($raw ? '1' : '0') : trim((string)$raw);
            switch ($type) {
                case 'bool':
                    $val = in_array(strtolower($val), ['1', 'true', 'yes', 'on'], true) ? '1' : '0';
                    break;
                case 'qty':
                    if ($key === 'stall_damage_approval_pcs') {
                        if (!ctype_digit($val) || (int)$val > 1000000) $errors[$key] = 'Must be a whole number of 0 or more';
                        break;
                    }
                    if ($val === '' || !is_numeric($val) || (float)$val < 0 || (float)$val > 1000000) $errors[$key] = 'Must be a number of 0 or more';
                    break;
                case 'days':
                    if (!ctype_digit($val) || (int)$val > 365) $errors[$key] = 'Must be whole days between 0 and 365';
                    break;
                case 'pct':
                    if ($key === 'purchase_default_margin_pct') {
                        if ($val !== '' && (!is_numeric($val) || (float)$val < 0 || (float)$val > 1000)) $errors[$key] = 'Must be between 0 and 1000';
                        break;
                    }
                    if ($key === 'sales_order_discount_approval_pct') {
                        if ($val !== '' && (!is_numeric($val) || (float)$val < 0 || (float)$val > 100)) $errors[$key] = 'Must be between 0 and 100';
                        break;
                    }
                    if ($val === '' || !is_numeric($val) || (float)$val < 0 || (float)$val > 100) $errors[$key] = 'Must be between 0 and 100';
                    break;
                case 'devices':
                    if (!ctype_digit($val) || (int)$val < 1 || (int)$val > 20) $errors[$key] = 'Must be a whole number between 1 and 20';
                    break;
                case 'policy':
                    if (!isset(self::OVERSELL_POLICIES[$val])) $errors[$key] = 'Choose one of the listed policies';
                    break;
                case 'gstin':
                    $val = strtoupper($val);
                    if ($val !== '' && !Gst::validGstin($val)) $errors[$key] = 'This GSTIN is not valid. Check the 15 characters.';
                    break;
                case 'bank_account':
                    if ($val !== '' && !preg_match('/^[0-9]{6,20}$/', $val)) $errors[$key] = 'An account number is 6 to 20 digits.';
                    break;
                case 'upi':
                    if ($val !== '' && !preg_match('/^[A-Za-z0-9._\-]{2,}@[A-Za-z][A-Za-z0-9.\-]{1,}$/', $val)) $errors[$key] = 'A UPI ID looks like shop@bank.';
                    break;
                case 'string':
                    if ($key === 'business_name' && $val === '') $errors[$key] = 'Trade name is required.';
                    elseif (mb_strlen($val) > 200) $errors[$key] = 'Too long (max 200 characters)';
                    break;
                case 'text':
                    if (mb_strlen($val) > 2000) $errors[$key] = 'Too long (max 2000 characters)';
                    break;
                case 'money':
                    if ($val === '' || !is_numeric($val) || (float)$val < 0 || (float)$val > 100000000) $errors[$key] = 'Must be an amount of 0 or more';
                    break;
                case 'state':
                    if ($val !== '' && !isset(Gst::STATES[$val])) $errors[$key] = 'Choose a state';
                    break;
                case 'month':
                    if (!ctype_digit($val) || (int)$val < 1 || (int)$val > 12) $errors[$key] = 'Choose a month';
                    break;
                case 'email':
                    if ($val !== '' && filter_var($val, FILTER_VALIDATE_EMAIL) === false) $errors[$key] = 'Not an email address';
                    break;
                case 'pan':
                    $val = strtoupper($val);
                    if ($val !== '' && !Gst::validPan($val)) $errors[$key] = 'PAN is 5 letters, 4 digits and a letter';
                    break;
                case 'ifsc':
                    $val = strtoupper($val);
                    if ($val !== '' && !Gst::validIfsc($val)) $errors[$key] = 'IFSC is 4 letters, 0 and 6 letters or digits';
                    break;
                case 'file':
                    if ($val !== '' && !ctype_digit($val)) $errors[$key] = 'Not a file';
                    break;
                case 'time':
                    if (!preg_match('/^([01][0-9]|2[0-3]):[0-5][0-9]$/', $val)) $errors[$key] = 'Use HH:MM (24-hour)';
                    break;
                case 'minutes':
                    if (!ctype_digit($val) || (int)$val > 600) $errors[$key] = 'Must be whole minutes between 0 and 600';
                    break;
                case 'cost_code':
                    $val = strtoupper($val);
                    if ($val !== '') {
                        if (!preg_match('/^[A-Z]{10}$/', $val) || count(array_unique(str_split($val))) !== 10) {
                            $errors[$key] = 'Must be empty or 10 different letters A–Z (for digits 0–9)';
                        }
                    }
                    break;
                default:
                    if (str_starts_with($type, 'enum:') && !in_array($val, explode('|', substr($type, 5)), true)) $errors[$key] = 'Choose one of the listed values';
            }
            $clean[$key] = $val;
        }
        foreach ($versions as $key => $v) {
            if (!is_string($key) || is_bool($v) || filter_var($v, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0]]) === false) {
                $errors['versions'] = 'Version must be a whole number';
            }
        }
        // Centralized Business Profile cross-field validation (GA4C-11 / D-43): applies identically on PUT /business-profile and PUT /settings.
        self::validateProfileCrossFields($clean, self::all(), $errors);
        if ($errors) {
            throw AppException::validation($errors);
        }
        if (!$clean) return self::all();

        Database::transaction(function () use ($clean, $request, $versions) {
            $before = self::all();
            $current = [];
            foreach (Database::fetchAll('SELECT setting_key, version FROM settings WHERE setting_key IN (' . Database::placeholders(array_keys($clean)) . ') FOR UPDATE', array_keys($clean)) as $row) {
                $current[$row['setting_key']] = (int)$row['version'];
            }
            foreach ($clean as $key => $val) {
                if (array_key_exists($key, $versions) && (int)$versions[$key] !== ($current[$key] ?? 0)) {
                    throw EditVersion::conflict('The setting "' . self::EDITABLE[$key][1] . '"');
                }
            }
            foreach ($clean as $key => $val) {
                Database::execute(
                    'INSERT INTO settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?)
                     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), version = version + 1',
                    [$key, $val, (int)$request->user['user_id']]
                );
            }
            [$old, $new] = Audit::diff(array_intersect_key($before, $clean), $clean);
            if ($new) Audit::log($request, 'settings_changed', 'settings', null, $old, $new);
        });

        self::$cache = null;
        return self::all();
    }

    /**
     * Enforce GSTIN / state / PAN consistency across both PUT /business-profile and PUT /settings.
     * When business_gstin is supplied without state or PAN, derives them automatically; any mismatch is rejected.
     */
    private static function validateProfileCrossFields(array &$clean, array $current, array &$errors): void
    {
        $touched = array_key_exists('business_gstin', $clean)
            || array_key_exists('business_state_code', $clean)
            || array_key_exists('business_pan', $clean);
        if (!$touched) return;
        if (isset($errors['business_gstin']) || isset($errors['business_state_code']) || isset($errors['business_pan'])) return;

        $gstinSent = array_key_exists('business_gstin', $clean);
        $gstin = $gstinSent ? $clean['business_gstin'] : strtoupper((string)($current['business_gstin'] ?? ''));
        if ($gstin === '' || !Gst::validGstin($gstin)) return;

        $gstState = substr($gstin, 0, 2);
        $gstPan = Gst::panOfGstin($gstin);
        if ($gstinSent) {
            if (!array_key_exists('business_state_code', $clean) || $clean['business_state_code'] === '') {
                $clean['business_state_code'] = $gstState;
            } elseif ($clean['business_state_code'] !== $gstState) {
                $errors['business_state_code'] = 'The GSTIN is registered in ' . Gst::stateLabel($gstState) . ', not ' . Gst::stateLabel($clean['business_state_code']) . '.';
            }
            if (!array_key_exists('business_pan', $clean) || $clean['business_pan'] === '') {
                if ($gstPan !== null) $clean['business_pan'] = $gstPan;
            } elseif ($gstPan !== null && $clean['business_pan'] !== $gstPan) {
                $errors['business_pan'] = 'The PAN inside the GSTIN is ' . $gstPan . '.';
            }
            return;
        }
        if (array_key_exists('business_state_code', $clean) && $clean['business_state_code'] !== '' && $clean['business_state_code'] !== $gstState) {
            $errors['business_state_code'] = 'The GSTIN is registered in ' . Gst::stateLabel($gstState) . ', not ' . Gst::stateLabel($clean['business_state_code']) . '.';
        }
        if (array_key_exists('business_pan', $clean) && $clean['business_pan'] !== '' && $gstPan !== null && $clean['business_pan'] !== $gstPan) {
            $errors['business_pan'] = 'The PAN inside the GSTIN is ' . $gstPan . '.';
        }
    }
}
