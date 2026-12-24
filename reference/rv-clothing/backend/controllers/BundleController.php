<?php
declare(strict_types=1);

/**
 * MD-06 Sets & Packages (database/005_pos_students.sql).
 *
 * Meeting 2: "a chudidar is sold as a set for a size; we price the set and also each piece; the
 * hostel essentials come as low / medium / high packages, or singly". A bundle has one price and a
 * list of parts (variant × qty). At the counter the set is scanned (its own barcode) or picked; the
 * bill carries each part as a normal line, the set price shared out over the parts, so stock,
 * sales by item and GST all work as for single pieces.
 */
class BundleController
{
    private const SORT = ['name' => 'b.name', 'code' => 'b.code', 'price' => 'b.price'];
    private const COST_PERMISSIONS = ['packages.build', 'stock.valuation', 'costing.view', 'reports.financial'];

    // GET /bundles?kind=&school_id=&active=1&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $active = (string)$request->query('active', '1');
        if ($active === '1') $where .= ' AND b.is_active = 1';
        if ($active === '0') $where .= ' AND b.is_active = 0';
        $kind = (string)$request->query('kind', '');
        if (in_array($kind, ['set', 'package'], true)) { $where .= ' AND b.kind = ?'; $params[] = $kind; }
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND (b.school_id = ? OR b.school_group_id = (SELECT group_id FROM schools WHERE id = ?))'; $params[] = $sch; $params[] = $sch; }
        if ($grp = (int)$request->query('school_group_id', 0)) { $where .= ' AND b.school_group_id = ?'; $params[] = $grp; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (b.name LIKE ? OR b.code LIKE ? OR b.barcode = ?)'; array_push($params, "%$search%", "%$search%", $search); }
        [$rows, $pg] = ListQuery::run($request,
            "b.*, s.name AS school_name, sg.name AS school_group_name, (SELECT COUNT(*) FROM bundle_items bi WHERE bi.bundle_id = b.id) AS part_count,
             (SELECT GROUP_CONCAT(CONCAT(TRIM(TRAILING '.000' FROM bi.qty), ' × ', i.name, IF(v.size IS NULL OR v.size = '', '', CONCAT(' ', v.size))) SEPARATOR ', ')
                FROM bundle_items bi JOIN item_variants v ON v.id = bi.variant_id JOIN items i ON i.id = v.item_id WHERE bi.bundle_id = b.id) AS parts_text",
            'FROM bundles b LEFT JOIN schools s ON s.id = b.school_id LEFT JOIN school_groups sg ON sg.id = b.school_group_id' . $where, $params, self::SORT, 'name');
        $c = Database::fetch("SELECT COALESCE(SUM(kind = 'set' AND is_active = 1),0) AS s, COALESCE(SUM(kind = 'package' AND is_active = 1),0) AS p FROM bundles");
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => ['counts' => ['set' => (int)$c['s'], 'package' => (int)$c['p']]]]);
    }

    // GET /bundles/{id}
    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id'), $request->user));
    }

    // POST /bundles { code?, name, kind, tier?, school_id?, size?, barcode?, price, parts: [{variant_id, qty}] }
    public function store(Request $request): void
    {
        [$data, $parts] = $this->read($request->body());
        Idempotency::run($request, 'bundles.create', function () use ($request, $data, $parts) {
            $data['code'] = $data['code'] ?: Sequence::next('bundle');
            $this->assertUnique($data, null);
            $id = Database::insert('bundles', $data);
            foreach ($parts as $p) Database::insert('bundle_items', ['bundle_id' => $id] + $p);
            if ($data['stocked']) self::packageVariant($id);
            Audit::log($request, 'bundle_created', 'bundles', $id, null, $data + ['parts' => $parts]);
            return [self::load($id, $request->user), $data['name'] . ' saved', 201];
        });
    }

    // PUT /bundles/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        [$data, $parts] = $this->read($request->body());
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $parts, $loaded) {
            $row = Database::fetch('SELECT * FROM bundles WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Set / package');
            EditVersion::assert($row, $loaded, $row['name']);
            if (!$data['code']) $data['code'] = $row['code'];
            $this->assertUnique($data, $id);
            $oldParts = Database::fetchAll('SELECT variant_id, qty FROM bundle_items WHERE bundle_id = ? ORDER BY variant_id', [$id]);
            // Packages already assembled hold their contents: the contents cannot change, nor can it stop being stocked, while any are in stock.
            $held = $row['variant_id'] ? (float)Database::value('SELECT COALESCE(SUM(on_hand + in_transit),0) FROM stock_balances WHERE variant_id = ?', [(int)$row['variant_id']]) : 0.0;
            $newParts = $parts;
            usort($newParts, fn($a, $b) => $a['variant_id'] <=> $b['variant_id']);
            $same = array_map(fn($p) => [(int)$p['variant_id'], round((float)$p['qty'], 3)], $oldParts) == array_map(fn($p) => [(int)$p['variant_id'], round((float)$p['qty'], 3)], $newParts);
            if ($held > 0 && (!$same || !$data['stocked'])) throw AppException::businessRule(Stock::fmt($held) . ' of this package are assembled: unpack them before changing what is in it.');
            EditVersion::update('bundles', $data, $id, (int)$row['version'], $row['name']);
            Database::execute('DELETE FROM bundle_items WHERE bundle_id = ?', [$id]);
            foreach ($parts as $p) Database::insert('bundle_items', ['bundle_id' => $id] + $p);
            if ($data['stocked']) self::packageVariant($id);
            [$old, $new] = Audit::diff($row, $data);
            Audit::log($request, 'bundle_updated', 'bundles', $id, $old + ['parts' => $oldParts], $new + ['parts' => $parts]);
            return self::load($id, $request->user);
        });
        Response::success($row, 'Saved');
    }

    /** Active bundles for the POS catalog: price, barcode and parts, limited by the parts' stock at the location. */
    public static function forCatalog(array $variants): array
    {
        $rows = Database::fetchAll("SELECT b.id, b.code, b.name, b.kind, b.tier, b.school_id, b.school_group_id, b.size, b.barcode, b.price, b.stocked, b.variant_id FROM bundles b WHERE b.is_active = 1 ORDER BY b.name");
        $parts = [];
        foreach (Database::fetchAll('SELECT bi.bundle_id, bi.variant_id, bi.qty FROM bundle_items bi JOIN bundles b ON b.id = bi.bundle_id WHERE b.is_active = 1') as $p) {
            $parts[(int)$p['bundle_id']][] = ['variant_id' => (int)$p['variant_id'], 'qty' => (float)$p['qty']];
        }
        $out = [];
        foreach ($rows as $b) {
            $bp = $parts[(int)$b['id']] ?? [];
            if (!$bp) continue;
            // A stocked package sells as itself: what is assembled here (brief v2 S3).
            if ((int)$b['stocked'] && $b['variant_id']) {
                if (!isset($variants[(int)$b['variant_id']])) continue;
                $out[] = Cast::row($b, ['price'], ['stocked'], ['id', 'school_id', 'school_group_id', 'variant_id']) + ['parts' => $bp, 'available' => (int)floor((float)$variants[(int)$b['variant_id']]['available'])];
                continue;
            }
            $avail = INF;
            $ok = true;
            foreach ($bp as $p) {
                $v = $variants[$p['variant_id']] ?? null;
                if (!$v || (!$v['price_breaks'] && !(array)$v['school_prices'])) { $ok = false; break; }
                if ($v['stock_tracked']) $avail = min($avail, floor((float)$v['available'] / $p['qty']));
            }
            if (!$ok) continue;   // a part with no price cannot be sold, so neither can the set
            $out[] = Cast::row($b, ['price'], ['stocked'], ['id', 'school_id', 'school_group_id', 'variant_id']) + ['parts' => $bp, 'available' => $avail === INF ? 9999 : (int)$avail];
        }
        return $out;
    }

    public static function eligible(array $bundle, ?int $schoolId, ?int $schoolGroup): bool
    {
        return ($bundle['school_id'] === null || (int)$bundle['school_id'] === $schoolId)
            && ($bundle['school_group_id'] === null || (int)$bundle['school_group_id'] === $schoolGroup);
    }

    public static function load(int $id, ?array $user = null): array
    {
        $b = Database::fetch('SELECT b.*, s.name AS school_name, sg.name AS school_group_name, pv.variant_sku AS package_sku, pv.barcode AS package_barcode FROM bundles b LEFT JOIN schools s ON s.id = b.school_id
                                LEFT JOIN school_groups sg ON sg.id = b.school_group_id LEFT JOIN item_variants pv ON pv.id = b.variant_id WHERE b.id = ?', [$id]);
        if (!$b) throw AppException::notFound('Set / package');
        $b = self::cast([$b])[0];
        $b['parts'] = Cast::rows(Database::fetchAll(
            'SELECT bi.variant_id, bi.qty, v.variant_sku, v.size, v.tier, i.name AS item_name, i.uom, i.tax_rate, ' . Stock::LABEL_SQL . ' AS label
               FROM bundle_items bi JOIN item_variants v ON v.id = bi.variant_id JOIN items i ON i.id = v.item_id WHERE bi.bundle_id = ? ORDER BY i.name, v.sort_order', [$id]), ['qty', 'tax_rate'], [], ['variant_id']);
        foreach ($b['parts'] as &$p) {
            $pr = Pricing::resolve($p['variant_id'], 'retail', $b['school_id']);
            $p['single_rate'] = $pr['rate'] ?? null;
        }
        unset($p);
        $b['parts_value'] = round(array_sum(array_map(fn($p) => ($p['single_rate'] ?? 0) * $p['qty'], $b['parts'])), 2);
        $b['saving'] = round($b['parts_value'] - (float)$b['price'], 2);
        $b['mixed_tax_rate'] = $b['parts'] ? (float)max(array_column($b['parts'], 'tax_rate')) : 0.0;
        // A stocked package: where its packages are, and the last assemblies.
        $b['stock'] = $b['variant_id'] ? Cast::rows(Database::fetchAll(
            'SELECT b.location_id, l.name AS location_name, SUM(b.on_hand) AS on_hand FROM stock_balances b JOIN locations l ON l.id = b.location_id
              WHERE b.variant_id = ? GROUP BY b.location_id, l.name HAVING SUM(b.on_hand) <> 0 ORDER BY l.name', [(int)$b['variant_id']]), ['on_hand'], [], ['location_id']) : [];
        $b['builds'] = Cast::rows(Database::fetchAll('SELECT pb.*, l.name AS location_name, u.name AS by_name FROM package_builds pb JOIN locations l ON l.id = pb.location_id
              LEFT JOIN users u ON u.user_id = pb.created_by WHERE pb.bundle_id = ? ORDER BY pb.id DESC LIMIT 20', [$id]), ['unit_cost', 'total_cost'], [], ['location_id', 'qty']);
        if (!Permission::canAny($user, self::COST_PERMISSIONS)) {
            foreach ($b['builds'] as &$build) unset($build['unit_cost'], $build['total_cost']);
            unset($build);
        }
        return $b;
    }

    // GET /bundles/lookup?q=&barcode=&school_id=&location_id=
    public function lookup(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        $barcode = trim((string)$request->query('barcode', ''));
        $schoolId = (int)$request->query('school_id', 0) ?: null;
        $locId = (int)$request->query('location_id', 0) ?: null;
        if ($locId) Scope::assert($request, $locId);
        $params = [];
        $where = ' WHERE b.is_active = 1';
        if ($barcode !== '') {
            $where .= ' AND (b.barcode = ? OR pv.barcode = ?)';
            array_push($params, $barcode, $barcode);
        } elseif ($q !== '') {
            $where .= ' AND (b.barcode = ? OR pv.barcode = ? OR b.code = ? OR b.name LIKE ?)';
            array_push($params, $q, $q, strtoupper($q), "%$q%");
        }
        if ($schoolId) {
            $where .= ' AND (b.school_id IS NULL AND b.school_group_id IS NULL OR b.school_id = ? OR b.school_group_id = (SELECT group_id FROM schools WHERE id = ?))';
            array_push($params, $schoolId, $schoolId);
        }
        $rows = Database::fetchAll(
            "SELECT b.*, s.name AS school_name, sg.name AS school_group_name
               FROM bundles b
               LEFT JOIN schools s ON s.id = b.school_id
               LEFT JOIN school_groups sg ON sg.id = b.school_group_id
               LEFT JOIN item_variants pv ON pv.id = b.variant_id
               $where
              ORDER BY " . ($barcode !== '' || $q !== '' ? "(b.barcode = ? OR b.code = ?) DESC, " : '') . "b.name
              LIMIT 25",
            ($barcode !== '' || $q !== '') ? array_merge($params, [$barcode ?: $q, strtoupper($q ?: $barcode)]) : $params
        );
        $out = [];
        foreach (self::cast($rows) as $b) {
            $loaded = self::load((int)$b['id']);
            $avail = null;
            if ($locId) {
                if ($loaded['stocked'] && $loaded['variant_id']) {
                    $avail = (int)floor(max(0.0, Stock::available((int)$loaded['variant_id'], $locId)));
                } else {
                    $minAvail = INF;
                    foreach ($loaded['parts'] as $pt) {
                        $minAvail = min($minAvail, floor(max(0.0, Stock::available((int)$pt['variant_id'], $locId)) / max(0.001, (float)$pt['qty'])));
                    }
                    $avail = $minAvail === INF ? 0 : (int)$minAvail;
                }
            }
            $out[] = [
                'id' => (int)$loaded['id'],
                'code' => $loaded['code'],
                'name' => $loaded['name'],
                'kind' => $loaded['kind'],
                'tier' => $loaded['tier'],
                'barcode' => $loaded['barcode'],
                'price' => (float)$loaded['price'],
                'parts_value' => (float)$loaded['parts_value'],
                'saving' => (float)$loaded['saving'],
                'mixed_tax_rate' => (float)$loaded['mixed_tax_rate'],
                'stocked' => (bool)$loaded['stocked'],
                'variant_id' => $loaded['variant_id'],
                'school_id' => $loaded['school_id'],
                'school_name' => $loaded['school_name'],
                'available' => $avail,
                'parts' => $loaded['parts'],
            ];
        }
        Response::success($out);
    }

    // GET /bundles/{id}/availability?location_id=
    public function availability(Request $request): void
    {
        $id = (int)$request->param('id');
        $locId = (int)$request->query('location_id', 0);
        if ($locId <= 0) throw AppException::validation(['location_id' => 'Choose a location']);
        Scope::assert($request, $locId);
        $b = self::load($id);
        $canCost = Permission::canAny($request->user, self::COST_PERMISSIONS);
        $partsOut = [];
        $maxAssemble = INF;
        $estUnitCost = 0.0;
        $uncostedParts = [];
        foreach ($b['parts'] as $p) {
            $vid = (int)$p['variant_id'];
            $perPkg = (float)$p['qty'];
            $avail = max(0.0, Stock::available($vid, $locId));
            $canMake = $perPkg > 0 ? (int)floor($avail / $perPkg) : 0;
            $maxAssemble = min($maxAssemble, $canMake);
            $unitCost = $canCost ? Valuation::bookUnitCost($vid) : null;
            if ($canCost) {
                if ($unitCost === null) $uncostedParts[] = $p['label'];
                else $estUnitCost = round($estUnitCost + $unitCost * $perPkg, 4);
            }
            $partsOut[] = [
                'variant_id' => $vid,
                'label' => $p['label'],
                'variant_sku' => $p['variant_sku'],
                'uom' => $p['uom'],
                'qty_per_package' => $perPkg,
                'available' => round($avail, 3),
                'max_packages' => $canMake,
                'unit_cost' => $unitCost,
            ];
        }
        $pkgOnHand = $b['variant_id'] ? max(0.0, Stock::available((int)$b['variant_id'], $locId)) : 0.0;
        $buildBlock = $b['stocked'] ? self::pieceBuildBlock($b['parts'], $locId) : null;
        Response::success([
            'bundle_id' => $id,
            'location_id' => $locId,
            'stocked' => (bool)$b['stocked'],
            'parts' => $partsOut,
            'max_assemble' => $buildBlock || $maxAssemble === INF ? 0 : (int)$maxAssemble,
            'package_on_hand' => round($pkgOnHand, 3),
            'max_unpack' => $buildBlock ? 0 : (int)floor($pkgOnHand),
            'estimated_unit_cost' => $buildBlock || !$canCost || $uncostedParts ? null : round($estUnitCost, 4),
            'uncosted_parts' => $uncostedParts,
            'build_block' => $buildBlock,
        ]);
    }

    private static function pieceBuildBlock(array $parts, int $loc): ?string
    {
        foreach ($parts as $part) {
            $vid = (int)$part['variant_id'];
            if (PieceBarcodes::isPieceTracked($vid) || Database::value(
                "SELECT 1 FROM piece_barcodes WHERE variant_id = ? AND location_id = ? AND status = 'in_stock' LIMIT 1",
                [$vid, $loc]
            )) {
                return Stock::variant($vid)['label'] . ' uses individual barcodes. This package cannot be assembled or unpacked.';
            }
        }
        return null;
    }

    /**
     * Expand a bundle into sales-order line payloads with fallback pricing and GST mixed-supply parity (GA3-29).
     * Stocked packages apply MAX(part.tax_rate) (matching POS mixed supply); virtual packages retain per-part GST rates.
     */
    public static function expandForOrder(int $bundleId, int $pkgQty, ?int $schoolId, int $partyId): array
    {
        $b = Database::fetch('SELECT id, name, price, stocked, variant_id, is_active, school_id, school_group_id FROM bundles WHERE id = ?', [$bundleId]);
        if (!$b || !(int)$b['is_active']) {
            throw AppException::validation(['bundle_id' => 'Selected hostel package was not found or is inactive']);
        }
        $schoolGroup = $schoolId ? ((int)Database::value('SELECT group_id FROM schools WHERE id = ?', [$schoolId]) ?: null) : null;
        if (!self::eligible($b, $schoolId, $schoolGroup)) {
            throw AppException::validation(['bundle_id' => $b['name'] . ' is for another school']);
        }
        $parts = Database::fetchAll(
            'SELECT bi.variant_id, bi.qty, i.tax_rate, i.dhobi_mark, i.dhobi_stitch
               FROM bundle_items bi
               JOIN item_variants v ON v.id = bi.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE bi.bundle_id = ?
              ORDER BY bi.id',
            [(int)$b['id']]
        );
        if (!$parts && $b['variant_id']) {
            $vt = Database::fetch('SELECT v.id AS variant_id, 1.0 AS qty, i.tax_rate, i.dhobi_mark, i.dhobi_stitch FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [(int)$b['variant_id']]);
            if ($vt) $parts = [$vt];
        }
        if (!$parts) {
            throw AppException::businessRule($b['name'] . ' has no items configured');
        }
        $isStocked = (int)$b['stocked'] === 1 && $b['variant_id'];
        $mixedTaxRate = (float)max(array_column($parts, 'tax_rate'));
        $hasMarkedPart = (bool)array_filter($parts, fn($pt) => ($pt['dhobi_mark'] ?? 'none') !== 'none' || (int)($pt['dhobi_stitch'] ?? 0) === 1);
        if ($isStocked && !$hasMarkedPart) {
            return [[
                'variant_id' => (int)$b['variant_id'],
                'qty' => (float)$pkgQty,
                'rate' => round((float)$b['price'], 2),
                'fulfilment' => 'stock',
                'discount_pct' => 0.0,
                'override_reason' => 'Stocked package price: ' . $b['name'],
                'tax_rate_override' => $mixedTaxRate,
                'tax_included_override' => true,
            ]];
        }

        $totalCents = (int)round((float)$b['price'] * $pkgQty * 100);
        $weights = [];
        $totalUnits = array_sum(array_column($parts, 'qty')) * $pkgQty;
        foreach ($parts as $idx => $pt) {
            $vid = (int)$pt['variant_id'];
            $q = round((float)$pt['qty'] * $pkgQty, 3);
            $rule = Pricing::resolve($vid, 'retail', $schoolId, $partyId, $q);
            $weights[$idx] = $q * ($rule['rate'] ?? ($totalCents / 100 / $totalUnits));
        }
        $weightTotal = array_sum($weights);
        $weightSoFar = 0.0;
        $allocated = 0;
        $expanded = [];
        foreach ($parts as $idx => $pt) {
            $lineQty = round((float)$pt['qty'] * $pkgQty, 3);
            $weightSoFar += $weights[$idx];
            $through = (int)round($totalCents * $weightSoFar / $weightTotal);
            $share = $through - $allocated;
            $allocated = $through;
            $rate = floor($share / $lineQty) / 100;
            $taxRate = $isStocked ? $mixedTaxRate : (float)$pt['tax_rate'];
            $line = [
                'variant_id' => (int)$pt['variant_id'],
                'qty' => $lineQty,
                'rate' => round($share / 100 / $lineQty, 2),
                'discount_pct' => 0.0,
                'override_reason' => mb_substr('Package price: ' . $b['name'], 0, 120),
                'tax_rate_override' => $taxRate,
                'tax_included_override' => true,
            ];
            if ($lineQty > 1 && (int)round($line['rate'] * $lineQty * 100) !== $share) {
                // A two-decimal unit rate cannot always represent the share. Put the last unit's paise on a separate line.
                $rest = round($lineQty - 1, 3);
                $expanded[] = array_replace($line, ['qty' => $rest, 'rate' => $rate]);
                $line['qty'] = 1.0;
                $line['rate'] = ($share - (int)round($rate * $rest * 100)) / 100;
            }
            $expanded[] = $line;
        }
        return $expanded;
    }

    private function read(array $body): array
    {
        $in = new Input($body);
        $code = $in->str('code', false, 30, 'Code');
        $data = [
            'code'      => $code ? strtoupper($code) : null,
            'name'      => $in->str('name', true, 160, 'Name'),
            'kind'      => $in->enum('kind', ['set', 'package'], true, null, 'Set or package'),
            'tier'      => $in->enum('tier', ['basic', 'standard', 'premium'], false, null, 'Quality'),
            'school_id' => $in->int('school_id', false, 1),
            // A package for every branch of a school group, or for one branch only (brief v2 I6, SET-02).
            'school_group_id' => $in->int('school_group_id', false, 1),
            'size'      => $in->str('size', false, 20, 'Size'),
            'barcode'   => $in->str('barcode', false, 60, 'Barcode'),
            'price'     => $in->money('price', true, false, 9999999.99, 'Set price'),
            'is_active' => $in->bool('is_active', true) ? 1 : 0,
            // Assembled ahead and held as a package (brief v2 S3); else its parts leave stock when it is sold.
            'stocked'   => $in->bool('stocked', false) ? 1 : 0,
        ];
        $rows = $in->rows('parts', true, 30, 'part');
        $parts = [];
        foreach ($rows as $i => $r) {
            $pi = new Input($r);
            $vid = $pi->int('variant_id', true, 1, PHP_INT_MAX, 'Item');
            $qty = $pi->qty('qty', true, false, 'Qty');
            $in->absorb($pi, "parts.$i");
            if ($vid && $qty) {
                if (isset($parts[$vid])) throw AppException::validation(["parts.$i" => 'The same item is listed twice']);
                $parts[$vid] = ['variant_id' => $vid, 'qty' => $qty];
            }
        }
        $in->done();
        if ($data['school_id'] && $data['school_group_id']) throw AppException::validation(['school_group_id' => 'Choose one branch or the whole school group, not both']);
        if ($data['stocked'] && $data['kind'] !== 'package') throw AppException::validation(['stocked' => 'Only a package can be assembled ahead']);
        if ($data['school_group_id'] && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$data['school_group_id']])) throw AppException::validation(['school_group_id' => 'School group not found']);
        if (count($parts) < 1) throw AppException::validation(['parts' => 'Add the items in the set']);
        if ($data['kind'] === 'set' && count($parts) === 1 && reset($parts)['qty'] <= 1) throw AppException::validation(['parts' => 'A set has more than one piece']);
        foreach ($parts as $i => $p) {
            $v = Stock::variant($p['variant_id']);
            Stock::assertWholeUnits($v, $p['qty']);
            if (!(int)$v['variant_active'] || !(int)$v['is_active']) {
                throw AppException::validation(["parts.$i" => $v['label'] . ' is inactive — choose an active item']);
            }
            if ($data['stocked'] && !(int)$v['stock_tracked']) {
                throw AppException::validation(["parts.$i" => $v['label'] . ' is not stock-tracked and cannot go into a stocked package']);
            }
            if (Database::value('SELECT 1 FROM bundles WHERE variant_id = ? AND stocked = 1', [$p['variant_id']])) {
                throw AppException::validation(["parts.$i" => $v['label'] . ' is itself a stocked package — add its individual components instead']);
            }
        }
        return [$data, array_values($parts)];
    }

    /** Pick the component HSN code for a stocked package (highest tax rate, then highest component value). */
    public static function packageHsn(int $bundleId): ?string
    {
        $hsn = Database::value(
            "SELECT NULLIF(TRIM(i.hsn_code), '')
               FROM bundle_items bi
               JOIN item_variants v ON v.id = bi.variant_id
               JOIN items i ON i.id = v.item_id
              WHERE bi.bundle_id = ? AND NULLIF(TRIM(i.hsn_code), '') IS NOT NULL
              ORDER BY i.tax_rate DESC, (bi.qty * i.base_rate) DESC, bi.id ASC
              LIMIT 1",
            [$bundleId]
        );
        return $hsn !== false && $hsn !== null && $hsn !== '' ? (string)$hsn : null;
    }

    /**
     * A stocked package is a stock item of its own (an accessory "Package", counted in sets, bought/assembled — sourcing purchased per V3-1),
     * priced at the package price. Its name, price and barcode follow the package.
     */
    private static function packageVariant(int $bundleId): int
    {
        $b = Database::fetch('SELECT * FROM bundles WHERE id = ?', [$bundleId]);
        $tax = (float)(Database::value('SELECT MAX(i.tax_rate) FROM bundle_items bi JOIN item_variants v ON v.id = bi.variant_id JOIN items i ON i.id = v.item_id WHERE bi.bundle_id = ?', [$bundleId]) ?? 0);
        $hsn = self::packageHsn($bundleId);
        if ($b['variant_id']) {
            $itemId = (int)Database::value('SELECT item_id FROM item_variants WHERE id = ?', [(int)$b['variant_id']]);
            Database::execute("UPDATE items SET name = ?, base_rate = ?, tax_rate = ?, hsn_code = COALESCE(?, hsn_code), school_id = ?, sourcing = 'purchased', is_active = ? WHERE id = ?", [$b['name'], $b['price'], $tax, $hsn, $b['school_id'], (int)$b['is_active'], $itemId]);
            Database::execute('UPDATE item_variants SET barcode = ? WHERE id = ?', [$b['barcode'] ?: null, (int)$b['variant_id']]);
            return (int)$b['variant_id'];
        }
        $sku = 'PKG-' . $b['code'];
        for ($n = 2; Database::value('SELECT 1 FROM items WHERE sku = ?', [$sku]) || Database::value('SELECT 1 FROM item_variants WHERE variant_sku = ?', [$sku]); $n++) $sku = 'PKG-' . $b['code'] . '-' . $n;
        $itemId = Database::insert('items', ['sku' => $sku, 'name' => $b['name'], 'item_type' => 'accessory', 'category' => 'Package', 'uom' => 'set', 'school_id' => $b['school_id'],
            'base_rate' => $b['price'], 'tax_rate' => $tax, 'hsn_code' => $hsn, 'stock_tracked' => 1, 'sourcing' => 'purchased']);
        $vid = Database::insert('item_variants', ['item_id' => $itemId, 'variant_sku' => $sku, 'barcode' => $b['barcode'] ?: null]);
        Database::update('bundles', ['variant_id' => $vid], ['id' => $bundleId]);
        return $vid;
    }

    /**
     * POST /bundles/{id}/assemble · /unpack { location_id, qty, note? } — make packages ahead (the parts out, the packages in)
     * or open them (back). Each is a package_builds row (PKB-…) with frozen Valuation::bookUnitCost ledger costs.
     */
    public function build(Request $request): void
    {
        $id = (int)$request->param('id');
        $kind = str_ends_with($request->path(), '/unpack') ? 'unpack' : 'assemble';
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Location');
        $qty = $in->int('qty', true, 1, 100000, 'Packages');
        $note = $in->str('note', false, 255);
        $in->done();
        Scope::assert($request, $loc);
        Idempotency::run($request, 'bundles.' . $kind, function () use ($request, $id, $kind, $loc, $qty, $note) {
            $b = Database::fetch('SELECT * FROM bundles WHERE id = ? FOR UPDATE', [$id]);
            if (!$b) throw AppException::notFound('Package');
            if (!(int)$b['stocked'] || !$b['variant_id']) throw AppException::businessRule($b['name'] . ' is not kept in stock as a package — mark it stocked first.');
            $parts = Database::fetchAll('SELECT variant_id, qty FROM bundle_items WHERE bundle_id = ? ORDER BY id', [$id]);
            if (!$parts) throw AppException::businessRule($b['name'] . ' has no components configured.');
            if ($kind === 'assemble' && !(int)$b['is_active']) throw AppException::businessRule('Activate this package before assembling it.');
            $variantIds = array_map('intval', array_column($parts, 'variant_id'));
            $variantIds[] = (int)$b['variant_id'];
            sort($variantIds);
            Database::fetchAll('SELECT id FROM item_variants WHERE id IN (' . Database::placeholders($variantIds) . ') ORDER BY id FOR UPDATE', $variantIds);
            if ($block = self::pieceBuildBlock($parts, $loc)) throw AppException::businessRule($block);
            $no = Sequence::next('package_build');
            $uid = (int)$request->user['user_id'];
            $type = $kind === 'assemble' ? 'pkg_assemble' : 'pkg_unpack';
            $sign = $kind === 'assemble' ? 1 : -1;
            $pkgUnitCost = null;
            $totalCost = null;
            $partCosts = [];
            if ($kind === 'assemble') {
                $sumUnit = 0.0;
                $allCosted = !empty($parts);
                foreach ($parts as $p) {
                    $pvid = (int)$p['variant_id'];
                    $pc = Valuation::bookUnitCost($pvid);
                    $partCosts[$pvid] = $pc;
                    if ($pc === null) {
                        $allCosted = false;
                    } else {
                        $sumUnit += $pc * (float)$p['qty'];
                    }
                }
                if ($allCosted) {
                    $pkgUnitCost = round($sumUnit, 4);
                    $totalCost = round($pkgUnitCost * $qty, 2);
                }
            } else {
                $pkgUnitCost = Valuation::bookUnitCost((int)$b['variant_id']);
                $totalCost = $pkgUnitCost !== null ? round($pkgUnitCost * $qty, 2) : null;
                $partRates = [];
                $rateSum = 0.0;
                foreach ($parts as $p) {
                    $pvid = (int)$p['variant_id'];
                    $pc = Valuation::bookUnitCost($pvid);
                    $r = max(0.01, $pc ?? (float)(Pricing::resolve($pvid, 'retail')['rate'] ?? 1.0));
                    $partRates[$pvid] = $r;
                    $rateSum += $r * (float)$p['qty'];
                }
                if ($pkgUnitCost !== null && $partRates && $rateSum > 0) {
                    foreach ($partRates as $pvid => $r) {
                        $partCosts[$pvid] = round($pkgUnitCost * $r / $rateSum, 4);
                    }
                }
            }

            $bid = Database::insert('package_builds', [
                'build_no' => $no, 'bundle_id' => $id, 'location_id' => $loc, 'kind' => $kind, 'qty' => $qty,
                'unit_cost' => $pkgUnitCost, 'total_cost' => $totalCost, 'note' => $note, 'created_by' => $uid,
            ]);
            if ($kind === 'unpack') {
                foreach (Stock::pickLots((int)$b['variant_id'], $loc, $qty) as [$lot, $take]) {
                    Stock::move((int)$b['variant_id'], $loc, $lot, -$take, $type, 'package_build', $bid, null, $uid, 'on_hand', "Unpacked ($no)", $pkgUnitCost);
                }
            }
            foreach ($parts as $p) {
                $pvid = (int)$p['variant_id'];
                $n = round((float)$p['qty'] * $qty, 3);
                $pCost = $partCosts[$pvid] ?? null;
                if ($kind === 'assemble') {
                    foreach (Stock::pickLots($pvid, $loc, $n) as [$lot, $take]) {
                        Stock::move($pvid, $loc, $lot, -$take, $type, 'package_build', $bid, null, $uid, 'on_hand', "Into {$b['name']} ($no)", $pCost);
                    }
                } else {
                    Stock::move($pvid, $loc, '', $n, $type, 'package_build', $bid, null, $uid, 'on_hand', "From {$b['name']} ($no)", $pCost);
                }
            }
            if ($kind === 'assemble') {
                Stock::move((int)$b['variant_id'], $loc, '', $qty, $type, 'package_build', $bid, null, $uid, 'on_hand', "Assembled ($no)", $pkgUnitCost);
            }
            Audit::log($request, 'package_' . $kind, 'bundles', $id, null, ['build_no' => $no, 'qty' => $qty * $sign, 'location_id' => $loc, 'unit_cost' => $pkgUnitCost, 'total_cost' => $totalCost]);
            return [self::load($id, $request->user), sprintf('%s: %d %s %s', $no, $qty, $b['name'], $kind === 'assemble' ? 'assembled' : 'unpacked'), 201];
        }, true);
    }

    private function assertUnique(array $data, ?int $id): void
    {
        if (Database::value('SELECT 1 FROM bundles WHERE code = ? AND id <> ?', [$data['code'], $id ?? 0])) throw AppException::conflict('Code ' . $data['code'] . ' is already used.');
        if ($data['barcode']) {
            $ownVariant = $id ? (int)(Database::value('SELECT variant_id FROM bundles WHERE id = ?', [$id]) ?? 0) : 0;
            if (Database::value('SELECT 1 FROM bundles WHERE barcode = ? AND id <> ?', [$data['barcode'], $id ?? 0])
                || Database::value('SELECT 1 FROM item_variants WHERE barcode = ? AND id <> ?', [$data['barcode'], $ownVariant])
                || Database::value('SELECT 1 FROM variant_barcodes WHERE barcode = ? AND variant_id <> ?', [$data['barcode'], $ownVariant])) {
                throw AppException::conflict('Barcode ' . $data['barcode'] . ' is already used.');
            }
        }
    }

    private static function cast(array $rows): array
    {
        return Cast::rows($rows, ['price'], ['is_active', 'stocked'], ['school_id', 'school_group_id', 'part_count', 'version', 'variant_id']);
    }
}
