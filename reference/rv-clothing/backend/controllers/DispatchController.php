<?php
declare(strict_types=1);

/**
 * SL-03 Dispatch & Sales Returns — pick, pack, deliver and receive returns from
 * one fulfilment page. Checks (blueprint SL-03, FR-054, FR-055):
 *   • never dispatch more than is reserved for the order or physically free
 *   • short delivery and partial returns stay linked to the original sale
 *   • returned stock is quarantined until checked; a refund / credit note is
 *     made once per return (unique source)
 *   • a delivery may go straight to a school from any stock location, a unit
 *     included, after QC; the school's count is recorded once, with who received
 *     and who counted, and anything missing is kept as the short quantity
 */
class DispatchController
{
    // GET /dispatches?tab=ready|in_transit|delivered|checked|short&school_id=&search=
    //   delivered = delivered and not yet counted by the school; checked / short = the school's count is in.
    public function index(Request $request): void
    {
        $tab = (string)$request->query('tab', 'ready');
        $search = trim((string)$request->query('search', ''));
        if ($tab === 'ready') {
            // Orders with stock reserved, and school orders still owed: the pick list. A school order can be
            // packed from a unit that holds the finished goods, with nothing reserved at the warehouse.
            $params = [];
            $where = " WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched') AND " . self::READY;
            if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND so.school_id = ?'; $params[] = $school; }
            if ($search !== '') { $where .= ' AND (so.so_no LIKE ? OR p.name LIKE ? OR sc.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
            $where .= Scope::sql($request->user, 'so.fulfil_location_id', $params);
            [$rows, $pg] = ListQuery::run($request,
                "so.id, so.so_no, so.channel, so.required_date, so.status, so.school_id, sc.name AS school_name, p.name AS customer_name, l.name AS location_name, so.fulfil_location_id,
                 (SELECT SUM(reserved_qty) FROM sales_order_lines WHERE so_id = so.id) AS to_pack,
                 (SELECT SUM(dispatched_qty) FROM sales_order_lines WHERE so_id = so.id) AS shipped,
                 (SELECT SUM(qty) FROM sales_order_lines WHERE so_id = so.id) AS ordered",
                'FROM sales_orders so JOIN parties p ON p.id = so.party_id JOIN locations l ON l.id = so.fulfil_location_id LEFT JOIN schools sc ON sc.id = so.school_id' . $where,
                $params, ['required' => 'so.required_date', 'so_no' => 'so.so_no', 'school' => 'sc.name'], 'required');
            Response::paginated(Cast::rows($rows, ['to_pack', 'shipped', 'ordered'], [], ['fulfil_location_id', 'school_id']), $pg, 200, ['summary' => ['counts' => $this->counts($request)]]);
        }
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($tab === 'in_transit') $where .= " AND d.status IN ('packed','in_transit')";
        elseif ($tab === 'delivered') $where .= " AND d.status = 'delivered' AND d.check_status = 'not_checked'";
        elseif ($tab === 'checked') $where .= " AND d.check_status IN ('checked','resolved') AND d.status <> 'cancelled'";
        elseif ($tab === 'short') $where .= " AND d.check_status = 'short' AND d.status <> 'cancelled'";
        elseif ($tab === 'cancelled') $where .= " AND d.status = 'cancelled'";
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND d.school_id = ?'; $params[] = $school; }
        if ($search !== '') { $where .= ' AND (d.dispatch_no LIKE ? OR so.so_no LIKE ? OR p.name LIKE ? OR d.tracking_no LIKE ? OR i.invoice_no LIKE ? OR sc.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'd.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "d.id, d.dispatch_no, d.status, d.created_at, d.packed_at, d.dispatch_date, d.carrier, d.tracking_no, d.delivered_at, d.so_id, so.so_no, p.name AS customer_name,
             d.school_id, sc.name AS school_name, d.check_status, d.barcode_status, d.received_by_name, d.checked_by_name, d.checked_at,
             d.is_replacement, d.replacement_for_dispatch_id, d.cancel_approval_id, d.cancelled_at, d.cancel_reason,
             d.vehicle_no, d.lr_no, d.ewb_no, d.transporter_id, tr.name AS transporter_name, i.total AS invoice_total,
             l.name AS location_name, l.type AS location_type, i.id AS invoice_id, i.invoice_no,
             (SELECT SUM(qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS packed_qty,
             (SELECT SUM(received_qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS received_qty,
             (SELECT SUM(short_qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS short_qty,
             (SELECT SUM(shortage_resolved_qty) FROM dispatch_lines WHERE dispatch_id = d.id) AS shortage_resolved_qty",
            'FROM dispatches d JOIN sales_orders so ON so.id = d.so_id JOIN parties p ON p.id = so.party_id JOIN locations l ON l.id = d.location_id
             LEFT JOIN schools sc ON sc.id = d.school_id LEFT JOIN invoices i ON i.id = d.invoice_id LEFT JOIN transporters tr ON tr.id = d.transporter_id' . $where,
            $params, ['date' => 'd.created_at', 'dispatch_date' => '(d.dispatch_date IS NULL) ASC, d.dispatch_date', 'no' => 'd.dispatch_no', 'school' => 'sc.name', 'checked' => '(d.checked_at IS NULL) ASC, d.checked_at'], 'date', 'desc');
        $rows = array_map(function ($r) {
            $r['ewb_required'] = $r['invoice_total'] !== null && (float)$r['invoice_total'] > Gst::EWAY_BILL_THRESHOLD;
            $r['ewb_missing'] = $r['ewb_required'] && ($r['ewb_no'] === null || $r['ewb_no'] === '') && $r['status'] !== 'cancelled';
            return $r;
        }, $rows);
        Response::paginated(Cast::rows($rows, ['packed_qty', 'received_qty', 'short_qty', 'shortage_resolved_qty', 'invoice_total'], ['ewb_required', 'ewb_missing', 'is_replacement'], ['so_id', 'invoice_id', 'school_id', 'transporter_id', 'replacement_for_dispatch_id', 'cancel_approval_id']), $pg, 200, ['summary' => ['counts' => $this->counts($request)]]);
    }

    /** Orders worth packing: stock reserved for them, or a school waiting for goods that may sit at a unit. */
    private const READY = "EXISTS (SELECT 1 FROM sales_order_lines sl WHERE sl.so_id = so.id AND (sl.reserved_qty > 0 OR ((so.school_id IS NOT NULL OR so.channel = 'school') AND sl.qty > sl.dispatched_qty)))";

    // GET /dispatches/{id}
    public function show(Request $request): void
    {
        $d = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$d['location_id']);
        Response::success($d);
    }

    // GET /dispatches/pack-context?so_id=&location_id=
    public function packContext(Request $request): void
    {
        $soId = (int)$request->query('so_id', 0);
        if ($soId <= 0) throw AppException::validation(['so_id' => 'Choose a sales order']);
        $so = Database::fetch(
            'SELECT so.*, p.name AS customer_name, sc.name AS school_name
               FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id WHERE so.id = ?',
            [$soId]
        );
        if (!$so) throw AppException::notFound('Sales order');
        $pick = (int)$request->query('location_id', (int)$so['fulfil_location_id']);
        Scope::assert($request, $pick, 'the pick location');
        $locRow = Stock::location($pick);
        $raw = Database::fetchAll(
            'SELECT sl.*, v.variant_sku, v.size, v.barcode, i.id AS item_id, i.name AS item_name, i.uom, i.stock_tracked, i.barcode_per_piece, i.dhobi_mark, i.dhobi_stitch
               FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
              WHERE sl.so_id = ? ORDER BY sl.id',
            [$soId]
        );
        $lines = [];
        foreach ($raw as $sl) {
            $vid = (int)$sl['variant_id'];
            $open = round(max(0.0, (float)$sl['qty'] - (float)$sl['dispatched_qty']), 3);
            $tracked = (int)$sl['stock_tracked'] === 1;
            $free = $tracked ? max(0.0, Stock::available($vid, $pick)) : null;
            $packable = $pick === (int)$so['fulfil_location_id']
                ? round(min($open, (float)$sl['reserved_qty']), 3)
                : ($tracked ? round(min($open, (float)$free), 3) : $open);
            $proofMissing = (($sl['printed_name'] !== null && $sl['printed_name'] !== '') || ($sl['logo_ref'] !== null && $sl['logo_ref'] !== ''))
                && !(int)$sl['proof_approved'];
            $needsMarking = $so['student_id'] !== null && (($sl['dhobi_mark'] ?? 'none') !== 'none' || (int)($sl['dhobi_stitch'] ?? 0) === 1);
            $checkedStitch = null;
            $openStitches = 0;
            $dhobiPackable = null;
            if ($needsMarking) {
                $checkedStitch = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM stitch_jobs WHERE so_line_id = ? AND status = 'checked'", [(int)$sl['id']]);
                $openStitches = (int)Database::value("SELECT COUNT(*) FROM stitch_jobs WHERE so_line_id = ? AND status IN ('to_do','sent_out','stitched')", [(int)$sl['id']]);
                $dhobiPackable = max(0.0, round($checkedStitch - (float)$sl['dispatched_qty'], 3));
            }
            $pieceTracked = PieceBarcodes::isPieceTracked($vid);
            $pieces = Database::fetchAll(
                "SELECT id, code, status, grn_id, created_at FROM piece_barcodes
                  WHERE variant_id = ? AND location_id = ? AND status IN ('in_stock','reserved')
                  ORDER BY created_at ASC, id ASC LIMIT 200",
                [$vid, $pick]
            );
            $blocked = null;
            if ($proofMissing) $blocked = 'Proof approval pending';
            elseif ($needsMarking && $open > 0.0005 && ($dhobiPackable ?? 0) <= 0.0005) $blocked = 'Dhobi marking not checked yet';
            $fitPackable = SalesOrderService::fitPackable($sl);
            if ($fitPackable !== null) {
                $packable = min($packable, $fitPackable);
                if (!$blocked && $open > 0.0005 && $fitPackable <= 0.0005) $blocked = 'Fit work pending';
            }
            $lines[] = [
                'so_line_id' => (int)$sl['id'],
                'variant_id' => $vid,
                'item_id' => (int)$sl['item_id'],
                'variant_sku' => $sl['variant_sku'],
                'variant_barcode' => $sl['barcode'],
                'item_name' => $sl['item_name'],
                'size' => $sl['size'],
                'uom' => $sl['uom'],
                'stock_tracked' => $tracked,
                'qty' => (float)$sl['qty'],
                'reserved_qty' => (float)$sl['reserved_qty'],
                'dispatched_qty' => (float)$sl['dispatched_qty'],
                'open_qty' => $open,
                'free_now' => $free,
                'packable_now' => max(0.0, $packable),
                'printed_name' => $sl['printed_name'],
                'logo_ref' => $sl['logo_ref'],
                'proof_approved' => (bool)$sl['proof_approved'],
                'proof_missing' => $proofMissing,
                'needs_marking' => $needsMarking,
                'checked_stitch_qty' => $checkedStitch,
                'open_stitch_jobs' => $openStitches,
                'dhobi_packable_qty' => $dhobiPackable,
                'blocked_reason' => $blocked,
                'piece_tracked' => $pieceTracked,
                'available_pieces' => array_map(fn($pb) => [
                    'id' => (int)$pb['id'], 'code' => $pb['code'], 'status' => $pb['status'],
                    'grn_id' => $pb['grn_id'] !== null ? (int)$pb['grn_id'] : null, 'received_at' => $pb['created_at'],
                ], $pieces),
            ];
        }
        Response::success([
            'order' => [
                'id' => (int)$so['id'], 'so_no' => $so['so_no'], 'channel' => $so['channel'], 'status' => $so['status'],
                'customer_name' => $so['customer_name'], 'school_id' => $so['school_id'] !== null ? (int)$so['school_id'] : null,
                'school_name' => $so['school_name'], 'fulfil_location_id' => (int)$so['fulfil_location_id'],
                'student_id' => $so['student_id'] !== null ? (int)$so['student_id'] : null,
            ],
            'location_id' => $pick,
            'location_name' => $locRow['name'],
            'tracks_stock' => (bool)$locRow['tracks_stock'],
            'lines' => $lines,
        ]);
    }

    /**
     * POST /dispatches  (Idempotency-Key required) — Pick & pack.
     * { so_id, location_id?, barcode_status? (barcoded|to_barcode|not_needed), assign_oldest_pieces?, lines: [{ so_line_id, qty, piece_codes? }] }
     * Stock leaves the pick location now — any stock location, a unit included (finished goods that went to
     * the unit after QC leave from there straight to the school); the invoice is made for exactly what was packed.
     * barcode_status says whether the garments carry their barcodes or will be barcoded at the school.
     */
    public function pack(Request $request): void
    {
        $in = new Input($request->body());
        $soId = $in->int('so_id', true, 1, PHP_INT_MAX, 'Linked order');
        $loc = $in->int('location_id', false, 1);
        $barcode = $in->enum('barcode_status', ['barcoded', 'to_barcode', 'not_needed'], false, 'barcoded', 'Barcode');
        $assignOldest = $in->bool('assign_oldest_pieces') || $in->bool('bulk_assign');
        $rows = $in->rows('lines', true, 300, 'line');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'so_line_id' => $li->int('so_line_id', true, 1),
                'qty' => $li->num('qty', false, 0) ?? 0.0,
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes') ?? $li->raw('piece_code')),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'dispatches.pack', fn() => self::packCore($request, $soId, $loc, $lines, $barcode, $assignOldest), true);
    }

    /**
     * Pack lines of an order from a location (the order's own, or another — a collection desk) in the caller's transaction:
     * the dispatch, its stock, the reservation and the invoice. Returns [data, message, status] (202 = held for credit).
     */
    public static function packCore(Request $request, int $soId, ?int $loc, array $lines, string $barcode, bool $assignOldest = true): array
    {
        {
            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [$soId]);
            if (!$so) throw AppException::notFound('Sales order');
            if ($so['status'] === 'credit_hold') throw AppException::invalidState('This order is on credit hold. It needs a credit approval before it can be packed.');
            if (!in_array($so['status'], ['confirmed', 'to_produce', 'ready', 'part_dispatched'], true)) throw AppException::invalidState('This order is ' . str_replace('_', ' ', $so['status']) . '.');
            $fulfil = (int)$so['fulfil_location_id'];
            $pick = $loc ?? $fulfil;
            Scope::assert($request, $pick, 'the pick location');
            // The customer's credit position (SL-b): a warning shows on screen, a block holds the order for an approval.
            $gate = CreditControl::gate($request, $soId, 'dispatch');
            if ($gate['hold']) {
                return [['credit_hold' => true, 'so_id' => $soId, 'so_no' => $so['so_no'], 'approval_id' => $gate['approval_id'], 'reasons' => $gate['check']['reasons']],
                    "Order {$so['so_no']} is held — over the customer's credit limit. Nothing was packed; an approval has been asked for.", 202];
            }
            if (!(int)Stock::location($pick)['tracks_stock']) throw AppException::validation(['location_id' => Stock::location($pick)['name'] . ' does not hold stock — choose where the goods are.']);
            $uid = (int)$request->user['user_id'];
            $no = Sequence::next('dispatch');
            // The school the goods are for comes from the order, so the school's page can list its deliveries.
            $did = Database::insert('dispatches', ['dispatch_no' => $no, 'so_id' => $soId, 'school_id' => $so['school_id'] !== null ? (int)$so['school_id'] : null, 'location_id' => $pick,
                'status' => 'packed', 'barcode_status' => $barcode, 'packed_by' => $uid, 'packed_at' => date('Y-m-d H:i:s')]);
            $count = 0;
            $oldestUsed = false;
            foreach ($lines as $l) {
                if ($l['qty'] <= 0) continue;
                $sl = Database::fetch(
                    'SELECT sl.*, i.dhobi_mark, i.dhobi_stitch FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id WHERE sl.id = ? AND sl.so_id = ? FOR UPDATE',
                    [$l['so_line_id'], $soId]
                );
                if (!$sl) throw AppException::validation(['lines' => 'A line does not belong to this order']);
                $v = Stock::variant((int)$sl['variant_id']);
                $open = round((float)$sl['qty'] - (float)$sl['dispatched_qty'], 3);
                if ($l['qty'] > $open + 0.0005) throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt($open) . ' is still to ship on this order.');
                $fitPackable = SalesOrderService::fitPackable($sl);
                if ($fitPackable !== null && $l['qty'] > $fitPackable + 0.0005) {
                    throw AppException::businessRule($v['label'] . ': finish the fit work before packing these pieces.');
                }
                if ($pick === $fulfil) {
                    if ($l['qty'] > (float)$sl['reserved_qty'] + 0.0005) {
                        throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt((float)$sl['reserved_qty']) . ' is reserved. Reserve more stock (or produce it) before packing.');
                    }
                    Stock::reserve((int)$sl['variant_id'], $fulfil, -$l['qty']);
                    Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty - ? WHERE id = ?', [$l['qty'], (int)$sl['id']]);
                }
                // A personalised piece leaves only once its proof is approved.
                if ((($sl['printed_name'] !== null && $sl['printed_name'] !== '') || ($sl['logo_ref'] !== null && $sl['logo_ref'] !== '')) && !(int)$sl['proof_approved']) {
                    $what = ($sl['printed_name'] !== null && $sl['printed_name'] !== '') ? ' for "' . $sl['printed_name'] . '"' : ' (custom logo)';
                    throw AppException::businessRule($v['label'] . $what . ' has no approved proof.');
                }
                if ((($sl['dhobi_mark'] ?? 'none') !== 'none' || (int)($sl['dhobi_stitch'] ?? 0) === 1) && $so['student_id'] !== null) {
                    $ok = (float)Database::value("SELECT COALESCE(SUM(qty),0) FROM stitch_jobs WHERE so_line_id = ? AND status = 'checked'", [(int)$sl['id']]);
                    if ($ok + 0.0005 < (float)$sl['dispatched_qty'] + $l['qty']) {
                        throw AppException::businessRule(sprintf('%s: dhobi marking is checked on %s only — mark and check the rest first.', $v['label'], Stock::fmt(max(0.0, $ok - (float)$sl['dispatched_qty']))));
                    }
                }
                self::takeStock((int)$sl['variant_id'], $pick, $l['qty'], 'dispatch', 'dispatch', $did, (int)$sl['id'], $uid, 'To ' . $so['so_no']);
                Database::execute('UPDATE sales_order_lines SET dispatched_qty = dispatched_qty + ? WHERE id = ?', [$l['qty'], (int)$sl['id']]);
                // Shipped from elsewhere: a reservation at the fulfilment location is no longer needed beyond what is left to ship.
                $after = Database::fetch('SELECT qty, reserved_qty, dispatched_qty FROM sales_order_lines WHERE id = ?', [(int)$sl['id']]);
                $excess = round((float)$after['reserved_qty'] - max(0, (float)$after['qty'] - (float)$after['dispatched_qty']), 3);
                if ($excess > 0) {
                    Stock::reserve((int)$sl['variant_id'], $fulfil, -$excess);
                    Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty - ? WHERE id = ?', [$excess, (int)$sl['id']]);
                }
                $dlId = Database::insert('dispatch_lines', ['dispatch_id' => $did, 'so_line_id' => (int)$sl['id'], 'variant_id' => (int)$sl['variant_id'], 'qty' => $l['qty']]);
                $explicitCodes = PieceBarcodes::parseCodes($l['piece_codes'] ?? ($l['piece_code'] ?? null));
                $assigned = PieceBarcodes::dispatchForSalesOrder(
                    $request,
                    $did,
                    $dlId,
                    (int)$sl['variant_id'],
                    $pick,
                    (float)$l['qty'],
                    $explicitCodes,
                    $assignOldest
                );
                if ($explicitCodes === [] && $assigned !== []) $oldestUsed = true;
                $count++;
            }
            if (!$count) throw AppException::validation(['lines' => 'Pack at least one item']);
            $invoiceId = InvoiceService::forDispatch($did, $uid);
            SalesOrderService::refresh($soId);
            Audit::log($request, 'dispatch_packed', 'dispatches', $did, null, [
                'dispatch_no' => $no, 'so_no' => $so['so_no'], 'invoice_id' => $invoiceId, 'from' => $pick, 'barcode' => $barcode,
                'assign_oldest_pieces' => $assignOldest, 'oldest_pieces_used' => $oldestUsed,
            ]);
            $out = self::load($did);
            $out['credit_warning'] = $gate['warning'];
            return [$out, "Packed $no — invoice created" . ($out['ewb_warning'] ? ' · ' . $out['ewb_warning'] : ''), 201];
        }
    }

    /** The transport fields (SL-c), shared by ship and the later edit. Only the keys sent are returned. */
    private function readTransport(Input $in): array
    {
        $d = [];
        if ($in->has('transporter_id')) {
            $tid = $in->int('transporter_id', false, 1);
            if ($tid !== null) {
                $tr = Database::fetch('SELECT id, name, is_active FROM transporters WHERE id = ?', [$tid]);
                if (!$tr || !(int)$tr['is_active']) $in->fail('transporter_id', 'Choose an active transporter');
            }
            $d['transporter_id'] = $tid;
        }
        if ($in->has('vehicle_no')) {
            $v = $in->str('vehicle_no', false, 20, 'Vehicle number');
            $v = $v === null ? null : strtoupper(preg_replace('/[\s-]+/', '', $v));
            if ($v !== null && !preg_match('/^[A-Z0-9]{6,15}$/', $v)) { $in->fail('vehicle_no', 'A vehicle number looks like TN47AB1234'); $v = null; }
            $d['vehicle_no'] = $v;
        }
        if ($in->has('lr_no')) $d['lr_no'] = $in->str('lr_no', false, 40, 'LR number');
        if ($in->has('lr_date')) $d['lr_date'] = $in->date('lr_date', false, 'LR date');
        if ($in->has('distance_km')) $d['distance_km'] = $in->int('distance_km', false, 1, 4000, 'Distance');
        if ($in->has('ewb_no')) $d['ewb_no'] = InvoicePrintController::ewbNo($in, 'ewb_no');
        if ($in->has('ewb_date')) $d['ewb_date'] = $in->date('ewb_date', false, 'E-way bill date');
        if (($d['ewb_no'] ?? null) !== null && ($d['ewb_date'] ?? null) === null) $in->fail('ewb_date', 'Give the date of the e-way bill');
        return $d;
    }

    // POST /dispatches/{id}/ship { dispatch_date, carrier?, tracking_no?, delivery_note?, transporter_id?, vehicle_no?, lr_no?, lr_date?, distance_km?, ewb_no?, ewb_date? }
    public function ship(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $data = [
            'dispatch_date' => $in->date('dispatch_date', true, 'Dispatch date'),
            'carrier'       => $in->str('carrier', false, 80),
            'tracking_no'   => $in->str('tracking_no', false, 80),
            'delivery_note' => $in->str('delivery_note', false, 2000),
        ] + $this->readTransport($in);
        $in->done();
        $d = Database::transaction(function () use ($request, $id, $data) {
            $d = $this->lock($request, $id);
            if ($d['status'] !== 'packed') throw AppException::invalidState('Only a packed dispatch can be shipped.');
            if (!empty($data['transporter_id']) && empty($data['carrier'])) $data['carrier'] = (string)Database::value('SELECT name FROM transporters WHERE id = ?', [$data['transporter_id']]);
            Database::update('dispatches', $data + ['status' => 'in_transit'], ['id' => $id]);
            SalesOrderService::refresh((int)$d['so_id']);
            Audit::log($request, 'dispatch_shipped', 'dispatches', $id, null, $data);
            $loaded = self::load($id);
            Notify::send('dispatch_shipped', $loaded['customer_mobile'] ?? null, [
                'dispatch_no' => $loaded['dispatch_no'],
                'so_no' => $loaded['so_no'],
                'customer_name' => $loaded['customer_name'],
                'carrier' => (string)($loaded['carrier'] ?? ''),
                'lr_no' => (string)($loaded['lr_no'] ?? ''),
                'tracking' => (string)($loaded['tracking_no'] ?? ''),
            ], 'dispatch', $id, (int)$loaded['location_id']);
            return $loaded;
        });
        Response::success($d, 'Marked shipped' . ($d['ewb_warning'] ? ' — ' . $d['ewb_warning'] : ''));
    }

    // PUT /dispatches/{id}/transport { transporter_id?, carrier?, tracking_no?, delivery_note?, dispatch_date?, vehicle_no?, lr_no?, lr_date?, distance_km?, ewb_no?, ewb_date? } — editable after shipping; core carrier locked once delivered.
    public function transport(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $data = $this->readTransport($in);
        if ($in->has('carrier')) $data['carrier'] = $in->str('carrier', false, 80, 'Carrier');
        if ($in->has('tracking_no')) $data['tracking_no'] = $in->str('tracking_no', false, 80, 'Tracking number');
        if ($in->has('delivery_note')) $data['delivery_note'] = $in->str('delivery_note', false, 2000, 'Delivery note');
        if ($in->has('dispatch_date')) $data['dispatch_date'] = $in->date('dispatch_date', false, 'Dispatch date');
        $in->done();
        if (!$data) throw AppException::validation(['vehicle_no' => 'Nothing to change']);
        $d = Database::transaction(function () use ($request, $id, $data) {
            $d = $this->lock($request, $id);
            if ($d['status'] === 'cancelled') throw AppException::invalidState('This dispatch was cancelled.');
            if ($d['status'] === 'delivered') {
                foreach (['transporter_id', 'carrier', 'vehicle_no', 'dispatch_date'] as $lockedKey) {
                    if (array_key_exists($lockedKey, $data)) {
                        throw AppException::invalidState('This delivery is already recorded — only LR, e-way bill, tracking and delivery notes can be updated now.');
                    }
                }
            }
            $old = array_intersect_key($d, $data);
            if (!empty($data['transporter_id']) && empty($d['carrier']) && empty($data['carrier'])) {
                $data['carrier'] = (string)Database::value('SELECT name FROM transporters WHERE id = ?', [$data['transporter_id']]);
            }
            EditVersion::claim('dispatches', $id, EditVersion::from($request->body()), 'This dispatch');
            Database::update('dispatches', $data, ['id' => $id]);
            // The e-way bill number is also what the invoice of this dispatch carries.
            if (array_key_exists('ewb_no', $data) && $d['invoice_id']) {
                Database::update('invoices', ['ewb_no' => $data['ewb_no'], 'ewb_date' => $data['ewb_date'] ?? null], ['id' => (int)$d['invoice_id']]);
            }
            Audit::log($request, 'dispatch_transport', 'dispatches', $id, $old, $data);
            return self::load($id);
        });
        Response::success($d, 'Transport details saved' . ($d['ewb_warning'] ? ' — ' . $d['ewb_warning'] : ''));
    }

    /**
     * GET /dispatches/{id}/print-data — the delivery challan / packing list: consignor, consignee, lines with HSN, quantity and value,
     * the transporter, vehicle, LR and e-way bill. Goods leave on a challan whether or not they are invoiced yet.
     */
    public function printData(Request $request): void
    {
        $d = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$d['location_id']);
        $isReplacement = !empty($d['is_replacement']);
        $so = Database::fetch('SELECT party_id, ship_to, customer_po_ref, order_date, required_date FROM sales_orders WHERE id = ?', [(int)$d['so_id']]);
        $buyer = InvoicePrintController::buyer((int)$so['party_id'], $so['ship_to']);
        if ($d['school_name']) {
            $school = Database::fetch('SELECT address, phone, contact_person FROM schools WHERE id = ?', [(int)$d['school_id']]);
            if ($school && !$so['ship_to'] && $school['address']) $buyer['shipping_address'] = $school['address'];
        }
        $pos = $buyer['state_code'];
        $raw = Database::fetchAll(
            "SELECT dl.id, dl.qty, dl.received_qty, dl.short_qty, sl.rate, sl.discount_pct, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(dl.money_snapshot, '$.tax_rate')), sl.tax_rate) AS tax_rate, sl.price_rule_id, v.variant_sku, v.size, it.name AS item_name, it.uom, it.hsn_code, sl.printed_name
               FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id JOIN item_variants v ON v.id = dl.variant_id JOIN items it ON it.id = v.item_id
              WHERE dl.dispatch_id = ? ORDER BY dl.id", [(int)$d['id']]);
        $lines = [];
        foreach ($raw as $i => $r) {
            $included = $r['price_rule_id'] ? (bool)Database::value('SELECT tax_included FROM price_rules WHERE id = ?', [$r['price_rule_id']]) : true;
            $rate = $isReplacement ? 0.0 : (float)$r['rate'];
            $discPct = $isReplacement ? 0.0 : (float)$r['discount_pct'];
            $disc = $isReplacement ? 0.0 : round((float)$r['qty'] * $rate * $discPct / 100, 2);
            $lines[] = InvoicePrintController::priceLine((float)$r['qty'], $rate, $disc, $isReplacement ? 0.0 : (float)$r['tax_rate'], $included, $pos) + [
                'sr' => $i + 1, 'description' => $r['item_name'], 'size' => ($r['size'] ?? '') !== '' ? $r['size'] : null, 'sku' => $r['variant_sku'], 'printed_name' => $r['printed_name'],
                'hsn' => $r['hsn_code'], 'uom' => $r['uom'], 'qty' => (float)$r['qty'], 'rate' => $rate, 'discount_pct' => $discPct,
                'received_qty' => $r['received_qty'] !== null ? (float)$r['received_qty'] : null,
            ];
        }
        // Once invoiced, an order discount is shared over the lines the way the invoice did it (Pricing::shareDiscount).
        if (!$isReplacement && $d['invoice_total'] !== null && $lines) {
            $off = round(array_sum(array_column($lines, 'total')) - (float)$d['invoice_total'], 2);
            if ($off >= 0.01) {
                $lines = Pricing::shareDiscount($lines, $off);
                foreach ($lines as &$l) {
                    $s = Gst::split($l['tax'], $pos);
                    $l['cgst'] = $s['cgst'];
                    $l['sgst'] = $s['sgst'];
                    $l['igst'] = $s['igst'];
                }
                unset($l);
            }
        }
        [$t, $hsn] = InvoicePrintController::totals($lines);
        $from = Database::fetch('SELECT name, address FROM locations WHERE id = ?', [(int)$d['location_id']]);
        $total = $isReplacement ? 0.0 : (float)($d['invoice_total'] ?? $t['total']);
        Response::success([
            'dispatch' => ['id' => (int)$d['id'], 'dispatch_no' => $d['dispatch_no'], 'status' => $d['status'], 'packed_at' => $d['packed_at'], 'dispatch_date' => $d['dispatch_date'],
                'so_no' => $d['so_no'], 'customer_po_ref' => $so['customer_po_ref'], 'invoice_no' => $d['invoice_no'], 'invoice_id' => $d['invoice_id'], 'school_name' => $d['school_name'],
                'is_replacement' => $isReplacement, 'replacement_for_dispatch_id' => $d['replacement_for_dispatch_id'] ?? null, 'replacement_for_dispatch_no' => $d['replacement_for_dispatch_no'] ?? null,
                'delivery_note' => $d['delivery_note'], 'barcode_status' => $d['barcode_status'], 'packed_by_name' => $d['packed_by_name'], 'place_of_supply' => $pos, 'place_of_supply_label' => Gst::stateLabel($pos), 'intra_state' => Gst::isIntraState($pos)],
            'from' => ['name' => $from['name'], 'address' => $from['address']],
            'business' => InvoicePrintController::business(),
            'buyer' => $buyer,
            'transport' => InvoicePrintController::transport(Database::fetch('SELECT * FROM dispatches WHERE id = ?', [(int)$d['id']])),
            'lines' => $lines, 'hsn_summary' => $hsn,
            'totals' => $t + ['invoice_total' => $total, 'ewb_required' => !$isReplacement && $total > Gst::EWAY_BILL_THRESHOLD, 'ewb_threshold' => Gst::EWAY_BILL_THRESHOLD],
            'ewb_warning' => $d['ewb_warning'],
        ]);
    }

    // POST /dispatches/{id}/deliver { delivery_proof? }
    public function deliver(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $proof = $in->str('delivery_proof', false, 255);
        $in->done();
        $d = Database::transaction(function () use ($request, $id, $proof) {
            $d = $this->lock($request, $id);
            if (!in_array($d['status'], ['packed', 'in_transit'], true)) throw AppException::invalidState('This dispatch is already ' . $d['status'] . '.');
            Database::execute("UPDATE dispatches SET status = 'delivered', delivered_at = NOW(), delivery_proof = ?, dispatch_date = COALESCE(dispatch_date, CURDATE()) WHERE id = ?", [$proof, $id]);
            SalesOrderService::refresh((int)$d['so_id']);
            Audit::log($request, 'dispatch_delivered', 'dispatches', $id, null, ['proof' => $proof]);
            return self::load($id);
        });
        Response::success($d, 'Marked delivered');
    }

    /**
     * POST /dispatches/{id}/check  (Idempotency-Key required) — the school's receipt check.
     * { received_by_name, checked_by_name, lines: [{ dispatch_line_id, received_qty }], note?, barcode_status? }
     * Every line is counted once. Fewer than dispatched on any line makes the delivery "short" and the missing
     * quantity is kept per line; a delivery is "checked" only when the count is recorded with the checker's name.
     * A second check is refused. A delivery still in transit is taken as delivered by its check.
     */
    public function check(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $receivedBy = $in->str('received_by_name', true, 120, 'Received by');
        $checkedBy = $in->str('checked_by_name', true, 120, 'Checked by');
        $note = $in->str('note', false, 255);
        $barcode = $in->enum('barcode_status', ['barcoded', 'to_barcode', 'not_needed'], false, null, 'Barcode');
        $lines = [];
        foreach ($in->rows('lines', true, 300, 'line') as $i => $r) {
            $li = new Input($r);
            $lines[] = ['id' => $li->int('dispatch_line_id', true, 1), 'received' => $li->num('received_qty', true, 0, 99999999, 'Received quantity')];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'dispatches.check', function () use ($request, $id, $receivedBy, $checkedBy, $note, $barcode, $lines) {
            $d = $this->lock($request, $id);
            if ($d['status'] === 'cancelled') throw AppException::invalidState('This dispatch was cancelled.');
            if ($d['check_status'] !== 'not_checked') throw AppException::invalidState('This delivery was already checked (' . $d['check_status'] . ') — it cannot be counted again.');
            $dls = [];
            foreach (Database::fetchAll('SELECT * FROM dispatch_lines WHERE dispatch_id = ? FOR UPDATE', [$id]) as $dl) $dls[(int)$dl['id']] = $dl;
            $seen = [];
            $short = 0.0;
            foreach ($lines as $l) {
                $dl = $dls[$l['id']] ?? null;
                if (!$dl) throw AppException::validation(['lines' => 'A counted line is not on this delivery']);
                if (isset($seen[$l['id']])) throw AppException::validation(['lines' => 'A line is counted twice']);
                $seen[$l['id']] = true;
                $v = Stock::variant((int)$dl['variant_id']);
                Stock::assertWholeUnits($v, $l['received']);
                if ($l['received'] > (float)$dl['qty'] + 0.0005) {
                    throw AppException::businessRule($v['label'] . ': ' . Stock::fmt($l['received']) . ' received but only ' . Stock::fmt((float)$dl['qty']) . ' were dispatched. Check the count, or the dispatch.');
                }
                $gap = round((float)$dl['qty'] - $l['received'], 3);
                Database::execute('UPDATE dispatch_lines SET received_qty = ?, short_qty = ? WHERE id = ?', [$l['received'], max(0, $gap), $l['id']]);
                $short += max(0, $gap);
            }
            if (count($seen) !== count($dls)) throw AppException::validation(['lines' => 'Count every line of the delivery — ' . (count($dls) - count($seen)) . ' not counted']);
            $status = $short > 0.0005 ? 'short' : 'checked';
            Database::execute(
                "UPDATE dispatches SET check_status = ?, received_by_name = ?, checked_by_name = ?, checked_at = NOW(), check_note = ?, barcode_status = COALESCE(?, barcode_status),
                        status = 'delivered', delivered_at = COALESCE(delivered_at, NOW()), dispatch_date = COALESCE(dispatch_date, CURDATE()) WHERE id = ?",
                [$status, $receivedBy, $checkedBy, $note, $barcode, $id]
            );
            if ($d['status'] !== 'delivered') SalesOrderService::refresh((int)$d['so_id']);
            Audit::log($request, 'dispatch_checked', 'dispatches', $id, null, ['check_status' => $status, 'received_by' => $receivedBy, 'checked_by' => $checkedBy, 'short' => $short]);
            // The school's own confirmation of what it counted (ST-03 Messages), to the school's phone.
            $sch = Database::fetch('SELECT sc.name, sc.phone FROM dispatches d LEFT JOIN schools sc ON sc.id = d.school_id WHERE d.id = ?', [$id]);
            if ($sch && $sch['name']) {
                $recv = (float)Database::value('SELECT COALESCE(SUM(COALESCE(received_qty, qty)),0) FROM dispatch_lines WHERE dispatch_id = ?', [$id]);
                Notify::send('delivery_checked', $sch['phone'], ['school' => $sch['name'], 'dispatch_no' => (string)$d['dispatch_no'], 'received' => Stock::fmt($recv),
                    'short' => Stock::fmt($short), 'checked_by' => (string)$checkedBy], 'dispatch', $id, (int)$d['location_id']);
            }
            return [self::load($id), $status === 'short' ? 'Counted — ' . Stock::fmt($short) . ' short' : 'Counted — everything received'];
        }, true);
    }

    /**
     * POST /dispatches/{id}/cancel  (Idempotency-Key required) — D-18 reversal policy:
     *   packed: immediate reasoned reversal (stock + pieces + reservations + invoice/advances)
     *   in_transit: requires custody_proof + second-person approval (`dispatch_reversal`)
     *   delivered / checked / returned / credited: refused 409 -> use Sales Return / Notes
     */
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $custodyProof = $in->str('custody_proof', false, 255, 'Custody proof');
        $in->done();
        Idempotency::run($request, 'dispatches.cancel', function () use ($request, $id, $reason, $custodyProof) {
            $d = $this->lock($request, $id);
            if ($d['status'] === 'cancelled') throw AppException::invalidState('This dispatch is already cancelled.');
            self::assertReversible($d);
            if ($d['status'] === 'packed') {
                $out = self::reverseDispatchCore($request, $id, $reason, $custodyProof);
                return [$out, "Dispatch {$d['dispatch_no']} cancelled — stock and invoice reversed", 200];
            }
            if ($custodyProof === null || trim($custodyProof) === '') {
                throw AppException::validation(['custody_proof' => 'Confirm or attach custody proof before reversing an in-transit dispatch']);
            }
            $amount = $d['invoice_id']
                ? (float)(Database::value('SELECT total FROM invoices WHERE id = ?', [(int)$d['invoice_id']]) ?? 0)
                : 0.0;
            $aid = Approvals::request(
                $request,
                'dispatch_reversal',
                'dispatch',
                $id,
                $amount,
                $reason,
                ['dispatch_no' => $d['dispatch_no'], 'custody_proof' => $custodyProof, 'reason' => $reason],
                (int)$d['location_id']
            );
            Database::update('dispatches', [
                'cancel_approval_id' => $aid,
                'cancel_reason' => $reason,
                'cancel_custody_proof' => $custodyProof,
            ], ['id' => $id]);
            $out = self::load($id);
            $out['approval_id'] = $aid;
            return [$out, "Reversal of {$d['dispatch_no']} sent for second-person approval", 202];
        }, true);
    }

    public static function onReversalApproved(Request $request, array $approval): void
    {
        $id = (int)$approval['ref_id'];
        $p = $approval['payload'] ?: [];
        $reason = trim((string)($p['reason'] ?? $approval['reason'] ?? 'Approved in-transit reversal'));
        $proof = isset($p['custody_proof']) ? (string)$p['custody_proof'] : null;
        self::reverseDispatchCore($request, $id, $reason, $proof, (int)$approval['id']);
    }

    public static function onReversalRejected(Request $request, array $approval): void
    {
        $id = (int)$approval['ref_id'];
        $d = Database::fetch('SELECT id, cancel_approval_id FROM dispatches WHERE id = ? FOR UPDATE', [$id]);
        if ($d && (int)$d['cancel_approval_id'] === (int)$approval['id']) {
            Database::execute(
                'UPDATE dispatches SET cancel_approval_id = NULL, cancel_reason = NULL, cancel_custody_proof = NULL WHERE id = ?',
                [$id]
            );
        }
    }

    private static function assertReversible(array $d): void
    {
        $id = (int)$d['id'];
        if ($d['status'] === 'delivered' || $d['check_status'] !== 'not_checked') {
            throw AppException::conflict('This delivery is already ' . ($d['check_status'] !== 'not_checked' ? $d['check_status'] : 'delivered') . ' — use a Sales Return instead of reversing the dispatch.');
        }
        if (Database::value("SELECT 1 FROM sales_returns WHERE source_type = 'dispatch' AND source_id = ? LIMIT 1", [$id])) {
            throw AppException::conflict('A sales return already exists for this dispatch, so it cannot be cancelled.');
        }
        if (Database::value("SELECT 1 FROM dispatches WHERE replacement_for_dispatch_id = ? AND status <> 'cancelled' LIMIT 1", [$id])) {
            throw AppException::conflict('A shortage replacement dispatch is linked to this dispatch, so it cannot be cancelled.');
        }
        if ($d['invoice_id'] && Database::value("SELECT 1 FROM invoices WHERE doc_type = 'credit_note' AND ref_invoice_id = ? AND status <> 'cancelled' LIMIT 1", [(int)$d['invoice_id']])) {
            throw AppException::conflict('A credit note already exists against this dispatch invoice.');
        }
    }

    private static function reverseDispatchCore(Request $request, int $id, string $reason, ?string $custodyProof = null, ?int $approvalId = null): array
    {
        $d = Database::fetch('SELECT * FROM dispatches WHERE id = ? FOR UPDATE', [$id]);
        if (!$d) throw AppException::notFound('Dispatch');
        Scope::assert($request, (int)$d['location_id']);
        if ($d['status'] === 'cancelled') throw AppException::invalidState('This dispatch is already cancelled.');
        self::assertReversible($d);

        $uid = (int)$request->user['user_id'];
        $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [(int)$d['so_id']]);

        // 1. Restore sold unique piece barcodes to in_stock.
        PieceBarcodes::reverseForDispatchCancel($request, $id, $reason);

        // 2. Restore exact stock movements recorded by this dispatch (including cut-kit fabric deductions).
        $movedLots = Database::fetchAll(
            "SELECT variant_id, location_id, lot_no, SUM(-qty) AS taken
               FROM stock_movements
              WHERE source_type = 'dispatch' AND source_id = ? AND movement_type = 'dispatch' AND bucket = 'on_hand' AND qty < 0
              GROUP BY variant_id, location_id, lot_no FOR UPDATE",
            [$id]
        );
        foreach ($movedLots as $m) {
            $taken = round((float)$m['taken'], 3);
            if ($taken > 0) {
                Stock::move((int)$m['variant_id'], (int)$m['location_id'], (string)$m['lot_no'], $taken, 'dispatch', 'dispatch', $id, null, $uid, 'on_hand', 'Dispatch cancelled: ' . $reason);
            }
        }

        // 3. Rewind sales order line quantities/reservations OR roll back replaced shortage lines.
        $dLines = Database::fetchAll(
            "SELECT dl.*, sl.variant_id AS so_variant_id, sl.qty AS so_qty, sl.dispatched_qty AS so_dispatched, sl.reserved_qty AS so_reserved,
                    sl.rate AS so_rate, sl.discount_pct AS so_discount_pct, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(dl.money_snapshot, '$.tax_rate')), sl.tax_rate) AS so_tax_rate
               FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id
              WHERE dl.dispatch_id = ? ORDER BY dl.id FOR UPDATE",
            [$id]
        );
        $touchedOrigDispatches = [];
        if ((int)$d['is_replacement'] === 1) {
            foreach ($dLines as $dl) {
                $origDlId = $dl['replacement_for_dispatch_line_id'] !== null ? (int)$dl['replacement_for_dispatch_line_id'] : 0;
                if ($origDlId > 0) {
                    $origDl = Database::fetch('SELECT id, dispatch_id, shortage_resolved_qty, shortage_replacement_dispatch_id FROM dispatch_lines WHERE id = ? FOR UPDATE', [$origDlId]);
                    if ($origDl) {
                        $afterResolved = max(0.0, round((float)$origDl['shortage_resolved_qty'] - (float)$dl['qty'], 3));
                        Database::execute(
                            'UPDATE dispatch_lines
                                SET shortage_resolved_qty = ?,
                                    shortage_action = IF(? <= 0.0005, NULL, shortage_action),
                                    shortage_replacement_dispatch_id = IF(shortage_replacement_dispatch_id = ?, NULL, shortage_replacement_dispatch_id)
                              WHERE id = ?',
                            [$afterResolved, $afterResolved, $id, $origDlId]
                        );
                        $touchedOrigDispatches[(int)$origDl['dispatch_id']] = true;
                    }
                }
            }
            foreach (array_keys($touchedOrigDispatches) as $origDid) {
                $stillOpen = (int)Database::value(
                    'SELECT COUNT(*) FROM dispatch_lines WHERE dispatch_id = ? AND short_qty > 0 AND shortage_resolved_qty + 0.0005 < short_qty',
                    [$origDid]
                );
                if ($stillOpen > 0) {
                    Database::execute("UPDATE dispatches SET check_status = 'short' WHERE id = ? AND check_status = 'resolved'", [$origDid]);
                }
            }
        } else {
            $fulfil = (int)$so['fulfil_location_id'];
            foreach ($dLines as $dl) {
                $solId = (int)$dl['so_line_id'];
                $newDisp = max(0.0, round((float)$dl['so_dispatched'] - (float)$dl['qty'], 3));
                Database::execute('UPDATE sales_order_lines SET dispatched_qty = ? WHERE id = ?', [$newDisp, $solId]);
                $v = Stock::variant((int)$dl['variant_id']);
                if ((int)$v['stock_tracked']) {
                    $needRes = max(0.0, round((float)$dl['so_qty'] - $newDisp - (float)$dl['so_reserved'], 3));
                    $free = max(0.0, Stock::available((int)$dl['variant_id'], $fulfil));
                    $putRes = min((float)$dl['qty'], $needRes, $free);
                    if ($v['uom'] !== 'm') $putRes = floor($putRes);
                    if ($putRes > 0) {
                        Stock::reserve((int)$dl['variant_id'], $fulfil, $putRes);
                        Database::execute('UPDATE sales_order_lines SET reserved_qty = reserved_qty + ? WHERE id = ?', [$putRes, $solId]);
                    }
                }
            }
        }

