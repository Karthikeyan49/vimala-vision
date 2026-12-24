<?php
declare(strict_types=1);

/**
 * SC-03 Stalls & Live Counters and the Stall phone app (database/008_schools.sql).
 *
 * A stall is a temporary location opened for a school between two dates. We send 3–4 rolls and a stock of
 * uniforms from the warehouse, cut pieces for parents there, and at the end bring back what is left.
 *   • "what was sent, sold, cut and returned" is never typed in: it is read from the stock ledger for the stall
 *     location inside the event window, per size, with metres and pieces kept apart
 *   • closing the stall counts what is left; the count becomes a return transfer to the warehouse that is
 *     dispatched at once (stall on hand −, warehouse in transit +), and the warehouse receives it in IN-02 as usual
 *   • a count that differs from the book needs a second person (Approvals, kind stall_close): the difference is
 *     posted as an adjustment first, then the return transfer — both in the approver's transaction
 *   • closing also closes the stall location, so nothing is billed there afterwards
 */
class StallController
{
    private const SORTABLE = ['no' => 'e.event_no', 'school' => 's.name', 'open' => 'e.open_date', 'close' => '(e.close_date IS NULL) ASC, e.close_date', 'status' => 'e.status', 'location' => 'l.name'];

    // GET /stalls?status=planned|open|closing|closed&school_id=&search=
    public function index(Request $request): void
    {
        self::releaseRejected();
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if ($status === 'live') $where .= " AND e.status IN ('open','closing')";
        elseif (in_array($status, ['planned', 'open', 'closing', 'closed'], true)) { $where .= ' AND e.status = ?'; $params[] = $status; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND e.school_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (e.event_no LIKE ? OR s.name LIKE ? OR l.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'e.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "e.*, s.name AS school_name, l.name AS location_name, l.code AS location_code,
             (SELECT COALESCE(SUM(b.net_amount),0) FROM pos_bills b WHERE b.location_id = e.location_id AND b.status <> 'void' AND b.billed_at >= e.open_date AND (e.closed_at IS NULL OR b.billed_at <= e.closed_at)) AS sales_net,
             (SELECT COUNT(*) FROM pos_bills b WHERE b.location_id = e.location_id AND b.status <> 'void' AND b.billed_at >= e.open_date AND (e.closed_at IS NULL OR b.billed_at <= e.closed_at)) AS bills,
             (SELECT COUNT(*) FROM stock_balances sb WHERE sb.location_id = e.location_id AND sb.on_hand <> 0) AS stock_lines",
            'FROM stall_events e JOIN schools s ON s.id = e.school_id JOIN locations l ON l.id = e.location_id' . $where,
            $params, self::SORTABLE, 'open', 'desc');
        $cp = [];
        $counts = Cast::counts('SELECT e.status AS k, COUNT(*) AS c FROM stall_events e WHERE 1 = 1' . Scope::sql($request->user, 'e.location_id', $cp) . ' GROUP BY e.status', $cp);
        Response::paginated(Cast::rows($rows, ['sales_net'], [], ['location_id', 'school_id', 'bills', 'stock_lines', 'version', 'return_transfer_id']), $pg, 200, [
            'summary' => ['counts' => $counts + ['all' => array_sum($counts), 'live' => ($counts['open'] ?? 0) + ($counts['closing'] ?? 0)]],
        ]);
    }

    // GET /stalls/{id}
    public function show(Request $request): void
    {
        self::releaseRejected();
        $id = (int)$request->param('id');
        $e = self::load($id);
        Scope::assert($request, (int)$e['location_id']);
        $rec = self::reconciliation($e);
        $approval = Database::fetch(
            "SELECT a.id, a.request_no, a.status, a.reason, a.payload, a.requested_by, a.decision_note, a.created_at, a.decided_at, ru.name AS requested_by_name, du.name AS decided_by_name
               FROM approval_requests a JOIN users ru ON ru.user_id = a.requested_by LEFT JOIN users du ON du.user_id = a.decided_by
              WHERE a.kind = 'stall_close' AND a.ref_type = 'stall_event' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
        if ($approval) {
            $approval['payload'] = $approval['payload'] ? json_decode((string)$approval['payload'], true) : null;
            $approval['can_decide'] = $approval['status'] === 'pending_approval'
                && ((int)$approval['requested_by'] !== (int)$request->user['user_id'] || Approvals::ownerSelfApproves($request->user))
                && Permission::can($request->user, 'stalls.manage');
            $approval = Cast::row($approval, [], ['can_decide'], ['id', 'requested_by']);
        }
        $ret = $e['return_transfer_id'] ? Database::fetch('SELECT id, transfer_no, status, received_at FROM stock_transfers WHERE id = ?', [$e['return_transfer_id']]) : null;
        Response::success([
            'event' => $e, 'window' => $rec['window'], 'reconciliation' => ['rows' => $rec['rows'], 'totals' => $rec['totals'], 'ledger_ok' => $rec['ledger_ok']],
            'sales' => self::sales($e, $rec['window']), 'transfers' => self::transfers($e, $rec['window']),
            'approval' => $approval, 'return_transfer' => Cast::row($ret, [], [], ['id']),
            'staff' => self::staffOf((int)$e['location_id']),
            'can_close' => in_array($e['status'], ['open', 'planned'], true) && Permission::can($request->user, 'stalls.manage'),
            'preparation_pending' => self::preparationPending((int)$e['location_id']),
            'damage_approval_limit' => (int)Settings::num('stall_damage_approval_pcs', 0),
        ]);
    }

    // GET /stalls/{id}/settlement[?format=csv] — one source of truth for A4 print and CSV.
    public function settlement(Request $request): void
    {
        self::releaseRejected();
        $id = (int)$request->param('id');
        $e = self::load($id);
        Scope::assert($request, (int)$e['location_id']);
        $rec = self::reconciliation($e);
        $sales = self::sales($e, $rec['window']);
        $approval = Database::fetch(
            "SELECT a.id, a.request_no, a.status, a.reason, a.payload, a.requested_by, a.decision_note, a.created_at, a.decided_at, ru.name AS requested_by_name, du.name AS decided_by_name
               FROM approval_requests a JOIN users ru ON ru.user_id = a.requested_by LEFT JOIN users du ON du.user_id = a.decided_by
              WHERE a.kind = 'stall_close' AND a.ref_type = 'stall_event' AND a.ref_id = ? ORDER BY a.id DESC LIMIT 1", [$id]);
        if ($approval) {
            $approval['payload'] = $approval['payload'] ? json_decode((string)$approval['payload'], true) : null;
        }
        $sheet = StallSettlement::build($e, $rec, $sales, $approval, (string)($request->user['name'] ?? ''));
        if ($request->query('format') === 'csv') {
            $safeNo = preg_replace('/[^A-Za-z0-9._-]+/', '-', (string)$e['event_no']) ?: ('stall-' . $id);
            header('Content-Type: text/csv; charset=UTF-8');
            header('Content-Disposition: attachment; filename="stall-settlement-' . $safeNo . '.csv"');
            header('Cache-Control: no-store');
            echo "\xEF\xBB\xBF" . StallSettlement::toCsv($sheet);
            exit;
        }
        Response::success($sheet);
    }

    /** The people limited to this stall's location (an owner or anyone with all locations sees every stall anyway). */
    private static function staffOf(int $locationId): array
    {
        return Cast::rows(Database::fetchAll(
            'SELECT u.user_id, u.name, u.role FROM user_locations ul JOIN users u ON u.user_id = ul.user_id WHERE ul.location_id = ? AND u.all_locations = 0 AND u.is_active = 1 ORDER BY u.name',
            [$locationId]), [], [], ['user_id']);
    }

    private static function canSell(?array $user): bool
    {
        return Permission::can($user, 'pos.use')
            && ((int)$user['pos_allowed'] === 1 || Permission::can($user, 'integrations.manage'));
    }

    // GET /stalls/{id}/staff-options — active sellers who need a location assignment.
    public function staffOptions(Request $request): void
    {
        $stall = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$stall['location_id'], 'this stall');
        $sellers = [];
        foreach (Database::fetchAll('SELECT user_id, name, role, pos_allowed FROM users WHERE is_active = 1 AND all_locations = 0 ORDER BY name, user_id') as $user) {
            if (self::canSell($user)) $sellers[] = ['user_id' => (int)$user['user_id'], 'name' => $user['name']];
        }
        Response::success($sellers);
    }

    /**
     * POST /stalls/{id}/staff  { user_ids: [..] }  (Idempotency-Key required) — who works at the stall: these people (limited to places) can see and
     * sell at it; limited people not named lose it. Works while the stall is planned, open or closing; the person making the change keeps their own access.
     */
    public function assignStaff(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        if (!$in->has('user_ids')) $in->fail('user_ids', 'Choose the people who work at this stall');
        $userIds = $in->ids('user_ids', false, 50, 'user');
        $in->done();
        Idempotency::run($request, 'stalls.staff', function () use ($request, $id, $userIds) {
            $e = Database::fetch('SELECT * FROM stall_events WHERE id = ? FOR UPDATE', [$id]);
            if (!$e) throw AppException::notFound('Stall');
            $loc = (int)$e['location_id'];
            Scope::assert($request, $loc, 'this stall');
            if ($e['status'] === 'closed') throw AppException::invalidState('This stall is closed.');
            $me = (int)$request->user['user_id'];
            $keep = array_values(array_unique(array_merge($userIds, [$me])));
            foreach ($userIds as $u) {
                $seller = Database::fetch('SELECT role, all_locations, pos_allowed FROM users WHERE user_id = ? AND is_active = 1', [$u]);
                if (!self::canSell($seller) || (int)$seller['all_locations'] === 1) {
                    throw AppException::validation(['user_ids' => 'Choose active sellers who need access to this stall.']);
                }
            }
            $before = array_column(self::staffOf($loc), 'user_id');
            foreach ($userIds as $u) Database::execute('INSERT IGNORE INTO user_locations (user_id, location_id) VALUES (?, ?)', [$u, $loc]);
            foreach (array_diff($before, $keep) as $u) {
                Database::execute('DELETE FROM user_locations WHERE user_id = ? AND location_id = ?', [$u, $loc]);
                Scope::forget((int)$u);
            }
            foreach ($userIds as $u) Scope::forget((int)$u);
            Audit::log($request, 'stall_staff_changed', 'stall_events', $id, ['users' => $before], ['users' => array_values(array_diff($keep, [$me]) ?: $userIds)]);
            return [['staff' => self::staffOf($loc)], 'Stall staff saved'];
        }, true);
    }

    public static function load(int $id): array
    {
        $e = Database::fetch(
            'SELECT e.*, s.name AS school_name, s.code AS school_code, l.name AS location_name, l.code AS location_code, l.address AS location_address, l.version AS location_version, l.is_active AS location_active, l.stall_start, l.stall_end,
                    ou.name AS opened_by_name, cu.name AS closed_by_name, t.transfer_no AS return_transfer_no
               FROM stall_events e JOIN schools s ON s.id = e.school_id JOIN locations l ON l.id = e.location_id
               LEFT JOIN users ou ON ou.user_id = e.opened_by LEFT JOIN users cu ON cu.user_id = e.closed_by LEFT JOIN stock_transfers t ON t.id = e.return_transfer_id
              WHERE e.id = ?', [$id]);
        if (!$e) throw AppException::notFound('Stall');
        unset($e['settlement_snapshot']);
        return Cast::row($e, [], ['location_active', 'location_created'], ['location_id', 'school_id', 'version', 'return_transfer_id']);
    }

    /** D-10: every shift at the stall is closed and its cash difference approved, and no bill from it still waits for review. */
    private static function assertCashSettled(int $loc, array $stall): void
    {
        $shift = Database::fetch("SELECT shift_no, status FROM pos_shifts WHERE location_id = ? AND status IN ('open','closed') ORDER BY id LIMIT 1", [$loc]);
        if ($shift) {
            throw AppException::businessRule($shift['status'] === 'open'
                ? "Shift {$shift['shift_no']} is still open at {$stall['name']} — close it and count the cash before closing the stall."
                : "Shift {$shift['shift_no']} at {$stall['name']} was closed with a cash difference that waits for approval — approve it before closing the stall.");
        }
        $issues = (int)Database::value("SELECT COUNT(*) FROM sync_issues WHERE location_id = ? AND status = 'open'", [$loc]);
        if ($issues > 0) throw AppException::businessRule("$issues bill" . ($issues === 1 ? '' : 's') . " from {$stall['name']} still need" . ($issues === 1 ? 's' : '') . ' review (Settings → Website Sync & POS Devices → Errors) before the stall can close.');
    }

    /**
     * Billing and stock movements at a stall pause while its close waits for approval, so the counted book cannot go stale.
     * Called by the counter and by transfers; a location that is not a stall in the middle of its close is never refused.
     */
    public static function assertNotClosing(int $locationId): void
    {
        $e = Database::fetch("SELECT e.event_no, l.name FROM stall_events e JOIN locations l ON l.id = e.location_id WHERE e.location_id = ? AND e.status = 'closing' LIMIT 1", [$locationId]);
        if ($e) throw AppException::businessRule("{$e['name']} is being closed ({$e['event_no']} waits for approval of its count) — no new bills or transfers until it is decided.");
    }

    /** Called before a preparation arrival to serialize it with closing the stall. */
    public static function lockPreparationDestination(int $loc): void
    {
        $location = Database::fetch('SELECT name, is_active FROM locations WHERE id = ? FOR UPDATE', [$loc]);
        if (!$location['is_active']) throw AppException::businessRule($location['name'] . ' is closed. Choose an open stock location.');
        if (Database::value("SELECT 1 FROM stall_events WHERE location_id = ? AND status = 'closing' LIMIT 1 FOR UPDATE", [$loc])) {
            throw AppException::businessRule($location['name'] . ' is waiting for close approval. Finish or reject the close before receiving stock.');
        }
    }

    private static function preparationPending(int $loc, bool $lock = false): bool
    {
        return (bool)Database::value('SELECT 1 FROM stock_balances WHERE location_id = ? AND preparation <> 0 LIMIT 1' . ($lock ? ' FOR UPDATE' : ''), [$loc]);
    }

    private static function assertStockSettled(int $loc, array $stall): void
    {
        $transit = Database::fetch(
            "SELECT t.transfer_no FROM stock_transfers t WHERE t.to_location_id = ? AND t.status IN ('dispatched','part_received') ORDER BY t.id LIMIT 1", [$loc]);
        if ($transit) throw AppException::businessRule("Transfer {$transit['transfer_no']} is still on its way to {$stall['name']} — receive it (or resolve it) before closing the stall.");
        if (Database::value('SELECT 1 FROM stock_balances WHERE location_id = ? AND quarantine <> 0 LIMIT 1', [$loc])) {
            throw AppException::businessRule("Returned goods are held for checking at {$stall['name']} — restock or write them off before closing the stall.");
        }
        if (self::preparationPending($loc, true)) {
            throw AppException::businessRule('Finish labelling or write off the stock in To prepare before closing the stall.');
        }
    }

    /** Orders with pieces kept at the stall. */
    private static function ordersKeptAt(int $loc): array
    {
        return Database::fetchAll(
            "SELECT so.id, so.so_no, p.name AS customer, SUM(sl.reserved_qty) AS kept FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN parties p ON p.id = so.party_id
              WHERE so.fulfil_location_id = ? AND so.status IN ('confirmed','to_produce','ready','part_dispatched') AND sl.reserved_qty > 0 GROUP BY so.id, so.so_no, p.name ORDER BY so.id", [$loc]);
    }

    /** The stall's open orders follow its unsold stock: they are kept again when the return transfer is received. */
    private static function moveOrders(Request $request, int $loc): void
    {
        $dest = self::returnTo($loc);
        foreach (Database::fetchColumn("SELECT id FROM sales_orders WHERE fulfil_location_id = ? AND status IN ('confirmed','to_produce','ready','part_dispatched') FOR UPDATE", [$loc]) as $soId) {
            SalesOrderService::release((int)$soId);
            Database::execute('UPDATE sales_orders SET fulfil_location_id = ?, version = version + 1 WHERE id = ?', [$dest, (int)$soId]);
            SalesOrderService::refresh((int)$soId);
            Audit::log($request, 'so_moved_from_stall', 'sales_orders', (int)$soId, ['fulfil_location_id' => $loc], ['fulfil_location_id' => $dest]);
        }
    }

    /** A close that was rejected leaves the stall open again — worked out on read, so a rejection needs no hook. */
    private static function releaseRejected(): void
    {
        Database::execute(
            "UPDATE stall_events e SET status = 'open' WHERE status = 'closing' AND NOT EXISTS
                (SELECT 1 FROM approval_requests a WHERE a.kind = 'stall_close' AND a.ref_type = 'stall_event' AND a.ref_id = e.id AND a.status = 'pending_approval')"
        );
    }

    // ── The ledger, read for one stall ──────────────────────────────────────

    /**
     * Per size, from the stock ledger inside the event window (open date → close, or now):
     *   sent in (transfers received) · sold (counter sales) · cut (fabric used / pieces made) · returned (transfers out) · other · on hand now.
     * Metres and pieces stay in their own rows and totals; nothing is added across units.
     */
    public static function reconciliation(array $e): array
    {
        $from = $e['open_date'] . ' 00:00:00';
        $to = $e['closed_at'] ?: date('Y-m-d H:i:s');
        $loc = (int)$e['location_id'];
        $moves = Database::fetchAll(
            "SELECT m.variant_id,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type = 'transfer_in', m.qty, 0)) AS sent_in,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type = 'pos_sale', m.qty, 0)) AS sold,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type IN ('cut_consume','cut_waste','remnant_scrap'), m.qty, 0)) AS cut_out,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type = 'cut_output', m.qty, 0)) AS cut_in,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type = 'transfer_out', m.qty, 0)) AS returned,
                    SUM(IF(m.bucket = 'on_hand' AND m.movement_type NOT IN ('transfer_in','pos_sale','cut_consume','cut_waste','remnant_scrap','cut_output','transfer_out'), m.qty, 0)) AS other,
                    SUM(IF(m.bucket = 'on_hand', m.qty, 0)) AS net_on_hand
               FROM stock_movements m WHERE m.location_id = ? AND m.moved_at >= ? AND m.moved_at <= ? GROUP BY m.variant_id", [$loc, $from, $to]);
        $before = [];
        foreach (Database::fetchAll("SELECT variant_id, SUM(qty) AS q FROM stock_movements WHERE location_id = ? AND bucket = 'on_hand' AND moved_at < ? GROUP BY variant_id", [$loc, $from]) as $r) {
            $before[(int)$r['variant_id']] = (float)$r['q'];
        }
        $bal = [];
        foreach (Database::fetchAll('SELECT variant_id, SUM(on_hand) AS on_hand, SUM(reserved) AS reserved, SUM(in_transit) AS in_transit, SUM(quarantine) AS quarantine FROM stock_balances WHERE location_id = ? GROUP BY variant_id', [$loc]) as $r) {
            $bal[(int)$r['variant_id']] = $r;
        }
        $byVariant = [];
        foreach ($moves as $m) $byVariant[(int)$m['variant_id']] = $m;
        $ids = array_values(array_unique(array_merge(array_keys($byVariant), array_keys($before), array_keys($bal))));
        $info = [];
        if ($ids) {
            foreach (Database::fetchAll(
                'SELECT v.id, v.variant_sku, v.size, i.name AS item_name, i.uom, i.item_type, ' . Stock::LABEL_SQL . ' AS label FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN (' . Database::placeholders($ids) . ')', $ids) as $v) {
                $info[(int)$v['id']] = $v;
            }
        }
        $rows = [];
        $totals = [];
        $ok = true;
        foreach ($ids as $vid) {
            if (!isset($info[$vid])) continue;
            $m = $byVariant[$vid] ?? [];
            $b = $bal[$vid] ?? ['on_hand' => 0, 'reserved' => 0, 'in_transit' => 0, 'quarantine' => 0];
            $row = [
                'variant_id' => $vid, 'label' => $info[$vid]['label'], 'variant_sku' => $info[$vid]['variant_sku'], 'size' => $info[$vid]['size'],
                'item_name' => $info[$vid]['item_name'], 'uom' => $info[$vid]['uom'], 'item_type' => $info[$vid]['item_type'],
                'opening'  => round($before[$vid] ?? 0, 3),
                'sent_in'  => round((float)($m['sent_in'] ?? 0), 3),
                'sold'     => round(-(float)($m['sold'] ?? 0), 3),
                'cut_out'  => round(-(float)($m['cut_out'] ?? 0), 3),
                'cut_in'   => round((float)($m['cut_in'] ?? 0), 3),
                'returned' => round(-(float)($m['returned'] ?? 0), 3),
                'other'    => round((float)($m['other'] ?? 0), 3),
                'on_hand'  => round((float)$b['on_hand'], 3), 'reserved' => round((float)$b['reserved'], 3),
                'in_transit' => round((float)$b['in_transit'], 3), 'quarantine' => round((float)$b['quarantine'], 3),
            ];
            // opening + in − out = what the ledger says is here at the end of the window; the balance must agree while the stall is live.
            $row['expected'] = round($row['opening'] + $row['sent_in'] - $row['sold'] - $row['cut_out'] + $row['cut_in'] - $row['returned'] + $row['other'], 3);
            $row['ledger_diff'] = $e['closed_at'] ? 0.0 : round($row['on_hand'] - $row['expected'], 3);
            if (abs($row['ledger_diff']) > 0.0005) $ok = false;
            if (!array_filter([$row['opening'], $row['sent_in'], $row['sold'], $row['cut_out'], $row['cut_in'], $row['returned'], $row['other'], $row['on_hand'], $row['in_transit'], $row['quarantine']], fn($x) => abs($x) > 0.0005)) continue;
            $rows[] = $row;
            $t = &$totals[$row['uom']];
            $t ??= ['uom' => $row['uom'], 'opening' => 0.0, 'sent_in' => 0.0, 'sold' => 0.0, 'cut_out' => 0.0, 'cut_in' => 0.0, 'returned' => 0.0, 'other' => 0.0, 'on_hand' => 0.0, 'in_transit' => 0.0];
            foreach (['opening', 'sent_in', 'sold', 'cut_out', 'cut_in', 'returned', 'other', 'on_hand', 'in_transit'] as $k) $t[$k] = round($t[$k] + $row[$k], 3);
            unset($t);
        }
        // Fabric first (metres), then cut pieces and uniforms, each in size order.
        usort($rows, fn($a, $b) => [$a['uom'] === 'm' ? 0 : 1, $a['item_name'], (string)$a['size']] <=> [$b['uom'] === 'm' ? 0 : 1, $b['item_name'], (string)$b['size']]);
        return ['rows' => $rows, 'totals' => array_values($totals), 'window' => ['from' => $from, 'to' => $to], 'ledger_ok' => $ok];
    }

    /** The tenders a counter bill can be paid with, in the order the stall sheet shows them. */
    private const TENDERS = ['cash' => 'cash_amount', 'upi' => 'upi_amount', 'card' => 'card_amount', 'voucher' => 'voucher_amount', 'advance' => 'advance_amount', 'exchange' => 'exchange_credit', 'on_account' => 'account_amount'];

    /**
     * Daily takings at the stall: bills, every tender (cash, UPI, card, voucher, advance, exchange credit, on account), what was
     * returned, and the net after returns. The tenders add up to the bills' net; `tender_diff` shows anything that does not.
     */
    public static function sales(array $e, array $window): array
    {
        $cols = '';
        foreach (self::TENDERS as $key => $col) $cols .= ", COALESCE(SUM(b.$col), 0) AS $key";
        $days = Database::fetchAll(
            "SELECT DATE(b.billed_at) AS day, COUNT(*) AS bills, COALESCE(SUM(b.net_amount), 0) AS net$cols
               FROM pos_bills b WHERE b.location_id = ? AND b.status <> 'void' AND b.billed_at >= ? AND b.billed_at <= ? GROUP BY DATE(b.billed_at) ORDER BY day DESC",
            [(int)$e['location_id'], $window['from'], $window['to']]);
        $money = array_merge(['net'], array_keys(self::TENDERS));
        $days = Cast::rows($days, $money, [], ['bills']);
        // What came back through the counter: the value of the returned pieces at the price they were billed, less offers taken back.
        $ret = [];
        $retExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
        foreach (Database::fetchAll(
            "SELECT sr.return_date AS day, COUNT(*) AS docs,
                    COALESCE(SUM(COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0)), 0) AS value
               FROM sales_returns sr JOIN pos_bills b ON b.id = sr.source_id
              WHERE sr.source_type = 'pos_bill' AND b.location_id = ? AND sr.return_date >= DATE(?) AND sr.return_date <= DATE(?) AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')
              GROUP BY sr.return_date",
            [(int)$e['location_id'], $window['from'], $window['to']]) as $r) $ret[$r['day']] = ['value' => round((float)$r['value'], 2), 'docs' => (int)$r['docs']];
        foreach ($ret as $day => $_) if (!in_array($day, array_column($days, 'day'), true)) $days[] = ['day' => $day, 'bills' => 0, 'net' => 0.0] + array_fill_keys(array_keys(self::TENDERS), 0.0);
        usort($days, fn($a, $b) => strcmp((string)$b['day'], (string)$a['day']));
        $tot = ['bills' => 0, 'net' => 0.0, 'returns' => 0.0, 'return_docs' => 0] + array_fill_keys(array_keys(self::TENDERS), 0.0);
        foreach ($days as &$d) {
            $d['returns'] = $ret[$d['day']]['value'] ?? 0.0;
            $d['return_docs'] = $ret[$d['day']]['docs'] ?? 0;
            $d['net_after_returns'] = round($d['net'] - $d['returns'], 2);
            $d['tender_diff'] = round($d['net'] - array_sum(array_map(fn($k) => $d[$k], array_keys(self::TENDERS))), 2);
            foreach ($tot as $k => $_) $tot[$k] += $d[$k];
        }
        unset($d);
        foreach (array_merge($money, ['returns']) as $k) $tot[$k] = round($tot[$k], 2);
        $tot['net_after_returns'] = round($tot['net'] - $tot['returns'], 2);
        $tot['tender_diff'] = round($tot['net'] - array_sum(array_map(fn($k) => $tot[$k], array_keys(self::TENDERS))), 2);
        return ['days' => $days, 'totals' => $tot];
    }

    /** Transfers that came to or left the stall during the event. */
    private static function transfers(array $e, array $window): array
    {
        $loc = (int)$e['location_id'];
        $rows = Database::fetchAll(
            "SELECT t.id, t.transfer_no, t.status, t.from_location_id, t.to_location_id, fl.name AS from_name, tl.name AS to_name, t.created_at, t.dispatched_at, t.received_at,
                    (SELECT COUNT(*) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS line_count,
                    (SELECT GROUP_CONCAT(DISTINCT i.name ORDER BY i.name SEPARATOR ', ') FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.transfer_id = t.id) AS items
               FROM stock_transfers t JOIN locations fl ON fl.id = t.from_location_id JOIN locations tl ON tl.id = t.to_location_id
              WHERE (t.from_location_id = ? OR t.to_location_id = ?) AND t.created_at >= ? AND t.status <> 'cancelled' ORDER BY t.id DESC LIMIT 40",
            [$loc, $loc, $window['from']]);
        foreach ($rows as &$r) $r['direction'] = (int)$r['to_location_id'] === $loc ? 'in' : 'out';
        unset($r);
        return Cast::rows($rows, [], [], ['id', 'from_location_id', 'to_location_id', 'line_count']);
    }

    // ── Open a stall ────────────────────────────────────────────────────────

    /**
     * POST /stalls  (Idempotency-Key required)
     * { school_id, open_date, close_date?, location_id?, stall_name?, address?, notes?, user_ids? }
     * With location_id the event uses that stall location; without it a stall location is made (type stall, billing on,
     * dated, under the warehouse) so the counter, the stock and the sales all have one place to point at.
     */
    private static function readStall(Request $request): array
    {
        $in = new Input($request->body());
        $schoolId = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $open = $in->date('open_date', true, 'Open date');
        $close = $in->date('close_date', false, 'Planned close date');
        $locId = $in->int('location_id', false, 1);
        $name = $in->str('stall_name', false, 120, 'Stall name');
        $address = $in->str('address', false, 255);
        $notes = $in->str('notes', false, 255);
        $userIds = $in->ids('user_ids', false, 50, 'user');
        $in->done();
        if ($close !== null && $close < $open) throw AppException::validation(['close_date' => 'The close date is before the open date']);
        $school = Database::fetch('SELECT id, name, code, is_active FROM schools WHERE id = ?', [$schoolId]);
        if (!$school) throw AppException::validation(['school_id' => 'School not found']);
        if ($locId) Scope::assert($request, $locId);
        return compact('school', 'open', 'close', 'locId', 'name', 'address', 'notes', 'userIds');
    }

    public function store(Request $request): void
    {
        ['school' => $school, 'open' => $open, 'close' => $close, 'locId' => $locId, 'name' => $name, 'address' => $address, 'notes' => $notes, 'userIds' => $userIds] = self::readStall($request);
        Idempotency::run($request, 'stalls.create', function () use ($request, $school, $open, $close, $locId, $name, $address, $notes, $userIds) {
            $uid = (int)$request->user['user_id'];
            $created = 0;
            $eventNo = Sequence::next('stall_event');
            if ($locId) {
                $loc = Database::fetch('SELECT * FROM locations WHERE id = ? FOR UPDATE', [$locId]);
                if (!$loc || $loc['type'] !== 'stall') throw AppException::validation(['location_id' => 'Choose a stall location']);
                if (!(int)$loc['is_active']) throw AppException::validation(['location_id' => $loc['name'] . ' is closed — make a new stall instead']);
                if (Database::value("SELECT 1 FROM stall_events WHERE location_id = ? AND status IN ('planned','open','closing')", [$locId])) {
                    throw AppException::conflict($loc['name'] . ' is already in use by another stall event.');
                }
            } else {
                $warehouse = (int)Database::value("SELECT id FROM locations WHERE type = 'warehouse' AND is_active = 1 ORDER BY id LIMIT 1") ?: null;
                $code = $eventNo;
                for ($n = 2; Database::value('SELECT 1 FROM locations WHERE code = ?', [$code]); $n++) $code = $eventNo . '-' . $n;
                $locId = Database::insert('locations', [
                    'code' => $code, 'name' => $name ?? ($school['name'] . ' stall'), 'type' => 'stall', 'parent_id' => $warehouse, 'address' => $address,
                    'tracks_stock' => 1, 'pos_enabled' => 1, 'stall_start' => $open, 'stall_end' => $close ?? (new DateTimeImmutable($open))->modify('+7 days')->format('Y-m-d'), 'is_active' => 1,
                ]);
                $created = 1;
                Audit::log($request, 'location_created', 'locations', $locId, null, ['code' => $code, 'type' => 'stall', 'for' => $eventNo]);
            }
            // The person who made a stall must be able to see it, whatever places they are limited to.
            if (!(int)($request->user['all_locations'] ?? 0)) {
                Database::execute('INSERT IGNORE INTO user_locations (user_id, location_id) VALUES (?, ?)', [$uid, $locId]);
                Scope::forget($uid);
            }
            foreach ($userIds as $u) {
                if (!Database::value('SELECT 1 FROM users WHERE user_id = ?', [$u])) throw AppException::validation(['user_ids' => 'User not found']);
                Database::execute('INSERT IGNORE INTO user_locations (user_id, location_id) VALUES (?, ?)', [$u, $locId]);
            }
            $live = $open <= date('Y-m-d');
            $id = Database::insert('stall_events', [
                'event_no' => $eventNo, 'location_id' => $locId, 'school_id' => (int)$school['id'], 'open_date' => $open, 'close_date' => $close,
                'status' => $live ? 'open' : 'planned', 'notes' => $notes, 'location_created' => $created, 'opened_by' => $live ? $uid : null, 'created_by' => $uid,
            ]);
            Audit::log($request, 'stall_created', 'stall_events', $id, null, ['event_no' => $eventNo, 'location_id' => $locId, 'school_id' => (int)$school['id'], 'status' => $live ? 'open' : 'planned']);
            return [self::load($id), "Stall $eventNo " . ($live ? 'opened' : 'planned'), 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $d = self::readStall($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'stalls.update', function () use ($request, $id, $d) {
            $old = Database::fetch('SELECT * FROM stall_events WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Stall');
            Scope::assert($request, (int)$old['location_id']);
            if ($old['status'] !== 'planned') throw AppException::invalidState('Only a planned stall is edited. Correct live stock and cash using their original documents.');
            if ($d['locId'] === null && !$old['location_created']) throw AppException::validation(['location_id' => 'Choose an existing stall location']);
            $locId = $d['locId'] ?? (int)$old['location_id'];
            $loc = Database::fetch('SELECT * FROM locations WHERE id = ? FOR UPDATE', [$locId]);
            if (!$loc || $loc['type'] !== 'stall' || !(int)$loc['is_active']) throw AppException::validation(['location_id' => 'Choose an active stall location']);
            if (Database::value("SELECT 1 FROM stall_events WHERE location_id = ? AND id <> ? AND status IN ('planned','open','closing')", [$locId, $id])) throw AppException::conflict('That location is already in use by another stall event.');
            if ($locId !== (int)$old['location_id'] && Database::value('SELECT 1 FROM stock_movements WHERE location_id = ?', [$old['location_id']])) throw AppException::invalidState('Stock has reached this stall. Keep its location and correct the stock documents first.');
            RecordEdit::save($request, 'stall_events', $old, ['school_id' => (int)$d['school']['id'], 'open_date' => $d['open'], 'close_date' => $d['close'], 'location_id' => $locId, 'location_created' => $locId === (int)$old['location_id'] ? $old['location_created'] : 0, 'notes' => $d['notes']], 'stall_updated');
            if ($old['location_created'] && $locId === (int)$old['location_id'] && $d['locId'] === null) {
                $changes = ['name' => $d['name'] ?? ($d['school']['name'] . ' stall'), 'address' => $d['address'], 'stall_start' => $d['open'], 'stall_end' => $d['close'] ?? date('Y-m-d', strtotime($d['open'] . ' +7 days'))];
                $locationVersion = EditVersion::from(['version' => $request->body()['location_version'] ?? null]);
                if ($locationVersion === null) throw AppException::validation(['location_version' => 'Reload the stall location before saving']);
                EditVersion::claim('locations', $locId, $locationVersion, 'This stall location');
                Database::update('locations', $changes, ['id' => $locId]);
                Audit::log($request, 'stall_location_updated', 'locations', $locId, array_intersect_key($loc, $changes), $changes);
            }
            return [self::load($id), 'Stall saved'];
        }, true);
    }

    // POST /stalls/{id}/open  (Idempotency-Key required) — a planned stall opens on the day.
    public function open(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'stalls.open', function () use ($request, $id) {
            $e = Database::fetch('SELECT * FROM stall_events WHERE id = ? FOR UPDATE', [$id]);
            if (!$e) throw AppException::notFound('Stall');
            Scope::assert($request, (int)$e['location_id'], 'this stall');
            if ($e['status'] !== 'planned') throw AppException::invalidState('This stall is already ' . $e['status'] . '.');
            $open = $e['open_date'] > date('Y-m-d') ? date('Y-m-d') : $e['open_date'];
            Database::execute("UPDATE stall_events SET status = 'open', open_date = ?, opened_by = ?, version = version + 1 WHERE id = ?", [$open, (int)$request->user['user_id'], $id]);
            Audit::log($request, 'stall_opened', 'stall_events', $id, ['status' => 'planned'], ['status' => 'open', 'open_date' => $open]);
            return [self::load($id), 'Stall opened'];
        }, true);
    }

    // ── Close a stall ───────────────────────────────────────────────────────

    /**
     * POST /stalls/{id}/close  (Idempotency-Key required)
     * { lines: [{ variant_id, counted_qty, damaged_qty? }], note?, move_orders? }
     * counted_qty is good stock physically left to send back; damaged_qty is damaged stock (at most what is left after sales and returns).
     * Counted + damaged = book for every size, and damaged within stall_damage_approval_pcs (0 = all damage needs approval):
     * damaged is written off, the good stock goes back in the return transfer, and the stall closes at once.
     * Any difference, or damaged above the limit: a note is required, an approval is asked (stall_close) and the stall waits as "closing".
     */
    public function close(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('lines', false, 500, 'size');
        $note = $in->str('note', false, 255, 'Note');
        $moveOrders = $in->bool('move_orders', false);
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Item'),
                'counted'    => $li->num('counted_qty', true, 0, 99999999, 'Counted quantity'),
                'damaged'    => $li->num('damaged_qty', false, 0, 99999999, 'Damaged quantity') ?? 0.0,
            ];
            $in->absorb($li, "lines.$i");
        }
        $in->done();
        Idempotency::run($request, 'stalls.close', function () use ($request, $id, $lines, $note, $moveOrders) {
            self::releaseRejected();
            $e = Database::fetch('SELECT * FROM stall_events WHERE id = ? FOR UPDATE', [$id]);
            if (!$e) throw AppException::notFound('Stall');
            $loc = (int)$e['location_id'];
            Scope::assert($request, $loc, 'this stall');
            if ($e['status'] === 'closed') throw AppException::invalidState('This stall is already closed.');
            if ($e['status'] === 'closing') throw AppException::invalidState('This stall is waiting for its close to be approved.');
            $stall = Stock::location($loc);
            self::assertCashSettled($loc, $stall);

            // Book vs counted + damaged, per size.
            $book = [];
            Database::fetch('SELECT id FROM locations WHERE id = ? FOR UPDATE', [$loc]);
            Database::fetchAll('SELECT id FROM stock_balances WHERE location_id = ? FOR UPDATE', [$loc]); // nobody sells under the count
            self::assertStockSettled($loc, $stall);
            $waiting = self::ordersKeptAt($loc);
            if ($waiting && !$moveOrders) {
                throw new AppException('Pieces are kept here for ' . count($waiting) . ' order(s): ' . implode(', ', array_map(fn($o) => $o['so_no'] . ' ' . $o['customer'] . ' (' . Stock::fmt((float)$o['kept']) . ')', array_slice($waiting, 0, 5)))
                    . '. Hand them over first, or move these orders to ' . Stock::location(self::returnTo($loc))['name'] . ' with the unsold stock and tell the customers.', 409, 'stall_orders_waiting', ['orders' => $waiting]);
            }
            foreach (Database::fetchAll('SELECT variant_id, SUM(on_hand) AS on_hand FROM stock_balances WHERE location_id = ? GROUP BY variant_id HAVING SUM(on_hand) <> 0', [$loc]) as $r) {
                $book[(int)$r['variant_id']] = round((float)$r['on_hand'], 3);
            }
            $counted = [];
            $damaged = [];
            foreach ($lines as $l) {
                if (isset($counted[$l['variant_id']])) throw AppException::validation(['lines' => Stock::variant($l['variant_id'])['label'] . ' is counted twice']);
                $v = Stock::variant($l['variant_id']);
                Stock::assertWholeUnits($v, $l['counted']);
                Stock::assertWholeUnits($v, $l['damaged']);
                $avail = $book[$l['variant_id']] ?? 0.0;
                if ($l['damaged'] > $avail + 0.0005) {
                    throw AppException::validation(['lines' => $v['label'] . ': damaged quantity (' . Stock::fmt($l['damaged']) . ') cannot be more than what is left at the stall (' . Stock::fmt(max(0.0, $avail)) . ')']);
                }
                $counted[$l['variant_id']] = $l['counted'];
                $damaged[$l['variant_id']] = $l['damaged'];
            }
            foreach ($book as $vid => $qty) {
                if (!isset($counted[$vid])) throw AppException::validation(['lines' => Stock::variant($vid)['label'] . ' is at the stall (' . Stock::fmt($qty) . ') but was not counted']);
            }
            $diffs = [];
            $damagedLines = [];
            $countLines = [];
            $totalDamaged = 0.0;
            foreach ($counted as $vid => $c) {
                $b = $book[$vid] ?? 0.0;
                $dmg = round($damaged[$vid] ?? 0.0, 3);
                $diff = round(($c + $dmg) - $b, 3);
                $v = null;
                if ($dmg > 0.0005) {
                    $v = Stock::variant($vid);
                    if (PieceBarcodes::isPieceTracked($vid)) {
                        throw AppException::businessRule($v['label'] . ': post a stock count with the piece barcodes before closing the stall.');
                    }
                    $damagedLines[] = ['variant_id' => $vid, 'label' => $v['label'], 'uom' => $v['uom'], 'book_qty' => $b, 'damaged_qty' => $dmg];
                    $totalDamaged = round($totalDamaged + $dmg, 3);
                }
                if (abs($diff) > 0.0005) {
                    $v ??= Stock::variant($vid);
                    if (PieceBarcodes::isPieceTracked($vid)) {
                        throw AppException::businessRule($v['label'] . ': post a stock count with the piece barcodes before closing the stall.');
                    }
                    $diffs[] = ['variant_id' => $vid, 'label' => $v['label'], 'uom' => $v['uom'], 'book_qty' => $b, 'counted_qty' => $c, 'damaged_qty' => $dmg, 'diff_qty' => $diff];
                }
                $countLines[] = ['variant_id' => $vid, 'book_qty' => $b, 'counted_qty' => $c, 'damaged_qty' => $dmg, 'diff_qty' => $diff];
            }
            $damageLimit = max(0.0, Settings::num('stall_damage_approval_pcs', 0));
            // 0 = every damaged piece needs approval, as every missing piece does: a write-off nobody checked must be a choice of the owner.
            $damageOverLimit = $totalDamaged > $damageLimit + 0.0005;
            if ($e['status'] === 'planned' && !$book && !$diffs && $totalDamaged <= 0.0005
                && !Database::value("SELECT 1 FROM piece_barcodes WHERE location_id = ? AND status = 'in_stock' LIMIT 1 FOR UPDATE", [$loc])) {
                // A stall that never traded and holds nothing is simply closed.
                return self::finish($request, $e, null, $note ?? 'Closed before it opened', (int)$request->user['user_id'], 'Stall closed (nothing at the stall)');
            }
            if (!$diffs && !$damageOverLimit) {
                $r = self::completeClose($request, $e, [], (int)$request->user['user_id'], $note, null, $countLines);
                return [$r, 'Stall closed — ' . ($r['return_transfer_no'] ? 'return transfer ' . $r['return_transfer_no'] . ' dispatched to the warehouse' : 'nothing was left to return')];
            }
            if ($note === null) {
                throw AppException::validation(['note' => $diffs ? 'Say why the count differs from the book (a second person will approve it)' : 'Say why damaged pieces are above the limit (a second person will approve it)']);
            }
            $reasonParts = [];
            if ($diffs) {
                $parts = array_map(fn($d) => $d['label'] . ' ' . Stock::fmt($d['book_qty']) . ' → ' . Stock::fmt($d['counted_qty'] + $d['damaged_qty']), array_slice($diffs, 0, 4));
                $reasonParts[] = 'count differs on ' . count($diffs) . ' size(s) — ' . implode('; ', $parts);
            }
            if ($damageOverLimit) {
                $reasonParts[] = Stock::fmt($totalDamaged) . ' damaged (limit ' . Stock::fmt($damageLimit) . ')';
            }
            $reason = mb_substr($e['event_no'] . ': ' . implode('; ', $reasonParts) . ' — ' . $note, 0, 255);
            // The whole book at the count goes with the request: if anything moves at the stall before the decision, the approval refuses to post a stale difference.
            $aid = Approvals::request($request, 'stall_close', 'stall_event', $id, null, $reason, [
                'diffs' => $diffs, 'lines' => $countLines, 'damaged' => $damagedLines,
                'total_damaged' => $totalDamaged, 'damage_limit' => $damageLimit, 'note' => $note, 'book' => $book,
            ], $loc);
            Database::execute("UPDATE stall_events SET status = 'closing', close_note = ?, version = version + 1 WHERE id = ?", [$note, $id]);
            Audit::log($request, 'stall_close_requested', 'stall_events', $id, ['status' => $e['status']], ['status' => 'closing', 'approval_id' => $aid, 'differences' => count($diffs), 'total_damaged' => $totalDamaged, 'damage_limit' => $damageLimit]);
            $msg = $damageOverLimit && !$diffs
                ? 'Damaged pieces are above the limit — waiting for approval before the stall closes'
                : 'The count differs from the book — waiting for approval before the stall closes';
            return [['event' => self::load($id), 'status' => 'closing', 'approval_id' => $aid, 'differences' => $diffs, 'damaged' => $damagedLines, 'total_damaged' => $totalDamaged, 'damage_limit' => $damageLimit, 'damage_needs_approval' => $damageOverLimit], $msg];
        }, true);
    }

    /** Approvals handler for kind stall_close (called by Approvals::decide inside its transaction). */
    public static function onCloseApproved(Request $request, array $approval): void
    {
        $e = Database::fetch('SELECT * FROM stall_events WHERE id = ? FOR UPDATE', [(int)$approval['ref_id']]);
        if (!$e) throw AppException::notFound('Stall');
        if ($e['status'] !== 'closing') throw AppException::invalidState('This stall is ' . $e['status'] . ', so the close cannot be carried out.');
        $payload = is_array($approval['payload'] ?? null) ? $approval['payload'] : [];
        $loc = (int)$e['location_id'];
        Database::fetch('SELECT id FROM locations WHERE id = ? FOR UPDATE', [$loc]);
        // Nothing may have moved since the count: a bill, a transfer or a cut after it makes the counted differences stale.
        $now = [];
        foreach (Database::fetchAll('SELECT variant_id, SUM(on_hand) AS on_hand FROM stock_balances WHERE location_id = ? GROUP BY variant_id HAVING SUM(on_hand) <> 0 FOR UPDATE', [$loc]) as $r) $now[(int)$r['variant_id']] = round((float)$r['on_hand'], 3);
        // Compare every size when the whole book was kept with the request; an older request only has the sizes that differed.
        if (isset($payload['book'])) {
            $then = [];
            foreach ((array)$payload['book'] as $vid => $q) $then[(int)$vid] = round((float)$q, 3);
        } else {
            $then = [];
            foreach ((array)($payload['diffs'] ?? []) as $d) $then[(int)$d['variant_id']] = round((float)$d['book_qty'], 3);
            $now = array_intersect_key($now, $then);
        }
        foreach (array_unique(array_merge(array_keys($now), array_keys($then))) as $vid) {
            if (abs(($now[$vid] ?? 0.0) - ($then[$vid] ?? 0.0)) > 0.0005) {
                throw AppException::conflict('Stock at the stall changed after it was counted (' . Stock::variant((int)$vid)['label'] . ': counted against ' . Stock::fmt($then[$vid] ?? 0.0) . ', now ' . Stock::fmt($now[$vid] ?? 0.0) . '). Reject this request and count the stall again.');
            }
        }
        $stall = Stock::location($loc);
        self::assertCashSettled($loc, $stall);
        self::assertStockSettled($loc, $stall);
        $countLines = !empty($payload['lines']) && is_array($payload['lines']) ? $payload['lines'] : [];
        if (!$countLines && isset($payload['book'])) {
            $diffByVar = [];
            foreach ((array)($payload['diffs'] ?? []) as $d) $diffByVar[(int)$d['variant_id']] = $d;
            foreach ((array)$payload['book'] as $vid => $bq) {
                $vid = (int)$vid;
                $d = $diffByVar[$vid] ?? null;
                $countLines[] = [
                    'variant_id'  => $vid,
                    'book_qty'    => round((float)$bq, 3),
                    'counted_qty' => $d ? round((float)$d['counted_qty'], 3) : round((float)$bq, 3),
                    'damaged_qty' => $d ? round((float)($d['damaged_qty'] ?? 0), 3) : 0.0,
                    'diff_qty'    => $d ? round((float)$d['diff_qty'], 3) : 0.0,
                ];
            }
        }
        self::completeClose($request, $e, $payload['diffs'] ?? [], (int)$approval['requested_by'], $payload['note'] ?? null, (int)$approval['id'], $countLines);
    }

    /**
     * The close itself: post the counted differences as adjustments, then send everything left back to the warehouse as one
     * dispatched transfer, then close the event (and the stall location). Runs inside the caller's transaction.
     * @param array $diffs [{variant_id, book_qty, counted_qty, diff_qty}] — the difference found at the count
     */
    private static function completeClose(Request $request, array $e, array $diffs, int $countedBy, ?string $note, ?int $approvalId = null, array $countLines = []): array
    {
        $loc = (int)$e['location_id'];
        $uid = (int)$request->user['user_id'];
        // Capture trial pieces before releasing them, so the settlement sheet still shows what was kept for trials.
        $trialSnap = [];
        foreach (TrialStockController::at($loc) as $t) {
            $trialSnap[(int)$t['variant_id']] = round((float)$t['qty'], 3);
        }
        $priorDamageSnap = [];
        foreach (Database::fetchAll(
            "SELECT variant_id, SUM(-diff_qty) AS dmg FROM stock_adjustments
              WHERE location_id = ? AND status = 'posted' AND reason = 'damage'
                AND COALESCE(approved_at, created_at) >= ?
              GROUP BY variant_id",
            [$loc, $e['open_date'] . ' 00:00:00']
        ) as $pd) {
            $priorDamageSnap[(int)$pd['variant_id']] = round((float)$pd['dmg'], 3);
        }
        self::moveOrders($request, $loc);
        TrialStockController::releaseAll($loc);
        $adjusted = [];
        // Post damaged pieces recorded at close first (reducing on_hand before count difference or return transfer).
        $damageByVar = [];
        foreach ($countLines as $cl) {
            $vid = (int)$cl['variant_id'];
            $dmg = round((float)($cl['damaged_qty'] ?? 0), 3);
            if ($dmg <= 0.0005) continue;
            if (PieceBarcodes::isPieceTracked($vid)) {
                throw AppException::businessRule(Stock::variant($vid)['label'] . ': post a stock count with the piece barcodes before closing the stall.');
            }
            $bookQty = round((float)($cl['book_qty'] ?? 0), 3);
            $damageByVar[$vid] = $dmg;
            $no = Sequence::next('stock_adjustment');
            $remarks = $e['event_no'] . ' close: ' . Stock::fmt($dmg) . ' damaged' . ($note ? " — $note" : '');
            $moves = array_map(fn($p) => [$p[0], -$p[1]], Stock::pickLots($vid, $loc, $dmg));
            $lot = $moves[0][0];
            $aid = Database::insert('stock_adjustments', [
                'adj_no' => $no, 'location_id' => $loc, 'variant_id' => $vid, 'lot_no' => $lot, 'book_qty' => $bookQty, 'counted_qty' => round($bookQty - $dmg, 3),
                'diff_qty' => -$dmg, 'reason' => 'damage', 'reference' => $e['event_no'], 'remarks' => $remarks, 'status' => 'posted',
                'created_by' => $countedBy, 'approved_by' => $approvalId ? $uid : $countedBy, 'approved_at' => date('Y-m-d H:i:s'),
            ]);
            OrderFlow::loseFrom($vid, $loc, $dmg, 'damaged', $request);
            foreach ($moves as [$mlot, $mq]) {
                Stock::move($vid, $loc, $mlot, $mq, 'adjustment', 'stock_adjustment', $aid, null, $uid, 'on_hand', 'damage: ' . $remarks);
            }
            $adjusted[] = ['adj_no' => $no, 'variant_id' => $vid, 'diff_qty' => -$dmg, 'reason' => 'damage'];
        }
        foreach ($diffs as $d) {
            $vid = (int)$d['variant_id'];
            $diff = round((float)$d['diff_qty'], 3);
            if ($diff == 0.0) continue;
            if (PieceBarcodes::isPieceTracked($vid)) {
                throw AppException::businessRule(Stock::variant($vid)['label'] . ': post a stock count with the piece barcodes before closing the stall.');
            }
            $dmg = $damageByVar[$vid] ?? round((float)($d['damaged_qty'] ?? 0), 3);
            $bookAfterDmg = round((float)$d['book_qty'] - $dmg, 3);
            $no = Sequence::next('stock_adjustment');
            $remarks = $e['event_no'] . ' close: counted ' . Stock::fmt((float)$d['counted_qty']) . ($dmg > 0.0005 ? ' (+' . Stock::fmt($dmg) . ' damaged)' : '') . ' against book ' . Stock::fmt((float)$d['book_qty']) . ($note ? " — $note" : '');
            $moves = $diff > 0 ? [['', $diff]] : array_map(fn($p) => [$p[0], -$p[1]], Stock::pickLots($vid, $loc, -$diff));
            $lot = $moves[0][0];
            $aid = Database::insert('stock_adjustments', [
                'adj_no' => $no, 'location_id' => $loc, 'variant_id' => $vid, 'lot_no' => $lot, 'book_qty' => $bookAfterDmg, 'counted_qty' => (float)$d['counted_qty'],
                'diff_qty' => $diff, 'reason' => 'count', 'reference' => $e['event_no'], 'remarks' => $remarks, 'status' => 'posted',
                'created_by' => $countedBy, 'approved_by' => $approvalId ? $uid : $countedBy, 'approved_at' => date('Y-m-d H:i:s'),
            ]);
            foreach ($moves as [$mlot, $mq]) {
                Stock::move($vid, $loc, $mlot, $mq, 'adjustment', 'stock_adjustment', $aid, null, $uid, 'on_hand', 'count: ' . $remarks);
            }
            $adjusted[] = ['adj_no' => $no, 'variant_id' => $vid, 'diff_qty' => $diff, 'reason' => 'count'];
        }

        // Everything left goes back, lot by lot.
        $left = Database::fetchAll(
            'SELECT variant_id, lot_no, on_hand FROM stock_balances WHERE location_id = ? AND on_hand > 0 ORDER BY variant_id, lot_no FOR UPDATE', [$loc]);
        $codesByLot = [];
        foreach (Database::fetchAll(
            "SELECT pb.variant_id, pb.code,
                    COALESCE(b.lot_no, IF(e.event_type = 'return_restocked', '', COALESCE(tl.lot_no, gl.lot_no, ''))) AS lot_no
               FROM piece_barcodes pb
               LEFT JOIN stock_transfer_lines tl ON tl.id = pb.transfer_line_id
               LEFT JOIN goods_receipt_lines gl ON gl.id = pb.grn_line_id
               LEFT JOIN piece_barcode_events e ON e.id = (
                   SELECT MAX(pe.id) FROM piece_barcode_events pe
                    WHERE pe.piece_barcode_id = pb.id AND pe.event_type IN
                          ('return_restocked', 'transfer_received', 'transfer_returned', 'transfer_damage_restocked')
               )
               LEFT JOIN stock_balances b ON b.variant_id = pb.variant_id AND b.location_id = pb.location_id
                  AND b.lot_no = IF(e.event_type = 'return_restocked', '', COALESCE(tl.lot_no, gl.lot_no, ''))
              WHERE pb.location_id = ? AND pb.status = 'in_stock' ORDER BY pb.id FOR UPDATE", [$loc]
        ) as $piece) {
            $codesByLot[$piece['variant_id']][$piece['lot_no']][] = $piece['code'];
        }
        $transfer = null;
        if ($left) {
            $dest = self::returnTo($loc);
            $tno = Sequence::next('stock_transfer');
            $tid = Database::insert('stock_transfers', [
                'transfer_no' => $tno, 'from_location_id' => $loc, 'to_location_id' => $dest, 'priority' => 'normal', 'status' => 'dispatched',
                'remarks' => 'Unsold stock coming back from ' . $e['event_no'], 'requested_by' => $countedBy, 'dispatched_by' => $uid, 'dispatched_at' => date('Y-m-d H:i:s'),
            ]);
            foreach ($left as $r) {
                $vid = (int)$r['variant_id'];
                $lot = $r['lot_no'];
                $q = round((float)$r['on_hand'], 3);
                $codes = $codesByLot[$vid][$lot] ?? [];
                unset($codesByLot[$vid][$lot]);
                if (($codes || PieceBarcodes::isPieceTracked($vid)) && count($codes) !== (int)$q) {
                    throw AppException::businessRule(Stock::variant($vid)['label'] . ': match the stock and its piece barcodes before closing the stall.');
                }
                $lineId = Database::insert('stock_transfer_lines', ['transfer_id' => $tid, 'variant_id' => $vid, 'lot_no' => $lot, 'requested_qty' => $q, 'dispatched_qty' => $q]);
                TransferController::dispatchLot($request, $tid, $lineId, $vid, $loc, $dest, $lot, $q, $codes);
            }
            $transfer = ['id' => $tid, 'transfer_no' => $tno];
            Audit::log($request, 'transfer_dispatched', 'stock_transfers', $tid, null, ['for' => $e['event_no'], 'lines' => count($left)]);
        }
        if (array_filter($codesByLot)) {
            throw AppException::businessRule('Match the stock and its piece barcodes before closing the stall.');
        }
        $result = self::finish($request, $e, $transfer, $note, $uid, null);
        // Save settlement snapshot (trial, counted, damaged, difference, counted/checked by) for print & CSV.
        $snapLinesByVar = [];
        foreach ($countLines as $cl) {
            $vid = (int)$cl['variant_id'];
            $snapLinesByVar[$vid] = [
                'variant_id'    => $vid,
                'book_qty'      => round((float)($cl['book_qty'] ?? 0), 3),
                'counted_qty'   => round((float)($cl['counted_qty'] ?? 0), 3),
                'damaged_qty'   => round((float)($cl['damaged_qty'] ?? 0), 3),
                'prior_damaged' => $priorDamageSnap[$vid] ?? 0.0,
                'diff_qty'      => round((float)($cl['diff_qty'] ?? 0), 3),
                'trial_qty'     => $trialSnap[$vid] ?? 0.0,
            ];
        }
        foreach ($trialSnap as $vid => $tq) {
            if (!isset($snapLinesByVar[$vid])) {
                $snapLinesByVar[$vid] = [
                    'variant_id' => $vid, 'book_qty' => 0.0, 'counted_qty' => 0.0, 'damaged_qty' => 0.0,
                    'prior_damaged' => $priorDamageSnap[$vid] ?? 0.0, 'diff_qty' => 0.0, 'trial_qty' => $tq,
                ];
            }
        }
        foreach ($priorDamageSnap as $vid => $dq) {
            if (!isset($snapLinesByVar[$vid])) {
                $snapLinesByVar[$vid] = [
                    'variant_id' => $vid, 'book_qty' => 0.0, 'counted_qty' => 0.0, 'damaged_qty' => 0.0,
                    'prior_damaged' => $dq, 'diff_qty' => 0.0, 'trial_qty' => 0.0,
                ];
            }
        }
        $countedByName = (string)(Database::value('SELECT name FROM users WHERE user_id = ?', [$countedBy]) ?? '');
        $checkedByName = $approvalId ? (string)(Database::value('SELECT name FROM users WHERE user_id = ?', [$uid]) ?? '') : null;
        $apprRow = $approvalId ? Database::fetch('SELECT request_no, status, decided_at FROM approval_requests WHERE id = ?', [$approvalId]) : null;
        $snapPayload = [
            'lines'               => array_values($snapLinesByVar),
            'counted_by_name'     => $countedByName ?: null,
            'checked_by_name'     => $checkedByName ?: null,
            'approval_request_no' => $apprRow['request_no'] ?? null,
            'approval_status'     => $apprRow['status'] ?? null,
            'approval_decided_at' => $apprRow['decided_at'] ?? null,
        ];
        Database::execute('UPDATE stall_events SET settlement_snapshot = ? WHERE id = ?', [json_encode($snapPayload), (int)$e['id']]);
        return ['event' => $result[0], 'return_transfer_id' => $transfer['id'] ?? null, 'return_transfer_no' => $transfer['transfer_no'] ?? null, 'adjustments' => $adjusted];
    }

    /** Mark the event closed and close the stall location (it holds nothing now). Returns [event, message]. */
    private static function finish(Request $request, array $e, ?array $transfer, ?string $note, int $uid, ?string $message): array
    {
        $id = (int)$e['id'];
        Database::execute(
            "UPDATE stall_events SET status = 'closed', close_date = CURDATE(), closed_by = ?, closed_at = NOW(), return_transfer_id = ?, close_note = COALESCE(?, close_note), version = version + 1 WHERE id = ?",
            [$uid, $transfer['id'] ?? null, $note, $id]);
        $loc = (int)$e['location_id'];
        $stillUsed = Database::value("SELECT 1 FROM stall_events WHERE location_id = ? AND id <> ? AND status IN ('planned','open','closing')", [$loc, $id]);
        $holding = (float)Database::value('SELECT COALESCE(SUM(ABS(on_hand) + ABS(in_transit) + ABS(quarantine) + ABS(preparation)),0) FROM stock_balances WHERE location_id = ?', [$loc]);
        if (!$stillUsed && $holding <= 0.0005) Database::execute('UPDATE locations SET is_active = 0, version = version + 1 WHERE id = ?', [$loc]);
        Audit::log($request, 'stall_closed', 'stall_events', $id, ['status' => $e['status']], ['status' => 'closed', 'return_transfer' => $transfer['transfer_no'] ?? null, 'note' => $note]);
        return [self::load($id), $message ?? 'Stall closed'];
    }

    /** Where unsold stock goes: the stall's parent when that is a warehouse, else the main warehouse. */
    private static function returnTo(int $stallId): int
    {
        $parent = Database::fetch("SELECT p.id FROM locations l JOIN locations p ON p.id = l.parent_id WHERE l.id = ? AND p.type = 'warehouse' AND p.is_active = 1", [$stallId]);
        if ($parent) return (int)$parent['id'];
        $wh = Database::value("SELECT id FROM locations WHERE type = 'warehouse' AND is_active = 1 ORDER BY id LIMIT 1");
        if (!$wh) throw AppException::businessRule('There is no warehouse to send the unsold stock back to.');
        return (int)$wh;
    }

    // ── Stall phone app ─────────────────────────────────────────────────────

    /**
     * GET /stall-app/home?location_id=  — the first screen of the Stall app: this stall, today's sales, what is running low,
     * and what is on its way to receive. Without location_id the user's first live stall is used.
     */
    public function home(Request $request): void
    {
        self::releaseRejected();
        $params = [];
        $stalls = Database::fetchAll(
            "SELECT e.id AS event_id, e.event_no, e.status, e.open_date, e.close_date, e.location_id, l.name AS location_name, s.name AS school_name, s.id AS school_id
               FROM stall_events e JOIN locations l ON l.id = e.location_id JOIN schools s ON s.id = e.school_id
              WHERE e.status IN ('open','closing','planned')" . Scope::sql($request->user, 'e.location_id', $params) . " ORDER BY FIELD(e.status,'open','closing','planned'), e.open_date DESC", $params);
        $stalls = Cast::rows($stalls, [], [], ['event_id', 'location_id', 'school_id']);
        $want = (int)$request->query('location_id', 0);
        $cur = null;
        foreach ($stalls as $s) if ($want && $s['location_id'] === $want) $cur = $s;
        $cur ??= $stalls[0] ?? null;
        if (!$cur) Response::success(['stalls' => [], 'stall' => null]);

        $loc = $cur['location_id'];
        $tenderCols = '';
        foreach (self::TENDERS as $key => $col) $tenderCols .= ", COALESCE(SUM($col),0) AS $key";
        $today = Database::fetch(
            "SELECT COUNT(*) AS bills, COALESCE(SUM(net_amount),0) AS net$tenderCols
               FROM pos_bills WHERE location_id = ? AND status <> 'void' AND DATE(billed_at) = CURDATE()", [$loc]);
        $retExpr = ReportController::posRetLineNetExpr('x', 'pl', 'b');
        $todayReturns = Database::fetch(
            "SELECT COUNT(*) AS docs, COALESCE(SUM(COALESCE((SELECT SUM($retExpr) FROM sales_return_lines x LEFT JOIN pos_bill_lines pl ON pl.id = x.source_line_id WHERE x.return_id = sr.id), 0)), 0) AS value
               FROM sales_returns sr JOIN pos_bills b ON b.id = sr.source_id
              WHERE sr.source_type = 'pos_bill' AND b.location_id = ? AND sr.return_date = CURDATE() AND (sr.notes IS NULL OR sr.notes NOT LIKE 'Undone:%')", [$loc]);
        $today['returns'] = round((float)$todayReturns['value'], 2);
        $today['net_after_returns'] = round((float)$today['net'] - $today['returns'], 2);
        $total = Database::fetch("SELECT COUNT(*) AS bills, COALESCE(SUM(net_amount),0) AS net FROM pos_bills WHERE location_id = ? AND status <> 'void' AND billed_at >= ?", [$loc, $cur['open_date']]);
        $lowPcs = Settings::num('default_low_stock_pcs', 20);
        $lowM = Settings::num('default_low_stock_m', 100);
        $velDays = max(1, (int)Settings::num('velocity_days', 14));
        $daysOpen = max(1, min($velDays, (int)floor((time() - strtotime($cur['open_date'])) / 86400) + 1));
        $stock = Database::fetchAll(
            "SELECT v.id AS variant_id, v.size, i.name AS item_name, i.uom, " . Stock::LABEL_SQL . " AS label, SUM(b.on_hand) - SUM(b.reserved) AS available,
                    COALESCE(MAX(rr.min_qty), IF(i.uom = 'm', $lowM, $lowPcs)) AS min_qty,
                    (SELECT COALESCE(-SUM(m.qty),0) FROM stock_movements m WHERE m.variant_id = b.variant_id AND m.location_id = b.location_id AND m.movement_type = 'pos_sale' AND m.bucket = 'on_hand'
                        AND m.moved_at >= GREATEST(?, NOW() - INTERVAL $velDays DAY)) AS sold
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
               LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
              WHERE b.location_id = ? GROUP BY b.variant_id HAVING SUM(b.on_hand) <> 0 OR sold > 0",
            [$cur['open_date'] . ' 00:00:00', $loc]);
        $low = [];
        foreach ($stock as $r) {
            $avail = (float)$r['available'];
            $rate = (float)$r['sold'] / $daysOpen;
            $cover = $rate > 0 ? $avail / $rate : null;
            if ($avail <= (float)$r['min_qty'] || ($cover !== null && $cover < 1.5)) {
                $low[] = ['variant_id' => (int)$r['variant_id'], 'label' => $r['label'], 'uom' => $r['uom'], 'available' => round($avail, 3), 'days_cover' => $cover !== null ? round($cover, 1) : null];
            }
        }
        usort($low, fn($a, $b) => [$a['days_cover'] ?? 999, $a['available']] <=> [$b['days_cover'] ?? 999, $b['available']]);
        $onHand = Cast::rows(Database::fetchAll(
            'SELECT i.uom, SUM(b.on_hand) AS qty FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id WHERE b.location_id = ? GROUP BY i.uom HAVING qty <> 0 ORDER BY i.uom', [$loc]), ['qty']);
        $waiting = (int)Database::value("SELECT COUNT(*) FROM stock_transfers WHERE to_location_id = ? AND status IN ('dispatched','part_received')", [$loc]);
        Response::success([
            'stalls' => $stalls, 'stall' => $cur,
            'today' => Cast::row($today, array_merge(['net', 'returns', 'net_after_returns'], array_keys(self::TENDERS)), [], ['bills']), 'since_open' => Cast::row($total, ['net'], [], ['bills']),
            'low_items' => array_slice($low, 0, 8), 'low_count' => count($low), 'on_hand' => $onHand, 'waiting' => $waiting,
        ]);
    }
}
