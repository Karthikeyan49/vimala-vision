<?php
declare(strict_types=1);

/**
 * PU-a / PU-k Vendors — suppliers and job workers as buyers see them: what we owe them, what is on order,
 * how they deliver, and the 360 view with orders, receipts, bills and debit notes, items and rates.
 *
 *   • payable = open supplier bills minus open debit notes (what we really still owe)
 *   • on-time % = goods receipts on or before the PO's expected date; rejection % = rejected ÷ received (last 12 months)
 *   • an MSME vendor's bill unpaid more than 45 days after its date is flagged (MSMED Act, section 15)
 *   • vendor items: the vendor's own code, MOQ and lead days, with the last PO rate and the best valid quote
 */
class VendorController
{
    public const MSME_DAYS = 45;

    private const SORT = ['name' => 'p.name', 'code' => 'p.code', 'city' => 'p.city', 'payable' => 'payable', 'overdue' => 'overdue', 'open_po' => 'open_po_value', 'last_purchase' => "((SELECT MAX(g.receipt_date) FROM goods_receipts g WHERE g.supplier_id = p.id AND g.status <> 'cancelled') IS NULL) ASC, last_purchase", 'on_time' => 'on_time_pct', 'rejection' => 'rejection_pct'];

    private static function money(Request $request): bool
    {
        return Permission::canAny($request->user, ['purchase.view', 'accounts.view']);
    }

