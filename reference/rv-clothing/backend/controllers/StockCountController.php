<?php
declare(strict_types=1);

/**
 * IN-06 Stock Count — a stock-take session per location: scan or type the counts (several people at once),
 * review the differences, count again what looks wrong, post one `stock_count` movement per difference.
 * The rules live in StockCountService. Checks:
 *   • the book quantity is read when each line is counted, so selling can go on during a count
 *   • a blind count never shows the book quantity or the difference to a counter
 *   • a difference worth more than Settings count_approval_value waits for someone else (Approvals kind stock_count)
 *   • one open count per location for the same goods
 */
class StockCountController
{
    private const SORT = [
        'no' => 'c.count_no',
        'date' => 'c.created_at',
        'started' => '(c.started_at IS NULL) ASC, c.started_at',
        'posted' => '(c.posted_at IS NULL) ASC, c.posted_at',
        'status' => 'c.status',
        'location' => 'l.name',
    ];
    private const LINE_SORT = ['item' => 'i.name', 'sku' => 'v.variant_sku', 'bin' => 'ib.bin_code', 'status' => 'l.status', 'counted' => 'l.counted_qty', 'variance' => 'l.variance', 'value' => 'ABS(l.variance_value)'];

    // GET /stock/counts?status=&location_id=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', '');
        if ($status === 'open') $where .= " AND c.status IN ('draft','counting','in_review','pending_approval')";
        elseif (in_array($status, ['draft', 'counting', 'in_review', 'pending_approval', 'posted', 'cancelled'], true)) { $where .= ' AND c.status = ?'; $params[] = $status; }
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND c.location_id = ?'; $params[] = $loc; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (c.count_no LIKE ? OR l.name LIKE ? OR c.notes LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'c.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "c.id, c.count_no, c.location_id, l.name AS location_name, c.scope, c.category, c.blind, c.status, c.notes, c.started_at, c.posted_at, c.created_at, u.name AS created_by_name,
             (SELECT COUNT(*) FROM stock_count_lines x WHERE x.count_id = c.id) AS lines_total,
             (SELECT COUNT(*) FROM stock_count_lines x WHERE x.count_id = c.id AND x.status = 'counted') AS lines_counted",
            'FROM stock_counts c JOIN locations l ON l.id = c.location_id LEFT JOIN users u ON u.user_id = c.created_by' . $where,
            $params, self::SORT, 'date', 'desc');
        $cp = [];
        $counts = Cast::counts('SELECT c.status AS k, COUNT(*) AS c FROM stock_counts c WHERE 1 = 1' . Scope::sql($request->user, 'c.location_id', $cp) . ' GROUP BY c.status', $cp);
        $counts['open'] = ($counts['draft'] ?? 0) + ($counts['counting'] ?? 0) + ($counts['in_review'] ?? 0) + ($counts['pending_approval'] ?? 0);
        $counts['all'] = array_sum(array_diff_key($counts, ['open' => 1]));
        Response::paginated(Cast::rows($rows, [], ['blind'], ['location_id', 'lines_total', 'lines_counted']), $pg, 200, ['summary' => ['counts' => $counts]]);
    }

    // GET /stock/counts/{id}
    public function show(Request $request): void
    {
        $c = StockCountService::load($request, (int)$request->param('id'));
        Response::success(self::payload($c));
    }

    // POST /stock/counts { location_id, scope: all|category|items, category?, variant_ids?, blind?, flag_min_qty?, flag_pct?, notes?, start? }
    private static function readCount(Request $request): array
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $scope = $in->enum('scope', ['all', 'category', 'items'], false, 'all');
        $category = $scope === 'category' ? $in->enum('category', Stock::ITEM_TYPES, true, null, 'Category') : null;
        $variantIds = $scope === 'items' ? $in->ids('variant_ids', true, 2000, 'items') : [];
        $blind = $in->bool('blind');
        $minQty = $in->num('flag_min_qty', false, 0, 99999999, 'Flag from quantity') ?? 5.0;
        $pct = $in->num('flag_pct', false, 0, 1000, 'Flag from %') ?? 10.0;
        $notes = $in->str('notes', false, 255);
        $start = $in->bool('start', true) || $scope === 'items'; // the chosen items are only used when the count starts
        $in->done();
        Scope::assert($request, $loc);
        $location = Stock::location($loc);
        if (!(int)$location['tracks_stock'] || !(int)$location['is_active']) throw AppException::validation(['location_id' => $location['name'] . ' does not hold stock']);

        return compact('loc', 'scope', 'category', 'variantIds', 'blind', 'minQty', 'pct', 'notes', 'start');
    }

    public function store(Request $request): void
    {
        ['loc' => $loc, 'scope' => $scope, 'category' => $category, 'variantIds' => $variantIds, 'blind' => $blind, 'minQty' => $minQty, 'pct' => $pct, 'notes' => $notes, 'start' => $start] = self::readCount($request);
        Idempotency::run($request, 'stock.count.create', function () use ($request, $loc, $scope, $category, $variantIds, $blind, $minQty, $pct, $notes, $start) {
            $no = Sequence::next('stock_count');
            $id = Database::insert('stock_counts', [
                'count_no' => $no, 'location_id' => $loc, 'scope' => $scope, 'category' => $category, 'blind' => $blind ? 1 : 0,
                'flag_min_qty' => $minQty, 'flag_pct' => $pct, 'notes' => $notes, 'status' => 'draft', 'created_by' => (int)$request->user['user_id'],
            ]);
            if ($start) StockCountService::start($request, Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id]), $variantIds);
            Audit::log($request, 'stock_count_created', 'stock_counts', $id, null, ['count_no' => $no, 'location_id' => $loc, 'scope' => $scope, 'blind' => $blind]);
            return [self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])), $start ? "Count $no started" : "Count $no saved as a draft", 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $d = self::readCount($request);
        $id = (int)$request->param('id');
        Idempotency::run($request, 'stock.count.update', function () use ($request, $id, $d) {
            $old = StockCountService::load($request, $id, true);
            if ($old['status'] !== 'draft') throw AppException::invalidState('Only draft count setup is edited. During counting, void an entry or recount; posted counts require a new corrective count.');
            RecordEdit::save($request, 'stock_counts', $old, ['location_id' => $d['loc'], 'scope' => $d['scope'], 'category' => $d['category'], 'blind' => $d['blind'] ? 1 : 0, 'flag_min_qty' => $d['minQty'], 'flag_pct' => $d['pct'], 'notes' => $d['notes']], 'stock_count_updated');
            if ($d['start']) StockCountService::start($request, Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id]), $d['variantIds']);
            return [self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])), $d['start'] ? 'Count saved and started' : 'Count saved'];
        }, true);
    }

    // POST /stock/counts/{id}/start { variant_ids? } — a draft becomes a live count
    public function start(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $variantIds = $in->ids('variant_ids', false, 2000);
        $in->done();
        Idempotency::run($request, 'stock.count.start', function () use ($request, $id, $variantIds) {
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'draft') throw AppException::invalidState('This count has already started.');
            StockCountService::start($request, $c, $variantIds);
            Audit::log($request, 'stock_count_started', 'stock_counts', $id);
            return [self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])), 'Count started'];
        }, true);
    }

    // GET /stock/counts/{id}/lines?view=&search=&sort=&dir=
    public function lines(Request $request): void
    {
        $c = StockCountService::load($request, (int)$request->param('id'));
        $hide = StockCountService::hidesBook($c);
        $params = [(int)$c['id']];
        $where = ' WHERE l.count_id = ?';
        $view = (string)$request->query('view', '');
        $viewSql = [
            'pending' => " AND l.status = 'pending'", 'counted' => " AND l.status = 'counted'", 'recount' => " AND l.status = 'recount'", 'extra' => ' AND l.extra = 1',
            'variance' => ' AND l.counted_qty IS NOT NULL AND l.variance <> 0',
            'flagged' => ' AND ' . StockCountService::FLAG_SQL,
        ];
        if (isset($viewSql[$view])) {
            if ($hide && in_array($view, ['variance', 'flagged'], true)) throw AppException::businessRule('This is a blind count — differences are shown when counting is finished.');
            $where .= $viewSql[$view];
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (v.variant_sku LIKE ? OR i.name LIKE ? OR v.barcode = ? OR l.lot_no LIKE ? OR ib.bin_code LIKE ? OR v.size = ?)';
            array_push($params, "%$search%", "%$search%", $search, "%$search%", "%$search%", $search);
        }
        $sort = self::LINE_SORT;
        if ($hide) unset($sort['variance'], $sort['value']);
        $walk = $hide || $c['status'] === 'counting'; // counting walks the shelves by bin; review lists the biggest differences first
        [$rows, $pg] = ListQuery::run($request, StockCountService::lineSelect(), StockCountService::lineFrom() . $where, $params, $sort, $walk ? 'bin' : 'value', $walk ? 'asc' : 'desc');
        Response::paginated(array_map(fn($r) => StockCountService::castLine($r, $hide), $rows), $pg, 200, ['summary' => ['progress' => StockCountService::progress($c, $hide)]]);
    }

    /**
     * POST /stock/counts/{id}/entries  (Idempotency-Key required)
     * { entries: [{ code | line_id | variant_id (+ lot_no), qty?, mode?: add|set, source?: scan|typed }] }
     * A scan adds 1 (or the "3*" quantity the screen sends); a typed total sets the line.
     */
    public function enter(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $rows = $in->rows('entries', true, 300, 'entry');
        $entries = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $e = [
                'code' => $li->str('code', false, 80), 'line_id' => $li->int('line_id', false, 1), 'variant_id' => $li->int('variant_id', false, 1),
                'lot_no' => $li->str('lot_no', false, 40), 'mode' => $li->enum('mode', ['add', 'set'], false, 'add'), 'source' => $li->enum('source', ['scan', 'typed'], false, 'scan'),
                'qty' => $li->num('qty', false, -99999999, 99999999, 'Quantity'),
            ];
            if ($e['qty'] === null) $e['qty'] = $e['mode'] === 'set' ? null : 1.0;
            if ($e['mode'] === 'set' && $e['qty'] === null) $li->fail('qty', 'Enter the counted quantity');
            if ($e['mode'] === 'add' && $e['qty'] == 0.0) $li->fail('qty', 'Quantity cannot be zero');
            if (!$e['code'] && !$e['line_id'] && !$e['variant_id']) $li->fail('code', 'Scan a barcode or choose an item');
            $in->absorb($li, "entries.$i");
            $entries[] = $e;
        }
        $at = $in->datetime('counted_at', false, 'Counted at');
        $in->done();
        if ($at !== null && $at > date('Y-m-d H:i:s', time() + 120)) throw AppException::validation(['counted_at' => 'The time of counting cannot be later than now']);
        $uid = (int)$request->user['user_id'];
        Idempotency::run($request, 'stock.count.entry', function () use ($request, $id, $entries, $uid, $at) {
            // The count row is the lock: scans of one count run one after the other.
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'counting') throw AppException::invalidState($c['status'] === 'draft' ? 'Start the count first.' : 'Counting is closed for this count (' . str_replace('_', ' ', $c['status']) . ').');
            $hide = StockCountService::hidesBook($c);
            $out = [];
            foreach ($entries as $e) {
                $t = StockCountService::target($c, $e);
                $line = StockCountService::enter($c, $t['line'], $e['mode'], (float)$e['qty'], $e['source'], $e['code'], $uid, $at);
                $appliedQty = isset($line['_entry_qty']) ? (float)$line['_entry_qty'] : (float)$e['qty'];
                $row = Database::fetch('SELECT ' . StockCountService::lineSelect() . ' ' . StockCountService::lineFrom() . ' WHERE l.id = ?', [(int)$line['id']]);
                $out[] = StockCountService::castLine($row, $hide) + ['created' => $t['created'], 'entry_qty' => $appliedQty, 'entry_mode' => $e['mode']];
            }
            return [['results' => $out, 'progress' => StockCountService::progress($c, $hide)], count($out) === 1 ? 'Counted' : count($out) . ' counts saved'];
        }, true);
    }

    // GET /stock/counts/{id}/entries?line_id=&mine=1 — the log of scans and typed totals
    public function entries(Request $request): void
    {
        $c = StockCountService::load($request, (int)$request->param('id'));
        $params = [(int)$c['id']];
        $where = ' WHERE e.count_id = ?';
        if ($lid = (int)$request->query('line_id', 0)) { $where .= ' AND e.line_id = ?'; $params[] = $lid; }
        if ($request->query('mine') === '1') { $where .= ' AND e.user_id = ?'; $params[] = (int)$request->user['user_id']; }
        [$rows, $pg] = ListQuery::run($request,
            "e.id, e.line_id, e.variant_id, e.lot_no, e.mode, e.qty, e.source, e.code, e.voided, e.created_at, e.user_id, u.name AS user_name, v.variant_sku AS sku, i.uom, " . Stock::LABEL_SQL . ' AS label',
            'FROM stock_count_entries e JOIN item_variants v ON v.id = e.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN users u ON u.user_id = e.user_id' . $where,
            $params, ['date' => 'e.created_at'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, ['qty'], ['voided'], ['line_id', 'variant_id', 'user_id']), $pg);
    }

    // DELETE /stock/counts/{id}/entries/{entryId} — take back one wrong scan (yours; a reviewer may take back any)
    public function voidEntry(Request $request): void
    {
        $id = (int)$request->param('id');
        $eid = (int)$request->param('entryId');
        $uid = (int)$request->user['user_id'];
        $result = Database::transaction(function () use ($request, $id, $eid, $uid) {
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'counting') throw AppException::invalidState('Counting is closed for this count.');
            $e = Database::fetch('SELECT * FROM stock_count_entries WHERE id = ? AND count_id = ? FOR UPDATE', [$eid, $id]);
            if (!$e) throw AppException::notFound('Entry');
            if ((int)$e['voided']) throw AppException::invalidState('That entry was already taken back.');
            if ((int)$e['user_id'] !== $uid && !Permission::can($request->user, 'stock.adjust')) throw AppException::forbidden('You can only take back your own entries.');
            Database::execute('UPDATE stock_count_entries SET voided = 1, voided_by = ? WHERE id = ?', [$uid, $eid]);
            $line = StockCountService::rebuild($c, (int)$e['line_id'], $uid, false);
            Audit::log($request, 'stock_count_entry_voided', 'stock_counts', $id, ['entry' => $eid, 'qty' => $e['qty'], 'mode' => $e['mode']], null);
            $hide = StockCountService::hidesBook($c);
            $row = Database::fetch('SELECT ' . StockCountService::lineSelect() . ' ' . StockCountService::lineFrom() . ' WHERE l.id = ?', [(int)$line['id']]);
            return ['line' => StockCountService::castLine($row, $hide), 'progress' => StockCountService::progress($c, $hide)];
        });
        Response::success($result, 'Entry taken back');
    }

    // POST /stock/counts/{id}/review — counting is finished; look at the differences
    public function review(Request $request): void
    {
        $id = (int)$request->param('id');
        $r = Database::transaction(function () use ($request, $id) {
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'counting') throw AppException::invalidState('Only a count in progress can be sent for review.');
            Database::execute("UPDATE stock_counts SET status = 'in_review', review_at = NOW() WHERE id = ?", [$id]);
            Audit::log($request, 'stock_count_review', 'stock_counts', $id);
            return self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id]));
        });
        Response::success($r, 'Counting finished — review the differences');
    }

    // POST /stock/counts/{id}/reopen — back to counting from review
    public function reopen(Request $request): void
    {
        $id = (int)$request->param('id');
        $r = Database::transaction(function () use ($request, $id) {
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'in_review') throw AppException::invalidState('Only a count in review can be opened for counting again.');
            self::assertBlindReviewer($request, $c);
            Database::execute("UPDATE stock_counts SET status = 'counting' WHERE id = ?", [$id]);
            Audit::log($request, 'stock_count_reopened', 'stock_counts', $id);
            return self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id]));
        });
        Response::success($r, 'Counting is open again');
    }

    /**
     * POST /stock/counts/{id}/recount { line_ids?: [], flagged?: true, clear?: true }
     * Ask for these lines (or every flagged one) to be counted again; the count returns to "counting".
     * `clear` withdraws the request: the earlier count stands.
     */
    public function recount(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $ids = $in->ids('line_ids', false, 5000);
        $flagged = $in->bool('flagged');
        $clear = $in->bool('clear');
        $in->done();
        if (!$ids && !$flagged) throw AppException::validation(['line_ids' => 'Choose the lines to count again']);
        $r = Database::transaction(function () use ($request, $id, $ids, $flagged, $clear) {
            $c = StockCountService::load($request, $id, true);
            if ($clear) {
                if (!$ids) throw AppException::validation(['line_ids' => 'Choose the lines']);
                Database::execute("UPDATE stock_count_lines SET status = IF(counted_qty IS NULL, 'pending', 'counted') WHERE count_id = ? AND status = 'recount' AND id IN (" . Database::placeholders($ids) . ')', array_merge([$id], $ids));
                $n = 0;
            } else {
                if (!in_array($c['status'], ['counting', 'in_review'], true)) throw AppException::invalidState('Recounts can be asked for while counting or reviewing.');
                if ($c['status'] === 'in_review') self::assertBlindReviewer($request, $c);
                $p = [$id];
                $w = '';
                if ($ids) { $w .= ' AND l.id IN (' . Database::placeholders($ids) . ')'; array_push($p, ...$ids); }
                if ($flagged && !$ids) $w .= ' AND ' . StockCountService::FLAG_SQL;
                $targets = Database::fetchAll("SELECT l.id FROM stock_count_lines l JOIN stock_counts c ON c.id = l.count_id WHERE l.count_id = ? AND l.counted_qty IS NOT NULL AND l.status = 'counted'$w", $p);
                if (!$targets) throw AppException::businessRule('There are no counted lines to count again.');
                $tid = array_map(fn($t) => (int)$t['id'], $targets);
                Database::execute("UPDATE stock_count_lines SET status = 'recount' WHERE id IN (" . Database::placeholders($tid) . ')', $tid);
                $n = count($tid);
                if ($c['status'] === 'in_review') Database::execute("UPDATE stock_counts SET status = 'counting' WHERE id = ?", [$id]);
            }
            Audit::log($request, $clear ? 'stock_count_recount_cleared' : 'stock_count_recount', 'stock_counts', $id, null, ['lines' => $n]);
            return ['count' => self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])), 'lines' => $n];
        });
        Response::success($r, $clear ? 'Recount withdrawn' : $r['lines'] . ' line(s) will be counted again');
    }

    /**
     * POST /stock/counts/{id}/post { uncounted: zero|keep }  (Idempotency-Key required)
     * Posts the differences; above Settings count_approval_value it waits for an approval instead.
     */
    public function post(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $policy = $in->enum('uncounted', ['zero', 'keep'], false, 'keep');
        $in->done();
        Idempotency::run($request, 'stock.count.post', function () use ($request, $id, $policy) {
            $c = StockCountService::load($request, $id, true);
            if ($c['status'] !== 'in_review') throw AppException::invalidState($c['status'] === 'posted' ? 'This count is already posted.' : 'Finish counting and review the differences before posting.');
            $uid = (int)$request->user['user_id'];
            $plan = StockCountService::plan($c, $policy);
            if ($plan['recount'] > 0) throw AppException::businessRule($plan['recount'] . ' line(s) are waiting for a recount. Count them again, or withdraw the recount.');
            $limit = self::approvalLimit();
            if ($plan['unknown_large_loss'] || $plan['abs_value'] > $limit) {
                $approvalId = Approvals::request($request, 'stock_count', 'stock_count', $id, $plan['abs_value'],
                    $plan['unknown_large_loss']
                        ? sprintf('Stock count %s: shortages with unknown cost need approval', $c['count_no'])
                        : sprintf('Stock count %s: differences worth %s need approval', $c['count_no'], number_format($plan['abs_value'], 2)),
                    ['count_id' => $id, 'uncounted' => $policy], (int)$c['location_id']);
                Database::execute("UPDATE stock_counts SET status = 'pending_approval', uncounted_policy = ?, approval_id = ? WHERE id = ?", [$policy, $approvalId, $id]);
                Audit::log($request, 'stock_count_sent_for_approval', 'stock_counts', $id, null, ['approval_id' => $approvalId, 'abs_value' => $plan['abs_value']]);
                return [self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])) + ['needs_approval' => true], 'The differences are above the limit — sent for approval'];
            }
            StockCountService::post($request, $c, $policy, $uid);
            return [self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id])) + ['needs_approval' => false], 'Count ' . $c['count_no'] . ' posted'];
        }, true);
    }

    // POST /stock/counts/{id}/cancel { reason }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $r = Database::transaction(function () use ($request, $id, $reason) {
            $c = StockCountService::load($request, $id, true);
            if (!in_array($c['status'], ['draft', 'counting', 'in_review'], true)) {
                throw AppException::invalidState($c['status'] === 'pending_approval' ? 'This count is waiting for approval — ask for it to be rejected first.' : 'A ' . $c['status'] . ' count cannot be cancelled.');
            }
            Database::execute("UPDATE stock_counts SET status = 'cancelled', cancel_reason = ? WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'stock_count_cancelled', 'stock_counts', $id, null, ['reason' => $reason]);
            return self::payload(Database::fetch('SELECT * FROM stock_counts WHERE id = ?', [$id]));
        });
        Response::success($r, 'Count cancelled — nothing was changed in stock');
    }

    /**
     * GET /stock/counts/{id}/print?blind=1|0 — everything a count sheet or a variance report prints.
     * A sheet may be printed blind (no book quantity) whatever the count is; a blind count in progress
     * never prints book quantities.
     */
    public function printData(Request $request): void
    {
        $c = StockCountService::load($request, (int)$request->param('id'));
        $hide = StockCountService::hidesBook($c) || $request->query('blind') === '1';
        $rows = Database::fetchAll('SELECT ' . StockCountService::lineSelect() . ' ' . StockCountService::lineFrom() . ' WHERE l.count_id = ? ORDER BY (ib.bin_code IS NULL), ib.bin_code, i.name, v.variant_sku, l.lot_no LIMIT 5000', [(int)$c['id']]);
        $loc = Database::fetch('SELECT id, code, name, type, address, phone FROM locations WHERE id = ?', [(int)$c['location_id']]);
        $lines = array_map(function ($r) use ($hide) {
            $r = StockCountService::castLine($r, false);
            // On a blind sheet the counter must not see the book; before counting starts the start quantity is the reference.
            $book = $r['counted_qty'] !== null ? $r['book_qty_at_count'] : $r['book_qty_at_start'];
            return ['id' => $r['id'], 'sku' => $r['sku'], 'label' => $r['label'], 'uom' => $r['uom'], 'lot_no' => $r['lot_no'], 'bin_code' => $r['bin_code'], 'barcode' => $r['barcode'],
                'book_qty' => $hide ? null : $book, 'book_qty_at_start' => $hide ? null : $r['book_qty_at_start'], 'counted_qty' => $r['counted_qty'],
                'variance' => $hide ? null : $r['variance'], 'unit_cost' => $hide ? null : $r['unit_cost'], 'variance_value' => $hide ? null : $r['variance_value'], 'status' => $r['status'], 'flagged' => $hide ? false : $r['flagged'], 'extra' => $r['extra']];
        }, $rows);
        $payload = self::payload($c);
        if ($hide) {
            if (!$payload['book_hidden']) $payload['progress'] = StockCountService::progress($c, true);
            $payload['book_hidden'] = true;
            unset($payload['post_preview'], $payload['approval']);
        }
        Response::success(['count' => $payload, 'location' => $loc, 'lines' => $lines, 'blind' => $hide, 'printed_at' => date('Y-m-d H:i:s'), 'printed_by' => $request->user['name'] ?? null]);
    }

    // ── approvals (Approvals::KINDS 'stock_count') ─────────────────────────────

    public static function onApproved(Request $request, array $approval): void
    {
        $id = (int)$approval['ref_id'];
        $c = Database::fetch('SELECT * FROM stock_counts WHERE id = ? FOR UPDATE', [$id]);
        if (!$c) throw AppException::notFound('Stock count');
        if ($c['status'] !== 'pending_approval') throw AppException::invalidState('This count is no longer waiting for approval.');
        self::assertBlindReviewer($request, $c);
        StockCountService::post($request, $c, $c['uncounted_policy'] ?: 'keep', (int)$request->user['user_id']);
    }

    public static function onRejected(Request $request, array $approval): void
    {
        $id = (int)$approval['ref_id'];
        $c = Database::fetch('SELECT * FROM stock_counts WHERE id = ? FOR UPDATE', [$id]);
        if (!$c || $c['status'] !== 'pending_approval') return;
        Database::execute("UPDATE stock_counts SET status = 'in_review' WHERE id = ?", [$id]);
        Audit::log($request, 'stock_count_approval_rejected', 'stock_counts', $id, null, ['note' => $approval['decision_note'] ?? null]);
    }

    // ── shape ─────────────────────────────────────────────────────────────

    /** The count with its progress (book figures hidden while a blind count is being counted). */
    public static function payload(array $c): array
    {
        $hide = StockCountService::hidesBook($c);
        $loc = Stock::location((int)$c['location_id']);
        $row = Cast::row($c, ['flag_min_qty', 'flag_pct'], ['blind'], ['id', 'location_id', 'approval_id', 'created_by', 'posted_by']);
        $row['location_name'] = $loc['name'];
        $row['created_by_name'] = $c['created_by'] ? Database::value('SELECT name FROM users WHERE user_id = ?', [(int)$c['created_by']]) : null;
        $row['posted_by_name'] = $c['posted_by'] ? Database::value('SELECT name FROM users WHERE user_id = ?', [(int)$c['posted_by']]) : null;
        $row['book_hidden'] = $hide;
        $row['progress'] = StockCountService::progress($c, $hide);
        $row['approval'] = $c['approval_id'] ? Cast::row(Database::fetch(
            'SELECT a.id, a.request_no, a.status, a.amount, a.decision_note, u.name AS decided_by_name
               FROM approval_requests a LEFT JOIN users u ON u.user_id = a.decided_by WHERE a.id = ?', [(int)$c['approval_id']]), ['amount'], [], ['id']) : null;
        $row['approval_limit'] = self::approvalLimit();
        if ($c['status'] === 'in_review') {
            // What leaving the uncounted lines as zero would write off, for the post dialog.
            $plan = StockCountService::plan($c, 'zero');
            $keep = StockCountService::plan($c, 'keep');
            $row['post_preview'] = ['uncounted' => $plan['uncounted'], 'abs_value_keep' => $keep['abs_value'], 'abs_value_zero' => $plan['abs_value'], 'recount' => $plan['recount']];
        }
        return $row;
    }

    private static function approvalLimit(): float
    {
        $legacyLimit = Settings::num('count_approval_value', 0);
        return $legacyLimit > 0 ? min($legacyLimit, Stock::lossApprovalValue()) : Stock::lossApprovalValue();
    }

    private static function assertBlindReviewer(Request $request, array $count): void
    {
        if (!$count['blind'] || Approvals::ownerSelfApproves($request->user)) return;
        if (!Permission::can($request->user, 'stock.approve')
            || Database::value('SELECT 1 FROM stock_count_entries WHERE count_id = ? AND user_id = ? LIMIT 1',
                [(int)$count['id'], (int)$request->user['user_id']])) {
            throw AppException::forbidden('This blind count needs a stock approver who did not enter its quantities.');
        }
    }
}
