<?php
declare(strict_types=1);

/** Accounts: Expenses and Other income. Money out and money in that no other page writes down. */
class AdminExpenseController
{
    /** Both pages work the same way: [table, number column, prefix, date column, other person, direction, source, word]. */
    private const KINDS = [
        'expense' => ['expenses', 'expense_no', 'EXP', 'expense_on', 'paid_to', 'out', 'expense', 'Expense'],
        'income'  => ['other_incomes', 'income_no', 'INC', 'income_on', 'received_from', 'in', 'income', 'Other income'],
    ];

    public function index(Request $r): void { $this->list($r, 'expense'); }
    public function incomes(Request $r): void { $this->list($r, 'income'); }
    public function show(Request $r): void { Response::success(self::one('expense', (int)$r->param('id'))); }
    public function income(Request $r): void { Response::success(self::one('income', (int)$r->param('id'))); }
    public function store(Request $r): void { $this->add($r, 'expense'); }
    public function storeIncome(Request $r): void { $this->add($r, 'income'); }
    public function cancel(Request $r): void { $this->undo($r, 'expense'); }
    public function cancelIncome(Request $r): void { $this->undo($r, 'income'); }

    private static function from(string $kind): string
    {
        [$t] = self::KINDS[$kind];
        return "FROM $t x JOIN money_accounts a ON a.id = x.account_id LEFT JOIN users u ON u.user_id = x.created_by" . ($kind === 'expense' ? ' LEFT JOIN employees e ON e.id = x.employee_id' : '') . ' WHERE x.tenant_id = ?';
    }

    private static function columns(string $kind): string { return 'x.*, a.name AS account, u.name AS by_name' . ($kind === 'expense' ? ", e.name AS staff, (SELECT MAX(f.attachment_id) FROM attachments f WHERE f.entity_type = 'expense' AND f.entity_id = x.id AND f.tenant_id = x.tenant_id AND f.file_path <> '') AS photo_id" : ''); }

