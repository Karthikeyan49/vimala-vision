<?php
declare(strict_types=1);

/**
 * The cash and bank book. It keeps no money of its own: every line is read from the record that made it (a customer's
 * bill, an expense, a supplier payment...), so a cancelled record is out of every total at once and nothing can be
 * counted twice.
 *
 * Cash that a technician still holds (`with_staff`) is not in the office cash. It comes in on the day the office
 * receives it.
 */
final class Books
{
    /** Way of payment => what it is called. `other`: money taken without saying how. */
    public const METHODS = ['cash' => 'Cash', 'gpay' => 'Google Pay', 'online' => 'Online', 'bank' => 'Bank', 'other' => 'Not said'];

    public const KINDS = [
        'collection' => 'Customer bill', 'sale' => 'Item sale', 'dues' => 'Customer dues', 'income' => 'Other income',
        'expense' => 'Expense', 'supplier' => 'Supplier payment', 'provider' => 'Provider payment', 'transfer' => 'Money moved',
    ];

    // ── Accounts ──────────────────────────────────────────────────────────────

    public static function accounts(bool $all = true): array
    {
        return array_map(static fn(array $a): array => [
            'id' => (int)$a['id'], 'name' => $a['name'], 'kind' => $a['kind'], 'opening_balance' => (float)$a['opening_balance'], 'opening_on' => $a['opening_on'], 'is_active' => (bool)$a['is_active'],
        ], Database::fetchAll('SELECT * FROM money_accounts WHERE tenant_id = ?' . ($all ? '' : ' AND is_active = 1') . " ORDER BY kind = 'cash' DESC, id", [Vv::tenant()]));
    }

    /** The account a form names. It must be in use, and the day must not be before its opening balance. */
    public static function readAccount(array $b, string $key, string $label, string $date, string $dateKey): array
    {
        $id = Vv::id($b, $key, $label, true);
        $a = Database::fetch('SELECT * FROM money_accounts WHERE id = ? AND tenant_id = ?', [$id, Vv::tenant()]);
        if (!$a) Vv::fail($key, "Choose $label");
        if (!(int)$a['is_active']) Vv::fail($key, "{$a['name']} is not in use");
        if ($a['opening_on'] !== null && $date < $a['opening_on']) Vv::fail($dateKey, "{$a['name']} starts on " . Vv::show($a['opening_on']) . '. Choose that day or a later one');
        return $a;
    }

    /** "Google Pay", "gpay", "UPI" are one thing. What nobody named is `other`. */
    public static function method(?string $said): string
    {
        $m = strtolower(preg_replace('/[^a-z]/i', '', (string)$said) ?? '');
        return match (true) {
            $m === 'cash' => 'cash',
            in_array($m, ['gpay', 'googlepay', 'upi', 'phonepe', 'paytm'], true) => 'gpay',
            $m === 'online' || $m === 'card' => 'online',
            str_contains($m, 'bank') || in_array($m, ['neft', 'imps', 'rtgs', 'cheque', 'transfer'], true) => 'bank',
            default => 'other',
        };
    }

