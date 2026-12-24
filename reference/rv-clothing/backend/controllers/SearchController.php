<?php
declare(strict_types=1);

/**
 * GET /search?q= — the header search: items, barcodes, contacts, schools and
 * every major document family this user may open, with exact-number/barcode
 * priority, location scope, and direct detail routes (GA4C-19).
 */
class SearchController
{
    public function search(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        if (mb_strlen($q) < 2) Response::success([]);
        $like = "%$q%";
        $upper = strtoupper($q);
        $u = $request->user;
        $can = fn(string $p) => Permission::can($u, $p);
        $exactHits = [];
        $partialHits = [];

        $push = function (string $group, array $rows, callable $map) use (&$exactHits, &$partialHits, $q) {
            foreach ($rows as $r) {
                $mapped = $map($r);
                $isExact = (bool)($mapped['exact'] ?? false);
                if (!$isExact && strcasecmp((string)$mapped['title'], $q) === 0) $isExact = true;
                $item = [
                    'group'    => $group,
                    'title'    => (string)$mapped['title'],
                    'subtitle' => (string)$mapped['subtitle'],
                    'url'      => (string)$mapped['url'],
                ];
                if ($isExact) {
                    $item['exact'] = true;
                    $exactHits[] = $item;
                } else {
                    $partialHits[] = $item;
                }
            }
        };

        $nullableScope = function (string $col, array &$p) use ($u): string {
            $ids = Scope::locations($u);
            if ($ids === null) return '';
            if (!$ids) return " AND $col IS NULL";
            array_push($p, ...$ids);
            return " AND ($col IS NULL OR $col IN (" . Database::placeholders($ids) . '))';
        };

        // ── Items & variant barcodes ─────────────────────────────────────────
        if ($can('masters.view') || $can('stock.view') || $can('purchase.view') || $can('sales.view')) {
            $push('Items', Database::fetchAll(
                'SELECT i.id, i.sku, i.name, i.item_type,
                        (SELECT v.barcode FROM item_variants v WHERE v.item_id = i.id AND v.barcode = ? LIMIT 1) AS exact_bc,
                        (SELECT v.variant_sku FROM item_variants v WHERE v.item_id = i.id AND v.variant_sku = ? LIMIT 1) AS exact_vsku
                   FROM items i
                  WHERE i.sku = ? OR i.sku LIKE ? OR i.name LIKE ? OR i.short_name LIKE ?
                     OR EXISTS (SELECT 1 FROM item_variants v WHERE v.item_id = i.id AND (v.barcode = ? OR v.variant_sku LIKE ?))
                  ORDER BY (i.sku = ? OR EXISTS (SELECT 1 FROM item_variants v2 WHERE v2.item_id = i.id AND (v2.barcode = ? OR v2.variant_sku = ?))) DESC, i.id DESC LIMIT 6',
                [$q, $q, $q, $like, $like, $like, $q, $like, $q, $q, $q]
            ), fn($r) => [
                'title'    => $r['name'],
                'subtitle' => $r['sku'] . ' · ' . str_replace('_', ' ', $r['item_type']) . ($r['exact_bc'] ? ' · barcode ' . $r['exact_bc'] : ''),
                'url'      => '/inventory/items/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['sku'], $q) === 0 || !empty($r['exact_bc']) || !empty($r['exact_vsku']),
            ]);
        }

        // ── Piece barcodes (unique garment codes) ────────────────────────────
        if ($can('stock.view') || $can('pos.use') || $can('labels.print')) {
            $p = [$q, $like];
            $locSql = Scope::sql($u, 'pb.location_id', $p);
            $p[] = $q;
            $push('Piece barcodes', Database::fetchAll(
                'SELECT pb.id, pb.code, pb.item_id, pb.location_id, pb.status, i.name AS item_name, v.size, l.name AS loc_name
                   FROM piece_barcodes pb
                   JOIN items i ON i.id = pb.item_id
                   JOIN item_variants v ON v.id = pb.variant_id
                   JOIN locations l ON l.id = pb.location_id
                  WHERE (pb.code = ? OR pb.code LIKE ?)' . $locSql . '
                  ORDER BY (pb.code = ?) DESC, pb.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['code'],
                'subtitle' => trim($r['item_name'] . ($r['size'] ? ' · ' . $r['size'] : '') . ' · ' . $r['loc_name'] . ' · ' . str_replace('_', ' ', $r['status'])),
                'url'      => $can('stock.view') ? '/inventory/items/' . (int)$r['item_id'] : '/sales/pos',
                'exact'    => strcasecmp((string)$r['code'], $q) === 0,
            ]);
        }

        // ── Fabric rolls ─────────────────────────────────────────────────────
        if ($can('stock.view') || $can('cutting.view')) {
            $p = [$q, $q, $like, $like, $like];
            $locSql = Scope::sql($u, 'r.home_location_id', $p);
            $p[] = $q;
            $p[] = $q;
            $push('Fabric rolls', Database::fetchAll(
                'SELECT r.id, r.roll_no, r.barcode, r.supplier_lot, r.status, i.name AS item_name
                   FROM fabric_rolls r
                   JOIN item_variants v ON v.id = r.variant_id
                   JOIN items i ON i.id = v.item_id
                  WHERE (r.roll_no = ? OR r.barcode = ? OR r.roll_no LIKE ? OR r.barcode LIKE ? OR r.supplier_lot LIKE ?)' . $locSql . '
                  ORDER BY (r.roll_no = ? OR r.barcode = ?) DESC, r.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['roll_no'],
                'subtitle' => $r['item_name'] . ($r['supplier_lot'] ? ' · lot ' . $r['supplier_lot'] : '') . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/inventory/rolls/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['roll_no'], $q) === 0 || strcasecmp((string)$r['barcode'], $q) === 0,
            ]);
        }

