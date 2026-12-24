<?php
declare(strict_types=1);

/**
 * Purchase reports (PU-l), group `purchase`. Contract: backend/reports/README.md.
 *   po_register · grn_register · vendor_purchases · item_purchase_rates · vendor_performance ·
 *   requisition_status · purchase_return_register · msme_dues
 * Quantities of different units (metres, pieces) are never added together: a quantity total is only shown
 * where one row is one item.
 */

/** Sum of a column over rows, to paise. */
$sum = fn(array $rows, string $k): float => round(array_sum(array_map(fn($r) => (float)$r[$k], $rows)), 2);

return [
    'po_register' => ['purchase', 'PO register', 'Every purchase order in the period with its value, GST and how much has been received', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT po.id AS po_id, po.po_no, po.po_date, s.name AS supplier, l.name AS location, po.expected_date, po.status, po.revision,
                           (SELECT COUNT(*) FROM purchase_order_lines x WHERE x.po_id = po.id) AS line_count,
                           po.subtotal, po.tax_amount AS tax, po.freight, po.total,
                           (SELECT ROUND(100 * COALESCE(SUM(LEAST(x.received_qty, x.qty)), 0) / NULLIF(SUM(x.qty), 0), 1) FROM purchase_order_lines x WHERE x.po_id = po.id) AS received_pct
                      FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id
                     WHERE po.po_date BETWEEN ? AND ?" . ReportController::loc($f, 'po.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND po.supplier_id = ?'; $p[] = $f['party_id']; }
            if ($f['item_id'] || $f['category']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM purchase_order_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.po_id = po.id'
                    . ReportController::item($f, 'i', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' ORDER BY po.po_date DESC, po.id DESC', $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/purchase/orders?open=' . (int)$x['po_id'];
                unset($x['po_id']);
            }
            unset($x);
            $placed = array_values(array_filter($rows, fn($x) => !in_array($x['status'], ['draft', 'cancelled'], true)));
            return ReportController::out([
                ReportController::col('po_no', 'PO'), ReportController::col('po_date', 'Date', 'date'), ReportController::col('supplier', 'Supplier'), ReportController::col('location', 'Deliver to'),
                ReportController::col('expected_date', 'Expected', 'date'), ReportController::col('status', 'Status'), ReportController::col('revision', 'Rev', 'number'), ReportController::col('line_count', 'Lines', 'number'),
                ReportController::col('subtotal', 'Before GST', 'money'), ReportController::col('tax', 'GST', 'money'), ReportController::col('freight', 'Freight', 'money'),
                ReportController::col('total', 'Total', 'money'), ReportController::col('received_pct', 'Received', 'pct'),
            ], $rows, ['count' => count($placed), 'subtotal' => $sum($placed, 'subtotal'), 'tax' => $sum($placed, 'tax'), 'total' => $sum($placed, 'total')]);
        }, 'period'],

    'grn_register' => ['purchase', 'GRN register', 'Goods receipts in the period with accepted value, GST and landed cost (cancelled ones are shown, not counted)', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT g.id AS grn_id, g.po_id, g.grn_no, g.receipt_date, s.name AS supplier, po.po_no, l.name AS location, g.supplier_bill_no, g.status,
                           IF(COUNT(DISTINCT i.uom) = 1, MAX(i.uom), 'Mixed') AS uom,
                           COALESCE(SUM(gl.qty_received), 0) AS received, COALESCE(SUM(gl.qty_accepted), 0) AS accepted, COALESCE(SUM(gl.qty_rejected), 0) AS rejected,
                           COALESCE(SUM(gl.qty_accepted * gl.rate), 0) AS taxable, COALESCE(SUM(gl.qty_accepted * gl.rate * gl.tax_rate / 100), 0) AS tax,
                           (SELECT COALESCE(SUM(lc.amount), 0) FROM landed_costs lc WHERE lc.grn_id = g.id) AS landed
                      FROM goods_receipts g JOIN parties s ON s.id = g.supplier_id JOIN locations l ON l.id = g.location_id LEFT JOIN purchase_orders po ON po.id = g.po_id
                      LEFT JOIN goods_receipt_lines gl ON gl.grn_id = g.id
                      LEFT JOIN item_variants v ON v.id = gl.variant_id LEFT JOIN items i ON i.id = v.item_id
                     WHERE g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'g.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND g.supplier_id = ?'; $p[] = $f['party_id']; }
            if ($f['item_id'] || $f['category'] || $f['school_id']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM goods_receipt_lines x JOIN item_variants vx ON vx.id = x.variant_id JOIN items ix ON ix.id = vx.item_id WHERE x.grn_id = g.id'
                    . ReportController::item($f, 'ix', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' GROUP BY g.id ORDER BY g.receipt_date DESC, g.id DESC', $p);
            $liveIds = [];
            foreach ($rows as &$x) {
                $x['value'] = round((float)$x['taxable'] + (float)$x['tax'], 2);
                if ($x['status'] !== 'cancelled') $liveIds[] = (int)$x['grn_id'];
                $x['_open'] = '/purchase/receipts/' . (int)$x['grn_id'];
                if (!empty($x['po_id'])) $x['_links'] = ['po_no' => '/purchase/orders/' . (int)$x['po_id']];
                unset($x['grn_id'], $x['po_id']);
            }
            unset($x);
            $byUnit = [];
            if ($liveIds) {
                $pu = $liveIds;
                $itemW = ReportController::item($f, 'i', $pu);
                foreach (Database::fetchAll(
                    "SELECT i.uom, ROUND(SUM(gl.qty_accepted), 3) AS qty
                       FROM goods_receipt_lines gl JOIN item_variants v ON v.id = gl.variant_id JOIN items i ON i.id = v.item_id
                      WHERE gl.grn_id IN (" . Database::placeholders($liveIds) . ")$itemW GROUP BY i.uom",
                    $pu
                ) as $u) {
                    $byUnit[(string)$u['uom']] = (float)$u['qty'];
                }
            }
            $live = array_values(array_filter($rows, fn($x) => $x['status'] !== 'cancelled'));
            return ReportController::out([
                ReportController::col('grn_no', 'GRN'), ReportController::col('receipt_date', 'Date', 'date'), ReportController::col('supplier', 'Supplier'), ReportController::col('po_no', 'PO (blank: no PO)'),
                ReportController::col('location', 'Into'), ReportController::col('supplier_bill_no', 'Supplier bill'), ReportController::col('status', 'Status'), ReportController::col('uom', 'Unit'),
                ReportController::col('received', 'Received', 'number'), ReportController::col('accepted', 'Accepted', 'number'), ReportController::col('rejected', 'Rejected', 'number'),
                ReportController::col('taxable', 'Accepted value', 'money'), ReportController::col('tax', 'GST', 'money'), ReportController::col('value', 'With GST', 'money'), ReportController::col('landed', 'Landed cost', 'money'),
            ], $rows, ['count' => count($live), 'by_unit' => $byUnit, 'taxable' => $sum($live, 'taxable'), 'tax' => $sum($live, 'tax'), 'value' => $sum($live, 'value'), 'landed' => $sum($live, 'landed')]);
        }, 'period'],

    'vendor_purchases' => ['purchase', 'Supplier-wise purchases', 'What was bought from each supplier in the period, less returns and debit notes (scoped to the chosen location and item filters)', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT s.name AS vendor, s.gstin, COUNT(DISTINCT g.id) AS receipts, COALESCE(SUM(gl.qty_accepted * gl.rate), 0) AS taxable,
                           COALESCE(SUM(gl.qty_accepted * gl.rate * gl.tax_rate / 100), 0) AS tax, s.id AS vendor_id
                      FROM goods_receipts g JOIN parties s ON s.id = g.supplier_id JOIN goods_receipt_lines gl ON gl.grn_id = g.id
                     WHERE g.status <> 'cancelled' AND g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'g.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND g.supplier_id = ?'; $p[] = $f['party_id']; }
            if ($f['item_id'] || $f['category'] || $f['school_id']) {
                $sql .= ' AND gl.variant_id IN (SELECT v.id FROM item_variants v JOIN items i ON i.id = v.item_id WHERE 1 = 1' . ReportController::item($f, 'i', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' GROUP BY s.id ORDER BY taxable DESC', $p);
            foreach ($rows as &$x) {
                $vid = (int)$x['vendor_id'];
                // Scoped landed costs (same location & item/category filters).
                $pl = [$vid, $f['from'], $f['to']];
                $lSql = "SELECT COALESCE(SUM(lc.amount),0) FROM landed_costs lc JOIN goods_receipts g ON g.id = lc.grn_id
                          WHERE g.supplier_id = ? AND g.status <> 'cancelled' AND g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'g.location_id', $pl);
                if ($f['item_id'] || $f['category'] || $f['school_id']) {
                    $lSql .= ' AND EXISTS (SELECT 1 FROM goods_receipt_lines gl2 JOIN item_variants v2 ON v2.id = gl2.variant_id JOIN items i2 ON i2.id = v2.item_id WHERE gl2.grn_id = g.id' . ReportController::item($f, 'i2', $pl) . ')';
                }
                $x['landed'] = round((float)Database::value($lSql, $pl), 2);

                // Scoped purchase returns (includes credit AND replacement returns, filtered by location and item/category).
                $pr = [$vid, $f['from'], $f['to']];
                $rSql = "SELECT COALESCE(SUM(x.qty * x.rate * (1 + x.tax_rate / 100)),0)
                           FROM purchase_return_lines x
                           JOIN purchase_returns pr ON pr.id = x.return_id
                           JOIN item_variants v ON v.id = x.variant_id
                           JOIN items i ON i.id = v.item_id
                          WHERE pr.supplier_id = ? AND pr.status IN ('dispatched','credited','awaiting_replacement','replaced')
                            AND pr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'pr.location_id', $pr) . ReportController::item($f, 'i', $pr);
                $x['returns'] = round((float)Database::value($rSql, $pr), 2);

                // Scoped non-return debit notes (scoped via linked supplier bill / PO / GRN location when location filter is active).
                $pd = [$vid, $f['from'], $f['to']];
                $dnLoc = ($f['location_ids'] || $f['restricted'])
                    ? ReportController::loc($f, 'COALESCE(g.location_id, po.location_id)', $pd)
                    : '';
                $dnSql = "SELECT COALESCE(SUM(dn.total),0)
                            FROM debit_notes dn
                            LEFT JOIN supplier_bills sb ON sb.id = dn.bill_id
                            LEFT JOIN goods_receipts g ON g.id = sb.grn_id
                            LEFT JOIN purchase_orders po ON po.id = COALESCE(sb.po_id, g.po_id)
                           WHERE dn.supplier_id = ? AND dn.status <> 'cancelled' AND dn.reason <> 'purchase_return'
                             AND dn.dn_date BETWEEN ? AND ?$dnLoc";
                if ($f['item_id'] || $f['category'] || $f['school_id']) {
                    // Item-filtered view includes debit notes only when linked to a GRN carrying the filtered item.
                    $dnSql .= ' AND g.id IS NOT NULL AND EXISTS (SELECT 1 FROM goods_receipt_lines gl3 JOIN item_variants v3 ON v3.id = gl3.variant_id JOIN items i3 ON i3.id = v3.item_id WHERE gl3.grn_id = g.id' . ReportController::item($f, 'i3', $pd) . ')';
                }
                $x['debit_notes'] = round((float)Database::value($dnSql, $pd), 2);
                $x['gross'] = round((float)$x['taxable'] + (float)$x['tax'], 2);
                $x['net'] = round($x['gross'] - $x['returns'] - $x['debit_notes'], 2);
                $x['_open'] = '/purchase/vendors/' . $vid;
                unset($x['vendor_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('vendor', 'Supplier'), ReportController::col('gstin', 'GSTIN'), ReportController::col('receipts', 'Receipts', 'number'),
                ReportController::col('taxable', 'Before GST', 'money'), ReportController::col('tax', 'GST', 'money'), ReportController::col('gross', 'Bought', 'money'),
                ReportController::col('returns', 'Returned', 'money'), ReportController::col('debit_notes', 'Other debit notes', 'money'), ReportController::col('net', 'Net purchases', 'money'), ReportController::col('landed', 'Landed cost', 'money'),
            ], $rows, ['taxable' => $sum($rows, 'taxable'), 'tax' => $sum($rows, 'tax'), 'gross' => $sum($rows, 'gross'), 'returns' => $sum($rows, 'returns'), 'debit_notes' => $sum($rows, 'debit_notes'), 'net' => $sum($rows, 'net'), 'landed' => $sum($rows, 'landed')]);
        }, 'period'],

    'item_purchase_rates' => ['purchase', 'Item purchase rates', 'Lowest, highest, average and last rate paid per item and supplier (net of discount, before GST)', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT pl.variant_id, po.supplier_id, v.variant_sku AS sku, " . Stock::LABEL_SQL . " AS item, s.name AS vendor, i.uom, COUNT(*) AS orders, SUM(pl.qty) AS qty,
                           MIN(pl.rate * (1 - pl.discount_pct / 100)) AS min_rate, MAX(pl.rate * (1 - pl.discount_pct / 100)) AS max_rate,
                           SUM(pl.qty * pl.rate * (1 - pl.discount_pct / 100)) / NULLIF(SUM(pl.qty), 0) AS avg_rate
                      FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties s ON s.id = po.supplier_id
                      JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id
                     WHERE po.status IN ('ordered','part_received','received','closed') AND po.po_date BETWEEN ? AND ?" . ReportController::loc($f, 'po.location_id', $p) . ReportController::item($f, 'i', $p);
            if ($f['party_id']) { $sql .= ' AND po.supplier_id = ?'; $p[] = $f['party_id']; }
            $rows = Database::fetchAll($sql . ' GROUP BY pl.variant_id, po.supplier_id ORDER BY item, vendor', $p);
            foreach ($rows as &$x) {
                $last = Database::fetch(
                    "SELECT pl.rate * (1 - pl.discount_pct / 100) AS r, po.po_date FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
                      WHERE pl.variant_id = ? AND po.supplier_id = ? AND po.status IN ('ordered','part_received','received','closed') AND po.po_date BETWEEN ? AND ? ORDER BY po.po_date DESC, po.id DESC LIMIT 1",
                    [(int)$x['variant_id'], (int)$x['supplier_id'], $f['from'], $f['to']]
                );
                $x['last_rate'] = $last ? round((float)$last['r'], 2) : null;
                $x['last_date'] = $last['po_date'] ?? null;
                $x['min_rate'] = round((float)$x['min_rate'], 2);
                $x['max_rate'] = round((float)$x['max_rate'], 2);
                $x['avg_rate'] = round((float)$x['avg_rate'], 2);
                $x['_open'] = '/inventory/stock?q=' . urlencode((string)$x['sku']);
                unset($x['sku']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('item', 'Item'), ReportController::col('vendor', 'Supplier'), ReportController::col('uom', 'Unit'), ReportController::col('orders', 'Orders', 'number'), ReportController::col('qty', 'Qty ordered', 'qty'),
                ReportController::col('min_rate', 'Lowest', 'money'), ReportController::col('max_rate', 'Highest', 'money'), ReportController::col('avg_rate', 'Average', 'money'),
                ReportController::col('last_rate', 'Last', 'money'), ReportController::col('last_date', 'Last bought', 'date'),
            ], $rows, ['rows' => count($rows)]);
        }, 'period'],

    'vendor_performance' => ['purchase', 'Supplier performance', 'On-time delivery, overdue open POs, days late, value-weighted rejection % and returns per supplier', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT s.id AS vendor_id, s.name AS vendor, COUNT(DISTINCT g.id) AS receipts,
                           COUNT(DISTINCT IF(g.po_id IS NOT NULL, g.id, NULL)) AS po_receipts,
                           COUNT(DISTINCT IF(g.po_id IS NOT NULL AND g.receipt_date <= po.expected_date, g.id, NULL)) AS on_time,
                           COUNT(DISTINCT IF(g.po_id IS NOT NULL AND g.receipt_date > po.expected_date, g.id, NULL)) AS late,
                           COALESCE(SUM(IF(g.receipt_date > po.expected_date, DATEDIFF(g.receipt_date, po.expected_date), 0)), 0) AS late_days_sum
                      FROM goods_receipts g JOIN parties s ON s.id = g.supplier_id LEFT JOIN purchase_orders po ON po.id = g.po_id
                     WHERE g.status <> 'cancelled' AND g.receipt_date BETWEEN ? AND ?" . ReportController::loc($f, 'g.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND g.supplier_id = ?'; $p[] = $f['party_id']; }
            if ($f['item_id'] || $f['category'] || $f['school_id']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM goods_receipt_lines gx JOIN item_variants vx ON vx.id = gx.variant_id JOIN items ix ON ix.id = vx.item_id WHERE gx.grn_id = g.id' . ReportController::item($f, 'ix', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' GROUP BY s.id ORDER BY s.name', $p);
            foreach ($rows as &$x) {
                $v = (int)$x['vendor_id'];
                $pq = [$v, $f['from'], $f['to']];
                $q = Database::fetch(
                    "SELECT COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_received)),0) AS rec,
                            COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_rejected)),0) AS rej,
                            COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_received * GREATEST(gl.rate, 0))),0) AS rec_val,
                            COALESCE(SUM(IF(gl.qc_status = 'pending', 0, gl.qty_rejected * GREATEST(gl.rate, 0))),0) AS rej_val,
                            COALESCE(SUM(gl.qty_accepted * gl.rate * (1 + gl.tax_rate / 100)),0) AS val
                       FROM goods_receipt_lines gl
                       JOIN goods_receipts g ON g.id = gl.grn_id
                       JOIN item_variants iv ON iv.id = gl.variant_id
                       JOIN items it ON it.id = iv.item_id
                      WHERE g.supplier_id = ? AND g.status <> 'cancelled' AND g.receipt_date BETWEEN ? AND ?"
                        . ReportController::loc($f, 'g.location_id', $pq) . ReportController::item($f, 'it', $pq),
                    $pq
                );
                $pr = [$v, $f['from'], $f['to']];
                $ret = (float)Database::value(
                    "SELECT COALESCE(SUM(x.qty * x.rate * (1 + x.tax_rate / 100)),0)
                       FROM purchase_return_lines x JOIN purchase_returns pr ON pr.id = x.return_id
                       JOIN item_variants iv ON iv.id = x.variant_id JOIN items it ON it.id = iv.item_id
                      WHERE pr.supplier_id = ? AND pr.status IN ('dispatched','credited','awaiting_replacement','replaced')
                        AND pr.return_date BETWEEN ? AND ?"
                        . ReportController::loc($f, 'pr.location_id', $pr) . ReportController::item($f, 'it', $pr),
                    $pr
                );
                $poP = [$v];
                $poSql = "SELECT COUNT(DISTINCT po.id) AS n, COALESCE(SUM(DATEDIFF(CURDATE(), po.expected_date)), 0) AS delay FROM purchase_orders po
                           WHERE po.supplier_id = ? AND po.status IN ('ordered','part_received')
                             AND po.expected_date IS NOT NULL AND po.expected_date < CURDATE()"
                    . ReportController::loc($f, 'po.location_id', $poP);
                if ($f['item_id'] || $f['category'] || $f['school_id']) {
                    $poSql .= ' AND EXISTS (SELECT 1 FROM purchase_order_lines pl JOIN item_variants iv ON iv.id = pl.variant_id JOIN items it ON it.id = iv.item_id WHERE pl.po_id = po.id' . ReportController::item($f, 'it', $poP) . ')';
                }
                $overdueRow = Database::fetch($poSql, $poP);
                $x['overdue_pos'] = (int)($overdueRow['n'] ?? 0);
                $totalEvents = (int)$x['po_receipts'] + $x['overdue_pos'];
                $totalLate = (int)$x['late'] + $x['overdue_pos'];
                $totalDelay = (float)$x['late_days_sum'] + (float)($overdueRow['delay'] ?? 0);
                $x['on_time_pct'] = $totalEvents > 0 ? round(100 * (int)$x['on_time'] / $totalEvents, 1) : null;
                $x['avg_delay_days'] = $totalLate > 0 ? round($totalDelay / $totalLate, 1) : 0.0;
                // Value-weighted rejection % avoids mixing metres and pieces across a vendor's lines.
                $x['rejected_pct'] = (float)$q['rec_val'] > 0
                    ? round(100 * (float)$q['rej_val'] / (float)$q['rec_val'], 1)
                    : ((float)$q['rec'] > 0 ? round(100 * (float)$q['rej'] / (float)$q['rec'], 1) : null);
                $x['received_value'] = round((float)$q['val'], 2);
                $x['returned_value'] = round($ret, 2);
                $x['returned_pct'] = (float)$q['val'] > 0 ? round(100 * $ret / (float)$q['val'], 1) : null;
                $x['_open'] = '/purchase/vendors/' . $v;
                unset($x['vendor_id'], $x['late_days_sum']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('vendor', 'Supplier'), ReportController::col('receipts', 'Receipts', 'number'), ReportController::col('po_receipts', 'Against a PO', 'number'), ReportController::col('on_time', 'On time', 'number'),
                ReportController::col('late', 'Late', 'number'), ReportController::col('overdue_pos', 'Overdue POs', 'number'), ReportController::col('on_time_pct', 'On-time %', 'pct'), ReportController::col('avg_delay_days', 'Average days late', 'number'),
                ReportController::col('rejected_pct', 'Rejected %', 'pct'), ReportController::col('received_value', 'Received value', 'money'), ReportController::col('returned_value', 'Returned value', 'money'), ReportController::col('returned_pct', 'Returned %', 'pct'),
            ], $rows, ['vendors' => count($rows), 'overdue_pos' => array_sum(array_map('intval', array_column($rows, 'overdue_pos')))]);
        }, 'period'],

    'requisition_status' => ['purchase', 'Requisition status', 'Requisitions raised in the period: asked, ordered, covered by transfer and still pending', 'reports.view',
        function (Request $r, array $f): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT q.id AS req_id, q.req_no, DATE(q.created_at) AS raised, l.name AS location, q.needed_by, q.priority, q.status, u.name AS raised_by,
                           IF(COUNT(DISTINCT i.uom) = 1, MAX(i.uom), 'Mixed') AS uom,
                           COUNT(x.id) AS line_count, COALESCE(SUM(x.qty), 0) AS asked, COALESCE(SUM(x.ordered_qty), 0) AS ordered, COALESCE(SUM(x.covered_qty), 0) AS covered,
                           COALESCE(SUM(x.closed_qty), 0) AS closed, COALESCE(SUM(GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0)), 0) AS pending,
                           (q.needed_by IS NOT NULL AND q.needed_by < CURDATE() AND q.status IN ('pending_approval','approved','part_converted')) AS overdue
                      FROM purchase_requisitions q JOIN locations l ON l.id = q.location_id LEFT JOIN users u ON u.user_id = q.created_by
                      LEFT JOIN purchase_requisition_lines x ON x.requisition_id = q.id
                      LEFT JOIN item_variants v ON v.id = x.variant_id LEFT JOIN items i ON i.id = v.item_id
                     WHERE DATE(q.created_at) BETWEEN ? AND ?" . ReportController::loc($f, 'q.location_id', $p) . ReportController::item($f, 'i', $p);
            $rows = Database::fetchAll($sql . ' GROUP BY q.id ORDER BY q.id DESC', $p);
            $reqIds = [];
            foreach ($rows as &$x) {
                $reqIds[] = (int)$x['req_id'];
                $x['overdue'] = (int)$x['overdue'] ? 'Yes' : '';
                $x['_open'] = '/purchase/requisitions/' . (int)$x['req_id'];
                unset($x['req_id']);
            }
            unset($x);
            $byUnit = [];
            if ($reqIds) {
                $pu = $reqIds;
                foreach (Database::fetchAll(
                    'SELECT i.uom, ROUND(SUM(GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0)), 3) AS qty
                       FROM purchase_requisition_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
                      WHERE x.requisition_id IN (' . Database::placeholders($reqIds) . ')' . ReportController::item($f, 'i', $pu) . ' GROUP BY i.uom',
                    $pu
                ) as $u) {
                    $byUnit[(string)$u['uom']] = (float)$u['qty'];
                }
            }
            return ReportController::out([
                ReportController::col('req_no', 'Requisition'), ReportController::col('raised', 'Raised', 'date'), ReportController::col('location', 'For'), ReportController::col('raised_by', 'Raised by'),
                ReportController::col('needed_by', 'Needed by', 'date'), ReportController::col('priority', 'Priority'), ReportController::col('status', 'Status'), ReportController::col('uom', 'Unit'), ReportController::col('line_count', 'Lines', 'number'),
                ReportController::col('asked', 'Asked', 'number'), ReportController::col('ordered', 'On POs', 'number'), ReportController::col('covered', 'By transfer', 'number'), ReportController::col('closed', 'Closed', 'number'),
                ReportController::col('pending', 'Pending', 'number'), ReportController::col('overdue', 'Overdue'),
            ], $rows, ['requisitions' => count($rows), 'by_unit' => $byUnit]);
        }, 'period'],

    'purchase_return_register' => ['purchase', 'Purchase return register', 'Goods returned to suppliers with settlement type, replaced quantity, debit note and adjustment status', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT pr.id AS ret_id, pr.debit_note_id, pr.return_no, pr.return_date, s.name AS vendor, g.grn_no, l.name AS location, pr.reason,
                           IF(pr.settlement = 'replacement', 'Replacement', 'Credit') AS settlement, pr.status, pr.transporter, pr.lr_no,
                           COALESCE((SELECT SUM(x.qty) FROM purchase_return_lines x WHERE x.return_id = pr.id), 0) AS returned_qty,
                           COALESCE((SELECT SUM(x.replaced_qty) FROM purchase_return_lines x WHERE x.return_id = pr.id), 0) AS replaced_qty,
                           COALESCE((SELECT SUM(x.qty * x.rate) FROM purchase_return_lines x WHERE x.return_id = pr.id), 0) AS taxable,
                           dn.dn_no, COALESCE(dn.tax_amount, 0) AS tax, COALESCE(dn.total, 0) AS total, COALESCE(dn.adjusted, 0) AS adjusted, dn.status AS dn_status
                      FROM purchase_returns pr JOIN parties s ON s.id = pr.supplier_id JOIN locations l ON l.id = pr.location_id LEFT JOIN goods_receipts g ON g.id = pr.grn_id LEFT JOIN debit_notes dn ON dn.id = pr.debit_note_id
                     WHERE pr.return_date BETWEEN ? AND ?" . ReportController::loc($f, 'pr.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND pr.supplier_id = ?'; $p[] = $f['party_id']; }
            if ($f['item_id'] || $f['category'] || $f['school_id']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM purchase_return_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.return_id = pr.id' . ReportController::item($f, 'i', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' ORDER BY pr.return_date DESC, pr.id DESC', $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/purchase/returns?q=' . urlencode((string)$x['return_no']);
                if (!empty($x['debit_note_id'])) $x['_links'] = ['dn_no' => '/purchase/returns?tab=debit_notes&open=' . (int)$x['debit_note_id']];
                unset($x['debit_note_id'], $x['ret_id']);
            }
            unset($x);
            $live = array_values(array_filter($rows, fn($x) => $x['status'] !== 'cancelled'));
            return ReportController::out([
                ReportController::col('return_no', 'Return'), ReportController::col('return_date', 'Date', 'date'), ReportController::col('vendor', 'Supplier'), ReportController::col('grn_no', 'GRN'),
                ReportController::col('reason', 'Reason'), ReportController::col('settlement', 'Settlement'), ReportController::col('status', 'Status'),
                ReportController::col('returned_qty', 'Returned qty', 'qty'), ReportController::col('replaced_qty', 'Replaced qty', 'qty'),
                ReportController::col('transporter', 'Transporter'), ReportController::col('lr_no', 'LR no.'),
                ReportController::col('taxable', 'Before GST', 'money'), ReportController::col('tax', 'GST', 'money'), ReportController::col('total', 'Debit note', 'money'),
                ReportController::col('dn_no', 'Debit note no.'), ReportController::col('adjusted', 'Adjusted', 'money'), ReportController::col('dn_status', 'Note status'),
            ], $rows, ['returns' => count($live), 'taxable' => $sum($live, 'taxable'), 'tax' => $sum($live, 'tax'), 'total' => $sum($live, 'total'), 'adjusted' => $sum($live, 'adjusted')]);
        }, 'period'],

    'msme_dues' => ['purchase', 'MSME dues (45 days)', 'Unpaid bills of micro, small and medium suppliers, and how long they have been outstanding (MSMED Act: 45 days)', 'reports.financial',
        function (Request $r, array $f) use ($sum): array {
            $p = [];
            $sql = "SELECT b.id AS bill_id, s.name AS vendor, s.msme_type, s.msme_no, b.bill_no, b.bill_date, b.due_date, DATEDIFF(CURDATE(), b.bill_date) AS age_days,
                           GREATEST(DATEDIFF(CURDATE(), b.bill_date) - " . VendorController::MSME_DAYS . ", 0) AS days_over, (b.total - b.paid) AS outstanding,
                           IF(DATEDIFF(CURDATE(), b.bill_date) > " . VendorController::MSME_DAYS . ", 'Over 45 days', '') AS flag
                      FROM supplier_bills b JOIN parties s ON s.id = b.supplier_id
                     WHERE s.msme_type IS NOT NULL AND b.status IN ('unpaid','part_paid')";
            if ($f['party_id']) { $sql .= ' AND b.supplier_id = ?'; $p[] = $f['party_id']; }
            $rows = Database::fetchAll($sql . ' ORDER BY age_days DESC, b.id', $p);
            foreach ($rows as &$x) {
                $x['_open'] = '/accounts/invoices?tab=bills&open=' . (int)$x['bill_id'];
                unset($x['bill_id']);
            }
            unset($x);
            $over = array_values(array_filter($rows, fn($x) => (int)$x['days_over'] > 0));
            return ReportController::out([
                ReportController::col('vendor', 'Supplier'), ReportController::col('msme_type', 'MSME type'), ReportController::col('msme_no', 'Udyam no.'), ReportController::col('bill_no', 'Bill'),
                ReportController::col('bill_date', 'Bill date', 'date'), ReportController::col('due_date', 'Due', 'date'), ReportController::col('age_days', 'Days outstanding', 'number'),
                ReportController::col('days_over', 'Days over 45', 'number'), ReportController::col('outstanding', 'Outstanding', 'money'), ReportController::col('flag', 'Flag'),
            ], $rows, ['outstanding' => $sum($rows, 'outstanding'), 'over_45_days' => $sum($over, 'outstanding'), 'bills_over_45_days' => count($over)]);
        }, 'balance'],

    // GA2-32: Unbilled Goods Receipts / GRIR Reconciliation Report
    'unbilled_grns' => ['purchase', 'Unbilled goods receipts (GRIR)', 'Accepted billable goods receipts with no active supplier bill yet, with ageing and accrued value', 'reports.financial',
        function (Request $r, array $f) use ($sum): array {
            $p = [];
            $hasBillGrns = (bool)Database::value("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'supplier_bill_grns' LIMIT 1");
            $billedClause = $hasBillGrns
                ? "NOT EXISTS (SELECT 1 FROM supplier_bills sb WHERE sb.grn_id = g.id AND sb.status <> 'cancelled')
                   AND NOT EXISTS (SELECT 1 FROM supplier_bill_grns sbg JOIN supplier_bills sb ON sb.id = sbg.bill_id WHERE sbg.grn_id = g.id AND sb.status <> 'cancelled')"
                : "NOT EXISTS (SELECT 1 FROM supplier_bills sb WHERE sb.grn_id = g.id AND sb.status <> 'cancelled')";
            $sql = "SELECT g.id AS grn_id, g.po_id, g.grn_no, g.receipt_date, DATEDIFF(CURDATE(), g.receipt_date) AS age_days,
                           s.name AS supplier, po.po_no, l.name AS location, g.supplier_bill_no, g.status,
                           COALESCE(SUM(gl.qty_accepted * gl.rate), 0) AS taxable,
                           COALESCE(SUM(gl.qty_accepted * gl.rate * gl.tax_rate / 100), 0) AS tax
                      FROM goods_receipts g
                      JOIN parties s ON s.id = g.supplier_id
                      JOIN locations l ON l.id = g.location_id
                      JOIN goods_receipt_lines gl ON gl.grn_id = g.id
                      LEFT JOIN purchase_orders po ON po.id = g.po_id
                     WHERE g.status IN ('accepted','part_accepted')
                       AND g.replaces_return_id IS NULL
                       AND $billedClause" . ReportController::loc($f, 'g.location_id', $p);
            if ($f['party_id']) { $sql .= ' AND g.supplier_id = ?'; $p[] = $f['party_id']; }
            $rows = Database::fetchAll($sql . ' GROUP BY g.id HAVING taxable > 0.004 ORDER BY age_days DESC, g.id DESC', $p);
            foreach ($rows as &$x) {
                $x['taxable'] = round((float)$x['taxable'], 2);
                $x['tax'] = round((float)$x['tax'], 2);
                $x['value'] = round($x['taxable'] + $x['tax'], 2);
                $x['_open'] = '/purchase/receipts/' . (int)$x['grn_id'];
                if (!empty($x['po_id'])) $x['_links'] = ['po_no' => '/purchase/orders/' . (int)$x['po_id']];
                unset($x['grn_id'], $x['po_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('grn_no', 'GRN'), ReportController::col('receipt_date', 'Receipt date', 'date'), ReportController::col('age_days', 'Age (days)', 'number'),
                ReportController::col('supplier', 'Supplier'), ReportController::col('po_no', 'PO'), ReportController::col('location', 'Location'),
                ReportController::col('supplier_bill_no', 'Supplier bill ref'), ReportController::col('status', 'Status'),
                ReportController::col('taxable', 'Taxable', 'money'), ReportController::col('tax', 'GST', 'money'), ReportController::col('value', 'Unbilled value', 'money'),
            ], $rows, ['grns' => count($rows), 'taxable' => $sum($rows, 'taxable'), 'tax' => $sum($rows, 'tax'), 'value' => $sum($rows, 'value')]);
        }, 'balance'],

    // GA2-32: Open RFQ & Quote Comparison Report
    'rfq_comparison' => ['purchase', 'RFQ & quote comparison', 'RFQs in the period: turnaround days, supplier response, lowest vs highest quote and savings achieved', 'reports.view',
        function (Request $r, array $f) use ($sum): array {
            $p = [$f['from'], $f['to']];
            $sql = "SELECT r.id AS rfq_id, r.rfq_no, r.title, DATE(r.created_at) AS created_date, r.needed_by, r.status,
                           l.name AS location,
                           IF(r.sent_at IS NOT NULL, DATEDIFF(COALESCE(DATE(r.awarded_at), CURDATE()), DATE(r.sent_at)), NULL) AS turnaround_days,
                           (SELECT COUNT(*) FROM rfq_vendors rv WHERE rv.rfq_id = r.id) AS invited,
                           (SELECT COUNT(*) FROM rfq_vendors rv WHERE rv.rfq_id = r.id AND rv.status = 'quoted') AS quoted
                      FROM rfqs r
                      LEFT JOIN locations l ON l.id = r.location_id
                     WHERE DATE(r.created_at) BETWEEN ? AND ?" . ReportController::loc($f, 'r.location_id', $p);
            if ($f['party_id']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM rfq_vendors rv WHERE rv.rfq_id = r.id AND rv.supplier_id = ?)';
                $p[] = $f['party_id'];
            }
            if ($f['item_id'] || $f['category'] || $f['school_id']) {
                $sql .= ' AND EXISTS (SELECT 1 FROM rfq_lines rl JOIN item_variants v ON v.id = rl.variant_id JOIN items i ON i.id = v.item_id WHERE rl.rfq_id = r.id' . ReportController::item($f, 'i', $p) . ')';
            }
            $rows = Database::fetchAll($sql . ' ORDER BY r.created_at DESC, r.id DESC', $p);
            foreach ($rows as &$x) {
                $rid = (int)$x['rfq_id'];
                $vTotals = Database::fetchAll(
                    "SELECT rv.supplier_id, s.name AS supplier,
                            ROUND(SUM(rl.qty * rq.rate * (1 - rq.discount_pct / 100) * (1 + rq.tax_rate / 100)) + rv.freight, 2) AS total_val
                       FROM rfq_quotes rq
                       JOIN rfq_vendors rv ON rv.id = rq.rfq_vendor_id
                       JOIN rfq_lines rl ON rl.id = rq.rfq_line_id
                       JOIN parties s ON s.id = rv.supplier_id
                      WHERE rv.rfq_id = ?
                      GROUP BY rv.supplier_id, s.name, rv.freight",
                    [$rid]
                );
                $vals = array_map(fn($v) => (float)$v['total_val'], $vTotals);
                $x['lowest_quote'] = $vals ? min($vals) : null;
                $x['highest_quote'] = $vals ? max($vals) : null;
                $x['savings_vs_high'] = count($vals) >= 2 ? round($x['highest_quote'] - $x['lowest_quote'], 2) : 0.0;
                $awarded = Database::fetchColumn('SELECT DISTINCT s.name FROM rfq_lines rl JOIN parties s ON s.id = rl.awarded_supplier_id WHERE rl.rfq_id = ? AND rl.awarded_supplier_id IS NOT NULL', [$rid]);
                $x['awarded_vendor'] = $awarded ? implode(', ', $awarded) : '';
                $x['_open'] = '/purchase/rfqs/' . $rid;
                unset($x['rfq_id']);
            }
            unset($x);
            return ReportController::out([
                ReportController::col('rfq_no', 'RFQ'), ReportController::col('title', 'Title'), ReportController::col('created_date', 'Created', 'date'),
                ReportController::col('location', 'Location'), ReportController::col('needed_by', 'Needed by', 'date'), ReportController::col('status', 'Status'),
                ReportController::col('turnaround_days', 'Turnaround (d)', 'number'), ReportController::col('invited', 'Invited', 'number'), ReportController::col('quoted', 'Quoted', 'number'),
                ReportController::col('awarded_vendor', 'Awarded to'), ReportController::col('lowest_quote', 'Lowest quote', 'money'),
                ReportController::col('highest_quote', 'Highest quote', 'money'), ReportController::col('savings_vs_high', 'Savings vs high', 'money'),
            ], $rows, ['rfqs' => count($rows), 'savings_vs_high' => $sum($rows, 'savings_vs_high')]);
        }, 'period'],
];
