<?php
declare(strict_types=1);

// Require NotificationSettings for notification toggle documentation and examples
require_once __DIR__ . '/../../services/NotificationSettings.php';

/**
 * Admin Settings Controller
 * GET /admin/settings — all settings structured by section
 * PUT /admin/settings — update any section (company / contact / calculator / notifications)
 *
 * Notification Toggles:
 * ─────────────────────
 * The Settings page exposes three notification toggles:
 *   - order_alerts:  Sent when new orders arrive. Gated by NotificationSettings::enabled('order_alerts')
 *   - low_stock:     Sent when inventory falls below threshold. Gated by NotificationSettings::enabled('low_stock')
 *   - new_customer:  Sent when new customers register. Gated by NotificationSettings::enabled('new_customer')
 *
 * To send a notification email, check the toggle first:
 *   if (NotificationSettings::enabled('order_alerts')) {
 *       // send email
 *   }
 *
 * See api/services/NotificationSettings.php for the gate implementation.
 */
class AdminSettingsController
{
    private const FUEL_KEYS = ['lpg', 'diesel', 'coal', 'firewood'];

    private const DOCUMENT_SETTING_KEYS = [
        'pr_prefix', 'pr_padding', 'pr_period_policy',
        'po_prefix', 'po_padding', 'po_period_policy',
        'grn_prefix', 'grn_padding', 'grn_period_policy',
        'quotation_prefix', 'quotation_padding', 'quotation_period_policy',
        'proforma_prefix', 'proforma_padding', 'proforma_period_policy',
        'payment_prefix', 'payment_padding', 'payment_period_policy',
        'adjustment_prefix', 'adjustment_padding', 'adjustment_period_policy',
        'budget_prefix', 'budget_padding', 'budget_period_policy',
        'invoice_prefix', 'invoice_padding', 'invoice_period_policy',
        'order_prefix', 'order_padding', 'order_period_policy',
    ];

    private const ALLOWED_SCALAR = [
        'company_name', 'company_subtitle', 'company_logo', 'company_primary_color', 'gstin',
        'company_email', 'company_phone', 'company_address',
        'company_bank_name', 'company_bank_account', 'company_bank_ifsc', 'company_bank_branch',
        'contact_email', 'contact_phone', 'contact_address',
        'delivery_fee', 'gst_rate',
        'pellet_price', 'conversion_factor',
        'notify_order', 'notify_low_stock', 'notify_new_customer',
        'invoice_prefix', 'order_prefix',
        'pr_prefix', 'pr_padding', 'pr_period_policy',
        'po_prefix', 'po_padding', 'po_period_policy',
        'grn_prefix', 'grn_padding', 'grn_period_policy',
        'quotation_prefix', 'quotation_padding', 'quotation_period_policy',
        'proforma_prefix', 'proforma_padding', 'proforma_period_policy',
        'payment_prefix', 'payment_padding', 'payment_period_policy',
        'adjustment_prefix', 'adjustment_padding', 'adjustment_period_policy',
        'budget_prefix', 'budget_padding', 'budget_period_policy',
        'invoice_padding', 'invoice_period_policy',
        'order_padding', 'order_period_policy',
        'attendance_cutoff_time',
        'attendance_checkout_cutoff_time',
        'attendance_working_days',
        // the business — ticket escalation timers (req.md §2.5), valid range 30–60 min.
        'escalation_timer_1_minutes',
        'escalation_timer_2_minutes',
        // v2 §2.6 — the hours tickets are expected to be raised in.
        'ticket_window_start_minutes',
        'ticket_window_end_minutes',
        // Do our listed prices already have GST in them?
        //
        // This decides whether tax is worked back OUT of a line or ADDED on top
        // of it, which changes every figure on a tax invoice by the GST rate.
        // It is a property of how this office quotes, not of one sale — so it
        // is answered once here rather than asked on every print, which is what
        // it used to be (a checkbox in the print dialog, remembered only in the
        // clerk's own browser, so two desks could print the same invoice with
        // different totals).
        'mptv_prices_include_gst',
        // The working day attendance is judged against. Minutes from midnight,
        // like the ticket window above, so the comparison stays integer
        // arithmetic and the UI can render a plain time input.
        'hr_day_start_minutes',
        'hr_day_end_minutes',
        'hr_grace_minutes',
        // Migration 160 — our own state code, which decides whether a tax
        // invoice shows CGST + SGST or IGST. Only consulted when the company
        // GSTIN is blank; the GSTIN's first two digits win when it is not.
        'mptv_place_of_supply',
        // Migration 207 — the default terms & conditions printed on a sales
        // invoice and on a purchase order. Each sale and each order can
        // override its own; one that has not follows these.
        'mptv_sales_terms',
        'mptv_purchase_terms',
    ];

