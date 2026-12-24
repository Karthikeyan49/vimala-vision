<?php
declare(strict_types=1);

/**
 * SL-a Customers and the customer 360.
 *
 *   GET /customers                    customers, institutions and the parties that are billed for a school, with
 *                                     outstanding, overdue, credit limit used, last order and sales this financial year
 *   GET /customers/{id}               the 360: profile, credit position, figures, contacts, schools billed
 *   GET /customers/{id}/orders        paged tabs of the 360
 *   GET /customers/{id}/deliveries
 *   GET /customers/{id}/ledger        invoices, credit notes and receipts, newest first
 *   GET /customers/{id}/price-rules   the rules written for this party
 *
 * Editing the profile uses the shared party form (PUT /parties/{id}) from this screen's Edit profile; the credit figures come from CreditControl, so the list,
 * the 360 and the order check always agree.
 */
class CustomerController
{
    private const SORT = ['name' => 'p.name', 'outstanding' => 'outstanding', 'overdue' => 'overdue', 'limit' => 'p.credit_limit', 'used' => 'used_pct', 'last_order' => '(' . self::LAST_ORDER . ' IS NULL) ASC, ' . self::LAST_ORDER, 'sales' => 'sales_fy', 'code' => 'p.code'];

    /** A customer is a party sold to: a customer, an institution, a school, or the party a school is billed to. */
    private const BASE = "(p.is_customer = 1 OR p.is_institution = 1 OR p.is_school = 1 OR p.id IN (SELECT s.party_id FROM schools s WHERE s.party_id IS NOT NULL))";
    private const INSTITUTION = "(p.is_institution = 1 OR p.is_school = 1 OR p.id IN (SELECT s.party_id FROM schools s WHERE s.party_id IS NOT NULL))";
    private const LAST_ORDER = "(SELECT MAX(so.order_date) FROM sales_orders so WHERE so.party_id = p.id AND so.status <> 'cancelled')";