    private function list(Request $r, string $kind): void
    {
        [, $no, , $on, $who] = self::KINDS[$kind]; $w = self::from($kind); $p = [Vv::tenant()];
        if ($t = trim((string)$r->query('type', ''))) { $w .= ' AND x.type = ?'; $p[] = $t; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND x.$on $op ?"; $p[] = $d; }
        if ($a = (int)$r->query('account_id', 0)) { $w .= ' AND x.account_id = ?'; $p[] = $a; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $more = $kind === 'expense' ? ' OR x.bill_no LIKE ? OR e.name LIKE ?' : ''; $w .= " AND (x.$no LIKE ? OR x.$who LIKE ? OR x.note LIKE ? OR x.type LIKE ?$more)"; array_push($p, $l, $l, $l, $l, ...($more ? [$l, $l] : [])); }
        $sums = Database::fetchAll("SELECT x.type, SUM(x.amount) AS amount, COUNT(*) AS n $w AND x.status = 'posted' GROUP BY x.type ORDER BY amount DESC", $p);
        [$rows, $page] = ListQuery::run($r, self::columns($kind), $w, $p, ['number' => 'x.id', 'date' => "x.$on", 'type' => 'x.type', 'amount' => 'x.amount', 'who' => "x.$who"], 'date', 'desc');
        Response::paginated(array_map(static fn(array $x): array => self::format($kind, $x), $rows), $page, 200, ['total' => round((float)array_sum(array_column($sums, 'amount')), 2), 'by_type' => array_map(static fn(array $s): array => ['type' => $s['type'], 'amount' => (float)$s['amount'], 'count' => (int)$s['n']], $sums)]);
    }

    private static function format(string $kind, array $x): array
    {
        [, $no, , $on, $who] = self::KINDS[$kind];
        $out = ['id' => (int)$x['id'], 'no' => $x[$no], 'type' => $x['type'], 'amount' => (float)$x['amount'], 'on' => $x[$on], 'account_id' => (int)$x['account_id'], 'account' => $x['account'], 'who' => $x[$who], 'note' => $x['note'], 'status' => $x['status'], 'cancel_reason' => $x['cancel_reason'], 'by_name' => $x['by_name'], 'created_at' => $x['created_at']];
        if ($kind === 'expense') $out += ['gst_amount' => (float)$x['gst_amount'], 'gstin' => $x['gstin'], 'bill_no' => $x['bill_no'], 'employee_id' => $x['employee_id'] === null ? null : (int)$x['employee_id'], 'staff' => $x['staff'], 'photo_id' => $x['photo_id'] === null ? null : (int)$x['photo_id']];
        return $out;
    }

    private static function one(string $kind, int $id): array
    {
        $x = Database::fetch('SELECT ' . self::columns($kind) . ' ' . self::from($kind) . ' AND x.id = ?', [Vv::tenant(), $id]);
        if (!$x) Response::error(self::KINDS[$kind][7] . ' not found', 404);
        return self::format($kind, $x);
    }

    private function add(Request $r, string $kind): void
    {
        [$table, $no, $prefix, $onCol, $whoCol, $way, $source, $word] = self::KINDS[$kind]; $b = $r->body();
        $new = ['tenant_id' => Vv::tenant(), 'type' => Vv::text($b, 'type', 'Type', 120, true), 'amount' => Vv::money($b, 'amount', 'Amount', true), $onCol => Vv::pastDate($b, 'on', 'Date'), 'account_id' => Money::readAccount($b, 'account_id', $kind === 'expense' ? 'where it was paid from' : 'where the money is'), $whoCol => Vv::text($b, 'who', $kind === 'expense' ? 'Paid to' : 'Received from', 150), 'note' => Vv::text($b, 'note', 'Note', 500), 'created_by' => Vv::userId($r)];
        if ($kind === 'expense') {
            $e = Vv::id($b, 'employee_id', 'the staff'); if ($e) { $emp = Vv::find('employees', $e, 'Employee'); if ($new[$whoCol] === '') $new[$whoCol] = $emp['name']; }
            $gstin = strtoupper(Vv::text($b, 'gstin', 'GSTIN', 15)); if ($gstin !== '' && !preg_match('/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/', $gstin)) Vv::fail('gstin', 'A GSTIN has 15 letters and numbers, like 33ABCDE1234F1Z5');
            $new += ['employee_id' => $e, 'gstin' => $gstin, 'bill_no' => Vv::text($b, 'bill_no', 'Bill number', 60), 'gst_amount' => Vv::money($b, 'gst_amount', 'GST in it')];
            if ($new['gst_amount'] > 0 && $new['gst_amount'] >= round($new['amount'] * 0.3, 2)) Vv::fail('gst_amount', 'This is the GST inside the amount. It cannot be that much.');
            if ($new['bill_no'] !== '' && $new[$whoCol] !== '' && ($same = Database::fetch("SELECT expense_no FROM expenses WHERE tenant_id = ? AND status = 'posted' AND bill_no = ? AND paid_to = ? LIMIT 1", [Vv::tenant(), $new['bill_no'], $new[$whoCol]]))) Vv::warn($b, "Bill {$new['bill_no']} of {$new[$whoCol]} is saved already as {$same['expense_no']}.");
            Money::enough($b, $new['account_id'], $new['amount']);
        }
        $id = Vv::save(function () use ($r, $table, $no, $prefix, $onCol, $whoCol, $way, $source, $new): int {
            [$id, $code] = Mptv::insertWithCode($table, $no, $prefix, Vv::tenant(), $new);
            Money::post($r, $new['account_id'], $new[$onCol], $way, $new['amount'], $source, $id, $code, $new[$whoCol] ?: $new['type'], $new[$whoCol] ? $new['type'] : $new['note']);
            Vv::audit($r, 'create', $table, $id, null, $new);
            return $id;
        });
        Response::success(self::one($kind, $id), "$word saved", 201);
    }

    private function undo(Request $r, string $kind): void
    {
        [$table, , , , , , $source, $word] = self::KINDS[$kind]; $id = (int)$r->param('id'); $why = Vv::text($r->body(), 'reason', 'Reason', 200, true);
        Vv::save(function () use ($r, $table, $source, $word, $id, $why): void {
            $x = Vv::lock($table, $id, $word); if ($x['status'] === 'cancelled') Response::error("$word is cancelled already", 409);
            Database::update($table, ['status' => 'cancelled', 'cancel_reason' => $why], ['id' => $id]);
            Money::reverse($r, $source, $id, $why); Vv::audit($r, 'cancel', $table, $id, ['status' => $x['status']], ['reason' => $why]);
        });
        Response::success(self::one($kind, $id), "$word cancelled");
    }

    /** The photo of the bill. */
    public function addPhoto(Request $r): void
    {
        $x = self::one('expense', (int)$r->param('id')); if ($x['status'] === 'cancelled') Response::error('This expense is cancelled', 409);
        FileStore::createAttachment('expense', $x['id'], 'bill_photo', FileStore::putAttendanceProof($_FILES['photo'] ?? []), Vv::userId($r));
        Response::success(self::one('expense', $x['id']), 'Photo saved', 201);
    }

    public function photo(Request $r): void
    {
        $a = Database::fetch("SELECT * FROM attachments WHERE attachment_id = ? AND entity_type = 'expense' AND entity_id = ? AND tenant_id = ?", [(int)$r->param('photo_id'), (int)$r->param('id'), Vv::tenant()]);
        if (!$a || $a['file_path'] === '') Response::error('Photo not found', 404);
        FileStore::stream((string)$a['file_path'], $a['original_name'], $a['mime_type'], false); exit;
    }
}
