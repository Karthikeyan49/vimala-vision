<?php
declare(strict_types=1);

/**
 * SL-11 Offers (developer brief v2 S1; OFR-01–06; services/Promotions.php does the arithmetic).
 *
 *   GET  /promotions?status=draft|active|stopped|all&search=      GET /promotions/{id} (items, history, use on bills)
 *   POST /promotions    PUT /promotions/{id}                       a draft, or the dates / name / priority of a live one
 *   POST /promotions/{id}/activate · /stop { reason? }             every change is a promotion_events row (OFR-05)
 *   POST /promotions/preview { lines: [{variant_id, qty, rate?}], school_id?, location_id?, channel? }   what a bill would get
 *
 * Once an offer has been sold on a bill its terms (type, quantities, price, items) cannot change — stop it and make a
 * new one — so an old bill always keeps the offer it was sold with, and a return reprices by it.
 */
class PromotionController
{
    private const SORT = ['code' => 'p.code', 'name' => 'p.name', 'starts' => 'p.starts_on', 'ends' => '(p.ends_on IS NULL) ASC, p.ends_on', 'status' => 'p.status'];
    private const TERMS = ['type', 'buy_qty', 'get_qty', 'price', 'percent', 'amount', 'stackable', 'combines', 'max_per_bill'];
    private const SUPPORTED_CHANNELS = Promotions::POS_CHANNELS;
    private const CHANNELS = ['retail', 'stall', 'school', 'online', 'b2b'];

    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', 'active');
        if (in_array($status, ['draft', 'active', 'stopped'], true)) { $where .= ' AND p.status = ?'; $params[] = $status; }
        if ($status === 'current') { $where .= " AND p.status = 'active' AND p.starts_on <= CURDATE() AND (p.ends_on IS NULL OR p.ends_on >= CURDATE())"; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (p.code LIKE ? OR p.name LIKE ?)'; array_push($params, "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            "p.*, (SELECT COUNT(DISTINCT bl.bill_id) FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id WHERE bl.promotion_id = p.id AND b.status <> 'void') AS bills,
             (SELECT COALESCE(SUM(bl.promo_discount),0) FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id WHERE bl.promotion_id = p.id AND b.status <> 'void') AS benefit,
             (SELECT COUNT(*) FROM promotion_items pi WHERE pi.promotion_id = p.id) AS item_rules",
            'FROM promotions p' . $where, $params, self::SORT, 'starts', 'desc');
        $c = Database::fetch("SELECT COALESCE(SUM(status = 'draft'),0) AS d, COALESCE(SUM(status = 'active'),0) AS a, COALESCE(SUM(status = 'stopped'),0) AS s FROM promotions");
        Response::paginated(self::castRows($rows), $pg, 200, ['summary' => ['counts' => ['draft' => (int)$c['d'], 'active' => (int)$c['a'], 'stopped' => (int)$c['s']]]]);
    }

    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    public function store(Request $request): void
    {
        [$data, $items] = $this->read($request->body(), false);
        Idempotency::run($request, 'promotions.create', function () use ($request, $data, $items) {
            $data['code'] = $data['code'] ?: Sequence::next('promotion');
            if (Database::value('SELECT 1 FROM promotions WHERE code = ?', [$data['code']])) throw AppException::conflict('Code ' . $data['code'] . ' is already used.');
            $id = Database::insert('promotions', $data + ['status' => 'draft', 'created_by' => (int)$request->user['user_id']]);
            foreach ($items as $i) Database::insert('promotion_items', ['promotion_id' => $id] + $i);
            self::event($request, $id, 'created', ['name' => $data['name'], 'type' => $data['type']]);
            return [self::load($id), $data['name'] . ' saved as a draft — activate it to use it', 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $existing = Database::fetch('SELECT * FROM promotions WHERE id = ?', [$id]);
        if (!$existing) throw AppException::notFound('Offer');
        $priorChannels = $existing['channels'] !== null && $existing['channels'] !== '' ? explode(',', (string)$existing['channels']) : [];
        [$data, $items] = $this->read($request->body(), true, $priorChannels);
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $items, $loaded) {
            $old = Database::fetch('SELECT * FROM promotions WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Offer');
            if ($old['status'] === 'stopped') throw AppException::invalidState('A stopped offer is kept as it was. Make a new one.');
            if ($loaded !== null && (int)$old['version'] !== $loaded) throw AppException::conflict('Someone else changed this offer — reload it.');
            unset($data['code']);
            $used = (bool)Database::value('SELECT 1 FROM pos_bill_lines WHERE promotion_id = ? LIMIT 1', [$id]);
            $oldItems = Database::fetchAll('SELECT role, item_id, variant_id, category FROM promotion_items WHERE promotion_id = ? ORDER BY id', [$id]);
            if ($used) {
                foreach (self::TERMS as $k) {
                    if ((string)($old[$k] ?? '') !== (string)($data[$k] ?? '') && !(is_numeric($old[$k]) && is_numeric($data[$k]) && abs((float)$old[$k] - (float)$data[$k]) < 0.0005)) {
                        throw AppException::businessRule('This offer is on bills already, so its terms cannot change. Stop it and make a new one.');
                    }
                }
                if (self::itemsKey($oldItems) !== self::itemsKey($items)) throw AppException::businessRule('This offer is on bills already, so its items cannot change. Stop it and make a new one.');
            }
            [$o, $n] = Audit::diff($old, $data);
            Database::update('promotions', $data + ['version' => (int)$old['version'] + 1], ['id' => $id]);
            if (self::itemsKey($oldItems) !== self::itemsKey($items)) {
                Database::execute('DELETE FROM promotion_items WHERE promotion_id = ?', [$id]);
                foreach ($items as $i) Database::insert('promotion_items', ['promotion_id' => $id] + $i);
                $o['items'] = $oldItems;
                $n['items'] = $items;
            }
            if ($n) { self::event($request, $id, 'changed', ['old' => $o, 'new' => $n]); Audit::log($request, 'promotion_changed', 'promotions', $id, $o, $n); }
            return self::load($id);
        });
        Response::success($row, 'Offer saved');
    }

    /** POST /promotions/{id}/activate · /stop */
    public function status(Request $request): void
    {
        $id = (int)$request->param('id');
        $to = str_ends_with($request->path(), '/stop') ? 'stopped' : 'active';
        $in = new Input($request->body());
        $reason = $in->str('reason', false, 255, 'Reason');
        $in->done();
        $row = Database::transaction(function () use ($request, $id, $to, $reason) {
            $o = Database::fetch('SELECT * FROM promotions WHERE id = ? FOR UPDATE', [$id]);
            if (!$o) throw AppException::notFound('Offer');
            if ($to === 'active' && $o['status'] !== 'draft') throw AppException::invalidState($o['status'] === 'active' ? 'Already active.' : 'A stopped offer stays stopped. Make a new one.');
            if ($to === 'stopped' && $o['status'] === 'stopped') throw AppException::invalidState('Already stopped.');
            if ($to === 'active' && $o['channels'] && !array_intersect(explode(',', $o['channels']), self::SUPPORTED_CHANNELS)) {
                throw AppException::validation(['channels' => 'Choose a supported POS counter channel before activating this offer']);
            }
            Database::execute('UPDATE promotions SET status = ?, version = version + 1 WHERE id = ?', [$to, $id]);
            self::event($request, $id, $to === 'active' ? 'activated' : 'stopped', ['reason' => $reason]);
            Audit::log($request, 'promotion_' . $to, 'promotions', $id, ['status' => $o['status']], ['status' => $to, 'reason' => $reason]);
            return self::load($id);
        });
        Response::success($row, $to === 'active' ? 'Offer active — the counters get it with their next catalog' : 'Offer stopped');
    }

    /** POST /promotions/{id}/clone { name?, starts_on?, ends_on? } — copy terms/items into a fresh draft offer. */
    public function cloneOffer(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $name = $in->str('name', false, 160, 'Name');
        $starts = $in->date('starts_on', false, 'Starts on');
        $ends = $in->date('ends_on', false, 'Ends on');
        $in->done();
        Idempotency::run($request, 'promotions.clone', function () use ($request, $id, $name, $starts, $ends) {
            $orig = Database::fetch('SELECT * FROM promotions WHERE id = ? FOR UPDATE', [$id]);
            if (!$orig) throw AppException::notFound('Offer');
            $items = Database::fetchAll('SELECT role, item_id, variant_id, category FROM promotion_items WHERE promotion_id = ? ORDER BY id', [$id]);
            $origChannels = $orig['channels'] !== null && $orig['channels'] !== '' ? explode(',', (string)$orig['channels']) : [];
            $cleanChannels = array_values(array_intersect($origChannels, self::SUPPORTED_CHANNELS));
            $today = date('Y-m-d');
            $defaultStart = ($orig['ends_on'] && $orig['ends_on'] < $today) ? $today : max($today, (string)$orig['starts_on']);
            $startDate = $starts ?? $defaultStart;
            $endDate = $ends ?? ($orig['ends_on'] && $orig['ends_on'] >= $startDate ? $orig['ends_on'] : null);
            if ($endDate && $endDate < $startDate) throw AppException::validation(['ends_on' => 'Ends before it starts']);
            $newCode = Sequence::next('promotion');
            $newName = $name ?: mb_substr($orig['name'] . ' (Copy)', 0, 160);
            $newId = Database::insert('promotions', [
                'code' => $newCode,
                'name' => $newName,
                'type' => $orig['type'],
                'buy_qty' => (int)$orig['buy_qty'],
                'get_qty' => (int)$orig['get_qty'],
                'price' => $orig['price'],
                'percent' => $orig['percent'],
                'amount' => $orig['amount'],
                'channels' => $cleanChannels ? implode(',', $cleanChannels) : ($origChannels ? implode(',', self::SUPPORTED_CHANNELS) : null),
                'location_ids' => $orig['location_ids'],
                'school_ids' => $orig['school_ids'],
                'school_group_ids' => $orig['school_group_ids'],
                'starts_on' => $startDate,
                'ends_on' => $endDate,
                'priority' => (int)$orig['priority'],
                'stackable' => (int)$orig['stackable'],
                'combines' => (int)$orig['combines'],
                'max_per_bill' => $orig['max_per_bill'],
                'status' => 'draft',
                'notes' => $orig['notes'],
                'created_by' => (int)$request->user['user_id'],
            ]);
            foreach ($items as $it) {
                Database::insert('promotion_items', ['promotion_id' => $newId] + $it);
            }
            self::event($request, $newId, 'created', ['name' => $newName, 'type' => $orig['type'], 'cloned_from' => $orig['code'], 'cloned_from_id' => $id]);
            Audit::log($request, 'promotion_cloned', 'promotions', $newId, null, ['source_id' => $id, 'source_code' => $orig['code']]);
            return [self::load($newId), $newName . ' saved as a draft', 201];
        }, true);
    }

    /** POST /promotions/preview — the offers a bill like this would get (the same engine as the counter). */
    public function preview(Request $request): void
    {
        $in = new Input($request->body());
        $school = $in->int('school_id', false, 1);
        $loc = $in->int('location_id', false, 1);
        $channel = $in->enum('channel', self::SUPPORTED_CHANNELS, false, 'retail', 'Channel');
        $date = $in->date('date', false) ?? date('Y-m-d');
        $rows = $in->rows('lines', true, 100, 'line');
        $in->done();
        $lines = [];
        foreach ($rows as $i => $r) {
            $vid = (int)($r['variant_id'] ?? 0);
            $v = Stock::variant($vid);
            $item = Database::fetch('SELECT id, category FROM items WHERE id = ?', [(int)$v['item_id']]);
            $rate = isset($r['rate']) && is_numeric($r['rate']) ? (float)$r['rate'] : (float)(Pricing::resolve($vid, $channel, $school)['rate'] ?? 0);
            $lines[] = ['key' => $i, 'variant_id' => $vid, 'item_id' => (int)$item['id'], 'category' => $item['category'], 'qty' => (float)($r['qty'] ?? 1), 'rate' => $rate, 'label' => $v['label']];
        }
        $offers = Promotions::forContext($channel, $loc, $school, $date);
        $res = Promotions::apply($lines, $offers);
        $out = [];
        foreach ($lines as $i => $l) $out[] = $l + $res['lines'][$i] + ['total' => round($l['qty'] * $l['rate'] - $res['lines'][$i]['promo_discount'], 2)];
        Response::success(['lines' => $out, 'applied' => $res['applied'], 'saving' => round(array_sum(array_column($res['applied'], 'benefit')), 2)]);
    }

    public static function load(int $id): array
    {
        $o = Database::fetch('SELECT p.*, u.name AS created_by_name FROM promotions p LEFT JOIN users u ON u.user_id = p.created_by WHERE p.id = ?', [$id]);
        if (!$o) throw AppException::notFound('Offer');
        $o = self::castRows([$o])[0];
        $o['items'] = Cast::rows(Database::fetchAll(
            'SELECT pi.*, i.name AS item_name, ' . Stock::LABEL_SQL . ' AS variant_label FROM promotion_items pi
               LEFT JOIN item_variants v ON v.id = pi.variant_id LEFT JOIN items i ON i.id = COALESCE(v.item_id, pi.item_id) WHERE pi.promotion_id = ? ORDER BY pi.id', [$id]),
            [], [], ['promotion_id', 'item_id', 'variant_id']);
        $o['events'] = Cast::rows(Database::fetchAll('SELECT e.*, u.name AS user_name FROM promotion_events e LEFT JOIN users u ON u.user_id = e.user_id WHERE e.promotion_id = ? ORDER BY e.id DESC', [$id]), [], [], ['user_id']);
        foreach ($o['events'] as &$e) $e['detail'] = $e['detail'] ? json_decode((string)$e['detail'], true) : null;
        unset($e);
        $u = Database::fetch("SELECT COUNT(DISTINCT bl.bill_id) AS bills, COALESCE(SUM(bl.promo_discount),0) AS benefit, COALESCE(SUM(bl.qty),0) AS pieces
                                FROM pos_bill_lines bl JOIN pos_bills b ON b.id = bl.bill_id WHERE bl.promotion_id = ? AND b.status <> 'void'", [$id]);
        $o['use'] = ['bills' => (int)$u['bills'], 'benefit' => round((float)$u['benefit'], 2), 'pieces' => (float)$u['pieces']];
        $o['locked'] = $o['use']['bills'] > 0;
        $o['recent_bills'] = Cast::rows(Database::fetchAll(
            "SELECT b.id, b.bill_no, b.billed_at, b.net_amount, l.name AS location_name,
                    SUM(bl.promo_discount) AS promo_discount, SUM(bl.qty) AS pieces
               FROM pos_bill_lines bl
               JOIN pos_bills b ON b.id = bl.bill_id
               LEFT JOIN locations l ON l.id = b.location_id
              WHERE bl.promotion_id = ? AND b.status <> 'void'
              GROUP BY b.id, b.bill_no, b.billed_at, b.net_amount, l.name
              ORDER BY b.id DESC LIMIT 20",
            [$id]
        ), ['net_amount', 'promo_discount', 'pieces'], [], ['id']);
        return $o;
    }

    private function read(array $body, bool $isUpdate = false, array $priorChannels = []): array
    {
        $in = new Input($body);
        $code = $in->str('code', false, 30, 'Code');
        $type = $in->enum('type', array_keys(Promotions::TYPES), true, null, 'Kind of offer');
        $csv = function (string $key) use ($in): ?string {
            $v = $in->raw($key);
            if ($v === null || $v === '' || $v === []) return null;
            $ids = array_values(array_unique(array_filter(array_map('intval', is_array($v) ? $v : explode(',', (string)$v)))));
            return $ids ? implode(',', $ids) : null;
        };
        $rawChannels = $in->raw('channels');
        $channelsInput = is_array($rawChannels) ? array_values(array_unique(array_map('strval', $rawChannels))) : [];
        $unsupported = array_values(array_diff($channelsInput, self::SUPPORTED_CHANNELS));
        if ($unsupported) {
            $newlyAdded = $isUpdate ? array_values(array_diff($unsupported, $priorChannels)) : $unsupported;
            if ($newlyAdded) {
                throw AppException::validation(['channels' => 'Offers apply to counter channels only (Shops, Stalls, School counters). Unsupported: ' . implode(', ', $newlyAdded)]);
            }
        }
        $channels = array_values(array_intersect($channelsInput, self::CHANNELS));
        $data = [
            'code' => $code !== null ? strtoupper($code) : null,
            'name' => $in->str('name', true, 160, 'Name'),
            'type' => $type,
            'buy_qty' => $in->int('buy_qty', false, 1, 1000, 'Pieces to buy') ?? 1,
            'get_qty' => $in->int('get_qty', false, 0, 1000, 'Pieces given') ?? 0,
            'price' => $in->money('price', false, true, 9999999.99, 'Price'),
            'percent' => $in->num('percent', false, 0.01, 100, 'Percent off'),
            'amount' => $in->money('amount', false, false, 9999999.99, 'Amount off'),
            'channels' => $channels ? implode(',', $channels) : null,
            'location_ids' => $csv('location_ids'), 'school_ids' => $csv('school_ids'), 'school_group_ids' => $csv('school_group_ids'),
            'starts_on' => $in->date('starts_on', true, 'Starts on'),
            'ends_on' => $in->date('ends_on', false, 'Ends on'),
            'priority' => $in->int('priority', false, 0, 9999, 'Priority') ?? 100,
            'stackable' => $in->bool('stackable', false) ? 1 : 0,
            'combines' => $in->bool('combines', false) ? 1 : 0,
            'max_per_bill' => $in->int('max_per_bill', false, 1, 1000, 'Times per bill'),
            'notes' => $in->str('notes', false, 255),
        ];
        $rows = $in->rows('items', true, 200, 'item');
        $in->done();
        $items = [];
        foreach ($rows as $i => $r) {
            $role = in_array($r['role'] ?? 'buy', ['buy', 'get'], true) ? ($r['role'] ?? 'buy') : 'buy';
            $vid = (int)($r['variant_id'] ?? 0) ?: null;
            $iid = (int)($r['item_id'] ?? 0) ?: null;
            $cat = trim((string)($r['category'] ?? '')) ?: null;
            if (!$vid && !$iid && !$cat) throw AppException::validation(["items.$i" => 'Choose an item, a size or a category']);
            if ($vid) Stock::variant($vid);
            if ($iid && !Database::value('SELECT 1 FROM items WHERE id = ?', [$iid])) throw AppException::validation(["items.$i" => 'Item not found']);
            $items[] = ['role' => $role, 'item_id' => $vid ? null : $iid, 'variant_id' => $vid, 'category' => $vid || $iid ? null : mb_substr($cat, 0, 60)];
        }
        if (!array_filter($items, fn($i) => $i['role'] === 'buy')) throw AppException::validation(['items' => 'Add the items the offer is on']);
        $hasGet = (bool)array_filter($items, fn($i) => $i['role'] === 'get');
        if ($data['ends_on'] && $data['ends_on'] < $data['starts_on']) throw AppException::validation(['ends_on' => 'Ends before it starts']);
        $err = match ($type) {
            'percent' => $data['percent'] ? null : ['percent' => 'Enter the percent off'],
            'amount' => $data['amount'] ? null : ['amount' => 'Enter the amount off each piece'],
            'qty_price' => $data['price'] !== null ? null : ['price' => 'Enter the price per piece'],
            'fixed_n' => $data['buy_qty'] < 2 ? ['buy_qty' => 'An "N for a price" offer is on 2 or more pieces'] : ($data['price'] ? null : ['price' => 'Enter the price of the group']),
            'bxgy' => $data['get_qty'] < 1 ? ['get_qty' => 'How many are free?'] : null,
            'mix_match' => !$data['price'] ? ['price' => 'Enter the price of the group'] : ($hasGet && $data['get_qty'] < 1 ? ['get_qty' => 'How many of the second part?'] : null),
            default => null,
        };
        if ($err) throw AppException::validation($err);
        // Only the figures the type uses are kept.
        if (!in_array($type, ['qty_price', 'fixed_n', 'mix_match'], true)) $data['price'] = null;
        if ($type !== 'percent') $data['percent'] = null;
        if ($type !== 'amount') $data['amount'] = null;
        if (!in_array($type, ['bxgy', 'mix_match'], true)) $data['get_qty'] = 0;
        return [$data, $items];
    }

    private static function itemsKey(array $items): string
    {
        $k = array_map(fn($i) => implode('|', [$i['role'], (int)($i['item_id'] ?? 0), (int)($i['variant_id'] ?? 0), mb_strtolower((string)($i['category'] ?? ''))]), $items);
        sort($k);
        return implode(';', $k);
    }

    private static function event(Request $request, int $id, string $event, array $detail): void
    {
        Database::insert('promotion_events', ['promotion_id' => $id, 'event' => $event, 'detail' => json_encode($detail, JSON_UNESCAPED_UNICODE), 'user_id' => (int)$request->user['user_id']]);
    }

    private static function castRows(array $rows): array
    {
        foreach ($rows as &$r) {
            $r['type_label'] = Promotions::TYPES[$r['type']] ?? $r['type'];
            foreach (['channels', 'location_ids', 'school_ids', 'school_group_ids'] as $k) {
                $r[$k] = $r[$k] !== null && $r[$k] !== '' ? ($k === 'channels' ? explode(',', $r[$k]) : array_map('intval', explode(',', $r[$k]))) : [];
            }
        }
        unset($r);
        return Cast::rows($rows, ['price', 'percent', 'amount', 'benefit'], ['stackable', 'combines'], ['buy_qty', 'get_qty', 'priority', 'max_per_bill', 'version', 'created_by', 'bills', 'item_rules']);
    }
}
