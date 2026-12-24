<?php
declare(strict_types=1);

/**
 * MD-05 Price Rules — one pricing engine across retail, school stalls,
 * wholesale and online (Pricing). Checks (blueprint MD-05):
 *   • overlapping rules need a clear precedence — Pricing::resolve() applies a
 *     fixed order, and Preview shows which rule wins for a sale
 *   • expired prices never sell at zero — no rule and no base rate is "no price"
 *   • rate changes are permissioned (prices.manage) and audited with a note
 */
class PriceRuleController
{
    private const SORTABLE = ['name' => 'r.name', 'item' => 'i.name', 'channel' => 'r.channel', 'rate' => 'r.rate', 'start' => 'r.valid_from', 'end' => '(r.valid_to IS NULL) ASC, r.valid_to', 'priority' => 'r.priority'];
    private const FLOATS = ['rate', 'min_qty', 'discount_cap'];

    // GET /price-rules?group=retail|b2b|online&status=&item_id=&school_id=&school_group_id=&party_id=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $group = (string)$request->query('group', '');
        if ($group === 'retail') $where .= " AND r.channel IN ('retail','stall','all')";
        if ($group === 'b2b') $where .= " AND r.channel IN ('b2b','school')";
        if ($group === 'online') $where .= " AND r.channel = 'online'";
        $status = (string)$request->query('status', '');
        $today = date('Y-m-d');
        if ($status === 'current') { $where .= ' AND r.is_active = 1 AND r.valid_from <= ? AND (r.valid_to IS NULL OR r.valid_to >= ?)'; array_push($params, $today, $today); }
        if ($status === 'expired') { $where .= ' AND (r.valid_to < ? OR r.is_active = 0)'; $params[] = $today; }
        if ($item = (int)$request->query('item_id', 0)) { $where .= ' AND r.item_id = ?'; $params[] = $item; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND r.school_id = ?'; $params[] = $sid; }
        if ($sgid = (int)$request->query('school_group_id', 0)) { $where .= ' AND r.school_group_id = ?'; $params[] = $sgid; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND r.party_id = ?'; $params[] = $pid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (r.name LIKE ? OR i.name LIKE ? OR i.sku LIKE ? OR s.name LIKE ? OR sg.name LIKE ? OR p.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            "r.*, i.sku, i.name AS item_name, i.uom, v.size, s.name AS school_name, sg.name AS school_group_name, p.name AS party_name, u.name AS approved_by_name,
             (r.is_active = 1 AND r.valid_from <= CURDATE() AND (r.valid_to IS NULL OR r.valid_to >= CURDATE())) AS is_current",
            'FROM price_rules r JOIN items i ON i.id = r.item_id LEFT JOIN item_variants v ON v.id = r.variant_id
             LEFT JOIN schools s ON s.id = r.school_id LEFT JOIN school_groups sg ON sg.id = r.school_group_id LEFT JOIN parties p ON p.id = r.party_id LEFT JOIN users u ON u.user_id = r.approved_by' . $where,
            $params, self::SORTABLE, 'start', 'desc');
        $counts = Database::fetch("SELECT COUNT(*) AS a, SUM(channel IN ('retail','stall','all')) AS r, SUM(channel IN ('b2b','school')) AS b, SUM(channel = 'online') AS o FROM price_rules");
        Response::paginated(Cast::rows($rows, self::FLOATS, ['tax_included', 'is_active', 'is_current'], ['item_id', 'variant_id', 'school_id', 'school_group_id', 'party_id', 'priority', 'version']), $pg, 200, [
            'summary' => ['counts' => ['all' => (int)$counts['a'], 'retail' => (int)$counts['r'], 'b2b' => (int)$counts['b'], 'online' => (int)$counts['o']]],
        ]);
    }