    // GET /vendors?tab=supplier|job_worker|msme|inactive&search=
    public function index(Request $request): void
    {
        $where = ' WHERE (p.is_supplier = 1 OR p.is_job_worker = 1)';
        $params = [];
        $tab = (string)$request->query('tab', '');
        if ($tab === 'inactive') $where .= ' AND p.is_active = 0';
        else {
            $where .= ' AND p.is_active = 1';
            if ($tab === 'supplier') $where .= ' AND p.is_supplier = 1';
            elseif ($tab === 'job_worker') $where .= ' AND p.is_job_worker = 1';
            elseif ($tab === 'msme') $where .= ' AND p.msme_type IS NOT NULL';
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (p.name LIKE ? OR p.code LIKE ? OR p.gstin LIKE ? OR p.mobile LIKE ? OR p.city LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $money = self::money($request);
        $locIds = Scope::locations($request->user);
        $locFilter = $locIds !== null ? ($locIds ? ' IN (' . implode(',', array_map('intval', $locIds)) . ')' : ' IN (-1)') : null;
        $poLoc = $locFilter !== null ? ' AND po.location_id' . $locFilter : '';
        $grnLoc = $locFilter !== null ? ' AND g.location_id' . $locFilter : '';
        $billLoc = $locFilter !== null
            ? " AND EXISTS (SELECT 1 FROM supplier_bills bb LEFT JOIN goods_receipts bg ON bg.id = bb.grn_id LEFT JOIN purchase_orders bp ON bp.id = bb.po_id WHERE bb.id = b.id AND COALESCE(bg.location_id, bp.location_id)$locFilter)"
            : '';
        $dnLoc = $locFilter !== null
            ? " AND EXISTS (SELECT 1 FROM purchase_returns nr WHERE nr.id = d.purchase_return_id AND nr.location_id$locFilter)"
            : '';
        $payableSql = "((SELECT COALESCE(SUM(b.total - b.paid),0) FROM supplier_bills b WHERE b.supplier_id = p.id AND b.status IN ('unpaid','part_paid'){$billLoc})
            - (SELECT COALESCE(SUM(d.total - d.adjusted),0) FROM debit_notes d WHERE d.supplier_id = p.id AND d.status IN ('open','part_adjusted'){$dnLoc}))";
        $overdueSql = "(SELECT COALESCE(SUM(b.total - b.paid),0) FROM supplier_bills b WHERE b.supplier_id = p.id AND b.status IN ('unpaid','part_paid') AND b.due_date < CURDATE(){$billLoc})";
        $select = "p.id, p.code, p.name, p.short_name, p.mobile, p.city, p.gstin, p.state_code, p.is_supplier, p.is_job_worker, p.is_active, p.msme_type, p.lead_days, p.payment_terms, p.credit_days, p.credit_limit, p.gst_registration,
            (p.msme_type IS NOT NULL) AS msme,
            " . ($money ? $payableSql . ' AS payable, ' . $overdueSql . ' AS overdue,' : 'NULL AS payable, NULL AS overdue,') . "
            (SELECT COALESCE(SUM(GREATEST(pl.qty - pl.received_qty, 0) * pl.rate * (1 - pl.discount_pct / 100) * (1 + pl.tax_rate / 100)),0)
               FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE po.supplier_id = p.id AND po.status IN ('ordered','part_received'){$poLoc}) AS open_po_value,
            (SELECT MAX(g.receipt_date) FROM goods_receipts g WHERE g.supplier_id = p.id AND g.status <> 'cancelled'{$grnLoc}) AS last_purchase,
            (ROUND(100 * COALESCE((SELECT SUM(g.receipt_date <= po.expected_date) FROM goods_receipts g JOIN purchase_orders po ON po.id = g.po_id
              WHERE g.supplier_id = p.id AND g.status <> 'cancelled' AND g.receipt_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH){$grnLoc}), 0)
              / NULLIF(
                (SELECT COUNT(*) FROM goods_receipts g JOIN purchase_orders po ON po.id = g.po_id WHERE g.supplier_id = p.id AND g.status <> 'cancelled' AND g.receipt_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH){$grnLoc})
                + (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = p.id AND po.status IN ('ordered','part_received') AND po.expected_date IS NOT NULL AND po.expected_date < CURDATE(){$poLoc})
              , 0), 1)) AS on_time_pct,
            (SELECT ROUND(100 * COALESCE(
                SUM(gl.qty_rejected * gl.rate) / NULLIF(SUM(gl.qty_received * gl.rate), 0),
                SUM(gl.qty_rejected) / NULLIF(SUM(gl.qty_received), 0)
              ), 1) FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
              WHERE g.supplier_id = p.id AND g.status <> 'cancelled' AND gl.qc_status <> 'pending' AND g.receipt_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH){$grnLoc}) AS rejection_pct";
        [$rows, $pg] = ListQuery::run($request, $select, 'FROM parties p' . $where, $params, self::SORT, 'name');
        $creditMap = $money ? self::b1CreditMap(array_map('intval', array_column($rows, 'id')), $request->user) : [];
        foreach ($rows as &$r) {
            $lim = ($r['credit_limit'] !== null && (float)$r['credit_limit'] > 0) ? round((float)$r['credit_limit'], 2) : null;
            if (!$money) {
                $r['credit_limit'] = null;
                $r['credit_used'] = null;
                $r['credit_available'] = null;
            } else {
                $used = $creditMap[(int)$r['id']] ?? 0.0;
                $r['credit_limit'] = $lim;
                $r['credit_used'] = $used;
                $r['credit_available'] = $lim !== null ? round($lim - $used, 2) : null;
            }
        }
        unset($r);
        $c = Database::fetch(
            "SELECT SUM(is_active = 1) AS a, SUM(is_active = 1 AND is_supplier = 1) AS s, SUM(is_active = 1 AND is_job_worker = 1) AS j, SUM(is_active = 1 AND msme_type IS NOT NULL) AS m, SUM(is_active = 0) AS i
               FROM parties WHERE is_supplier = 1 OR is_job_worker = 1"
        );
        Response::paginated(Cast::rows($rows, ['payable', 'overdue', 'open_po_value', 'on_time_pct', 'rejection_pct', 'credit_limit', 'credit_used', 'credit_available'], ['msme', 'is_supplier', 'is_job_worker', 'is_active'], ['lead_days', 'credit_days']), $pg, 200, ['summary' => ['counts' => [
            'all' => (int)$c['a'], 'supplier' => (int)$c['s'], 'job_worker' => (int)$c['j'], 'msme' => (int)$c['m'], 'inactive' => (int)$c['i'],
        ]]]);
    }

    /** Open bills less open debit notes of party alias p — the one "payable" every screen shows. */
    public const PAYABLE_SQL = "((SELECT COALESCE(SUM(b.total - b.paid),0) FROM supplier_bills b WHERE b.supplier_id = p.id AND b.status IN ('unpaid','part_paid'))
        - (SELECT COALESCE(SUM(d.total - d.adjusted),0) FROM debit_notes d WHERE d.supplier_id = p.id AND d.status IN ('open','part_adjusted')))";
    private const OVERDUE_SQL = "(SELECT COALESCE(SUM(b.total - b.paid),0) FROM supplier_bills b WHERE b.supplier_id = p.id AND b.status IN ('unpaid','part_paid') AND b.due_date < CURDATE())";

    /** What we still owe a vendor: open bills less open debit notes (also shown on the Contacts drawer). */
    public static function payableOf(int $partyId): float
    {
        return round((float)Database::value('SELECT ' . self::PAYABLE_SQL . ' FROM parties p WHERE p.id = ?', [$partyId]), 2);
    }

    // GET /vendors/{id}
    public function show(Request $request): void
    {
        $id = $this->vendorId($request);
        $p = self::vendor($id);
        $money = self::money($request);
        $sources = self::dashboardSources($request, $id);
        [$b, $bp] = $sources['bills'];
        [$d, $dp] = $sources['debit_notes'];
        $billStats = Database::fetch("SELECT COUNT(IF(x.open,1,NULL)) AS n, COALESCE(SUM(x.balance),0) AS outstanding,
            COALESCE(SUM(IF(x.open AND x.due_date < CURDATE(),x.balance,0)),0) AS overdue,
            COUNT(IF(x.open AND DATEDIFF(CURDATE(),x.doc_date) > 45,1,NULL)) AS msme_count,
            COALESCE(SUM(IF(x.open AND DATEDIFF(CURDATE(),x.doc_date) > 45,x.balance,0)),0) AS msme_amount,
            COALESCE(MAX(IF(x.open,DATEDIFF(CURDATE(),x.doc_date),0)),0) AS oldest FROM ($b) x", $bp);
        $dnOpen = (float)Database::value("SELECT COALESCE(SUM(x.balance),0) FROM ($d) x WHERE x.open = 1", $dp);
        $stats = [
            'open_bills' => (int)$billStats['n'], 'bills_outstanding' => $money ? round((float)$billStats['outstanding'],2) : null,
            'debit_notes_open' => $money ? round($dnOpen,2) : null,
            'payable' => $money ? round((float)$billStats['outstanding'] - $dnOpen,2) : null,
            'overdue' => $money ? round((float)$billStats['overdue'],2) : null,
            'credit' => $money ? self::scopedCredit($request, $id) : null,
            'fy_start' => self::fyStart(),
        ];
        $pp = [$id];
        $ps = Scope::sql($request->user, 'po.location_id', $pp);
        $po = Database::fetch("SELECT COUNT(DISTINCT po.id) AS n,
            COALESCE(SUM(GREATEST(pl.qty - pl.received_qty,0) * pl.rate * (1 - pl.discount_pct / 100) * (1 + pl.tax_rate / 100)),0) AS v
            FROM purchase_orders po JOIN purchase_order_lines pl ON pl.po_id = po.id
            WHERE po.supplier_id = ? AND po.status IN ('ordered','part_received') $ps", $pp);
        $stats['open_pos'] = (int)$po['n'];
        $stats['open_po_value'] = $money ? round((float)$po['v'],2) : 0;
        [$g, $gp] = $sources['receipts'];
        $stats['purchases_fy'] = $money ? round((float)Database::value("SELECT COALESCE(SUM(x.value),0) FROM ($g) x WHERE x.doc_date >= ?", [...$gp, $stats['fy_start']]),2) : 0;
        $stats['last_purchase'] = Database::value("SELECT MAX(x.doc_date) FROM ($g) x", $gp);
        [$r, $rp] = $sources['returns'];
        $stats['returns_value'] = $money ? round((float)Database::value("SELECT COALESCE(SUM(x.value),0) FROM ($r) x WHERE x.status IN ('dispatched','credited','awaiting_replacement','replaced') AND x.doc_date >= DATE_SUB(CURDATE(),INTERVAL 12 MONTH)", $rp),2) : 0;
        $rep = Database::fetch("SELECT COUNT(*) AS cnt, COALESCE(SUM(x.value),0) AS val FROM ($r) x WHERE x.status = 'awaiting_replacement'", $rp);
        $stats['open_replacements_count'] = (int)($rep['cnt'] ?? 0);
        $stats['open_replacements_value'] = $money ? round((float)($rep['val'] ?? 0), 2) : 0;
        $stats += self::performance($id, 12, $request->user);
        $warnings = [];
        $msme = null;
        if ($p['msme_type'] !== null && $money) {
            $msme = ['days' => self::MSME_DAYS, 'count' => (int)$billStats['msme_count'], 'amount' => round((float)$billStats['msme_amount'],2), 'oldest_days' => (int)$billStats['oldest']];
            if ($msme['count'] > 0) $warnings[] = sprintf('%d bill%s from this %s supplier %s unpaid for more than %d days (₹%s). The MSMED Act expects payment within %d days.',
                $msme['count'], $msme['count'] === 1 ? '' : 's', $p['msme_type'], $msme['count'] === 1 ? 'is' : 'are', self::MSME_DAYS, number_format($msme['amount'],2), self::MSME_DAYS);
        }
        $stats['msme_overdue'] = $msme;
        if ($p['gstin'] === null && $p['gst_registration'] === 'unregistered' && $stats['purchases_fy'] > 0) $warnings[] = 'This supplier has no GSTIN, so no GST input credit is available on what is bought from them.';
        if ($p['bank_account'] === null && $p['is_active']) $warnings[] = 'No bank account is saved for this supplier.';
        Response::success([
            'party' => $p, 'contacts' => PartyController::contactsOf($id), 'stats' => $stats, 'warnings' => $warnings,
            'place_of_supply' => Gst::placeOfSupply($p['state_code'], $p['gstin']), 'state_label' => Gst::stateLabel(Gst::stateOf($p['state_code'], $p['gstin'])),
        ]);
    }

    /** Credit exposure uses the same location-filtered bills and POs as the dashboard (less open DNs & unallocated advances). */
    private static function scopedCredit(Request $request, int $id): array
    {
        if (Scope::locations($request->user) === null) return self::b1CreditSummary($id);
        $p = self::vendor($id);
        $sources = self::dashboardSources($request, $id);
        [$b, $bp] = $sources['bills'];
        $bill = Database::fetch("SELECT COALESCE(SUM(x.balance),0) AS outstanding,
            COALESCE(SUM(IF(x.due_date < CURDATE(),x.balance,0)),0) AS overdue FROM ($b) x WHERE x.open = 1", $bp);
        [$d, $dp] = $sources['debit_notes'];
        $openDns = round((float)Database::value("SELECT COALESCE(SUM(x.balance),0) FROM ($d) x WHERE x.open = 1", $dp), 2);
        $params = [$id];
        $scope = Scope::sql($request->user, 'po.location_id', $params);
        $unbilled = round((float)Database::value("SELECT COALESCE(SUM(GREATEST(po.total - COALESCE((SELECT SUM(b.total) FROM supplier_bills b WHERE b.po_id = po.id AND b.status <> 'cancelled'),0),0)),0)
            FROM purchase_orders po WHERE po.supplier_id = ? AND po.status IN ('ordered','part_received','received') $scope", $params), 2);
        $pp = [$id];
        $pScope = Scope::sql($request->user, 'p.location_id', $pp);
        $unallocAdv = round((float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(p.amount
                - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0)
                - COALESCE((SELECT SUM(rf.amount) FROM payments rf WHERE rf.refund_of_id = p.id AND rf.status = 'posted'), 0), 0)), 0)
               FROM payments p
              WHERE p.party_id = ? AND p.direction = 'out' AND p.status = 'posted' AND p.refund_of_id IS NULL $pScope",
            $pp
        ), 2);
        $limit = $p['credit_limit'] !== null && $p['credit_limit'] > 0 ? $p['credit_limit'] : null;
        $used = round(max(0.0, (float)$bill['outstanding'] + $unbilled - $openDns - $unallocAdv), 2);
        return [
            'limit' => $limit, 'used' => $used, 'available' => $limit !== null ? round($limit - $used, 2) : null,
            'open_bills' => round((float)$bill['outstanding'], 2), 'unbilled_pos' => $unbilled,
            'open_debit_notes' => $openDns, 'unallocated_advances' => $unallocAdv,
            'overdue' => round((float)$bill['overdue'], 2), 'credit_days' => $p['credit_days'],
        ];
    }

    // GET /vendors/{id}/orders
    public function orders(Request $request): void
    {
        $id = $this->vendorId($request);
        $params = [$id];
        $where = ' WHERE po.supplier_id = ?' . Scope::sql($request->user, 'po.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "po.id, po.po_no, po.po_date, po.expected_date, po.status, po.total, po.revision, l.name AS location_name,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id WHERE pl.po_id = po.id) AS uoms,
             (SELECT COALESCE(SUM(pl.qty),0) FROM purchase_order_lines pl WHERE pl.po_id = po.id) AS ordered_qty,
             (SELECT COALESCE(SUM(pl.received_qty),0) FROM purchase_order_lines pl WHERE pl.po_id = po.id) AS received_qty,
             (po.status IN ('ordered','part_received') AND po.expected_date < CURDATE()) AS overdue",
            'FROM purchase_orders po JOIN locations l ON l.id = po.location_id' . $where, $params,
            ['date' => 'po.po_date', 'po_no' => 'po.po_no', 'total' => 'po.total', 'status' => 'po.status', 'eta' => '(po.expected_date IS NULL) ASC, po.expected_date'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['total', 'ordered_qty', 'received_qty'], ['overdue'], ['revision']), $pg);
    }

    // GET /vendors/{id}/receipts
    public function receipts(Request $request): void
    {
        $id = $this->vendorId($request);
        $params = [$id];
        $where = ' WHERE g.supplier_id = ?' . Scope::sql($request->user, 'g.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "g.id, g.grn_no, g.receipt_date, g.status, g.supplier_bill_no, g.po_id, po.po_no, (g.po_id IS NULL) AS direct, l.name AS location_name,
             (po.expected_date IS NOT NULL AND g.receipt_date > po.expected_date) AS late,
             IF(po.expected_date IS NULL, NULL, GREATEST(DATEDIFF(g.receipt_date, po.expected_date), 0)) AS days_late,
             (SELECT GROUP_CONCAT(DISTINCT i.uom) FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id WHERE gl.grn_id = g.id) AS uoms,
             (SELECT COALESCE(SUM(gl.qty_received),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS received,
             (SELECT COALESCE(SUM(gl.qty_rejected),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS rejected,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS taxable_value,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate * (1 + gl.tax_rate / 100)),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS value_with_gst,
             (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate * (1 + gl.tax_rate / 100)),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS value",
            'FROM goods_receipts g LEFT JOIN purchase_orders po ON po.id = g.po_id JOIN locations l ON l.id = g.location_id' . $where, $params,
            ['date' => 'g.receipt_date', 'grn_no' => 'g.grn_no', 'value' => 'value'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['received', 'rejected', 'taxable_value', 'value_with_gst', 'value'], ['direct', 'late'], ['po_id', 'days_late']), $pg);
    }

    // GET /vendors/{id}/bills — supplier bills and debit notes, newest first (a debit note is negative).
    public function bills(Request $request): void
    {
        $id = $this->vendorId($request);
        $p = self::vendor($id);
        $s = self::dashboardSources($request, $id);
        $sql = $s['bills'][0] . ' UNION ALL ' . $s['debit_notes'][0];
        $params = array_merge($s['bills'][1], $s['debit_notes'][1]);
        $msme = $p['msme_type'] !== null ? 1 : 0;
        [$rows, $pg] = ListQuery::run($request,
            "CONCAT(x.kind,x.id) AS uid, x.kind, x.id, x.ref_no AS doc_no, x.doc_date, x.due_date,
            x.value AS total, (x.value - x.balance) AS settled, IF(x.kind = 'debit_note',-x.balance,x.balance) AS balance, x.status,
            (x.kind = 'bill' AND $msme = 1 AND x.open = 1 AND DATEDIFF(CURDATE(),x.doc_date) > 45) AS msme_overdue,
            (x.kind = 'bill' AND x.open = 1 AND x.due_date < CURDATE()) AS overdue",
            "FROM ($sql) x", $params, ['date' => 'x.doc_date', 'doc_no' => 'x.ref_no', 'total' => 'x.value', 'status' => 'x.status'],
            'date', 'desc', '', null, 'x.kind, x.id');
        Response::paginated(Cast::rows($rows, ['total','settled','balance'], ['msme_overdue','overdue']), $pg);
    }

    // GET /vendors/{id}/items
    public function items(Request $request): void
    {
        $id = $this->vendorId($request);
        [$rows, $pg] = ListQuery::run($request,
            'vi.id, vi.variant_id, vi.vendor_sku, vi.moq, vi.lead_days, vi.preferred, vi.notes, vi.pack_name, vi.pack_qty, vi.purchase_uom, vi.conversion_factor, ' . Stock::LABEL_SQL . " AS label, v.variant_sku, i.uom,
             (SELECT pl.rate * (1 - pl.discount_pct / 100) FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
               WHERE po.supplier_id = vi.supplier_id AND pl.variant_id = vi.variant_id AND po.status IN ('ordered','part_received','received','closed') ORDER BY po.po_date DESC, po.id DESC LIMIT 1) AS last_rate,
             (SELECT po.po_date FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
               WHERE po.supplier_id = vi.supplier_id AND pl.variant_id = vi.variant_id AND po.status IN ('ordered','part_received','received','closed') ORDER BY po.po_date DESC, po.id DESC LIMIT 1) AS last_po_date",
            'FROM vendor_items vi JOIN item_variants v ON v.id = vi.variant_id JOIN items i ON i.id = v.item_id WHERE vi.supplier_id = ?', [$id],
            ['label' => 'i.name', 'last_po' => "((SELECT po.po_date FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE po.supplier_id = vi.supplier_id AND pl.variant_id = vi.variant_id AND po.status IN ('ordered','part_received','received','closed') ORDER BY po.po_date DESC, po.id DESC LIMIT 1) IS NULL) ASC, last_po_date", 'preferred' => 'vi.preferred'], 'label');
        foreach ($rows as &$r) {
            $r['best_quote'] = PurchaseRates::bestQuote($id, (int)$r['variant_id']);
            $lp = PurchaseRates::lastPurchase($id, (int)$r['variant_id']);
            if ($lp) {
                $r['last_rate'] = $lp['net_rate'];
                $r['last_po_date'] = $lp['doc_date'];
                $r['last_rate_source'] = $lp['source'];
            } else {
                $r['last_rate_source'] = null;
            }
        }
        unset($r);
        Response::paginated(Cast::rows($rows, ['moq', 'last_rate', 'pack_qty', 'conversion_factor'], ['preferred'], ['variant_id', 'lead_days']), $pg);
    }

    // POST /vendors/{id}/items { variant_id, vendor_sku?, moq?, lead_days?, preferred?, notes? }
    public function addItem(Request $request): void
    {
        $id = $this->vendorId($request);
        $d = $this->readItem($request, true);
        $row = Database::transaction(function () use ($request, $id, $d) {
            Stock::variant($d['variant_id']);
            if (Database::value('SELECT 1 FROM vendor_items WHERE supplier_id = ? AND variant_id = ?', [$id, $d['variant_id']])) {
                throw AppException::conflict('This item is already on the supplier\'s list. Edit it instead.');
            }
            $iid = Database::insert('vendor_items', ['supplier_id' => $id] + $d);
            Audit::log($request, 'vendor_item_added', 'vendor_items', $iid, null, $d + ['supplier_id' => $id]);
            return self::item($iid);
        });
        Response::success($row, 'Item added to the supplier', 201);
    }

    // PUT /vendors/{id}/items/{itemId}
    public function updateItem(Request $request): void
    {
        $id = $this->vendorId($request);
        $iid = (int)$request->param('itemId');
        $d = $this->readItem($request, false);
        $row = Database::transaction(function () use ($request, $id, $iid, $d) {
            $old = Database::fetch('SELECT * FROM vendor_items WHERE id = ? AND supplier_id = ? FOR UPDATE', [$iid, $id]);
            if (!$old) throw AppException::notFound('Supplier item');
            if ($d['pack_qty'] !== null) Stock::assertWholeUnits(Stock::variant((int)$old['variant_id']), $d['pack_qty']);
            if ($d['conversion_factor'] !== null) Stock::assertWholeUnits(Stock::variant((int)$old['variant_id']), $d['conversion_factor']);
            EditVersion::claim('vendor_items', $iid, EditVersion::from($request->body()), 'This supplier item');
            Database::update('vendor_items', $d, ['id' => $iid]);
            Audit::log($request, 'vendor_item_updated', 'vendor_items', $iid, $old, $d);
            return self::item($iid);
        });
        Response::success($row, 'Supplier item saved');
    }

    // DELETE /vendors/{id}/items/{itemId}
    public function removeItem(Request $request): void
    {
        $id = $this->vendorId($request);
        $iid = (int)$request->param('itemId');
        Database::transaction(function () use ($request, $id, $iid) {
            $old = Database::fetch('SELECT * FROM vendor_items WHERE id = ? AND supplier_id = ? FOR UPDATE', [$iid, $id]);
            if (!$old) throw AppException::notFound('Supplier item');
            Database::execute('DELETE FROM vendor_items WHERE id = ?', [$iid]);
            Audit::log($request, 'vendor_item_removed', 'vendor_items', $iid, $old, null);
        });
        Response::success(null, 'Removed from the supplier\'s list');
    }

    // GET /vendors/{id}/performance — the last 12 months, month by month.
    public function monthly(Request $request): void
    {
        $id = $this->vendorId($request);
        $months = [];
        for ($i = 11; $i >= 0; $i--) {
            $m = date('Y-m', strtotime(date('Y-m-01') . " -$i months"));
            $months[$m] = ['month' => $m, 'pos' => 0, 'po_value' => 0.0, 'receipts' => 0, 'on_time' => 0, 'late' => 0, 'overdue_open_pos' => 0, 'delay_days' => 0,
                'received_qty' => 0.0, 'rejected_qty' => 0.0, 'purchase_value' => 0.0, 'returned_value' => 0.0, 'payment_value' => 0.0];
        }
        $from = array_key_first($months) . '-01';
        $sources = self::dashboardSources($request, $id);
        foreach (['orders' => 'po_value', 'receipts' => 'purchase_value', 'returns' => 'returned_value', 'payments' => 'payment_value'] as $key => $field) {
            [$sql, $params] = $sources[$key];
            $filter = $key === 'orders' ? " AND x.status <> 'draft'" : ($key === 'returns' ? " AND x.status IN ('dispatched','credited','awaiting_replacement','replaced')" : '');
            foreach (Database::fetchAll("SELECT DATE_FORMAT(x.doc_date,'%Y-%m') AS m, COUNT(*) AS n, COALESCE(SUM(x.value),0) AS v
                FROM ($sql) x WHERE x.doc_date >= ? $filter GROUP BY m", [...$params, $from]) as $r) {
                if (!isset($months[$r['m']])) continue;
                $months[$r['m']][$field] = round((float)$r['v'],2);
                if ($key === 'orders') $months[$r['m']]['pos'] = (int)$r['n'];
            }
        }
        $params = [$id, $from];
        $scope = Scope::sql($request->user, 'g.location_id', $params);
        foreach (Database::fetchAll("SELECT DATE_FORMAT(g.receipt_date,'%Y-%m') AS m, COUNT(*) AS n,
            COALESCE(SUM(g.receipt_date <= po.expected_date),0) AS ok, COALESCE(SUM(g.receipt_date > po.expected_date),0) AS late,
            COALESCE(SUM(GREATEST(DATEDIFF(g.receipt_date,po.expected_date),0)),0) AS delay
            FROM goods_receipts g JOIN purchase_orders po ON po.id = g.po_id
            WHERE g.supplier_id = ? AND g.receipt_date >= ? AND g.status <> 'cancelled' $scope GROUP BY m", $params) as $r) {
            if (!isset($months[$r['m']])) continue;
            $months[$r['m']]['receipts'] = (int)$r['n']; $months[$r['m']]['on_time'] = (int)$r['ok'];
            $months[$r['m']]['late'] = (int)$r['late']; $months[$r['m']]['delay_days'] = (int)$r['delay'];
        }
        foreach (Database::fetchAll("SELECT DATE_FORMAT(g.receipt_date,'%Y-%m') AS m,
            COALESCE(SUM(IF(gl.qc_status = 'pending',0,gl.qty_received)),0) AS rec, COALESCE(SUM(gl.qty_rejected),0) AS rej
            FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
            WHERE g.supplier_id = ? AND g.receipt_date >= ? AND g.status <> 'cancelled' $scope GROUP BY m", $params) as $r) {
            if (!isset($months[$r['m']])) continue;
            $months[$r['m']]['received_qty'] = round((float)$r['rec'],3); $months[$r['m']]['rejected_qty'] = round((float)$r['rej'],3);
        }
        $poParams = [$id];
        $poScope = Scope::sql($request->user, 'po.location_id', $poParams);
        $curMonth = date('Y-m');
        foreach (Database::fetchAll("SELECT DATE_FORMAT(po.expected_date,'%Y-%m') AS m, COUNT(*) AS n,
            COALESCE(SUM(DATEDIFF(CURDATE(), po.expected_date)),0) AS delay
            FROM purchase_orders po
            WHERE po.supplier_id = ? AND po.status IN ('ordered','part_received')
              AND po.expected_date IS NOT NULL AND po.expected_date < CURDATE() $poScope GROUP BY m", $poParams) as $r) {
            $mk = isset($months[$r['m']]) ? $r['m'] : $curMonth;
            $months[$mk]['overdue_open_pos'] += (int)$r['n'];
            $months[$mk]['late'] += (int)$r['n'];
            $months[$mk]['delay_days'] += (int)$r['delay'];
        }
        foreach ($months as &$m) {
            $events = $m['receipts'] + $m['overdue_open_pos'];
            $m['on_time_pct'] = $events > 0 ? round(100 * $m['on_time'] / $events,1) : null;
            $m['avg_delay_days'] = $m['late'] > 0 ? round($m['delay_days'] / $m['late'],1) : 0.0;
            $m['rejection_pct'] = $m['received_qty'] > 0 ? round(100 * $m['rejected_qty'] / $m['received_qty'],1) : null;
        }
        unset($m);
        Response::success(['summary' => self::performance($id,12,$request->user), 'months' => array_values($months)]);
    }

    // GET /vendor-rates?supplier_id=&variant_id=  (or variant_ids=1,2,3 → { rates: { "1": {…} } })
    public function rates(Request $request): void
    {
        $sid = (int)$request->query('supplier_id', 0);
        if (!$sid) throw AppException::validation(['supplier_id' => 'Choose the supplier']);
        self::vendor($sid);
        $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', (string)$request->query('variant_ids', ''))))));
        if ($ids) {
            $out = [];
            foreach (array_slice($ids, 0, 100) as $vid) $out[(string)$vid] = PurchaseRates::forVariant($sid, $vid);
            Response::success(['supplier_id' => $sid, 'rates' => $out]);
        }
        $vid = (int)$request->query('variant_id', 0);
        if (!$vid) throw AppException::validation(['variant_id' => 'Choose the item']);
        Stock::variant($vid);
        Response::success(['supplier_id' => $sid] + PurchaseRates::forVariant($sid, $vid));
    }

    /** Read-only dashboard sources. Each document occurs once, before any paging or totals. */
    private static function dashboardSources(Request $request, int $id, bool $includeCancelled = false): array
    {
        $out = [];
        $add = function (string $key, string $select, string $from, string $scope) use (&$out, $id, $request, $includeCancelled) {
            $params = [$id];
            if ($includeCancelled) {
                $from = str_replace([" AND po.status <> 'cancelled'", " AND g.status <> 'cancelled'", " AND p.status = 'posted'", " AND p.direction = 'out'", " AND r.status <> 'cancelled'", " AND d.status <> 'cancelled'"], '', $from);
            }
            $out[$key] = [$select . ' ' . $from . Scope::sql($request->user, $scope, $params), $params];
        };
        $add('orders', "SELECT po.id, 'order' AS kind, po.po_no AS ref_no, po.po_date AS doc_date, po.created_at AS at, po.status, po.total AS value,
                (po.status IN ('draft','pending_approval','ordered','part_received')) AS open, po.expected_date AS due_date, 0 AS balance, '' AS reason",
            "FROM purchase_orders po WHERE po.supplier_id = ? AND po.status <> 'cancelled'", 'po.location_id');
        $add('receipts', "SELECT g.id, 'receipt' AS kind, g.grn_no AS ref_no, g.receipt_date AS doc_date, g.created_at AS at, g.status,
                (SELECT COALESCE(SUM(gl.qty_accepted * gl.rate * (1 + gl.tax_rate / 100)),0) FROM goods_receipt_lines gl WHERE gl.grn_id = g.id) AS value,
                (g.status = 'pending_qc') AS open, NULL AS due_date, 0 AS balance, '' AS reason",
            "FROM goods_receipts g WHERE g.supplier_id = ? AND g.status <> 'cancelled'", 'g.location_id');
        $billParams = [$id];
        $billWhere = self::billScope($request, 'b', $billParams);
        $out['bills'] = ["SELECT b.id, 'bill' AS kind, b.bill_no AS ref_no, b.bill_date AS doc_date, b.created_at AS at, b.status, b.total AS value,
                (b.status IN ('unpaid','part_paid')) AS open, b.due_date, GREATEST(b.total - b.paid,0) AS balance, b.bill_type AS reason
            FROM supplier_bills b WHERE b.supplier_id = ?" . ($includeCancelled ? '' : " AND b.status <> 'cancelled'") . $billWhere, $billParams];
        $add('payments', "SELECT p.id, 'payment' AS kind, p.payment_no AS ref_no, p.payment_date AS doc_date, p.created_at AS at, p.status, p.amount AS value,
                0 AS open, NULL AS due_date, 0 AS balance, p.method AS reason",
            "FROM payments p WHERE p.party_id = ? AND p.direction = 'out' AND p.status = 'posted'", 'p.location_id');
        $add('returns', "SELECT r.id, 'return' AS kind, r.return_no AS ref_no, r.return_date AS doc_date, r.created_at AS at, r.status,
                (SELECT COALESCE(SUM(l.qty * l.rate * (1 + l.tax_rate / 100)),0) FROM purchase_return_lines l WHERE l.return_id = r.id) AS value,
                (r.status IN ('draft','dispatched','awaiting_replacement')) AS open, NULL AS due_date, 0 AS balance, r.reason",
            "FROM purchase_returns r WHERE r.supplier_id = ? AND r.status <> 'cancelled'", 'r.location_id');
        $noteParams = [$id];
        $noteScope = '';
        if (Scope::locations($request->user) !== null) {
            $returned = Scope::sql($request->user, 'nr.location_id', $noteParams);
            $billed = self::billScope($request, 'nb', $noteParams);
            $noteScope = " AND (EXISTS (SELECT 1 FROM purchase_returns nr WHERE nr.id = d.purchase_return_id $returned)
                OR EXISTS (SELECT 1 FROM supplier_bills nb WHERE nb.id = d.bill_id $billed))";
        }
        $out['debit_notes'] = ["SELECT d.id, 'debit_note' AS kind, d.dn_no AS ref_no, d.dn_date AS doc_date, d.created_at AS at, d.status, d.total AS value,
                (d.status IN ('open','part_adjusted')) AS open, NULL AS due_date, GREATEST(d.total - d.adjusted,0) AS balance, d.reason
            FROM debit_notes d WHERE d.supplier_id = ?" . ($includeCancelled ? '' : " AND d.status <> 'cancelled'") . $noteScope, $noteParams];
        $add('rfqs', "SELECT r.id, 'rfq' AS kind, r.rfq_no AS ref_no, DATE(r.created_at) AS doc_date, r.created_at AS at, r.status,
                (rv.freight + (SELECT COALESCE(SUM(l.qty * q.rate * (1 - q.discount_pct / 100) * (1 + q.tax_rate / 100)),0)
                    FROM rfq_quotes q JOIN rfq_lines l ON l.id = q.rfq_line_id WHERE q.rfq_vendor_id = rv.id)) AS value,
                (r.status IN ('draft','sent','part_awarded')) AS open, rv.valid_until AS due_date, 0 AS balance, r.title AS reason",
            "FROM rfqs r JOIN rfq_vendors rv ON rv.rfq_id = r.id WHERE rv.supplier_id = ? AND r.status <> 'cancelled'", 'r.location_id');
        return $out;
    }

    /** Bills have no location column: inherit it from their GRN / PO / job-work receipts & rework adjustments. */
    private static function billScope(Request $request, string $alias, array &$params): string
    {
        if (Scope::locations($request->user) === null) return '';
        $goods = Scope::sql($request->user, 'COALESCE(bg.location_id,bp.location_id)', $params);
        $work = Scope::sqlEither($request->user, 'bw.unit_location_id', 'bw.receipt_location_id', $params);
        $adjWork = Scope::sqlEither($request->user, 'aw.unit_location_id', 'aw.receipt_location_id', $params);
        $deniedWork = Scope::sqlEither($request->user, 'bw2.unit_location_id', 'bw2.receipt_location_id', $params);
        $deniedAdjWork = Scope::sqlEither($request->user, 'aw2.unit_location_id', 'aw2.receipt_location_id', $params);
        return " AND (EXISTS (SELECT 1 FROM supplier_bills bb LEFT JOIN goods_receipts bg ON bg.id = bb.grn_id
                    LEFT JOIN purchase_orders bp ON bp.id = bb.po_id WHERE bb.id = $alias.id $goods)
                OR ((EXISTS (SELECT 1 FROM job_work_bill_items bj JOIN work_orders bw ON bw.id = bj.wo_id WHERE bj.bill_id = $alias.id $work)
                        OR EXISTS (SELECT 1 FROM job_work_adjustments aj JOIN work_orders aw ON aw.id = aj.wo_id WHERE aj.bill_id = $alias.id $adjWork))
                    AND NOT EXISTS (SELECT 1 FROM job_work_bill_items bj2 JOIN work_orders bw2 ON bw2.id = bj2.wo_id
                        WHERE bj2.bill_id = $alias.id AND NOT (1 = 1 $deniedWork))
                    AND NOT EXISTS (SELECT 1 FROM job_work_adjustments aj2 JOIN work_orders aw2 ON aw2.id = aj2.wo_id
                        WHERE aj2.bill_id = $alias.id AND NOT (1 = 1 $deniedAdjWork))))";
    }

    private static function documentLink(string $kind, int $id): string
    {
        return match ($kind) {
            'order' => "/purchase/orders/$id", 'receipt' => "/purchase/receipts?open=$id",
            'bill', 'supplier_bill' => "/accounts/invoices?tab=bills&open=$id",
            'payment' => "/accounts/payments?open=$id", 'return' => "/purchase/returns?open=$id",
            'debit_note' => "/purchase/returns?tab=debit_notes&open=$id", 'rfq' => "/purchase/rfqs?open=$id",
            'work_order' => "/production/work-orders/$id", 'invoice' => "/accounts/invoices?open=$id",
            default => '/accounts/statements',
        };
    }

    private static function documentRows(array $rows): array
    {
        foreach ($rows as &$row) $row['link'] = self::documentLink($row['kind'], (int)$row['id']);
        unset($row);
        return Cast::rows($rows, ['value', 'balance'], ['open']);
    }

    // GET /vendors/{id}/summary — one cycle, actionable documents, latest fifteen documents.
    public function summary(Request $request): void
    {
        $id = $this->vendorId($request);
        $sources = self::dashboardSources($request, $id);
        $cycle = [];
        foreach (['rfqs','orders','receipts','bills','payments','returns'] as $key) {
            [$sql, $params] = $sources[$key];
            $r = Database::fetch("SELECT COUNT(*) AS count, COALESCE(SUM(x.open),0) AS open, COALESCE(SUM(x.value),0) AS value,
                COALESCE(SUM(x.balance),0) AS unpaid FROM ($sql) x", $params);
            $cycle[$key] = Cast::row($r, ['value', 'unpaid'], [], ['count', 'open']);
        }
        $attention = [];
        $tests = [
            ['bills', 'overdue_bill', "x.open = 1 AND x.due_date < CURDATE()", 'Overdue bill'],
            ['orders', 'late_order', "x.status IN ('ordered','part_received') AND x.due_date < CURDATE()", 'PO past expected date'],
            ['receipts', 'unbilled_receipt', "x.status <> 'pending_qc' AND (SELECT COALESCE(SUM(GREATEST(gl.qty_accepted - gl.replaces_qty, 0) * gl.rate), 0) FROM goods_receipt_lines gl WHERE gl.grn_id = x.id) > 0.004 AND NOT EXISTS (SELECT 1 FROM supplier_bills b WHERE b.status <> 'cancelled' AND (b.grn_id = x.id OR EXISTS (SELECT 1 FROM supplier_bill_receipt_lines sbrl WHERE sbrl.bill_id = b.id AND sbrl.grn_id = x.id)))", 'Goods received but not billed'],
            ['rfqs', 'expiring_quote', "x.status IN ('sent','part_awarded') AND x.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)", 'Quote expiring soon'],
        ];
        foreach ($tests as [$key, $kind, $test, $label]) {
            [$sql, $params] = $sources[$key];
            foreach (Database::fetchAll("SELECT x.* FROM ($sql) x WHERE $test ORDER BY x.doc_date, x.id", $params) as $r) {
                $attention[] = ['kind' => $kind, 'label' => $label . ' · ' . $r['ref_no'], 'count' => 1,
                    'amount' => round((float)($key === 'bills' ? $r['balance'] : $r['value']), 2), 'link' => self::documentLink($r['kind'], (int)$r['id'])];
            }
        }
        $parts = $params = [];
        $history = self::dashboardSources($request, $id, true);
        $entities = ['rfqs' => 'rfqs', 'orders' => 'purchase_orders', 'receipts' => 'goods_receipts', 'bills' => 'supplier_bills', 'payments' => 'payments', 'returns' => 'purchase_returns'];
        foreach (['rfqs','orders','receipts','bills','payments','returns'] as $key) {
            [$sql, $p] = $history[$key];
            $entity = $entities[$key];
            $parts[] = "SELECT x.id, x.kind, x.ref_no, x.value, a.created_at AS at, a.action AS text
                FROM ($sql) x JOIN audit_log a ON a.entity = '$entity' AND a.entity_id = x.id";
            array_push($params, ...$p);
            // Imported documents can have no audit event; their creation is still part of the history.
            $parts[] = "SELECT x.id, x.kind, x.ref_no, x.value, x.at, CONCAT(x.kind,' · ',x.status) AS text
                FROM ($sql) x WHERE NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = '$entity' AND a.entity_id = x.id)";
            array_push($params, ...$p);
        }
        $recent = self::documentRows(Database::fetchAll('SELECT x.* FROM (' . implode(' UNION ALL ', $parts) . ') x ORDER BY x.at DESC, x.kind, x.id DESC, x.text LIMIT 15', $params));
        foreach ($recent as &$r) { $r['amount'] = $r['value']; $r['text'] = ucfirst(str_replace('_', ' ', $r['text'])); }
        unset($r);
        Response::success(['cycle' => $cycle, 'attention' => $attention, 'recent' => $recent]);
    }

    // GET /vendors/{id}/payments?from=&to= — totals cover the filtered period, not just the page.
    public function payments(Request $request): void
    {
        $id = $this->vendorId($request);
        [$sql, $params] = self::dashboardSources($request, $id)['payments'];
        $where = "FROM ($sql) x JOIN payments p ON p.id = x.id WHERE 1 = 1";
        $dates = new Input(['from' => $request->query('from'), 'to' => $request->query('to')]);
        $from = $dates->date('from'); $to = $dates->date('to'); $dates->done();
        if ($from && $to && $from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);
        foreach (['from' => '>=', 'to' => '<='] as $key => $op) {
            $date = $key === 'from' ? $from : $to;
            if ($date) { $where .= " AND x.doc_date $op ?"; $params[] = $date; }
        }
        [$rows, $pg] = ListQuery::run($request, 'x.*, p.method, p.reference, p.tds_amount', $where, $params,
            ['date' => 'x.doc_date', 'amount' => 'x.value', 'no' => 'x.ref_no'], 'date', 'desc', '', null, 'x.id');
        foreach ($rows as &$r) {
            $ap = [(int)$r['id']];
            $scope = self::billScope($request, 'b', $ap);
            $r['bills'] = Cast::rows(Database::fetchAll("SELECT b.id, b.bill_no, a.amount FROM payment_allocations a JOIN supplier_bills b ON b.id = a.doc_id
                WHERE a.payment_id = ? AND a.doc_type = 'supplier_bill' $scope ORDER BY b.id", $ap), ['amount']);
        }
        unset($r);
        $total = round((float)Database::value('SELECT COALESCE(SUM(x.value),0) ' . $where, $params), 2);
        Response::paginated(Cast::rows(self::documentRows($rows), ['tds_amount']), $pg, 200, ['summary' => ['total_paid' => $total]]);
    }

    // GET /vendors/{id}/returns — return value and debit-note value are separate (never counted twice).
    public function returns(Request $request): void
    {
        $id = $this->vendorId($request);
        $s = self::dashboardSources($request, $id);
        $sql = $s['returns'][0] . ' UNION ALL ' . $s['debit_notes'][0];
        $params = array_merge($s['returns'][1], $s['debit_notes'][1]);
        [$rows, $pg] = ListQuery::run($request, 'x.*', "FROM ($sql) x", $params,
            ['date' => 'x.doc_date', 'value' => 'x.value'], 'date', 'desc', '', null, 'x.kind, x.id');
        $totals = Database::fetch("SELECT COALESCE(SUM(IF(x.kind = 'return',x.value,0)),0) AS returned,
            COALESCE(SUM(IF(x.kind = 'debit_note',x.value,0)),0) AS debit_notes FROM ($sql) x", $params);
        Response::paginated(self::documentRows($rows), $pg, 200, ['summary' => Cast::row($totals, ['returned','debit_notes'])]);
    }

    // GET /vendors/{id}/rfqs — one RFQ invitation, with this vendor's own quote lines.
    public function rfqs(Request $request): void
    {
        $id = $this->vendorId($request);
        [$sql, $params] = self::dashboardSources($request, $id)['rfqs'];
        [$rows, $pg] = ListQuery::run($request, 'x.*, rv.id AS vendor_row_id, rv.status AS quote_status, rv.valid_until, rv.quoted_at, rv.freight, rv.lead_days, rv.payment_terms',
            "FROM ($sql) x JOIN rfq_vendors rv ON rv.rfq_id = x.id AND rv.supplier_id = ?", [...$params, $id],
            ['date' => 'x.doc_date', 'no' => 'x.ref_no'], 'date', 'desc', '', null, 'x.id');
        foreach ($rows as &$r) {
            $r['quotes'] = Cast::rows(Database::fetchAll("SELECT q.id, q.rate, q.discount_pct, q.tax_rate, l.qty, i.name AS item_name, v.size, i.uom,
                (q.rate * (1 - q.discount_pct / 100)) AS net_rate, (l.awarded_supplier_id = ?) AS awarded
                FROM rfq_quotes q JOIN rfq_lines l ON l.id = q.rfq_line_id JOIN item_variants v ON v.id = l.variant_id JOIN items i ON i.id = v.item_id
                WHERE q.rfq_vendor_id = ? ORDER BY l.id", [$id, $r['vendor_row_id']]), ['rate','discount_pct','tax_rate','qty','net_rate'], ['awarded']);
        }
        unset($r);
        Response::paginated(Cast::rows(self::documentRows($rows), ['freight'], [], ['vendor_row_id','lead_days']), $pg);
    }

    private static function workSource(Request $request, int $id): array
    {
        $params = [$id];
        $scope = Scope::sqlEither($request->user, 'w.unit_location_id', 'w.receipt_location_id', $params);
        return ["SELECT w.id, w.wo_no, w.start_date, w.first_issued_on, w.status, i.name AS garment,
            IF(w.issue_kind = 'fabric', (SELECT COALESCE(SUM(x.metres),0) FROM wo_issues x WHERE x.wo_id = w.id) / NULLIF(w.metres_per_pc,0),
                (SELECT COALESCE(SUM(x.sets),0) FROM wo_issues x WHERE x.wo_id = w.id)) AS issued,
            (SELECT COALESCE(SUM(l.good_qty),0) FROM work_order_lines l WHERE l.wo_id = w.id) AS received,
            (SELECT COALESCE(SUM(l.rejected_qty),0) FROM work_order_lines l WHERE l.wo_id = w.id) AS rejected,
            IF(w.status IN ('draft','closed','cancelled'),0,GREATEST(w.planned_pcs - (SELECT COALESCE(SUM(l.good_qty),0) FROM work_order_lines l WHERE l.wo_id = w.id),0)) AS pending,
            IF(w.first_issued_on IS NULL,0,GREATEST(DATEDIFF(COALESCE((SELECT MAX(r.received_date) FROM wo_receipts r WHERE r.wo_id = w.id AND w.status IN ('completed','closed')),CURDATE()), w.first_issued_on),0)) AS days_out
            FROM work_orders w JOIN locations u ON u.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id
            WHERE u.party_id = ? AND w.work_type = 'job_work' $scope", $params];
    }

    // GET /vendors/{id}/job-work — paged cards, totals and the job-work bills (paged independently in Bills).
    public function jobWork(Request $request): void
    {
        $id = $this->vendorId($request);
        [$sql, $params] = self::workSource($request, $id);
        [$rows, $pg] = ListQuery::run($request, 'x.*', "FROM ($sql) x", $params,
            ['date' => 'x.start_date', 'no' => 'x.wo_no', 'pending' => 'x.pending'], 'date', 'desc', '', null, 'x.id');
        $totals = Database::fetch("SELECT COALESCE(SUM(x.issued),0) AS issued, COALESCE(SUM(x.received),0) AS received,
            COALESCE(SUM(x.rejected),0) AS rejected, COALESCE(SUM(x.pending),0) AS pending FROM ($sql) x WHERE x.status <> 'cancelled'", $params);
        [$b, $bp] = self::dashboardSources($request, $id)['bills'];
        [$bills, $billPg] = ListQuery::run($request, 'x.*', "FROM ($b) x WHERE x.reason = 'job_work'", $bp,
            ['date' => 'x.doc_date'], 'date', 'desc', '', null, 'x.id');
        Response::paginated(Cast::rows($rows, ['issued','received','rejected','pending'], [], ['days_out']), $pg, 200,
            ['summary' => Cast::row($totals, ['issued','received','rejected','pending']), 'bills' => self::documentRows($bills), 'bills_pagination' => $billPg]);
    }

    // GET /vendors/{id}/ledger?from=&to= — AccountsLedger signs: negative = we owe the vendor.
    public function ledger(Request $request): void
    {
        $id = $this->vendorId($request);
        $from = (string)$request->query('from', self::fyStart());
        $to = (string)$request->query('to', date('Y-m-d'));
        $in = new Input(['from' => $from, 'to' => $to]);
        $in->date('from', true); $in->date('to', true); $in->done();
        if ($from > $to) throw AppException::validation(['from' => 'The start date is after the end date']);
        if (Scope::locations($request->user) === null) {
            $s = AccountsLedger::statement($id, $from, $to);
        } else {
            // Reuse the accounting entries and signs, but never reuse an unscoped brought-forward balance.
            $s = AccountsLedger::statement($id, '1000-01-01', $to);
            $sources = self::dashboardSources($request, $id);
            $visible = [];
            foreach (['bills' => 'supplier_bill', 'debit_notes' => 'debit_note'] as $key => $type) {
                [$sql, $params] = $sources[$key];
                $visible[$type] = array_fill_keys(array_column(Database::fetchAll("SELECT x.id FROM ($sql) x", $params), 'id'), true);
            }
            $pp = [$id];
            $ps = Scope::sql($request->user, 'p.location_id', $pp);
            $visible['payment'] = array_fill_keys(Database::fetchColumn("SELECT p.id FROM payments p WHERE p.party_id = ? $ps", $pp), true);
            $ip = [$id];
            $is = Scope::sql($request->user, 'i.location_id', $ip);
            $visible['invoice'] = array_fill_keys(Database::fetchColumn("SELECT i.id FROM invoices i WHERE i.party_id = ? $is", $ip), true);
            $sp = [$id];
            $bs = self::billScope($request, 'b', $sp);
            $settlements = Database::fetchColumn("SELECT st.id FROM doc_settlements st JOIN supplier_bills b ON b.id = st.doc_id WHERE st.doc_type = 'supplier_bill' AND b.supplier_id = ? $bs", $sp);
            $sp = [$id];
            $is = Scope::sql($request->user, 'i.location_id', $sp);
            array_push($settlements, ...Database::fetchColumn("SELECT st.id FROM doc_settlements st JOIN invoices i ON i.id = st.doc_id WHERE st.doc_type = 'invoice' AND i.party_id = ? $is", $sp));
            $visible['settlement'] = array_fill_keys($settlements, true);
            $opening = 0.0; $lines = [];
            foreach ($s['lines'] as $l) {
                if (!isset($visible[$l['doc_type']][$l['doc_id']])) continue;
                if ($l['date'] < $from) $opening += $l['debit'] - $l['credit'];
                else $lines[] = $l;
            }
            $s['opening'] = round($opening, 2); $s['lines'] = $lines;
            // These auxiliary values are party-wide; omit them from a location statement.
            unset($s['ageing'], $s['unallocated']);
            $s['party']['opening_balance'] = null; $s['party']['opening_as_of'] = null;
            $s['opening_as_of'] = null;
        }
        $running = $s['opening']; $dr = $cr = 0.0;
        foreach ($s['lines'] as &$l) {
            $running = round($running + $l['debit'] - $l['credit'], 2);
            $l['balance'] = $running; $l['link'] = self::documentLink($l['doc_type'], $l['doc_id']);
            $dr += $l['debit']; $cr += $l['credit'];
        }
        unset($l);
        $s['from'] = $from; $s['to'] = $to; $s['closing'] = $running;
        $s['total_debit'] = round($dr, 2); $s['total_credit'] = round($cr, 2);
        $s['rows'] = $s['lines']; $s['location_scoped'] = Scope::locations($request->user) !== null;
        Response::success($s);
    }

    // GET /vendors/{id}/activity — audit metadata, without old/new snapshots leaking unrelated records.
    public function activity(Request $request): void
    {
        $id = $this->vendorId($request);
        $sources = self::dashboardSources($request, $id, true);
        $map = ['orders' => 'purchase_orders', 'receipts' => 'goods_receipts', 'bills' => 'supplier_bills', 'payments' => 'payments', 'returns' => 'purchase_returns', 'debit_notes' => 'debit_notes', 'rfqs' => 'rfqs'];
        $parts = ["(a.entity = 'parties' AND a.entity_id = ?)"]; $params = [$id];
        foreach (['party_contacts' => 'party_id', 'vendor_items' => 'supplier_id'] as $entity => $column) {
            $parts[] = "(a.entity = '$entity' AND a.entity_id IN (SELECT id FROM $entity WHERE $column = ?))";
            $params[] = $id;
        }
        foreach ($map as $key => $entity) {
            [$sql, $p] = $sources[$key];
            $parts[] = "(a.entity = '$entity' AND a.entity_id IN (SELECT x.id FROM ($sql) x))";
            array_push($params, ...$p);
        }
        [$w, $wp] = self::workSource($request, $id);
        $parts[] = "(a.entity = 'work_orders' AND a.entity_id IN (SELECT x.id FROM ($w) x))";
        array_push($params, ...$wp);
        [$rows, $pg] = ListQuery::run($request, 'a.id, a.action, a.entity, a.entity_id, a.created_at, u.name AS user_name',
            'FROM audit_log a LEFT JOIN users u ON u.user_id = a.user_id WHERE (' . implode(' OR ', $parts) . ')', $params,
            ['date' => 'a.created_at'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['entity_id']), $pg);
    }

    // ── Internals ────────────────────────────────────────────────────────────

    /** On-time %, average days late (including overdue open POs), actual lead days, and value-weighted rejection % over the last $months months (GA2-15). */
    public static function performance(int $supplierId, int $months, ?array $user = null): array
    {
        $params = [$supplierId];
        $scope = $user !== null ? Scope::sql($user, 'g.location_id', $params) : '';
        $r = Database::fetch(
            "SELECT COUNT(*) AS n, COALESCE(SUM(g.receipt_date <= po.expected_date),0) AS ok, COALESCE(SUM(g.receipt_date > po.expected_date),0) AS late,
                    COALESCE(SUM(GREATEST(DATEDIFF(g.receipt_date, po.expected_date), 0)),0) AS delay,
                    AVG(GREATEST(DATEDIFF(g.receipt_date, po.po_date), 0)) AS avg_lead
               FROM goods_receipts g JOIN purchase_orders po ON po.id = g.po_id
              WHERE g.supplier_id = ? AND g.status <> 'cancelled' AND g.receipt_date >= DATE_SUB(CURDATE(), INTERVAL $months MONTH) $scope", $params
        );
        $poParams = [$supplierId];
        $poScope = $user !== null ? Scope::sql($user, 'po.location_id', $poParams) : '';
        $overdueOpen = Database::fetch(
            "SELECT COUNT(*) AS n, COALESCE(SUM(DATEDIFF(CURDATE(), po.expected_date)), 0) AS delay
               FROM purchase_orders po
              WHERE po.supplier_id = ? AND po.status IN ('ordered', 'part_received')
                AND po.expected_date IS NOT NULL AND po.expected_date < CURDATE() $poScope",
            $poParams
        );
        $q = Database::fetch(
            "SELECT COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_received)),0) AS rec_qty,
                    COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_rejected)),0) AS rej_qty,
                    COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_received * gl.rate)),0) AS rec_val,
                    COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_rejected * gl.rate)),0) AS rej_val
               FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
              WHERE g.supplier_id = ? AND g.status <> 'cancelled' AND g.receipt_date >= DATE_SUB(CURDATE(), INTERVAL $months MONTH) $scope", $params
        );
        $totalDeliveryEvents = (int)$r['n'] + (int)$overdueOpen['n'];
        $totalLate = (int)$r['late'] + (int)$overdueOpen['n'];
        $totalDelay = (int)$r['delay'] + (int)$overdueOpen['delay'];
        $rejPct = null;
        if ((float)$q['rec_val'] > 0.004) $rejPct = round(100 * (float)$q['rej_val'] / (float)$q['rec_val'], 1);
        elseif ((float)$q['rec_qty'] > 0.0004) $rejPct = round(100 * (float)$q['rej_qty'] / (float)$q['rec_qty'], 1);
        return [
            'receipts_12m' => (int)$r['n'],
            'overdue_open_pos' => (int)$overdueOpen['n'],
            'actual_lead_days' => $r['avg_lead'] !== null ? round((float)$r['avg_lead'], 1) : null,
            'on_time_pct' => $totalDeliveryEvents > 0 ? round(100 * (int)$r['ok'] / $totalDeliveryEvents, 1) : null,
            'avg_delay_days' => $totalLate > 0 ? round($totalDelay / $totalLate, 1) : 0.0,
            'rejection_pct' => $rejPct,
        ];
    }

    /** The first day of the current financial year (the `fy_start_month` setting; April by default). */
    public static function fyStart(): string
    {
        $month = max(1, min(12, (int)Settings::num('fy_start_month', 4)));
        $year = (int)date('Y');
        if ((int)date('n') < $month) $year--;
        return sprintf('%04d-%02d-01', $year, $month);
    }

    private static function vendor(int $id): array
    {
        $p = Database::fetch('SELECT * FROM parties WHERE id = ?', [$id]);
        if (!$p || (!(int)$p['is_supplier'] && !(int)$p['is_job_worker'])) throw AppException::notFound('Supplier');
        return Cast::row($p, ['credit_limit', 'tds_rate', 'opening_balance'], ['is_supplier', 'is_customer', 'is_school', 'is_institution', 'is_job_worker', 'is_active'], ['credit_days', 'lead_days', 'version']);
    }

    private function vendorId(Request $request): int
    {
        $id = (int)$request->param('id');
        self::vendor($id);
        return $id;
    }

    private static function item(int $id): array
    {
        $r = Database::fetch('SELECT vi.*, ' . Stock::LABEL_SQL . ' AS label, v.variant_sku, i.uom FROM vendor_items vi JOIN item_variants v ON v.id = vi.variant_id JOIN items i ON i.id = v.item_id WHERE vi.id = ?', [$id]);
        return Cast::row($r, ['moq', 'pack_qty', 'conversion_factor'], ['preferred'], ['id', 'supplier_id', 'variant_id', 'lead_days']);
    }

    private function readItem(Request $request, bool $needVariant): array
    {
        $in = new Input($request->body());
        $d = [];
        if ($needVariant) $d['variant_id'] = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $d += [
            'vendor_sku'        => $in->str('vendor_sku', false, 60, 'Supplier code'),
            'moq'               => $in->qty('moq', false, false, 'Minimum order quantity'),
            'lead_days'         => $in->int('lead_days', false, 0, 365, 'Lead days'),
            'preferred'         => $in->bool('preferred') ? 1 : 0,
            'notes'             => $in->str('notes', false, 255),
            // The supplier's pack (brief v2 I4) + explicit purchase UOM & conversion factor (D-31 / GA2-16).
            'pack_name'         => $in->str('pack_name', false, 30, 'Pack'),
            'pack_qty'          => $in->num('pack_qty', false, 0.001, 100000, 'Units per pack'),
            'purchase_uom'      => $in->str('purchase_uom', false, 30, 'Purchase unit'),
            'conversion_factor' => $in->num('conversion_factor', false, 0.001, 100000, 'Conversion factor'),
        ];
        $in->done();
        // Keep D-31 purchase_uom / conversion_factor synced with pack_name / pack_qty when only one pair is supplied.
        if ($d['purchase_uom'] !== null && $d['conversion_factor'] === null && $d['pack_qty'] !== null) {
            $d['conversion_factor'] = $d['pack_qty'];
        }
        if ($d['conversion_factor'] !== null && $d['pack_qty'] === null) {
            $d['pack_qty'] = $d['conversion_factor'];
            $d['pack_name'] ??= $d['purchase_uom'];
        }
        if ($d['pack_qty'] !== null && abs($d['pack_qty'] - 1) < 0.0005) $d['pack_qty'] = null;
        if ($d['pack_qty'] === null) $d['pack_name'] = null;
        elseif ($d['pack_name'] === null) $d['pack_name'] = $d['purchase_uom'] ?? 'Pack';
        if ($d['conversion_factor'] === null && $d['pack_qty'] !== null) $d['conversion_factor'] = $d['pack_qty'];
        if ($d['purchase_uom'] === null && $d['pack_name'] !== null) $d['purchase_uom'] = $d['pack_name'];
        if (isset($d['variant_id'])) {
            $v = Stock::variant($d['variant_id']);
            if ($d['pack_qty'] !== null) Stock::assertWholeUnits($v, $d['pack_qty']);
            if ($d['conversion_factor'] !== null) Stock::assertWholeUnits($v, $d['conversion_factor']);
        }
        return $d;
    }

    // GET /vendors/{id}/credit (V3-5 Credit Purchase)
    public function b1Credit(Request $request): void
    {
        $id = $this->vendorId($request);
        Response::success(self::scopedCredit($request, $id));
    }

    /** Credit usage summary for a vendor: open bills + unbilled POs − open debit notes − unallocated advances (GA2-03). */
    public static function b1CreditSummary(int $supplierId, ?int $excludePoId = null): array
    {
        $p = Database::fetch('SELECT credit_limit, credit_days FROM parties WHERE id = ?', [$supplierId]);
        $limit = ($p && $p['credit_limit'] !== null && (float)$p['credit_limit'] > 0) ? round((float)$p['credit_limit'], 2) : null;
        $bills = Database::fetch(
            "SELECT COALESCE(SUM(GREATEST(total - paid, 0)), 0) AS open_bills,
                    COALESCE(SUM(IF(due_date IS NOT NULL AND due_date < CURDATE(), GREATEST(total - paid, 0), 0)), 0) AS overdue
               FROM supplier_bills
              WHERE supplier_id = ? AND status IN ('unpaid', 'part_paid')",
            [$supplierId]
        );
        $openBills = round((float)$bills['open_bills'], 2);
        $overdue = round((float)$bills['overdue'], 2);

        $excl = $excludePoId ? ' AND po.id <> ?' : '';
        $params = $excludePoId ? [$supplierId, $excludePoId] : [$supplierId];
        $unbilledPos = round((float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(po.total - COALESCE((
                        SELECT SUM(b.total) FROM supplier_bills b WHERE b.po_id = po.id AND b.status <> 'cancelled'
                    ), 0), 0)), 0)
               FROM purchase_orders po
              WHERE po.supplier_id = ? AND po.status IN ('ordered', 'part_received', 'received')$excl",
            $params
        ), 2);

        $openDebitNotes = round((float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(total - adjusted, 0)), 0) FROM debit_notes WHERE supplier_id = ? AND status IN ('open', 'part_adjusted')",
            [$supplierId]
        ), 2);

        $unallocAdvances = round((float)Database::value(
            "SELECT COALESCE(SUM(GREATEST(p.amount
                - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0)
                - COALESCE((SELECT SUM(rf.amount) FROM payments rf WHERE rf.refund_of_id = p.id AND rf.status = 'posted'), 0), 0)), 0)
               FROM payments p
              WHERE p.party_id = ? AND p.direction = 'out' AND p.status = 'posted' AND p.refund_of_id IS NULL",
            [$supplierId]
        ), 2);

        $used = round(max(0.0, $openBills + $unbilledPos - $openDebitNotes - $unallocAdvances), 2);
        $available = $limit !== null ? round($limit - $used, 2) : null;
        $creditDays = ($p && $p['credit_days'] !== null) ? (int)$p['credit_days'] : null;

        return [
            'limit' => $limit,
            'used' => $used,
            'available' => $available,
            'open_bills' => $openBills,
            'unbilled_pos' => $unbilledPos,
            'open_debit_notes' => $openDebitNotes,
            'unallocated_advances' => $unallocAdvances,
            'overdue' => $overdue,
            'credit_days' => $creditDays,
        ];
    }

    /** @param int[] $supplierIds @return array<int, float> */
    private static function b1CreditMap(array $supplierIds, ?array $user = null): array
    {
        if (!$supplierIds) return [];
        $in = implode(',', array_fill(0, count($supplierIds), '?'));
        $locIds = $user !== null ? Scope::locations($user) : null;
        $locFilter = $locIds !== null ? ($locIds ? ' IN (' . implode(',', array_map('intval', $locIds)) . ')' : ' IN (-1)') : null;
        $poLoc = $locFilter !== null ? ' AND po.location_id' . $locFilter : '';
        $payLoc = $locFilter !== null ? ' AND p.location_id' . $locFilter : '';
        $billLoc = $locFilter !== null
            ? " AND EXISTS (SELECT 1 FROM supplier_bills bb LEFT JOIN goods_receipts bg ON bg.id = bb.grn_id LEFT JOIN purchase_orders bp ON bp.id = bb.po_id WHERE bb.id = supplier_bills.id AND COALESCE(bg.location_id, bp.location_id)$locFilter)"
            : '';
        $dnLoc = $locFilter !== null
            ? " AND EXISTS (SELECT 1 FROM purchase_returns nr WHERE nr.id = debit_notes.purchase_return_id AND nr.location_id$locFilter)"
            : '';
        $map = [];
        foreach (Database::fetchAll(
            "SELECT supplier_id, COALESCE(SUM(GREATEST(total - paid, 0)), 0) AS amt
               FROM supplier_bills WHERE supplier_id IN ($in) AND status IN ('unpaid', 'part_paid'){$billLoc} GROUP BY supplier_id",
            $supplierIds
        ) as $r) {
            $map[(int)$r['supplier_id']] = round((float)$r['amt'], 2);
        }
        foreach (Database::fetchAll(
            "SELECT po.supplier_id,
                    COALESCE(SUM(GREATEST(po.total - COALESCE((
                        SELECT SUM(b.total) FROM supplier_bills b WHERE b.po_id = po.id AND b.status <> 'cancelled'
                    ), 0), 0)), 0) AS amt
               FROM purchase_orders po
              WHERE po.supplier_id IN ($in) AND po.status IN ('ordered', 'part_received', 'received'){$poLoc}
              GROUP BY po.supplier_id",
            $supplierIds
        ) as $r) {
            $sid = (int)$r['supplier_id'];
            $map[$sid] = round(($map[$sid] ?? 0.0) + (float)$r['amt'], 2);
        }
        foreach (Database::fetchAll(
            "SELECT supplier_id, COALESCE(SUM(GREATEST(total - adjusted, 0)), 0) AS amt
               FROM debit_notes WHERE supplier_id IN ($in) AND status IN ('open', 'part_adjusted'){$dnLoc} GROUP BY supplier_id",
            $supplierIds
        ) as $r) {
            $sid = (int)$r['supplier_id'];
            $map[$sid] = round(($map[$sid] ?? 0.0) - (float)$r['amt'], 2);
        }
        foreach (Database::fetchAll(
            "SELECT p.party_id AS supplier_id,
                    COALESCE(SUM(GREATEST(p.amount
                        - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id), 0)
                        - COALESCE((SELECT SUM(rf.amount) FROM payments rf WHERE rf.refund_of_id = p.id AND rf.status = 'posted'), 0), 0)), 0) AS amt
               FROM payments p
              WHERE p.party_id IN ($in) AND p.direction = 'out' AND p.status = 'posted' AND p.refund_of_id IS NULL{$payLoc}
              GROUP BY p.party_id",
            $supplierIds
        ) as $r) {
            $sid = (int)$r['supplier_id'];
            $map[$sid] = round(($map[$sid] ?? 0.0) - (float)$r['amt'], 2);
        }
        foreach ($map as $sid => $v) {
            if ($v < 0) $map[$sid] = 0.0;
        }
        return $map;
    }
}
