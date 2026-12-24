<?php
declare(strict_types=1);

/**
 * IN-05 Barcode Labels — give every garment, essential tier and package a barcode, and list what
 * to print a label for.
 *
 *   • "Every garment needs a barcode once its pattern is cut and finished: shirt and pant
 *     separately; a chudidar is one set per size." — the barcode belongs to the VARIANT
 *     (item + size [+ tier]); assigning is one click for a whole school, item or selection.
 *   • "During the peak we cannot barcode at the unit, so we barcode at the school with a cheap
 *     printer" — the list works for any location and shows what is in stock THERE, so a label
 *     run can be "as many as in stock".
 *   • Assigning never changes a barcode that exists (a second run assigns nothing).
 */
class LabelController
{
    private const FLOATS = ['on_hand', 'preparation', 'stock_to_label', 'price', 'tax_rate'];
    private const TYPES = ['fabric', 'garment', 'cut_kit', 'accessory', 'essential'];
    private const SORTABLE = ['name' => 'i.name', 'sku' => 'v.variant_sku', 'barcode' => 'v.barcode', 'stock' => 'on_hand', 'stock_to_label' => 'stock_to_label', 'school' => 's.name'];

    // GET /labels/variants?item_id=&school_id=&item_type=&location_id=&missing=1&to_label=1&search=&per_page=
    public function variants(Request $request): void
    {
        $locSql = '';
        $sbLocSql = '';
        $loc = (int)$request->query('location_id', 0);
        if ($loc) {
            Scope::assert($request, $loc);
            $locSql = " AND b.location_id = $loc"; // an int: the select list cannot carry a bound value (the count query shares the params)
            $sbLocSql = " AND sb.location_id = $loc";
        } elseif (($allowed = Scope::locations($request->user)) !== null) {
            if ($allowed === []) {
                $locSql = ' AND 1 = 0';
                $sbLocSql = ' AND 1 = 0';
            } else {
                $inList = implode(',', array_map('intval', $allowed));
                $locSql = " AND b.location_id IN ($inList)";
                $sbLocSql = " AND sb.location_id IN ($inList)";
            }
        }
        [$where, $params] = $this->filter($request, true, $sbLocSql);
        $from = 'FROM item_variants v JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = i.school_id' . $where;
        [$rows, $pg] = ListQuery::run($request,
            "v.id AS variant_id, v.variant_sku, v.size, v.colour, v.tier, v.barcode, i.id AS item_id, i.sku AS item_sku, i.name AS item_name,
             i.print_name, i.short_name, i.brand, i.barcode_per_piece, i.item_type,
             i.uom, i.school_id, s.name AS school_name, i.tax_rate, " . Stock::LABEL_SQL . " AS label,
             (SELECT COALESCE(SUM(b.on_hand), 0) FROM stock_balances b WHERE b.variant_id = v.id$locSql) AS on_hand,
             (SELECT COALESCE(SUM(b.preparation), 0) FROM stock_balances b WHERE b.variant_id = v.id$locSql) AS preparation,
             (SELECT COALESCE(SUM(b.on_hand + b.preparation), 0) FROM stock_balances b WHERE b.variant_id = v.id$locSql) AS stock_to_label,
             (SELECT gl.rate FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
               WHERE gl.variant_id = v.id AND g.status <> 'cancelled'
               ORDER BY g.receipt_date DESC, gl.id DESC LIMIT 1) AS _last_cost",
            $from, $params, self::SORTABLE, 'name', 'asc');

        // What the label shows is the shelf price: the retail rate for this school, tax included.
        $letters = Barcodes::costCodeLetters();
        foreach ($rows as &$r) {
            $p = Pricing::resolve((int)$r['variant_id'], 'retail', $r['school_id'] ? (int)$r['school_id'] : null);
            $r['price'] = $p['rate'] ?? null;
            $r['cost_code'] = Barcodes::encodeCostCode($r['_last_cost'] !== null ? (float)$r['_last_cost'] : null, $letters);
            unset($r['_last_cost']);
        }
        unset($r);

        // Tab counts follow the same filters except "missing" itself.
        [$cw, $cp] = $this->filter($request, false, $sbLocSql);
        $c = Database::fetch(
            "SELECT COUNT(*) AS total, SUM(v.barcode IS NULL OR v.barcode = '') AS missing,
                    SUM(EXISTS (SELECT 1 FROM stock_balances sb WHERE sb.variant_id = v.id AND sb.preparation > 0$sbLocSql)) AS to_label
               FROM item_variants v JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = i.school_id" . $cw, $cp
        );
        $prepQty = (float)(Database::value(
            "SELECT COALESCE(SUM(sb.preparation), 0)
               FROM stock_balances sb JOIN item_variants v ON v.id = sb.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = i.school_id
              " . $cw . " AND sb.preparation > 0$sbLocSql",
            $cp
        ) ?? 0.0);
        Response::paginated(Cast::rows($rows, self::FLOATS, ['barcode_per_piece'], ['variant_id', 'item_id', 'school_id']), $pg, 200, [
            'summary' => [
                'counts' => ['all' => (int)($c['total'] ?? 0), 'missing' => (int)($c['missing'] ?? 0), 'to_label' => (int)($c['to_label'] ?? 0)],
                'waiting_preparation_qty' => round($prepQty, 3),
                'cost_code_enabled' => $letters !== '',
            ],
        ]);
    }