        // ── Contacts & Schools ───────────────────────────────────────────────
        if ($can('masters.view') || $can('contacts.manage')) {
            $seesCustomers = $can('sales.view') || $can('accounts.view');
            $push('Contacts', Database::fetchAll(
                'SELECT id, code, name, mobile, city, gstin, is_customer, is_school, is_institution
                   FROM parties
                  WHERE name LIKE ? OR mobile LIKE ? OR code = ? OR gstin = ?
                  ORDER BY (code = ? OR gstin = ? OR mobile = ?) DESC, id DESC LIMIT 6',
                [$like, $like, $q, $upper, $q, $upper, $q]
            ), fn($r) => [
                'title'    => $r['name'],
                'subtitle' => trim($r['code'] . ' · ' . ($r['mobile'] ?? '') . ' ' . ($r['city'] ?? '')),
                'url'      => (($r['is_customer'] || $r['is_school'] || $r['is_institution']) && $seesCustomers ? '/sales/customers/' : '/purchase/vendors/') . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['code'], $q) === 0 || ($r['gstin'] && strcasecmp((string)$r['gstin'], $q) === 0),
            ]);
            $push('Schools', Database::fetchAll(
                'SELECT id, code, name, season FROM schools WHERE name LIKE ? OR code = ? ORDER BY (code = ?) DESC, id DESC LIMIT 4',
                [$like, $q, $q]
            ), fn($r) => [
                'title'    => $r['name'],
                'subtitle' => $r['code'] . ' · ' . $r['season'],
                'url'      => '/schools/setup/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['code'], $q) === 0,
            ]);
        }

        // ── Approvals (strictly scoped to what this user may view) ───────────
        if (NotificationController::canOpenApprovals($u)) {
            $me = (int)$u['user_id'];
            $mineKinds = NotificationController::decidableKinds($u);
            $p = [$q, $like, $like];
            $vis = ' AND (a.requested_by = ?';
            $p[] = $me;
            if ($mineKinds) {
                $vis .= ' OR (a.kind IN (' . Database::placeholders($mineKinds) . ')';
                array_push($p, ...$mineKinds);
                $vis .= $nullableScope('a.location_id', $p) . ')';
            }
            $vis .= ')';
            $p[] = $q;
            $push('Approvals', Database::fetchAll(
                'SELECT a.id, a.request_no, a.kind, a.status, a.reason
                   FROM approval_requests a
                  WHERE (a.request_no = ? OR a.request_no LIKE ? OR a.reason LIKE ?)' . $vis . '
                  ORDER BY (a.request_no = ?) DESC, a.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['request_no'],
                'subtitle' => (Approvals::KINDS[$r['kind']][0] ?? $r['kind']) . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/settings/approvals/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['request_no'], $q) === 0,
            ]);
        }

        // ── Procurement: POs, Requisitions, RFQs, GRNs, Purchase Returns ─────
        if ($can('purchase.view')) {
            $p = [$q, $like, $like];
            $locSql = Scope::sql($u, 'po.location_id', $p);
            $p[] = $q;
            $push('Purchase orders', Database::fetchAll(
                'SELECT po.id, po.po_no, s.name, po.status
                   FROM purchase_orders po JOIN parties s ON s.id = po.supplier_id
                  WHERE (po.po_no = ? OR po.po_no LIKE ? OR s.name LIKE ?)' . $locSql . '
                  ORDER BY (po.po_no = ?) DESC, po.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['po_no'],
                'subtitle' => $r['name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/purchase/orders/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['po_no'], $q) === 0,
            ]);

            $p = [$q, $like, $like];
            $locSql = Scope::sql($u, 'g.location_id', $p);
            $p[] = $q;
            $push('Goods receipts', Database::fetchAll(
                'SELECT g.id, g.grn_no, g.supplier_bill_no, g.status, s.name
                   FROM goods_receipts g LEFT JOIN parties s ON s.id = g.supplier_id
                  WHERE (g.grn_no = ? OR g.grn_no LIKE ? OR g.supplier_bill_no LIKE ?)' . $locSql . '
                  ORDER BY (g.grn_no = ?) DESC, g.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['grn_no'],
                'subtitle' => trim(($r['name'] ?? '') . ($r['supplier_bill_no'] ? ' · bill ' . $r['supplier_bill_no'] : '') . ' · ' . str_replace('_', ' ', $r['status'])),
                'url'      => '/purchase/receipts/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['grn_no'], $q) === 0,
            ]);

            $p = [$q, $like, $like];
            $locSql = $nullableScope('rfq.location_id', $p);
            $p[] = $q;
            $push('RFQs', Database::fetchAll(
                'SELECT rfq.id, rfq.rfq_no, rfq.title, rfq.status
                   FROM rfqs rfq
                  WHERE (rfq.rfq_no = ? OR rfq.rfq_no LIKE ? OR rfq.title LIKE ?)' . $locSql . '
                  ORDER BY (rfq.rfq_no = ?) DESC, rfq.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['rfq_no'],
                'subtitle' => $r['title'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/purchase/rfqs/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['rfq_no'], $q) === 0,
            ]);

            $p = [$q, $like];
            $locSql = Scope::sql($u, 'pr.location_id', $p);
            $p[] = $q;
            $push('Purchase returns', Database::fetchAll(
                'SELECT pr.id, pr.return_no, pr.status, s.name
                   FROM purchase_returns pr JOIN parties s ON s.id = pr.supplier_id
                  WHERE (pr.return_no = ? OR pr.return_no LIKE ?)' . $locSql . '
                  ORDER BY (pr.return_no = ?) DESC, pr.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['return_no'],
                'subtitle' => $r['name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/purchase/returns/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['return_no'], $q) === 0,
            ]);
        }

        if ($can('purchase.view') || $can('purchase.requisition')) {
            $p = [$q, $like];
            $locSql = Scope::sql($u, 'r.location_id', $p);
            $p[] = $q;
            $push('Requisitions', Database::fetchAll(
                'SELECT r.id, r.req_no, r.status, l.name AS loc_name
                   FROM purchase_requisitions r JOIN locations l ON l.id = r.location_id
                  WHERE (r.req_no = ? OR r.req_no LIKE ?)' . $locSql . '
                  ORDER BY (r.req_no = ?) DESC, r.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['req_no'],
                'subtitle' => $r['loc_name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/purchase/requisitions/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['req_no'], $q) === 0,
            ]);
        }

        // ── Sales: Sales Orders, Dispatches, Sales Returns ───────────────────
        if ($can('sales.view')) {
            $p = [$q, $q, $like, $like, $like];
            $locSql = Scope::sql($u, 'so.fulfil_location_id', $p);
            $p[] = $q;
            $p[] = $q;
            $push('Sales orders', Database::fetchAll(
                'SELECT so.id, so.so_no, so.external_order_id, p.name, so.status
                   FROM sales_orders so JOIN parties p ON p.id = so.party_id
                  WHERE (so.so_no = ? OR so.external_order_id = ? OR so.so_no LIKE ? OR p.name LIKE ? OR so.external_order_id LIKE ?)' . $locSql . '
                  ORDER BY (so.so_no = ? OR so.external_order_id = ?) DESC, so.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['so_no'],
                'subtitle' => $r['name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/sales/orders/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['so_no'], $q) === 0 || ($r['external_order_id'] && strcasecmp((string)$r['external_order_id'], $q) === 0),
            ]);
        }

        if ($can('sales.view') || $can('sales.dispatch')) {
            $p = [$q, $like, $like, $like];
            $locSql = Scope::sql($u, 'd.location_id', $p);
            $p[] = $q;
            $push('Dispatches', Database::fetchAll(
                'SELECT d.id, d.dispatch_no, d.status, d.tracking_no, so.so_no
                   FROM dispatches d LEFT JOIN sales_orders so ON so.id = d.so_id
                  WHERE (d.dispatch_no = ? OR d.dispatch_no LIKE ? OR d.tracking_no LIKE ? OR d.lr_no LIKE ?)' . $locSql . '
                  ORDER BY (d.dispatch_no = ?) DESC, d.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['dispatch_no'],
                'subtitle' => trim(($r['so_no'] ? $r['so_no'] . ' · ' : '') . str_replace('_', ' ', $r['status'])),
                'url'      => $can('sales.view') ? '/sales/dispatch/' . (int)$r['id'] : '/sales/dispatch?q=' . rawurlencode($r['dispatch_no']),
                'exact'    => strcasecmp((string)$r['dispatch_no'], $q) === 0,
            ]);
        }

        if ($can('sales.view') || $can('sales.return') || $can('pos.return')) {
            $p = [$q, $like];
            $locSql = Scope::sql($u, 'r.location_id', $p);
            $p[] = $q;
            $push('Sales returns', Database::fetchAll(
                'SELECT r.id, r.return_no, r.status, l.name AS loc_name
                   FROM sales_returns r JOIN locations l ON l.id = r.location_id
                  WHERE (r.return_no = ? OR r.return_no LIKE ?)' . $locSql . '
                  ORDER BY (r.return_no = ?) DESC, r.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['return_no'],
                'subtitle' => $r['loc_name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => ($can('sales.view') || $can('sales.dispatch') || $can('pos.use')) ? '/sales/dispatch?tab=returns&q=' . rawurlencode($r['return_no']) : '/sales/pos?tab=bills',
                'exact'    => strcasecmp((string)$r['return_no'], $q) === 0,
            ]);
        }

        // ── Production: Work Cards & School Job Cards ────────────────────────
        if ($can('production.view')) {
            $p = [$q, $like];
            $locSql = Scope::sqlEither($u, 'w.unit_location_id', 'w.receipt_location_id', $p);
            $p[] = $q;
            $push('Work cards', Database::fetchAll(
                'SELECT w.id, w.wo_no, w.status, l.name
                   FROM work_orders w JOIN locations l ON l.id = w.unit_location_id
                  WHERE (w.wo_no = ? OR w.wo_no LIKE ?)' . $locSql . '
                  ORDER BY (w.wo_no = ?) DESC, w.id DESC LIMIT 5',
                $p
            ), fn($r) => [
                'title'    => $r['wo_no'],
                'subtitle' => $r['name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/production/work-orders/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['wo_no'], $q) === 0,
            ]);
        }

        if ($can('production.view') || $can('production.plan')) {
            $push('School job cards', Database::fetchAll(
                'SELECT sp.id, sp.plan_no, sp.season, sp.status, s.name
                   FROM school_production_plans sp JOIN schools s ON s.id = sp.school_id
                  WHERE sp.plan_no = ? OR sp.plan_no LIKE ? OR s.name LIKE ?
                  ORDER BY (sp.plan_no = ?) DESC, sp.id DESC LIMIT 5',
                [$q, $like, $like, $q]
            ), fn($r) => [
                'title'    => $r['plan_no'],
                'subtitle' => $r['name'] . ' · ' . $r['season'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/production/plans/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['plan_no'], $q) === 0,
            ]);
        }

        // ── Inventory: Transfers & Stock Counts ──────────────────────────────
        if ($can('stock.view') || $can('stock.transfer') || $can('stock.receive')) {
            $p = [$q, $like];
            $locSql = Scope::sqlEither($u, 't.from_location_id', 't.to_location_id', $p);
            $p[] = $q;
            $push('Transfers', Database::fetchAll(
                'SELECT t.id, t.transfer_no, t.status
                   FROM stock_transfers t
                  WHERE (t.transfer_no = ? OR t.transfer_no LIKE ?)' . $locSql . '
                  ORDER BY (t.transfer_no = ?) DESC, t.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['transfer_no'],
                'subtitle' => str_replace('_', ' ', $r['status']),
                'url'      => '/inventory/transfers/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['transfer_no'], $q) === 0,
            ]);
        }

        if ($can('stock.count') || $can('stock.adjust')) {
            $p = [$q, $like];
            $locSql = Scope::sql($u, 'c.location_id', $p);
            $p[] = $q;
            $push('Stock counts', Database::fetchAll(
                'SELECT c.id, c.count_no, c.status, l.name AS loc_name
                   FROM stock_counts c JOIN locations l ON l.id = c.location_id
                  WHERE (c.count_no = ? OR c.count_no LIKE ?)' . $locSql . '
                  ORDER BY (c.count_no = ?) DESC, c.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['count_no'],
                'subtitle' => $r['loc_name'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/inventory/counts/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['count_no'], $q) === 0,
            ]);
        }

        // ── POS Counter Bills ────────────────────────────────────────────────
        if ($can('pos.use') || $can('accounts.view')) {
            $p = [$q, $like, $like];
            $locSql = Scope::sql($u, 'b.location_id', $p);
            $p[] = $q;
            $push('Counter bills', Database::fetchAll(
                'SELECT b.id, b.bill_no, b.net_amount, l.name
                   FROM pos_bills b JOIN locations l ON l.id = b.location_id
                  WHERE (b.bill_no = ? OR b.bill_no LIKE ? OR b.customer_phone LIKE ?)' . $locSql . '
                  ORDER BY (b.bill_no = ?) DESC, b.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['bill_no'],
                'subtitle' => $r['name'] . ' · ₹' . $r['net_amount'],
                'url'      => $can('pos.use') ? '/sales/pos?tab=bills&q=' . rawurlencode($r['bill_no']) : '/print/pos-bills/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['bill_no'], $q) === 0,
            ]);
        }

        // ── Accounts: Invoices, Supplier Bills, Payments, Notes, Expenses ────
        if ($can('accounts.view')) {
            $p = [$q, $like];
            $locSql = $nullableScope('i.location_id', $p);
            $p[] = $q;
            $push('Invoices', Database::fetchAll(
                "SELECT i.id, i.invoice_no, i.doc_type, p.name, i.status
                   FROM invoices i LEFT JOIN parties p ON p.id = i.party_id
                  WHERE (i.invoice_no = ? OR i.invoice_no LIKE ?)$locSql
                  ORDER BY (i.invoice_no = ?) DESC, i.id DESC LIMIT 4",
                $p
            ), fn($r) => [
                'title'    => $r['invoice_no'],
                'subtitle' => trim(($r['name'] ?? '') . ' · ' . str_replace('_', ' ', $r['status'])),
                'url'      => ($r['doc_type'] === 'credit_note' ? '/accounts/notes/' : '/accounts/invoices/') . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['invoice_no'], $q) === 0,
            ]);

            $p = [$q, $like, $like];
            $locSql = $nullableScope('COALESCE(po.location_id, gr.location_id)', $p);
            $p[] = $q;
            $push('Supplier bills', Database::fetchAll(
                'SELECT sb.id, sb.bill_no, sb.status, sb.total, s.name
                   FROM supplier_bills sb
                   JOIN parties s ON s.id = sb.supplier_id
                   LEFT JOIN purchase_orders po ON po.id = sb.po_id
                   LEFT JOIN goods_receipts gr ON gr.id = sb.grn_id
                  WHERE (sb.bill_no = ? OR sb.bill_no LIKE ? OR s.name LIKE ?)' . $locSql . '
                  ORDER BY (sb.bill_no = ?) DESC, sb.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['bill_no'],
                'subtitle' => $r['name'] . ' · ₹' . $r['total'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/accounts/invoices/bills/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['bill_no'], $q) === 0,
            ]);
        }

        if ($can('accounts.view') || $can('settlements.close')) {
            $push('Payments', Database::fetchAll(
                'SELECT py.id, py.payment_no, py.reference, py.direction, py.amount, py.status, p.name
                   FROM payments py JOIN parties p ON p.id = py.party_id
                  WHERE py.payment_no = ? OR py.payment_no LIKE ? OR py.reference LIKE ?
                  ORDER BY (py.payment_no = ?) DESC, py.id DESC LIMIT 4',
                [$q, $like, $like, $q]
            ), fn($r) => [
                'title'    => $r['payment_no'],
                'subtitle' => $r['name'] . ' · ' . ($r['direction'] === 'in' ? 'In' : 'Out') . ' ₹' . $r['amount'] . ' · ' . $r['status'],
                'url'      => '/accounts/payments/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['payment_no'], $q) === 0,
            ]);
        }

        if ($can('purchase.view') || $can('accounts.view')) {
            $push('Debit notes', Database::fetchAll(
                'SELECT dn.id, dn.dn_no, dn.status, dn.total, s.name
                   FROM debit_notes dn JOIN parties s ON s.id = dn.supplier_id
                  WHERE dn.dn_no = ? OR dn.dn_no LIKE ?
                  ORDER BY (dn.dn_no = ?) DESC, dn.id DESC LIMIT 4',
                [$q, $like, $q]
            ), fn($r) => [
                'title'    => $r['dn_no'],
                'subtitle' => $r['name'] . ' · ₹' . $r['total'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => $can('purchase.view') ? '/purchase/returns/debit-notes/' . (int)$r['id'] : '/accounts/notes?q=' . rawurlencode($r['dn_no']),
                'exact'    => strcasecmp((string)$r['dn_no'], $q) === 0,
            ]);
        }

        if ($can('expenses.record') || $can('accounts.view')) {
            $p = [$q, $like];
            $locSql = $nullableScope('e.location_id', $p);
            $p[] = $q;
            $push('Expenses', Database::fetchAll(
                'SELECT e.id, e.exp_no, e.status, e.total, e.description
                   FROM expenses e
                  WHERE (e.exp_no = ? OR e.exp_no LIKE ?)' . $locSql . '
                  ORDER BY (e.exp_no = ?) DESC, e.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['exp_no'],
                'subtitle' => trim(mb_substr((string)($r['description'] ?? ''), 0, 50) . ' · ₹' . $r['total'] . ' · ' . str_replace('_', ' ', $r['status'])),
                'url'      => '/accounts/expenses/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['exp_no'], $q) === 0,
            ]);
        }

        // ── Teams: Tasks ─────────────────────────────────────────────────────
        if ($can('tasks.do') || $can('tasks.manage')) {
            $p = [$q, $like, $like];
            $taskScope = '';
            if (!$can('tasks.manage')) {
                $me = (int)$u['user_id'];
                $myStaff = (int)(Database::value('SELECT id FROM staff WHERE user_id = ? LIMIT 1', [$me]) ?? 0);
                if ($myStaff > 0) {
                    $taskScope = ' AND (t.created_by = ? OR t.worker_staff_id = ? OR t.reviewer_staff_id = ? OR t.head_staff_id = ? OR EXISTS (SELECT 1 FROM task_members tm WHERE tm.task_id = t.id AND tm.staff_id = ?))';
                    array_push($p, $me, $myStaff, $myStaff, $myStaff, $myStaff);
                } else {
                    $taskScope = ' AND t.created_by = ?';
                    $p[] = $me;
                }
            }
            $p[] = $q;
            $push('Tasks', Database::fetchAll(
                'SELECT t.id, t.task_no, t.title, t.status
                   FROM tasks t
                  WHERE (t.task_no = ? OR t.task_no LIKE ? OR t.title LIKE ?)' . $taskScope . '
                  ORDER BY (t.task_no = ?) DESC, t.id DESC LIMIT 4',
                $p
            ), fn($r) => [
                'title'    => $r['task_no'],
                'subtitle' => $r['title'] . ' · ' . str_replace('_', ' ', $r['status']),
                'url'      => '/teams/tasks/' . (int)$r['id'],
                'exact'    => strcasecmp((string)$r['task_no'], $q) === 0,
            ]);
        }

        Response::success(array_merge($exactHits, $partialHits));
    }
}
