<?php
declare(strict_types=1);

/** Settings, Business: the company's own details, GST, and working hours. Nothing here is guessed: what is not decided has no default. */
class AdminSettingsController
{
    /** Key => [kind, starting value]. Kinds: text:N, email, phone, gstin, digits:N, percent, minutes, choice:a|b, days. */
    private const KEYS = [
        'company_name'         => ['text:150', 'Vimala Vision'],
        'company_subtitle'     => ['text:150', ''],
        'company_phone'        => ['phone', ''],
        'company_email'        => ['email', ''],
        'company_address'      => ['text:500', ''],
        'gstin'                => ['gstin', ''],
        'company_bank_name'    => ['text:120', ''],
        'company_bank_account' => ['text:30', ''],
        'company_bank_ifsc'    => ['text:11', ''],
        'company_bank_branch'  => ['text:120', ''],
        'mptv_sales_terms'     => ['text:2000', ''],
        'mptv_purchase_terms'  => ['text:2000', ''],
        // GST. What the recharge bill covers is the auditor's decision, so it starts empty and the GST page says so.
        'gst_rate'             => ['percent', '18'],
        'mptv_place_of_supply' => ['digits:2', '33'],
        'gst_bill_covers'      => ['choice:full|share', ''],
        'recharge_sac'         => ['text:8', ''],
        // Working hours: four punches a day.
        'punch_in_time'        => ['minutes', '570'],
        'punch_out_time'       => ['minutes', '1170'],
        'lunch_minutes'        => ['number:240', '60'],
        'late_grace_minutes'   => ['number:120', '0'],
        'weekly_off'           => ['days', ''],
    ];

    public static function all(): array
    {
        $rows = array_column(Database::fetchAll('SELECT setting_key, setting_value FROM settings WHERE tenant_id = ?', [Vv::tenant()]), 'setting_value', 'setting_key');
        $out = [];
        foreach (self::KEYS as $k => [, $start]) $out[$k] = ($v = trim((string)($rows[$k] ?? ''))) === '' && !in_array($k, ['weekly_off', 'gst_bill_covers'], true) ? $start : $v;
        return $out;
    }

    public function show(Request $r): void { Response::success(self::all()); }

    /** What a printed bill needs. Every login that prints may read it. */
    public static function company(Request $r): void
    {
        $s = self::all();
        Response::success(array_intersect_key($s, array_flip(['company_name', 'company_subtitle', 'company_phone', 'company_email', 'company_address', 'gstin', 'company_bank_name', 'company_bank_account', 'company_bank_ifsc', 'company_bank_branch', 'mptv_sales_terms', 'mptv_purchase_terms', 'gst_rate', 'mptv_place_of_supply', 'gst_bill_covers'])));
    }

    public function update(Request $r): void
    {
        $b = $r->body(); $new = [];
        foreach (self::KEYS as $k => [$kind]) if (array_key_exists($k, $b)) $new[$k] = $this->check($k, $kind, $b);
        if (isset($new['company_name']) && $new['company_name'] === '') Vv::fail('company_name', 'The company name is needed');
        if (isset($new['punch_in_time'], $new['punch_out_time']) && (int)$new['punch_out_time'] <= (int)$new['punch_in_time']) Vv::fail('punch_out_time', 'Evening time must be after the morning time');
        $old = self::all();
        Vv::save(function () use ($r, $new, $old): void {
            foreach ($new as $k => $v) if ((string)($old[$k] ?? '') !== $v) { Vv::setSetting($k, $v); Vv::audit($r, 'setting', 'settings', null, [$k => $old[$k] ?? ''], [$k => $v]); }
        });
        Response::success(self::all(), 'Settings saved');
    }

    private function check(string $k, string $kind, array $b): string
    {
        [$what, $arg] = array_pad(explode(':', $kind, 2), 2, '');
        switch ($what) {
            case 'text':    return Vv::text($b, $k, 'This', (int)$arg);
            case 'phone':   return Vv::phone($b, $k, 'Phone');
            case 'email':   $v = Vv::text($b, $k, 'Email', 120); if ($v !== '' && !filter_var($v, FILTER_VALIDATE_EMAIL)) Vv::fail($k, 'That email address is not valid'); return $v;
            case 'gstin':   $v = strtoupper(Vv::text($b, $k, 'GSTIN', 15)); if ($v !== '' && !preg_match('/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/', $v)) Vv::fail($k, 'A GSTIN has 15 numbers and letters'); return $v;
            case 'digits':  $v = Vv::text($b, $k, 'State code', 2); if (!preg_match('/^\d{' . $arg . '}$/', $v)) Vv::fail($k, "This has $arg digits"); return $v;
            case 'percent': return (string)Vv::number($b, $k, 'GST', 0, 100);
            case 'minutes': return (string)(int)Vv::number($b, $k, 'Time', 0, 1439);
            case 'number':  return (string)(int)Vv::number($b, $k, 'This', 0, (float)$arg);
            case 'choice':  return Vv::oneOf($b, $k, 'one of the options', [...explode('|', $arg), ''], '');
            case 'days':
                $v = array_values(array_unique(array_filter(array_map('trim', explode(',', is_array($b[$k]) ? implode(',', $b[$k]) : (string)$b[$k])), static fn($d) => $d !== '')));
                foreach ($v as $d) if (!in_array($d, ['0', '1', '2', '3', '4', '5', '6'], true)) Vv::fail($k, 'Choose the weekly off days');
                if (count($v) > 6) Vv::fail($k, 'At least one day must be a working day');
                sort($v);
                return implode(',', $v);
        }
        return '';
    }
}
