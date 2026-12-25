<?php
declare(strict_types=1);

/** Expenses: type, amount, date, paid from, and the photo of the bill. A salary is an expense of the type Salary. */
class AdminExpenseController
{
    private const FROM = 'FROM expenses e JOIN money_accounts a ON a.id = e.account_id LEFT JOIN employees s ON s.id = e.employee_id';

    public function index(Request $r): void
    {
        $w = 'e.tenant_id = ?'; $p = [Vv::tenant()];
        if ($t = trim((string)$r->query('type', ''))) { $w .= ' AND e.type = ?'; $p[] = $t; }
        if ($a = (int)$r->query('account_id', 0)) { $w .= ' AND e.account_id = ?'; $p[] = $a; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND e.expense_on $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (e.expense_no LIKE ? OR e.type LIKE ? OR e.note LIKE ? OR e.paid_to LIKE ? OR e.bill_no LIKE ? OR s.name LIKE ?)'; array_push($p, $l, $l, $l, $l, $l, $l); }
        $sum = Database::fetch("SELECT SUM(e.status = 'posted') AS posted, SUM(e.status = 'cancelled') AS cancelled, SUM(CASE WHEN e.status = 'posted' THEN e.amount ELSE 0 END) AS amount " . self::FROM . " WHERE $w", $p) ?? [];
        $status = (string)$r->query('status', 'posted');
        if (in_array($status, ['posted', 'cancelled'], true)) { $w .= ' AND e.status = ?'; $p[] = $status; }
        [$rows, $page] = ListQuery::run($r, "e.*, a.name AS account_name, s.name AS staff_name, (SELECT COUNT(*) FROM attachments f WHERE f.entity_type = 'expense' AND f.entity_id = e.id AND f.tenant_id = e.tenant_id AND f.file_path <> '') AS photos",
            self::FROM . " WHERE $w", $p, ['date' => 'e.expense_on', 'number' => 'e.id', 'type' => 'e.type', 'amount' => 'e.amount'], 'date', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['posted' => (int)($sum['posted'] ?? 0), 'cancelled' => (int)($sum['cancelled'] ?? 0), 'amount' => (float)($sum['amount'] ?? 0)]);
    }

    private static function format(array $e): array
    {
        $gst = $e['gst_rate'] !== null ? (float)$e['gst_rate'] : null;
        return ['id' => (int)$e['id'], 'expense_no' => $e['expense_no'], 'type' => $e['type'], 'amount' => (float)$e['amount'], 'expense_on' => $e['expense_on'], 'account_id' => (int)$e['account_id'], 'account_name' => $e['account_name'], 'note' => $e['note'],
            'paid_to' => $e['paid_to'], 'employee_id' => $e['employee_id'] !== null ? (int)$e['employee_id'] : null, 'staff_name' => $e['staff_name'], 'bill_no' => $e['bill_no'], 'gstin' => $e['gstin'], 'gst_rate' => $gst, 'status' => $e['status'], 'photos' => (int)($e['photos'] ?? 0)];
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    private function one(int $id): array
    {
        $e = Database::fetch('SELECT e.*, a.name AS account_name, s.name AS staff_name ' . self::FROM . ' WHERE e.id = ? AND e.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$e) Response::error('Expense not found', 404);
        $out = self::format($e) + Books::people($e);
        $out['gst'] = $out['gst_rate'] ? Gst::split($out['amount'], $out['gst_rate'], Gst::otherState($out['gstin'])) : null;
        $out['photos'] = array_map(static fn($f) => ['id' => (int)$f['attachment_id'], 'taken_at' => $f['created_at'], 'removed' => $f['file_path'] === ''], Database::fetchAll("SELECT * FROM attachments WHERE entity_type = 'expense' AND entity_id = ? AND tenant_id = ? ORDER BY attachment_id", [$id, Vv::tenant()]));
        return $out;
    }

    /** What may be corrected later. The amount, the day and the account may not: cancel the expense and add it again. */
    private function details(array $b): array
    {
        $gstin = strtoupper(Vv::text($b, 'gstin', 'GSTIN', 15));
        if ($gstin !== '' && !preg_match('/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/', $gstin)) Vv::fail('gstin', 'A GSTIN has 15 numbers and letters');
        $rate = Vv::number($b, 'gst_rate', 'GST', 0, 100, false); $staff = Vv::id($b, 'employee_id', 'the person');
        if ($staff) Vv::find('employees', $staff, 'Person');
        return ['type' => Vv::text($b, 'type', 'Type', 120, true), 'note' => Vv::text($b, 'note', 'Note'), 'paid_to' => Vv::text($b, 'paid_to', 'Paid to', 150), 'bill_no' => Vv::text($b, 'bill_no', 'Bill number', 60), 'gstin' => $gstin, 'gst_rate' => $rate ? round($rate, 2) : null, 'employee_id' => $staff];
    }

    /** The GST inside, kept beside the rate for reports. */
    private static function gstAmount(float $amount, ?float $rate, string $gstin): float
    {
        $g = Gst::split($amount, (float)$rate, Gst::otherState($gstin));
        return round($g['cgst'] + $g['sgst'] + $g['igst'], 2);
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $date = Vv::pastDate($b, 'expense_on', 'Date'); $amount = Vv::money($b, 'amount', 'Amount', true);
        $row = $this->details($b) + ['tenant_id' => Vv::tenant(), 'amount' => $amount, 'expense_on' => $date, 'account_id' => (int)Books::readAccount($b, 'account_id', 'what it was paid from', $date, 'expense_on')['id'], 'created_by' => Vv::userId($r)];
        $row['gst_amount'] = self::gstAmount($amount, $row['gst_rate'], $row['gstin']);
        $id = Vv::save(static function () use ($r, $row): int {
            [$id] = Mptv::insertWithCode('expenses', 'expense_no', 'EXP', Vv::tenant(), $row);
            Vv::audit($r, 'add', 'expenses', $id, null, $row);
            return $id;
        });
        Response::success($this->one($id), 'Expense saved', 201);
    }

    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $new = $this->details($r->body());
        Vv::save(static function () use ($r, $id, $new): void {
            $old = Vv::lock('expenses', $id, 'Expense');
            if ($old['status'] !== 'posted') Response::error('This expense is cancelled', 409);
            $new['gst_amount'] = self::gstAmount((float)$old['amount'], $new['gst_rate'], $new['gstin']);
            Database::update('expenses', $new, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Vv::audit($r, 'edit', 'expenses', $id, array_intersect_key($old, $new), $new);
        });
        Response::success($this->one($id), 'Expense saved');
    }

    public function cancel(Request $r): void
    {
        Books::cancel($r, 'expenses', 'expense');
        Response::success($this->one((int)$r->param('id')), 'Expense cancelled');
    }

    public function addPhoto(Request $r): void
    {
        $id = (int)$r->param('id'); $e = Vv::find('expenses', $id, 'Expense');
        FileStore::assertUploadArrived();
        if ($e['status'] !== 'posted') Response::error('This expense is cancelled', 409);
        FileStore::createAttachment('expense', $id, 'bill_photo', FileStore::putAttendanceProof($_FILES['photo'] ?? []), Vv::userId($r));
        Response::success($this->one($id), 'Photo saved', 201);
    }

    public function photo(Request $r): void
    {
        $f = Database::fetch("SELECT * FROM attachments WHERE attachment_id = ? AND entity_type = 'expense' AND entity_id = ? AND tenant_id = ?", [(int)$r->param('photo_id'), (int)$r->param('id'), Vv::tenant()]);
        if (!$f || $f['file_path'] === '') Response::error('Photo not found', 404);
        FileStore::stream((string)$f['file_path'], $f['original_name'], $f['mime_type'], false);
    }
}