    // ── GET /admin/settings ───────────────────────────────────────────────────

    public function show(Request $request): void
    {
        $rows = Database::fetchAll('SELECT setting_key, setting_value FROM settings WHERE tenant_id = ?', [Database::tenantId()]);
        $map  = [];
        foreach ($rows as $r) {
            $map[$r['setting_key']] = $r['setting_value'];
        }

        $data = [
            // Company profile (per-tenant; used on invoices/quotations/PDFs)
            'store_slug'       => TenantContext::row()['slug'] ?? '',
            'company_name'     => $map['company_name']     ?? '',
            'company_subtitle' => $map['company_subtitle'] ?? '',
            'company_logo'     => $map['company_logo']     ?? '',
            'company_primary_color' => $map['company_primary_color'] ?? '#0f766e',
            'gstin'            => $map['gstin']            ?? '',
            'company_email'    => $map['company_email']    ?? '',
            'company_phone'    => $map['company_phone']    ?? '',
            'company_address'  => $map['company_address']  ?? '',
            'company_bank_name'    => $map['company_bank_name']    ?? '',
            'company_bank_account' => $map['company_bank_account'] ?? '',
            'company_bank_ifsc'    => $map['company_bank_ifsc']    ?? '',
            'company_bank_branch'  => $map['company_bank_branch']  ?? '',

            // Contact Us shown in mobile app
            'contact_email'   => $map['contact_email']   ?? $map['company_email']   ?? '',
            'contact_phone'   => $map['contact_phone']   ?? $map['company_phone']   ?? '',
            'contact_address' => $map['contact_address'] ?? $map['company_address'] ?? '',

            // Finance
            'delivery_fee' => (float)($map['delivery_fee'] ?? 150),
            'gst_rate'     => (float)($map['gst_rate']     ?? 18),
            // 33 is Tamil Nadu — see migration 160.
            'mptv_place_of_supply' => (string)($map['mptv_place_of_supply'] ?? '33'),

            // Savings calculator
            'pellet_price'      => (float)($map['pellet_price']      ?? 14),
            'conversion_factor' => (float)($map['conversion_factor'] ?? 2.83),
            'fuels' => [
                ['name' => 'LPG',      'unit' => '/kg', 'defaultPrice' => (float)($map['fuel_lpg_price']      ?? 85), 'enabled' => (bool)(int)($map['fuel_lpg_enabled']      ?? 1)],
                ['name' => 'Diesel',   'unit' => '/L',  'defaultPrice' => (float)($map['fuel_diesel_price']   ?? 92), 'enabled' => (bool)(int)($map['fuel_diesel_enabled']   ?? 1)],
                ['name' => 'Coal',     'unit' => '/kg', 'defaultPrice' => (float)($map['fuel_coal_price']     ?? 12), 'enabled' => (bool)(int)($map['fuel_coal_enabled']     ?? 1)],
                ['name' => 'Firewood', 'unit' => '/kg', 'defaultPrice' => (float)($map['fuel_firewood_price'] ?? 8),  'enabled' => (bool)(int)($map['fuel_firewood_enabled'] ?? 1)],
            ],

            // Attendance — daily cutoffs (12-hour AM/PM strings)
            'attendance_cutoff_time'          => $map['attendance_cutoff_time']          ?? '10:30 AM',
            'attendance_checkout_cutoff_time' => $map['attendance_checkout_cutoff_time'] ?? '05:00 PM',
            // Working days — CSV of weekday numbers (0=Sun … 6=Sat); auto-absent skips other days
            'attendance_working_days'         => $map['attendance_working_days']         ?? Attendance::DEFAULT_WORKING_DAYS,

            // the business — ticket escalation (req.md §2.5). Clamped to 30–60 on read as
            // well as on write, so a hand-edited settings row can't disable the sweep.
            'escalation_timer_1_minutes' => max(30, min(60, (int)($map['escalation_timer_1_minutes'] ?? 30))),
            'escalation_timer_2_minutes' => max(30, min(60, (int)($map['escalation_timer_2_minutes'] ?? 60))),
            // v2 §2.6 — minutes from midnight, so the UI can render a time input
            // and the comparison stays integer arithmetic on the server.
            'ticket_window_start_minutes' => max(0, min(1439, (int)($map['ticket_window_start_minutes'] ?? 480))),
            'ticket_window_end_minutes'   => max(1, min(1440, (int)($map['ticket_window_end_minutes']   ?? 1200))),
            // Default true: a counter price quoted to an operator in India is
            // normally the price they hand over, tax included.
            'mptv_prices_include_gst'     => !isset($map['mptv_prices_include_gst'])
                                              || (string)$map['mptv_prices_include_gst'] === '1',
            // Default terms & conditions for the two kinds of bill (migration 207).
            'mptv_sales_terms'            => (string)($map['mptv_sales_terms'] ?? ''),
            'mptv_purchase_terms'         => (string)($map['mptv_purchase_terms'] ?? ''),

            // The working day. 09:00-18:00 with 10 minutes of grace is the
            // default only because something has to be; every one of these is
            // now editable, which is the point — the start of day used to exist
            // solely as a hard-coded 9*60 inside the attendance controller with
            // no way to change it and no end time at all.
            'hr_day_start_minutes' => max(0, min(1439, (int)($map['hr_day_start_minutes'] ?? 540))),
            'hr_day_end_minutes'   => max(1, min(1440, (int)($map['hr_day_end_minutes']   ?? 1080))),
            'hr_grace_minutes'     => max(0, min(240,  (int)($map['hr_grace_minutes']     ?? 10))),

            // Notifications
            'notifications' => [
                'order_alerts'  => (bool)(int)($map['notify_order']        ?? 1),
                'low_stock'     => (bool)(int)($map['notify_low_stock']    ?? 1),
                'new_customer'  => (bool)(int)($map['notify_new_customer'] ?? 0),
            ],

            // Phase 2 document numbering
            'document_numbering' => NumberSequence::settingsSummary($map),
        ];

        Response::success($data);
    }

