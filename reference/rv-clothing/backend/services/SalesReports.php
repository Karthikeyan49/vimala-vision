<?php
declare(strict_types=1);

/**
 * The sales reports (docs/ERP-GAP-ANALYSIS.md SL-h), registered in backend/reports/sales.php.
 * Every report takes the Reports Hub filters ($f: from, to, location_ids, school_id, party_id, item_id, category,
 * channel, group_by, include_returns) and returns ReportController::out().
 *
 * Values are GST-inclusive unless the column says taxable. Metres, pieces and sets are never added together:
 * quantity totals come per unit.
 */
final class SalesReports
{
    private static function byUnit(array $rows, string $col = 'qty'): array
    {
        $out = [];
        foreach ($rows as $x) {
            $u = (string)($x['uom'] ?? '');
            $out[$u] = round(($out[$u] ?? 0) + (float)($x[$col] ?? 0), 3);
        }
        return $out;
    }

    private static function sum(array $rows, string $col): float
    {
        return round(array_sum(array_map(fn($r) => (float)($r[$col] ?? 0), $rows)), 2);
    }

    /** Orders limited to a channel: counter / retail_pos / stall mean no order at all. */
    private static function orderChannel(array $f, string $col, array &$p): string
    {
        if (!$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true)) return '';
        $p[] = $f['channel'];
        return " AND $col = ?";
    }

    private static function wantOrders(array $f): bool { return !in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true); }
    private static function wantCounter(array $f): bool { return !$f['channel'] || in_array($f['channel'], ['counter', 'retail_pos', 'stall'], true); }

    private static function posChannelSql(array $f, string $locAlias = 'l'): string
    {
        if ($f['channel'] === 'stall') return " AND $locAlias.type = 'stall'";
        if ($f['channel'] === 'retail_pos') return " AND $locAlias.type <> 'stall'";
        return '';
    }

    // ── Sales register (GST) ────────────────────────────────────────────────────────────────────

    public static function salesRegister(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $sql = "SELECT i.*, p.name AS party_name, p.gstin AS party_gstin, p.state_code AS party_state, l.name AS location FROM invoices i
                  LEFT JOIN parties p ON p.id = i.party_id LEFT JOIN locations l ON l.id = i.location_id
                 WHERE i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p);
        if (!$f['include_returns']) $sql .= " AND i.doc_type = 'sales'";
        if ($f['party_id']) { $sql .= ' AND i.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['channel'] && $f['channel'] !== 'counter') { $sql .= ' AND EXISTS (SELECT 1 FROM sales_orders so WHERE so.id = i.so_id AND so.channel = ?)'; $p[] = $f['channel']; }
        if ($f['channel'] === 'counter') $sql .= ' AND 0 = 1';
        $rows = [];
        foreach (Database::fetchAll($sql . ' ORDER BY i.invoice_date, i.id LIMIT 5000', $p) as $i) {
            $credit = $i['doc_type'] === 'credit_note';
            $sign = $credit ? -1 : 1;
            $pos = Gst::placeOfSupply($i['party_state'], $i['party_gstin']);
            $tax = (float)$i['tax_amount'];
            $taxable = (float)$i['taxable'];
            if ($credit && $tax < 0.005) {   // a credit note is stored as one amount; its GST comes from the lines
                $pd = InvoicePrintController::build($i);
                $taxable = $pd['totals']['taxable'];
                $tax = $pd['totals']['tax'];
            }
            $s = Gst::split($tax, $pos);
            $paid = $credit ? 0.0 : (float)$i['paid'];
            $openTab = $credit ? 'credit_notes' : ($i['doc_type'] === 'debit_note' ? 'debit_notes' : 'sales');
            $row = ['date' => $i['invoice_date'], 'invoice_no' => $i['invoice_no'], 'type' => $credit ? 'Credit note' : ($i['doc_type'] === 'debit_note' ? 'Debit note' : 'Invoice'), 'party' => $i['party_name'] ?? 'Walk-in',
                'gstin' => $i['party_gstin'] ?: 'Unregistered', 'place_of_supply' => Gst::stateLabel($pos), 'location' => $i['location'],
                'taxable' => $sign * $taxable, 'cgst' => $sign * $s['cgst'], 'sgst' => $sign * $s['sgst'], 'igst' => $sign * $s['igst'], 'tax' => $sign * $tax,
                'total' => $sign * (float)$i['total'], 'paid' => $paid, 'due' => $credit ? 0.0 : max(round((float)$i['total'] - $paid, 2), 0.0),
                'irn' => $i['irn'] ? 'Yes' : '', 'status' => $i['status'],
                '_open' => "/accounts/invoices?tab=$openTab&open=" . (int)$i['id']];
            if (!empty($i['party_id'])) $row['_links'] = ['party' => '/accounts/statements?open=' . (int)$i['party_id']];
            $rows[] = $row;
        }
        return ReportController::out([
            ReportController::col('date', 'Date', 'date'), ReportController::col('invoice_no', 'Document'), ReportController::col('type', 'Type'), ReportController::col('party', 'Customer'),
            ReportController::col('gstin', 'GSTIN'), ReportController::col('place_of_supply', 'Place of supply'), ReportController::col('taxable', 'Taxable', 'money'),
            ReportController::col('cgst', 'CGST', 'money'), ReportController::col('sgst', 'SGST', 'money'), ReportController::col('igst', 'IGST', 'money'),
            ReportController::col('total', 'Total', 'money'), ReportController::col('paid', 'Paid', 'money'), ReportController::col('due', 'Due', 'money'),
            ReportController::col('irn', 'IRN'), ReportController::col('status', 'Status'),
        ], $rows, ['taxable' => self::sum($rows, 'taxable'), 'cgst' => self::sum($rows, 'cgst'), 'sgst' => self::sum($rows, 'sgst'), 'igst' => self::sum($rows, 'igst'), 'total' => self::sum($rows, 'total'),
                   'paid' => self::sum($rows, 'paid'), 'due' => self::sum($rows, 'due')]);
    }

    // ── Item-wise sales ─────────────────────────────────────────────────────────────────────────

    /** Sold quantity and value per item (or per size with group_by=size): invoiced dispatches and counter bills, less returns. */
    public static function itemSales(Request $r, array $f): array
    {
        $bySize = $f['group_by'] === 'size';
        $key = $bySize ? 'v.id' : 'it.id';
        $out = [];
        $put = function (array $rows, int $sign) use (&$out) {
            foreach ($rows as $x) {
                $k = $x['k'];
                $out[$k] ??= ['sku' => $x['sku'], 'item' => $x['item'], 'size' => $x['size'], 'uom' => $x['uom'], 'qty' => 0.0, 'value' => 0.0, 'returned_qty' => 0.0, 'returned_value' => 0.0];
                if ($sign > 0) { $out[$k]['qty'] += (float)$x['qty']; $out[$k]['value'] += (float)$x['value']; }
                else { $out[$k]['returned_qty'] += (float)$x['qty']; $out[$k]['returned_value'] += (float)$x['value']; }
            }
        };
        $cols = $bySize ? 'v.variant_sku AS sku, v.size AS size' : 'it.sku AS sku, NULL AS size';
        if (self::wantOrders($f)) {
            $p = [$f['from'], $f['to']];
            $valExpr = ReportController::dispatchLineInvoiceExpr('total', 'dl', 'sl', 'i');
            $sql = "SELECT $key AS k, $cols, it.name AS item, it.uom, SUM(dl.qty) AS qty, ROUND(SUM($valExpr), 2) AS value
                      FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                      JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                      JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN sales_orders so ON so.id = d.so_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                     WHERE i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p) . ReportController::item($f, 'it', $p) . self::orderChannel($f, 'so.channel', $p);
            if ($f['party_id']) { $sql .= ' AND so.party_id = ?'; $p[] = $f['party_id']; }
            $put(Database::fetchAll($sql . ' GROUP BY k', $p), 1);
        }
        if (self::wantCounter($f)) {
            $p = [$f['from'], $f['to']];
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            $posExtra = self::posChannelSql($f, 'l');
            if ($f['party_id']) { $posExtra .= ' AND b.party_id = ?'; $p[] = $f['party_id']; }
            $put(Database::fetchAll(
                "SELECT $key AS k, $cols, it.name AS item, it.uom, SUM(pl.qty) AS qty, ROUND(SUM($posNet), 2) AS value
                   FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN locations l ON l.id = b.location_id
                   JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id
                  WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$posExtra" . ReportController::loc($f, 'b.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY k', $p), 1);
        }
        if ($f['include_returns']) {
            if (self::wantCounter($f)) {
                $p = [$f['from'], $f['to']];
                $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                $extra = self::posChannelSql($f, 'l');
                if ($f['party_id']) { $extra .= ' AND COALESCE(rt.party_id, b.party_id) = ?'; $p[] = $f['party_id']; }
                $put(Database::fetchAll(
                    "SELECT $key AS k, $cols, it.name AS item, it.uom, SUM(x.qty) AS qty, ROUND(SUM($retNet), 2) AS value
                       FROM sales_return_lines x JOIN sales_returns rt ON rt.id = x.return_id
                       JOIN pos_bills b ON rt.source_type = 'pos_bill' AND b.id = rt.source_id
                       JOIN locations l ON l.id = rt.location_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                       JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                      WHERE rt.return_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'rt.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY k', $p), -1);
            }
            if (self::wantOrders($f)) {
                $p = [$f['from'], $f['to']];
                $extra = self::orderChannel($f, 'so.channel', $p);
                if ($f['party_id']) { $extra .= ' AND COALESCE(rt.party_id, so.party_id) = ?'; $p[] = $f['party_id']; }
                $retExpr = ReportController::hasColumn('sales_return_lines', 'credit_money_snapshot')
                    ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.total')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.total')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate, 2))"
                    : 'ROUND(x.qty * x.rate, 2)';
                $put(Database::fetchAll(
                    "SELECT $key AS k, $cols, it.name AS item, it.uom, SUM(x.qty) AS qty, ROUND(SUM($retExpr), 2) AS value
                       FROM sales_return_lines x JOIN sales_returns rt ON rt.id = x.return_id
                       LEFT JOIN sales_orders so ON so.id = rt.so_id
                       JOIN item_variants v ON v.id = x.variant_id JOIN items it ON it.id = v.item_id
                      WHERE rt.source_type = 'dispatch' AND rt.return_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'rt.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY k', $p), -1);
            }
        }
        $rows = array_values($out);
        foreach ($rows as &$x) {
            $x['net_qty'] = round($x['qty'] - $x['returned_qty'], 3);
            $x['net_value'] = round($x['value'] - $x['returned_value'], 2);
            $x['avg_rate'] = $x['qty'] > 0 ? round($x['value'] / $x['qty'], 2) : null;
            $x['_open'] = '/inventory/stock?q=' . urlencode((string)$x['sku']);
        }
        unset($x);
        usort($rows, fn($a, $b) => $b['net_value'] <=> $a['net_value']);
        return ReportController::out([
            ReportController::col('sku', $bySize ? 'SKU' : 'Item code'), ReportController::col('item', 'Item'), ReportController::col('size', 'Size'), ReportController::col('uom', 'Unit'),
            ReportController::col('qty', 'Sold', 'qty'), ReportController::col('returned_qty', 'Returned', 'qty'), ReportController::col('net_qty', 'Net qty', 'qty'),
            ReportController::col('avg_rate', 'Average rate', 'money'), ReportController::col('value', 'Sales', 'money'), ReportController::col('returned_value', 'Returns', 'money'), ReportController::col('net_value', 'Net sales', 'money'),
        ], $rows, ['by_unit' => self::byUnit($rows, 'net_qty'), 'net_value' => self::sum($rows, 'net_value')]);
    }

    // ── Customer-wise sales ─────────────────────────────────────────────────────────────────────

    public static function customerSales(Request $r, array $f): array
    {
        $byParty = [];
        if (self::wantOrders($f)) {
            $p = [$f['from'], $f['to']];
            // GA3-10 canonical origin: exclude invoices mirrored from POS on-account bills (source_type = 'pos_bill').
            $sql = "SELECT p.id, p.code, p.name AS customer,
                           COUNT(DISTINCT IF(i.doc_type IN ('sales','debit_note'), i.id, NULL)) AS invoices,
                           COALESCE(SUM(IF(i.doc_type IN ('sales','debit_note'), i.total, 0)),0) AS sales,
                           COALESCE(SUM(IF(i.doc_type = 'credit_note' AND (sr.id IS NULL OR sr.source_type <> 'pos_bill'), i.total, 0)),0) AS returns
                      FROM invoices i
                      JOIN parties p ON p.id = i.party_id
                      LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                     WHERE i.source_type <> 'pos_bill' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p);
            if (!$f['include_returns']) $sql .= " AND i.doc_type IN ('sales','debit_note')";
            if ($f['party_id']) { $sql .= ' AND i.party_id = ?'; $p[] = $f['party_id']; }
            if ($f['channel']) { $sql .= ' AND EXISTS (SELECT 1 FROM sales_orders so WHERE so.id = i.so_id AND so.channel = ?)'; $p[] = $f['channel']; }
            if ($f['school_id']) { $sql .= ' AND EXISTS (SELECT 1 FROM sales_orders so WHERE so.id = i.so_id AND so.school_id = ?)'; $p[] = $f['school_id']; }
            foreach (Database::fetchAll($sql . ' GROUP BY p.id, p.code, p.name', $p) as $x) $byParty[(int)$x['id']] = $x + ['counter' => 0.0];
        }
        if (self::wantCounter($f)) {
            $p2 = [$f['from'], $f['to']];
            $extra = self::posChannelSql($f, 'l');
            if ($f['school_id']) { $extra .= ' AND b.school_id = ?'; $p2[] = $f['school_id']; }
            if ($f['party_id']) { $extra .= ' AND b.party_id = ?'; $p2[] = $f['party_id']; }
            $cs = "SELECT p.id, p.code, p.name AS customer, COALESCE(SUM(b.net_amount),0) AS counter
                     FROM pos_bills b JOIN parties p ON p.id = b.party_id JOIN locations l ON l.id = b.location_id
                    WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$extra" . ReportController::loc($f, 'b.location_id', $p2);
            foreach (Database::fetchAll($cs . ' GROUP BY p.id, p.code, p.name', $p2) as $x) {
                $id = (int)$x['id'];
                $byParty[$id] = ($byParty[$id] ?? ['id' => $id, 'code' => $x['code'], 'customer' => $x['customer'], 'invoices' => 0, 'sales' => 0, 'returns' => 0]) + ['counter' => 0.0];
                $byParty[$id]['counter'] = (float)$x['counter'];
            }
            if ($f['include_returns']) {
                $p3 = [$f['from'], $f['to']];
                $rExtra = self::posChannelSql($f, 'l');
                if ($f['school_id']) { $rExtra .= ' AND b.school_id = ?'; $p3[] = $f['school_id']; }
                if ($f['party_id']) { $rExtra .= ' AND COALESCE(sr.party_id, b.party_id) = ?'; $p3[] = $f['party_id']; }
                $retExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                foreach (Database::fetchAll(
                    "SELECT p.id, p.code, p.name AS customer,
                            GREATEST(COALESCE(SUM(t.line_val),0) - COALESCE(SUM(t.clawback),0), 0) AS val
                       FROM (
                         SELECT COALESCE(sr.party_id, b.party_id) AS pid, 0 AS clawback,
                                COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0) AS line_val
                           FROM sales_returns sr JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id JOIN locations l ON l.id = sr.location_id
                          WHERE COALESCE(sr.party_id, b.party_id) IS NOT NULL AND sr.return_date BETWEEN ? AND ?$rExtra" . ReportController::loc($f, 'sr.location_id', $p3) . "
                       ) t JOIN parties p ON p.id = t.pid GROUP BY p.id, p.code, p.name",
                    $p3
                ) as $x) {
                    $id = (int)$x['id'];
                    $byParty[$id] = ($byParty[$id] ?? ['id' => $id, 'code' => $x['code'], 'customer' => $x['customer'], 'invoices' => 0, 'sales' => 0, 'returns' => 0, 'counter' => 0.0]);
                    $byParty[$id]['returns'] = round((float)$byParty[$id]['returns'] + (float)$x['val'], 2);
                }
            }
        }
        $rows = [];
        foreach ($byParty as $id => $x) {
            $pos = CreditControl::position($id);
            $net = (float)$x['sales'] + (float)$x['counter'] - (float)$x['returns'];
            $rows[] = ['code' => $x['code'], 'customer' => $x['customer'], 'invoices' => (int)$x['invoices'], 'sales' => (float)$x['sales'], 'counter' => (float)$x['counter'],
                'returns' => (float)$x['returns'], 'net' => round($net, 2), 'outstanding' => $pos['outstanding'], 'overdue' => round($pos['overdue'], 2),
                '_open' => '/accounts/statements?open=' . (int)$id];
        }
        usort($rows, fn($a, $b) => $b['net'] <=> $a['net']);
        return ReportController::out([
            ReportController::col('code', 'Code'), ReportController::col('customer', 'Customer'), ReportController::col('invoices', 'Invoices', 'number'), ReportController::col('sales', 'Invoiced', 'money'),
            ReportController::col('counter', 'Counter bills', 'money'), ReportController::col('returns', 'Credit notes', 'money'), ReportController::col('net', 'Net sales', 'money'),
            ReportController::col('outstanding', 'Outstanding now', 'money'), ReportController::col('overdue', 'Overdue now', 'money'),
        ], $rows, ['net' => self::sum($rows, 'net'), 'sales' => self::sum($rows, 'sales'), 'returns' => self::sum($rows, 'returns')]);
    }

    // ── Pending orders ──────────────────────────────────────────────────────────────────────────

    public static function pendingOrders(Request $r, array $f): array
    {
        if ($f['channel'] === 'counter') return ReportController::out([ReportController::col('so_no', 'Order')], []);
        $p = [];
        $sql = "SELECT so.id AS so_id, so.so_no, so.status, so.channel, so.order_date, so.required_date, p.name AS customer, sc.name AS school, it.name AS item, v.size, it.uom, sl.qty AS ordered, sl.dispatched_qty AS dispatched,
                       (sl.qty - sl.dispatched_qty) AS pending, sl.reserved_qty AS reserved, GREATEST(sl.qty - sl.dispatched_qty - sl.reserved_qty, 0) AS short,
                       ROUND(sl.amount * (sl.qty - sl.dispatched_qty) / NULLIF(sl.qty, 0), 2) AS value, GREATEST(DATEDIFF(CURDATE(), so.required_date), 0) AS days_late
                  FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id
                  JOIN item_variants v ON v.id = sl.variant_id JOIN items it ON it.id = v.item_id
                 WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched','credit_hold') AND sl.qty - sl.dispatched_qty > 0.0005"
            . ReportController::loc($f, 'so.fulfil_location_id', $p) . ReportController::item($f, 'it', $p) . self::orderChannel($f, 'so.channel', $p);
        if ($f['party_id']) { $sql .= ' AND so.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['school_id']) { $sql .= ' AND so.school_id = ?'; $p[] = $f['school_id']; }
        $rows = Database::fetchAll($sql . ' ORDER BY so.required_date, so.so_no, sl.id LIMIT 5000', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/sales/orders?open=' . (int)$x['so_id'];
            unset($x['so_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('so_no', 'Order'), ReportController::col('status', 'Status'), ReportController::col('customer', 'Customer'), ReportController::col('school', 'School'),
            ReportController::col('item', 'Item'), ReportController::col('size', 'Size'), ReportController::col('uom', 'Unit'), ReportController::col('ordered', 'Ordered', 'qty'),
            ReportController::col('dispatched', 'Dispatched', 'qty'), ReportController::col('pending', 'Pending', 'qty'), ReportController::col('short', 'Not yet covered', 'qty'),
            ReportController::col('required_date', 'Required by', 'date'), ReportController::col('days_late', 'Days late', 'number'), ReportController::col('value', 'Pending value', 'money'),
        ], $rows, ['by_unit' => self::byUnit($rows, 'pending'), 'value' => self::sum($rows, 'value')]);
    }

    // ── Dispatch register ───────────────────────────────────────────────────────────────────────

    public static function dispatchRegister(Request $r, array $f): array
    {
        if ($f['channel'] === 'counter') return ReportController::out([ReportController::col('dispatch_no', 'Dispatch')], []);
        $p = [$f['from'], $f['to']];
        $sql = "SELECT so.id AS so_id, d.invoice_id, d.dispatch_no, DATE(d.packed_at) AS packed, d.dispatch_date, d.status, d.check_status, so.so_no, p.name AS customer, sc.name AS school, l.name AS location,
                       (SELECT SUM(qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS qty, i.invoice_no, i.total AS invoice_value,
                       COALESCE(tr.name, d.carrier) AS transporter, d.vehicle_no, d.lr_no, d.ewb_no,
                       IF(i.total > " . (float)Gst::EWAY_BILL_THRESHOLD . " AND (d.ewb_no IS NULL OR d.ewb_no = ''), 'Missing', IF(d.ewb_no IS NULL OR d.ewb_no = '', '', 'Yes')) AS ewb
                  FROM dispatches d JOIN sales_orders so ON so.id = d.so_id JOIN parties p ON p.id = so.party_id JOIN locations l ON l.id = d.location_id
                  LEFT JOIN schools sc ON sc.id = d.school_id LEFT JOIN invoices i ON i.id = d.invoice_id LEFT JOIN transporters tr ON tr.id = d.transporter_id
                 WHERE DATE(d.packed_at) BETWEEN ? AND ? AND d.status <> 'cancelled'" . ReportController::loc($f, 'd.location_id', $p) . self::orderChannel($f, 'so.channel', $p);
        if ($f['party_id']) { $sql .= ' AND so.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['school_id']) { $sql .= ' AND d.school_id = ?'; $p[] = $f['school_id']; }
        $rows = Database::fetchAll($sql . ' ORDER BY d.packed_at, d.id LIMIT 5000', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/sales/dispatch?q=' . urlencode((string)$x['dispatch_no']);
            $links = ['so_no' => '/sales/orders?open=' . (int)$x['so_id']];
            if (!empty($x['invoice_id'])) $links['invoice_no'] = '/accounts/invoices?open=' . (int)$x['invoice_id'];
            $x['_links'] = $links;
            unset($x['so_id'], $x['invoice_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('dispatch_no', 'Dispatch'), ReportController::col('packed', 'Packed', 'date'), ReportController::col('dispatch_date', 'Shipped', 'date'), ReportController::col('so_no', 'Order'),
            ReportController::col('customer', 'Customer'), ReportController::col('school', 'School'), ReportController::col('location', 'From'), ReportController::col('qty', 'Pieces', 'qty'),
            ReportController::col('invoice_no', 'Invoice'), ReportController::col('invoice_value', 'Invoice value', 'money'), ReportController::col('transporter', 'Transporter'),
            ReportController::col('vehicle_no', 'Vehicle'), ReportController::col('lr_no', 'LR no'), ReportController::col('ewb_no', 'E-way bill'), ReportController::col('ewb', 'EWB'),
            ReportController::col('status', 'Status'), ReportController::col('check_status', 'School count'),
        ], $rows, ['qty' => round(array_sum(array_map(fn($x) => (float)$x['qty'], $rows)), 3), 'invoice_value' => self::sum($rows, 'invoice_value'), 'ewb_missing' => count(array_filter($rows, fn($x) => $x['ewb'] === 'Missing'))]);
    }

    // ── Returns register ────────────────────────────────────────────────────────────────────────

    public static function returnsRegister(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $sql = "SELECT rt.credit_note_id, rt.return_no, rt.return_date, rt.source_type, p.name AS customer, l.name AS location, rt.reason, rt.condition_code, rt.refund_type, rt.refund_amount, rt.status,
                       cn.invoice_no AS credit_note, (SELECT SUM(qty) FROM sales_return_lines WHERE return_id = rt.id) AS qty,
                       IF(rt.source_type = 'dispatch', (SELECT dispatch_no FROM dispatches WHERE id = rt.source_id), (SELECT bill_no FROM pos_bills WHERE id = rt.source_id)) AS source_no
                  FROM sales_returns rt LEFT JOIN parties p ON p.id = rt.party_id JOIN locations l ON l.id = rt.location_id LEFT JOIN invoices cn ON cn.id = rt.credit_note_id
                 WHERE rt.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'rt.location_id', $p);
        if ($f['party_id']) { $sql .= ' AND rt.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['channel'] === 'counter') $sql .= " AND rt.source_type = 'pos_bill'";
        elseif ($f['channel']) { $sql .= " AND rt.source_type = 'dispatch' AND EXISTS (SELECT 1 FROM sales_orders so WHERE so.id = rt.so_id AND so.channel = ?)"; $p[] = $f['channel']; }
        $rows = Database::fetchAll($sql . ' ORDER BY rt.return_date, rt.id LIMIT 5000', $p);
        foreach ($rows as &$x) {
            $x['_open'] = '/sales/dispatch?tab=returns&q=' . urlencode((string)$x['return_no']);
            if (!empty($x['credit_note_id'])) $x['_links'] = ['credit_note' => '/accounts/invoices?tab=credit_notes&open=' . (int)$x['credit_note_id']];
            unset($x['credit_note_id']);
        }
        unset($x);
        return ReportController::out([
            ReportController::col('return_no', 'Return'), ReportController::col('return_date', 'Date', 'date'), ReportController::col('source_type', 'Against'), ReportController::col('source_no', 'Dispatch / bill'),
            ReportController::col('customer', 'Customer'), ReportController::col('location', 'Location'), ReportController::col('reason', 'Reason'), ReportController::col('condition_code', 'Condition'),
            ReportController::col('qty', 'Pieces', 'qty'), ReportController::col('refund_type', 'Settled by'), ReportController::col('refund_amount', 'Amount', 'money'),
            ReportController::col('credit_note', 'Credit note'), ReportController::col('status', 'Stock status'),
        ], $rows, ['qty' => round(array_sum(array_map(fn($x) => (float)$x['qty'], $rows)), 3), 'refund_amount' => self::sum($rows, 'refund_amount')]);
    }

    // ── Target vs actual ────────────────────────────────────────────────────────────────────────

    public static function salesVsTarget(Request $r, array $f): array
    {
        $months = [];
        for ($t = strtotime(substr($f['from'], 0, 7) . '-01'), $end = strtotime(substr($f['to'], 0, 7) . '-01'); $t <= $end && count($months) < 12; $t = strtotime('+1 month', $t)) $months[] = date('Y-m', $t);
        $dims = in_array($f['group_by'], ['salesperson', 'school', 'channel', 'location'], true) ? [$f['group_by']] : ['salesperson', 'school', 'channel', 'location'];
        $rows = [];
        foreach ($months as $m) {
            foreach ($dims as $d) {
                $targets = Database::fetchAll('SELECT * FROM sales_targets WHERE period = ? AND dimension = ? ORDER BY id', [$m, $d]);
                if (!$targets) continue;
                $ach = TargetController::achievement($m, $d);
                foreach ($targets as $t) {
                    if ($d === 'location' && $f['location_ids'] && !in_array((int)$t['ref_id'], $f['location_ids'], true)) continue;
                    if ($d === 'location' && $f['restricted'] && !$f['location_ids']) continue;
                    if ($d === 'school' && $f['school_id'] && (int)$t['ref_id'] !== (int)$f['school_id']) continue;
                    if ($d === 'channel' && $f['channel'] && $t['ref_value'] !== $f['channel']) continue;
                    $x = TargetController::row($t, $ach[$t['ref_key']] ?? ['amount' => 0, 'qty' => 0]);
                    $rows[] = ['period' => $m, 'dimension' => ucfirst($d), 'subject' => $x['ref_name'], 'target' => $x['target_amount'], 'achieved' => $x['achieved_amount'],
                        'pct' => $x['pct'], 'remaining' => $x['remaining'], 'target_qty' => $x['target_qty'], 'achieved_qty' => $x['achieved_qty'],
                        '_open' => "/sales/targets?period=$m&dim=$d"];
                }
            }
        }
        $tt = self::sum($rows, 'target');
        $ta = self::sum($rows, 'achieved');
        return ReportController::out([
            ReportController::col('period', 'Month'), ReportController::col('dimension', 'Target for'), ReportController::col('subject', 'Name'), ReportController::col('target', 'Target', 'money'),
            ReportController::col('achieved', 'Achieved', 'money'), ReportController::col('pct', 'Achieved %', 'pct'), ReportController::col('remaining', 'To go', 'money'),
            ReportController::col('target_qty', 'Target qty', 'qty'), ReportController::col('achieved_qty', 'Achieved qty', 'qty'),
        ], $rows, ['target' => $tt, 'achieved' => $ta, 'pct' => $tt > 0 ? round($ta / $tt * 100, 1) : null]);
    }

    // ── Gross margin ────────────────────────────────────────────────────────────────────────────

    /** Unit cost with its basis: the moving average, else the standard cost, else the last goods-receipt rate. @return array{0:?float,1:string} */
    public static function unitCost(int $variantId): array
    {
        static $cache = [];
        if (isset($cache[$variantId])) return $cache[$variantId];
        $cost = null;
        if (class_exists('Valuation') && method_exists('Valuation', 'avgCost')) {
            try { $c = Valuation::avgCost($variantId); if (is_numeric($c) && (float)$c > 0) return $cache[$variantId] = [(float)$c, 'Average cost']; } catch (Throwable) { /* fall through */ }
        }
        $std = Database::value('SELECT standard_cost FROM item_variants WHERE id = ?', [$variantId]);
        if ($std !== null && (float)$std > 0) return $cache[$variantId] = [(float)$std, 'Standard cost'];
        $rate = Database::value('SELECT rate FROM goods_receipt_lines WHERE variant_id = ? AND qty_accepted > 0 AND rate > 0 ORDER BY id DESC LIMIT 1', [$variantId]);
        if ($rate !== null && $rate !== false) return $cache[$variantId] = [(float)$rate, 'Last purchase'];
        return $cache[$variantId] = [$cost, 'No cost'];
    }

    /** Sales value (before GST) less cost of what was sold, net of header discounts and returns, honoring piece costs. */
    public static function grossMargin(Request $r, array $f): array
    {
        $out = [];
        $put = function (array $rows, int $sign = 1) use (&$out) {
            foreach ($rows as $x) {
                $qty = (float)$x['qty'];
                $pieceCost = isset($x['piece_cost_sum']) ? (float)$x['piece_cost_sum'] : 0.0;
                $pieceQty = isset($x['piece_cost_qty']) ? (float)$x['piece_cost_qty'] : 0.0;
                $restQty = round($qty - $pieceQty, 3);
                $k = $x['item_id'];
                $out[$k] ??= ['sku' => $x['sku'], 'item' => $x['item'], 'uom' => $x['uom'], 'qty' => 0.0, 'sales' => 0.0, 'cost' => 0.0, 'unknown_qty' => 0.0, 'basis' => []];
                $out[$k]['qty'] += $sign * $qty;
                $out[$k]['sales'] += $sign * (float)$x['taxable'];
                if ($pieceQty > 0.0004) {
                    $out[$k]['cost'] += $sign * $pieceCost;
                    $out[$k]['basis']['Piece cost'] = true;
                }
                if (abs($restQty) > 0.0004) {
                    [$unit, $basis] = self::unitCost((int)$x['variant_id']);
                    if ($unit === null) $out[$k]['unknown_qty'] += $sign * $restQty;
                    else $out[$k]['cost'] += $sign * $unit * $restQty;
                    $out[$k]['basis'][$basis] = true;
                }
            }
        };
        if (self::wantOrders($f)) {
            $p = [$f['from'], $f['to']];
            $taxableExpr = ReportController::dispatchLineInvoiceExpr('taxable', 'dl', 'sl', 'i');
            $sql = "SELECT v.id AS variant_id, it.id AS item_id, it.sku, it.name AS item, it.uom,
                           SUM(dl.qty) AS qty, ROUND(SUM($taxableExpr), 2) AS taxable, 0 AS piece_cost_sum, 0 AS piece_cost_qty
                      FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                      JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                      JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN sales_orders so ON so.id = d.so_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
                     WHERE i.invoice_date BETWEEN ? AND ?" . ReportController::loc($f, 'i.location_id', $p) . ReportController::item($f, 'it', $p) . self::orderChannel($f, 'so.channel', $p);
            if ($f['party_id']) { $sql .= ' AND so.party_id = ?'; $p[] = $f['party_id']; }
            $put(Database::fetchAll($sql . ' GROUP BY v.id, it.id, it.sku, it.name, it.uom', $p), 1);
        }
        if (self::wantCounter($f)) {
            $p = [$f['from'], $f['to']];
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            $posExtra = self::posChannelSql($f, 'l');
            if ($f['party_id']) { $posExtra .= ' AND b.party_id = ?'; $p[] = $f['party_id']; }
            $put(Database::fetchAll(
                "SELECT v.id AS variant_id, it.id AS item_id, it.sku, it.name AS item, it.uom,
                        SUM(pl.qty) AS qty,
                        ROUND(SUM(($posNet) / (1 + pl.tax_rate / 100)), 2) AS taxable,
                        COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, pb.cost * pl.qty, 0)), 0) AS piece_cost_sum,
                        COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, pl.qty, 0)), 0) AS piece_cost_qty
                   FROM pos_bill_lines pl
                   JOIN pos_bills b ON b.id = pl.bill_id
                   JOIN locations l ON l.id = b.location_id
                   JOIN item_variants v ON v.id = pl.variant_id
                   JOIN items it ON it.id = v.item_id
                   LEFT JOIN piece_barcodes pb ON pl.piece_code IS NOT NULL AND pb.code = pl.piece_code
                  WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$posExtra" . ReportController::loc($f, 'b.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY v.id, it.id, it.sku, it.name, it.uom', $p), 1);
        }
        if ($f['include_returns']) {
            if (self::wantCounter($f)) {
                $p = [$f['from'], $f['to']];
                $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                $extra = self::posChannelSql($f, 'l');
                if ($f['party_id']) { $extra .= ' AND COALESCE(rt.party_id, b.party_id) = ?'; $p[] = $f['party_id']; }
                $put(Database::fetchAll(
                    "SELECT v.id AS variant_id, it.id AS item_id, it.sku, it.name AS item, it.uom,
                            SUM(x.qty) AS qty,
                            ROUND(SUM(($retNet) / (1 + COALESCE(pl.tax_rate, it.tax_rate, 0) / 100)), 2) AS taxable,
                            COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, pb.cost * x.qty, 0)), 0) AS piece_cost_sum,
                            COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, x.qty, 0)), 0) AS piece_cost_qty
                       FROM sales_return_lines x
                       JOIN sales_returns rt ON rt.id = x.return_id
                       JOIN pos_bills b ON rt.source_type = 'pos_bill' AND b.id = rt.source_id
                       JOIN locations l ON l.id = rt.location_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                       LEFT JOIN piece_barcodes pb ON pl.piece_code IS NOT NULL AND pb.code = pl.piece_code
                       JOIN item_variants v ON v.id = x.variant_id
                       JOIN items it ON it.id = v.item_id
                      WHERE rt.return_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'rt.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY v.id, it.id, it.sku, it.name, it.uom', $p), -1);
            }
            if (self::wantOrders($f)) {
                $p = [$f['from'], $f['to']];
                $extra = self::orderChannel($f, 'so.channel', $p);
                if ($f['party_id']) { $extra .= ' AND COALESCE(rt.party_id, so.party_id) = ?'; $p[] = $f['party_id']; }
                $taxableRet = ReportController::hasColumn('sales_return_lines', 'credit_money_snapshot')
                    ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.taxable')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.taxable')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate / (1 + COALESCE(it.tax_rate, 0) / 100), 2))"
                    : 'ROUND(x.qty * x.rate / (1 + COALESCE(it.tax_rate, 0) / 100), 2)';
                $put(Database::fetchAll(
                    "SELECT v.id AS variant_id, it.id AS item_id, it.sku, it.name AS item, it.uom,
                            SUM(x.qty) AS qty, ROUND(SUM($taxableRet), 2) AS taxable, 0 AS piece_cost_sum, 0 AS piece_cost_qty
                       FROM sales_return_lines x
                       JOIN sales_returns rt ON rt.id = x.return_id
                       LEFT JOIN sales_orders so ON so.id = rt.so_id
                       JOIN item_variants v ON v.id = x.variant_id
                       JOIN items it ON it.id = v.item_id
                      WHERE rt.source_type = 'dispatch' AND rt.return_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'rt.location_id', $p) . ReportController::item($f, 'it', $p) . ' GROUP BY v.id, it.id, it.sku, it.name, it.uom', $p), -1);
            }
        }
        $rows = [];
        foreach ($out as $x) {
            if (abs($x['qty']) < 0.0005 && abs($x['sales']) < 0.005) continue;
            $unknown = max(0.0, $x['unknown_qty']);
            $known = $x['qty'] - $unknown > 0.0005;
            $margin = $unknown > 0.0005 ? null : round($x['sales'] - $x['cost'], 2);
            $rows[] = ['item' => $x['item'], 'uom' => $x['uom'], 'qty' => round($x['qty'], 3), 'sales' => round($x['sales'], 2), 'cost' => $known || $unknown <= 0.0005 ? round($x['cost'], 2) : null,
                'margin' => $margin, 'margin_pct' => $margin !== null && $x['sales'] > 0 ? round($margin / $x['sales'] * 100, 1) : null,
                'basis' => $unknown > 0.0005 ? ($known ? 'Partly without cost' : 'No cost') : implode(' / ', array_keys($x['basis'])),
                '_open' => '/inventory/stock?q=' . urlencode((string)$x['sku'])];
        }
        usort($rows, fn($a, $b) => ($b['margin'] ?? -INF) <=> ($a['margin'] ?? -INF));
        $costed = array_filter($rows, fn($x) => $x['margin'] !== null);
        $ts = round(array_sum(array_column($costed, 'sales')), 2);
        $tm = round(array_sum(array_column($costed, 'margin')), 2);
        return ReportController::out([
            ReportController::col('item', 'Item'), ReportController::col('uom', 'Unit'), ReportController::col('qty', 'Net sold', 'qty'), ReportController::col('sales', 'Sales (before GST)', 'money'),
            ReportController::col('cost', 'Cost', 'money'), ReportController::col('margin', 'Margin', 'money'), ReportController::col('margin_pct', 'Margin %', 'pct'), ReportController::col('basis', 'Cost taken from'),
        ], $rows, ['sales' => $ts, 'margin' => $tm, 'margin_pct' => $ts > 0 ? round($tm / $ts * 100, 1) : null, 'by_unit' => self::byUnit($rows, 'qty'), 'no_cost_items' => count($rows) - count($costed)]);
    }

    // ── GA3-37: Combined daily sales summary (Orders + Counter less returns) ───────────────────

    public static function dailySalesSummary(Request $r, array $f): array
    {
        $byDay = [];
        $touch = function (string $d) use (&$byDay): void {
            $byDay[$d] ??= ['day' => $d, 'order_docs' => 0, 'order_sales' => 0.0, 'counter_bills' => 0, 'counter_sales' => 0.0, 'returns' => 0.0];
        };
        if (self::wantOrders($f)) {
            $p = [$f['from'], $f['to']];
            $ch = self::orderChannel($f, 'so.channel', $p);
            foreach (Database::fetchAll(
                "SELECT i.invoice_date AS day, COUNT(DISTINCT i.id) AS docs, COALESCE(SUM(i.total),0) AS val
                   FROM invoices i LEFT JOIN sales_orders so ON so.id = i.so_id
                  WHERE i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                    AND i.invoice_date BETWEEN ? AND ?$ch" . ReportController::loc($f, 'i.location_id', $p) . ' GROUP BY i.invoice_date', $p
            ) as $x) {
                $touch($x['day']);
                $byDay[$x['day']]['order_docs'] += (int)$x['docs'];
                $byDay[$x['day']]['order_sales'] = round($byDay[$x['day']]['order_sales'] + (float)$x['val'], 2);
            }
        }
        if (self::wantCounter($f)) {
            $p = [$f['from'], $f['to']];
            $extra = self::posChannelSql($f, 'l');
            foreach (Database::fetchAll(
                "SELECT DATE(b.billed_at) AS day, COUNT(*) AS bills, COALESCE(SUM(b.net_amount),0) AS val
                   FROM pos_bills b JOIN locations l ON l.id = b.location_id
                  WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?$extra" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY day', $p
            ) as $x) {
                $touch($x['day']);
                $byDay[$x['day']]['counter_bills'] += (int)$x['bills'];
                $byDay[$x['day']]['counter_sales'] = round($byDay[$x['day']]['counter_sales'] + (float)$x['val'], 2);
            }
        }
        if ($f['include_returns']) {
            if (self::wantCounter($f)) {
                $p = [$f['from'], $f['to']];
                $extra = self::posChannelSql($f, 'l');
                $retExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                foreach (Database::fetchAll(
                    "SELECT t.day, GREATEST(COALESCE(SUM(t.line_val),0) - COALESCE(SUM(t.clawback),0), 0) AS val
                       FROM (
                         SELECT sr.return_date AS day, 0 AS clawback,
                                COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0) AS line_val
                           FROM sales_returns sr JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id JOIN locations l ON l.id = sr.location_id
                          WHERE sr.return_date BETWEEN ? AND ? AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')$extra" . ReportController::loc($f, 'sr.location_id', $p) . "
                       ) t GROUP BY t.day", $p
                ) as $x) {
                    $touch($x['day']);
                    $byDay[$x['day']]['returns'] = round($byDay[$x['day']]['returns'] + (float)$x['val'], 2);
                }
            }
            if (self::wantOrders($f)) {
                $p = [$f['from'], $f['to']];
                $ch = self::orderChannel($f, 'so.channel', $p);
                foreach (Database::fetchAll(
                    "SELECT i.invoice_date AS day, COALESCE(SUM(i.total),0) AS val
                       FROM invoices i LEFT JOIN sales_orders so ON so.id = i.so_id
                       LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                      WHERE i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                        AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                        AND i.invoice_date BETWEEN ? AND ?$ch" . ReportController::loc($f, 'i.location_id', $p) . ' GROUP BY i.invoice_date', $p
                ) as $x) {
                    $touch($x['day']);
                    $byDay[$x['day']]['returns'] = round($byDay[$x['day']]['returns'] + (float)$x['val'], 2);
                }
                // Dispatch returns without a credit note (no-charge replacements / warranty / refund_type = none) also reduce net order sales.
                $p2 = [$f['from'], $f['to']];
                $drCh = self::orderChannel($f, 'so.channel', $p2);
                foreach (Database::fetchAll(
                    "SELECT sr.return_date AS day, COALESCE(SUM(ROUND(x.qty * x.rate, 2)), 0) AS val
                       FROM sales_returns sr
                       JOIN sales_return_lines x ON x.return_id = sr.id
                       LEFT JOIN sales_orders so ON so.id = sr.so_id
                      WHERE sr.source_type = 'dispatch' AND sr.credit_note_id IS NULL
                        AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')
                        AND sr.return_date BETWEEN ? AND ?$drCh" . ReportController::loc($f, 'sr.location_id', $p2) . ' GROUP BY sr.return_date',
                    $p2
                ) as $x) {
                    $touch($x['day']);
                    $byDay[$x['day']]['returns'] = round($byDay[$x['day']]['returns'] + (float)$x['val'], 2);
                }
            }
        }
        krsort($byDay);
        $rows = [];
        foreach ($byDay as $d) {
            $d['gross_sales'] = round($d['order_sales'] + $d['counter_sales'], 2);
            $d['net_sales'] = round($d['gross_sales'] - $d['returns'], 2);
            if ($d['counter_bills'] > 0 && Permission::can($r->user, 'pos.use')) {
                $d['_open'] = '/sales/pos?' . http_build_query(array_filter([
                    'tab' => 'bills', 'date' => $d['day'], 'location_ids' => implode(',', $f['location_ids']), 'channel' => $f['channel'],
                ]));
            }
            $rows[] = $d;
        }
        return ReportController::out([
            ReportController::col('day', 'Date', 'date'), ReportController::col('order_docs', 'Order invoices', 'number'), ReportController::col('order_sales', 'Order sales', 'money'),
            ReportController::col('counter_bills', 'Counter bills', 'number'), ReportController::col('counter_sales', 'Counter sales', 'money'),
            ReportController::col('gross_sales', 'Gross sales', 'money'), ReportController::col('returns', 'Returns', 'money'), ReportController::col('net_sales', 'Net sales', 'money'),
        ], $rows, [
            'order_sales' => self::sum($rows, 'order_sales'), 'counter_sales' => self::sum($rows, 'counter_sales'),
            'gross_sales' => self::sum($rows, 'gross_sales'), 'returns' => self::sum($rows, 'returns'), 'net_sales' => self::sum($rows, 'net_sales'),
        ], ['formula' => 'Reconciles with Sales by channel: excludes POS on-account mirror invoices (GA3-10) and deducts all counter returns + order/manual credit notes.']);
    }

    // ── GA3-37: Collection efficiency & DSO ─────────────────────────────────────────────────────

    public static function collectionEfficiency(Request $r, array $f): array
    {
        $p = [$f['from'], $f['to']];
        $extra = self::orderChannel($f, 'so.channel', $p);
        if ($f['party_id']) { $extra .= ' AND i.party_id = ?'; $p[] = $f['party_id']; }
        if ($f['school_id']) { $extra .= ' AND so.school_id = ?'; $p[] = $f['school_id']; }
        $invs = Database::fetchAll(
            "SELECT i.id, i.party_id, pt.name AS customer, i.invoice_date, i.due_date, i.total, i.paid, i.status
               FROM invoices i
               JOIN parties pt ON pt.id = i.party_id
               LEFT JOIN sales_orders so ON so.id = i.so_id
              WHERE i.doc_type IN ('sales','debit_note') AND i.status <> 'cancelled'
                AND i.invoice_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'i.location_id', $p) . ' ORDER BY pt.name, i.invoice_date',
            $p
        );
        $paidDate = [];
        if ($invs) {
            $ids = array_map(fn($x) => (int)$x['id'], $invs);
            $ph = Database::placeholders($ids);
            foreach (Database::fetchAll(
                "SELECT a.doc_id, MAX(p.payment_date) AS dt FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                  WHERE a.doc_type = 'invoice' AND a.doc_id IN ($ph) AND p.status = 'posted' GROUP BY a.doc_id", $ids
            ) as $row) {
                if ($row['dt']) $paidDate[(int)$row['doc_id']] = $row['dt'];
            }
        }
        $today = date('Y-m-d');
        $byParty = [];
        foreach ($invs as $inv) {
            $pid = (int)$inv['party_id'];
            $byParty[$pid] ??= ['party_id' => $pid, 'customer' => $inv['customer'], 'invoices' => 0, 'billed' => 0.0, 'collected' => 0.0, 'open_balance' => 0.0, 'overdue' => 0.0, 'settled' => 0, 'on_time' => 0, 'dso_sum' => 0];
            $tot = round((float)$inv['total'], 2);
            $pd = round(min($tot, (float)$inv['paid']), 2);
            $bal = round(max(0.0, $tot - $pd), 2);
            $byParty[$pid]['invoices']++;
            $byParty[$pid]['billed'] = round($byParty[$pid]['billed'] + $tot, 2);
            $byParty[$pid]['collected'] = round($byParty[$pid]['collected'] + $pd, 2);
            $byParty[$pid]['open_balance'] = round($byParty[$pid]['open_balance'] + $bal, 2);
            if ($bal > 0.004 && $inv['due_date'] !== null && $inv['due_date'] < $today) {
                $byParty[$pid]['overdue'] = round($byParty[$pid]['overdue'] + $bal, 2);
            }
            $iid = (int)$inv['id'];
            if (($inv['status'] === 'paid' || $bal <= 0.004) && isset($paidDate[$iid])) {
                $byParty[$pid]['settled']++;
                if ($inv['due_date'] === null || $paidDate[$iid] <= $inv['due_date']) $byParty[$pid]['on_time']++;
                $byParty[$pid]['dso_sum'] += max(0, (int)round((strtotime($paidDate[$iid]) - strtotime((string)$inv['invoice_date'])) / 86400));
            }
        }
        $rows = [];
        foreach ($byParty as $x) {
            $rows[] = [
                'customer' => $x['customer'], 'invoices' => $x['invoices'], 'billed' => $x['billed'], 'collected' => $x['collected'],
                'collection_pct' => $x['billed'] > 0 ? round(100 * $x['collected'] / $x['billed'], 1) : null,
                'on_time_pct' => $x['settled'] > 0 ? round(100 * $x['on_time'] / $x['settled'], 1) : null,
                'avg_days_to_pay' => $x['settled'] > 0 ? round($x['dso_sum'] / $x['settled'], 1) : null,
                'open_balance' => $x['open_balance'], 'overdue' => $x['overdue'],
                '_open' => '/accounts/statements/' . $x['party_id'],
            ];
        }
        usort($rows, fn($a, $b) => $b['billed'] <=> $a['billed']);
        $totBilled = self::sum($rows, 'billed');
        $totColl = self::sum($rows, 'collected');
        return ReportController::out([
            ReportController::col('customer', 'Customer'), ReportController::col('invoices', 'Documents', 'number'),
            ReportController::col('billed', 'Billed', 'money'), ReportController::col('collected', 'Collected', 'money'),
            ReportController::col('collection_pct', 'Collected %', 'pct'), ReportController::col('on_time_pct', 'On-time %', 'pct'),
            ReportController::col('avg_days_to_pay', 'Avg days to pay', 'number'), ReportController::col('open_balance', 'Open balance', 'money'),
            ReportController::col('overdue', 'Overdue', 'money'),
        ], $rows, [
            'billed' => $totBilled, 'collected' => $totColl,
            'collection_pct' => $totBilled > 0 ? round(100 * $totColl / $totBilled, 1) : null,
            'open_balance' => self::sum($rows, 'open_balance'), 'overdue' => self::sum($rows, 'overdue'),
        ], ['formula' => 'Collected % = Paid ÷ Billed on sales invoices & customer debit notes dated in the period. Avg days to pay = mean days from invoice date to final posted payment on settled documents.']);
    }

    // ── GA3-37: Returns & defect analysis ───────────────────────────────────────────────────────

    public static function returnsAnalysis(Request $r, array $f): array
    {
        $byItem = $f['group_by'] === 'item';
        $p = [$f['from'], $f['to']];
        $chSql = '';
        if ($f['channel'] === 'counter') $chSql = " AND rt.source_type = 'pos_bill'";
        elseif ($f['channel'] === 'stall') $chSql = " AND rt.source_type = 'pos_bill' AND l.type = 'stall'";
        elseif ($f['channel'] === 'retail_pos') $chSql = " AND rt.source_type = 'pos_bill' AND l.type <> 'stall'";
        elseif ($f['channel']) { $chSql = " AND rt.source_type = 'dispatch' AND so.channel = ?"; $p[] = $f['channel']; }

        $posRetExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
        $dispRetExpr = ReportController::hasColumn('sales_return_lines', 'credit_money_snapshot')
            ? "COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(x.credit_money_snapshot, '$.total')) AS DECIMAL(14,2)), CAST(JSON_UNQUOTE(JSON_EXTRACT(x.money_snapshot, '$.total')) AS DECIMAL(14,2)), ROUND(x.qty * x.rate, 2))"
            : 'ROUND(x.qty * x.rate, 2)';
        $valExpr = "IF(rt.source_type = 'pos_bill', $posRetExpr, $dispRetExpr)";
        $groupCol = $byItem ? "CONCAT(it.name, IF(v.size IS NULL OR v.size = '', '', CONCAT(' · ', v.size)))" : "COALESCE(NULLIF(TRIM(rt.reason), ''), 'Not specified')";
        $rows = Database::fetchAll(
            "SELECT $groupCol AS subject,
                    COUNT(DISTINCT rt.id) AS returns_count,
                    ROUND(SUM(x.qty), 3) AS returned_qty,
                    ROUND(SUM(IF(rt.condition_code = 'damaged', x.qty, 0)), 3) AS defect_qty,
                    ROUND(SUM($valExpr), 2) AS returned_value
               FROM sales_return_lines x
               JOIN sales_returns rt ON rt.id = x.return_id
               JOIN locations l ON l.id = rt.location_id
               JOIN item_variants v ON v.id = x.variant_id
               JOIN items it ON it.id = v.item_id
               LEFT JOIN pos_bills b ON rt.source_type = 'pos_bill' AND b.id = rt.source_id
               LEFT JOIN pos_bill_lines pl ON rt.source_type = 'pos_bill' AND pl.id = x.source_line_id
               LEFT JOIN sales_orders so ON rt.source_type = 'dispatch' AND so.id = rt.so_id
              WHERE rt.return_date BETWEEN ? AND ?$chSql" . ReportController::loc($f, 'rt.location_id', $p) . ReportController::item($f, 'it', $p) . '
              GROUP BY subject ORDER BY returned_value DESC',
            $p
        );
        // Denominator: total gross sales in the same period & scope (orders + counter, excluding POS mirror invoices).
        $grossSales = 0.0;
        if (self::wantCounter($f)) {
            $pc = [$f['from'], $f['to']];
            $grossSales += (float)Database::value(
                "SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b JOIN locations l ON l.id = b.location_id
                  WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ?" . self::posChannelSql($f, 'l') . ReportController::loc($f, 'b.location_id', $pc), $pc
            );
        }
        if (self::wantOrders($f)) {
            $po = [$f['from'], $f['to']];
            $ch = self::orderChannel($f, 'so.channel', $po);
            $grossSales += (float)Database::value(
                "SELECT COALESCE(SUM(i.total),0) FROM invoices i LEFT JOIN sales_orders so ON so.id = i.so_id
                  WHERE i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                    AND i.invoice_date BETWEEN ? AND ?$ch" . ReportController::loc($f, 'i.location_id', $po), $po
            );
        }
        foreach ($rows as &$x) {
            $x['defect_pct'] = (float)$x['returned_qty'] > 0 ? round(100 * (float)$x['defect_qty'] / (float)$x['returned_qty'], 1) : 0.0;
            $x['return_pct'] = $grossSales > 0 ? round(100 * (float)$x['returned_value'] / $grossSales, 2) : null;
            $x['_open'] = '/sales/dispatch?tab=returns';
        }
        unset($x);
        $totRet = self::sum($rows, 'returned_value');
        return ReportController::out([
            ReportController::col('subject', $byItem ? 'Item / size' : 'Return reason'),
            ReportController::col('returns_count', 'Returns', 'number'),
            ReportController::col('returned_qty', 'Pieces', 'qty'),
            ReportController::col('defect_qty', 'Damaged / defect', 'qty'),
            ReportController::col('defect_pct', 'Defect %', 'pct'),
            ReportController::col('returned_value', 'Returned value', 'money'),
            ReportController::col('return_pct', '% of gross sales', 'pct'),
        ], $rows, [
            'returned_qty' => round(array_sum(array_column($rows, 'returned_qty')), 3),
            'returned_value' => $totRet,
            'gross_sales' => round($grossSales, 2),
            'return_pct' => $grossSales > 0 ? round(100 * $totRet / $grossSales, 2) : null,
        ], ['formula' => 'Return % = Returned value ÷ Gross sales (invoiced orders + counter bills) for the same period & scope. Defect % = Damaged pieces ÷ Returned pieces.']);
    }

    // ── GA3-37: Combined Salesperson Performance (Orders + POS, per-line attribution, returns & margin) ──

    public static function salespersonPerformance(Request $r, array $f): array
    {
        $agg = [];
        $touch = function (int $sid) use (&$agg): void {
            $agg[$sid] ??= ['order_docs' => 0, 'order_sales' => 0.0, 'counter_bills' => 0, 'counter_sales' => 0.0, 'returns' => 0.0, 'taxable_net' => 0.0, 'cost' => 0.0];
        };

        if (self::wantOrders($f)) {
            $p = [$f['from'], $f['to']];
            $extra = self::orderChannel($f, 'so.channel', $p);
            if ($f['school_id']) { $extra .= ' AND so.school_id = ?'; $p[] = $f['school_id']; }
            foreach (Database::fetchAll(
                "SELECT so.salesperson_id AS sid, COUNT(DISTINCT i.id) AS docs, COALESCE(SUM(i.total),0) AS gross, COALESCE(SUM(i.taxable),0) AS taxable
                   FROM invoices i JOIN sales_orders so ON so.id = i.so_id
                  WHERE so.salesperson_id IS NOT NULL AND i.doc_type IN ('sales','debit_note') AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                    AND i.invoice_date BETWEEN ? AND ?$extra" . ReportController::loc($f, 'i.location_id', $p) . ' GROUP BY so.salesperson_id', $p
            ) as $x) {
                $sid = (int)$x['sid'];
                $touch($sid);
                $agg[$sid]['order_docs'] += (int)$x['docs'];
                $agg[$sid]['order_sales'] = round($agg[$sid]['order_sales'] + (float)$x['gross'], 2);
                $agg[$sid]['taxable_net'] = round($agg[$sid]['taxable_net'] + (float)$x['taxable'], 2);
            }
            // Order line cost
            $pc = [$f['from'], $f['to']];
            $extraC = self::orderChannel($f, 'so.channel', $pc);
            if ($f['school_id']) { $extraC .= ' AND so.school_id = ?'; $pc[] = $f['school_id']; }
            foreach (Database::fetchAll(
                "SELECT so.salesperson_id AS sid, dl.variant_id, SUM(dl.qty) AS qty
                   FROM dispatch_lines dl JOIN dispatches d ON d.id = dl.dispatch_id
                   JOIN invoices i ON i.id = d.invoice_id AND i.doc_type = 'sales' AND i.source_type <> 'pos_bill' AND i.status <> 'cancelled'
                   JOIN sales_orders so ON so.id = d.so_id
                  WHERE so.salesperson_id IS NOT NULL AND i.invoice_date BETWEEN ? AND ?$extraC" . ReportController::loc($f, 'i.location_id', $pc) . ' GROUP BY so.salesperson_id, dl.variant_id', $pc
            ) as $x) {
                [$unit] = self::unitCost((int)$x['variant_id']);
                if ($unit !== null) {
                    $sid = (int)$x['sid'];
                    $touch($sid);
                    $agg[$sid]['cost'] = round($agg[$sid]['cost'] + $unit * (float)$x['qty'], 2);
                }
            }
            if ($f['include_returns']) {
                $pr = [$f['from'], $f['to']];
                $extraR = self::orderChannel($f, 'so.channel', $pr);
                if ($f['school_id']) { $extraR .= ' AND so.school_id = ?'; $pr[] = $f['school_id']; }
                foreach (Database::fetchAll(
                    "SELECT so.salesperson_id AS sid, COALESCE(SUM(i.total),0) AS val, COALESCE(SUM(i.taxable),0) AS taxable
                       FROM invoices i LEFT JOIN invoices orig ON orig.id = i.ref_invoice_id
                       JOIN sales_orders so ON so.id = COALESCE(i.so_id, orig.so_id)
                       LEFT JOIN sales_returns sr ON i.source_type = 'sales_return' AND sr.id = i.source_id
                      WHERE so.salesperson_id IS NOT NULL AND i.doc_type = 'credit_note' AND i.status <> 'cancelled'
                        AND (sr.id IS NULL OR sr.source_type <> 'pos_bill')
                        AND i.invoice_date BETWEEN ? AND ?$extraR" . ReportController::loc($f, 'i.location_id', $pr) . ' GROUP BY so.salesperson_id', $pr
                ) as $x) {
                    $sid = (int)$x['sid'];
                    $touch($sid);
                    $agg[$sid]['returns'] = round($agg[$sid]['returns'] + (float)$x['val'], 2);
                    $agg[$sid]['taxable_net'] = round($agg[$sid]['taxable_net'] - (float)$x['taxable'], 2);
                }
            }
        }

        if (self::wantCounter($f)) {
            $p = [$f['from'], $f['to']];
            $extra = self::posChannelSql($f, 'l');
            if ($f['school_id']) { $extra .= ' AND b.school_id = ?'; $p[] = $f['school_id']; }
            $posNet = ReportController::posLineNetExpr('pl', 'b');
            foreach (Database::fetchAll(
                "SELECT COALESCE(pl.salesperson_id, b.salesperson_id) AS sid, pl.variant_id,
                        COUNT(DISTINCT b.id) AS bills, SUM(pl.qty) AS qty,
                        ROUND(SUM($posNet), 2) AS gross,
                        ROUND(SUM(($posNet) / (1 + pl.tax_rate / 100)), 2) AS taxable,
                        COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, pb.cost * pl.qty, 0)), 0) AS piece_cost_sum,
                        COALESCE(SUM(IF(pb.cost IS NOT NULL AND pb.cost > 0, pl.qty, 0)), 0) AS piece_cost_qty
                   FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN locations l ON l.id = b.location_id
                   LEFT JOIN piece_barcodes pb ON pl.piece_code IS NOT NULL AND pb.code = pl.piece_code
                  WHERE b.status <> 'void' AND COALESCE(pl.salesperson_id, b.salesperson_id) IS NOT NULL
                    AND DATE(b.billed_at) BETWEEN ? AND ?$extra" . ReportController::loc($f, 'b.location_id', $p) . ' GROUP BY sid, pl.variant_id', $p
            ) as $x) {
                $sid = (int)$x['sid'];
                $touch($sid);
                $agg[$sid]['counter_sales'] = round($agg[$sid]['counter_sales'] + (float)$x['gross'], 2);
                $agg[$sid]['taxable_net'] = round($agg[$sid]['taxable_net'] + (float)$x['taxable'], 2);
                $restQty = (float)$x['qty'] - (float)$x['piece_cost_qty'];
                $lineCost = (float)$x['piece_cost_sum'];
                if ($restQty > 0.0004) {
                    [$unit] = self::unitCost((int)$x['variant_id']);
                    if ($unit !== null) $lineCost += $unit * $restQty;
                }
                $agg[$sid]['cost'] = round($agg[$sid]['cost'] + $lineCost, 2);
            }
            // Distinct counter bill count per salesperson
            $pb = [$f['from'], $f['to']];
            $extraB = self::posChannelSql($f, 'l');
            if ($f['school_id']) { $extraB .= ' AND b.school_id = ?'; $pb[] = $f['school_id']; }
            foreach (Database::fetchAll(
                "SELECT COALESCE(pl.salesperson_id, b.salesperson_id) AS sid, COUNT(DISTINCT b.id) AS bills
                   FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id JOIN locations l ON l.id = b.location_id
                  WHERE b.status <> 'void' AND COALESCE(pl.salesperson_id, b.salesperson_id) IS NOT NULL
                    AND DATE(b.billed_at) BETWEEN ? AND ?$extraB" . ReportController::loc($f, 'b.location_id', $pb) . ' GROUP BY sid', $pb
            ) as $x) {
                $sid = (int)$x['sid'];
                $touch($sid);
                $agg[$sid]['counter_bills'] = (int)$x['bills'];
            }
            if ($f['include_returns']) {
                $pr = [$f['from'], $f['to']];
                $extraR = self::posChannelSql($f, 'l');
                if ($f['school_id']) { $extraR .= ' AND b.school_id = ?'; $pr[] = $f['school_id']; }
                $retNet = ReportController::posRetLineNetExpr('x', 'pl', 'b');
                foreach (Database::fetchAll(
                    "SELECT COALESCE(pl.salesperson_id, b.salesperson_id) AS sid, x.variant_id, SUM(x.qty) AS qty,
                            ROUND(SUM($retNet), 2) AS val,
                            ROUND(SUM(($retNet) / (1 + COALESCE(pl.tax_rate, 0) / 100)), 2) AS taxable
                       FROM sales_return_lines x JOIN sales_returns sr ON sr.id = x.return_id
                       JOIN pos_bills b ON sr.source_type = 'pos_bill' AND b.id = sr.source_id
                       JOIN locations l ON l.id = sr.location_id
                       LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id
                      WHERE COALESCE(pl.salesperson_id, b.salesperson_id) IS NOT NULL
                        AND sr.return_date BETWEEN ? AND ?$extraR" . ReportController::loc($f, 'sr.location_id', $pr) . ' GROUP BY sid, x.variant_id', $pr
                ) as $x) {
                    $sid = (int)$x['sid'];
                    $touch($sid);
                    $agg[$sid]['returns'] = round($agg[$sid]['returns'] + (float)$x['val'], 2);
                    $agg[$sid]['taxable_net'] = round($agg[$sid]['taxable_net'] - (float)$x['taxable'], 2);
                    [$unit] = self::unitCost((int)$x['variant_id']);
                    if ($unit !== null) $agg[$sid]['cost'] = round($agg[$sid]['cost'] - $unit * (float)$x['qty'], 2);
                }
            }
        }

        $names = $agg ? array_column(Database::fetchAll('SELECT id, name FROM staff WHERE id IN (' . Database::placeholders(array_keys($agg)) . ')', array_keys($agg)), 'name', 'id') : [];
        $rows = [];
        foreach ($agg as $sid => $a) {
            $net = round($a['order_sales'] + $a['counter_sales'] - $a['returns'], 2);
            $margin = round($a['taxable_net'] - $a['cost'], 2);
            $rows[] = [
                'salesperson' => $names[$sid] ?? ('Staff #' . $sid),
                'order_docs' => $a['order_docs'], 'order_sales' => $a['order_sales'],
                'counter_bills' => $a['counter_bills'], 'counter_sales' => $a['counter_sales'],
                'returns' => $a['returns'], 'net_sales' => $net,
                'cost' => $a['cost'], 'margin' => $margin,
                'margin_pct' => $a['taxable_net'] > 0 ? round(100 * $margin / $a['taxable_net'], 1) : null,
                '_open' => '/sales/targets',
            ];
        }
        usort($rows, fn($a, $b) => $b['net_sales'] <=> $a['net_sales']);
        return ReportController::out([
            ReportController::col('salesperson', 'Salesperson'), ReportController::col('order_docs', 'Order inv.', 'number'), ReportController::col('order_sales', 'Order sales', 'money'),
            ReportController::col('counter_bills', 'Counter bills', 'number'), ReportController::col('counter_sales', 'Counter sales', 'money'),
            ReportController::col('returns', 'Returns', 'money'), ReportController::col('net_sales', 'Net sales', 'money'),
            ReportController::col('cost', 'Est. cost', 'money'), ReportController::col('margin', 'Gross margin', 'money'), ReportController::col('margin_pct', 'Margin %', 'pct'),
        ], $rows, [
            'order_sales' => self::sum($rows, 'order_sales'), 'counter_sales' => self::sum($rows, 'counter_sales'),
            'returns' => self::sum($rows, 'returns'), 'net_sales' => self::sum($rows, 'net_sales'), 'margin' => self::sum($rows, 'margin'),
        ], ['formula' => 'D-15 basis: per-line POS salesperson (falling back to bill header) + order salesperson, net of all return types (cash, voucher, exchange, credit notes). Margin = net taxable sales − cost.']);
    }
}
