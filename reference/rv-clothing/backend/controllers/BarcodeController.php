<?php
declare(strict_types=1);

/**
 * Supplier barcodes and bundle tags (developer brief v2 I8; BAR-07, "Bundle label"; database/025_inventory_v2.sql).
 *
 *   • A variant keeps our own barcode, and may also carry the supplier's (or a pack's) barcode: a scan of either finds it.
 *     A pack barcode stands for its pack quantity (a box of 3 socks sold as a box).
 *   • A **bundle tag** is tied to a bundle of pieces in transit — "20 shirts, size 30, for Green Park" — printed or
 *     written by hand. Scanning it on a receipt or transfer fills in its quantity (staff still confirm the count);
 *     at the counter it is refused, because the pieces are sold, not the bundle.
 *
 *   GET    /barcodes/lookup?code=           what a scanned code is: variant, supplier barcode, package, roll or bundle tag
 *   GET    /variant-barcodes?variant_id=    POST /variant-barcodes { variant_id, barcode, kind?, supplier_id?, pack_qty? }    DELETE /variant-barcodes/{id}
 *   GET    /bundle-tags?status=&search=     POST /bundle-tags { variant_id, qty, count?, tag_no?, school_id?, location_id?, source_type?, source_ref?, dispatch_ref?, note? }
 *   POST   /bundle-tags/{id}/status { status: received|opened|cancelled }
 */
class BarcodeController
{
    public function lookup(Request $request): void
    {
        $code = trim((string)$request->query('code', ''));
        if ($code === '') throw AppException::validation(['code' => 'Scan or type a code']);
        $locParam = (int)$request->query('location_id', 0);
        $context = trim((string)$request->query('context', ''));
        $res = BarcodeResolver::resolve($code, [
            'location_id' => $locParam > 0 ? $locParam : null,
            'reject_closed_bundle_tag' => $context !== 'pos',
            'user' => $request->user,
        ]);
        if ($res['type'] === 'piece') {
            $loc = (int)($res['location_id'] ?? 0);
            $allow = Scope::allows($request->user, $loc);
            if (!$allow && ($res['status'] ?? '') === 'in_transit' && !empty($res['transfer_id'])) {
                $toLoc = (int)Database::value('SELECT to_location_id FROM stock_transfers WHERE id = ?', [(int)$res['transfer_id']]);
                if ($toLoc > 0 && Scope::allows($request->user, $toLoc)) $allow = true;
            }
            if (!$allow) Scope::assert($request, $loc);
        } elseif (in_array($res['type'], ['bundle_tag', 'roll'], true) && !empty($res['location_id']) && $context !== 'pos') {
            $loc = (int)$res['location_id'];
            if (!Scope::allows($request->user, $loc)) {
                $transferId = (int)$request->query('transfer_id', 0);
                $destination = $res['type'] === 'roll' && $transferId > 0 ? Database::value(
                    "SELECT t.to_location_id FROM stock_transfers t JOIN stock_transfer_lines l ON l.transfer_id = t.id
                      WHERE t.id = ? AND t.status IN ('dispatched','part_received') AND l.variant_id = ? AND l.lot_no = ?
                        AND l.dispatched_qty > l.received_qty + l.damaged_qty + l.lost_qty + l.returned_qty LIMIT 1",
                    [$transferId, $res['variant_id'], $res['lot_no']]
                ) : null;
                if (!$destination || !Scope::allows($request->user, (int)$destination)) Scope::assert($request, $loc);
                unset($res['available_metres']);
            }
        }
        if (!Barcodes::canViewCost($request->user)) {
            unset($res['cost'], $res['effective_cost'], $res['last_cost']);
        }
        Response::success($res);
    }

    /** @return array{type: string, code: string, variant_id: ?int, qty: float, label: ?string, ...} */
    public static function resolve(string $code): array
    {
        return BarcodeResolver::resolve($code);
    }

