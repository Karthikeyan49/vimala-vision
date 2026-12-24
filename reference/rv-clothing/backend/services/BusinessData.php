<?php
declare(strict_types=1);

/**
 * The business in numbers, for the Intelligence pages (AI Chat and Insights).
 *
 * Every tool here only READS, takes checked arguments, and returns the same shape:
 *   tool, title, summary (one plain sentence), figures (label => value) with formats (label => kind),
 *   columns + rows (a short list), extra (more small tables), chart / chart2 (what to draw, from these
 *   same numbers), open (the screen with the full list)
 * so a chart or a sentence never shows a number that is not in the records.
 *
 * Who may see what is decided HERE, not by the model: each tool names the permissions it needs
 * (any one) and every query is limited to the asker's locations (Scope::sql), so a cashier never
 * gets receivables and a unit user only their own unit. A tool the asker may not use returns an
 * honest "no access" result with no figures. Several tables belong to modules built later (rolls,
 * stalls, checklists, field visits …): each tool checks that its tables exist and returns an empty,
 * honest result when they do not.
 *
 * Quantities stay in their own unit — metres are never added to pieces or sets. Money is rupees.
 * No phone numbers or addresses leave here: names and amounts only.
 */
final class BusinessData
{
    public const PERIODS = ['today', 'yesterday', 'this_week', 'last_7_days', 'this_month', 'last_month', 'last_30_days',
                            'last_90_days', 'this_quarter', 'this_fy', 'last_fy', 'this_year'];

    /** Name => [description for the model, arguments it may pass, permissions (any one)]. */
    public const TOOLS = [
        'business_overview' => ['Sales today and in a period split by counter (POS) and school / wholesale / institution / website orders, what was collected, and what customers owe.',
                                ['period'], ['pos.use', 'sales.view', 'reports.view', 'accounts.view']],
        'sales_trend'       => ['Sales month by month for the last N months (3-24), counter against orders.', ['months'], ['pos.use', 'sales.view', 'reports.view']],
        'top_items'         => ['The items sold most in a period, by value or by quantity; quantities are kept per unit (metres, pieces, sets).',
                                ['period', 'limit', 'by', 'q'], ['pos.use', 'sales.view', 'reports.view']],
        'top_schools'       => ['The schools that bought the most in a period (counter plus orders).', ['period', 'limit'], ['pos.use', 'sales.view', 'reports.view', 'schools.view']],
        'stock_alerts'      => ['Items at or below their minimum by location, and the fast movers with days of cover left.', ['limit', 'q'], ['stock.view', 'replenish.view']],
        'fabric_position'   => ['Fabric in metres by fabric across locations (warehouse, shops, stalls, units) and how many rolls.', ['q', 'limit'], ['stock.view', 'cutting.view']],
        'cutting_summary'   => ['Cutting in a period: sets cut, fabric used, waste % by school and by fabric.', ['period'], ['cutting.view', 'production.view']],
        'job_cards'         => ['Open work cards by unit and process stage, which are overdue against the expected return date.', ['limit', 'school'], ['production.view']],
        'school_status'     => ['One school at a glance: orders, work cards, deliveries and school checks, stall sales, advances, what it owes. Needs the school name.', ['school'],
                                ['schools.view', 'sales.view', 'production.view', 'students.view']],
        'receivables'       => ['Who owes us now, how much, and how old the dues are.', ['limit'], ['accounts.view']],
        'payables'          => ['Which suppliers we owe now, and how much.', ['limit'], ['accounts.view']],
        'stall_performance' => ['School stalls: sales (cash / UPI) and stock left at each stall.', ['period'], ['stalls.manage', 'schools.view', 'reports.view', 'pos.use']],
        'advances'          => ['Student advance balances (deposits less what was applied or refunded) and refunds waiting for approval.', ['limit', 'school'],
                                ['students.view', 'advances.collect', 'refunds.request', 'refunds.approve']],
        'team_activity'     => ['Staff checklists done %, field trips (km) and visits, and leads.', ['period'], ['checklists.manage', 'checklists.verify', 'staff.manage', 'leads.view']],
        'crm_outreach'      => ['Season opportunities by stage, sample kits out or overdue, and marketing campaigns (sent, waiting, opted out).', ['limit'], ['leads.view', 'samples.view', 'campaigns.view']],
        'hr_attendance_leave' => ['Attendance today: present, absent, late, on leave and not yet marked, with the leave requests waiting for a decision.', [], ['attendance.manage', 'leave.approve', 'staff.manage', 'payroll.view']],
        'payroll_summary'   => ['Payroll: the latest runs, net pay not yet paid, salary advances still to recover and stage wages not yet in payroll.', ['limit'], ['payroll.view', 'payroll.manage']],
        'tasks_requests'    => ['Tasks that are overdue or reported done and waiting for review, and work requests waiting for a decision or escalated to the owner.', ['limit'], ['tasks.manage']],
        'expenses_cash'     => ['Expenses in a period by category, the cash and bank balances, and the GST payable this month.', ['period', 'limit'], ['accounts.view', 'expenses.approve']],
        'purchase_pipeline' => ['Open and overdue purchase orders, requests for quotation, purchase requisitions and goods waiting for a quality check.', ['limit'], ['purchase.view', 'purchase.manage']],
    ];

    private const CHANNELS = ['school' => 'School orders', 'wholesale' => 'Wholesale orders', 'institution' => 'Institution orders', 'website' => 'Website orders', 'retail' => 'Retail orders'];

    // ─── Access ──────────────────────────────────────────────────────────

    public static function allowed(?array $u, string $tool): bool
    {
        if (!isset(self::TOOLS[$tool])) return false;
        foreach (self::TOOLS[$tool][2] as $p) if (Permission::can($u, $p)) return true;
        return false;
    }

    /** The tools this login may use: name => [description, arguments]. */
    public static function toolsFor(?array $u): array
    {
        $out = [];
        foreach (self::TOOLS as $name => $t) if (self::allowed($u, $name)) $out[$name] = [$t[0], $t[1]];
        return $out;
    }

    private static function can(?array $u, string ...$perms): bool
    {
        foreach ($perms as $p) if (Permission::can($u, $p)) return true;
        return false;
    }

    private static function restricted(?array $u): bool
    {
        return Scope::locations($u) !== null;
    }

    /** Runs one tool with the model's (or a button's) arguments; unknown tools, bad arguments and missing tables fall back safely. */
    public static function run(?array $u, string $tool, array $args = []): array
    {
        if (!isset(self::TOOLS[$tool])) return self::card($tool, 'Unknown', 'That is not something I can look up.');
        if (!self::allowed($u, $tool)) {
            $c = self::card($tool, ucfirst(str_replace('_', ' ', $tool)), 'Your login does not include access to these figures, so I cannot show them.');
            $c['denied'] = true;
            return $c;
        }
        try {
            return ['tool' => $tool] + self::$tool($u, $args);
        } catch (Throwable $e) {
            error_log("[BusinessData] $tool: " . $e->getMessage());
            return self::card($tool, ucfirst(str_replace('_', ' ', $tool)), 'These figures could not be read just now.');
        }
    }

    /** The empty card every tool starts from (and falls back to). */
    private static function card(string $tool, string $title, string $summary): array
    {
        return ['tool' => $tool, 'title' => $title, 'summary' => $summary, 'figures' => [], 'formats' => [], 'columns' => [], 'rows' => []];
    }

    // ─── Periods and helpers ─────────────────────────────────────────────

    /** [from, to, label] for a named period (Indian financial year: April to March). Custom "from"/"to" win. */
    public static function period(array $a, string $default = 'this_month'): array
    {
        $ok = fn($d) => is_string($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) && strtotime($d) !== false;
        if ($ok($a['from'] ?? null) && $ok($a['to'] ?? null)) {
            [$f, $t] = $a['from'] <= $a['to'] ? [$a['from'], $a['to']] : [$a['to'], $a['from']];
            return [$f, $t, date('j M Y', strtotime($f)) . ' – ' . date('j M Y', strtotime($t))];
        }
        $p = in_array($a['period'] ?? '', self::PERIODS, true) ? $a['period'] : $default;
        $today = date('Y-m-d');
        $fyStart = (int)date('n') >= 4 ? date('Y') . '-04-01' : (date('Y') - 1) . '-04-01';
        switch ($p) {
            case 'today':        return [$today, $today, 'today'];
            case 'yesterday':    $y = date('Y-m-d', strtotime('-1 day')); return [$y, $y, 'yesterday'];
            case 'this_week':    return [date('Y-m-d', strtotime('monday this week')), $today, 'this week'];
            case 'last_7_days':  return [date('Y-m-d', strtotime('-6 days')), $today, 'the last 7 days'];
            case 'last_month':   return [date('Y-m-01', strtotime('first day of last month')), date('Y-m-t', strtotime('first day of last month')), date('F Y', strtotime('first day of last month'))];
            case 'last_30_days': return [date('Y-m-d', strtotime('-29 days')), $today, 'the last 30 days'];
            case 'last_90_days': return [date('Y-m-d', strtotime('-89 days')), $today, 'the last 90 days'];
            case 'this_quarter': $q = intdiv((int)date('n') - 1, 3) * 3 + 1; return [date('Y') . '-' . str_pad((string)$q, 2, '0', STR_PAD_LEFT) . '-01', $today, 'this quarter'];
            case 'this_fy':      return [$fyStart, $today, 'this financial year'];
            case 'last_fy':      $s = date('Y-m-d', strtotime($fyStart . ' -1 year')); return [$s, date('Y-m-d', strtotime($fyStart . ' -1 day')), 'last financial year (' . substr($s, 0, 4) . '–' . substr($fyStart, 2, 2) . ')'];
            case 'this_year':    return [date('Y') . '-01-01', $today, 'this year'];
            default:             return [date('Y-m-01'), $today, 'this month'];
        }
    }

    /** "in October 2026" / "this week" / "today": a period label that reads right inside a sentence. */
    public static function on(string $label): string
    {
        return preg_match('/^(the |this |last |today|yesterday)/', $label) ? $label : "in $label";
    }

    /** The same number of days just before [from, to]. */
    private static function previous(string $from, string $to): array
    {
        $days = (int)round((strtotime($to) - strtotime($from)) / 86400) + 1;
        return [date('Y-m-d', strtotime("$from -$days days")), date('Y-m-d', strtotime("$from -1 day"))];
    }

    private static function limit(array $a, int $def = 10): int
    {
        return max(1, min(25, (int)($a['limit'] ?? $def)));
    }

    /** A search word from the asker: letters, digits, spaces and a few marks only. */
    private static function term(array $a, string $key = 'q'): string
    {
        $t = trim((string)($a[$key] ?? ''));
        return mb_substr((string)preg_replace('/[^\p{L}\p{N} .\-\/&]+/u', '', $t), 0, 60);
    }

    private static function rows(string $sql, array $bind = []): array
    {
        try { return Database::fetchAll($sql, $bind); }
        catch (Throwable $e) { error_log('[BusinessData] ' . $e->getMessage() . ' | ' . mb_substr(preg_replace('/\s+/', ' ', $sql), 0, 160)); return []; }
    }

    private static function num(string $sql, array $bind = []): float
    {
        $r = self::rows($sql, $bind);
        return $r ? (float)array_values($r[0])[0] : 0.0;
    }

    /** @var array<string,bool> */
    private static array $tables = [];
    /** @var array<string,bool> */
    private static array $cols = [];

    private static function has(string $table): bool
    {
        if (!isset(self::$tables[$table])) {
            try { self::$tables[$table] = (bool)Database::value('SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?', [$table]); }
            catch (Throwable $e) { self::$tables[$table] = false; }
        }
        return self::$tables[$table];
    }

    private static function hasCol(string $table, string $col): bool
    {
        $k = "$table.$col";
        if (!isset(self::$cols[$k])) {
            try { self::$cols[$k] = (bool)Database::value('SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?', [$table, $col]); }
            catch (Throwable $e) { self::$cols[$k] = false; }
        }
        return self::$cols[$k];
    }

    /** First of the column names that exists on the table, else null. */
    private static function firstCol(string $table, array $names): ?string
    {
        foreach ($names as $n) if (self::hasCol($table, $n)) return $n;
        return null;
    }

    /** ₹1,23,456 — Indian grouping, no paise. */
    public static function inr(float $v): string
    {
        $neg = $v < 0;
        $n = (string)(int)round(abs($v));
        $last3 = substr($n, -3);
        $rest = substr($n, 0, -3);
        if ($rest !== '') $last3 = preg_replace('/\B(?=(\d{2})+(?!\d))/', ',', $rest) . ',' . $last3;
        return ($neg ? '−' : '') . '₹' . $last3;
    }

    /** 12.5 m · 40 pcs · 6 sets — a quantity with its own unit. */
    public static function qty(float $v, string $uom): string
    {
        $n = rtrim(rtrim(number_format($v, 3, '.', ''), '0'), '.');
        $n = number_format((float)$n, strpos($n, '.') === false ? 0 : strlen(substr($n, strpos($n, '.') + 1)));
        return $n . ' ' . ($uom === 'm' ? 'm' : ($uom === 'set' ? ($v == 1.0 ? 'set' : 'sets') : ($v == 1.0 ? 'pc' : 'pcs')));
    }

    private static function pct(float $now, float $before): ?float
    {
        return $before > 0 ? round(($now - $before) / $before * 100, 1) : null;
    }

    private static function col(string $key, string $label, string $format = 'text'): array
    {
        return ['key' => $key, 'label' => $label, 'format' => $format];
    }

