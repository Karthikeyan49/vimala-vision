<?php
declare(strict_types=1);

/**
 * Where an order stands (requiremt2.md 6.3 §5–7): each line's method (from stock, bought, bought and sent out for
 * work, made) and what is happening to it — reserved, on a PO (ordered, received), on a job card (planned, made,
 * rejected, the unit or person it is with), dispatched, pending — and the order's stage and who has it.
 *
 * The workflow is flexible: a ready-stock line goes straight to reserving and dispatch; a measured school or
 * corporate line passes through measurements, purchase and / or job cards, QC and delivery. The stage is read from
 * what exists, never typed.
 */
final class OrderTracking
{
    public const METHODS = ['stock' => 'From stock', 'buy' => 'Buy and sell', 'buy_process' => 'Buy, then send out for work', 'make' => 'Make'];

    /** Each line of an order with its tracking figures. */
    public static function lines(int $soId): array
    {
        $rows = self::linesForOrders([$soId]);
        return $rows[$soId] ?? [];
    }

    /**
     * Batch-load tracking lines for many orders at once (avoids N+1 queries in OrderTracking::board).
     * @param int[] $soIds
     * @return array<int, array<int, array<string,mixed>>>
     */
    public static function linesForOrders(array $soIds): array
    {
        $soIds = array_values(array_unique(array_filter(array_map('intval', $soIds))));
        if (!$soIds) return [];
        $ph = Database::placeholders($soIds);
        $matched = SalesOrderService::MATCHED_WORK . " OR (w.sales_order_id = sl.so_id AND wl.variant_id = sl.variant_id
            AND wl.so_line_id IS NULL
            AND sl.id = (SELECT ol.id FROM sales_order_lines ol WHERE ol.so_id = sl.so_id
                AND ol.variant_id = sl.variant_id AND ol.fit_type = 'standard'
                AND (ol.pattern_id IS NULL OR ol.pattern_id = w.pattern_id) ORDER BY (ol.pattern_id IS NULL), ol.id LIMIT 1))";
        $rows = Database::fetchAll(
            "SELECT sl.id, sl.so_id, sl.variant_id, sl.qty, sl.reserved_qty, sl.dispatched_qty, sl.short_closed_qty, sl.fulfilment, sl.fit_type, sl.line_note, sl.pattern_id, p.name AS pattern_name,
                    so.status AS order_status, " . SalesOrderService::FIT_PENDING . " AS fit_pending,
                    i.name AS item_name, v.size, " . Stock::LABEL_SQL . " AS label,
                    (SELECT COALESCE(SUM(pl.qty),0) FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE pl.so_line_id = sl.id AND po.status NOT IN ('cancelled')) AS po_qty,
                    (SELECT COALESCE(SUM(pl.received_qty),0) FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE pl.so_line_id = sl.id AND po.status NOT IN ('cancelled')) AS po_received,
                    (SELECT GROUP_CONCAT(DISTINCT po.po_no ORDER BY po.id SEPARATOR ', ') FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE pl.so_line_id = sl.id AND po.status NOT IN ('cancelled')) AS po_nos,
                    (SELECT COALESCE(SUM(wl.planned_qty),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE ($matched) AND w.status <> 'cancelled') AS wo_planned,
                    (SELECT COALESCE(SUM(wl.good_qty),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE ($matched) AND w.status <> 'cancelled') AS wo_good,
                    (SELECT COALESCE(SUM(wl.rejected_qty),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE ($matched) AND w.status <> 'cancelled') AS wo_rejected,
                    (SELECT GROUP_CONCAT(DISTINCT w.wo_no ORDER BY w.id SEPARATOR ', ') FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE ($matched) AND w.status <> 'cancelled') AS wo_nos,
                    (SELECT COUNT(*) FROM measurement_records m WHERE m.so_line_id = sl.id AND m.status IN ('approved','superseded')) AS people
               FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns p ON p.id = sl.pattern_id
              WHERE sl.so_id IN ($ph) ORDER BY sl.so_id, sl.id",
            $soIds
        );
        $rows = Cast::rows($rows, ['qty', 'reserved_qty', 'dispatched_qty', 'short_closed_qty', 'po_qty', 'po_received', 'wo_planned', 'wo_good', 'wo_rejected'], [], ['id', 'so_id', 'variant_id', 'pattern_id', 'people']);
        $byOrder = [];
        foreach ($rows as $r) {
            $r['pending_qty'] = max(0.0, round($r['qty'] - $r['dispatched_qty'], 3));
            $r['method_label'] = self::METHODS[$r['fulfilment']] ?? $r['fulfilment'];
            $r['state'] = self::lineState($r);
            $byOrder[(int)$r['so_id']][] = $r;
        }
        return $byOrder;
    }

    /** What is happening to one line now, in words the counter and the floor both read. */
    private static function lineState(array $l): string
    {
        if ($l['pending_qty'] <= 0.0005) {
            if ($l['dispatched_qty'] <= 0.0005) return 'Closed';
            return $l['order_status'] === 'delivered' ? 'Delivered' : 'Dispatched';
        }
        if ($l['reserved_qty'] + 0.0005 >= $l['pending_qty'] && (float)$l['fit_pending'] <= 0.0005) return 'Ready to dispatch';
        if ((float)$l['fit_pending'] > 0.0005 && $l['reserved_qty'] + 0.0005 >= $l['pending_qty']) return 'Fit work pending';
        $needsPo = in_array($l['fulfilment'], ['buy', 'buy_process'], true);
        $needsCard = in_array($l['fulfilment'], ['make', 'buy_process'], true);
        if ($needsPo && $l['po_qty'] <= 0) return 'To purchase';
        if ($needsPo && $l['po_received'] + 0.0005 < $l['po_qty'] && ($l['fulfilment'] === 'buy' || $l['wo_planned'] <= 0)) return 'Purchase ordered';
        if ($needsCard && $l['wo_planned'] <= 0) return $l['fulfilment'] === 'buy_process' ? 'Received — to send for work' : 'To make (no work card yet)';
        if ($needsCard && $l['wo_good'] + 0.0005 < $l['wo_planned']) return 'On work card';
        if ($l['fulfilment'] === 'stock' || $l['reserved_qty'] < $l['pending_qty']) return 'Waiting for stock';
        return 'In progress';
    }

    /**
     * The order's stage and who has it, from its status, lines and job cards.
     * @return array{stage: string, remaining_stage: string, part_dispatched: bool, with: string[], pending_qty: float, open_cards: int}
     */
    public static function stage(array $so, array $lines, ?array $cards = null, ?array $openPos = null): array
    {
        $soId = (int)$so['id'];
        if ($cards === null) {
            $cards = Database::fetchAll(
                "SELECT w.sales_order_id, w.wo_no, w.status, w.current_stage, w.department, l.name AS unit_name, pt.name AS vendor_name, s.name AS assigned_name
                   FROM work_orders w JOIN locations l ON l.id = w.unit_location_id LEFT JOIN parties pt ON pt.id = l.party_id LEFT JOIN staff s ON s.id = w.assigned_staff_id
                  WHERE w.sales_order_id = ? AND w.status NOT IN ('cancelled','closed','completed')",
                [$soId]
            );
        }
        if ($openPos === null) {
            $openPos = Database::fetchAll(
                "SELECT DISTINCT pl.so_id, po.po_no, sp.name AS supplier_name
                   FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties sp ON sp.id = po.supplier_id
                  WHERE pl.so_id = ? AND po.status IN ('draft','pending_approval','ordered','part_received')",
                [$soId]
            );
        }
        $pending = array_sum(array_column($lines, 'pending_qty'));
        $with = [];
        foreach ($cards as $c) $with[] = trim(($c['assigned_name'] ?: ($c['vendor_name'] ?: $c['unit_name'])) . ($c['department'] ? ' · ' . $c['department'] : '') . ' (' . $c['wo_no'] . ', ' . ($c['current_stage'] ?? $c['status']) . ')');
        foreach ($openPos as $p) $with[] = $p['supplier_name'] . ' (' . $p['po_no'] . ')';
        $workStage = match (true) {
            $pending > 0 && !array_filter($lines, fn($l) => $l['pending_qty'] > 0.0005 && $l['state'] !== 'Ready to dispatch') => 'Ready to dispatch',
            (bool)array_filter($cards, fn($c) => in_array($c['current_stage'], ['qc', 'packed'], true)) => 'Quality check',
            (bool)$cards => 'In production',
            (bool)array_filter($lines, fn($l) => $l['state'] === 'To purchase' || $l['state'] === 'Purchase ordered') => 'Purchasing',
            (bool)array_filter($lines, fn($l) => str_starts_with($l['state'], 'To make') || str_starts_with($l['state'], 'Received')) => 'To start production',
            default => 'Waiting for stock',
        };
        $partDispatched = $so['status'] === 'part_dispatched';
        $stage = match (true) {
            $so['status'] === 'cancelled' => 'Cancelled',
            in_array($so['status'], ['dispatched', 'delivered'], true) => $so['status'] === 'delivered' ? 'Delivered' : 'Dispatched',
            $so['status'] === 'draft' => 'Draft — to confirm',
            $so['status'] === 'pending_approval' => 'Pending approval',
            $so['status'] === 'credit_hold' => 'Credit hold',
            $partDispatched => 'Part dispatched',
            default => $workStage,
        };
        return [
            'stage' => $stage,
            'remaining_stage' => $partDispatched ? $workStage : $stage,
            'part_dispatched' => $partDispatched,
            'with' => $with,
            'pending_qty' => round($pending, 3),
            'open_cards' => count($cards),
        ];
    }

    /**
     * GET /sales-orders/tracking?stage=&channel=&method=&school_id=&overdue=1&search=&page=&per_page=
     * Every open order: stage (and remaining stage when part dispatched), who has it, pending pieces, delivery date, days late.
     */
    public static function board(Request $request): array
    {
        $where = "so.status NOT IN ('cancelled','delivered','dispatched')";
        $params = [];
        if (($ch = (string)$request->query('channel', '')) !== '') { $where .= ' AND so.channel = ?'; $params[] = $ch; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND so.school_id = ?'; $params[] = $sid; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND so.party_id = ?'; $params[] = $pid; }
        if ((string)$request->query('overdue', '') === '1') $where .= ' AND so.required_date < CURDATE()';
        $method = (string)$request->query('method', '');
        if (isset(self::METHODS[$method])) {
            $where .= ' AND EXISTS (SELECT 1 FROM sales_order_lines ml WHERE ml.so_id = so.id AND ml.fulfilment = ?)';
            $params[] = $method;
        }
        if (($q = trim((string)$request->query('search', ''))) !== '') {
            $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR st.name LIKE ? OR sc.name LIKE ?)';
            array_push($params, "%$q%", "%$q%", "%$q%", "%$q%");
        }
        $where .= Scope::sql($request->user, 'so.fulfil_location_id', $params);
        $orders = Database::fetchAll(
            "SELECT so.id, so.so_no, so.status, so.channel, so.order_date, so.required_date, so.total, p.name AS customer_name, sc.name AS school_name, st.name AS person_name,
                    DATEDIFF(CURDATE(), so.required_date) AS days_late
               FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id LEFT JOIN students st ON st.id = so.student_id
              WHERE $where ORDER BY so.required_date, so.id",
            $params
        );
        $soIds = array_map(fn($o) => (int)$o['id'], $orders);
        $linesByOrder = self::linesForOrders($soIds);
        $cardsByOrder = [];
        $posByOrder = [];
        if ($soIds) {
            $ph = Database::placeholders($soIds);
            foreach (Database::fetchAll(
                "SELECT w.sales_order_id, w.wo_no, w.status, w.current_stage, w.department, l.name AS unit_name, pt.name AS vendor_name, s.name AS assigned_name
                   FROM work_orders w JOIN locations l ON l.id = w.unit_location_id LEFT JOIN parties pt ON pt.id = l.party_id LEFT JOIN staff s ON s.id = w.assigned_staff_id
                  WHERE w.sales_order_id IN ($ph) AND w.status NOT IN ('cancelled','closed','completed')",
                $soIds
            ) as $c) {
                $cardsByOrder[(int)$c['sales_order_id']][] = $c;
            }
            foreach (Database::fetchAll(
                "SELECT DISTINCT pl.so_id, po.po_no, sp.name AS supplier_name
                   FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN parties sp ON sp.id = po.supplier_id
                  WHERE pl.so_id IN ($ph) AND po.status IN ('draft','pending_approval','ordered','part_received')",
                $soIds
            ) as $po) {
                $posByOrder[(int)$po['so_id']][] = $po;
            }
        }
        $filtered = [];
        $counts = [];
        $want = (string)$request->query('stage', '');
        foreach ($orders as $o) {
            $oid = (int)$o['id'];
            $lines = $linesByOrder[$oid] ?? [];
            $st = self::stage($o, $lines, $cardsByOrder[$oid] ?? [], $posByOrder[$oid] ?? []);
            $counts[$st['stage']] = ($counts[$st['stage']] ?? 0) + 1;
            if ($want !== '' && $want !== $st['stage'] && !($st['part_dispatched'] && $st['remaining_stage'] === $want)) continue;
            $methods = array_values(array_unique(array_column($lines, 'fulfilment')));
            $filtered[] = Cast::row($o, ['total'], [], ['id', 'days_late']) + $st + [
                'methods' => $methods,
                'ordered_qty' => array_sum(array_column($lines, 'qty')),
                'people' => array_sum(array_column($lines, 'people')),
                'measured' => (bool)array_filter($lines, fn($l) => $l['fit_type'] !== 'standard'),
            ];
        }
        ksort($counts);
        $total = count($filtered);
        $perPage = max(1, min(200, (int)$request->query('per_page', 50)));
        $totalPages = max(1, (int)ceil($total / $perPage));
        $page = max(1, min($totalPages, (int)$request->query('page', 1)));
        $paged = array_slice($filtered, ($page - 1) * $perPage, $perPage);
        return [
            'rows' => array_values($paged),
            'counts' => $counts,
            'pagination' => ['total' => $total, 'page' => $page, 'per_page' => $perPage, 'total_pages' => $totalPages],
        ];
    }

    /**
     * POST /sales-orders/{id}/purchase { supplier_id, po_id?, location_id?, expected_date?, lines:[{so_line_id, qty, rate?}] }
     * A draft PO for the order's bought lines: the supplier's last rate when none is given; each PO line linked to
     * its order line, so the order shows what was ordered and received.
     */
    public static function raisePurchase(Request $request, int $soId, array $in): array
    {
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        if (!in_array($so['status'], ['draft', 'pending_approval', 'confirmed', 'to_produce', 'ready', 'part_dispatched', 'credit_hold'], true)) throw AppException::invalidState('This order is ' . str_replace('_', ' ', $so['status']) . '.');
        $location = (int)($in['location_id'] ?? $so['fulfil_location_id']);
        $po = null;
        if (!empty($in['po_id'])) {
            Permission::assert($request, 'purchase.manage');
            $po = Database::fetch('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [$in['po_id']]);
            if (!$po) throw AppException::notFound('Purchase order');
            Scope::assert($request, (int)$po['location_id']);
            if ($po['status'] !== 'draft') throw AppException::invalidState('Choose a draft purchase order.');
            if ((int)$po['supplier_id'] !== (int)$in['supplier_id'] || (int)$po['location_id'] !== $location) {
                throw AppException::validation(['po_id' => 'Choose a draft PO for this supplier and delivery location']);
            }
        }
        $lines = [];
        $seen = [];
        foreach ($in['lines'] as $i => $l) {
            $sl = Database::fetch('SELECT * FROM sales_order_lines WHERE id = ? AND so_id = ?', [$l['so_line_id'], $soId]);
            if (!$sl) throw AppException::validation(["lines.$i.so_line_id" => 'This line is not on the order']);
            if (isset($seen[(int)$sl['id']])) throw AppException::validation(["lines.$i.so_line_id" => 'The same order line is listed twice']);
            $seen[(int)$sl['id']] = true;
            $vid = (int)$sl['variant_id'];
            $known = PurchaseRates::forVariant((int)$in['supplier_id'], $vid)['suggested'];
            $item = Database::fetch('SELECT i.tax_rate, i.base_rate FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$vid]);
            $rate = $l['rate'] ?? $known['rate'] ?? null;
            if ($rate === null) throw AppException::validation(["lines.$i.rate" => 'Give the purchase rate of ' . Stock::variant($vid)['label'] . ' (no earlier rate from this supplier)']);
            $lines[] = ['variant_id' => $vid, 'qty' => $l['qty'], 'rate' => (float)$rate, 'discount_pct' => 0.0,
                'tax_rate' => (float)($known['tax_rate'] ?? $item['tax_rate'] ?? 0), 'so_id' => $soId, 'so_line_id' => (int)$sl['id']];
            // The line is now bought, if it was not marked so.
            if ($sl['fulfilment'] === 'stock' || $sl['fulfilment'] === 'make') Database::execute("UPDATE sales_order_lines SET fulfilment = 'buy' WHERE id = ?", [$sl['id']]);
        }
        $poId = $po ? PurchaseController::appendDraftLines($request, $po, $lines) : PurchaseController::createDraft($request, [
            'supplier_id' => (int)$in['supplier_id'], 'location_id' => $location, 'expected_date' => $in['expected_date'] ?? null,
            'notes' => 'For sales order ' . $so['so_no'],
        ], $lines);
        Audit::log($request, 'so_purchase_raised', 'sales_orders', $soId, null, ['po_id' => $poId, 'lines' => count($lines)]);
        return ['id' => $poId, 'po_no' => (string)Database::value('SELECT po_no FROM purchase_orders WHERE id = ?', [$poId])];
    }
}