    /** Sales this financial year: invoices less credit notes, and counter bills billed to the party. */
    private static function salesSql(string $from): string
    {
        return "((SELECT COALESCE(SUM(IF(i.doc_type = 'credit_note', -i.total, i.total)),0) FROM invoices i WHERE i.party_id = p.id AND i.status <> 'cancelled' AND i.source_type <> 'pos_bill' AND i.invoice_date >= '$from'
                 AND NOT (i.source_type = 'sales_return' AND EXISTS (SELECT 1 FROM sales_returns r WHERE r.id = i.source_id AND r.source_type = 'pos_bill')))
               + (SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b WHERE b.party_id = p.id AND b.status <> 'void' AND b.billed_at >= '$from')
               - (SELECT COALESCE(SUM(COALESCE((SELECT SUM(JSON_VALUE(x.money_snapshot, '$.total')) FROM sales_return_lines x WHERE x.return_id = r.id), 0) - r.offer_clawback),0) FROM sales_returns r JOIN pos_bills b ON b.id = r.source_id
                   WHERE r.source_type = 'pos_bill' AND b.party_id = p.id AND (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%') AND r.return_date >= '$from'))";
    }

    // GET /customers?tab=all|institutions|over_limit|overdue|inactive&search=
    public function index(Request $request): void
    {
        $fy = CreditControl::fyStart();
        $exposure = CreditControl::exposureSql('p');
        $overdue = CreditControl::overdueSql('p');
        $inactive = "(p.is_active = 0 OR (" . self::LAST_ORDER . " IS NOT NULL AND " . self::LAST_ORDER . " < DATE_SUB(CURDATE(), INTERVAL 365 DAY)))";
        $tab = (string)$request->query('tab', 'all');
        $where = ' WHERE ' . self::BASE;
        $params = [];
        if ($tab === 'inactive') $where .= " AND $inactive";
        else $where .= ' AND p.is_active = 1';
        if ($tab === 'institutions') $where .= ' AND ' . self::INSTITUTION;
        if ($tab === 'over_limit') $where .= " AND p.credit_limit > 0 AND $exposure > p.credit_limit + 0.004";
        if ($tab === 'overdue') $where .= " AND $overdue > 0.004";
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (p.name LIKE ? OR p.code LIKE ? OR p.mobile LIKE ? OR p.gstin LIKE ? OR p.city LIKE ? OR p.contact_person LIKE ?)'; array_push($params, ...array_fill(0, 6, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            "p.id, p.code, p.name, p.mobile, p.city, p.gstin, p.is_active, p.is_institution, p.is_school, p.credit_limit, p.credit_days,
             " . CreditControl::outstandingSql('p') . " AS outstanding, $overdue AS overdue, " . CreditControl::overdueDaysSql('p') . " AS overdue_days, $exposure AS exposure,
             IF(p.credit_limit > 0, ROUND($exposure / p.credit_limit * 100, 1), NULL) AS used_pct,
             " . self::LAST_ORDER . " AS last_order_date, " . self::salesSql($fy) . " AS sales_fy,
             (SELECT COUNT(*) FROM sales_orders so WHERE so.party_id = p.id AND so.status IN ('confirmed','to_produce','ready','part_dispatched','credit_hold')) AS open_orders",
            'FROM parties p' . $where, $params, self::SORT, 'name', 'asc', '', 'FROM parties p' . $where);
        $rows = array_map(function ($r) {
            $r['over_limit'] = $r['credit_limit'] !== null && (float)$r['credit_limit'] > 0 && (float)$r['exposure'] > (float)$r['credit_limit'] + 0.004;
            return $r;
        }, $rows);
        $c = Database::fetch(
            "SELECT SUM(p.is_active = 1) AS a, SUM(p.is_active = 1 AND " . self::INSTITUTION . ") AS inst,
                    SUM(p.is_active = 1 AND p.credit_limit > 0 AND $exposure > p.credit_limit + 0.004) AS over_limit, SUM(p.is_active = 1 AND $overdue > 0.004) AS overdue, SUM($inactive) AS inactive
               FROM parties p WHERE " . self::BASE);
        Response::paginated(Cast::rows($rows, ['credit_limit', 'outstanding', 'overdue', 'exposure', 'used_pct', 'sales_fy'], ['is_active', 'is_institution', 'is_school', 'over_limit'], ['credit_days', 'overdue_days', 'open_orders']), $pg, 200, [
            'summary' => ['counts' => ['all' => (int)$c['a'], 'institutions' => (int)$c['inst'], 'over_limit' => (int)$c['over_limit'], 'overdue' => (int)$c['overdue'], 'inactive' => (int)$c['inactive']], 'fy_start' => $fy],
        ]);
    }

    // GET /customers/{id}
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $p = Database::fetch('SELECT p.* FROM parties p WHERE p.id = ? AND ' . self::BASE, [$id]);
        if (!$p) throw AppException::notFound('Customer');
        $fy = CreditControl::fyStart();
        $credit = CreditControl::check($id, 0.0);
        $pos = CreditControl::position($id);
        $row = Database::fetch(
            'SELECT ' . self::LAST_ORDER . ' AS last_order_date, ' . self::salesSql($fy) . ' AS sales_fy,
                    (SELECT COALESCE(SUM(IF(i.doc_type = \'credit_note\', -i.total, i.total)),0) FROM invoices i WHERE i.party_id = p.id AND i.status <> \'cancelled\') AS sales_lifetime,
                    (SELECT COUNT(*) FROM sales_orders so WHERE so.party_id = p.id AND so.status IN (\'confirmed\',\'to_produce\',\'ready\',\'part_dispatched\',\'credit_hold\')) AS open_orders,
                    (SELECT COUNT(*) FROM sales_orders so WHERE so.party_id = p.id AND so.status = \'credit_hold\') AS held_orders,
                    (SELECT COUNT(*) FROM sales_orders so WHERE so.party_id = p.id AND so.status <> \'cancelled\' AND so.order_date >= \'' . $fy . '\') AS orders_fy,
                    (SELECT COUNT(*) FROM invoices i WHERE i.party_id = p.id AND i.doc_type = \'sales\' AND i.status IN (\'unpaid\',\'part_paid\')) AS open_invoices,
                    (SELECT MAX(pay.payment_date) FROM payments pay WHERE pay.party_id = p.id AND pay.direction = \'in\' AND pay.status = \'posted\') AS last_receipt_date
               FROM parties p WHERE p.id = ?', [$id]);
        $state = Gst::stateOf($p['state_code'] ?? null, $p['gstin'] ?? null);
        $profile = Cast::row($p, ['credit_limit', 'tds_rate', 'opening_balance'], ['is_active', 'is_customer', 'is_school', 'is_institution', 'is_supplier'], ['credit_days', 'version']);
        $profile['state_code'] = $state;
        $profile['state_label'] = Gst::stateLabel($state ?? Gst::businessState());
        $profile['state_known'] = $state !== null;
        $profile['place_of_supply'] = Gst::placeOfSupply($p['state_code'] ?? null, $p['gstin'] ?? null);
        unset($profile['bank_account']);   // bank details of the customer are for Accounts; the 360 does not show them
        Response::success([
            'profile' => $profile,
            'contacts' => Cast::rows(Database::fetchAll('SELECT id, name, designation, phone, email, is_primary FROM party_contacts WHERE party_id = ? ORDER BY is_primary DESC, name', [$id]), [], ['is_primary'], ['id']),
            'schools' => Cast::rows(Database::fetchAll('SELECT id, code, name, season, is_active FROM schools WHERE party_id = ? ORDER BY name', [$id]), [], ['is_active'], ['id']),
            'credit' => $credit,
            'stats' => [
                'outstanding' => $pos['outstanding'], 'overdue' => $pos['overdue'], 'overdue_days' => $pos['overdue_days'], 'exposure' => $pos['exposure'], 'open_orders_value' => $pos['open_orders'],
                'unallocated_receipts' => $pos['unallocated'], 'credit_notes' => $pos['credit_notes'], 'opening_balance' => $pos['opening'],
                'credit_limit' => $pos['credit_limit'] && $pos['credit_limit'] > 0 ? $pos['credit_limit'] : null,
                'used_pct' => $pos['credit_limit'] && $pos['credit_limit'] > 0 ? round($pos['exposure'] / $pos['credit_limit'] * 100, 1) : null,
                'available' => $credit['available'], 'fy_start' => $fy, 'last_order_date' => $row['last_order_date'], 'last_receipt_date' => $row['last_receipt_date'],
                'sales_fy' => round((float)$row['sales_fy'], 2), 'sales_lifetime' => round((float)$row['sales_lifetime'], 2), 'open_orders' => (int)$row['open_orders'], 'held_orders' => (int)$row['held_orders'],
                'orders_fy' => (int)$row['orders_fy'], 'open_invoices' => (int)$row['open_invoices'],
            ],
            'counts' => self::tabCounts($request, $id),
        ]);
    }

    /** The numbers on the tabs of Customer 360 — limited to the asker's locations like the lists behind them (orders, deliveries). */
    private static function tabCounts(Request $request, int $id): array
    {
        $po = [$id];
        $orders = (int)Database::value('SELECT COUNT(*) FROM sales_orders so WHERE so.party_id = ?' . Scope::sql($request->user, 'so.fulfil_location_id', $po), $po);
        $pd = [$id];
        $deliveries = (int)Database::value('SELECT COUNT(*) FROM dispatches d JOIN sales_orders so ON so.id = d.so_id WHERE so.party_id = ?' . Scope::sql($request->user, 'd.location_id', $pd), $pd);
        return [
            'orders' => $orders,
            'deliveries' => $deliveries,
            'documents' => (int)Database::value('SELECT (SELECT COUNT(*) FROM invoices WHERE party_id = ?) + (SELECT COUNT(*) FROM payments WHERE party_id = ? AND direction = \'in\' AND status = \'posted\')', [$id, $id]),
            'price_rules' => (int)Database::value('SELECT COUNT(*) FROM price_rules r WHERE ' . self::PRICE_RULE_OWNER, [$id, $id]),
        ];
    }

    /** A customer's price rules: its own, and the rules set for the schools it is billed for (a school price list looked empty before). */
    private const PRICE_RULE_OWNER = '(r.party_id = ? OR r.school_id IN (SELECT sc.id FROM schools sc WHERE sc.party_id = ?))';

    private function party(Request $request): int
    {
        $id = (int)$request->param('id');
        if (!Database::value('SELECT 1 FROM parties WHERE id = ?', [$id])) throw AppException::notFound('Customer');
        return $id;
    }

    // GET /customers/{id}/orders?status=open|closed
    public function orders(Request $request): void
    {
        $id = $this->party($request);
        $params = [$id];
        $where = ' WHERE so.party_id = ?';
        $st = (string)$request->query('status', '');
        if ($st === 'open') $where .= " AND so.status IN ('confirmed','to_produce','ready','part_dispatched','credit_hold','draft')";
        if ($st === 'closed') $where .= " AND so.status IN ('dispatched','delivered','cancelled')";
        $where .= Scope::sql($request->user, 'so.fulfil_location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'so.id, so.so_no, so.channel, so.order_date, so.required_date, so.status, so.total, sc.name AS school_name, so.revision_no,
             (SELECT SUM(qty) FROM sales_order_lines WHERE so_id = so.id) AS qty, (SELECT SUM(dispatched_qty) FROM sales_order_lines WHERE so_id = so.id) AS dispatched_qty',
            'FROM sales_orders so LEFT JOIN schools sc ON sc.id = so.school_id' . $where, $params, ['date' => 'so.order_date', 'no' => 'so.so_no', 'total' => 'so.total', 'required' => 'so.required_date'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['total', 'qty', 'dispatched_qty'], [], ['revision_no']), $pg);
    }

    // GET /customers/{id}/deliveries
    public function deliveries(Request $request): void
    {
        $id = $this->party($request);
        $params = [$id];
        $where = ' WHERE so.party_id = ?' . Scope::sql($request->user, 'd.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'd.id, d.dispatch_no, d.status, d.dispatch_date, d.packed_at, d.delivered_at, d.check_status, d.vehicle_no, d.lr_no, d.ewb_no, so.so_no, so.id AS so_id, i.id AS invoice_id, i.invoice_no, i.total AS invoice_total,
             tr.name AS transporter_name, (SELECT SUM(qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS qty',
            'FROM dispatches d JOIN sales_orders so ON so.id = d.so_id LEFT JOIN invoices i ON i.id = d.invoice_id LEFT JOIN transporters tr ON tr.id = d.transporter_id' . $where,
            $params, ['date' => 'd.created_at', 'no' => 'd.dispatch_no'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['invoice_total', 'qty'], [], ['so_id', 'invoice_id']), $pg);
    }

    // GET /customers/{id}/ledger?kind=invoice|credit_note|debit_note|receipt
    public function ledger(Request $request): void
    {
        $id = $this->party($request);
        $kind = (string)$request->query('kind', '');
        $inv = "SELECT i.id, i.doc_type AS kind, i.invoice_no AS doc_no, i.invoice_date AS doc_date, i.due_date, i.total, i.paid, i.status, NULL AS method, NULL AS reference FROM invoices i WHERE i.party_id = ?";
        $pay = "SELECT pay.id, 'receipt' AS kind, pay.payment_no AS doc_no, pay.payment_date AS doc_date, NULL AS due_date, pay.amount AS total, NULL AS paid, pay.status, pay.method, pay.reference FROM payments pay WHERE pay.party_id = ? AND pay.direction = 'in'";
        $from = "FROM ($inv UNION ALL $pay) x";
        $params = [$id, $id];
        $where = '';
        if (in_array($kind, ['sales', 'invoice'], true)) $where = " WHERE x.kind = 'sales'";
        elseif ($kind === 'credit_note') $where = " WHERE x.kind = 'credit_note'";
        elseif ($kind === 'debit_note') $where = " WHERE x.kind = 'debit_note'";
        elseif ($kind === 'receipt') $where = " WHERE x.kind = 'receipt'";
        [$rows, $pg] = ListQuery::run($request, 'x.*, GREATEST(x.total - COALESCE(x.paid,0), 0) AS due', $from . $where, $params, ['date' => 'x.doc_date', 'no' => 'x.doc_no', 'total' => 'x.total'], 'date', 'desc', '', null, 'x.id');
        Response::paginated(Cast::rows($rows, ['total', 'paid', 'due'], [], ['id']), $pg);
    }

    // GET /customers/{id}/price-rules
    public function priceRules(Request $request): void
    {
        $id = $this->party($request);
        [$rows, $pg] = ListQuery::run($request,
            "r.id, r.name, r.channel, r.rate, r.min_qty, r.valid_from, r.valid_to, r.tax_included, r.is_active, r.school_id, i.name AS item_name, i.sku, v.size,
             (r.is_active = 1 AND r.valid_from <= CURDATE() AND (r.valid_to IS NULL OR r.valid_to >= CURDATE())) AS is_current",
            'FROM price_rules r JOIN items i ON i.id = r.item_id LEFT JOIN item_variants v ON v.id = r.variant_id WHERE ' . self::PRICE_RULE_OWNER, [$id, $id],
            ['item' => 'i.name', 'rate' => 'r.rate', 'from' => 'r.valid_from'], 'item');
        Response::paginated(Cast::rows($rows, ['rate', 'min_qty'], ['tax_included', 'is_active', 'is_current']), $pg);
    }
}
