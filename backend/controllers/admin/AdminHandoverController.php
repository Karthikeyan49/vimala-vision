<?php
declare(strict_types=1);

/** Recharge: Cash handover. Cash a technician collected is in their name until the office receives and counts it. */
class AdminHandoverController
{
    /** Who holds how much, and the handovers. */
    public function index(Request $r): void
    {
        $w = 'FROM cash_handovers x JOIN employees e ON e.id = x.employee_id LEFT JOIN users u ON u.user_id = x.received_by LEFT JOIN money_accounts a ON a.id = x.account_id WHERE x.tenant_id = ?'; $p = [Vv::tenant()];
        if ($e = (int)$r->query('employee_id', 0)) { $w .= ' AND x.employee_id = ?'; $p[] = $e; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND x.handed_on $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $w .= ' AND (x.handover_no LIKE ? OR e.name LIKE ?)'; array_push($p, Vv::like($q), Vv::like($q)); }
        [$rows, $page] = ListQuery::run($r, 'x.*, e.name AS staff, u.name AS receiver, a.name AS account, (SELECT COUNT(*) FROM collections b WHERE b.handover_id = x.id) AS bills', $w, $p, ['number' => 'x.id', 'date' => 'x.handed_on', 'staff' => 'e.name', 'amount' => 'x.amount'], 'number', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['holding' => self::holding()]);
    }

    private static function holding(): array
    {
        return array_map(static fn(array $x): array => ['employee_id' => (int)$x['id'], 'name' => $x['name'], 'amount' => (float)$x['amount'], 'bills' => (int)$x['n'], 'since' => $x['since']], Database::fetchAll("SELECT e.id, e.name, SUM(b.amount) AS amount, COUNT(*) AS n, MIN(b.collected_on) AS since FROM collections b JOIN employees e ON e.id = b.employee_id WHERE b.tenant_id = ? AND b.with_staff = 1 AND b.status = 'posted' GROUP BY e.id, e.name ORDER BY amount DESC", [Vv::tenant()]));
    }

    private static function format(array $x): array
    {
        return ['id' => (int)$x['id'], 'handover_no' => $x['handover_no'], 'employee_id' => (int)$x['employee_id'], 'staff' => $x['staff'], 'amount' => (float)$x['amount'], 'handed_on' => $x['handed_on'], 'receiver' => $x['receiver'], 'account' => $x['account'], 'status' => $x['status'], 'note' => $x['note'], 'bills' => (int)($x['bills'] ?? 0), 'created_at' => $x['created_at']];
    }

    /** The bills whose cash a person holds. */
    public function waiting(Request $r): void
    {
        $e = (int)$r->param('employee_id'); $p = Vv::find('employees', $e, 'Employee');
        Response::success(['staff' => $p['name'], 'bills' => array_map(static fn(array $b): array => ['id' => (int)$b['id'], 'amount' => (float)$b['amount']] + $b, Database::fetchAll("SELECT b.id, b.receipt_no, b.amount, b.collected_on, b.service, c.name AS customer_name FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.tenant_id = ? AND b.employee_id = ? AND b.with_staff = 1 AND b.status = 'posted' ORDER BY b.id", [Vv::tenant(), $e]))]);
    }