        // 4. Financial reversal of dispatch invoice (cancel if cleanly reversible; else linked GST credit note).
        $reversalCnId = null;
        if ($d['invoice_id']) {
            $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$d['invoice_id']]);
            if ($inv && $inv['status'] !== 'cancelled') {
                $hasIrn = $inv['irn'] !== null && $inv['irn'] !== '';
                $hasSettlement = (bool)Database::value("SELECT 1 FROM doc_settlements WHERE doc_type = 'invoice' AND doc_id = ? AND status = 'active' LIMIT 1", [(int)$inv['id']]);
                $allocs = Database::fetchAll(
                    "SELECT a.id AS alloc_id, a.payment_id, a.amount AS alloc_amount, p.payment_no, p.amount AS pay_amount, p.method, p.reference, p.location_id
                       FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                      WHERE a.doc_type = 'invoice' AND a.doc_id = ? AND p.status = 'posted' FOR UPDATE",
                    [(int)$inv['id']]
                );
                $hasExternalPay = false;
                foreach ($allocs as $a) {
                    $ref = (string)($a['reference'] ?? '');
                    $isOrderAlloc = str_starts_with($ref, 'ORD:') || str_starts_with($ref, 'ADV:');
                    $isStudentAdv = $a['method'] === 'advance' && preg_match('/^STU:(\d+)$/', $ref) === 1;
                    if (!$isOrderAlloc && !$isStudentAdv) {
                        $hasExternalPay = true;
                        break;
                    }
                }
                if (!$hasIrn && !$hasSettlement && !$hasExternalPay) {
                    foreach ($allocs as $a) {
                        $ref = (string)($a['reference'] ?? '');
                        if (str_starts_with($ref, 'ORD:') || str_starts_with($ref, 'ADV:')) {
                            Database::execute('DELETE FROM payment_allocations WHERE id = ?', [(int)$a['alloc_id']]);
                        } elseif ($a['method'] === 'advance' && preg_match('/^STU:(\d+)$/', $ref, $m)) {
                            $otherAllocs = (int)Database::value(
                                'SELECT COUNT(*) FROM payment_allocations WHERE payment_id = ? AND NOT (doc_type = \'invoice\' AND doc_id = ?)',
                                [(int)$a['payment_id'], (int)$inv['id']]
                            );
                            if ($otherAllocs === 0) {
                                Database::execute("UPDATE payments SET status = 'void', void_reason = ? WHERE id = ?", [mb_substr('Dispatch ' . $d['dispatch_no'] . ' cancelled: ' . $reason, 0, 255), (int)$a['payment_id']]);
                                $sid = (int)$m[1];
                                AdvanceController::lockStudent($sid);
                                AdvanceController::entry($request, $sid, 'deposit', (float)$a['pay_amount'], 'adjustment', $a['payment_no'], (int)$d['location_id'], [
                                    'note' => 'Back on the advance: dispatch ' . $d['dispatch_no'] . ' cancelled — ' . $reason,
                                ]);
                                Audit::log($request, 'payment_voided', 'payments', (int)$a['payment_id'], ['amount' => $a['pay_amount']], ['reason' => $reason]);
                            } else {
                                Database::execute('DELETE FROM payment_allocations WHERE id = ?', [(int)$a['alloc_id']]);
                            }
                        }
                    }
                    Database::execute("UPDATE invoices SET status = 'cancelled', paid = 0, cancel_reason = ? WHERE id = ?", [mb_substr($reason, 0, 255), (int)$inv['id']]);
                } else {
                    $rates = array_unique(array_map(fn($x) => (float)$x['so_tax_rate'], $dLines));
                    $singleRate = count($rates) === 1 ? $rates[0] : null;
                    $reversalCnId = self::createLinkedCreditNote(
                        $request,
                        $inv,
                        (int)$d['so_id'],
                        (int)$d['location_id'],
                        round((float)$inv['taxable'], 2),
                        round((float)$inv['tax_amount'], 2),
                        round((float)$inv['total'], 2),
                        $singleRate,
                        'dispatch_reversal',
                        'Reversal of ' . $d['dispatch_no'] . ': ' . $reason,
                        $uid
                    );
                }
            }
        }

        // 5. Mark dispatch cancelled and refresh Sales Order status.
        Database::execute(
            "UPDATE dispatches
                SET status = 'cancelled',
                    cancelled_at = NOW(),
                    cancelled_by = ?,
                    cancel_reason = ?,
                    cancel_custody_proof = COALESCE(?, cancel_custody_proof),
                    cancel_approval_id = COALESCE(?, cancel_approval_id)
              WHERE id = ?",
            [$uid, $reason, $custodyProof, $approvalId, $id]
        );
        SalesOrderService::refresh((int)$d['so_id']);
        Audit::log($request, 'dispatch_cancelled', 'dispatches', $id, ['status' => $d['status']], [
            'reason' => $reason,
            'custody_proof' => $custodyProof,
            'approval_id' => $approvalId,
            'credit_note_id' => $reversalCnId,
        ]);
        return self::load($id);
    }

    private static function nextManualCreditSourceId(): int
    {
        for ($i = 0; $i < 5; $i++) {
            $sid = Database::insert('manual_note_identities', ['id' => null]);
            if (!Database::value("SELECT 1 FROM invoices WHERE source_type = 'manual' AND source_id = ? AND doc_type = 'credit_note'", [$sid])) {
                return $sid;
            }
            $max = (int)Database::value("SELECT COALESCE(MAX(source_id), 0) FROM invoices WHERE source_type = 'manual' AND source_id < 4000000000");
            if ($max >= $sid) {
                Database::execute('INSERT IGNORE INTO manual_note_identities (id) VALUES (?)', [$max]);
            }
        }
        throw new AppException('Could not allocate an internal manual note ID', 500, 'server_error');
    }

    private static function createLinkedCreditNote(
        Request $request,
        array $inv,
        int $soId,
        int $locationId,
        float $taxable,
        float $taxAmount,
        float $total,
        ?float $taxRate,
        string $reasonCode,
        string $remarks,
        int $uid
    ): int {
        $total = round($total, 2);
        $taxable = round($taxable, 2);
        $taxAmount = round($total - $taxable, 2);
        $headroom = round((float)$inv['total'] - NoteController::creditedAgainstInvoice($inv), 2);
        if ($total > $headroom + 0.004) {
            throw AppException::businessRule('The credit note would exceed what remains uncredited on ' . $inv['invoice_no'] . '.');
        }
        $pos = $inv['place_of_supply'] ?? InvoicePrintController::buyer($inv['party_id'] !== null ? (int)$inv['party_id'] : null)['state_code'];
        $sid = self::nextManualCreditSourceId();
        $cnId = Database::insert('invoices', [
            'invoice_no' => Sequence::next('credit_note'),
            'doc_type' => 'credit_note',
            'party_id' => $inv['party_id'],
            'source_type' => 'manual',
            'source_id' => $sid,
            'so_id' => $soId,
            'location_id' => $locationId,
            'invoice_date' => date('Y-m-d'),
            'taxable' => $taxable,
            'tax_amount' => $taxAmount,
            'total' => $total,
            'paid' => 0,
            'status' => 'unpaid',
            'created_by' => $uid,
            'ref_invoice_id' => (int)$inv['id'],
            'note_reason' => mb_substr($reasonCode, 0, 30),
            'tax_rate' => $taxRate,
            'place_of_supply' => $pos,
            'remarks' => mb_substr($remarks, 0, 255),
        ]);
        $due = round((float)$inv['total'] - (float)$inv['paid'], 2);
        $apply = round(min($total, max(0.0, $due)), 2);
        if ($apply > 0.004) {
            Database::insert('doc_settlements', [
                'doc_type' => 'invoice',
                'doc_id' => (int)$inv['id'],
                'source_type' => 'credit_note',
                'source_id' => $cnId,
                'amount' => $apply,
                'settlement_date' => date('Y-m-d'),
                'note' => mb_substr($remarks, 0, 200),
                'created_by' => $uid,
            ]);
            InvoiceService::refreshPaid('invoice', (int)$inv['id']);
            NoteController::refreshNote($cnId);
        }
        return $cnId;
    }

    /**
     * POST /dispatches/{id}/resolve-shortage  (Idempotency-Key required) — D-17 per-line shortage resolution:
     *   credit_note: linked GST credit note against the dispatch invoice (no repeat crediting)
     *   replace: no-charge replacement dispatch (is_replacement = 1, invoice_id = NULL)
     */
    public function resolveShortage(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255, 'Note');
        $repLocIn = $in->int('location_id', false, 1);
        $assignOldest = $in->bool('assign_oldest_pieces') || $in->bool('bulk_assign');
        $rows = $in->rows('lines', true, 300, 'line');
        $reqLines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $reqLines[] = [
                'dispatch_line_id' => $li->int('dispatch_line_id', true, 1),
                'action' => $li->enum('action', ['credit_note', 'replace'], true, null, 'Action'),
                'qty' => $li->num('qty', false, 0.001, 99999999, 'Quantity'),
                'piece_codes' => PieceBarcodes::parseCodes($li->raw('piece_codes') ?? $li->raw('piece_code')),
                'note' => $li->str('note', false, 255),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();

        Idempotency::run($request, 'dispatches.resolve_shortage', function () use ($request, $id, $note, $repLocIn, $assignOldest, $reqLines) {
            $d = $this->lock($request, $id);
            if ($d['status'] === 'cancelled') throw AppException::conflict('This dispatch was cancelled.');
            if ($d['check_status'] === 'resolved') throw AppException::conflict('All shortages on this delivery are already resolved.');
            if ($d['check_status'] !== 'short') throw AppException::invalidState('Only a short delivery can resolve shortages.');

            $so = Database::fetch('SELECT * FROM sales_orders WHERE id = ? FOR UPDATE', [(int)$d['so_id']]);
            $dlRows = Database::fetchAll(
                'SELECT dl.*, sl.rate, sl.discount_pct, sl.tax_rate, sl.price_rule_id, sl.printed_name, sl.logo_ref, sl.proof_approved,
                        i.dhobi_mark, i.dhobi_stitch
                   FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id
                   JOIN item_variants v ON v.id = dl.variant_id JOIN items i ON i.id = v.item_id
                  WHERE dl.dispatch_id = ? ORDER BY dl.id FOR UPDATE',
                [$id]
            );
            $dls = [];
            foreach ($dlRows as $dl) $dls[(int)$dl['id']] = $dl;

            $uid = (int)$request->user['user_id'];
            $creditItems = [];
            $replaceItems = [];
            $seen = [];
            foreach ($reqLines as $rl) {
                $dlId = $rl['dispatch_line_id'];
                if (isset($seen[$dlId])) throw AppException::validation(['lines' => 'A dispatch line is listed twice']);
                $seen[$dlId] = true;
                $dl = $dls[$dlId] ?? null;
                if (!$dl) throw AppException::validation(['lines' => 'A line does not belong to this dispatch']);
                if ((float)$dl['short_qty'] <= 0.0005) throw AppException::validation(['lines' => 'This line has no short quantity']);
                $remaining = round((float)$dl['short_qty'] - (float)$dl['shortage_resolved_qty'], 3);
                if ($remaining <= 0.0005) throw AppException::conflict('This shortage line is already resolved.');
                $take = $rl['qty'] ?? $remaining;
                $v = Stock::variant((int)$dl['variant_id']);
                Stock::assertWholeUnits($v, $take);
                if ($take > $remaining + 0.0005) {
                    throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt($remaining) . ' short remains unresolved.');
                }
                if ($rl['action'] === 'credit_note') {
                    $creditItems[] = ['dl' => $dl, 'v' => $v, 'qty' => $take, 'note' => $rl['note'] ?? $note];
                } else {
                    $replaceItems[] = ['dl' => $dl, 'v' => $v, 'qty' => $take, 'piece_codes' => $rl['piece_codes'], 'note' => $rl['note'] ?? $note];
                }
            }

            $cnId = null;
            if ($creditItems !== []) {
                if (!$d['invoice_id']) throw AppException::invalidState('This dispatch has no invoice to credit against.');
                $inv = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$d['invoice_id']]);
                if (!$inv || $inv['status'] === 'cancelled') throw AppException::invalidState('The dispatch invoice is cancelled.');
                $fallbackMoney = InvoiceService::returnSourceLines('dispatch', $d);
                $cnTaxable = 0.0;
                $cnTax = 0.0;
                $cnTotal = 0.0;
                $rates = [];
                foreach ($creditItems as $ci) {
                    $dl = $ci['dl'];
                    $snap = $dl['money_snapshot']
                        ? json_decode((string)$dl['money_snapshot'], true, flags: JSON_THROW_ON_ERROR)
                        : ($fallbackMoney[(int)$dl['id']] ?? null);
                    if (!$snap) throw AppException::invalidState('Could not determine invoice pricing for shortage credit note.');
                    $returnedQty = (float)Database::value(
                        "SELECT COALESCE(SUM(x.qty),0) FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id
                          WHERE r.source_type = 'dispatch' AND r.source_id = ? AND x.source_line_id = ?",
                        [$id, (int)$dl['id']]
                    );
                    $alreadyCreditedQty = $returnedQty + ($dl['shortage_action'] === 'credit_note' ? (float)$dl['shortage_resolved_qty'] : 0.0);
                    $slice = InvoiceService::slice($snap, (float)$dl['qty'], $alreadyCreditedQty, (float)$ci['qty']);
                    $cnTaxable = round($cnTaxable + $slice['taxable'], 2);
                    $cnTax = round($cnTax + $slice['tax'], 2);
                    $cnTotal = round($cnTotal + $slice['total'], 2);
                    $rates[] = (float)$slice['tax_rate'];
                }
                $rates = array_unique($rates);
                $cnId = self::createLinkedCreditNote(
                    $request,
                    $inv,
                    (int)$d['so_id'],
                    (int)$d['location_id'],
                    $cnTaxable,
                    $cnTax,
                    $cnTotal,
                    count($rates) === 1 ? $rates[0] : null,
                    'shortage',
                    'School shortage on ' . $d['dispatch_no'] . ($note ? ': ' . $note : ''),
                    $uid
                );
                foreach ($creditItems as $ci) {
                    Database::execute(
                        "UPDATE dispatch_lines
                            SET shortage_action = 'credit_note',
                                shortage_resolved_qty = shortage_resolved_qty + ?,
                                shortage_credit_note_id = ?,
                                shortage_resolved_by = ?,
                                shortage_resolved_at = NOW(),
                                shortage_note = COALESCE(?, shortage_note)
                          WHERE id = ?",
                        [$ci['qty'], $cnId, $uid, $ci['note'], (int)$ci['dl']['id']]
                    );
                }
            }

            $repDid = null;
            if ($replaceItems !== []) {
                $repLoc = $repLocIn ?? (int)$d['location_id'];
                Scope::assert($request, $repLoc, 'the pick location');
                if (!(int)Stock::location($repLoc)['tracks_stock']) {
                    throw AppException::validation(['location_id' => Stock::location($repLoc)['name'] . ' does not hold stock — choose where the replacement ships from.']);
                }
                $repNo = Sequence::next('dispatch');
                $repDid = Database::insert('dispatches', [
                    'dispatch_no' => $repNo,
                    'so_id' => (int)$d['so_id'],
                    'school_id' => $d['school_id'] !== null ? (int)$d['school_id'] : null,
                    'location_id' => $repLoc,
                    'status' => 'packed',
                    'barcode_status' => $d['barcode_status'],
                    'packed_by' => $uid,
                    'packed_at' => date('Y-m-d H:i:s'),
                    'is_replacement' => 1,
                    'replacement_for_dispatch_id' => $id,
                    'delivery_note' => 'No-charge shortage replacement for ' . $d['dispatch_no'],
                ]);
                foreach ($replaceItems as $ri) {
                    $dl = $ri['dl'];
                    $v = $ri['v'];
                    $vid = (int)$dl['variant_id'];
                    if ((int)$v['stock_tracked']) {
                        Database::fetchAll('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? FOR UPDATE', [$vid, $repLoc]);
                        $free = Stock::available($vid, $repLoc);
                        if ($ri['qty'] > $free + 0.0005) {
                            throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt(max(0.0, $free)) . ' is free to pack as a replacement.');
                        }
                    }
                    self::takeStock($vid, $repLoc, (float)$ri['qty'], 'dispatch', 'dispatch', $repDid, (int)$dl['so_line_id'], $uid, 'Shortage replacement for ' . $d['dispatch_no']);
                    $repDlId = Database::insert('dispatch_lines', [
                        'dispatch_id' => $repDid,
                        'so_line_id' => (int)$dl['so_line_id'],
                        'variant_id' => $vid,
                        'qty' => $ri['qty'],
                        'replacement_for_dispatch_line_id' => (int)$dl['id'],
                    ]);
                    PieceBarcodes::dispatchForSalesOrder(
                        $request,
                        $repDid,
                        $repDlId,
                        $vid,
                        $repLoc,
                        (float)$ri['qty'],
                        $ri['piece_codes'],
                        $assignOldest
                    );
                    Database::execute(
                        "UPDATE dispatch_lines
                            SET shortage_action = 'replace',
                                shortage_resolved_qty = shortage_resolved_qty + ?,
                                shortage_replacement_dispatch_id = ?,
                                shortage_resolved_by = ?,
                                shortage_resolved_at = NOW(),
                                shortage_note = COALESCE(?, shortage_note)
                          WHERE id = ?",
                        [$ri['qty'], $repDid, $uid, $ri['note'], (int)$dl['id']]
                    );
                }
                SalesOrderService::refresh((int)$d['so_id']);
            }

            $openShortLines = (int)Database::value(
                'SELECT COUNT(*) FROM dispatch_lines WHERE dispatch_id = ? AND short_qty > 0 AND shortage_resolved_qty + 0.0005 < short_qty',
                [$id]
            );
            if ($openShortLines === 0) {
                Database::execute("UPDATE dispatches SET check_status = 'resolved' WHERE id = ?", [$id]);
            }
            Audit::log($request, 'dispatch_shortage_resolved', 'dispatches', $id, null, [
                'credit_note_id' => $cnId,
                'replacement_dispatch_id' => $repDid,
                'resolved_all' => $openShortLines === 0,
            ]);
            return [[
                'dispatch' => self::load($id),
                'credit_note_id' => $cnId,
                'replacement_dispatch' => $repDid ? self::load($repDid) : null,
            ], $openShortLines === 0 ? 'Shortage resolved' : 'Shortage partially resolved', 200];
        }, true);
    }

    // GET /sales-returns?search=&status=
    public function returns(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (r.return_no LIKE ? OR p.name LIKE ?)'; array_push($params, "%$search%", "%$search%"); }
        if ($st = (string)$request->query('status', '')) { $where .= ' AND r.status = ?'; $params[] = $st; }
        if ($party = (int)$request->query('party_id', 0)) { $where .= ' AND r.party_id = ?'; $params[] = $party; }
        $where .= Scope::sql($request->user, 'r.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "r.*, p.name AS customer_name, l.name AS location_name, cn.invoice_no AS credit_note_no,
             IF(r.source_type = 'dispatch', (SELECT dispatch_no FROM dispatches WHERE id = r.source_id), (SELECT bill_no FROM pos_bills WHERE id = r.source_id)) AS source_no,
             (SELECT SUM(qty) FROM sales_return_lines WHERE return_id = r.id) AS qty,
             (SELECT SUM(restocked_qty) FROM sales_return_lines WHERE return_id = r.id) AS restocked_qty,
             (SELECT SUM(written_off_qty) FROM sales_return_lines WHERE return_id = r.id) AS written_off_qty",
            'FROM sales_returns r LEFT JOIN parties p ON p.id = r.party_id JOIN locations l ON l.id = r.location_id LEFT JOIN invoices cn ON cn.id = r.credit_note_id' . $where,
            $params, ['date' => 'r.return_date', 'created' => 'r.created_at', 'no' => 'r.return_no', 'customer' => 'p.name'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['refund_amount', 'qty', 'restocked_qty', 'written_off_qty'], [], ['source_id', 'so_id', 'party_id', 'location_id', 'credit_note_id']), $pg, 200, ['summary' => ['counts' => $this->counts($request)]]);
    }

    // GET /sales-returns/{id}
    public function showReturn(Request $request): void
    {
        $r = self::loadReturn((int)$request->param('id'));
        Scope::assert($request, (int)$r['location_id']);
        Response::success($r);
    }

    public static function loadReturn(int $id): array
    {
        $r = Database::fetch(
            "SELECT r.*, p.name AS customer_name, p.mobile AS customer_mobile, l.name AS location_name, u.name AS created_by_name,
                    so.so_no, cn.invoice_no AS credit_note_no, cn.total AS credit_note_total, cn.paid AS credit_note_paid,
                    IF(r.source_type = 'dispatch', (SELECT dispatch_no FROM dispatches WHERE id = r.source_id), (SELECT bill_no FROM pos_bills WHERE id = r.source_id)) AS source_no
               FROM sales_returns r
               LEFT JOIN parties p ON p.id = r.party_id
               JOIN locations l ON l.id = r.location_id
               LEFT JOIN users u ON u.user_id = r.created_by
               LEFT JOIN sales_orders so ON so.id = r.so_id
               LEFT JOIN invoices cn ON cn.id = r.credit_note_id
              WHERE r.id = ?",
            [$id]
        );
        if (!$r) throw AppException::notFound('Sales return');
        $r = Cast::row($r, ['refund_amount', 'credit_note_total', 'credit_note_paid'], [], ['source_id', 'so_id', 'party_id', 'location_id', 'credit_note_id', 'created_by']);
        $voucher = $r['source_type'] === 'pos_bill' ? Database::fetch(
            'SELECT id, code, amount, status FROM credit_vouchers WHERE source_return_id = ? ORDER BY id LIMIT 1', [$id]
        ) : null;
        $r['voucher'] = $voucher ? Cast::row($voucher, ['amount'], [], ['id']) : null;
        $r['lines'] = Cast::rows(Database::fetchAll(
            'SELECT x.*, GREATEST(x.qty - x.restocked_qty - x.written_off_qty, 0) AS pending_qty,
                    v.variant_sku, v.size, i.name AS item_name, i.uom
               FROM sales_return_lines x
               JOIN item_variants v ON v.id = x.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE x.return_id = ? ORDER BY x.id',
            [$id]
        ), ['qty', 'rate', 'restocked_qty', 'written_off_qty', 'pending_qty'], [], ['source_line_id', 'variant_id', 'piece_barcode_id']);
        $byLine = [];
        foreach (Database::fetchAll('SELECT id, sales_return_line_id, code, status FROM piece_barcodes WHERE sales_return_id = ? ORDER BY id', [$id]) as $pb) {
            $byLine[(int)$pb['sales_return_line_id']][] = ['id' => (int)$pb['id'], 'code' => $pb['code'], 'status' => $pb['status']];
        }
        foreach ($r['lines'] as &$rl) {
            $rl['pieces'] = $byLine[(int)$rl['id']] ?? [];
        }
        unset($rl);
        return $r;
    }

    /**
     * POST /sales-returns  (Idempotency-Key required)
     * { source_type: dispatch|pos_bill, source_id, location_id, return_date, reason, condition, refund_type, notes?,
     *   allowed_by?, barcode_present?, lines: [{ source_line_id, qty }] }
     * source_line_id is a dispatch_lines.id or pos_bill_lines.id.
     */
    public function createReturn(Request $request): void
    {
        $in = new Input($request->body());
        $type = $in->enum('source_type', ['dispatch', 'pos_bill'], true, null, 'Linked sale');
        $sid = $in->int('source_id', true, 1, PHP_INT_MAX, 'Linked invoice / bill');
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Return location');
        $date = $in->date('return_date', false) ?? date('Y-m-d');
        $reason = $in->str('reason', true, 60, 'Reason');
        $cond = $in->enum('condition', ['resellable', 'damaged', 'to_check'], false, 'to_check');
        $refund = $in->enum('refund_type', ['refund', 'exchange', 'credit_note', 'none', 'voucher'], false, $type === 'pos_bill' ? 'refund' : 'credit_note');
        $payBy = $in->enum('refund_method', ['cash', 'upi'], false, 'cash', 'Paid back by');
        $payRef = $in->str('refund_reference', false, 80, 'UPI reference');
        $notes = $in->str('notes', false, 2000);
        $allowedBy = $in->str('allowed_by', false, 120, 'Allowed by');
        $barcode = $in->raw('barcode_present');
        $rows = $in->rows('lines', true, 200, 'return line');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'line_id' => $li->int('source_line_id', true, 1),
                'qty' => $li->num('qty', false, 0) ?? 0.0,
                'piece_codes' => $li->raw('piece_codes') ?? $li->raw('piece_code'),
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Permission::assert($request, $type === 'pos_bill' ? 'pos.return' : 'sales.return');
        if ($type === 'pos_bill') throw AppException::validation(['source_type' => 'Take a counter bill back at the counter (Today bills → Return), so its offers and the drawer are counted.']);
        if ($refund === 'exchange') throw AppException::validation(['refund_type' => 'Give a voucher: the customer picks the other size at the counter with it.']);
        if ($refund === 'refund' && $payBy === 'upi' && !$payRef) throw AppException::validation(['refund_reference' => 'Enter the UPI reference']);
        Scope::assert($request, $loc, 'the return location');
        Idempotency::run($request, 'sales_returns.create', function () use ($request, $type, $sid, $loc, $date, $reason, $cond, $refund, $notes, $lines, $allowedBy, $barcode, $payBy, $payRef) {
            $money = in_array($refund, ['refund', 'voucher'], true);
            $out = self::recordReturn($request, $type, $sid, $loc, $date, $reason, $cond, $money ? 'credit_note' : $refund, $notes, $lines);
            if ($money) $out[1] .= '. ' . self::giveBack($request, (int)$out[0]['id'], $loc, $refund === 'voucher' ? 'voucher' : $payBy, $payRef);
            Database::update('sales_returns', ['allowed_by' => $allowedBy ?: ($request->user['name'] ?? null), 'barcode_present' => is_bool($barcode) ? (int)$barcode : null], ['id' => (int)$out[0]['id']]);
            return $out;
        }, true);
    }

    /**
     * The value of an order's return goes back to the customer: first off what is still unpaid on the invoice, the rest in
     * cash or UPI from this counter, or as a voucher (that is how another size is taken). The credit note is used up by it.
     */
    private static function giveBack(Request $request, int $returnId, int $loc, string $how, ?string $reference): string
    {
        $r = Database::fetch('SELECT * FROM sales_returns WHERE id = ?', [$returnId]);
        if (!$r['credit_note_id']) return 'Nothing to give back';
        $uid = (int)$request->user['user_id'];
        $cn = Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$r['credit_note_id']]);
        $rest = (float)$cn['total'];
        $inv = $cn['ref_invoice_id'] ? Database::fetch('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [(int)$cn['ref_invoice_id']]) : null;
        $owed = $inv && $inv['status'] !== 'cancelled' ? max(0.0, round((float)$inv['total'] - (float)$inv['paid'], 2)) : 0.0;
        $offset = min($rest, $owed);
        if ($offset > 0.004) {
            Database::insert('doc_settlements', ['doc_type' => 'invoice', 'doc_id' => (int)$inv['id'], 'source_type' => 'credit_note', 'source_id' => (int)$cn['id'], 'amount' => $offset, 'note' => 'Goods returned: ' . $r['return_no'], 'created_by' => $uid]);
            InvoiceService::refreshPaid('invoice', (int)$inv['id']);
            $rest = round($rest - $offset, 2);
        }
        $said = $offset > 0.004 ? '₹' . number_format($offset, 2) . ' taken off what is still due' : '';
        if ($rest > 0.004) {
            $voucher = null;
            if ($how === 'voucher') {
                $who = $r['so_id'] ? Database::fetch('SELECT COALESCE(st.name, p.name) AS name, COALESCE(st.phone, p.mobile) AS phone FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN students st ON st.id = so.student_id WHERE so.id = ?', [(int)$r['so_id']]) : null;
                $voucher = Database::fetch('SELECT code FROM credit_vouchers WHERE id = ?', [PosTenders::issue($request, $loc, $rest, ['customer_name' => $who['name'] ?? null, 'customer_phone' => $who['phone'] ?? null,
                    'source_type' => 'return', 'source_return_id' => $returnId, 'reason' => 'Return ' . $r['return_no']])])['code'];
            }
            $pid = Database::insert('payments', ['payment_no' => Sequence::next('payment_out'), 'direction' => 'out', 'party_id' => (int)$cn['party_id'], 'payment_date' => date('Y-m-d'), 'amount' => $rest,
                'method' => $voucher ? 'advance' : $how, 'reference' => $voucher ? "VOU:$voucher" : 'RET:' . $r['return_no'], 'notes' => 'Given back for return ' . $r['return_no'] . ($reference ? " · $reference" : ''),
                'account_id' => $voucher ? null : MoneyBook::defaultAccountId($how, $loc), 'location_id' => $loc, 'shift_id' => $voucher ? null : (PosShifts::forReturn($request, $loc, null)['id'] ?? null), 'created_by' => $uid]);
            Database::insert('payment_allocations', ['payment_id' => $pid, 'doc_type' => 'invoice', 'doc_id' => (int)$cn['id'], 'amount' => $rest, 'created_by' => $uid]);
            if (!$voucher) Database::update('sales_returns', ['refund_type' => 'refund'], ['id' => $returnId]);
            $said .= ($said ? ', ' : '') . number_format($rest, 2) . ($voucher ? " on voucher $voucher" : ' given back by ' . ($how === 'upi' ? 'UPI' : 'cash'));
        }
        NoteController::refreshNote((int)$cn['id']);
        return ucfirst($said);
    }

    /** Shared with the POS return dialog. @return array [return, message, status] */
    public static function recordReturn(Request $request, string $type, int $sid, int $loc, string $date, string $reason, string $cond, string $refund, ?string $notes, array $lines, bool $notify = true): array
    {
        $uid = (int)$request->user['user_id'];
        if ($type === 'dispatch') {
            $src = Database::fetch('SELECT d.*, so.party_id, so.so_no FROM dispatches d JOIN sales_orders so ON so.id = d.so_id WHERE d.id = ? FOR UPDATE', [$sid]);
            if (!$src) throw AppException::notFound('Dispatch');
            if ($src['status'] === 'cancelled') throw AppException::conflict('This dispatch was cancelled.');
            if ((int)$src['is_replacement'] === 1 && $refund === 'credit_note') {
                throw AppException::businessRule('A no-charge replacement dispatch has no invoice to credit; choose Replace / No credit.');
            }
            $party = (int)$src['party_id'];
            $soId = (int)$src['so_id'];
        } else {
            $src = Database::fetch('SELECT * FROM pos_bills WHERE id = ? FOR UPDATE', [$sid]);
            if (!$src) throw AppException::notFound('Bill');
            if ($src['status'] === 'void') throw AppException::invalidState('This bill is void.');
            $party = $src['party_id'] !== null ? (int)$src['party_id'] : null;
            $soId = null;
        }
        $no = Sequence::next('sales_return');
        $rid = Database::insert('sales_returns', [
            'return_no' => $no, 'source_type' => $type, 'source_id' => $sid, 'so_id' => $soId, 'party_id' => $party, 'location_id' => $loc,
            'return_date' => $date, 'reason' => $reason, 'condition_code' => $cond, 'refund_type' => $refund, 'notes' => $notes, 'created_by' => $uid,
        ]);
        $value = 0.0;
        $count = 0;
        if ($type === 'dispatch') Scope::assert($request, (int)$src['location_id']);
        $money = $type === 'pos_bill' ? PosController::returnMoney($src) : InvoiceService::returnSourceLines($type, $src);
        foreach ($lines as $l) {
            if ($l['qty'] <= 0) continue;
            if ($type === 'dispatch') {
                $dl = Database::fetch('SELECT dl.*, sl.rate, sl.discount_pct, sl.id AS so_line_id, sl.returned_qty AS so_returned, sl.fit_type FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id WHERE dl.id = ? AND dl.dispatch_id = ? FOR UPDATE', [$l['line_id'], $sid]);
                if (!$dl) throw AppException::validation(['lines' => 'A line is not on this dispatch']);
                $already = (float)Database::value("SELECT COALESCE(SUM(x.qty),0) FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id WHERE r.source_type = 'dispatch' AND x.source_line_id = ? FOR UPDATE", [$dl['id']]);
                $creditedShort = $dl['shortage_action'] === 'credit_note' ? (float)$dl['shortage_resolved_qty'] : 0.0;
                $cap = (float)$dl['qty'] - $already - $creditedShort;
                $rate = round((float)$dl['rate'] * (1 - (float)$dl['discount_pct'] / 100), 2);
                Database::execute('UPDATE sales_order_lines SET returned_qty = returned_qty + ? WHERE id = ?', [$l['qty'], (int)$dl['so_line_id']]);
            } else {
                $dl = Database::fetch('SELECT * FROM pos_bill_lines WHERE id = ? AND bill_id = ? FOR UPDATE', [$l['line_id'], $sid]);
                if (!$dl) throw AppException::validation(['lines' => 'A line is not on this bill']);
                $cap = (float)$dl['qty'] - (float)$dl['returned_qty'];
                $already = (float)$dl['returned_qty'];
                $rate = round(((float)$dl['line_total']) / max(0.001, (float)$dl['qty']), 2);
                Database::execute('UPDATE pos_bill_lines SET returned_qty = returned_qty + ? WHERE id = ?', [$l['qty'], (int)$dl['id']]);
            }
            $v = Stock::variant((int)$dl['variant_id']);
            // Nobody else can use what was cut or stitched for one person, so it is not taken back; the owner may, for our own mistake.
            $forOnePerson = $type === 'dispatch' ? $dl['fit_type'] !== 'standard' : $v['uom'] === 'm';
            if ($forOnePerson && ($request->user['role'] ?? '') !== 'owner') {
                throw AppException::businessRule($v['label'] . ' was ' . ($type === 'dispatch' ? 'made' : 'cut') . ' to measure for this customer, so it is not returnable. Only the owner can accept it.');
            }
            if ($l['qty'] > $cap + 0.0005) throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt(max(0, $cap)) . ' can still be returned.');
            Stock::assertWholeUnits($v, $l['qty']);
            $snapshot = InvoiceService::slice($money[$dl['id']], (float)$dl['qty'], $already, $l['qty']);
            $srlId = Database::insert('sales_return_lines', ['return_id' => $rid, 'source_line_id' => (int)$dl['id'], 'variant_id' => (int)$dl['variant_id'], 'qty' => $l['qty'], 'rate' => $rate,
                'money_snapshot' => json_encode($snapshot, JSON_THROW_ON_ERROR)]);
            PieceBarcodes::quarantineForSalesReturn(
                $request,
                $type === 'pos_bill' ? 'pos' : 'dispatch',
                $sid,
                (int)$dl['id'],
                $rid,
                $srlId,
                (int)$dl['variant_id'],
                $loc,
                (float)$l['qty'],
                PieceBarcodes::parseCodes($l['piece_codes'] ?? ($l['piece_code'] ?? null)),
                $reason
            );
            // Returns are never automatically sellable: they wait in quarantine to be checked.
            if ((int)$v['stock_tracked']) Stock::move((int)$dl['variant_id'], $loc, '', $l['qty'], 'sales_return', 'sales_return', $rid, (int)$dl['id'], $uid, 'quarantine', $reason);
            $value += $snapshot['total'];
            $count++;
        }
        if (!$count) throw AppException::validation(['lines' => 'Return at least one item']);
        $amount = in_array($refund, ['refund', 'credit_note'], true) ? round($value, 2) : 0.0;
        Database::execute('UPDATE sales_returns SET refund_amount = ? WHERE id = ?', [$amount, $rid]);
        $cnId = null;
        if ($type === 'dispatch' && $refund === 'credit_note' && $amount > 0) $cnId = InvoiceService::creditNote($rid, $amount, $uid);
        if ($type === 'pos_bill') {
            $open = (float)Database::value('SELECT COALESCE(SUM(qty - returned_qty),0) FROM pos_bill_lines WHERE bill_id = ?', [$sid]);
            Database::execute('UPDATE pos_bills SET status = ? WHERE id = ?', [$open > 0.0005 ? 'part_returned' : 'returned', $sid]);
        }
        if ($notify) {
            $pRow = $party ? Database::fetch('SELECT name, mobile FROM parties WHERE id = ?', [$party]) : null;
            $phone = $pRow['mobile'] ?? ($type === 'pos_bill' ? ($src['customer_phone'] ?? null) : null);
            $customerName = $pRow['name'] ?? ($type === 'pos_bill' ? ($src['customer_name'] ?? 'Customer') : 'Customer');
            $refNo = $type === 'dispatch' ? ($src['so_no'] ?? $src['dispatch_no']) : $src['bill_no'];
            $cnNo = $cnId ? (string)Database::value('SELECT invoice_no FROM invoices WHERE id = ?', [$cnId]) : $no;
            Notify::send('return_issued', $phone, [
                'return_no' => $no,
                'credit_note_no' => $cnNo,
                'so_no' => $refNo,
                'customer_name' => $customerName,
                'amount' => number_format($amount, 2),
            ], 'sales_return', $rid, $loc);
        }
        Audit::log($request, 'sales_return', 'sales_returns', $rid, null, ['return_no' => $no, 'source' => "$type#$sid", 'value' => $value, 'refund' => $refund]);
        return [Cast::row(Database::fetch('SELECT * FROM sales_returns WHERE id = ?', [$rid]), ['refund_amount']), "Return $no recorded — goods held for checking", 201];
    }

    // POST /sales-returns/{id}/restock | /write-off | /settle { note?, lines?: [{ return_line_id, restock_qty?, write_off_qty?, restock_piece_codes?, write_off_piece_codes? }] }
    public function settleReturn(Request $request): void
    {
        $id = (int)$request->param('id');
        $path = $request->path();
        $isSettle = str_ends_with($path, '/settle');
        $defaultRestock = str_ends_with($path, '/restock');
        $in = new Input($request->body());
        $note = $in->str('note', false, 255);
        $rawLines = $in->raw('lines');
        $linePlans = null;
        if ($isSettle || $rawLines !== null) {
            $rows = $in->rows('lines', $isSettle, 200, 'line');
            $linePlans = [];
            foreach ($rows as $i => $r) {
                $li = new Input($r);
                $linePlans[] = [
                    'return_line_id' => $li->int('return_line_id', true, 1),
                    'restock_qty' => $li->num('restock_qty', false, 0) ?? 0.0,
                    'write_off_qty' => $li->num('write_off_qty', false, 0) ?? 0.0,
                    'restock_piece_codes' => PieceBarcodes::parseCodes($li->raw('restock_piece_codes')),
                    'write_off_piece_codes' => PieceBarcodes::parseCodes($li->raw('write_off_piece_codes')),
                ];
                $in->absorb($li, "lines.$i");
            }
        }
        $in->done();

        Idempotency::run($request, 'sales_returns.settle', function () use ($request, $id, $defaultRestock, $note, $linePlans) {
            $r = Database::fetch('SELECT * FROM sales_returns WHERE id = ? FOR UPDATE', [$id]);
            if (!$r) throw AppException::notFound('Return');
            Scope::assert($request, (int)$r['location_id']);
            if ($r['status'] !== 'quarantined') throw AppException::invalidState('This return was already ' . str_replace('_', ' ', $r['status']) . '.');

            $uid = (int)$request->user['user_id'];
            $allLines = Database::fetchAll('SELECT * FROM sales_return_lines WHERE return_id = ? ORDER BY id FOR UPDATE', [$id]);
            $byId = [];
            foreach ($allLines as $l) $byId[(int)$l['id']] = $l;

            $plans = [];
            if ($linePlans === null) {
                foreach ($allLines as $l) {
                    $pending = round((float)$l['qty'] - (float)$l['restocked_qty'] - (float)$l['written_off_qty'], 3);
                    if ($pending <= 0.0005) continue;
                    $plans[] = [
                        'line' => $l,
                        'restock_qty' => $defaultRestock ? $pending : 0.0,
                        'write_off_qty' => $defaultRestock ? 0.0 : $pending,
                        'restock_codes' => [],
                        'write_off_codes' => [],
                    ];
                }
            } else {
                $seen = [];
                foreach ($linePlans as $p) {
                    $lid = $p['return_line_id'];
                    if (isset($seen[$lid])) throw AppException::validation(['lines' => 'A return line is listed twice']);
                    $seen[$lid] = true;
                    $l = $byId[$lid] ?? null;
                    if (!$l) throw AppException::validation(['lines' => 'A line does not belong to this sales return']);
                    $rq = round((float)$p['restock_qty'], 3);
                    $wq = round((float)$p['write_off_qty'], 3);
                    if ($rq <= 0 && $wq <= 0) continue;
                    $pending = round((float)$l['qty'] - (float)$l['restocked_qty'] - (float)$l['written_off_qty'], 3);
                    if ($rq + $wq > $pending + 0.0005) {
                        $v = Stock::variant((int)$l['variant_id']);
                        throw AppException::businessRule($v['label'] . ': only ' . Stock::fmt($pending) . ' remains in quarantine.');
                    }
                    $plans[] = [
                        'line' => $l,
                        'restock_qty' => $rq,
                        'write_off_qty' => $wq,
                        'restock_codes' => $p['restock_piece_codes'],
                        'write_off_codes' => $p['write_off_piece_codes'],
                    ];
                }
            }
            if ($plans === []) throw AppException::validation(['lines' => 'Enter a restock or write-off quantity']);

            $needRestockPerm = array_sum(array_column($plans, 'restock_qty')) > 0.0005;
            $needWriteOffPerm = array_sum(array_column($plans, 'write_off_qty')) > 0.0005;
            if ($needRestockPerm && !Permission::canAny($request->user, ['sales.return', 'stock.adjust'])) {
                throw AppException::forbidden('Restocking returned items requires sales.return or stock.adjust.');
            }
            if ($needWriteOffPerm) {
                Permission::assert($request, 'stock.approve');
            }

            $toLabel = 0.0;
            foreach ($plans as $p) {
                $l = $p['line'];
                $v = Stock::variant((int)$l['variant_id']);
                $rq = (float)$p['restock_qty'];
                $wq = (float)$p['write_off_qty'];
                if ($rq > 0) Stock::assertWholeUnits($v, $rq);
                if ($wq > 0) Stock::assertWholeUnits($v, $wq);
                if ($rq > 0) {
                    PieceBarcodes::settleSalesReturn($request, $id, (int)$l['id'], (int)$l['variant_id'], (int)$r['location_id'], 'restock', $rq, $p['restock_codes'], $note);
                    // Came back without its barcode: it is labelled again before anybody can sell it.
                    $relabel = $r['barcode_present'] !== null && !(int)$r['barcode_present'] && $v['uom'] !== 'm' && !PieceBarcodes::isPieceTracked((int)$l['variant_id']);
                    if ((int)$v['stock_tracked']) {
                        Stock::move((int)$l['variant_id'], (int)$r['location_id'], '', -$rq, 'restock', 'sales_return', $id, (int)$l['id'], $uid, 'quarantine', $note);
                        Stock::move((int)$l['variant_id'], (int)$r['location_id'], '', $rq, 'restock', 'sales_return', $id, (int)$l['id'], $uid, $relabel ? 'preparation' : 'on_hand', $note);
                        $toLabel += $relabel ? $rq : 0;
                    }
                    Database::execute('UPDATE sales_return_lines SET restocked_qty = restocked_qty + ? WHERE id = ?', [$rq, (int)$l['id']]);
                }
                if ($wq > 0) {
                    PieceBarcodes::settleSalesReturn($request, $id, (int)$l['id'], (int)$l['variant_id'], (int)$r['location_id'], 'scrap', $wq, $p['write_off_codes'], $note);
                    if ((int)$v['stock_tracked']) {
                        Stock::move((int)$l['variant_id'], (int)$r['location_id'], '', -$wq, 'write_off', 'sales_return', $id, (int)$l['id'], $uid, 'quarantine', $note);
                    }
                    Database::execute('UPDATE sales_return_lines SET written_off_qty = written_off_qty + ? WHERE id = ?', [$wq, (int)$l['id']]);
                }
            }

            $agg = Database::fetch(
                'SELECT COALESCE(SUM(qty - restocked_qty - written_off_qty),0) AS pending,
                        COALESCE(SUM(restocked_qty),0) AS restocked,
                        COALESCE(SUM(written_off_qty),0) AS written_off
                   FROM sales_return_lines WHERE return_id = ?',
                [$id]
            );
            $pendingAll = (float)$agg['pending'];
            $totRestocked = (float)$agg['restocked'];
            $totWrittenOff = (float)$agg['written_off'];
            if ($pendingAll > 0.0005) $nextStatus = 'quarantined';
            elseif ($totRestocked > 0.0005 && $totWrittenOff > 0.0005) $nextStatus = 'settled';
            elseif ($totRestocked > 0.0005) $nextStatus = 'restocked';
            else $nextStatus = 'written_off';

            Database::execute('UPDATE sales_returns SET status = ? WHERE id = ?', [$nextStatus, $id]);
            $auditAction = $nextStatus === 'written_off' ? 'return_written_off' : ($nextStatus === 'restocked' ? 'return_restocked' : 'return_settled');
            Audit::log($request, $auditAction, 'sales_returns', $id, null, ['status' => $nextStatus, 'note' => $note]);

            $msg = match ($nextStatus) {
                'quarantined' => 'Partially settled — remaining items stay in quarantine',
                'restocked' => 'Checked and back in sellable stock',
                'written_off' => 'Written off',
                default => 'Return settled (restocked & written off)',
            };
            return [$linePlans !== null ? self::loadReturn($id) : null, $msg];
        }, true);
    }

    /** Take stock out across lots at a location (a sale or dispatch names no lot). */
    /** The fabrics one set of this size is cut from: [[fabric, metres per set]]. The cutting standard first, else the item's own fabric. */
    public static function setFabrics(int $variantId): array
    {
        static $seen = [];
        if (isset($seen[$variantId])) return $seen[$variantId];
        $i = Database::fetch('SELECT i.id, i.school_id, i.kit_fabric_variant_id, i.kit_metres FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$variantId]);
        $out = [];
        $std = BomController::standardFor((int)$i['id'], $i['school_id'] !== null ? (int)$i['school_id'] : null);
        foreach ($std['components'] as $c) {
            $m = BomController::componentMetres($c, $variantId, 1);
            if ($c['fabric_variant_id'] && $m) $out[] = [(int)$c['fabric_variant_id'], $m];
        }
        if (!$out && $i['kit_fabric_variant_id'] && (float)$i['kit_metres'] > 0) $out[] = [(int)$i['kit_fabric_variant_id'], (float)$i['kit_metres']];
        return $seen[$variantId] = $out;
    }

    public static function takeStock(int $variantId, int $locationId, float $qty, string $type, string $sourceType, int $sourceId, ?int $lineId, ?int $uid, ?string $reason, bool $allowNegative = false): void
    {
        $v = Stock::variant($variantId);
        if (!(int)$v['stock_tracked']) {
            // A cut kit that is not stocked deducts its fabric at sale (open question 4 → per item).
            // Every fabric of the set goes down (shirting and suiting), at this size's own length, each set from one length.
            foreach (self::setFabrics($variantId) as [$fabricId, $each]) {
                $say = trim(($reason ?? '') . ' — ' . Stock::fmt($qty) . ' × ' . $v['label']);
                $need = round($qty * $each, 3);
                [$lots, $short] = Stock::pickWhole($fabricId, $locationId, $need, $each);
                if ($short > 0.0004 && !$allowNegative) {
                    throw AppException::businessRule(sprintf('%s needs %s m of %s in lengths of %s m; only %s m is here in long enough rolls.', $v['label'], Stock::fmt($need), Stock::variant($fabricId)['label'], Stock::fmt($each), Stock::fmt($need - $short)));
                }
                if ($short > 0.0004) $lots[] = ['', $short];
                foreach ($lots as [$lot, $take]) Stock::move($fabricId, $locationId, $lot, -$take, $type, $sourceType, $sourceId, $lineId, $uid, 'on_hand', $say, null, $allowNegative);
            }
            return;
        }
        foreach (Stock::pickLots($variantId, $locationId, $qty) as [$lot, $take]) {
            Stock::move($variantId, $locationId, $lot, -$take, $type, $sourceType, $sourceId, $lineId, $uid, 'on_hand', $reason, null, $allowNegative);
        }
    }

    public static function load(int $id): array
    {
        $d = Database::fetch(
            'SELECT d.*, so.so_no, so.channel, so.ship_to, p.id AS party_id, p.name AS customer_name, p.mobile AS customer_mobile,
                    l.name AS location_name, l.type AS location_type, u.name AS packed_by_name, cu.name AS cancelled_by_name,
                    i.invoice_no, i.total AS invoice_total, i.status AS invoice_status,
                    sc.name AS school_name, tr.name AS transporter_name, tr.gstin_or_transin AS transporter_gstin,
                    rep.dispatch_no AS replacement_for_dispatch_no
               FROM dispatches d JOIN sales_orders so ON so.id = d.so_id JOIN parties p ON p.id = so.party_id JOIN locations l ON l.id = d.location_id
               LEFT JOIN schools sc ON sc.id = d.school_id LEFT JOIN users u ON u.user_id = d.packed_by LEFT JOIN users cu ON cu.user_id = d.cancelled_by
               LEFT JOIN invoices i ON i.id = d.invoice_id LEFT JOIN transporters tr ON tr.id = d.transporter_id
               LEFT JOIN dispatches rep ON rep.id = d.replacement_for_dispatch_id
              WHERE d.id = ?', [$id]
        );
        if (!$d) throw AppException::notFound('Dispatch');
        $d = Cast::row($d, ['invoice_total'], ['is_replacement'], ['so_id', 'party_id', 'location_id', 'invoice_id', 'school_id', 'transporter_id', 'distance_km', 'cancel_approval_id', 'replacement_for_dispatch_id', 'cancelled_by']);
        // E-way bill (Rule 138): a consignment worth more than the threshold travels with one. Only a warning: the number is added later.
        $d['ewb_required'] = empty($d['is_replacement']) && $d['invoice_total'] !== null && $d['invoice_total'] > Gst::EWAY_BILL_THRESHOLD;
        $d['ewb_warning'] = $d['ewb_required'] && ($d['ewb_no'] === null || $d['ewb_no'] === '') && $d['status'] !== 'cancelled'
            ? 'This consignment is worth ' . '₹' . number_format($d['invoice_total'], 2) . ' — an e-way bill (above ₹' . number_format(Gst::EWAY_BILL_THRESHOLD, 0) . ') is needed before it travels.' : null;
        $d['cancel_approval'] = $d['cancel_approval_id']
            ? Database::fetch('SELECT id, request_no, status, reason, decision_note FROM approval_requests WHERE id = ?', [(int)$d['cancel_approval_id']])
            : null;
        if ($d['cancel_approval']) {
            $d['cancel_approval']['id'] = (int)$d['cancel_approval']['id'];
        }
        $d['lines'] = Cast::rows(Database::fetchAll(
            "SELECT dl.*, v.variant_sku, v.size, i.name AS item_name, i.uom, sl.printed_name, sl.logo_ref,
                    cn.invoice_no AS shortage_credit_note_no,
                    rd.dispatch_no AS shortage_replacement_dispatch_no,
                    (SELECT COALESCE(SUM(x.qty),0) FROM sales_return_lines x JOIN sales_returns r ON r.id = x.return_id WHERE r.source_type = 'dispatch' AND x.source_line_id = dl.id) AS returned_qty
               FROM dispatch_lines dl
               JOIN item_variants v ON v.id = dl.variant_id
               JOIN items i ON i.id = v.item_id
               JOIN sales_order_lines sl ON sl.id = dl.so_line_id
               LEFT JOIN invoices cn ON cn.id = dl.shortage_credit_note_id
               LEFT JOIN dispatches rd ON rd.id = dl.shortage_replacement_dispatch_id
              WHERE dl.dispatch_id = ? ORDER BY dl.id", [$id]
        ), ['qty', 'returned_qty', 'received_qty', 'short_qty', 'shortage_resolved_qty'], [], ['variant_id', 'so_line_id', 'shortage_credit_note_id', 'shortage_replacement_dispatch_id', 'replacement_for_dispatch_line_id']);
        $byLine = [];
        foreach (Database::fetchAll('SELECT id, dispatch_line_id, code, status FROM piece_barcodes WHERE dispatch_id = ? ORDER BY id', [$id]) as $pb) {
            $byLine[(int)$pb['dispatch_line_id']][] = ['id' => (int)$pb['id'], 'code' => $pb['code'], 'status' => $pb['status']];
        }
        foreach ($d['lines'] as &$dl) {
            $dl['pieces'] = $byLine[(int)$dl['id']] ?? [];
        }
        unset($dl);
        $d['returns'] = Cast::rows(Database::fetchAll(
            "SELECT r.id, r.return_no, r.return_date, r.status, r.refund_type, r.refund_amount, r.credit_note_id, cn.invoice_no AS credit_note_no
               FROM sales_returns r LEFT JOIN invoices cn ON cn.id = r.credit_note_id
              WHERE r.source_type = 'dispatch' AND r.source_id = ? ORDER BY r.id",
            [$id]
        ), ['refund_amount'], [], ['credit_note_id']);
        $d['replacements'] = Cast::rows(Database::fetchAll(
            'SELECT id, dispatch_no, status, packed_at, dispatch_date, delivered_at FROM dispatches WHERE replacement_for_dispatch_id = ? ORDER BY id',
            [$id]
        ), [], [], []);
        $d['reversal_credit_notes'] = $d['invoice_id'] ? Cast::rows(Database::fetchAll(
            "SELECT id, invoice_no, note_reason, total, status, invoice_date FROM invoices WHERE doc_type = 'credit_note' AND ref_invoice_id = ? AND status <> 'cancelled' ORDER BY id",
            [(int)$d['invoice_id']]
        ), ['total'], [], []) : [];
        $d['measured_people'] = (int)Database::value(
            "SELECT COUNT(DISTINCT m.customer_id) FROM measurement_records m JOIN dispatch_lines dl ON dl.so_line_id = m.so_line_id WHERE dl.dispatch_id = ? AND m.status IN ('approved','superseded')",
            [$id]
        );
        return $d;
    }

    private function lock(Request $request, int $id): array
    {
        $d = Database::fetch('SELECT * FROM dispatches WHERE id = ? FOR UPDATE', [$id]);
        if (!$d) throw AppException::notFound('Dispatch');
        Scope::assert($request, (int)$d['location_id']);
        return $d;
    }

    private function counts(Request $request): array
    {
        $p1 = [];
        $ready = (int)Database::value("SELECT COUNT(*) FROM sales_orders so WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched') AND " . self::READY . Scope::sql($request->user, 'so.fulfil_location_id', $p1), $p1);
        $p2 = [];
        $c = Database::fetch("SELECT SUM(status IN ('packed','in_transit')) AS t, SUM(status = 'delivered' AND check_status = 'not_checked') AS d,
                                     SUM(check_status IN ('checked','resolved') AND status <> 'cancelled') AS ok,
                                     SUM(check_status = 'short' AND status <> 'cancelled') AS sh,
                                     SUM(status = 'cancelled') AS ca
                                FROM dispatches d WHERE 1 = 1" . Scope::sql($request->user, 'd.location_id', $p2), $p2);
        $p3 = [];
        $r = (int)Database::value('SELECT COUNT(*) FROM sales_returns r WHERE 1 = 1' . Scope::sql($request->user, 'r.location_id', $p3), $p3);
        return ['ready' => $ready, 'in_transit' => (int)$c['t'], 'delivered' => (int)$c['d'], 'checked' => (int)$c['ok'], 'short' => (int)$c['sh'], 'cancelled' => (int)$c['ca'], 'returns' => $r];
    }
}