    /** method => [[starts_on, account_id], ...], the latest first. */
    public static function methodRules(): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT method, account_id, starts_on FROM money_method_accounts WHERE tenant_id = ? ORDER BY starts_on DESC, id DESC', [Vv::tenant()]) as $r) $out[$r['method']][] = [$r['starts_on'], (int)$r['account_id']];
        return $out;
    }

    /** The account that money of this way of payment went to on this day. */
    public static function accountOf(array $rules, ?string $method, string $date): int
    {
        foreach ([self::method($method), 'other', 'cash'] as $m) foreach ($rules[$m] ?? [] as [$from, $id]) if ($from <= $date) return $id;
        return 0;
    }

    // ── Where the money is written ────────────────────────────────────────────

    /** The day the office received a technician's cash, or the day of the bill when it never was with a technician. */
    public static function officeDay(): string
    {
        static $sql = null;
        if ($sql !== null) return $sql;
        $cols = array_column(Database::fetchAll("SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cash_handovers'"), 'c');
        foreach (['received_on', 'received_at', 'handed_on', 'created_at'] as $c) {
            if (in_array($c, $cols, true)) return $sql = "COALESCE((SELECT GREATEST(DATE(o.$c), b.collected_on) FROM cash_handovers o WHERE o.id = b.handover_id), b.collected_on)";
        }
        return $sql = 'b.collected_on';
    }

    /**
     * Every record that moves money, one SELECT each, with the same columns: src, id, on_date, method, account_id,
     * amount (in is plus, out is minus), ref, party, note, made_at. Each takes the tenant once.
     */
    private static function sources(): array
    {
        $day = self::officeDay();
        return [
            "SELECT 'collection' AS src, b.id, $day AS on_date, b.method, NULL AS account_id, b.amount, b.receipt_no AS ref, c.name AS party, b.reference AS note, b.created_at AS made_at
               FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.tenant_id = ? AND b.status = 'posted' AND b.with_staff = 0",
            "SELECT 'sale' AS src, s.id, p.paid_on AS on_date, p.method, NULL AS account_id, p.amount, s.sale_code AS ref, c.name AS party, p.reference AS note, p.created_at AS made_at
               FROM mptv_sale_payments p JOIN mptv_sales s ON s.id = p.sale_id LEFT JOIN customers c ON c.id = s.customer_id WHERE p.tenant_id = ? AND s.status <> 'void'",
            // Typed on Customer dues, not on a sale: the sale's own payments are above.
            "SELECT 'dues' AS src, l.customer_id AS id, l.entry_date AS on_date, '' AS method, NULL AS account_id, -l.amount AS amount, l.reference AS ref, c.name AS party, COALESCE(l.notes, '') AS note, l.created_at AS made_at
               FROM mptv_operator_ledger l LEFT JOIN customers c ON c.id = l.customer_id WHERE l.tenant_id = ? AND l.kind = 'settlement' AND l.sale_id IS NULL",
            "SELECT 'income' AS src, i.id, i.received_on AS on_date, '' AS method, i.account_id, i.amount, i.income_no AS ref, COALESCE(c.name, i.received_from) AS party, CONCAT_WS(' · ', i.type, NULLIF(i.note, '')) AS note, i.created_at AS made_at
               FROM other_incomes i LEFT JOIN customers c ON c.id = i.customer_id WHERE i.tenant_id = ? AND i.status = 'posted'",
            "SELECT 'expense' AS src, e.id, e.spent_on AS on_date, '' AS method, e.account_id, -e.amount AS amount, e.expense_no AS ref, e.paid_to AS party, CONCAT_WS(' · ', e.type, NULLIF(e.note, '')) AS note, e.created_at AS made_at
               FROM expenses e WHERE e.tenant_id = ? AND e.status = 'posted'",
            "SELECT 'supplier' AS src, l.id, l.entry_date AS on_date, l.payment_method AS method, x.account_id, l.amount, l.reference AS ref, v.name AS party, COALESCE(l.notes, '') AS note, l.created_at AS made_at
               FROM mptv_vendor_ledger l JOIN mptv_vendors v ON v.id = l.vendor_id LEFT JOIN supplier_payment_info x ON x.ledger_id = l.id WHERE l.tenant_id = ? AND l.kind = 'payment' AND " . self::LIVE_SUPPLIER,
            "SELECT 'provider' AS src, p.id, p.paid_on AS on_date, '' AS method, p.account_id, CASE WHEN p.direction = 'in' THEN p.amount ELSE -p.amount END AS amount, p.reference AS ref, p.service AS party, p.note, p.created_at AS made_at
               FROM provider_payments p WHERE p.tenant_id = ? AND p.status = 'posted'",
            "SELECT 'transfer' AS src, t.id, t.moved_on AS on_date, '' AS method, t.from_account_id AS account_id, -t.amount AS amount, '' AS ref, CONCAT('To ', a.name) AS party, t.note, t.created_at AS made_at
               FROM money_transfers t JOIN money_accounts a ON a.id = t.to_account_id WHERE t.tenant_id = ? AND t.status = 'posted'",
            "SELECT 'transfer' AS src, t.id, t.moved_on AS on_date, '' AS method, t.to_account_id AS account_id, t.amount, '' AS ref, CONCAT('From ', a.name) AS party, t.note, t.created_at AS made_at
               FROM money_transfers t JOIN money_accounts a ON a.id = t.from_account_id WHERE t.tenant_id = ? AND t.status = 'posted'",
        ];
    }

    /** A supplier payment that stands: neither cancelled, nor the opposite entry that cancelled one. */
    public const LIVE_SUPPLIER = "NOT EXISTS (SELECT 1 FROM supplier_payment_info c WHERE c.status = 'cancelled' AND (c.ledger_id = l.id OR c.reversal_id = l.id))";

    /** Lines from $from to $to, oldest first, each with its account. */
    public static function lines(string $from, string $to): array
    {
        $rules = self::methodRules(); $starts = array_column(self::accounts(), 'opening_on', 'id'); $out = [];
        foreach (self::sources() as $sql) {
            foreach (Database::fetchAll("SELECT * FROM ($sql) x WHERE x.on_date BETWEEN ? AND ?", [Vv::tenant(), $from, $to]) as $r) {
                $acc = $r['account_id'] !== null ? (int)$r['account_id'] : self::accountOf($rules, $r['method'], $r['on_date']);
                if (($starts[$acc] ?? null) !== null && $r['on_date'] < $starts[$acc]) continue;
                $out[] = ['src' => $r['src'], 'record_id' => (int)$r['id'], 'date' => $r['on_date'], 'account_id' => $acc, 'amount' => round((float)$r['amount'], 2), 'ref' => (string)$r['ref'], 'party' => (string)$r['party'], 'note' => (string)$r['note'],
                    'method' => $r['src'] === 'collection' || $r['src'] === 'sale' || $r['src'] === 'supplier' || $r['src'] === 'dues' ? self::METHODS[self::method($r['method'])] : '', 'made_at' => (string)$r['made_at']];
            }
        }
        usort($out, static fn(array $a, array $b): int => [$a['date'], $a['made_at'], $a['src'], $a['record_id'], $a['amount']] <=> [$b['date'], $b['made_at'], $b['src'], $b['record_id'], $b['amount']]);
        return $out;
    }

    /** account_id => what came in less what went out, on every day before $day. */
    public static function before(string $day): array
    {
        $rules = self::methodRules(); $starts = array_column(self::accounts(), 'opening_on', 'id'); $out = [];
        foreach (self::sources() as $sql) {
            foreach (Database::fetchAll("SELECT x.on_date, x.method, x.account_id, SUM(x.amount) AS amount FROM ($sql) x WHERE x.on_date < ? GROUP BY x.on_date, x.method, x.account_id", [Vv::tenant(), $day]) as $r) {
                $acc = $r['account_id'] !== null ? (int)$r['account_id'] : self::accountOf($rules, $r['method'], $r['on_date']);
                if (($starts[$acc] ?? null) !== null && $r['on_date'] < $starts[$acc]) continue;
                $out[$acc] = round(($out[$acc] ?? 0) + (float)$r['amount'], 2);
            }
        }
        return $out;
    }

    /** Opening balance, money in, money out and closing balance of each account. */
    public static function summary(string $from, string $to, ?array $lines = null): array
    {
        $lines ??= self::lines($from, $to); $before = self::before($from); $sum = [];
        foreach ($lines as $l) { $k = $l['amount'] >= 0 ? 'in' : 'out'; $sum[$l['account_id']][$k] = round(($sum[$l['account_id']][$k] ?? 0) + abs($l['amount']), 2); }
        return array_map(static function (array $a) use ($before, $sum, $to): array {
            $begun = $a['opening_on'] === null || $a['opening_on'] <= $to;
            $open = $begun ? round($a['opening_balance'] + ($before[$a['id']] ?? 0), 2) : 0.0; $in = $sum[$a['id']]['in'] ?? 0.0; $out = $sum[$a['id']]['out'] ?? 0.0;
            return $a + ['begun' => $begun, 'opening' => $open, 'money_in' => $in, 'money_out' => $out, 'closing' => round($open + $in - $out, 2)];
        }, self::accounts());
    }

    /** What an account holds now. */
    public static function balance(int $accountId): float
    {
        foreach (self::summary(date('Y-m-d'), date('Y-m-d')) as $a) if ($a['id'] === $accountId) return $a['closing'];
        return 0.0;
    }

    /** Cash that technicians hold: collected, not received by the office. */
    public static function withStaff(): array
    {
        return array_map(static fn(array $r): array => ['id' => (int)$r['id'], 'name' => $r['name'] ?? 'Nobody named', 'bills' => (int)$r['n'], 'amount' => (float)$r['amount']], Database::fetchAll(
            "SELECT COALESCE(b.employee_id, 0) AS id, e.name, COUNT(*) AS n, SUM(b.amount) AS amount FROM collections b LEFT JOIN employees e ON e.id = b.employee_id
              WHERE b.tenant_id = ? AND b.status = 'posted' AND b.with_staff = 1 GROUP BY COALESCE(b.employee_id, 0), e.name ORDER BY amount DESC", [Vv::tenant()]));
    }

    // ── Cancelling ────────────────────────────────────────────────────────────

    /** A saved money entry is never deleted. Cancelled, it stays in its list with the reason and is out of every total. */
    public static function cancel(Request $r, string $table, string $what): array
    {
        $id = (int)$r->param('id'); $reason = Vv::text($r->body(), 'reason', 'Reason', 255, true);
        return Vv::save(static function () use ($r, $table, $what, $id, $reason): array {
            $row = Vv::lock($table, $id, $what);
            if ($row['status'] !== 'posted') Response::error("This $what is cancelled already", 409);
            Database::update($table, ['status' => 'cancelled', 'cancel_reason' => $reason, 'cancelled_by' => Vv::userId($r), 'cancelled_at' => date('Y-m-d H:i:s')], ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Vv::audit($r, 'cancel', $table, $id, $row, ['reason' => $reason]);
            return $row;
        });
    }

    /** Who made and who cancelled an entry, for its page. */
    public static function people(array $row): array
    {
        $name = static fn(mixed $id): ?string => $id ? (Database::fetch('SELECT name FROM users WHERE user_id = ?', [(int)$id])['name'] ?? null) : null;
        return ['made_by' => $name($row['created_by'] ?? null), 'made_at' => $row['created_at'] ?? null, 'cancel_reason' => $row['cancel_reason'] ?? '', 'cancelled_by' => $name($row['cancelled_by'] ?? null), 'cancelled_at' => $row['cancelled_at'] ?? null];
    }
}