    private static function one(int $id): array
    {
        $x = Database::fetch('SELECT x.*, e.name AS staff, u.name AS receiver, a.name AS account FROM cash_handovers x JOIN employees e ON e.id = x.employee_id LEFT JOIN users u ON u.user_id = x.received_by LEFT JOIN money_accounts a ON a.id = x.account_id WHERE x.id = ? AND x.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$x) Response::error('Handover not found', 404);
        $bills = Database::fetchAll('SELECT b.id, b.receipt_no, b.amount, b.collected_on, b.service, c.name AS customer_name FROM collections b JOIN customers c ON c.id = b.customer_id WHERE b.handover_id = ? ORDER BY b.id', [$id]);
        return ['bills' => count($bills)] + self::format($x) + ['lines' => array_map(static fn(array $b): array => ['id' => (int)$b['id'], 'amount' => (float)$b['amount']] + $b, $bills)];
    }

    public function show(Request $r): void { Response::success(self::one((int)$r->param('id'))); }

    /** Receives the ticked bills. The counted cash must be the same as the bills: anything else is a wrong bill or missing money. */
    public function store(Request $r): void
    {
        $b = $r->body(); $e = Vv::id($b, 'employee_id', 'the staff', true); $emp = Vv::find('employees', $e, 'Employee'); $on = Vv::pastDate($b, 'handed_on', 'Date');
        if ($e === Vv::employeeId($r)) Response::error('Somebody else receives your own cash', 403);
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)($b['bill_ids'] ?? []))))); if (!$ids) Vv::fail('bill_ids', 'Tick the bills whose cash is here');
        $counted = Vv::money($b, 'counted', 'Cash counted', true); $note = Vv::text($b, 'note', 'Note', 255);
        $id = Vv::save(function () use ($r, $e, $emp, $on, $ids, $counted, $note): int {
            $rows = Database::fetchAll("SELECT id, amount, collected_on, receipt_no FROM collections WHERE tenant_id = ? AND employee_id = ? AND with_staff = 1 AND status = 'posted' AND id IN (" . implode(',', $ids) . ') FOR UPDATE', [Vv::tenant(), $e]);
            if (count($rows) !== count($ids)) Response::error('One of these bills was handed over or cancelled in the meantime. Open the page again.', 409);
            $sum = round(array_sum(array_column($rows, 'amount')), 2);
            if (abs($sum - $counted) > 0.004) Vv::fail('counted', 'The bills come to ' . Vv::inr($sum) . ', but ' . Vv::inr($counted) . ' was counted. Tick only the bills whose cash is here.');
            foreach ($rows as $x) if ($x['collected_on'] > $on) Vv::fail('handed_on', "Bill {$x['receipt_no']} is from " . Vv::show($x['collected_on']));
            $account = Money::accountFor('cash');
            [$id, $no] = Mptv::insertWithCode('cash_handovers', 'handover_no', 'HO', Vv::tenant(), ['tenant_id' => Vv::tenant(), 'employee_id' => $e, 'amount' => $sum, 'handed_on' => $on, 'account_id' => $account, 'note' => $note, 'received_by' => Vv::userId($r)]);
            Database::execute('UPDATE collections SET with_staff = 0, handover_id = ? WHERE id IN (' . implode(',', $ids) . ')', [$id]);
            Money::post($r, $account, $on, 'in', $sum, 'handover', $id, $no, $emp['name'], count($rows) . ' bills');
            Vv::audit($r, 'receive', 'cash_handovers', $id, null, ['amount' => $sum, 'bills' => $ids]);
            return $id;
        });
        Response::success(self::one($id), 'Cash received', 201);
    }

    /** Received by mistake: the cash is with the technician again. */
    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id'); $why = Vv::text($r->body(), 'reason', 'Reason', 200, true);
        Vv::save(function () use ($r, $id, $why): void {
            $x = Vv::lock('cash_handovers', $id, 'Handover');
            if ($x['status'] === 'cancelled') Response::error('This handover is cancelled already', 409);
            Database::update('cash_handovers', ['status' => 'cancelled', 'note' => mb_substr(trim($x['note'] . " Cancelled: $why"), 0, 255)], ['id' => $id]);
            Database::execute('UPDATE collections SET with_staff = 1, handover_id = NULL WHERE handover_id = ?', [$id]);
            Money::reverse($r, 'handover', $id, $why);
            Vv::audit($r, 'cancel', 'cash_handovers', $id, ['amount' => $x['amount']], ['reason' => $why]);
        });
        Response::success(self::one($id), 'Handover cancelled. The cash is with the staff again.');
    }
}