    // ── PUT /admin/settings ───────────────────────────────────────────────────

    public function update(Request $request): void
    {
        $body = $request->only([
            'company_name', 'company_subtitle', 'company_logo', 'company_primary_color', 'gstin',
            'company_email', 'company_phone', 'company_address',
            'company_bank_name', 'company_bank_account', 'company_bank_ifsc', 'company_bank_branch',
            'contact_email', 'contact_phone', 'contact_address',
            'delivery_fee', 'gst_rate',
            'pellet_price', 'conversion_factor',
            'fuels',
            'notifications',
            'document_numbering',
            'attendance_cutoff_time',
            'attendance_checkout_cutoff_time',
            'attendance_working_days',
            'pr_prefix', 'pr_padding', 'pr_period_policy',
            'po_prefix', 'po_padding', 'po_period_policy',
            'grn_prefix', 'grn_padding', 'grn_period_policy',
            'quotation_prefix', 'quotation_padding', 'quotation_period_policy',
            'proforma_prefix', 'proforma_padding', 'proforma_period_policy',
            'payment_prefix', 'payment_padding', 'payment_period_policy',
            'adjustment_prefix', 'adjustment_padding', 'adjustment_period_policy',
            'budget_prefix', 'budget_padding', 'budget_period_policy',
            'invoice_prefix', 'invoice_padding', 'invoice_period_policy',
            'order_prefix', 'order_padding', 'order_period_policy',
            'escalation_timer_1_minutes', 'escalation_timer_2_minutes',
            'ticket_window_start_minutes', 'ticket_window_end_minutes',
            'hr_day_start_minutes', 'hr_day_end_minutes', 'hr_grace_minutes',
            'mptv_prices_include_gst',
            'mptv_sales_terms', 'mptv_purchase_terms',
        ]);

        foreach (['mptv_sales_terms' => 'Sales', 'mptv_purchase_terms' => 'Purchase'] as $termsKey => $termsLabel) {
            if (!array_key_exists($termsKey, $body)) continue;
            $body[$termsKey] = trim((string)$body[$termsKey]);
            if (mb_strlen($body[$termsKey]) > 4000) {
                Response::error($termsLabel . ' terms & conditions cannot be longer than 4000 characters', 422);
            }
        }

        // Stored as the string '1' or '0' like every other settings row, so a
        // JSON true/false, a "true", or a 1 all land the same way.
        if (array_key_exists('mptv_prices_include_gst', $body)) {
            $raw = $body['mptv_prices_include_gst'];
            $body['mptv_prices_include_gst'] =
                ($raw === true || $raw === 1 || $raw === '1' || $raw === 'true') ? '1' : '0';
        }

        // the business §2.5 — the client specified a 30–60 minute range. Reject anything
        // outside it rather than silently clamping: an escalation window the user
        // did not choose is worse than an error message.
        foreach (['escalation_timer_1_minutes', 'escalation_timer_2_minutes'] as $timerKey) {
            if (!array_key_exists($timerKey, $body)) continue;
            if (filter_var($body[$timerKey], FILTER_VALIDATE_INT) === false) {
                Response::error('Escalation timers must be whole minutes', 422);
            }
            $minutes = (int)$body[$timerKey];
            if ($minutes < 30 || $minutes > 60) {
                Response::error('Escalation timers must be between 30 and 60 minutes', 422);
            }
            $body[$timerKey] = (string)$minutes;
        }
        if (isset($body['escalation_timer_1_minutes'], $body['escalation_timer_2_minutes'])
            && (int)$body['escalation_timer_2_minutes'] < (int)$body['escalation_timer_1_minutes']) {
            Response::error('The follow-up timer cannot be shorter than the first-view timer', 422);
        }

        foreach ([
            'ticket_window_start_minutes' => [0, 1439], 'ticket_window_end_minutes' => [1, 1440],
            'hr_day_start_minutes'        => [0, 1439], 'hr_day_end_minutes'        => [1, 1440],
            'hr_grace_minutes'            => [0, 240],
        ] as $key => [$min, $max]) {
            if (!array_key_exists($key, $body)) continue;
            if (filter_var($body[$key], FILTER_VALIDATE_INT) === false) {
                Response::error("$key must be a whole number of minutes", 422);
            }
            $minutes = (int)$body[$key];
            if ($minutes < $min || $minutes > $max) {
                Response::error("$key must be between $min and $max", 422);
            }
            $body[$key] = (string)$minutes;
        }
        if (isset($body['ticket_window_start_minutes'], $body['ticket_window_end_minutes'])
            && (int)$body['ticket_window_end_minutes'] <= (int)$body['ticket_window_start_minutes']) {
            Response::error('ticket_window_end_minutes must be after ticket_window_start_minutes', 422);
        }


        // A day that ends before it starts would make every check-out "early"
        // and every span negative, so it is refused rather than clamped.
        if (isset($body['hr_day_start_minutes'], $body['hr_day_end_minutes'])
            && (int)$body['hr_day_end_minutes'] <= (int)$body['hr_day_start_minutes']) {
            Response::error('The working day must end after it starts', 422);
        }
        foreach (['delivery_fee', 'pellet_price', 'conversion_factor'] as $moneyKey) {
            if (array_key_exists($moneyKey, $body)) {
                $body[$moneyKey] = (string)$this->number($body[$moneyKey], $moneyKey, 0, null);
            }
        }
        if (array_key_exists('gst_rate', $body)) {
            $body['gst_rate'] = (string)$this->number($body['gst_rate'], 'gst_rate', 0, 100);
        }

        if (empty($body)) {
            Response::error('Provide at least one setting to update', 400);
        }

        foreach ($body as $key => $value) {
            // Handle fuels array
            if ($key === 'fuels') {
                if (!is_array($value)) Response::error('fuels must be an array', 422);
                if (count($value) > count(self::FUEL_KEYS)) Response::error('fuels cannot contain more than four entries', 422);
                foreach ($value as $fuel) {
                    if (!is_array($fuel) || !isset($fuel['name'])) Response::error('Each fuel must be an object with a name', 422);
                    $slug = strtolower((string)$fuel['name']);
                    if (!in_array($slug, self::FUEL_KEYS, true)) continue;
                    if (isset($fuel['defaultPrice'])) {
                        $price = $this->number($fuel['defaultPrice'], "fuel_{$slug}_price", 0, null);
                        $this->upsert("fuel_{$slug}_price", (string)$price);
                    }
                    if (isset($fuel['enabled'])) {
                        $this->upsert("fuel_{$slug}_enabled", $fuel['enabled'] ? '1' : '0');
                    }
                }
                continue;
            }

            // Handle notifications object
            if ($key === 'notifications') {
                if (!is_array($value)) Response::error('notifications must be an object', 422);
                if (count($value) > 20) Response::error('notifications contains too many entries', 422);
                $map = [
                    'order_alerts'  => 'notify_order',
                    'low_stock'     => 'notify_low_stock',
                    'new_customer'  => 'notify_new_customer',
                ];
                foreach ($map as $uiKey => $dbKey) {
                    if (isset($value[$uiKey])) {
                        $this->upsert($dbKey, $value[$uiKey] ? '1' : '0');
                    }
                }
                continue;
            }

            if ($key === 'document_numbering') {
                if (!is_array($value)) Response::error('document_numbering must be an object', 422);
                if (count($value) > 500) Response::error('document_numbering cannot contain more than 500 entries', 422);
                $this->updateDocumentNumbering($value);
                continue;
            }

            // Scalar keys — allowed list guard
            if (!in_array($key, self::ALLOWED_SCALAR, true)) continue;

            if ($key === 'company_logo') {
                $logo = trim((string)$value);
                if ($logo !== '') {
                    if (!preg_match('#^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=\r\n]+$#', $logo)) {
                        Response::error('company_logo must be a PNG, JPEG, or WebP data URL', 422);
                    }
                    if (strlen($logo) > 60000) {
                        Response::error('company_logo is too large after processing', 422);
                    }
                }
                $this->upsert($key, $logo);
                continue;
            }

            if ($key === 'company_primary_color') {
                $color = trim((string)$value);
                if (!preg_match('/^#[0-9A-Fa-f]{6}$/', $color)) {
                    Response::error('company_primary_color must be a six-digit hex color', 422);
                }
                $this->upsert($key, strtolower($color));
                continue;
            }

            if (in_array($key, self::DOCUMENT_SETTING_KEYS, true)) {
                $this->upsert($key, $this->normalizeDocumentSetting($key, $value));
                continue;
            }

            // Cutoff times must be valid 12-hour AM/PM strings (e.g. "10:30 AM", "05:00 PM")
            if (in_array($key, ['attendance_cutoff_time', 'attendance_checkout_cutoff_time'], true)) {
                $val = trim((string)$value);
                if (!Attendance::isValidCutoff($val)) {
                    Response::error("$key must be in 12-hour AM/PM format (e.g. \"10:30 AM\")", 422);
                }
                // Normalize: uppercase AM/PM, single space
                $val = preg_replace('/\s+/', ' ', strtoupper($val));
                $this->upsert($key, $val);
                continue;
            }

            // Working days — CSV of weekday numbers (0=Sun … 6=Sat), e.g. "1,2,3,4,5,6"
            if ($key === 'attendance_working_days') {
                // Accept an array of numbers from the UI or a CSV string.
                if (is_array($value)) {
                    if (count($value) > 7) Response::error('attendance_working_days cannot contain more than seven entries', 422);
                    foreach ($value as $day) {
                        if (filter_var($day, FILTER_VALIDATE_INT) === false || (int)$day < 0 || (int)$day > 6) {
                            Response::error('attendance_working_days values must be integers from 0 to 6', 422);
                        }
                    }
                    $value = implode(',', array_map(static fn($d) => (int)$d, $value));
                }
                $val = trim((string)$value);
                if (!Attendance::isValidWorkingDays($val)) {
                    Response::error("$key must be a comma-separated list of weekday numbers 0–6 (e.g. \"1,2,3,4,5,6\")", 422);
                }
                $this->upsert($key, $val);
                continue;
            }

            $this->upsert($key, (string)$value);
        }

        $this->show($request);
    }