    public function barcodes(Request $request): void
    {
        $vid = (int)$request->query('variant_id', 0);
        $supId = (int)$request->query('supplier_id', 0);
        $search = trim((string)$request->query('search', ''));
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($vid) { $where .= ' AND vb.variant_id = ?'; $params[] = $vid; }
        if ($supId) { $where .= ' AND vb.supplier_id = ?'; $params[] = $supId; }
        if ($search !== '') {
            $where .= ' AND (vb.barcode LIKE ? OR v.variant_sku LIKE ? OR i.sku LIKE ? OR i.name LIKE ? OR p.name LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run(
            $request,
            'vb.*, p.name AS supplier_name, ' . Stock::LABEL_SQL . ' AS label, i.sku, v.variant_sku',
            'FROM variant_barcodes vb JOIN item_variants v ON v.id = vb.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN parties p ON p.id = vb.supplier_id' . $where,
            $params,
            ['id' => 'vb.id', 'barcode' => 'vb.barcode', 'pack_qty' => 'vb.pack_qty', 'item' => 'i.name'],
            'id',
            'desc'
        );
        Response::paginated(Cast::rows($rows, ['pack_qty'], [], ['id', 'variant_id', 'supplier_id', 'created_by']), $pg);
    }

    public function addBarcode(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $code = trim((string)$in->str('barcode', true, 60, 'Barcode'));
        $kind = $in->enum('kind', ['own', 'supplier'], false, 'supplier');
        $sup = $in->int('supplier_id', false, 1);
        $pack = $in->num('pack_qty', false, 0.001, 100000, 'Units per scan') ?? 1.0;
        $in->done();
        Idempotency::run($request, 'variant_barcodes.create', function () use ($request, $vid, $code, $kind, $sup, $pack) {
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $pack);
            if ($sup && !Database::value('SELECT 1 FROM parties WHERE id = ? AND is_supplier = 1', [$sup])) throw AppException::validation(['supplier_id' => 'Choose a supplier']);
            if (Barcodes::taken($code)) throw AppException::conflict('Barcode ' . $code . ' is already used.');
            if (str_starts_with(strtoupper($code), 'BT-')) throw AppException::validation(['barcode' => 'BT- codes are bundle tags']);
            $id = Database::insert('variant_barcodes', ['variant_id' => $vid, 'barcode' => $code, 'kind' => $kind, 'supplier_id' => $sup, 'pack_qty' => $pack, 'created_by' => (int)$request->user['user_id']]);
            Audit::log($request, 'variant_barcode_added', 'variant_barcodes', $id, null, ['variant_id' => $vid, 'barcode' => $code, 'pack_qty' => $pack]);
            return [['id' => $id, 'variant_id' => $vid, 'barcode' => $code, 'kind' => $kind, 'supplier_id' => $sup, 'pack_qty' => $pack, 'label' => $v['label']], 'Barcode added to ' . $v['label'], 201];
        }, true);
    }

    public function deleteBarcode(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM variant_barcodes WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Barcode');
            Database::execute('DELETE FROM variant_barcodes WHERE id = ?', [$id]);
            Audit::log($request, 'variant_barcode_removed', 'variant_barcodes', $id, $row, null);
        });
        Response::success(null, 'Barcode removed');
    }

    public function tags(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $locs = Scope::locations($request->user);
        $scopeSql = '';
        $scopeParams = [];
        if ($locs !== null) {
            if ($locs === []) {
                $scopeSql = ' AND 1 = 0';
            } else {
                $scopeSql = ' AND (bt.location_id IS NULL OR bt.location_id IN (' . Database::placeholders($locs) . '))';
                $scopeParams = $locs;
            }
        }
        $where .= $scopeSql;
        array_push($params, ...$scopeParams);
        if ($loc = (int)$request->query('location_id', 0)) {
            Scope::assert($request, $loc);
            $where .= ' AND bt.location_id = ?';
            $params[] = $loc;
        }
        $status = (string)$request->query('status', 'open');
        if (in_array($status, ['open', 'received', 'opened', 'cancelled'], true)) { $where .= ' AND bt.status = ?'; $params[] = $status; }
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND bt.school_id = ?'; $params[] = $sch; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (bt.tag_no LIKE ? OR bt.source_ref LIKE ? OR bt.dispatch_ref LIKE ? OR i.name LIKE ? OR v.variant_sku LIKE ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%");
        }
        [$rows, $pg] = ListQuery::run($request,
            "bt.*, " . Stock::LABEL_SQL . " AS label, i.uom, s.name AS school_name, l.name AS location_name, u.name AS created_by_name,
             COALESCE(
               (SELECT w.id FROM work_orders w WHERE w.wo_no = bt.source_ref LIMIT 1),
               (SELECT co.id FROM cut_orders co WHERE co.cut_no = bt.source_ref LIMIT 1)
             ) AS source_id,
             CASE
               WHEN bt.source_type IS NOT NULL AND bt.source_type <> '' THEN bt.source_type
               WHEN EXISTS (SELECT 1 FROM work_orders w WHERE w.wo_no = bt.source_ref) THEN 'work_order'
               WHEN EXISTS (SELECT 1 FROM cut_orders co WHERE co.cut_no = bt.source_ref) THEN 'cut'
               ELSE NULL
             END AS source_type,
             (SELECT COUNT(*) FROM label_prints p WHERE p.bundle_tag_id = bt.id) AS prints",
            'FROM bundle_tags bt JOIN item_variants v ON v.id = bt.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = bt.school_id
             LEFT JOIN locations l ON l.id = bt.location_id LEFT JOIN users u ON u.user_id = bt.created_by' . $where,
            $params, ['tag' => 'bt.tag_no', 'date' => 'bt.created_at', 'qty' => 'bt.qty'], 'date', 'desc');
        $c = Database::fetch("SELECT COALESCE(SUM(status = 'open'),0) AS o, COALESCE(SUM(status = 'received'),0) AS r, COALESCE(SUM(status = 'opened'),0) AS p FROM bundle_tags bt WHERE 1 = 1" . $scopeSql, $scopeParams);
        Response::paginated(Cast::rows($rows, ['qty'], ['handwritten'], ['variant_id', 'school_id', 'location_id', 'source_id', 'created_by', 'prints']), $pg, 200,
            ['summary' => ['counts' => ['open' => (int)$c['o'], 'received' => (int)$c['r'], 'opened' => (int)$c['p']]]]);
    }

    public function addTags(Request $request): void
    {
        $in = new Input($request->body());
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $qty = $in->qty('qty', true, false, 'Pieces in the bundle');
        $count = $in->int('count', false, 1, 500, 'Bundles') ?? 1;
        $tagNo = $in->str('tag_no', false, 30, 'Tag number');
        $d = [
            'school_id' => $in->int('school_id', false, 1), 'location_id' => $in->int('location_id', false, 1),
            'source_type' => $in->str('source_type', false, 30), 'source_ref' => $in->str('source_ref', false, 60), 'dispatch_ref' => $in->str('dispatch_ref', false, 60),
            'note' => $in->str('note', false, 255),
        ];
        $in->done();
        if ($tagNo !== null && $count > 1) throw AppException::validation(['tag_no' => 'A hand-written number is for one bundle']);
        if ($d['location_id'] !== null) Scope::assert($request, $d['location_id']);
        Idempotency::run($request, 'bundle_tags.create', function () use ($request, $vid, $qty, $count, $tagNo, $d) {
            $v = Stock::variant($vid);
            Stock::assertWholeUnits($v, $qty);
            if ($d['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$d['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
            $out = [];
            for ($k = 0; $k < $count; $k++) {
                $no = $tagNo !== null ? strtoupper(trim($tagNo)) : Sequence::next('bundle_tag');
                if (Barcodes::taken($no)) throw AppException::conflict('Tag ' . $no . ' is already used.');
                $id = Database::insert('bundle_tags', $d + ['tag_no' => $no, 'variant_id' => $vid, 'qty' => $qty, 'handwritten' => $tagNo !== null ? 1 : 0, 'created_by' => (int)$request->user['user_id']]);
                $out[] = ['id' => $id, 'tag_no' => $no, 'variant_id' => $vid, 'qty' => $qty, 'label' => $v['label']];
            }
            Audit::log($request, 'bundle_tags_created', 'bundle_tags', $out[0]['id'], null, ['count' => $count, 'variant_id' => $vid, 'qty' => $qty]);
            return [$out, $count . ' bundle tag' . ($count === 1 ? '' : 's') . ' made', 201];
        }, true);
    }

    public function tagStatus(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $status = $in->enum('status', ['received', 'opened', 'cancelled'], true, null, 'Status');
        $in->done();
        Database::transaction(function () use ($request, $id, $status) {
            $t = Database::fetch('SELECT * FROM bundle_tags WHERE id = ? FOR UPDATE', [$id]);
            if (!$t) throw AppException::notFound('Bundle tag');
            if ($t['location_id'] !== null) Scope::assert($request, (int)$t['location_id']);
            if (in_array($t['status'], ['opened', 'cancelled'], true)) throw AppException::invalidState('This tag is ' . $t['status'] . '.');
            Database::execute('UPDATE bundle_tags SET status = ? WHERE id = ?', [$status, $id]);
            Audit::log($request, 'bundle_tag_' . $status, 'bundle_tags', $id, ['status' => $t['status']], ['status' => $status]);
        });
        Response::success(null, 'Tag ' . $status);
    }
}
