<?php
declare(strict_types=1);

/** Other income: money that is not a recharge and not an item sale. */
class AdminOtherIncomeController
{
    private const FROM = 'FROM other_incomes i JOIN money_accounts a ON a.id = i.account_id LEFT JOIN customers c ON c.id = i.customer_id';

    public function index(Request $r): void
    {
        $w = 'i.tenant_id = ?'; $p = [Vv::tenant()];
        if ($t = trim((string)$r->query('type', ''))) { $w .= ' AND i.type = ?'; $p[] = $t; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND i.received_on $op ?"; $p[] = $d; }
        if ($q = trim((string)$r->query('search', ''))) { $l = Vv::like($q); $w .= ' AND (i.income_no LIKE ? OR i.type LIKE ? OR i.note LIKE ? OR i.received_from LIKE ? OR i.reference LIKE ? OR c.name LIKE ?)'; array_push($p, $l, $l, $l, $l, $l, $l); }
        $sum = Database::fetch("SELECT SUM(i.status = 'posted') AS posted, SUM(i.status = 'cancelled') AS cancelled, SUM(CASE WHEN i.status = 'posted' THEN i.amount ELSE 0 END) AS amount " . self::FROM . " WHERE $w", $p) ?? [];
        $status = (string)$r->query('status', 'posted');
        if (in_array($status, ['posted', 'cancelled'], true)) { $w .= ' AND i.status = ?'; $p[] = $status; }
        [$rows, $page] = ListQuery::run($r, 'i.*, a.name AS account_name, c.name AS customer_name', self::FROM . " WHERE $w", $p, ['date' => 'i.received_on', 'number' => 'i.id', 'type' => 'i.type', 'amount' => 'i.amount'], 'date', 'desc');
        Response::paginated(array_map([self::class, 'format'], $rows), $page, 200, ['posted' => (int)($sum['posted'] ?? 0), 'cancelled' => (int)($sum['cancelled'] ?? 0), 'amount' => (float)($sum['amount'] ?? 0)]);
    }

    private static function format(array $i): array
    {
        return ['id' => (int)$i['id'], 'income_no' => $i['income_no'], 'type' => $i['type'], 'amount' => (float)$i['amount'], 'received_on' => $i['received_on'], 'account_id' => (int)$i['account_id'], 'account_name' => $i['account_name'], 'customer_id' => $i['customer_id'] !== null ? (int)$i['customer_id'] : null, 'customer_name' => $i['customer_name'],
            'received_from' => $i['received_from'], 'reference' => $i['reference'], 'note' => $i['note'], 'gst_rate' => $i['gst_rate'] !== null ? (float)$i['gst_rate'] : null, 'hsn_code' => $i['hsn_code'], 'status' => $i['status']];
    }

    public function show(Request $r): void { Response::success($this->one((int)$r->param('id'))); }

    private function one(int $id): array
    {
        $i = Database::fetch('SELECT i.*, a.name AS account_name, c.name AS customer_name, c.gstin ' . self::FROM . ' WHERE i.id = ? AND i.tenant_id = ?', [$id, Vv::tenant()]);
        if (!$i) Response::error('Other income not found', 404);
        $out = self::format($i) + Books::people($i);
        return $out + ['gst' => $out['gst_rate'] ? Gst::split($out['amount'], $out['gst_rate'], Gst::otherState((string)$i['gstin'])) : null];
    }

    /** What may be corrected later: everything but the amount, the day and the account. */
    private function details(array $b): array
    {
        $rate = Vv::number($b, 'gst_rate', 'GST', 0, 100, false); $customer = Vv::id($b, 'customer_id', 'the customer');
        if ($customer) Vv::find('customers', $customer, 'Customer');
        return ['type' => Vv::text($b, 'type', 'Type', 120, true), 'customer_id' => $customer, 'received_from' => $customer ? '' : Vv::text($b, 'received_from', 'Received from', 150), 'reference' => Vv::text($b, 'reference', 'Reference', 80),
            'note' => Vv::text($b, 'note', 'Note'), 'gst_rate' => $rate ? round($rate, 2) : null, 'hsn_code' => Vv::text($b, 'hsn_code', 'HSN or SAC', 10)];
    }

    public function store(Request $r): void
    {
        $b = $r->body(); $date = Vv::pastDate($b, 'received_on', 'Date'); $amount = Vv::money($b, 'amount', 'Amount', true);
        $row = $this->details($b) + ['tenant_id' => Vv::tenant(), 'amount' => $amount, 'received_on' => $date, 'account_id' => (int)Books::readAccount($b, 'account_id', 'where it was received', $date, 'received_on')['id'], 'created_by' => Vv::userId($r)];
        $id = Vv::save(static function () use ($r, $row): int {
            [$id] = Mptv::insertWithCode('other_incomes', 'income_no', 'INC', Vv::tenant(), $row);
            Vv::audit($r, 'add', 'other_incomes', $id, null, $row);
            return $id;
        });
        Response::success($this->one($id), 'Income saved', 201);
    }

    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $new = $this->details($r->body());
        Vv::save(static function () use ($r, $id, $new): void {
            $old = Vv::lock('other_incomes', $id, 'Other income');
            if ($old['status'] !== 'posted') Response::error('This income is cancelled', 409);
            Database::update('other_incomes', $new, ['id' => $id, 'tenant_id' => Vv::tenant()]);
            Vv::audit($r, 'edit', 'other_incomes', $id, array_intersect_key($old, $new), $new);
        });
        Response::success($this->one($id), 'Income saved');
    }

    public function cancel(Request $r): void
    {
        Books::cancel($r, 'other_incomes', 'income');
        Response::success($this->one((int)$r->param('id')), 'Income cancelled');
    }
}
