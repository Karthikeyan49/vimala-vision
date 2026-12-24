<?php
declare(strict_types=1);

/**
 * "Needs attention" on the Dashboard: the work that waits for this person, what is late first, then in the order goods
 * travel (buy, make, move, sell). Each line names the oldest record and opens it, or opens the list when there are
 * several. A line shows only to someone who may do that step, for the places they work at. Approvals keep their own
 * alert above it.
 */
final class TodoList
{
    /**
     * @param ?array{count:int,first:string,open:string} $low what is at or below its minimum, already counted by the caller
     * @return array<int,array{key:string,group:string,label:string,count:int,late:bool,first:string,open:string}>
     */
    public static function forUser(array $user, array $locs = [], ?int $school = null, ?array $low = null): array
    {
        $can = static fn(string $p): bool => Permission::can($user, $p);
        $out = [];
        // $sql selects id, no, who, late (0/1), oldest first; $loc: the location column(s) that scope it.
        $add = static function (string $key, string $group, string $one, string $many, string $sql, array $loc, string $order, string $record, string $list) use (&$out, $user, $locs): void {
            $p = [];
            $scope = count($loc) === 2 ? Scope::sqlEither($user, $loc[0], $loc[1], $p) : Scope::sql($user, $loc[0], $p);
            if ($locs) {
                $ph = Database::placeholders($locs);
                $scope .= ' AND (' . implode(' OR ', array_map(static fn($c) => "$c IN ($ph)", $loc)) . ')';
                foreach ($loc as $_) array_push($p, ...$locs);
            }
            // The rows are capped, the count is not.
            $rows = Database::fetchAll('SELECT COUNT(*) OVER () AS total, ' . substr($sql, strlen('SELECT ')) . "$scope ORDER BY $order LIMIT 200", $p);
            if (!$rows) return;
            $n = (int)$rows[0]['total'];
            $out[] = [
                'key' => $key, 'group' => $group, 'label' => $n === 1 ? $one : $many, 'count' => $n,
                'late' => (bool)array_filter($rows, static fn($r) => (int)$r['late'] === 1),
                'first' => trim($rows[0]['no'] . ($rows[0]['who'] ? ' · ' . $rows[0]['who'] : '')),
                'open' => $n === 1 ? $record . (int)$rows[0]['id'] : $list,
            ];
        };
        $sch = static fn(string $col): string => $school ? " AND $col = " . (int)$school : '';

        // ── Buy ─────────────────────────────────────────────────────────────
        if (!$school) {
            if ($can('purchase.manage') && $can('purchase.view')) {
                $add('req_order', 'Buy', 'request to order', 'requests to order',
                    "SELECT r.id, r.req_no AS no, l.name AS who, COALESCE(r.needed_by < CURDATE(), 0) AS late FROM purchase_requisitions r JOIN locations l ON l.id = r.location_id WHERE r.status IN ('approved','part_converted')",
                    ['r.location_id'], 'r.id', '/purchase/requisitions/', '/purchase/requisitions?status=approved');
                $add('po_place', 'Buy', 'draft order to place', 'draft orders to place',
                    "SELECT po.id, po.po_no AS no, s.name AS who, 0 AS late FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id WHERE po.status = 'draft'",
                    ['po.location_id'], 'po.id', '/purchase/orders/', '/purchase/orders?status=draft');
            }
            if ($can('purchase.receive') && $can('purchase.view')) {
                $add('po_receive', 'Buy', 'order due from the supplier', 'orders due from suppliers',
                    "SELECT po.id, po.po_no AS no, s.name AS who, po.expected_date < CURDATE() AS late FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id WHERE po.status IN ('ordered','part_received') AND po.expected_date <= CURDATE()",
                    ['po.location_id'], 'po.expected_date, po.id', '/purchase/orders/', '/purchase/orders?status=awaiting');
                $add('grn_qc', 'Buy', 'receipt to check', 'receipts to check',
                    "SELECT g.id, g.grn_no AS no, s.name AS who, 0 AS late FROM goods_receipts g JOIN parties s ON s.id = g.supplier_id WHERE g.status = 'pending_qc'",
                    ['g.location_id'], 'g.id', '/purchase/receipts/', '/purchase/receipts?status=pending_qc');
            }
            if ($can('accounts.manage') && $can('purchase.view')) {
                $add('grn_bill', 'Buy', 'receipt without a supplier bill', 'receipts without a supplier bill',
                    "SELECT g.id, g.grn_no AS no, s.name AS who, g.receipt_date < CURDATE() - INTERVAL 7 DAY AS late FROM goods_receipts g JOIN parties s ON s.id = g.supplier_id
                      WHERE " . PurchaseController::grnUnbilledSql('g'),
                    ['g.location_id'], 'g.receipt_date, g.id', '/purchase/receipts/', '/purchase/receipts?status=unbilled');
            }
        }

        // ── Make ────────────────────────────────────────────────────────────
        if ($can('production.manage') && $can('production.view')) {
            $wo = "SELECT w.id, w.wo_no AS no, l.name AS who, w.due_date < CURDATE() AS late FROM work_orders w JOIN locations l ON l.id = w.unit_location_id WHERE ";
            $add('wo_issue', 'Make', 'work card waiting for material', 'work cards waiting for material', $wo . "w.status = 'released'" . $sch('w.school_id'),
                ['w.unit_location_id', 'w.receipt_location_id'], 'w.due_date, w.id', '/production/work-orders/', '/production/work-orders?status=planned');
            $add('wo_receive', 'Make', 'work card due back from a unit', 'work cards due back from units',
                $wo . "w.status IN ('fabric_issued','in_progress','part_received') AND w.due_date <= CURDATE()" . $sch('w.school_id'),
                ['w.unit_location_id', 'w.receipt_location_id'], 'w.due_date, w.id', '/production/work-orders/', '/production/work-orders?status=overdue');
        }

        // ── Stock ───────────────────────────────────────────────────────────
        if ($low && $low['count'] > 0) {
            $out[] = ['key' => 'low_stock', 'group' => 'Move', 'label' => $low['count'] === 1 ? 'size low in stock' : 'sizes low in stock',
                'count' => $low['count'], 'late' => false, 'first' => $low['first'], 'open' => $low['open']];
        }

        // ── Move ────────────────────────────────────────────────────────────
        if (!$school) {
            $tr = "SELECT t.id, t.transfer_no AS no, CONCAT(f.name, ' to ', d.name) AS who, COALESCE(t.required_date < CURDATE(), 0) AS late FROM stock_transfers t JOIN locations f ON f.id = t.from_location_id JOIN locations d ON d.id = t.to_location_id WHERE ";
            if ($can('stock.transfer')) {
                $add('tr_send', 'Move', 'transfer to send', 'transfers to send', $tr . "t.status IN ('requested','approved')", ['t.from_location_id'], 't.id', '/inventory/transfers/', '/inventory/transfers?status=requested');
            }
            if ($can('stock.receive')) {
                $add('tr_receive', 'Move', 'transfer to receive', 'transfers to receive', $tr . "t.status IN ('dispatched','part_received')", ['t.to_location_id'], 't.id', '/inventory/transfers/', '/inventory/transfers?status=in_transit');
            }
        }

        // ── Sell ────────────────────────────────────────────────────────────
        if ($can('sales.view')) {
            $so = "SELECT so.id, so.so_no AS no, p.name AS who, so.required_date < CURDATE() AS late FROM sales_orders so JOIN parties p ON p.id = so.party_id WHERE ";
            // The same orders as the "Orders due in 7 days" figure.
            $orders = $can('reports.view')
                ? '/reports/pending_orders?' . http_build_query(array_filter(['location_ids' => implode(',', $locs), 'school_id' => $school]))
                : '/sales/orders?sort=required&dir=asc' . ($school ? '&school_id=' . (int)$school : '');
            $add('so_due', 'Sell', 'order due in 7 days', 'orders due in 7 days',
                $so . "so.status IN ('confirmed','to_produce','ready','part_dispatched') AND so.required_date <= CURDATE() + INTERVAL 7 DAY" . $sch('so.school_id'),
                ['so.fulfil_location_id'], 'so.required_date, so.id', '/sales/orders/', rtrim($orders, '?'));
            if ($can('sales.manage')) {
                $add('so_confirm', 'Sell', 'draft order to confirm', 'draft orders to confirm', $so . "so.status = 'draft'" . $sch('so.school_id'), ['so.fulfil_location_id'], 'so.id', '/sales/orders/', '/sales/orders?status=to_allocate');
            }
            if ($can('sales.dispatch')) {
                $add('so_send', 'Sell', 'order ready to send', 'orders ready to send', $so . "so.status = 'ready'" . $sch('so.school_id'), ['so.fulfil_location_id'], 'so.required_date, so.id', '/sales/orders/', '/sales/orders?status=ready');
                $add('dp_ship', 'Sell', 'packed parcel to send', 'packed parcels to send',
                    "SELECT d.id, d.dispatch_no AS no, p.name AS who, 0 AS late FROM dispatches d JOIN sales_orders so ON so.id = d.so_id JOIN parties p ON p.id = so.party_id WHERE d.status = 'packed'" . $sch('so.school_id'),
                    ['d.location_id'], 'd.id', '/sales/dispatch/', '/sales/dispatch');
            }
        }
        usort($out, static fn($a, $b) => $b['late'] <=> $a['late']);   // stable: the order above holds inside each half
        return $out;
    }
}