    /**
     * POST /labels/assign-barcodes  { variant_ids?, item_id?, school_id?, item_type?, bundle_ids? }
     * Every matching variant without a barcode gets one. With no filter at all it means "all
     * garments and essentials" (fabric is labelled per roll, not per variant).
     */
    public function assign(Request $request): void
    {
        $in = new Input($request->body());
        $variantIds = $in->ids('variant_ids', false, 2000, 'variants');
        $bundleIds = $in->ids('bundle_ids', false, 500, 'sets');
        $itemId = $in->int('item_id', false, 1);
        $schoolId = $in->int('school_id', false, 1);
        $type = $in->enum('item_type', self::TYPES, false, null, 'Item type');
        $in->done();

        Idempotency::run($request, 'labels.assign', function () use ($request, $variantIds, $bundleIds, $itemId, $schoolId, $type) {
            $params = [];
            $where = " WHERE v.is_active = 1 AND i.is_active = 1";
            if ($variantIds) {
                $where .= ' AND v.id IN (' . Database::placeholders($variantIds) . ')';
                array_push($params, ...$variantIds);
            } elseif ($bundleIds && !$itemId && !$schoolId && !$type) {
                $where .= ' AND 1 = 0'; // only sets were asked for
            } else {
                if ($itemId) { $where .= ' AND i.id = ?'; $params[] = $itemId; }
                if ($schoolId) { $where .= ' AND i.school_id = ?'; $params[] = $schoolId; }
                if ($type) { $where .= ' AND i.item_type = ?'; $params[] = $type; }
                elseif (!$itemId) $where .= " AND i.item_type <> 'fabric'";
            }
            $all = Database::fetchAll("SELECT v.id, v.barcode FROM item_variants v JOIN items i ON i.id = v.item_id$where", $params);
            $need = [];
            $codes = [];
            $had = 0;
            foreach ($all as $r) {
                if ($r['barcode'] !== null && $r['barcode'] !== '') { $had++; $codes[(int)$r['id']] = $r['barcode']; } else $need[] = (int)$r['id'];
            }
            if (count($need) > 2000) throw AppException::businessRule('That is more than 2000 variants at once — narrow it by school or item.');

            $assigned = Barcodes::assignVariants($need);
            foreach ($assigned as $a) $codes[$a['variant_id']] = $a['barcode'];
            $sets = Barcodes::assignBundles($bundleIds);
            // Every requested set with its code (given now or before), so a print can use them straight away.
            $setCodes = $bundleIds ? array_column(Database::fetchAll(
                'SELECT id, barcode FROM bundles WHERE id IN (' . Database::placeholders($bundleIds) . ')', $bundleIds
            ), 'barcode', 'id') : [];
            $n = count($assigned) + count($sets);
            if ($n) {
                Audit::log($request, 'barcodes_assigned', 'item_variants', null, null, [
                    'variants' => count($assigned), 'sets' => count($sets), 'school_id' => $schoolId, 'item_id' => $itemId, 'item_type' => $type,
                    'first' => array_slice(array_column($assigned, 'variant_id'), 0, 50),
                ]);
            }
            return [[
                'assigned' => $assigned, 'sets' => $sets, 'count' => $n, 'already_had' => $had,
                'codes' => (object)$codes, 'set_codes' => (object)$setCodes,
            ], $n ? "$n barcode" . ($n === 1 ? '' : 's') . ' assigned' : 'Everything here already has a barcode'];
        });
    }

    /** @return array{0:string, 1:array} WHERE clause (starting " WHERE") and its params */
    private function filter(Request $request, bool $withMissing = true, string $sbLocSql = ''): array
    {
        $params = [];
        $where = ' WHERE v.is_active = 1 AND i.is_active = 1';
        if ($item = (int)$request->query('item_id', 0)) { $where .= ' AND i.id = ?'; $params[] = $item; }
        if ($school = (int)$request->query('school_id', 0)) { $where .= ' AND i.school_id = ?'; $params[] = $school; }
        $types = array_values(array_intersect(explode(',', (string)$request->query('item_type', '')), self::TYPES));
        if ($types) {
            $where .= ' AND i.item_type IN (' . Database::placeholders($types) . ')';
            array_push($params, ...$types);
        } else {
            $where .= " AND i.item_type <> 'fabric'"; // fabric is labelled per roll
        }
        if ($withMissing && $request->query('missing') !== null && in_array((string)$request->query('missing'), ['1', 'true'], true)) {
            $where .= " AND (v.barcode IS NULL OR v.barcode = '')";
        }
        if ($request->query('to_label') !== null && in_array((string)$request->query('to_label'), ['1', 'true'], true)) {
            $where .= " AND EXISTS (SELECT 1 FROM stock_balances sb WHERE sb.variant_id = v.id AND sb.preparation > 0$sbLocSql)";
        }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (i.name LIKE ? OR i.sku LIKE ? OR v.variant_sku LIKE ? OR v.barcode = ? OR v.size = ?)';
            array_push($params, "%$search%", "%$search%", "%$search%", $search, $search);
        }
        return [$where, $params];
    }
}