    private function upsert(string $key, string $value): void
    {
        $tenantId = Database::tenantId();
        $existing = Database::fetch(
            'SELECT setting_key FROM settings WHERE tenant_id = ? AND setting_key = ? LIMIT 1',
            [$tenantId, $key]
        );
        if ($existing) {
            Database::execute(
                'UPDATE settings SET setting_value = ? WHERE tenant_id = ? AND setting_key = ?',
                [$value, $tenantId, $key]
            );
            return;
        }
        Database::insertTenant('settings', [
            'setting_key' => $key,
            'setting_value' => $value,
        ]);
    }

    private function updateDocumentNumbering(array $payload): void
    {
        $known = NumberSequence::settingsSummary();

        foreach ($payload as $docType => $config) {
            if (!is_array($config)) {
                continue;
            }

            if (is_int($docType)) {
                $docType = (string)($config['doc_type'] ?? $config['docType'] ?? '');
            }

            $docType = strtoupper(trim((string)$docType));
            if (!isset($known[$docType])) {
                continue;
            }

            $keys = $known[$docType];
            if (array_key_exists('prefix', $config)) {
                $this->upsert($keys['prefix_key'], $this->normalizeDocumentSetting($keys['prefix_key'], $config['prefix']));
            }
            if (array_key_exists('padding', $config)) {
                $this->upsert($keys['padding_key'], $this->normalizeDocumentSetting($keys['padding_key'], $config['padding']));
            }
            if (array_key_exists('period_policy', $config) || array_key_exists('periodPolicy', $config)) {
                $policy = $config['period_policy'] ?? $config['periodPolicy'];
                $this->upsert($keys['period_key'], $this->normalizeDocumentSetting($keys['period_key'], $policy));
            }
        }
    }