    private static function unitName(string $uom): string
    {
        return $uom === 'm' ? 'metres' : ($uom === 'set' ? 'sets' : 'pieces');
    }

    private static function ph(array $values): string
    {
        return Database::placeholders($values);
    }

    // ─── Sales building blocks ───────────────────────────────────────────

    /** Counter (POS) and invoiced orders in [from, to], inside the asker's locations. */
    private static function salesBlock(?array $u, string $from, string $to): array
    {
        $p = [$from . ' 00:00:00', $to . ' 23:59:59'];
        $adv = self::hasCol('pos_bills', 'advance_amount') ? 'COALESCE(SUM(b.advance_amount),0)' : '0';
        $pos = self::rows("SELECT COUNT(*) n, COALESCE(SUM(b.net_amount),0) v, COALESCE(SUM(b.cash_amount),0) cash, COALESCE(SUM(b.upi_amount),0) upi, $adv adv
                             FROM pos_bills b WHERE b.status <> 'void' AND b.billed_at BETWEEN ? AND ?" . Scope::sql($u, 'b.location_id', $p), $p)[0]
            ?? ['n' => 0, 'v' => 0, 'cash' => 0, 'upi' => 0, 'adv' => 0];
        $p = [$from, $to];
        $by = [];
        $inv = 0;
        foreach (self::rows("SELECT so.channel ch, COUNT(*) n, COALESCE(SUM(i.total),0) v FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                              WHERE i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?" . Scope::sql($u, 'i.location_id', $p) . ' GROUP BY so.channel', $p) as $r) {
            $by[$r['ch']] = round((float)$r['v'], 2);
            $inv += (int)$r['n'];
        }
        $orders = array_sum($by);
        return ['pos' => round((float)$pos['v'], 2), 'bills' => (int)$pos['n'], 'cash' => round((float)$pos['cash'], 2), 'upi' => round((float)$pos['upi'], 2),
                'advance' => round((float)$pos['adv'], 2), 'orders' => $by, 'order_total' => round($orders, 2), 'invoices' => $inv, 'total' => round((float)$pos['v'] + $orders, 2)];
    }

    /** Money received against invoices (payments in) in [from, to]; inside the asker's locations. */
    private static function paymentsIn(?array $u, string $from, string $to): float
    {
        if (!self::restricted($u)) {
            return self::num("SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.direction = 'in' AND p.status = 'posted' AND p.payment_date BETWEEN ? AND ?", [$from, $to]);
        }
        $p = [$from, $to];
        return self::num("SELECT COALESCE(SUM(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.doc_id AND a.doc_type = 'invoice'
                           WHERE p.direction = 'in' AND p.status = 'posted' AND p.payment_date BETWEEN ? AND ?" . Scope::sql($u, 'i.location_id', $p), $p);
    }

    /** Sales per day (or per month) in [from, to]: key => [pos, orders]. */
    private static function series(?array $u, string $from, string $to, bool $monthly): array
    {
        $out = [];
        $fmtP = $monthly ? "DATE_FORMAT(b.billed_at, '%Y-%m')" : 'DATE(b.billed_at)';
        $fmtI = $monthly ? "DATE_FORMAT(i.invoice_date, '%Y-%m')" : 'i.invoice_date';
        $p = [$from . ' 00:00:00', $to . ' 23:59:59'];
        foreach (self::rows("SELECT $fmtP k, SUM(b.net_amount) v FROM pos_bills b WHERE b.status <> 'void' AND b.billed_at BETWEEN ? AND ?" . Scope::sql($u, 'b.location_id', $p) . ' GROUP BY k', $p) as $r) {
            $out[$r['k']]['pos'] = round((float)$r['v'], 2);
        }
        $p = [$from, $to];
        foreach (self::rows("SELECT $fmtI k, SUM(i.total) v FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                              WHERE i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?" . Scope::sql($u, 'i.location_id', $p) . ' GROUP BY k', $p) as $r) {
            $out[$r['k']]['orders'] = round((float)$r['v'], 2);
        }
        ksort($out);
        return $out;
    }

    // ─── Tools ───────────────────────────────────────────────────────────

    private static function business_overview(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a);
        [$pf, $pt] = self::previous($from, $to);
        $today = date('Y-m-d');
        $seesSales = self::can($u, 'pos.use', 'sales.view', 'reports.view');
        $seesMoney = self::can($u, 'accounts.view');
        $c = self::card('business_overview', "Business overview — $label", '');
        $f = [];
        $fm = [];
        $parts = [];
        $chart = null;
        $chart2 = null;
        $rows = [];

        if ($seesSales) {
            $now = self::salesBlock($u, $from, $to);
            $prev = self::salesBlock($u, $pf, $pt);
            $td = self::salesBlock($u, $today, $today);
            $month = ($from === date('Y-m-01') && $to === $today) ? $now : self::salesBlock($u, date('Y-m-01'), $today);
            $growth = self::pct($now['total'], $prev['total']);
            $f['Sales today'] = $td['total']; $fm['Sales today'] = 'money';
            $f['Bills at the counter today'] = $td['bills']; $fm['Bills at the counter today'] = 'count';
            $f['Sales this month'] = $month['total']; $fm['Sales this month'] = 'money';
            if (!($from === date('Y-m-01') && $to === $today)) {
                $f["Sales — $label"] = $now['total']; $fm["Sales — $label"] = 'money';
                $f['Sales, period before'] = $prev['total']; $fm['Sales, period before'] = 'money';
                if ($growth !== null) { $f['Change on the period before %'] = $growth; $fm['Change on the period before %'] = 'percent'; }
            } elseif ($growth !== null) {
                $f['Change on the same days last month %'] = $growth; $fm['Change on the same days last month %'] = 'percent';
            }
            $f['Counter (POS) sales'] = $now['pos']; $fm['Counter (POS) sales'] = 'money';
            foreach (self::CHANNELS as $ch => $name) {
                $v = $now['orders'][$ch] ?? 0.0;
                if ($v > 0) { $f[$name] = $v; $fm[$name] = 'money'; }
            }
            $f['Collected at the counter'] = round($now['cash'] + $now['upi'], 2); $fm['Collected at the counter'] = 'money';
            $f['Cash'] = $now['cash']; $fm['Cash'] = 'money';
            $f['UPI'] = $now['upi']; $fm['UPI'] = 'money';
            if ($now['advance'] > 0) { $f['Paid from student advances'] = $now['advance']; $fm['Paid from student advances'] = 'money'; }
            $parts[] = "Sales today " . self::inr($td['total']) . ", this month " . self::inr($month['total'])
                . ($label !== 'this month' && $label !== 'today' ? '; ' . self::on($label) . ' ' . self::inr($now['total']) : '')
                . ' (counter ' . self::inr($now['pos']) . ($now['order_total'] > 0 ? ', orders ' . self::inr($now['order_total']) : '') . ')'
                . ($growth !== null ? ', ' . ($growth >= 0 ? '+' : '') . "$growth% on the period before" : '');
            foreach (['Counter (POS)' => $now['pos']] + array_combine(array_map(fn($k) => self::CHANNELS[$k] ?? $k, array_keys($now['orders'])), array_values($now['orders'])) as $name => $v) {
                if ($v > 0) $rows[] = ['channel' => $name, 'amount' => round($v, 2), 'share' => $now['total'] > 0 ? round($v / $now['total'] * 100, 1) : 0];
            }
            $long = (strtotime($to) - strtotime($from)) / 86400 > 62;
            $ser = self::series($u, $from, $to, $long);
            $chart2 = ['type' => 'columns', 'title' => 'Sales ' . ($long ? 'each month' : 'each day') . " — $label", 'format' => 'money',
                       'data' => array_map(fn($k, $v) => ['label' => $long ? date('M y', strtotime($k . '-01')) : date('j M', strtotime($k)), 'value' => round(($v['pos'] ?? 0) + ($v['orders'] ?? 0), 2)], array_keys($ser), array_values($ser))];
            $chart = ['type' => 'donut', 'title' => "Sales by channel — $label", 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['channel'], 'value' => $r['amount']], $rows)];
        }
        if ($seesMoney) {
            $paid = self::paymentsIn($u, $from, $to);
            $p = [];
            $owed = self::rows("SELECT COALESCE(SUM(i.total - i.paid),0) due, COALESCE(SUM(IF(i.due_date IS NOT NULL AND i.due_date < CURDATE(), i.total - i.paid, 0)),0) over_v
                                  FROM invoices i WHERE i.doc_type = 'sales' AND i.status IN ('unpaid','part_paid')" . Scope::sql($u, 'i.location_id', $p), $p)[0] ?? ['due' => 0, 'over_v' => 0];
            $f['Payments received'] = round($paid, 2); $fm['Payments received'] = 'money';
            $f['Customers owe now'] = round((float)$owed['due'], 2); $fm['Customers owe now'] = 'money';
            if ((float)$owed['over_v'] > 0) { $f['Overdue now'] = round((float)$owed['over_v'], 2); $fm['Overdue now'] = 'money'; }
            $parts[] = 'payments received ' . self::inr($paid) . "; customers owe " . self::inr((float)$owed['due']) . ((float)$owed['over_v'] > 0 ? ' (' . self::inr((float)$owed['over_v']) . ' overdue)' : '');
        }
        if (!$parts) return self::card('business_overview', "Business overview — $label", 'No figures are available to your login.');
        $c['summary'] = implode('; ', $parts) . '.';
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('channel', 'Channel'), self::col('amount', 'Sales', 'money'), self::col('share', 'Share', 'percent')];
        $c['rows'] = $rows;
        if ($chart) $c['chart'] = $chart;
        if ($chart2) $c['chart2'] = $chart2;
        $c['open'] = '/';
        $c['period'] = [$from, $to];
        return $c;
    }

    private static function sales_trend(?array $u, array $a): array
    {
        $months = max(3, min(24, (int)($a['months'] ?? 6)));
        $from = date('Y-m-01', strtotime('-' . ($months - 1) . ' months'));
        $to = date('Y-m-d');
        $ser = self::series($u, $from, $to, true);
        $data = [];
        for ($i = 0; $i < $months; $i++) {
            $m = date('Y-m', strtotime("$from +$i months"));
            $pos = $ser[$m]['pos'] ?? 0.0;
            $ord = $ser[$m]['orders'] ?? 0.0;
            $data[] = ['label' => date('M y', strtotime("$m-01")), 'pos' => $pos, 'orders' => $ord, 'total' => round($pos + $ord, 2)];
        }
        $best = array_reduce($data, fn($c, $d) => $c === null || $d['total'] > $c['total'] ? $d : $c);
        $last = end($data) ?: ['total' => 0];
        $prev = count($data) > 1 ? $data[count($data) - 2] : null;
        $c = self::card('sales_trend', "Sales trend — last $months months",
            ($best && $best['total'] > 0 ? "Over the last $months months the best month was {$best['label']} at " . self::inr($best['total']) : "No sales in the last $months months")
            . '; this month so far ' . self::inr((float)$last['total']) . ($prev ? ' against ' . self::inr((float)$prev['total']) . ' last month' : '') . '.');
        $c['figures'] = ['Months' => $months, 'Total sales' => round(array_sum(array_column($data, 'total')), 2), 'Counter (POS)' => round(array_sum(array_column($data, 'pos')), 2), 'Orders' => round(array_sum(array_column($data, 'orders')), 2)];
        $c['formats'] = ['Months' => 'count', 'Total sales' => 'money', 'Counter (POS)' => 'money', 'Orders' => 'money'];
        $c['columns'] = [self::col('label', 'Month'), self::col('pos', 'Counter', 'money'), self::col('orders', 'Orders', 'money'), self::col('total', 'Total', 'money')];
        $c['rows'] = array_reverse($data);
        $c['chart'] = ['type' => 'line', 'title' => 'Sales each month', 'format' => 'money', 'data' => $data,
                       'series' => [['key' => 'total', 'label' => 'Total'], ['key' => 'pos', 'label' => 'Counter'], ['key' => 'orders', 'label' => 'Orders']]];
        $c['open'] = '/reports';
        return $c;
    }

    private static function top_items(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a);
        $byQty = ($a['by'] ?? '') === 'qty';
        $q = self::term($a);
        $qSql = $q !== '' ? ' AND (it.name LIKE ? OR v.variant_sku LIKE ?)' : '';
        $qBind = $q !== '' ? ["%$q%", "%$q%"] : [];
        $p = [$from . ' 00:00:00', $to . ' 23:59:59', ...$qBind];
        $pos = self::rows("SELECT it.id, it.name, it.uom, SUM(l.qty - l.returned_qty) qty, SUM(l.line_total) val
                             FROM pos_bill_lines l JOIN pos_bills b ON b.id = l.bill_id JOIN item_variants v ON v.id = l.variant_id JOIN items it ON it.id = v.item_id
                            WHERE b.status <> 'void' AND b.billed_at BETWEEN ? AND ?$qSql" . Scope::sql($u, 'b.location_id', $p) . ' GROUP BY it.id, it.name, it.uom', $p);
        $p = [$from, $to, ...$qBind];
        $ord = self::rows("SELECT it.id, it.name, it.uom, SUM(dl.qty) qty, SUM(dl.qty * sl.rate * (1 - sl.discount_pct / 100)) val
                             FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                             JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                            WHERE d.status <> 'cancelled' AND d.dispatch_date BETWEEN ? AND ?$qSql" . Scope::sql($u, 'd.location_id', $p) . ' GROUP BY it.id, it.name, it.uom', $p);
        $items = [];
        foreach (array_merge($pos, $ord) as $r) {
            $k = (int)$r['id'];
            $items[$k] ??= ['item' => $r['name'], 'unit' => $r['uom'], 'qty' => 0.0, 'value' => 0.0];
            $items[$k]['qty'] += (float)$r['qty'];
            $items[$k]['value'] += (float)$r['val'];
        }
        $items = array_values(array_filter($items, fn($i) => $i['qty'] > 0 || $i['value'] > 0));
        // Quantities are only compared inside one unit; by value everything is rupees.
        usort($items, fn($x, $y) => $byQty ? ($x['unit'] <=> $y['unit'] ?: $y['qty'] <=> $x['qty']) : $y['value'] <=> $x['value']);
        $n = self::limit($a);
        if ($byQty) {
            $keep = [];
            $count = [];
            foreach ($items as $i) { if (($count[$i['unit']] = ($count[$i['unit']] ?? 0) + 1) <= $n) $keep[] = $i; }
            $items = $keep;
        } else {
            $items = array_slice($items, 0, $n);
        }
        foreach ($items as &$i) { $i['qty'] = round($i['qty'], 3); $i['value'] = round($i['value'], 2); }
        unset($i);
        $units = [];
        foreach ($items as $i) $units[$i['unit']] = ($units[$i['unit']] ?? 0) + $i['qty'];
        $title = 'Top items ' . ($byQty ? 'by quantity' : 'by value') . " — $label";
        $first = $items[0] ?? null;
        $c = self::card('top_items', $title, $first
            ? "{$first['item']} sold the most " . self::on($label) . ' (' . ($byQty ? self::qty($first['qty'], $first['unit']) : self::inr($first['value'])) . ').'
            : 'Nothing sold ' . self::on($label) . ($q !== '' ? " matching \"$q\"" : '') . '.');
        $c['figures'] = ['Items listed' => count($items)];
        $c['formats'] = ['Items listed' => 'count'];
        foreach (['pc' => 'Pieces sold', 'set' => 'Sets sold', 'm' => 'Metres sold'] as $u2 => $lab) {
            if (isset($units[$u2])) { $c['figures'][$lab] = round($units[$u2], 3); $c['formats'][$lab] = $u2 === 'm' ? 'metres' : ($u2 === 'set' ? 'sets' : 'pieces'); }
        }
        $c['columns'] = [self::col('item', 'Item'), self::col('qty', 'Quantity', 'qty'), self::col('value', 'Value', 'money')];
        $c['rows'] = $items;
        $c['chart'] = ['type' => 'bars', 'title' => $title, 'format' => $byQty ? 'number' : 'money',
                       'data' => array_map(fn($i) => ['label' => $i['item'] . ($byQty ? ' (' . self::unitName($i['unit']) . ')' : ''), 'value' => $byQty ? $i['qty'] : $i['value']], $items)];
        $c['open'] = '/reports';
        return $c;
    }

    private static function top_schools(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a);
        $p = [$from . ' 00:00:00', $to . ' 23:59:59'];
        $by = [];
        foreach (self::rows("SELECT b.school_id id, SUM(b.net_amount) v, COUNT(*) n FROM pos_bills b WHERE b.school_id IS NOT NULL AND b.status <> 'void' AND b.billed_at BETWEEN ? AND ?"
                            . Scope::sql($u, 'b.location_id', $p) . ' GROUP BY b.school_id', $p) as $r) {
            $by[(int)$r['id']]['counter'] = round((float)$r['v'], 2);
        }
        $p = [$from, $to];
        foreach (self::rows("SELECT so.school_id id, SUM(i.total) v FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                              WHERE so.school_id IS NOT NULL AND i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?"
                            . Scope::sql($u, 'i.location_id', $p) . ' GROUP BY so.school_id', $p) as $r) {
            $by[(int)$r['id']]['orders'] = round((float)$r['v'], 2);
        }
        $names = $by ? array_column(self::rows('SELECT id, name FROM schools WHERE id IN (' . self::ph(array_keys($by)) . ')', array_keys($by)), 'name', 'id') : [];
        $rows = [];
        foreach ($by as $id => $v) $rows[] = ['school' => $names[$id] ?? "School $id", 'counter' => $v['counter'] ?? 0.0, 'orders' => $v['orders'] ?? 0.0, 'total' => round(($v['counter'] ?? 0) + ($v['orders'] ?? 0), 2)];
        usort($rows, fn($x, $y) => $y['total'] <=> $x['total']);
        $all = array_sum(array_column($rows, 'total'));
        $rows = array_slice($rows, 0, self::limit($a));
        $c = self::card('top_schools', "Top schools — $label", $rows
            ? "{$rows[0]['school']} bought the most " . self::on($label) . ' (' . self::inr($rows[0]['total']) . ($all > 0 ? ', ' . round($rows[0]['total'] / $all * 100, 1) . '% of school sales' : '') . ')' . (count($rows) > 1 ? ", then {$rows[1]['school']}" : '') . '.'
            : 'No school sales ' . self::on($label) . '.');
        $c['figures'] = ['Schools with sales' => count($by), 'School sales in the period' => round($all, 2)];
        $c['formats'] = ['Schools with sales' => 'count', 'School sales in the period' => 'money'];
        $c['columns'] = [self::col('school', 'School'), self::col('counter', 'Counter', 'money'), self::col('orders', 'Orders', 'money'), self::col('total', 'Total', 'money')];
        $c['rows'] = $rows;
        $c['chart'] = ['type' => 'bars', 'title' => "Top schools by sales — $label", 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['school'], 'value' => $r['total']], $rows)];
        $c['open'] = '/schools';
        return $c;
    }

    private static function stock_alerts(?array $u, array $a): array
    {
        $pcs = Settings::num('default_low_stock_pcs', 20);
        $mt = Settings::num('default_low_stock_m', 100);
        $q = self::term($a);
        $p = [];
        $qSql = '';
        if ($q !== '') { $qSql = ' AND (i.name LIKE ? OR v.variant_sku LIKE ?)'; array_push($p, "%$q%", "%$q%"); }
        $low = self::rows(
            "SELECT l.name location, " . Stock::LABEL_SQL . " AS label, i.uom, SUM(b.on_hand) - SUM(b.reserved) available,
                    MAX(COALESCE(rr.min_qty, IF(i.uom = 'm', $mt, $pcs))) min_qty
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
               LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
              WHERE l.type IN ('warehouse','shop','stall') AND l.is_active = 1 AND i.is_active = 1 AND i.stock_tracked = 1$qSql" . Scope::sql($u, 'b.location_id', $p) . '
              GROUP BY b.location_id, b.variant_id HAVING available <= min_qty ORDER BY available / NULLIF(min_qty, 0), l.name LIMIT 300', $p);
        $perLoc = [];
        foreach ($low as $r) $perLoc[$r['location']] = ($perLoc[$r['location']] ?? 0) + 1;
        arsort($perLoc);

        // Fast movers: sold per day over the sales-speed window, and how many days the stock covers.
        $days = max(1, (int)Settings::num('velocity_days', 14));
        $p2 = [$days];
        $qSql2 = '';
        if ($q !== '') { $qSql2 = ' AND (i.name LIKE ? OR v.variant_sku LIKE ?)'; array_push($p2, "%$q%", "%$q%"); }
        $fast = self::rows(
            "SELECT l.name location, " . Stock::LABEL_SQL . " AS label, i.uom, -SUM(m.qty) sold,
                    (SELECT COALESCE(SUM(b.on_hand - b.reserved), 0) FROM stock_balances b WHERE b.variant_id = m.variant_id AND b.location_id = m.location_id) available
               FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = m.location_id
              WHERE m.movement_type IN ('pos_sale','dispatch') AND m.bucket = 'on_hand' AND m.moved_at >= NOW() - INTERVAL ? DAY$qSql2" . Scope::sql($u, 'm.location_id', $p2) . '
              GROUP BY m.variant_id, m.location_id HAVING sold > 0 ORDER BY sold DESC LIMIT 60', $p2);
        $movers = [];
        foreach ($fast as $r) {
            $perDay = (float)$r['sold'] / $days;
            $avail = max(0.0, (float)$r['available']);
            $movers[] = ['item' => $r['label'], 'location' => $r['location'], 'unit' => $r['uom'], 'available' => round($avail, 3), 'per_day' => round($perDay, 2), 'days_cover' => round($avail / $perDay, 1)];
        }
        usort($movers, fn($x, $y) => $x['days_cover'] <=> $y['days_cover']);
        $movers = array_slice($movers, 0, 8);

        $n = self::limit($a, 12);
        $rows = array_map(fn($r) => ['item' => $r['label'], 'location' => $r['location'], 'unit' => $r['uom'], 'available' => round((float)$r['available'], 3), 'minimum' => round((float)$r['min_qty'], 3)], array_slice($low, 0, $n));
        $c = self::card('stock_alerts', 'Low stock and fast movers',
            ($low ? count($low) . ' item' . (count($low) === 1 ? ' is' : 's are') . ' at or below the minimum (' . implode(', ', array_map(fn($k, $v) => "$k $v", array_slice(array_keys($perLoc), 0, 3), array_slice(array_values($perLoc), 0, 3))) . '); '
                    . $rows[0]['item'] . ' at ' . $rows[0]['location'] . ' is the shortest (' . self::qty($rows[0]['available'], $rows[0]['unit']) . ').'
                  : 'Everything with a minimum is above it.')
            . ($movers && $movers[0]['days_cover'] <= 14
                ? " Fastest to run out: {$movers[0]['item']} at {$movers[0]['location']}, " . ($movers[0]['days_cover'] <= 0 ? 'already out of stock.' : "about {$movers[0]['days_cover']} days of cover.") : ''));
        $c['figures'] = ['Items at or below minimum' => count($low), 'Locations affected' => count($perLoc)];
        $c['formats'] = ['Items at or below minimum' => 'count', 'Locations affected' => 'count'];
        $c['columns'] = [self::col('item', 'Item'), self::col('location', 'Location'), self::col('available', 'Available', 'qty'), self::col('minimum', 'Minimum', 'qty')];
        $c['rows'] = $rows;
        if ($movers) {
            $c['extra'] = [['title' => "Fast movers — sold per day over the last $days days", 'columns' => [self::col('item', 'Item'), self::col('location', 'Location'), self::col('available', 'In stock', 'qty'),
                            self::col('per_day', 'Sold per day', 'qty'), self::col('days_cover', 'Days of cover', 'days')], 'rows' => $movers]];
        }
        $c['chart'] = ['type' => 'bars', 'title' => 'Locations with items at or below minimum', 'format' => 'number', 'data' => array_map(fn($k, $v) => ['label' => $k, 'value' => $v], array_keys($perLoc), array_values($perLoc))];
        $c['open'] = '/inventory/replenishment';
        return $c;
    }

    private static function fabric_position(?array $u, array $a): array
    {
        $q = self::term($a);
        $p = [];
        $qSql = '';
        if ($q !== '') { $qSql = ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR i.colour LIKE ?)'; array_push($p, "%$q%", "%$q%", "%$q%"); }
        $stock = self::rows(
            "SELECT v.id vid, " . Stock::LABEL_SQL . " AS label, l.id lid, l.name location, l.type ltype, SUM(b.on_hand) m
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id AND i.item_type = 'fabric' JOIN locations l ON l.id = b.location_id
              WHERE b.on_hand <> 0$qSql" . Scope::sql($u, 'b.location_id', $p) . ' GROUP BY v.id, l.id, label, l.name, l.type', $p);
        $rolls = [];
        if (self::has('fabric_rolls')) {
            $p2 = [];
            foreach (self::rows("SELECT r.variant_id vid, b.location_id lid, COUNT(*) n FROM fabric_rolls r JOIN stock_balances b ON b.variant_id = r.variant_id AND b.lot_no = r.lot_no AND b.on_hand > 0
                                  WHERE r.status = 'in_stock'" . Scope::sql($u, 'b.location_id', $p2) . ' GROUP BY r.variant_id, b.location_id', $p2) as $r) {
                $rolls[(int)$r['vid']][(int)$r['lid']] = (int)$r['n'];
            }
        }
        $fab = [];
        $atUnits = 0.0;
        $atOther = 0.0;
        foreach ($stock as $r) {
            $id = (int)$r['vid'];
            $fab[$id] ??= ['fabric' => $r['label'], 'metres' => 0.0, 'rolls' => 0, 'where' => []];
            $fab[$id]['metres'] += (float)$r['m'];
            $fab[$id]['rolls'] += $rolls[$id][(int)$r['lid']] ?? 0;
            $fab[$id]['where'][] = $r['location'] . ' ' . self::qty((float)$r['m'], 'm');
            if ($r['ltype'] === 'unit') $atUnits += (float)$r['m']; else $atOther += (float)$r['m'];
        }
        $list = array_values($fab);
        usort($list, fn($x, $y) => $y['metres'] <=> $x['metres']);
        $totalM = array_sum(array_column($list, 'metres'));
        $totalRolls = array_sum(array_column($list, 'rolls'));
        $rows = array_map(fn($f) => ['fabric' => $f['fabric'], 'metres' => round($f['metres'], 3), 'rolls' => $f['rolls'], 'where' => implode(' · ', array_slice($f['where'], 0, 4)) . (count($f['where']) > 4 ? ' …' : '')], array_slice($list, 0, self::limit($a, 15)));
        $c = self::card('fabric_position', 'Fabric position', $list
            ? count($list) . ' fabric' . (count($list) === 1 ? '' : 's') . ' hold ' . self::qty($totalM, 'm') . ' in all' . ($totalRolls ? " ($totalRolls rolls)" : '') . ' — ' . self::qty($atOther, 'm') . ' at the warehouse, shops and stalls and '
              . self::qty($atUnits, 'm') . ' at units; most is ' . $list[0]['fabric'] . ' (' . self::qty($list[0]['metres'], 'm') . ').'
            : 'No fabric stock found' . ($q !== '' ? " matching \"$q\"" : '') . '.');
        $c['figures'] = ['Fabrics' => count($list), 'Fabric on hand' => round($totalM, 3), 'At warehouse, shops and stalls' => round($atOther, 3), 'At units' => round($atUnits, 3)];
        $c['formats'] = ['Fabrics' => 'count', 'Fabric on hand' => 'metres', 'At warehouse, shops and stalls' => 'metres', 'At units' => 'metres'];
        if (self::has('fabric_rolls')) { $c['figures']['Rolls in stock'] = $totalRolls; $c['formats']['Rolls in stock'] = 'count'; }
        $c['columns'] = [self::col('fabric', 'Fabric'), self::col('metres', 'Metres', 'metres'), self::col('rolls', 'Rolls', 'count'), self::col('where', 'Where')];
        $c['rows'] = $rows;
        $c['chart'] = ['type' => 'bars', 'title' => 'Fabric on hand (metres)', 'format' => 'metres', 'data' => array_map(fn($r) => ['label' => $r['fabric'], 'value' => $r['metres']], $rows)];
        $c['open'] = '/inventory/rolls';
        return $c;
    }

    private static function cutting_summary(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a);
        if (!self::has('cut_orders')) return self::card('cutting_summary', "Cutting — $label", 'Cutting has not been used yet.');
        $p = [$from, $to];
        $sc = Scope::sql($u, 'c.location_id', $p);
        $bySchool = self::rows("SELECT COALESCE(s.name, 'No school (stock)') name, COUNT(*) cuts, SUM(c.pieces_sets) sets, SUM(c.metres_before) mb, SUM(c.metres_wastage) mw
                                  FROM cut_orders c LEFT JOIN schools s ON s.id = c.school_id WHERE c.status = 'posted' AND c.cut_date BETWEEN ? AND ?$sc GROUP BY c.school_id, s.name ORDER BY mb DESC", $p);
        $p = [$from, $to];
        $sc = Scope::sql($u, 'c.location_id', $p);
        $byFabric = self::rows("SELECT " . Stock::LABEL_SQL . " AS name, SUM(c.pieces_sets) sets, SUM(c.metres_before) mb, SUM(c.metres_wastage) mw
                                  FROM cut_orders c JOIN item_variants v ON v.id = c.fabric_variant_id JOIN items i ON i.id = v.item_id
                                 WHERE c.status = 'posted' AND c.cut_date BETWEEN ? AND ?$sc GROUP BY c.fabric_variant_id, name ORDER BY mb DESC", $p);
        $sets = array_sum(array_map(fn($r) => (float)$r['sets'], $bySchool));
        $mb = array_sum(array_map(fn($r) => (float)$r['mb'], $bySchool));
        $mw = array_sum(array_map(fn($r) => (float)$r['mw'], $bySchool));
        $cuts = (int)array_sum(array_column($bySchool, 'cuts'));
        $wp = fn($w, $b) => $b > 0 ? round($w / $b * 100, 2) : null;
        $fmtRow = fn($r) => ['name' => $r['name'], 'sets' => round((float)$r['sets'], 3), 'fabric' => round((float)$r['mb'], 3), 'wastage' => round((float)$r['mw'], 3), 'wastage_pct' => $wp((float)$r['mw'], (float)$r['mb'])];
        $schoolRows = array_map($fmtRow, $bySchool);
        $fabricRows = array_map($fmtRow, $byFabric);
        $worst = $schoolRows;
        usort($worst, fn($x, $y) => ($y['wastage_pct'] ?? 0) <=> ($x['wastage_pct'] ?? 0));
        $c = self::card('cutting_summary', "Cutting — $label", $cuts
            ? "$cuts cut order" . ($cuts === 1 ? '' : 's') . ' ' . self::on($label) . ': ' . self::qty($sets, 'set') . ' cut from ' . self::qty($mb, 'm') . ' of fabric, waste ' . self::qty($mw, 'm') . ' (' . $wp($mw, $mb) . '%)'
              . ($worst && ($worst[0]['wastage_pct'] ?? 0) > 0 && count($worst) > 1 ? "; highest waste at {$worst[0]['name']} ({$worst[0]['wastage_pct']}%)" : '') . '.'
            : 'No cutting recorded ' . self::on($label) . '.');
        $c['figures'] = ['Cut orders' => $cuts, 'Sets cut' => round($sets, 3), 'Fabric used' => round($mb, 3), 'Waste' => round($mw, 3)];
        $c['formats'] = ['Cut orders' => 'count', 'Sets cut' => 'sets', 'Fabric used' => 'metres', 'Waste' => 'metres'];
        if ($wp($mw, $mb) !== null) { $c['figures']['Waste %'] = $wp($mw, $mb); $c['formats']['Waste %'] = 'percent'; }
        $cols = [self::col('name', 'Name'), self::col('sets', 'Sets cut', 'sets'), self::col('fabric', 'Fabric used', 'metres'), self::col('wastage', 'Waste', 'metres'), self::col('wastage_pct', 'Waste %', 'percent')];
        $c['columns'] = $cols;
        $c['rows'] = array_slice($schoolRows, 0, 15);
        if ($fabricRows) $c['extra'] = [['title' => 'By fabric', 'columns' => $cols, 'rows' => array_slice($fabricRows, 0, 15)]];
        $c['chart'] = ['type' => 'bars', 'title' => "Waste % by school — $label", 'format' => 'percent', 'data' => array_map(fn($r) => ['label' => $r['name'], 'value' => (float)($r['wastage_pct'] ?? 0)], array_slice($schoolRows, 0, 12))];
        $c['open'] = '/production/cutting';
        return $c;
    }

    private static function job_cards(?array $u, array $a): array
    {
        $stage = self::hasCol('work_orders', 'current_stage') ? 'w.current_stage' : 'NULL';
        $exp = self::hasCol('work_orders', 'expected_return_date') ? 'COALESCE(w.expected_return_date, w.due_date)' : 'w.due_date';
        $join = self::hasCol('work_orders', 'school_id') ? 'LEFT JOIN schools s ON s.id = w.school_id' : '';
        $sname = $join ? 's.name' : 'NULL';
        $p = [];
        $where = " WHERE w.status NOT IN ('completed','closed','cancelled')";
        if ($join && ($sch = self::term($a, 'school')) !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ?)'; array_push($p, "%$sch%", "%$sch%"); }
        $where .= Scope::sqlEither($u, 'w.unit_location_id', 'w.receipt_location_id', $p);
        $all = self::rows("SELECT w.id, w.wo_no, $sname school, ul.name unit, i.name style, COALESCE($stage, w.status) stage, w.planned_pcs, w.status, $exp expected,
                                  GREATEST(DATEDIFF(CURDATE(), $exp), 0) days_late,
                                  (SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = w.id) good
                             FROM work_orders w JOIN locations ul ON ul.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id $join
                           $where ORDER BY days_late DESC, expected LIMIT 300", $p);
        $late = array_values(array_filter($all, fn($r) => (int)$r['days_late'] > 0));
        $byUnit = [];
        $byStage = [];
        foreach ($all as $r) {
            $byUnit[$r['unit']] ??= ['unit' => $r['unit'], 'open' => 0, 'overdue' => 0, 'pieces_planned' => 0.0, 'pieces_back' => 0.0];
            $byUnit[$r['unit']]['open']++;
            $byUnit[$r['unit']]['pieces_planned'] += (float)$r['planned_pcs'];
            $byUnit[$r['unit']]['pieces_back'] += (float)$r['good'];
            if ((int)$r['days_late'] > 0) $byUnit[$r['unit']]['overdue']++;
            $st = ucfirst(str_replace('_', ' ', (string)$r['stage']));
            $byStage[$st] = ($byStage[$st] ?? 0) + 1;
        }
        $n = self::limit($a, 12);
        $rows = array_map(fn($r) => ['job_card' => $r['wo_no'], 'school' => $r['school'] ?? '—', 'unit' => $r['unit'], 'style' => $r['style'], 'stage' => ucfirst(str_replace('_', ' ', (string)$r['stage'])),
                                     'pieces' => round((float)$r['planned_pcs'], 3), 'expected' => $r['expected'], 'days_late' => (int)$r['days_late'], 'to' => '/production/work-orders?q=' . rawurlencode($r['wo_no'])],
                          array_slice($late ?: $all, 0, $n));
        $c = self::card('job_cards', 'Work cards in hand', $all
            ? count($all) . ' work card' . (count($all) === 1 ? ' is' : 's are') . ' open across ' . count($byUnit) . ' unit' . (count($byUnit) === 1 ? '' : 's') . '; ' . ($late
                ? count($late) . ' past the expected return date — the latest is ' . $late[0]['wo_no'] . ' at ' . $late[0]['unit'] . ' (' . (int)$late[0]['days_late'] . ' days late).'
                : 'none is past its expected return date.')
            : 'No open work cards' . (isset($sch) && $sch !== '' ? " for \"$sch\"" : '') . '.');
        $c['figures'] = ['Open work cards' => count($all), 'Overdue' => count($late), 'Units with work' => count($byUnit)];
        $c['formats'] = ['Open work cards' => 'count', 'Overdue' => 'count', 'Units with work' => 'count'];
        $c['columns'] = [self::col('job_card', 'Work card'), self::col('school', 'School'), self::col('unit', 'Unit'), self::col('style', 'Garment'), self::col('stage', 'Stage'),
                         self::col('pieces', 'Pieces', 'pieces'), self::col('expected', 'Expected back', 'date'), self::col('days_late', 'Days late', 'days')];
        $c['rows'] = $rows;
        if ($byUnit) {
            $c['extra'] = [['title' => 'By unit', 'columns' => [self::col('unit', 'Unit'), self::col('open', 'Open', 'count'), self::col('overdue', 'Overdue', 'count'), self::col('pieces_planned', 'Pieces planned', 'pieces'), self::col('pieces_back', 'Pieces back', 'pieces')],
                            'rows' => array_map(fn($r) => ['unit' => $r['unit'], 'open' => $r['open'], 'overdue' => $r['overdue'], 'pieces_planned' => round($r['pieces_planned'], 3), 'pieces_back' => round($r['pieces_back'], 3)], array_values($byUnit))]];
            $c['chart'] = ['type' => 'bars', 'title' => 'Open work cards by unit', 'format' => 'number', 'data' => array_map(fn($r) => ['label' => $r['unit'], 'value' => $r['open']], array_values($byUnit))];
            $c['chart2'] = ['type' => 'donut', 'title' => 'Open work cards by stage', 'format' => 'number', 'data' => array_map(fn($k, $v) => ['label' => $k, 'value' => $v], array_keys($byStage), array_values($byStage))];
        }
        $c['open'] = '/production/work-orders';
        return $c;
    }

    /** The school a question names: one row, or a list of candidates. */
    private static function findSchool(string $term): array
    {
        $term = trim($term);
        if ($term === '') return [];
        if (ctype_digit($term)) {
            $r = self::rows('SELECT id, code, name, party_id, season FROM schools WHERE id = ?', [(int)$term]);
            if ($r) return $r;
        }
        $rows = self::rows('SELECT id, code, name, party_id, season FROM schools WHERE is_active = 1 AND (name LIKE ? OR code LIKE ?) ORDER BY name LIMIT 8', ["%$term%", "%$term%"]);
        if (count($rows) > 1) {
            foreach ($rows as $r) if (strcasecmp($r['name'], $term) === 0 || strcasecmp($r['code'], $term) === 0) return [$r];
        }
        return $rows;
    }

    private static function school_status(?array $u, array $a): array
    {
        $term = self::term($a, 'school');
        $found = self::findSchool($term);
        if ($term === '' || count($found) !== 1) {
            if ($term === '') {
                $found = self::rows('SELECT id, code, name, party_id, season FROM schools WHERE is_active = 1 ORDER BY name LIMIT 20');
                $c = self::card('school_status', 'Which school?', $found ? 'Tell me the school — for example "' . $found[0]['name'] . '". Active schools: ' . implode(', ', array_column(array_slice($found, 0, 8), 'name')) . (count($found) > 8 ? ' …' : '') . '.' : 'No schools are set up yet.');
            } elseif (!$found) {
                $c = self::card('school_status', "No school matches \"$term\"", "I could not find a school called \"$term\". Check the spelling or open Schools & Sizes.");
            } else {
                $c = self::card('school_status', "Which school do you mean?", 'More than one school matches "' . $term . '": ' . implode(', ', array_column($found, 'name')) . '. Ask again with the full name.');
            }
            $c['columns'] = [self::col('school', 'School'), self::col('code', 'Code'), self::col('season', 'Season')];
            $c['rows'] = array_map(fn($r) => ['school' => $r['name'], 'code' => $r['code'], 'season' => $r['season']], $found);
            $c['open'] = '/schools/setup';
            return $c;
        }
        $s = $found[0];
        $sid = (int)$s['id'];
        $f = [];
        $fm = [];
        $rows = [];
        $parts = [];
        $add = function (string $section, string $what, mixed $v, string $format) use (&$f, &$fm, &$rows) {
            $f["$section: $what"] = $v;
            $fm["$section: $what"] = $format;
            $rows[] = ['section' => $section, 'what' => $what, 'value' => $v, 'format' => $format];
        };
        if (self::can($u, 'sales.view')) {
            $p = [$sid];
            $o = self::rows('SELECT so.status, COUNT(*) n, COALESCE(SUM(so.total),0) v FROM sales_orders so WHERE so.school_id = ?' . Scope::sql($u, 'so.fulfil_location_id', $p) . ' GROUP BY so.status', $p);
            $open = 0; $openV = 0.0; $all = 0;
            foreach ($o as $r) { $all += (int)$r['n']; if (in_array($r['status'], ['confirmed', 'to_produce', 'ready', 'part_dispatched'], true)) { $open += (int)$r['n']; $openV += (float)$r['v']; } }
            $add('Orders', 'Orders in all', $all, 'count');
            $add('Orders', 'Open orders', $open, 'count');
            if ($open) $add('Orders', 'Open order value', round($openV, 2), 'money');
            $parts[] = "$open open order" . ($open === 1 ? '' : 's') . " of $all";
            if (self::hasCol('dispatches', 'school_id')) {
                $p = [$sid];
                $d = self::rows("SELECT d.status, d.check_status, COUNT(*) n FROM dispatches d LEFT JOIN sales_orders so ON so.id = d.so_id WHERE COALESCE(d.school_id, so.school_id) = ? AND d.status <> 'cancelled'"
                                . Scope::sql($u, 'd.location_id', $p) . ' GROUP BY d.status, d.check_status', $p);
                $tot = 0; $transit = 0; $unchecked = 0; $short = 0;
                foreach ($d as $r) {
                    $tot += (int)$r['n'];
                    if ($r['status'] === 'in_transit' || $r['status'] === 'packed') $transit += (int)$r['n'];
                    if ($r['status'] === 'delivered' && $r['check_status'] === 'not_checked') $unchecked += (int)$r['n'];
                    if ($r['check_status'] === 'short') $short += (int)$r['n'];
                }
                $add('Deliveries', 'Deliveries', $tot, 'count');
                $add('Deliveries', 'Packed or on the way', $transit, 'count');
                $add('Deliveries', 'Delivered, not yet checked by the school', $unchecked, 'count');
                $add('Deliveries', 'Checked with a shortage', $short, 'count');
                $parts[] = "$tot deliver" . ($tot === 1 ? 'y' : 'ies') . ($unchecked ? " ($unchecked not yet checked by the school)" : '');
            }
        }
        if (self::can($u, 'production.view') && self::hasCol('work_orders', 'school_id')) {
            $stage = self::hasCol('work_orders', 'current_stage') ? 'w.current_stage' : 'NULL';
            $exp = self::hasCol('work_orders', 'expected_return_date') ? 'COALESCE(w.expected_return_date, w.due_date)' : 'w.due_date';
            $p = [$sid];
            $j = self::rows("SELECT COALESCE($stage, w.status) stage, COUNT(*) n, SUM($exp < CURDATE()) late FROM work_orders w WHERE w.school_id = ? AND w.status NOT IN ('completed','closed','cancelled')"
                            . Scope::sqlEither($u, 'w.unit_location_id', 'w.receipt_location_id', $p) . ' GROUP BY stage', $p);
            $n = 0; $late = 0;
            foreach ($j as $r) { $n += (int)$r['n']; $late += (int)$r['late']; $add('Work cards', 'In ' . str_replace('_', ' ', (string)$r['stage']), (int)$r['n'], 'count'); }
            $add('Work cards', 'Open work cards', $n, 'count');
            $add('Work cards', 'Overdue', $late, 'count');
            $parts[] = "$n open work card" . ($n === 1 ? '' : 's') . ($late ? " ($late overdue)" : '');
        }
        if (self::can($u, 'pos.use', 'sales.view', 'reports.view', 'stalls.manage')) {
            $p = [$sid];
            $r = self::rows("SELECT SUM(l.type = 'stall') stall_n, COALESCE(SUM(IF(l.type = 'stall', b.net_amount, 0)),0) stall_v, COALESCE(SUM(IF(l.type <> 'stall', b.net_amount, 0)),0) shop_v
                               FROM pos_bills b JOIN locations l ON l.id = b.location_id WHERE b.school_id = ? AND b.status <> 'void'" . Scope::sql($u, 'b.location_id', $p), $p)[0] ?? null;
            if ($r) {
                $add('Sales at the counter', 'Stall sales', round((float)$r['stall_v'], 2), 'money');
                $add('Sales at the counter', 'Shop sales for this school', round((float)$r['shop_v'], 2), 'money');
                $parts[] = 'stall sales ' . self::inr((float)$r['stall_v']);
            }
        }
        if (self::can($u, 'students.view', 'advances.collect', 'refunds.request', 'refunds.approve') && self::has('student_advances')) {
            $p = [$sid];
            $r = self::rows("SELECT COUNT(DISTINCT st.id) students, COALESCE(SUM(CASE sa.kind WHEN 'deposit' THEN sa.amount ELSE -sa.amount END),0) bal
                               FROM student_advances sa JOIN students st ON st.id = sa.student_id WHERE st.school_id = ?" . Scope::sql($u, 'sa.location_id', $p), $p)[0] ?? null;
            if ($r) {
                $add('Advances', 'Students with advances', (int)$r['students'], 'count');
                $add('Advances', 'Advance balance held', round((float)$r['bal'], 2), 'money');
                $parts[] = 'advances held ' . self::inr((float)$r['bal']);
            }
        }
        if (self::can($u, 'schools.view') && self::has('school_agreements')) {
            $ag = self::rows("SELECT agreement_no, start_date, end_date, expected_strength, buffer_pct FROM school_agreements WHERE school_id = ? AND status = 'active' AND end_date >= CURDATE() ORDER BY start_date LIMIT 1", [$sid])[0] ?? null;
            if ($ag) {
                $add('Agreement', 'Agreement runs until', date('j M Y', strtotime($ag['end_date'])), 'text');
                $add('Agreement', 'Expected students', (int)$ag['expected_strength'], 'count');
                $parts[] = "agreement {$ag['agreement_no']} runs until " . date('j M Y', strtotime($ag['end_date']));
            } else {
                $add('Agreement', 'Active agreement', 'None', 'text');
            }
        }
        if (self::can($u, 'accounts.view') && $s['party_id']) {
            $p = [(int)$s['party_id']];
            $owes = self::num("SELECT COALESCE(SUM(i.total - i.paid),0) FROM invoices i WHERE i.party_id = ? AND i.doc_type = 'sales' AND i.status IN ('unpaid','part_paid')" . Scope::sql($u, 'i.location_id', $p), $p);
            $add('Money', 'Owes us now', round($owes, 2), 'money');
            $parts[] = 'owes ' . self::inr($owes);
        }
        $c = self::card('school_status', $s['name'] . ' — status', $parts ? $s['name'] . ': ' . implode('; ', $parts) . '.' : 'No figures for this school are available to your login.');
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('section', 'Area'), self::col('what', 'Measure'), self::col('value', 'Value', 'auto')];
        $c['rows'] = $rows;
        $c['open'] = '/schools';
        $c['school'] = ['id' => $sid, 'name' => $s['name']];
        return $c;
    }

    private static function receivables(?array $u, array $a): array
    {
        $p = [];
        $sc = Scope::sql($u, 'i.location_id', $p);
        $rows = self::rows("SELECT pa.id, pa.name, SUM(i.total - i.paid) owes, COUNT(*) bills, MIN(i.invoice_date) oldest, SUM(IF(i.due_date IS NOT NULL AND i.due_date < CURDATE(), i.total - i.paid, 0)) overdue
                              FROM invoices i LEFT JOIN parties pa ON pa.id = i.party_id WHERE i.doc_type = 'sales' AND i.status IN ('unpaid','part_paid')$sc
                              GROUP BY pa.id, pa.name ORDER BY owes DESC LIMIT " . self::limit($a), $p);
        $p = [];
        $sc = Scope::sql($u, 'i.location_id', $p);
        $age = self::rows("SELECT CASE WHEN DATEDIFF(CURDATE(), i.invoice_date) <= 30 THEN '0–30 days' WHEN DATEDIFF(CURDATE(), i.invoice_date) <= 60 THEN '31–60 days'
                                       WHEN DATEDIFF(CURDATE(), i.invoice_date) <= 90 THEN '61–90 days' ELSE 'Over 90 days' END bucket, SUM(i.total - i.paid) v
                             FROM invoices i WHERE i.doc_type = 'sales' AND i.status IN ('unpaid','part_paid')$sc GROUP BY bucket", $p);
        $buckets = ['0–30 days' => 0.0, '31–60 days' => 0.0, '61–90 days' => 0.0, 'Over 90 days' => 0.0];
        foreach ($age as $r) $buckets[$r['bucket']] = round((float)$r['v'], 2);
        $total = array_sum($buckets);
        $overdue = array_sum(array_map(fn($r) => (float)$r['overdue'], $rows));
        $old = $buckets['61–90 days'] + $buckets['Over 90 days'];
        $c = self::card('receivables', 'Who owes us', $total > 0
            ? 'Customers owe ' . self::inr($total) . ' in all; ' . ($rows ? ($rows[0]['name'] ?? 'One customer') . ' owes the most (' . self::inr((float)$rows[0]['owes']) . ')' : '') . ($old > 0 ? '; ' . self::inr($old) . ' is more than 60 days old' : '') . '.'
            : 'No customer owes anything right now.');
        $c['figures'] = ['Owed in all' => round($total, 2)] + $buckets;
        $c['formats'] = ['Owed in all' => 'money'] + array_fill_keys(array_keys($buckets), 'money');
        $c['columns'] = [self::col('name', 'Customer'), self::col('owes', 'Owes', 'money'), self::col('bills', 'Invoices', 'count'), self::col('oldest_invoice', 'Oldest invoice', 'date')];
        $c['rows'] = array_map(fn($r) => ['name' => $r['name'] ?? '—', 'owes' => round((float)$r['owes'], 2), 'bills' => (int)$r['bills'], 'oldest_invoice' => $r['oldest']], $rows);
        $c['chart'] = ['type' => 'bars', 'title' => 'Biggest dues', 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['name'] ?? '—', 'value' => round((float)$r['owes'], 2)], $rows)];
        $c['chart2'] = ['type' => 'donut', 'title' => 'How old the dues are', 'format' => 'money', 'data' => array_map(fn($k, $v) => ['label' => $k, 'value' => $v], array_keys($buckets), array_values($buckets))];
        $c['open'] = '/accounts/payments';
        $c['overdue'] = round($overdue, 2);
        return $c;
    }

    private static function payables(?array $u, array $a): array
    {
        $rows = self::rows("SELECT p.name, SUM(b.total - b.paid) owe, COUNT(*) bills, MIN(b.bill_date) oldest, SUM(IF(b.due_date IS NOT NULL AND b.due_date < CURDATE(), b.total - b.paid, 0)) overdue
                              FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.status IN ('unpaid','part_paid') GROUP BY p.id, p.name ORDER BY owe DESC LIMIT " . self::limit($a));
        $total = self::num("SELECT COALESCE(SUM(total - paid),0) FROM supplier_bills WHERE status IN ('unpaid','part_paid')");
        $over = self::num("SELECT COALESCE(SUM(total - paid),0) FROM supplier_bills WHERE status IN ('unpaid','part_paid') AND due_date IS NOT NULL AND due_date < CURDATE()");
        $c = self::card('payables', 'What we owe suppliers', $total > 0
            ? 'We owe suppliers ' . self::inr($total) . ($rows ? "; the most to {$rows[0]['name']} (" . self::inr((float)$rows[0]['owe']) . ')' : '') . ($over > 0 ? '; ' . self::inr($over) . ' is past its due date' : '') . '.'
            : 'Nothing is owed to suppliers.');
        $c['figures'] = ['We owe in all' => round($total, 2), 'Past due date' => round($over, 2)];
        $c['formats'] = ['We owe in all' => 'money', 'Past due date' => 'money'];
        $c['columns'] = [self::col('supplier', 'Supplier'), self::col('we_owe', 'We owe', 'money'), self::col('bills', 'Bills', 'count'), self::col('oldest_bill', 'Oldest bill', 'date')];
        $c['rows'] = array_map(fn($r) => ['supplier' => $r['name'], 'we_owe' => round((float)$r['owe'], 2), 'bills' => (int)$r['bills'], 'oldest_bill' => $r['oldest']], $rows);
        $c['chart'] = ['type' => 'bars', 'title' => 'Suppliers we owe', 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['name'], 'value' => round((float)$r['owe'], 2)], $rows)];
        $c['open'] = '/accounts/payments';
        return $c;
    }

    private static function stall_performance(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a);
        $p = [];
        $stalls = self::rows("SELECT l.id, l.name, l.is_active FROM locations l WHERE l.type = 'stall'" . Scope::sql($u, 'l.id', $p) . ' ORDER BY l.is_active DESC, l.name', $p);
        if (!$stalls) return self::card('stall_performance', "School stalls — $label", 'There are no school stalls' . (self::restricted($u) ? ' at your locations' : ' yet') . '.');
        $ids = array_map(fn($s) => (int)$s['id'], $stalls);
        // The latest stall event of each stall (the school and the days it ran), when the Schools module is in use.
        $events = [];
        if (self::has('stall_events')) {
            foreach (self::rows('SELECT e.location_id id, e.event_no, e.status, e.open_date, e.close_date, s.name school FROM stall_events e JOIN schools s ON s.id = e.school_id
                                  WHERE e.location_id IN (' . self::ph($ids) . ') ORDER BY e.open_date, e.id', $ids) as $r) {
                $events[(int)$r['id']] = $r;
            }
        }
        $sales = [];
        foreach (self::rows("SELECT b.location_id id, COUNT(*) n, SUM(b.net_amount) v, SUM(b.cash_amount) cash, SUM(b.upi_amount) upi FROM pos_bills b
                              WHERE b.status <> 'void' AND b.billed_at BETWEEN ? AND ? AND b.location_id IN (" . self::ph($ids) . ') GROUP BY b.location_id', [$from . ' 00:00:00', $to . ' 23:59:59', ...$ids]) as $r) {
            $sales[(int)$r['id']] = $r;
        }
        $left = [];
        foreach (self::rows('SELECT b.location_id id, i.uom, SUM(b.on_hand) q FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
                              WHERE b.location_id IN (' . self::ph($ids) . ') AND b.on_hand > 0 GROUP BY b.location_id, i.uom', $ids) as $r) {
            $left[(int)$r['id']][$r['uom']] = (float)$r['q'];
        }
        // Sent in, sold and sent back, from the stock ledger over the stall's own days (else the period).
        $moved = [];
        foreach ($stalls as $s) {
            $id = (int)$s['id'];
            $e = $events[$id] ?? null;
            $f0 = $e ? $e['open_date'] : $from;
            $t0 = $e ? ($e['close_date'] ?: date('Y-m-d')) : $to;
            foreach (self::rows("SELECT m.movement_type t, i.uom, SUM(m.qty) q FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id
                                  WHERE m.location_id = ? AND m.bucket = 'on_hand' AND m.movement_type IN ('transfer_in','pos_sale','transfer_out') AND m.moved_at BETWEEN ? AND ?
                                  GROUP BY m.movement_type, i.uom", [$id, $f0 . ' 00:00:00', $t0 . ' 23:59:59']) as $r) {
                $moved[$id][$r['t']][$r['uom']] = abs((float)$r['q']);
            }
        }
        $rows = [];
        $totalV = 0.0;
        foreach ($stalls as $s) {
            $id = (int)$s['id'];
            $v = (float)($sales[$id]['v'] ?? 0);
            $totalV += $v;
            if ($v == 0.0 && !(int)$s['is_active'] && !isset($moved[$id])) continue;
            $e = $events[$id] ?? null;
            $pcs = fn(string $t) => round(($moved[$id][$t]['pc'] ?? 0) + ($moved[$id][$t]['set'] ?? 0), 3);
            $rows[] = ['stall' => $s['name'], 'school' => $e['school'] ?? '—', 'state' => $e ? ucfirst($e['status']) : ((int)$s['is_active'] ? 'Open' : 'Closed'),
                       'bills' => (int)($sales[$id]['n'] ?? 0), 'sales' => round($v, 2), 'cash' => round((float)($sales[$id]['cash'] ?? 0), 2), 'upi' => round((float)($sales[$id]['upi'] ?? 0), 2),
                       'sent' => $pcs('transfer_in'), 'sold' => $pcs('pos_sale'), 'returned' => $pcs('transfer_out'),
                       'pieces_left' => round(($left[$id]['pc'] ?? 0) + ($left[$id]['set'] ?? 0), 3), 'metres_left' => round($left[$id]['m'] ?? 0, 3)];
        }
        usort($rows, fn($x, $y) => $y['sales'] <=> $x['sales']);
        $c = self::card('stall_performance', "School stalls — $label", $rows
            ? count($rows) . ' stall' . (count($rows) === 1 ? '' : 's') . ' sold ' . self::inr($totalV) . ' ' . self::on($label) . ($rows[0]['sales'] > 0 ? "; the best was {$rows[0]['stall']} (" . self::inr($rows[0]['sales']) . ')' : '') . '.'
            : 'No stall activity ' . self::on($label) . '.');
        $c['figures'] = ['Stalls' => count($rows), 'Stall sales' => round($totalV, 2), 'Stalls open now' => count(array_filter($rows, fn($r) => in_array($r['state'], ['Open', 'Closing'], true)))];
        $c['formats'] = ['Stalls' => 'count', 'Stall sales' => 'money', 'Stalls open now' => 'count'];
        $c['columns'] = [self::col('stall', 'Stall'), self::col('school', 'School'), self::col('state', 'State'), self::col('sales', 'Sales', 'money'), self::col('sent', 'Sent (pcs)', 'pieces'),
                         self::col('sold', 'Sold (pcs)', 'pieces'), self::col('returned', 'Returned (pcs)', 'pieces'), self::col('pieces_left', 'Left (pcs)', 'pieces'), self::col('metres_left', 'Fabric left', 'metres')];
        $c['rows'] = $rows;
        $c['chart'] = ['type' => 'bars', 'title' => "Stall sales — $label", 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['stall'], 'value' => $r['sales']], array_slice($rows, 0, 12))];
        $c['open'] = '/schools/stalls';
        return $c;
    }

    private static function advances(?array $u, array $a): array
    {
        if (!self::has('student_advances') || !self::has('students')) return self::card('advances', 'Student advances', 'Student advances have not been used yet.');
        $p = [];
        $sch = self::term($a, 'school');
        $sSql = '';
        if ($sch !== '') { $sSql = ' AND (sc.name LIKE ? OR sc.code LIKE ?)'; array_push($p, "%$sch%", "%$sch%"); }
        $sc = Scope::sql($u, 'sa.location_id', $p);
        $t = self::rows("SELECT COALESCE(SUM(IF(sa.kind = 'deposit', sa.amount, 0)),0) dep, COALESCE(SUM(IF(sa.kind = 'applied', sa.amount, 0)),0) applied, COALESCE(SUM(IF(sa.kind = 'refund', sa.amount, 0)),0) refunded,
                                COUNT(DISTINCT sa.student_id) students
                           FROM student_advances sa JOIN students st ON st.id = sa.student_id LEFT JOIN schools sc ON sc.id = st.school_id WHERE 1 = 1$sSql$sc", $p)[0] ?? ['dep' => 0, 'applied' => 0, 'refunded' => 0, 'students' => 0];
        $p = [];
        if ($sch !== '') array_push($p, "%$sch%", "%$sch%");
        $sc = Scope::sql($u, 'sa.location_id', $p);
        $bal = self::rows("SELECT st.id, st.name, st.class_name, sc.name school, SUM(CASE sa.kind WHEN 'deposit' THEN sa.amount ELSE -sa.amount END) bal
                             FROM student_advances sa JOIN students st ON st.id = sa.student_id LEFT JOIN schools sc ON sc.id = st.school_id WHERE 1 = 1$sSql$sc
                            GROUP BY st.id, st.name, st.class_name, sc.name HAVING bal > 0 ORDER BY bal DESC LIMIT " . self::limit($a), $p);
        $held = (float)$t['dep'] - (float)$t['applied'] - (float)$t['refunded'];
        $pending = ['n' => 0, 'v' => 0.0];
        if (self::has('approval_requests')) {
            $p = [];
            $r = self::rows("SELECT COUNT(*) n, COALESCE(SUM(ar.amount),0) v FROM approval_requests ar WHERE ar.kind = 'advance_refund' AND ar.status = 'pending_approval'" . Scope::sql($u, 'ar.location_id', $p), $p)[0] ?? null;
            if ($r) $pending = ['n' => (int)$r['n'], 'v' => (float)$r['v']];
        }
        $c = self::card('advances', 'Student advances' . ($sch !== '' ? " — $sch" : ''),
            'Advances held: ' . self::inr($held) . ' (' . self::inr((float)$t['dep']) . ' deposited, ' . self::inr((float)$t['applied']) . ' used on bills, ' . self::inr((float)$t['refunded']) . ' refunded) across ' . (int)$t['students'] . ' student' . ((int)$t['students'] === 1 ? '' : 's')
            . ($pending['n'] ? "; {$pending['n']} refund" . ($pending['n'] === 1 ? '' : 's') . ' (' . self::inr($pending['v']) . ') waiting for approval' : '; no refund is waiting for approval') . '.');
        $c['figures'] = ['Advance balance held' => round($held, 2), 'Deposited' => round((float)$t['dep'], 2), 'Applied to bills' => round((float)$t['applied'], 2), 'Refunded' => round((float)$t['refunded'], 2),
                         'Students with advances' => (int)$t['students'], 'Refunds waiting for approval' => $pending['n'], 'Refund amount waiting' => round($pending['v'], 2)];
        $c['formats'] = ['Advance balance held' => 'money', 'Deposited' => 'money', 'Applied to bills' => 'money', 'Refunded' => 'money', 'Students with advances' => 'count', 'Refunds waiting for approval' => 'count', 'Refund amount waiting' => 'money'];
        $c['columns'] = [self::col('student', 'Student'), self::col('class', 'Class'), self::col('school', 'School'), self::col('balance', 'Balance', 'money')];
        $c['rows'] = array_map(fn($r) => ['student' => $r['name'], 'class' => $r['class_name'] ?? '—', 'school' => $r['school'], 'balance' => round((float)$r['bal'], 2)], $bal);
        $c['chart'] = ['type' => 'bars', 'title' => 'Biggest advance balances', 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['name'], 'value' => round((float)$r['bal'], 2)], $bal)];
        $c['open'] = '/sales/advances';
        return $c;
    }

    private static function team_activity(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a, 'this_month');
        $f = [];
        $fm = [];
        $rows = [];
        $parts = [];
        // Daily checklists: tasks ticked, and how the runs ended (done / verified / missed).
        if (self::can($u, 'checklists.manage', 'checklists.verify', 'staff.manage') && self::has('checklist_runs') && self::has('checklist_run_items')) {
            $p = [$from, $to];
            $r = self::rows('SELECT COUNT(*) total, COALESCE(SUM(ri.done), 0) done, COUNT(DISTINCT cr.id) runs FROM checklist_runs cr JOIN checklist_run_items ri ON ri.run_id = cr.id
                              JOIN staff s ON s.id = cr.staff_id WHERE cr.run_date BETWEEN ? AND ?' . Scope::sql($u, 's.location_id', $p), $p)[0] ?? null;
            if ($r && (int)$r['total'] > 0) {
                $pct = round((int)$r['done'] / (int)$r['total'] * 100, 1);
                $f['Checklist tasks done %'] = $pct; $fm['Checklist tasks done %'] = 'percent';
                $f['Checklist tasks'] = (int)$r['total']; $fm['Checklist tasks'] = 'count';
                $f['Checklist runs'] = (int)$r['runs']; $fm['Checklist runs'] = 'count';
                $parts[] = "$pct% of checklist tasks were done " . self::on($label) . " ({$r['done']} of {$r['total']})";
            }
            $st = ['pending' => 0, 'in_progress' => 0, 'done' => 0, 'verified' => 0, 'returned' => 0, 'missed' => 0];
            $p = [$from, $to];
            foreach (self::rows('SELECT cr.status, COUNT(*) n FROM checklist_runs cr JOIN staff s ON s.id = cr.staff_id WHERE cr.run_date BETWEEN ? AND ?'
                                . Scope::sql($u, 's.location_id', $p) . ' GROUP BY cr.status', $p) as $r2) $st[$r2['status']] = (int)$r2['n'];
            if (array_sum($st) > 0) {
                $f['Runs verified'] = $st['verified']; $fm['Runs verified'] = 'count';
                $f['Runs done, waiting for a supervisor'] = $st['done']; $fm['Runs done, waiting for a supervisor'] = 'count';
                $f['Runs missed'] = $st['missed']; $fm['Runs missed'] = 'count';
                foreach ($st as $k => $n) $rows[] = ['area' => 'Checklist runs', 'what' => ucfirst(str_replace('_', ' ', $k)), 'count' => $n];
                if ($st['missed'] > 0) $parts[] = $st['missed'] . ' checklist run' . ($st['missed'] === 1 ? ' was' : 's were') . ' missed';
                if ($st['done'] > 0) $parts[] = $st['done'] . ' wait' . ($st['done'] === 1 ? 's' : '') . ' for a supervisor to verify';
            }
        }
        // Field marketing: kilometres, client visits, leads and quotations.
        if (self::can($u, 'leads.view')) {
            if (self::has('field_trips')) {
                $p = [$from, $to];
                $r = self::rows('SELECT COUNT(*) n, COALESCE(SUM(ft.total_km), 0) km FROM field_trips ft JOIN staff s ON s.id = ft.staff_id WHERE ft.trip_date BETWEEN ? AND ?'
                                . Scope::sql($u, 's.location_id', $p), $p)[0] ?? null;
                if ($r && (int)$r['n'] > 0) {
                    $f['Field trips'] = (int)$r['n']; $fm['Field trips'] = 'count';
                    $f['Kilometres travelled'] = round((float)$r['km'], 1); $fm['Kilometres travelled'] = 'km';
                    $parts[] = "{$r['n']} field trip" . ((int)$r['n'] === 1 ? '' : 's') . ' covering ' . round((float)$r['km'], 1) . ' km';
                }
            }
            if (self::has('field_visits')) {
                $p = [$from, $to];
                $n = (int)self::num('SELECT COUNT(*) FROM field_visits fv JOIN staff s ON s.id = fv.staff_id WHERE DATE(fv.visited_at) BETWEEN ? AND ?'
                                    . Scope::sql($u, 's.location_id', $p), $p);
                if ($n > 0) { $f['Client visits'] = $n; $fm['Client visits'] = 'count'; $parts[] = "$n client visit" . ($n === 1 ? '' : 's'); }
            }
            if (self::has('leads')) {
                $open = 0;
                $p = [];
                foreach (self::rows('SELECT l.stage, COUNT(*) n FROM leads l WHERE 1 = 1' . Scope::sql($u, 'l.location_id', $p) . ' GROUP BY l.stage ORDER BY n DESC', $p) as $r) {
                    $rows[] = ['area' => 'Leads', 'what' => ucfirst((string)$r['stage']), 'count' => (int)$r['n']];
                    if (!in_array($r['stage'], ['won', 'lost'], true)) $open += (int)$r['n'];
                }
                $f['Open leads'] = $open; $fm['Open leads'] = 'count';
                $p = [];
                $due = (int)self::num("SELECT COUNT(*) FROM leads l WHERE l.stage NOT IN ('won','lost') AND l.next_followup IS NOT NULL AND l.next_followup <= CURDATE()" . Scope::sql($u, 'l.location_id', $p), $p);
                if ($due > 0) { $f['Leads to follow up today or earlier'] = $due; $fm['Leads to follow up today or earlier'] = 'count'; }
                $parts[] = "$open open lead" . ($open === 1 ? '' : 's') . ($due ? " ($due to follow up now)" : '');
            }
            if (self::has('quotations')) {
                $p = [];
                $q = self::rows("SELECT q.status, COUNT(*) n, COALESCE(SUM(q.total), 0) v FROM quotations q LEFT JOIN leads l ON l.id = q.lead_id WHERE q.status IN ('sent','won')"
                                . Scope::sql($u, 'l.location_id', $p) . ' GROUP BY q.status', $p);
                foreach ($q as $r) {
                    $k = $r['status'] === 'sent' ? 'Quotations sent, waiting' : 'Quotations won';
                    $f[$k] = (int)$r['n']; $fm[$k] = 'count';
                    $rows[] = ['area' => 'Quotations', 'what' => $k, 'count' => (int)$r['n']];
                }
                if (isset($f['Quotations sent, waiting'])) $parts[] = $f['Quotations sent, waiting'] . ' quotation' . ($f['Quotations sent, waiting'] === 1 ? '' : 's') . ' waiting for an answer';
            }
        }
        $c = self::card('team_activity', "Team activity — $label", $parts
            ? ucfirst(implode('; ', $parts)) . '.'
            : 'No team activity has been recorded ' . self::on($label) . ' (the checklists and field screens may not be in use yet).');
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('area', 'Area'), self::col('what', 'What'), self::col('count', 'Count', 'count')];
        $c['rows'] = $rows;
        $c['open'] = '/teams/checklists';
        return $c;
    }

    // ─── Outreach, people, money and buying (read-only, scoped like every other tool) ───

    private static function crm_outreach(?array $u, array $a): array
    {
        $limit = self::limit($a, 8);
        $f = []; $fm = []; $rows = []; $parts = [];
        if (self::can($u, 'leads.view') && self::has('lead_opportunities')) {
            $p = [];
            $opp = self::rows("SELECT o.stage, COUNT(*) n, COALESCE(SUM(o.expected_value), 0) v FROM lead_opportunities o WHERE o.closed_at IS NULL"
                              . Scope::sql($u, 'o.location_id', $p) . ' GROUP BY o.stage ORDER BY n DESC', $p);
            $open = 0; $value = 0.0;
            foreach ($opp as $r) {
                $open += (int)$r['n']; $value += (float)$r['v'];
                $rows[] = ['area' => 'Season opportunities', 'what' => ucfirst(str_replace('_', ' ', (string)$r['stage'])), 'count' => (int)$r['n'], 'value' => round((float)$r['v'], 2)];
            }
            $f['Open season opportunities'] = $open; $fm['Open season opportunities'] = 'count';
            $f['Expected value of open opportunities'] = round($value, 2); $fm['Expected value of open opportunities'] = 'money';
            $pd = [];
            $due = (int)self::num("SELECT COUNT(*) FROM lead_opportunities o WHERE o.closed_at IS NULL AND o.next_action_date IS NOT NULL AND o.next_action_date <= CURDATE()" . Scope::sql($u, 'o.location_id', $pd), $pd);
            if ($due > 0) { $f['Opportunities with an action due'] = $due; $fm['Opportunities with an action due'] = 'count'; }
            $parts[] = "$open open season " . ($open === 1 ? 'opportunity' : 'opportunities') . ($value > 0 ? ' worth ' . self::inr($value) : '') . ($due ? " ($due with an action due)" : '');
        }
        if (self::can($u, 'samples.view') && self::has('sample_kits')) {
            $p = [];
            $kits = self::rows("SELECT k.status, COUNT(*) n, COALESCE(SUM(k.status = 'out' AND k.expected_return_date IS NOT NULL AND k.expected_return_date < CURDATE()), 0) late
                                  FROM sample_kits k WHERE k.status IN ('ready','out','returned')" . Scope::sql($u, 'k.location_id', $p) . ' GROUP BY k.status', $p);
            $by = []; $late = 0;
            foreach ($kits as $r) { $by[$r['status']] = (int)$r['n']; $late += (int)$r['late']; }
            if ($by) {
                $f['Sample kits out'] = $by['out'] ?? 0; $fm['Sample kits out'] = 'count';
                $f['Sample kits overdue'] = $late; $fm['Sample kits overdue'] = 'count';
                $f['Sample kits waiting to be checked in'] = $by['returned'] ?? 0; $fm['Sample kits waiting to be checked in'] = 'count';
                foreach (['ready' => 'Ready', 'out' => 'Out with a custodian', 'returned' => 'Returned, to check'] as $k => $label) if (isset($by[$k])) $rows[] = ['area' => 'Sample kits', 'what' => $label, 'count' => $by[$k], 'value' => null];
                $parts[] = ($by['out'] ?? 0) . ' sample kit' . (($by['out'] ?? 0) === 1 ? '' : 's') . ' out' . ($late ? " ($late overdue)" : '');
            }
        }
        if (self::can($u, 'campaigns.view') && self::has('campaigns')) {
            $camp = self::rows("SELECT status, COUNT(*) n, COALESCE(SUM(total_queued), 0) queued FROM campaigns WHERE status IN ('pending_approval','approved','sending','sent') GROUP BY status");
            foreach ($camp as $r) {
                $label = ['pending_approval' => 'Campaigns waiting for approval', 'approved' => 'Campaigns approved, not sent', 'sending' => 'Campaigns sending', 'sent' => 'Campaigns sent'][$r['status']];
                $f[$label] = (int)$r['n']; $fm[$label] = 'count';
                $rows[] = ['area' => 'Campaigns', 'what' => $label, 'count' => (int)$r['n'], 'value' => null];
            }
            if (isset($f['Campaigns waiting for approval'])) $parts[] = $f['Campaigns waiting for approval'] . ' campaign' . ($f['Campaigns waiting for approval'] === 1 ? '' : 's') . ' waiting for approval';
            if (self::hasCol('leads', 'marketing_opt_in')) {
                $p = [];
                $out = (int)self::num('SELECT COUNT(*) FROM leads l WHERE l.marketing_opt_in = 0' . Scope::sql($u, 'l.location_id', $p), $p);
                if ($out > 0) { $f['Leads without marketing consent'] = $out; $fm['Leads without marketing consent'] = 'count'; }
            }
        }
        $c = self::card('crm_outreach', 'Season outreach — opportunities, sample kits and campaigns',
            $parts ? ucfirst(implode('; ', $parts)) . '.' : 'No season opportunities, sample kits or campaigns have been recorded yet.');
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('area', 'Area'), self::col('what', 'What'), self::col('count', 'Count', 'count'), self::col('value', 'Expected value', 'money')];
        $c['rows'] = array_slice($rows, 0, max($limit, 12));
        $c['open'] = '/teams/leads';
        return $c;
    }

    private static function hr_attendance_leave(?array $u, array $a): array
    {
        $today = date('Y-m-d');
        $c = self::card('hr_attendance_leave', 'Attendance and leave — today', 'Attendance is not in use yet.');
        if (!self::has('attendance_records') || !self::has('staff')) return $c;
        $p = [$today];
        $by = []; $late = 0;
        foreach (self::rows('SELECT ar.status, COUNT(*) n, COALESCE(SUM(ar.late_minutes > 0), 0) late FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id
                              WHERE ar.work_date = ? AND s.is_active = 1' . Scope::sql($u, 's.location_id', $p) . ' GROUP BY ar.status', $p) as $r) {
            $by[$r['status']] = (int)$r['n']; $late += (int)$r['late'];
        }
        $p = [];
        $staff = (int)self::num('SELECT COUNT(*) FROM staff s WHERE s.is_active = 1' . Scope::sql($u, 's.location_id', $p), $p);
        $present = ($by['present'] ?? 0) + ($by['half_day'] ?? 0);
        $off = ($by['holiday'] ?? 0) + ($by['week_off'] ?? 0);
        $notMarked = max(0, $staff - array_sum($by));
        $c['figures'] = ['Staff on the roll' => $staff, 'Present today' => $present, 'Absent today' => $by['absent'] ?? 0, 'Late today' => $late,
                         'On leave today' => $by['on_leave'] ?? 0, 'Not marked yet today' => $notMarked];
        $c['formats'] = array_fill_keys(array_keys($c['figures']), 'count');
        $p = [$today];
        $absent = self::rows("SELECT s.name, ar.status FROM attendance_records ar JOIN staff s ON s.id = ar.staff_id WHERE ar.work_date = ? AND ar.status IN ('absent','on_leave') AND s.is_active = 1"
                             . Scope::sql($u, 's.location_id', $p) . ' ORDER BY ar.status, s.name LIMIT 15', $p);
        $c['rows'] = array_map(fn($r) => ['who' => $r['name'], 'status' => $r['status'] === 'absent' ? 'Absent' : 'On leave'], $absent);
        $c['columns'] = [self::col('who', 'Staff'), self::col('status', 'Today')];
        $pending = [];
        if (self::has('leave_requests') && self::can($u, 'leave.approve', 'attendance.manage', 'staff.manage', 'payroll.view')) {
            $p = [];
            $pending = self::rows("SELECT lr.req_no, s.name, lr.from_date, lr.to_date, lr.days FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE lr.status = 'pending_approval'"
                                  . Scope::sql($u, 's.location_id', $p) . ' ORDER BY lr.from_date LIMIT 15', $p);
            $n = (int)self::num("SELECT COUNT(*) FROM leave_requests lr JOIN staff s ON s.id = lr.staff_id WHERE lr.status = 'pending_approval'" . Scope::sql($u, 's.location_id', $p), $p);
            $c['figures']['Leave requests waiting'] = $n; $c['formats']['Leave requests waiting'] = 'count';
            if ($pending) $c['extra'] = [['title' => 'Leave requests waiting for a decision', 'columns' => [self::col('who', 'Staff'), self::col('from', 'From'), self::col('to', 'To'), self::col('days', 'Days', 'days')],
                'rows' => array_map(fn($r) => ['who' => $r['name'], 'from' => $r['from_date'], 'to' => $r['to_date'], 'days' => (float)$r['days']], $pending)]];
        }
        $names = array_column(array_filter($absent, fn($r) => $r['status'] === 'absent'), 'name');
        $c['summary'] = $staff === 0 ? 'No staff are on the roll yet.'
            : "$present of $staff present today" . (($by['absent'] ?? 0) ? ', ' . $by['absent'] . ' absent' . ($names ? ' (' . implode(', ', array_slice($names, 0, 5)) . ')' : '') : '')
              . (($by['on_leave'] ?? 0) ? ', ' . $by['on_leave'] . ' on leave' : '') . ($late ? ", $late late" : '') . ($notMarked ? ", $notMarked not marked yet" : '')
              . (isset($c['figures']['Leave requests waiting']) && $c['figures']['Leave requests waiting'] ? '; ' . $c['figures']['Leave requests waiting'] . ' leave request' . ($c['figures']['Leave requests waiting'] === 1 ? '' : 's') . ' waiting' : '') . '.';
        $c['open'] = '/teams/attendance';
        return $c;
    }

    private static function payroll_summary(?array $u, array $a): array
    {
        $limit = max(3, self::limit($a, 6));
        $c = self::card('payroll_summary', 'Payroll', 'Payroll has not been run yet.');
        if (!self::has('payroll_runs')) return $c;
        $runs = self::rows('SELECT run_no, month, status, staff_count, total_net FROM payroll_runs ORDER BY month DESC LIMIT ' . $limit);
        $f = []; $fm = []; $parts = [];
        if ($runs) {
            $last = $runs[0];
            $f['Latest run net pay'] = round((float)$last['total_net'], 2); $fm['Latest run net pay'] = 'money';
            $parts[] = 'Latest run ' . $last['run_no'] . ' for ' . $last['month'] . ' (' . str_replace('_', ' ', $last['status']) . ') pays ' . self::inr((float)$last['total_net']) . ' to ' . (int)$last['staff_count'] . ' staff';
        }
        $unpaid = self::rows("SELECT COUNT(*) n, COALESCE(SUM(total_net), 0) v FROM payroll_runs WHERE status IN ('draft','finalised')")[0] ?? ['n' => 0, 'v' => 0];
        $finalised = (float)(self::rows("SELECT COALESCE(SUM(total_net), 0) v FROM payroll_runs WHERE status = 'finalised'")[0]['v'] ?? 0);
        $f['Net pay finalised, not yet paid'] = round($finalised, 2); $fm['Net pay finalised, not yet paid'] = 'money';
        $f['Payroll runs not yet paid'] = (int)$unpaid['n']; $fm['Payroll runs not yet paid'] = 'count';
        if ($finalised > 0) $parts[] = self::inr($finalised) . ' of net pay is finalised and not yet paid';
        if (self::has('salary_advances')) {
            $adv = self::rows("SELECT COUNT(*) n, COALESCE(SUM(amount - recovered_amount), 0) v FROM salary_advances WHERE status = 'active'")[0] ?? ['n' => 0, 'v' => 0];
            $f['Salary advances still to recover'] = round((float)$adv['v'], 2); $fm['Salary advances still to recover'] = 'money';
            $f['Staff with an advance running'] = (int)$adv['n']; $fm['Staff with an advance running'] = 'count';
            if ((float)$adv['v'] > 0) $parts[] = self::inr((float)$adv['v']) . ' of salary advances is still to be recovered';
        }
        if (self::has('wo_stage_lines') && self::hasCol('wo_stage_lines', 'payroll_line_id')) {
            $w = self::rows('SELECT COALESCE(SUM(amount), 0) v, COUNT(*) n FROM wo_stage_lines WHERE payroll_line_id IS NULL AND amount > 0')[0] ?? ['v' => 0, 'n' => 0];
            $f['Stage wages not yet in payroll'] = round((float)$w['v'], 2); $fm['Stage wages not yet in payroll'] = 'money';
            if ((float)$w['v'] > 0) $parts[] = self::inr((float)$w['v']) . ' of stage wages is not in a payroll run yet';
        }
        $c['summary'] = $parts ? ucfirst(implode('; ', $parts)) . '.' : 'Payroll has not been run yet.';
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('run', 'Run'), self::col('month', 'Month'), self::col('status', 'Status'), self::col('staff', 'Staff', 'count'), self::col('net', 'Net pay', 'money')];
        $c['rows'] = array_map(fn($r) => ['run' => $r['run_no'], 'month' => $r['month'], 'status' => ucfirst(str_replace('_', ' ', (string)$r['status'])), 'staff' => (int)$r['staff_count'], 'net' => round((float)$r['total_net'], 2)], $runs);
        $c['open'] = '/teams/payroll';
        return $c;
    }

    private static function tasks_requests(?array $u, array $a): array
    {
        $limit = max(3, self::limit($a, 8));
        $c = self::card('tasks_requests', 'Tasks and work requests', 'Tasks and work requests are not in use yet.');
        if (!self::has('tasks')) return $c;
        $p = [];
        $sc = Scope::sql($u, 's.location_id', $p);
        $over = self::rows("SELECT t.task_no, t.title, t.due_date, s.name worker, DATEDIFF(CURDATE(), t.due_date) late FROM tasks t JOIN staff s ON s.id = t.worker_staff_id
                             WHERE t.status IN ('pending','in_progress','returned') AND t.due_date IS NOT NULL AND t.due_date < CURDATE()$sc ORDER BY t.due_date LIMIT $limit", $p);
        $overN = (int)self::num("SELECT COUNT(*) FROM tasks t JOIN staff s ON s.id = t.worker_staff_id WHERE t.status IN ('pending','in_progress','returned') AND t.due_date IS NOT NULL AND t.due_date < CURDATE()$sc", $p);
        $review = (int)self::num("SELECT COUNT(*) FROM tasks t JOIN staff s ON s.id = t.worker_staff_id WHERE t.status = 'reported_done'$sc", $p);
        $f = ['Overdue tasks' => $overN, 'Reported done, waiting for review' => $review];
        $parts = [];
        if ($overN > 0) $parts[] = "$overN task" . ($overN === 1 ? ' is' : 's are') . ' overdue';
        if ($review > 0) $parts[] = "$review " . ($review === 1 ? 'is' : 'are') . ' reported done and waiting for review';
        if (self::has('work_requests')) {
            $p = [];
            $sc2 = Scope::sql($u, 's.location_id', $p);
            $wr = self::rows("SELECT COUNT(*) n, COALESCE(SUM(w.escalated = 1), 0) esc FROM work_requests w LEFT JOIN staff s ON s.id = w.raised_by_staff_id WHERE w.status = 'pending'$sc2", $p)[0] ?? ['n' => 0, 'esc' => 0];
            $f['Work requests waiting'] = (int)$wr['n']; $f['Work requests escalated to the owner'] = (int)$wr['esc'];
            if ((int)$wr['n'] > 0) $parts[] = (int)$wr['n'] . ' work request' . ((int)$wr['n'] === 1 ? '' : 's') . ' waiting for a decision' . ((int)$wr['esc'] ? ' (' . (int)$wr['esc'] . ' escalated to the owner)' : '');
        }
        $c['summary'] = $parts ? ucfirst(implode('; ', $parts)) . '.' : 'No task is overdue and nothing is waiting for review or a decision.';
        $c['figures'] = $f;
        $c['formats'] = array_fill_keys(array_keys($f), 'count');
        $c['columns'] = [self::col('task', 'Task'), self::col('title', 'What'), self::col('worker', 'Worker'), self::col('due', 'Due'), self::col('late', 'Days late', 'count')];
        $c['rows'] = array_map(fn($r) => ['task' => $r['task_no'], 'title' => $r['title'], 'worker' => $r['worker'], 'due' => $r['due_date'], 'late' => (int)$r['late']], $over);
        $c['open'] = '/teams/tasks';
        return $c;
    }

    private static function expenses_cash(?array $u, array $a): array
    {
        [$from, $to, $label] = self::period($a, 'this_month');
        $limit = max(3, self::limit($a, 8));
        $c = self::card('expenses_cash', "Expenses and cash — $label", 'Expenses are not in use yet.');
        $f = []; $fm = []; $parts = []; $rows = [];
        if (self::can($u, 'accounts.view', 'expenses.approve') && self::has('expenses')) {
            $p = [$from, $to];
            $cat = self::rows("SELECT COALESCE(c.name, 'Other') name, COUNT(*) n, COALESCE(SUM(e.total), 0) v FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
                                WHERE e.status = 'posted' AND e.expense_date BETWEEN ? AND ?" . Scope::sql($u, 'e.location_id', $p) . ' GROUP BY c.id, c.name ORDER BY v DESC LIMIT ' . $limit, $p);
            $p = [$from, $to];
            $tot = self::rows("SELECT COUNT(*) n, COALESCE(SUM(e.total), 0) v FROM expenses e WHERE e.status = 'posted' AND e.expense_date BETWEEN ? AND ?" . Scope::sql($u, 'e.location_id', $p), $p)[0] ?? ['n' => 0, 'v' => 0];
            $f['Expenses posted'] = round((float)$tot['v'], 2); $fm['Expenses posted'] = 'money';
            $f['Expense entries'] = (int)$tot['n']; $fm['Expense entries'] = 'count';
            foreach ($cat as $r) $rows[] = ['what' => $r['name'], 'count' => (int)$r['n'], 'amount' => round((float)$r['v'], 2)];
            if ((int)$tot['n'] > 0) $parts[] = self::inr((float)$tot['v']) . ' of expenses posted ' . self::on($label) . ($cat ? ', the most on ' . $cat[0]['name'] . ' (' . self::inr((float)$cat[0]['v']) . ')' : '');
            $p = [];
            $wait = (int)self::num("SELECT COUNT(*) FROM expenses e WHERE e.status = 'pending_approval'" . Scope::sql($u, 'e.location_id', $p), $p);
            if ($wait > 0) { $f['Expenses waiting for approval'] = $wait; $fm['Expenses waiting for approval'] = 'count'; $parts[] = "$wait waiting for approval"; }
        }
        if (self::can($u, 'accounts.view') && !self::restricted($u) && self::has('money_accounts') && class_exists('MoneyBook')) {
            try {
                $bal = MoneyBook::balances(date('Y-m-d'));
                $cash = 0.0; $bank = 0.0;
                foreach (self::rows("SELECT id, type FROM money_accounts WHERE is_active = 1") as $acc) {
                    $v = (float)($bal[(int)$acc['id']] ?? 0);
                    if ($acc['type'] === 'cash') $cash += $v; else $bank += $v;
                }
                $f['Cash in hand'] = round($cash, 2); $fm['Cash in hand'] = 'money';
                $f['Bank, UPI and card balances'] = round($bank, 2); $fm['Bank, UPI and card balances'] = 'money';
                $parts[] = 'cash in hand ' . self::inr($cash) . ' and ' . self::inr($bank) . ' in bank, UPI and card accounts';
            } catch (Throwable $e) { error_log('[BusinessData] expenses_cash balances: ' . $e->getMessage()); }
            if (class_exists('GstReturns')) {
                try {
                    $g = GstReturns::gstr3b(date('Y-m'));
                    $net = (float)($g['tax_payable']['cash_total'] ?? 0);
                    $f['GST payable in cash this month'] = round($net, 2); $fm['GST payable in cash this month'] = 'money';
                    $parts[] = 'GST payable in cash this month ' . self::inr($net);
                } catch (Throwable $e) { error_log('[BusinessData] expenses_cash gst: ' . $e->getMessage()); }
            }
        }
        $c['summary'] = $parts ? ucfirst(implode('; ', $parts)) . '.' : 'No expenses have been posted ' . self::on($label) . '.';
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('what', 'Expense category'), self::col('count', 'Entries', 'count'), self::col('amount', 'Amount', 'money')];
        $c['rows'] = $rows;
        if ($rows) $c['chart'] = ['type' => 'bars', 'title' => 'Expenses by category', 'format' => 'money', 'data' => array_map(fn($r) => ['label' => $r['what'], 'value' => $r['amount']], $rows)];
        $c['open'] = '/accounts/expenses';
        return $c;
    }

    private static function purchase_pipeline(?array $u, array $a): array
    {
        $limit = max(3, self::limit($a, 8));
        $c = self::card('purchase_pipeline', 'Purchase pipeline', 'Purchasing is not in use yet.');
        if (!self::has('purchase_orders')) return $c;
        $p = [];
        $sc = Scope::sql($u, 'po.location_id', $p);
        $po = self::rows("SELECT COUNT(*) n, COALESCE(SUM(po.expected_date < CURDATE()), 0) late, COALESCE(SUM(po.total), 0) v FROM purchase_orders po WHERE po.status IN ('ordered','part_received')$sc", $p)[0] ?? ['n' => 0, 'late' => 0, 'v' => 0];
        $f = ['Open purchase orders' => (int)$po['n'], 'Purchase orders overdue' => (int)$po['late'], 'Value of open purchase orders' => round((float)$po['v'], 2)];
        $fm = ['Open purchase orders' => 'count', 'Purchase orders overdue' => 'count', 'Value of open purchase orders' => 'money'];
        $parts = [];
        if ((int)$po['n'] > 0) $parts[] = (int)$po['n'] . ' open purchase order' . ((int)$po['n'] === 1 ? '' : 's') . ' worth ' . self::inr((float)$po['v']) . ((int)$po['late'] ? ' (' . (int)$po['late'] . ' overdue)' : '');
        if (self::has('rfqs')) {
            $p = [];
            $rf = (int)self::num("SELECT COUNT(*) FROM rfqs r WHERE r.status = 'sent'" . Scope::sql($u, 'r.location_id', $p), $p);
            $f['Requests for quotation waiting for answers'] = $rf; $fm['Requests for quotation waiting for answers'] = 'count';
            if ($rf > 0) $parts[] = "$rf request" . ($rf === 1 ? '' : 's') . ' for quotation waiting for answers';
        }
        if (self::has('purchase_requisitions')) {
            $p = [];
            $rq = (int)self::num("SELECT COUNT(*) FROM purchase_requisitions q WHERE q.status IN ('pending_approval','approved','part_converted')" . Scope::sql($u, 'q.location_id', $p), $p);
            $f['Open purchase requisitions'] = $rq; $fm['Open purchase requisitions'] = 'count';
            if ($rq > 0) $parts[] = "$rq open requisition" . ($rq === 1 ? '' : 's');
        }
        if (self::has('goods_receipts') && self::hasCol('goods_receipts', 'qc_status')) {
            $p = [];
            $qc = (int)self::num("SELECT COUNT(*) FROM goods_receipts g WHERE g.qc_status = 'pending' AND g.status <> 'cancelled'" . Scope::sql($u, 'g.location_id', $p), $p);
            $f['Goods waiting for a quality check'] = $qc; $fm['Goods waiting for a quality check'] = 'count';
            if ($qc > 0) $parts[] = "$qc goods receipt" . ($qc === 1 ? '' : 's') . ' waiting for a quality check';
        }
        $p = [];
        $late = self::rows("SELECT po.po_no, pt.name supplier, po.expected_date, po.total, DATEDIFF(CURDATE(), po.expected_date) late FROM purchase_orders po JOIN parties pt ON pt.id = po.supplier_id
                             WHERE po.status IN ('ordered','part_received') AND po.expected_date < CURDATE()$sc ORDER BY po.expected_date LIMIT $limit", $p);
        $c['summary'] = $parts ? ucfirst(implode('; ', $parts)) . '.' : 'No purchase order is open and nothing is waiting in the purchase pipeline.';
        $c['figures'] = $f;
        $c['formats'] = $fm;
        $c['columns'] = [self::col('po', 'PO'), self::col('supplier', 'Supplier'), self::col('expected', 'Expected'), self::col('late', 'Days late', 'count'), self::col('total', 'Value', 'money')];
        $c['rows'] = array_map(fn($r) => ['po' => $r['po_no'], 'supplier' => $r['supplier'], 'expected' => $r['expected_date'], 'late' => (int)$r['late'], 'total' => round((float)$r['total'], 2)], $late);
        $c['open'] = '/purchase/orders';
        return $c;
    }
}
