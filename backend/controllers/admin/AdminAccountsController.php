<?php
declare(strict_types=1);

/** Accounts: Supplier payments, GST and Profit & Loss. The figures come from Books. */
class AdminAccountsController
{
    // ── Supplier payments ─────────────────────────────────────────────────────

    /** Tab "to_pay": suppliers we owe. Tab "payments": what was paid. */
    public function suppliers(Request $r): void
    {
        $t = Vv::tenant(); $q = trim((string)$r->query('search', '')); $l = Vv::like($q);
        $bal = '(SELECT COALESCE(SUM(l.amount), 0) FROM mptv_vendor_ledger l WHERE l.vendor_id = v.id AND l.tenant_id = v.tenant_id)';
        $owe = Database::fetch("SELECT COUNT(*) AS n, COALESCE(SUM(b), 0) AS v FROM (SELECT $bal AS b FROM mptv_vendors v WHERE v.tenant_id = ?) z WHERE b > 0.004", [$t]);
        $sum = ['owe' => (float)$owe['v'], 'suppliers' => (int)$owe['n'], 'paid_month' => (float)Database::fetch("SELECT COALESCE(-SUM(amount), 0) AS v FROM mptv_vendor_ledger WHERE tenant_id = ? AND kind = 'payment' AND entry_date >= ?", [$t, date('Y-m-01')])['v']];
        if ($r->query('tab', 'to_pay') === 'to_pay') {
            $w = "FROM mptv_vendors v WHERE v.tenant_id = ? AND $bal > 0.004"; $p = [$t]; $last = "(SELECT MAX(y.entry_date) FROM mptv_vendor_ledger y WHERE y.vendor_id = v.id AND y.kind = 'payment' AND y.amount < 0)";
            if ($q !== '') { $w .= ' AND (v.name LIKE ? OR v.phone LIKE ? OR v.vendor_code LIKE ?)'; array_push($p, $l, $l, $l); }
            [$rows, $page] = ListQuery::run($r, "v.id, v.name, v.vendor_code, v.phone, $bal AS balance, $last AS last_paid", $w, $p, ['name' => 'v.name', 'balance' => $bal, 'last' => $last], 'balance', 'desc');
            Response::paginated(array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'balance' => (float)$x['balance']] + $x, $rows), $page, 200, $sum);
        }
        $w = "FROM mptv_vendor_ledger l JOIN mptv_vendors v ON v.id = l.vendor_id LEFT JOIN purchase_requests o ON o.id = l.purchase_request_id LEFT JOIN users u ON u.user_id = l.created_by WHERE l.tenant_id = ? AND l.kind = 'payment' AND l.amount < 0"; $p = [$t];
        if ($v = (int)$r->query('vendor_id', 0)) { $w .= ' AND l.vendor_id = ?'; $p[] = $v; }
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) if (Vv::isDate($d = (string)$r->query($k, ''))) { $w .= " AND l.entry_date $op ?"; $p[] = $d; }
        if ($q !== '') { $w .= ' AND (v.name LIKE ? OR l.reference LIKE ? OR o.po_number LIKE ? OR o.pr_number LIKE ?)'; array_push($p, $l, $l, $l, $l); }
        [$rows, $page] = ListQuery::run($r, "l.id, l.vendor_id, v.name, l.entry_date, -l.amount AS amount, l.payment_method, l.reference, l.notes, COALESCE(NULLIF(o.po_number, ''), o.pr_number) AS order_no, u.name AS by_name, (SELECT a.name FROM money_entries e JOIN money_accounts a ON a.id = e.account_id WHERE e.source = 'supplier_payment' AND e.source_id = l.id AND e.reversal_of IS NULL LIMIT 1) AS account,
            EXISTS (SELECT 1 FROM money_entries e WHERE e.source = 'supplier_payment' AND e.source_id = l.id AND e.reversal_of IS NOT NULL) AS cancelled", $w, $p, ['date' => 'l.entry_date', 'name' => 'v.name', 'amount' => '-l.amount'], 'date', 'desc');
        Response::paginated(array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'vendor_id' => (int)$x['vendor_id'], 'amount' => (float)$x['amount'], 'cancelled' => (bool)$x['cancelled']] + $x, $rows), $page, 200, $sum);
    }

    /** What the payment form needs: what we owe one supplier, and for which orders. */
    public function supplier(Request $r): void
    {
        $id = (int)$r->param('id'); $v = Vv::find('mptv_vendors', $id, 'Supplier');
        $total = '(SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) FROM purchase_request_items i WHERE i.purchase_request_id = q.id)'; $paid = "(SELECT COALESCE(SUM(-l.amount), 0) FROM mptv_vendor_ledger l WHERE l.purchase_request_id = q.id AND l.kind = 'payment')";
        $rows = Database::fetchAll("SELECT id, no AS pr_number, request_date, total - paid AS outstanding FROM (SELECT q.id, COALESCE(NULLIF(q.po_number, ''), q.pr_number) AS no, q.request_date, $total AS total, $paid AS paid FROM purchase_requests q WHERE q.vendor_id = ? AND q.tenant_id = ? AND q.status IN ('approved','partially_received','purchased')) z WHERE total - paid > 0.004 ORDER BY request_date DESC, id DESC", [$id, Vv::tenant()]);
        Response::success(['id' => $id, 'name' => $v['name'], 'balance' => round((float)Database::fetch('SELECT COALESCE(SUM(amount), 0) AS v FROM mptv_vendor_ledger WHERE vendor_id = ? AND tenant_id = ?', [$id, Vv::tenant()])['v'], 2), 'purchases' => array_map(static fn(array $x): array => ['id' => (int)$x['id'], 'outstanding' => round((float)$x['outstanding'], 2)] + $x, $rows)]);
    }

    public function cancelPayment(Request $r): void { VendorLedger::unpay($r, (int)$r->param('id'), Vv::text($r->body(), 'reason', 'Reason', 200, true)); Response::success(null, 'Payment cancelled'); }

    // ── GST ───────────────────────────────────────────────────────────────────

    public function gst(Request $r): void
    {
        [$from, $to] = Vv::range($r, date('Y-m-01'), date('Y-m-t')); if (Vv::days($from, $to) > 400) Response::error('Choose at most one year', 422);
        $sold = Books::sold($from, $to); $bought = Books::bought($from, $to); [$y1, $y2] = Books::year($to); $months = [];
        // The whole year in one reading, then laid out by month.
        $ys = Books::sold($y1, $y2); $yb = Books::bought($y1, $y2); $of = static fn(array $rows, string $m): array => array_filter($rows, static fn($x) => str_starts_with($x['date'], $m));
        foreach (Books::months($y1, $y2) as [$a]) { $m = substr($a, 0, 7); $months[] = ['month' => $a, 'sold' => $ys === null ? null : Books::total($of($ys['rows'], $m)), 'bought' => Books::total($of($yb, $m))]; }
        $waiting = Database::count("SELECT COUNT(*) AS cnt FROM purchase_requests WHERE tenant_id = ? AND status = 'partially_received'", [Vv::tenant()]);
        Response::success(['from' => $from, 'to' => $to, 'year' => [$y1, $y2], 'covers' => Vv::setting('gst_bill_covers') ?: null, 'rate' => (float)Vv::setting('gst_rate', '18'), 'state' => Vv::setting('mptv_place_of_supply', '33'), 'gstin' => Vv::setting('gstin'), 'sac' => Vv::setting('recharge_sac'),
            'sold' => $sold['rows'] ?? null, 'missing_share' => array_values(array_unique([...($sold['missing'] ?? []), ...($ys['missing'] ?? [])])), 'bought' => $bought, 'waiting_orders' => $waiting, 'hsn' => $sold === null ? null : Books::hsn($sold['rows']), 'totals' => ['sold' => $sold === null ? null : Books::total($sold['rows']), 'bought' => Books::total($bought)], 'months' => $months]);
    }

    // ── Profit & Loss ─────────────────────────────────────────────────────────

    public function profit(Request $r): void
    {
        [$from, $to] = Vv::range($r, date('Y-m-01'), date('Y-m-t')); if (Vv::days($from, $to) > 400) Response::error('Choose at most one year', 422);
        [$y1, $y2] = Books::year($to); $months = [];
        foreach (Books::months($y1, $y2) as [$a, $b]) { $x = Books::profit($a, $b); $months[] = ['month' => $a] + array_intersect_key($x, array_flip(['collected', 'total_income', 'total_costs', 'profit', 'missing'])); }
        Response::success(Books::profit($from, $to) + ['year' => [$y1, $y2], 'months' => $months]);
    }
}