    private function normalizeDocumentSetting(string $key, mixed $value): string
    {
        if (str_ends_with($key, '_padding')) {
            if (filter_var($value, FILTER_VALIDATE_INT) === false) {
                Response::error("$key must be a whole number", 422);
            }
            $padding = (int)$value;
            if ($padding < 2 || $padding > 8) {
                Response::error("$key must be between 2 and 8", 422);
            }
            return (string)$padding;
        }

        if (str_ends_with($key, '_period_policy')) {
            $policy = strtolower(trim((string)$value));
            if (!in_array($policy, NumberSequence::validPeriodPolicies(), true)) {
                Response::error("$key must be one of: " . implode(', ', NumberSequence::validPeriodPolicies()), 422);
            }
            return $policy;
        }

        $prefix = preg_replace('/[^A-Z0-9]/', '', strtoupper(trim((string)$value))) ?: '';
        if ($prefix === '') {
            Response::error("$key must contain at least one letter or number", 422);
        }

        return substr($prefix, 0, 12);
    }

    private function number(mixed $value, string $field, float $min, ?float $max): float
    {
        if (!is_numeric($value)) Response::error("$field must be numeric", 422);
        $number = (float)$value;
        if (!is_finite($number)) Response::error("$field must be finite", 422);
        if ($number < $min || ($max !== null && $number > $max)) {
            $range = $max === null ? "at least $min" : "between $min and $max";
            Response::error("$field must be $range", 422);
        }
        return $number;
    }
}