    // GET /price-rules/{id} — one rule, for its edit page.
    public function show(Request $request): void
    {
        $row = Database::fetch(
            "SELECT r.*, i.sku, i.name AS item_name, i.uom, v.size, s.name AS school_name, sg.name AS school_group_name, p.name AS party_name, u.name AS approved_by_name,
                    (r.is_active = 1 AND r.valid_from <= CURDATE() AND (r.valid_to IS NULL OR r.valid_to >= CURDATE())) AS is_current
               FROM price_rules r JOIN items i ON i.id = r.item_id LEFT JOIN item_variants v ON v.id = r.variant_id
               LEFT JOIN schools s ON s.id = r.school_id LEFT JOIN school_groups sg ON sg.id = r.school_group_id LEFT JOIN parties p ON p.id = r.party_id LEFT JOIN users u ON u.user_id = r.approved_by
              WHERE r.id = ?", [(int)$request->param('id')]);
        if (!$row) throw AppException::notFound('Price rule');
        $out = Cast::row($row, self::FLOATS, ['tax_included', 'is_active', 'is_current'], ['item_id', 'variant_id', 'school_id', 'school_group_id', 'party_id', 'priority', 'version']);
        if (Permission::canAny($request->user, ['costing.view', 'stock.valuation', 'reports.financial'])) {
            $out['unit_cost'] = self::ruleUnitCost((int)$out['item_id'], $out['variant_id']);
        }
        Response::success($out);
    }

    // POST /price-rules
    public function store(Request $request): void
    {
        $data = $this->read($request);
        $row = Database::transaction(function () use ($request, $data) {
            $data['approved_by'] = (int)$request->user['user_id'];
            $id = Database::insert('price_rules', $data);
            Audit::log($request, 'price_rule_created', 'price_rules', $id, null, $data);
            return Database::fetch('SELECT * FROM price_rules WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, self::FLOATS, ['tax_included', 'is_active']), 'Price rule saved', 201);
    }

    // PUT /price-rules/{id}  { …, note }
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = $this->read($request);
        $note = (new Input($request->body()))->str('note', false, 255);
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $note, $loaded) {
            $row = Database::fetch('SELECT * FROM price_rules WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Price rule');
            EditVersion::assert($row, $loaded, 'Price rule ' . $row['name']);
            [$old, $new] = Audit::diff($row, $data);
            if (isset($new['rate']) && !$note) throw AppException::validation(['note' => 'Say why the rate is changing (audit note)']);
            if ($new) {
                $data['approved_by'] = (int)$request->user['user_id'];
                EditVersion::update('price_rules', $data, $id, (int)$row['version'], 'Price rule ' . $row['name']);
                Audit::log($request, 'price_rule_changed', 'price_rules', $id, $old, $new + ['note' => $note]);
            }
            return Database::fetch('SELECT * FROM price_rules WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, self::FLOATS, ['tax_included', 'is_active']), 'Price rule saved');
    }

    /** POST /price-rules/bulk-preview { ids: [], percent, min_rate? } — preview new rates, deltas and cost alerts before committing. */
    public function bulkPreview(Request $request): void
    {
        $in = new Input($request->body());
        $ids = $in->ids('ids', true, 500, 'rule');
        $pct = $in->num('percent', true, -90, 500, 'Percent');
        $minRate = $in->money('min_rate', false, false, 9999999.99, 'Minimum rate');
        $in->done();
        $rows = Database::fetchAll(
            'SELECT r.id, r.version, r.name, r.item_id, r.variant_id, r.channel, r.rate, i.name AS item_name, v.size
               FROM price_rules r JOIN items i ON i.id = r.item_id LEFT JOIN item_variants v ON v.id = r.variant_id
              WHERE r.id IN (' . Database::placeholders($ids) . ')
              ORDER BY r.id',
            $ids
        );
        if (count($rows) !== count(array_unique($ids))) {
            throw AppException::validation(['ids' => 'Some selected price rules do not exist']);
        }
        $canCost = Permission::canAny($request->user, ['costing.view', 'stock.valuation', 'reports.financial']);
        $out = [];
        foreach ($rows as $r) {
            $old = (float)$r['rate'];
            $new = self::computeBulkRate($old, $pct, $minRate);
            $cost = $canCost ? self::ruleUnitCost((int)$r['item_id'], $r['variant_id'] !== null ? (int)$r['variant_id'] : null) : null;
            $out[] = [
                'id' => (int)$r['id'],
                'version' => (int)$r['version'],
                'name' => $r['name'],
                'item' => $r['item_name'] . ($r['size'] ? ' · ' . $r['size'] : ''),
                'channel' => $r['channel'],
                'old_rate' => $old,
                'new_rate' => $new,
                'delta' => round($new - $old, 2),
                'unit_cost' => $cost,
                'below_cost' => $cost !== null && $new < $cost - 0.004,
            ];
        }
        Response::success(['rows' => $out, 'percent' => $pct, 'min_rate' => $minRate]);
    }

    /**
     * POST /price-rules/bulk  { ids: [], percent: 5, min_rate?, note } — Bulk update: raise or
     * lower the selected rules' rates with a ₹0.01+ floor and per-rule audit trail.
     */
    public function bulk(Request $request): void
    {
        $in = new Input($request->body());
        $ids = $in->ids('ids', true, 500, 'rule');
        $pct = $in->num('percent', true, -90, 500, 'Percent');
        $minRate = $in->money('min_rate', false, false, 9999999.99, 'Minimum rate');
        $note = $in->str('note', true, 255, 'Reason');
        $in->done();
        $versions = $request->body()['versions'] ?? null;
        Idempotency::run($request, 'price_rules.bulk', function () use ($request, $ids, $pct, $minRate, $note, $versions) {
            $rows = Database::fetchAll('SELECT id, name, rate, version FROM price_rules WHERE id IN (' . Database::placeholders($ids) . ') ORDER BY id FOR UPDATE', $ids);
            if (count($rows) !== count(array_unique($ids))) {
                throw AppException::validation(['ids' => 'Some selected price rules do not exist']);
            }
            $changes = [];
            foreach ($rows as $r) {
                $version = EditVersion::fromSet($versions, (int)$r['id']);
                if ($versions !== null && $version === null) throw AppException::validation(['versions' => 'Preview changes for every selected rule']);
                EditVersion::assert($r, $version, 'Price rule ' . $r['name']);
                $old = (float)$r['rate'];
                $new = self::computeBulkRate($old, $pct, $minRate);
                Database::execute('UPDATE price_rules SET rate = ?, approved_by = ?, version = version + 1 WHERE id = ?', [$new, (int)$request->user['user_id'], $r['id']]);
                Audit::log($request, 'price_rule_changed', 'price_rules', (int)$r['id'], ['rate' => $old], ['rate' => $new, 'note' => $note, 'bulk_percent' => $pct]);
                $changes[] = ['id' => (int)$r['id'], 'old_rate' => $old, 'new_rate' => $new];
            }
            Audit::log($request, 'price_rules_bulk_update', 'price_rules', null, null, ['ids' => $ids, 'percent' => $pct, 'min_rate' => $minRate, 'note' => $note, 'changes' => $changes]);
            return [['updated' => count($rows), 'changes' => $changes], count($rows) . ' price rules updated'];
        });
    }

    // GET /price-rules/{id}/history
    public function history(Request $request): void
    {
        $id = (int)$request->param('id');
        if (!Database::value('SELECT 1 FROM price_rules WHERE id = ?', [$id])) throw AppException::notFound('Price rule');
        $rows = Database::fetchAll(
            "SELECT a.id, a.action, a.old_value AS old_values, a.new_value AS new_values, a.created_at, u.name AS user_name
               FROM audit_log a LEFT JOIN users u ON u.user_id = a.user_id
              WHERE a.entity = 'price_rules' AND a.entity_id = ?
              ORDER BY a.id DESC LIMIT 50",
            [$id]
        );
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['old_values'] = $r['old_values'] ? json_decode((string)$r['old_values'], true) : null;
            $r['new_values'] = $r['new_values'] ? json_decode((string)$r['new_values'], true) : null;
        }
        unset($r);
        Response::success($rows);
    }

    // POST /price-rules/{id}/clone { name?, channel?, school_id?, school_group_id?, party_id?, valid_from?, valid_to?, percent? }
    public function cloneRule(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $name = $in->str('name', false, 120, 'Price list name');
        $channel = $in->enum('channel', array_keys(Pricing::CHANNELS), false, null, 'Channel');
        $hasSchool = $in->has('school_id');
        $schoolId = $in->int('school_id', false, 1);
        $hasGroup = $in->has('school_group_id');
        $groupId = $in->int('school_group_id', false, 1);
        $hasParty = $in->has('party_id');
        $partyId = $in->int('party_id', false, 1);
        $validFrom = $in->date('valid_from', false, 'Valid from');
        $validTo = $in->date('valid_to', false, 'Valid to');
        $pct = $in->num('percent', false, -90, 500, 'Percent adjustment');
        $in->done();
        Idempotency::run($request, 'price_rules.clone', function () use ($request, $id, $name, $channel, $hasSchool, $schoolId, $hasGroup, $groupId, $hasParty, $partyId, $validFrom, $validTo, $pct) {
            $src = Database::fetch('SELECT * FROM price_rules WHERE id = ? FOR UPDATE', [$id]);
            if (!$src) throw AppException::notFound('Price rule');
            $targetSchool = $hasSchool ? $schoolId : ($hasGroup && $groupId ? null : ($src['school_id'] !== null ? (int)$src['school_id'] : null));
            $targetGroup = $hasGroup ? $groupId : ($hasSchool && $schoolId ? null : ($src['school_group_id'] !== null ? (int)$src['school_group_id'] : null));
            if ($targetSchool && $targetGroup) throw AppException::validation(['school_group_id' => 'Choose one school or a school group, not both']);
            if ($targetGroup && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$targetGroup])) throw AppException::validation(['school_group_id' => 'School group not found']);
            $from = $validFrom ?? max(date('Y-m-d'), (string)$src['valid_from']);
            $to = $validTo ?? ($src['valid_to'] && $src['valid_to'] >= $from ? $src['valid_to'] : null);
            if ($to && $to < $from) throw AppException::validation(['valid_to' => 'Valid to is before valid from']);
            $rate = $pct !== null ? self::computeBulkRate((float)$src['rate'], $pct, null) : (float)$src['rate'];
            $data = [
                'name' => $name ?: mb_substr($src['name'] . ' (Copy)', 0, 120),
                'item_id' => (int)$src['item_id'],
                'variant_id' => $src['variant_id'] !== null ? (int)$src['variant_id'] : null,
                'channel' => $channel ?? $src['channel'],
                'school_id' => $targetSchool,
                'school_group_id' => $targetGroup,
                'party_id' => $hasParty ? $partyId : ($src['party_id'] !== null ? (int)$src['party_id'] : null),
                'rate' => $rate,
                'min_qty' => (float)$src['min_qty'],
                'discount_cap' => $src['discount_cap'],
                'valid_from' => $from,
                'valid_to' => $to,
                'tax_included' => (int)$src['tax_included'],
                'priority' => (int)$src['priority'],
                'approved_by' => (int)$request->user['user_id'],
                'is_active' => 1,
            ];
            $newId = Database::insert('price_rules', $data);
            Audit::log($request, 'price_rule_cloned', 'price_rules', $newId, null, $data + ['cloned_from_id' => $id]);
            $row = Database::fetch('SELECT * FROM price_rules WHERE id = ?', [$newId]);
            return [Cast::row($row, self::FLOATS, ['tax_included', 'is_active'], ['item_id', 'variant_id', 'school_id', 'school_group_id', 'party_id', 'priority', 'version']), 'Price rule cloned', 201];
        });
    }

    // POST /price-rules/clone-list { ids: [], name_suffix?, channel?, school_id?, school_group_id?, party_id?, valid_from?, valid_to?, percent? }
    public function cloneList(Request $request): void
    {
        $in = new Input($request->body());
        $ids = $in->ids('ids', true, 500, 'rule');
        $suffix = $in->str('name_suffix', false, 40) ?? ' (Copy)';
        $channel = $in->enum('channel', array_keys(Pricing::CHANNELS), false, null, 'Channel');
        $hasSchool = $in->has('school_id');
        $schoolId = $in->int('school_id', false, 1);
        $hasGroup = $in->has('school_group_id');
        $groupId = $in->int('school_group_id', false, 1);
        $hasParty = $in->has('party_id');
        $partyId = $in->int('party_id', false, 1);
        $validFrom = $in->date('valid_from', false, 'Valid from');
        $validTo = $in->date('valid_to', false, 'Valid to');
        $pct = $in->num('percent', false, -90, 500, 'Percent adjustment');
        $in->done();
        if ($schoolId && $groupId) throw AppException::validation(['school_group_id' => 'Choose one school or a school group, not both']);
        if ($groupId && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$groupId])) throw AppException::validation(['school_group_id' => 'School group not found']);
        Idempotency::run($request, 'price_rules.clone_list', function () use ($request, $ids, $suffix, $channel, $hasSchool, $schoolId, $hasGroup, $groupId, $hasParty, $partyId, $validFrom, $validTo, $pct) {
            $rows = Database::fetchAll('SELECT * FROM price_rules WHERE id IN (' . Database::placeholders($ids) . ') FOR UPDATE', $ids);
            if (count($rows) !== count(array_unique($ids))) {
                throw AppException::validation(['ids' => 'Some selected price rules do not exist']);
            }
            $outIds = [];
            foreach ($rows as $src) {
                $from = $validFrom ?? max(date('Y-m-d'), (string)$src['valid_from']);
                $to = $validTo ?? ($src['valid_to'] && $src['valid_to'] >= $from ? $src['valid_to'] : null);
                if ($to && $to < $from) throw AppException::validation(['valid_to' => 'Valid to is before valid from']);
                $rate = $pct !== null ? self::computeBulkRate((float)$src['rate'], $pct, null) : (float)$src['rate'];
                $targetSchool = $hasSchool ? $schoolId : ($hasGroup && $groupId ? null : ($src['school_id'] !== null ? (int)$src['school_id'] : null));
                $targetGroup = $hasGroup ? $groupId : ($hasSchool && $schoolId ? null : ($src['school_group_id'] !== null ? (int)$src['school_group_id'] : null));
                $data = [
                    'name' => mb_substr($src['name'] . $suffix, 0, 120),
                    'item_id' => (int)$src['item_id'],
                    'variant_id' => $src['variant_id'] !== null ? (int)$src['variant_id'] : null,
                    'channel' => $channel ?? $src['channel'],
                    'school_id' => $targetSchool,
                    'school_group_id' => $targetGroup,
                    'party_id' => $hasParty ? $partyId : ($src['party_id'] !== null ? (int)$src['party_id'] : null),
                    'rate' => $rate,
                    'min_qty' => (float)$src['min_qty'],
                    'discount_cap' => $src['discount_cap'],
                    'valid_from' => $from,
                    'valid_to' => $to,
                    'tax_included' => (int)$src['tax_included'],
                    'priority' => (int)$src['priority'],
                    'approved_by' => (int)$request->user['user_id'],
                    'is_active' => 1,
                ];
                $newId = Database::insert('price_rules', $data);
                Audit::log($request, 'price_rule_cloned', 'price_rules', $newId, null, $data + ['cloned_from_id' => (int)$src['id']]);
                $outIds[] = $newId;
            }
            return [['created' => count($outIds), 'ids' => $outIds], count($outIds) . ' price rule(s) cloned', 201];
        });
    }

    // GET /price-rules/preview?variant_id=&channel=&school_id=&party_id=&qty=&date=
    public function preview(Request $request): void
    {
        $in = new Input([
            'variant_id' => $request->query('variant_id'), 'channel' => $request->query('channel'),
            'school_id' => $request->query('school_id'), 'party_id' => $request->query('party_id'),
            'qty' => $request->query('qty', '1'), 'item_qty' => $request->query('item_qty'), 'date' => $request->query('date'),
        ]);
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
        $channel = $in->enum('channel', array_keys(Pricing::CHANNELS), true, null, 'Channel');
        $sid = $in->int('school_id', false, 1);
        $pid = $in->int('party_id', false, 1);
        $qty = $in->num('qty', false, 0) ?? 1;
        $itemQty = $in->num('item_qty', false, 0);   // all sizes of the item on the same bill
        $date = $in->date('date', false);
        $in->done();
        if ($itemQty !== null && $itemQty > $qty && Pricing::poolSizes() && !Pricing::sizePriced([(int)Stock::variant($vid)['item_id']])) $qty = $itemQty;
        $price = Pricing::resolve($vid, $channel, $sid, $pid, $qty, $date);
        $extra = [];
        $variant = Stock::variant($vid);
        if (Permission::canAny($request->user, ['costing.view', 'stock.valuation', 'reports.financial'])) {
            $extra['unit_cost'] = self::ruleUnitCost((int)$variant['item_id'], $vid);
        }
        Response::success(['variant' => $variant['label'], 'price' => $price] + $extra, $price ? 'Price found' : 'No current price');
    }

    private static function computeBulkRate(float $old, float $pct, ?float $minRate): float
    {
        $raw = $old * (1 + $pct / 100);
        $rounded = $raw >= 1.0 ? round($raw) : round($raw, 2);
        $floor = $minRate !== null ? max(0.01, $minRate) : 0.01;
        return round(max($floor, $rounded), 2);
    }

    private static function ruleUnitCost(int $itemId, ?int $variantId): ?float
    {
        if ($variantId) {
            $c = Valuation::avgCost($variantId);
            if ($c !== null) return round($c, 2);
            $std = Database::value('SELECT standard_cost FROM item_variants WHERE id = ?', [$variantId]);
            return $std !== null ? round((float)$std, 2) : null;
        }
        $vids = array_map('intval', Database::fetchColumn('SELECT id FROM item_variants WHERE item_id = ? AND is_active = 1', [$itemId]));
        if (!$vids) return null;
        $costs = array_values(array_filter(Valuation::costs($vids), fn($v) => $v !== null));
        if ($costs) return round(array_sum($costs) / count($costs), 2);
        $std = Database::value('SELECT AVG(standard_cost) FROM item_variants WHERE item_id = ? AND standard_cost IS NOT NULL', [$itemId]);
        return $std !== null ? round((float)$std, 2) : null;
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $data = [
            'name'            => $in->str('name', true, 120, 'Price list name'),
            'item_id'         => $in->int('item_id', true, 1, PHP_INT_MAX, 'Item'),
            'variant_id'      => $in->int('variant_id', false, 1),
            'channel'         => $in->enum('channel', array_keys(Pricing::CHANNELS), true, null, 'Channel'),
            'school_id'       => $in->int('school_id', false, 1),
            'school_group_id' => $in->int('school_group_id', false, 1),
            'party_id'        => $in->int('party_id', false, 1),
            'rate'            => $in->money('rate', true, false, 9999999.99, 'Price per unit'),
            'min_qty'         => $in->num('min_qty', false, 0) ?? 0,
            'discount_cap'    => $in->num('discount_cap', false, 0, 100),
            'valid_from'      => $in->date('valid_from', true, 'Valid from'),
            'valid_to'        => $in->date('valid_to', false),
            'tax_included'    => $in->bool('tax_included', true) ? 1 : 0,
            'priority'        => $in->int('priority', false, 1, 9999) ?? 100,
            'is_active'       => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        if ($data['valid_to'] && $data['valid_to'] < $data['valid_from']) throw AppException::validation(['valid_to' => 'Valid to is before valid from']);
        if ($data['school_id'] && $data['school_group_id']) throw AppException::validation(['school_group_id' => 'Choose one school or a school group, not both']);
        if ($data['school_group_id'] && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$data['school_group_id']])) throw AppException::validation(['school_group_id' => 'School group not found']);
        if (!Database::value('SELECT 1 FROM items WHERE id = ?', [$data['item_id']])) throw AppException::validation(['item_id' => 'Item not found']);
        if ($data['variant_id'] && !Database::value('SELECT 1 FROM item_variants WHERE id = ? AND item_id = ?', [$data['variant_id'], $data['item_id']])) {
            throw AppException::validation(['variant_id' => 'That size does not belong to the item']);
        }
        return $data;
    }
}
