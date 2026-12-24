<?php
declare(strict_types=1);

/**
 * MD-01 Items & Variants — one catalog for fabrics (metres), uniforms (pieces)
 * and cut-piece kits (sets).
 *
 * Checks (blueprint MD-01):
 *   • duplicate SKU / barcode is refused (unique keys + a friendly 409 first)
 *   • the unit cannot change once the item has stock movements
 *   • a cut kit is a sellable SKU with a defined fabric requirement
 *   • a hostel essential (bed, pillow, towel, plates …) is sold in quality tiers: one variant per
 *     tier, each with its own rate; the tier is unique within the item
 *   • sourcing says whether we make the item, buy it ready-made, or do both
 */
class ItemController
{
    private const SORTABLE = ['sku' => 'i.sku', 'name' => 'i.name', 'type' => 'i.item_type', 'section' => 'i.section', 'floor' => 'i.floor', 'type_label' => 'i.type_label', 'item_group' => 'i.item_group', 'section_group' => 'i.section_group', 'updated' => '(i.updated_at IS NULL) ASC, i.updated_at'];
    private const FLOATS = ['fabric_width', 'gsm', 'shrinkage_pct', 'base_rate', 'tax_rate', 'kit_metres', 'on_hand', 'available', 'rate', 'default_margin_pct', 'sales_discount_pct', 'loyalty_discount_pct', 'incentive_value'];
    private const BOOLS = ['stock_tracked', 'customizable', 'is_active', 'needs_labelling', 'needs_logo', 'dhobi_stitch', 'barcode_per_piece', 'lock_discount'];
    private const TYPES = ['fabric', 'garment', 'cut_kit', 'accessory', 'essential'];
    private const SOURCING = ['manufactured', 'purchased', 'both'];
    private const DHOBI_MARKS = ['none', 'stitch', 'print', 'engrave', 'paint', 'label'];
    private const INCENTIVE_TYPES = ['none', 'pct', 'per_piece'];
    /** Quality tiers in the order they are sold: low, medium, high. */
    private const TIERS = ['basic', 'standard', 'premium'];

    // GET /items?type=&school_id=&status=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $type = (string)$request->query('type', '');
        if (in_array($type, self::TYPES, true)) { $where .= ' AND i.item_type = ?'; $params[] = $type; }
        $sourcing = (string)$request->query('sourcing', '');
        if (in_array($sourcing, self::SOURCING, true)) { $where .= ' AND i.sourcing = ?'; $params[] = $sourcing; }
        $dm = (string)$request->query('dhobi_mark', '');
        if (in_array($dm, self::DHOBI_MARKS, true)) { $where .= ' AND i.dhobi_mark = ?'; $params[] = $dm; }
        if ($sid = (int)$request->query('school_id', 0)) {
            $where .= (string)$request->query('include_general', '') === '1' ? ' AND (i.school_id IS NULL OR i.school_id = ?)' : ' AND i.school_id = ?';
            $params[] = $sid;
        }
        if (($cat = trim((string)$request->query('category', ''))) !== '') { $where .= ' AND i.category = ?'; $params[] = $cat; }
        if ($pid = (int)$request->query('party_id', 0)) { $where .= ' AND i.party_id = ?'; $params[] = $pid; }
        $for = (string)$request->query('for', '');
        if ($for === 'school') $where .= ' AND i.school_id IS NOT NULL';
        if ($for === 'corporate') $where .= ' AND i.party_id IS NOT NULL';
        if ($for === 'general') $where .= ' AND i.school_id IS NULL AND i.party_id IS NULL';
        if (($colour = trim((string)$request->query('colour', ''))) !== '') {
            $where .= ' AND (i.colour = ? OR EXISTS (SELECT 1 FROM item_variants cv WHERE cv.item_id = i.id AND cv.colour = ?))';
            array_push($params, $colour, $colour);
        }
        if (($section = trim((string)$request->query('section', ''))) !== '') {
            $where .= ' AND i.section = ?';
            $params[] = $section;
        }
        if (($floor = trim((string)$request->query('floor', ''))) !== '') {
            $where .= ' AND i.floor = ?';
            $params[] = $floor;
        }
        if (($tl = trim((string)$request->query('type_label', ''))) !== '') {
            $where .= ' AND i.type_label = ?';
            $params[] = $tl;
        }
        if (($ig = trim((string)$request->query('item_group', ''))) !== '') {
            $where .= ' AND i.item_group = ?';
            $params[] = $ig;
        }
        if (($sg = trim((string)$request->query('section_group', ''))) !== '') {
            $where .= ' AND i.section_group = ?';
            $params[] = $sg;
        }
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND i.is_active = 1';
        if ($status === 'inactive') $where .= ' AND i.is_active = 0';
        // Every word must match somewhere: SKU, name, short name, print name, category, school, colour, a variant's SKU / colour or barcode —
        // so "green park navy" finds the school's navy items in one box (the PO line's item search).
        $search = trim((string)$request->query('search', ''));
        foreach (array_slice(preg_split('/\s+/', $search, -1, PREG_SPLIT_NO_EMPTY) ?: [], 0, 6) as $w) {
            $where .= ' AND (i.sku LIKE ? OR i.name LIKE ? OR i.short_name LIKE ? OR i.print_name LIKE ? OR i.category LIKE ? OR s.name LIKE ? OR i.colour LIKE ?
                         OR EXISTS (SELECT 1 FROM item_variants vv WHERE vv.item_id = i.id AND (vv.variant_sku LIKE ? OR vv.colour LIKE ? OR vv.barcode = ?)))';
            array_push($params, "%$w%", "%$w%", "%$w%", "%$w%", "%$w%", "%$w%", "%$w%", "%$w%", "%$w%", $w);
        }
        $stockParams = [];
        $stockWhere = ' WHERE 1 = 1' . Scope::sql($request->user, 'b.location_id', $stockParams);
        if ($loc = (int)$request->query('location_id', 0)) {
            Scope::assert($request, $loc);
            $stockWhere .= ' AND b.location_id = ?';
            $stockParams[] = $loc;
        }
        $stockType = match ((string)$request->query('stock_type', '')) {
            'available' => 'stock.available > 0', 'owned' => 'stock.owned <> 0',
            'preparation' => 'stock.preparation <> 0', 'quarantine' => 'stock.quarantine <> 0',
            default => $loc ? 'stock.has_stock > 0' : null,
        };
        if ($stockType !== null) $where .= " AND i.stock_tracked = 1 AND $stockType";
        $from = "FROM items i LEFT JOIN schools s ON s.id = i.school_id LEFT JOIN parties cp ON cp.id = i.party_id
            LEFT JOIN (SELECT b_v.item_id, SUM(b.on_hand) AS on_hand, SUM(b.on_hand - b.reserved) AS available,
                   SUM(b.on_hand + b.in_transit + b.preparation) AS owned, SUM(b.preparation) AS preparation, SUM(b.quarantine) AS quarantine,
                   SUM(b.on_hand <> 0 OR b.reserved <> 0 OR b.in_transit <> 0 OR b.preparation <> 0 OR b.quarantine <> 0) AS has_stock
               FROM stock_balances b JOIN item_variants b_v ON b_v.id = b.variant_id $stockWhere GROUP BY b_v.item_id) stock ON stock.item_id = i.id" . $where;
        [$rows, $pg] = ListQuery::run($request,
            "i.id, i.sku, i.name, i.print_name, i.short_name, i.item_type, i.sourcing, i.category, i.type_label, i.item_group, i.section_group, i.uom, i.colour, i.section, i.floor, i.image_path,
             i.school_id, s.name AS school_name, i.party_id, cp.name AS client_name, i.wearer, i.class_range, i.base_rate, i.tax_rate,
             i.default_margin_pct, i.sales_discount_pct, i.lock_discount, i.loyalty_discount_pct, i.incentive_type, i.incentive_value,
             i.stock_tracked, i.customizable, i.barcode_per_piece, i.is_active, i.dhobi_stitch, i.dhobi_mark, i.updated_at,
             i.fabric_composition, i.wash_care, i.season, i.shrinkage_pct, i.defect_notes,
             (SELECT f.id FROM files f WHERE f.entity_type = 'item' AND f.entity_id = i.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS image_file_id,
             (SELECT COUNT(*) FROM item_variants v WHERE v.item_id = i.id AND v.is_active = 1) AS variant_count,
             (SELECT GROUP_CONCAT(COALESCE(NULLIF(v.size,''), CONCAT(UPPER(LEFT(v.tier, 1)), SUBSTRING(v.tier, 2)), NULLIF(v.colour,'')) ORDER BY v.sort_order, v.id SEPARATOR ', ') FROM item_variants v WHERE v.item_id = i.id AND v.is_active = 1) AS sizes,
             (SELECT GROUP_CONCAT(v.barcode SEPARATOR ', ') FROM item_variants v WHERE v.item_id = i.id AND v.barcode IS NOT NULL) AS barcodes,
             COALESCE(stock.on_hand, 0) AS on_hand",
            $from, array_merge($stockParams, $params), self::SORTABLE, 'updated', 'desc');

        $counts = Cast::counts('SELECT item_type AS k, COUNT(*) AS c FROM items GROUP BY item_type', []);
        // The values in use, for the list filters and the item form's suggestion dropdowns.
        $colours = Database::fetchColumn("SELECT DISTINCT colour FROM items WHERE colour IS NOT NULL AND colour <> '' ORDER BY colour LIMIT 100");
        $sections = Database::fetchColumn("SELECT DISTINCT section FROM items WHERE section IS NOT NULL AND section <> '' ORDER BY section LIMIT 100");
        $floors = Database::fetchColumn("SELECT DISTINCT floor FROM items WHERE floor IS NOT NULL AND floor <> '' ORDER BY floor LIMIT 100");
        $typeLabels = Database::fetchColumn("SELECT DISTINCT type_label FROM items WHERE type_label IS NOT NULL AND type_label <> '' ORDER BY type_label LIMIT 100");
        $itemGroups = Database::fetchColumn("SELECT DISTINCT item_group FROM items WHERE item_group IS NOT NULL AND item_group <> '' ORDER BY item_group LIMIT 100");
        $sectionGroups = Database::fetchColumn("SELECT DISTINCT section_group FROM items WHERE section_group IS NOT NULL AND section_group <> '' ORDER BY section_group LIMIT 100");
        $used = fn(string $col): array => Database::fetchColumn("SELECT DISTINCT `$col` FROM items WHERE `$col` IS NOT NULL AND `$col` <> '' ORDER BY `$col` LIMIT 100");
        Response::paginated(
            Cast::rows($rows, self::FLOATS, self::BOOLS, ['variant_count', 'school_id', 'party_id', 'image_file_id']),
            $pg,
            200,
            ['summary' => [
                'counts' => $counts + ['all' => array_sum($counts)],
                'colours' => $colours, 'sections' => $sections, 'floors' => $floors,
                'type_labels' => $typeLabels, 'item_groups' => $itemGroups, 'section_groups' => $sectionGroups,
                'brands' => $used('brand'), 'manufacturers' => $used('manufacturer'), 'seasons' => $used('season'),
                'fabric_compositions' => $used('fabric_composition'), 'hsn_codes' => $used('hsn_code'), 'class_ranges' => $used('class_range'),
            ]]
        );
    }

    // GET /items/{id}
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $item = Database::fetch(
            "SELECT i.*, s.name AS school_name, cp.name AS client_name, mp.name AS manufacturer_name,
                    (SELECT f.id FROM files f WHERE f.entity_type = 'item' AND f.entity_id = i.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS image_file_id
               FROM items i LEFT JOIN schools s ON s.id = i.school_id
               LEFT JOIN parties cp ON cp.id = i.party_id LEFT JOIN parties mp ON mp.id = i.manufacturer_party_id WHERE i.id = ?",
            [$id]
        );
        if (!$item) throw AppException::notFound('Item');
        $scopeParams = [];
        $scope = Scope::sql($request->user, 'b.location_id', $scopeParams);
        $variants = Cast::rows(Database::fetchAll(
            "SELECT v.*, COALESCE(SUM(b.on_hand),0) AS on_hand, COALESCE(SUM(b.on_hand - b.reserved),0) AS available
               FROM item_variants v LEFT JOIN stock_balances b ON b.variant_id = v.id$scope
              WHERE v.item_id = ? GROUP BY v.id ORDER BY v.sort_order, v.id", array_merge($scopeParams, [$id])
        ), ['on_hand', 'available'], ['is_active'], ['sort_order', 'version']);
        $sizeRates = Pricing::itemSizeRates($id);
        // What each variant sells for at the shop — an essential's three tiers are three rates.
        foreach ($variants as &$vr) {
            $p = Pricing::resolve((int)$vr['id'], 'retail', $item['school_id'] ? (int)$item['school_id'] : null);
            $vr['rate'] = $p['rate'] ?? null;
            $sizeRate = $sizeRates[$vr['id']] ?? null;
            $vr['size_rate'] = $sizeRate ? (float)$sizeRate['rate'] : null;
            $vr['size_price_rule_id'] = $sizeRate ? (int)$sizeRate['id'] : null;
        }
        unset($vr);
        $stock = Cast::rows(Database::fetchAll(
            "SELECT l.id AS location_id, l.name AS location, l.type, v.variant_sku, v.size, SUM(b.on_hand) AS on_hand, SUM(b.reserved) AS reserved, SUM(b.in_transit) AS in_transit,
                    SUM(b.preparation) AS preparation, SUM(b.quarantine) AS quarantine
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN locations l ON l.id = b.location_id
              WHERE v.item_id = ?$scope GROUP BY l.id, v.id
              HAVING SUM(b.on_hand) <> 0 OR SUM(b.in_transit) <> 0 OR SUM(b.reserved) <> 0 OR SUM(b.preparation) <> 0 OR SUM(b.quarantine) <> 0
              ORDER BY l.name, v.sort_order", array_merge([$id], $scopeParams)
        ), ['on_hand', 'reserved', 'in_transit', 'preparation', 'quarantine'], [], ['location_id']);
        $stock = array_map(fn($r) => $r + Stock::bucketTotals($r), $stock);
        $barcodes = Cast::rows(Database::fetchAll(
            'SELECT b.id, b.barcode, b.kind, b.pack_qty, v.variant_sku, p.name AS supplier_name
             FROM variant_barcodes b JOIN item_variants v ON v.id = b.variant_id LEFT JOIN parties p ON p.id = b.supplier_id
             WHERE v.item_id = ? ORDER BY v.sort_order, b.id', [$id]), ['pack_qty'], [], ['id']);
        $suppliers = Permission::can($request->user, 'purchase.view') ? Cast::rows(Database::fetchAll(
            "SELECT vi.id, vi.supplier_id, p.name AS supplier_name, v.variant_sku, vi.vendor_sku, vi.moq, vi.lead_days, vi.preferred,
                    vi.purchase_uom, vi.conversion_factor, i.uom AS stock_uom,
                    (SELECT pl.rate FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id
                      WHERE pl.variant_id = v.id AND po.supplier_id = vi.supplier_id AND po.status NOT IN ('draft','cancelled') ORDER BY po.id DESC, pl.id DESC LIMIT 1) AS last_rate
               FROM vendor_items vi JOIN item_variants v ON v.id = vi.variant_id JOIN items i ON i.id = v.item_id
               JOIN parties p ON p.id = vi.supplier_id WHERE v.item_id = ? ORDER BY vi.preferred DESC, p.name, v.sort_order", [$id]),
            ['moq', 'conversion_factor', 'last_rate'], ['preferred'], ['id', 'supplier_id', 'lead_days']) : [];
        $boms = Cast::rows(Database::fetchAll(
            "SELECT b.id, b.size, b.metres_per_pc, b.wastage_pct, b.version_no, b.status, CONCAT(fi.name, ' (', fv.variant_sku, ')') AS fabric
               FROM boms b JOIN item_variants fv ON fv.id = b.input_variant_id JOIN items fi ON fi.id = fv.item_id
              WHERE b.output_item_id = ? ORDER BY b.status, b.size, b.version_no DESC", [$id]
        ), ['metres_per_pc', 'wastage_pct']);
        $item = Cast::row($item, self::FLOATS, self::BOOLS, ['school_id', 'party_id', 'kit_fabric_variant_id', 'manufacturer_party_id', 'image_file_id', 'version']);
        $item['has_movements'] = self::hasMovements($id);
        $item['kit_fabric_label'] = $item['kit_fabric_variant_id'] ? Stock::variant((int)$item['kit_fabric_variant_id'])['label'] : null;
        Response::success(['item' => $item, 'variants' => $variants, 'stock' => $stock, 'boms' => $boms, 'barcodes' => $barcodes, 'suppliers' => $suppliers]);
    }

    // POST /items { …item, sizes?: ["S", {size:"M", barcode?:"12345", rate?:450}], tiers?: [{tier:"basic", rate:450}] }
    public function store(Request $request): void
    {
        Idempotency::run($request, 'items.create', function () use ($request) {
            [$data, $sizes, $tiers, $forcedPurchased] = $this->read($request, null);
            $this->assertSkuFree($data['sku'], null);
            if ($data['item_type'] === 'essential') $data['base_rate'] = min($tiers); // the fallback price is the cheapest tier
            $id = Database::insert('items', $data);
            if ($data['item_type'] === 'essential') {
                // One variant per quality tier, each with its own rate (a price rule on that variant).
                $vids = [];
                foreach (self::TIERS as $order => $tier) {
                    if (!isset($tiers[$tier])) continue;
                    $vid = $this->insertTierVariant($id, $data, $tier, $order);
                    $this->setTierRate($request, $id, $data['name'], $vid, $tier, $tiers[$tier]);
                    $vids[] = $vid;
                }
                // These items cannot carry a printed label of their own, so the counter sheet is
                // made from their barcodes — give them theirs now.
                Barcodes::assignVariants($vids);
                $sizeNames = array_keys($tiers);
            } else {
                $sizeNames = $sizes ? array_column($sizes, 'size') : [null];
                foreach ($sizes ?: [['size' => null, 'barcode' => null, 'rate' => null]] as $i => $size) {
                    $this->insertSize($request, $id, $data, $size, $i);
                }
            }
            Audit::log($request, 'item_created', 'items', $id, null, $data + ['sizes' => $sizeNames, 'tiers' => $tiers]);
            $item = Database::fetch('SELECT * FROM items WHERE id = ?', [$id]);
            $msg = $forcedPurchased ? 'Item created (accessories are bought in — sourcing set to Purchased)' : 'Item created';
            return [Cast::row($item, self::FLOATS, self::BOOLS), $msg, 201];
        });
    }

    // PUT /items/{id}  { …item, tiers?: [{tier, rate}] }  — an essential's tiers: a new tier adds a variant, a new rate changes its price
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        Idempotency::run($request, 'items.update', function () use ($request, $id) {
            [$data, $sizes, $tiers, $forcedPurchased] = $this->read($request, $id);
            $loaded = EditVersion::from($request->body());
            $row = Database::fetch('SELECT * FROM items WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Item');
            EditVersion::assert($row, $loaded, 'Item ' . $row['sku']);
            if (($row['is_active'] && !$data['is_active']) || ($row['stock_tracked'] && !$data['stock_tracked'])) {
                self::assertCanRetire($id);
            }
            foreach (['fabric_composition', 'wash_care', 'season', 'shrinkage_pct', 'defect_notes', 'base_rate'] as $key) {
                if (!array_key_exists($key, $request->body())) $data[$key] = $row[$key];
            }
            if ($data['uom'] !== $row['uom'] && self::hasMovements($id)) {
                throw AppException::businessRule('The unit cannot change after stock has moved for this item.');
            }
            if ($data['item_type'] !== $row['item_type'] && self::hasMovements($id)) {
                throw AppException::businessRule('The item type cannot change after stock has moved for this item.');
            }
            // A hostel essential is built on tier variants and a garment on size variants: switching later
            // would leave variants that do not fit the new type.
            if ($data['item_type'] !== $row['item_type'] && ($data['item_type'] === 'essential' || $row['item_type'] === 'essential')) {
                throw AppException::businessRule('A hostel essential cannot be changed to another type (or the reverse). Create a new item instead.');
            }
            if ($data['sku'] !== $row['sku']) $this->assertSkuFree($data['sku'], $id);
            if ($row['item_type'] === 'essential') $data['base_rate'] = $row['base_rate']; // set from the tiers below
            [$old, $new] = Audit::diff($row, $data);
            if ($new) {
                EditVersion::update('items', $data, $id, (int)$row['version'], 'Item ' . $row['sku']);
                Audit::log($request, isset($new['base_rate']) ? 'item_price_changed' : 'item_updated', 'items', $id, $old, $new);
            }
            if ($row['item_type'] === 'essential' && $tiers) {
                $vids = [];
                foreach (self::TIERS as $order => $tier) {
                    if (!isset($tiers[$tier])) continue;
                    $vid = (int)Database::value('SELECT id FROM item_variants WHERE item_id = ? AND tier = ?', [$id, $tier]);
                    if (!$vid) { $vid = $this->insertTierVariant($id, $data, $tier, $order); $vids[] = $vid; }
                    $this->setTierRate($request, $id, $data['name'], $vid, $tier, $tiers[$tier]);
                }
                Barcodes::assignVariants($vids);
                $cheapest = Database::value("SELECT MIN(rate) FROM price_rules WHERE item_id = ? AND variant_id IS NOT NULL AND channel = 'all' AND is_active = 1", [$id]);
                if ($cheapest !== null && (float)$cheapest !== (float)$row['base_rate']) Database::update('items', ['base_rate' => $cheapest], ['id' => $id]);
            }
            if ($sizes) {
                $existing = array_map(fn($size) => mb_strtolower((string)$size), Database::fetchColumn('SELECT size FROM item_variants WHERE item_id = ?', [$id]));
                $order = (int)Database::value('SELECT COALESCE(MAX(sort_order),0) FROM item_variants WHERE item_id = ?', [$id]);
                foreach ($sizes as $size) {
                    $normalized = mb_strtolower($size['size']);
                    if (in_array($normalized, $existing, true)) {
                        if ($size['barcode'] !== null || $size['rate'] !== null) {
                            throw AppException::conflict("Size {$size['size']} already exists. Edit it from the size details.");
                        }
                        continue;
                    }
                    $this->insertSize($request, $id, $data, $size, ++$order, true);
                    $existing[] = $normalized;
                }
            }
            $item = Database::fetch(
                "SELECT i.*, (SELECT f.id FROM files f WHERE f.entity_type = 'item' AND f.entity_id = i.id AND f.deleted_at IS NULL ORDER BY f.id DESC LIMIT 1) AS image_file_id
                   FROM items i WHERE i.id = ?",
                [$id]
            );
            $msg = $forcedPurchased ? 'Item saved (accessories are bought in — sourcing set to Purchased)' : 'Item saved';
            return [Cast::row($item, self::FLOATS, self::BOOLS, ['school_id', 'party_id', 'kit_fabric_variant_id', 'manufacturer_party_id', 'image_file_id', 'version']), $msg];
        });
    }

    // POST /items/{id}/variants  { size, colour?, barcode?, variant_sku?, tier?, rate? }
    public function addVariant(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $size = $in->str('size', false, 20);
        $colour = $in->str('colour', false, 60);
        $model = $in->str('model', false, 60, 'Model');
        $capacity = $in->str('capacity', false, 30, 'Capacity');
        $barcode = $in->str('barcode', false, 60);
        $vsku = $in->str('variant_sku', false, 60);
        $tier = $in->enum('tier', self::TIERS, false, null, 'Quality tier');
        $rate = $in->money('rate', false);
        $in->done();
        Idempotency::run($request, 'items.add_variant', function () use ($request, $id, $size, $colour, $model, $capacity, $barcode, $vsku, $tier, $rate) {
            $item = Database::fetch('SELECT id, sku, name, item_type FROM items WHERE id = ? FOR UPDATE', [$id]);
            if (!$item) throw AppException::notFound('Item');
            if ($item['item_type'] === 'essential') {
                if ($tier === null) throw AppException::validation(['tier' => 'Choose the quality tier — Basic, Standard or Premium']);
                if (Database::value('SELECT 1 FROM item_variants WHERE item_id = ? AND tier = ?', [$id, $tier])) {
                    throw AppException::conflict(ucfirst($tier) . ' already exists for ' . $item['name'] . '.');
                }
            } else {
                if ($tier !== null) throw AppException::validation(['tier' => 'Quality tiers are only for hostel essentials']);
                if ($size === null && $colour === null && $model === null && $capacity === null) throw AppException::validation(['size' => 'Give a size, colour, model or capacity']);
            }
            $vsku ??= $item['sku'] . '-' . strtoupper(preg_replace('/\s+/', '', (string)($tier ?? (implode('-', array_filter([$size, $model, $capacity], fn($x) => $x !== null)) ?: $colour))));
            $this->assertVariantSkuFree($vsku, null);
            $order = $tier !== null ? (int)array_search($tier, self::TIERS, true) : (int)Database::value('SELECT COALESCE(MAX(sort_order),0) + 1 FROM item_variants WHERE item_id = ?', [$id]);
            if ($rate !== null && $tier === null) self::assertSizePricingPermission($request);
            $vid = $this->insertVariant(['item_id' => $id, 'variant_sku' => $vsku, 'size' => $size, 'colour' => $colour, 'model' => $model, 'capacity' => $capacity, 'tier' => $tier, 'barcode' => $barcode, 'sort_order' => $order], $size ?? $tier ?? $vsku);
            if ($rate !== null) {
                if ($tier !== null) $this->setTierRate($request, $id, $item['name'], $vid, $tier, $rate);
                else Pricing::createItemSizeRate($request, $id, $vid, $item['name'], $size ?? $vsku, $rate);
            }
            Audit::log($request, 'variant_created', 'item_variants', $vid, null, compact('vsku', 'size', 'colour', 'tier', 'barcode', 'rate'));
            $row = Database::fetch('SELECT * FROM item_variants WHERE id = ?', [$vid]);
            return [Cast::row($row, [], ['is_active']), 'Variant added', 201];
        });
    }

    // PUT /variants/{id}  { barcode?, size?, colour?, is_active?, rate? }  (rate: an essential's tier price)
    public function updateVariant(Request $request): void
    {
        $vid = (int)$request->param('id');
        $in = new Input($request->body());
        $barcode = $in->str('barcode', false, 60);
        $size = $in->str('size', false, 20);
        $colour = $in->str('colour', false, 60);
        $model = $in->str('model', false, 60, 'Model');
        $capacity = $in->str('capacity', false, 30, 'Capacity');
        $active = $in->bool('is_active', true);
        $sort = $in->int('sort_order', false, -32768, 32767, 'Sort order');
        $rate = $in->money('rate', false);
        $in->done();
        $row = Database::transaction(function () use ($request, $vid, $barcode, $size, $colour, $model, $capacity, $active, $sort, $rate) {
            $v = Database::fetch('SELECT v.*, i.name AS item_name FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ? FOR UPDATE', [$vid]);
            if (!$v) throw AppException::notFound('Variant');
            if ($rate !== null && $v['tier'] === null) {
                self::assertSizePricingPermission($request);
                throw AppException::validation(['rate' => 'Use Price Rules to change the price of an existing size.']);
            }
            if (array_key_exists('is_active', $request->body()) && $v['is_active'] && !$active) self::assertCanRetire((int)$v['item_id'], $vid);
            $label = $size ?? $v['size'] ?? $v['tier'] ?? $v['variant_sku'];
            if ($barcode !== null && $barcode !== $v['barcode']) $this->assertBarcodeFree($barcode, $vid, $label);
            $data = array_intersect_key(['barcode' => $barcode, 'size' => $size, 'colour' => $colour, 'model' => $model, 'capacity' => $capacity, 'is_active' => $active ? 1 : 0, 'sort_order' => $sort ?? $v['sort_order']], $request->body());
            if ($v['tier'] !== null) unset($data['size']);
            EditVersion::claim('item_variants', $vid, EditVersion::from($request->body()), 'This size / variant');
            [$old, $new] = Audit::diff($v, $data);
            if ($new) {
                try {
                    Database::update('item_variants', $data, ['id' => $vid]);
                } catch (PDOException $e) {
                    if (($e->errorInfo[1] ?? null) === 1062 && str_contains($e->errorInfo[2] ?? '', 'uq_variants_barcode')) {
                        throw AppException::conflict("Size $label: Barcode $barcode is already in use.");
                    }
                    throw $e;
                }
                Audit::log($request, 'variant_updated', 'item_variants', $vid, $old, $new);
            }
            if ($rate !== null && $v['tier'] !== null) $this->setTierRate($request, (int)$v['item_id'], $v['item_name'], $vid, $v['tier'], $rate);
            return Database::fetch('SELECT * FROM item_variants WHERE id = ?', [$vid]);
        });
        Response::success(Cast::row($row, [], ['is_active']), 'Variant saved');
    }

    /**
     * POST /items/import  { rows: [{sku,name,item_type,category,uom,…,sizes:"S|M|L"}], dry_run }
     * The browser parses the CSV/Excel; the server validates every row and, unless
     * it is a dry run and only when every row is valid, creates them all at once.
     */
    public function import(Request $request): void
    {
        $in = new Input($request->body());
        $rows = $in->rows('rows', true, 2000, 'row');
        $dry = $in->bool('dry_run', true);
        $in->done();

        $errors = [];
        $clean = [];
        $seen = [];
        $forcedCount = 0;
        foreach ($rows as $i => $r) {
            try {
                $sizes = array_values(array_filter(array_map('trim', explode('|', (string)($r['sizes'] ?? '')))));
                $r['sizes'] = $sizes;
                // A hostel essential's tiers: "basic=450|standard=600|premium=800".
                $tierText = (string)($r['tiers'] ?? '');
                $r['tiers'] = [];
                foreach (array_filter(array_map('trim', explode('|', $tierText))) as $pair) {
                    [$t, $rt] = array_pad(array_map('trim', explode('=', $pair, 2)), 2, '');
                    $r['tiers'][] = ['tier' => strtolower($t), 'rate' => $rt];
                }
                [$data, $sz, $tiers, $forced] = $this->validate($r, null);
                if (isset($seen[$data['sku']])) throw AppException::validation(['sku' => 'SKU repeated in the file']);
                if (Database::value('SELECT 1 FROM items WHERE sku = ?', [$data['sku']])) throw AppException::validation(['sku' => 'SKU already exists']);
                $seen[$data['sku']] = true;
                if ($forced) $forcedCount++;
                $clean[] = [$data, $sz, $tiers];
            } catch (AppException $e) {
                $errors[] = ['row' => $i + 2, 'message' => $e->getMessage()];
            }
        }
        if ($dry || $errors) {
            Response::success(['valid' => count($clean), 'errors' => $errors, 'imported' => 0], $errors ? 'Fix the listed rows and import again' : 'Ready to import');
        }
        Database::transaction(function () use ($request, $clean) {
            foreach ($clean as [$data, $sizes, $tiers]) {
                if ($data['item_type'] === 'essential') $data['base_rate'] = min($tiers);
                $id = Database::insert('items', $data);
                if ($data['item_type'] === 'essential') {
                    $vids = [];
                    foreach (self::TIERS as $order => $tier) {
                        if (!isset($tiers[$tier])) continue;
                        $vid = $this->insertTierVariant($id, $data, $tier, $order);
                        $this->setTierRate($request, $id, $data['name'], $vid, $tier, $tiers[$tier]);
                        $vids[] = $vid;
                    }
                    Barcodes::assignVariants($vids);
                    continue;
                }
                foreach ($sizes ?: [['size' => null, 'barcode' => null, 'rate' => null]] as $i => $size) {
                    $this->insertSize($request, $id, $data, $size, $i);
                }
            }
            Audit::log($request, 'items_imported', 'items', null, null, ['count' => count($clean)]);
        });
        $msg = Stock::many(count($clean), 'item') . ' imported' . ($forcedCount ? ' (' . Stock::many($forcedCount, 'accessory item') . " set to Purchased — accessories are bought from suppliers)" : '');
        Response::success(['valid' => count($clean), 'errors' => [], 'imported' => count($clean)], $msg);
    }

    /**
     * GET /variants/search?q=&location_id=&channel=&school_id=&party_id=&type=&sourcing=&colour=&limit=&page=
     * The picker and the barcode scanner: an exact barcode / variant SKU match
     * comes first. With a location, each row carries what is available there;
     * with a channel, the price the engine gives. An essential's rows carry their `tier`
     * ("Bed · Premium"), and typing "bed" lists all three tiers.
     */
    public function searchVariants(Request $request): void
    {
        $q = trim((string)$request->query('q', ''));
        $loc = (int)$request->query('location_id', 0);
        $channel = (string)$request->query('channel', '');
        $type = (string)$request->query('type', '');
        $limit = max(1, min(50, (int)$request->query('limit', 20)));
        $page = max(1, min(ListQuery::MAX_PAGE, (int)$request->query('page', 1)));
        $offset = ($page - 1) * $limit;
        $params = [];
        $where = 'WHERE v.is_active = 1 AND i.is_active = 1';
        if ($q !== '') {
            $where .= ' AND (v.barcode = ? OR v.variant_sku LIKE ? OR i.sku LIKE ? OR i.name LIKE ? OR i.short_name LIKE ? OR i.print_name LIKE ? OR v.size = ? OR v.tier = ? OR EXISTS (SELECT 1 FROM variant_barcodes vb WHERE vb.variant_id = v.id AND vb.barcode = ?))';
            array_push($params, $q, "%$q%", "%$q%", "%$q%", "%$q%", "%$q%", $q, strtolower($q), $q);
        }
        if ($type !== '') {
            $types = array_values(array_intersect(explode(',', $type), self::TYPES));
            if ($types) { $where .= ' AND i.item_type IN (' . Database::placeholders($types) . ')'; array_push($params, ...$types); }
        }
        $sourcing = (string)$request->query('sourcing', '');
        if (in_array($sourcing, self::SOURCING, true)) { $where .= ' AND i.sourcing = ?'; $params[] = $sourcing; }
        if (($colour = trim((string)$request->query('colour', ''))) !== '') { $where .= ' AND (v.colour = ? OR i.colour = ?)'; array_push($params, $colour, $colour); }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND (i.school_id IS NULL OR i.school_id = ?)'; $params[] = $sid; }
        if ($iid = (int)$request->query('item_id', 0)) { $where .= ' AND v.item_id = ?'; $params[] = $iid; }
        if (($cat = trim((string)$request->query('category', ''))) !== '') { $where .= ' AND i.category = ?'; $params[] = $cat; }
        if ($request->query('barcode_per_piece', '') !== '') {
            $where .= ' AND i.barcode_per_piece = ?';
            $params[] = $request->query('barcode_per_piece') ? 1 : 0;
        }
        $total = (int)Database::value("SELECT COUNT(*) FROM item_variants v JOIN items i ON i.id = v.item_id $where", $params);
        $orderParams = [$q, $q];
        $rows = Database::fetchAll(
            "SELECT v.id, v.variant_sku, v.size, v.colour, v.tier, v.barcode, i.id AS item_id, i.sku, i.name, i.print_name, i.short_name, i.item_type, i.sourcing, i.uom, i.category,
                    i.school_id, i.customizable, i.barcode_per_piece, i.tax_rate,
                    i.default_margin_pct, i.sales_discount_pct, i.lock_discount, i.loyalty_discount_pct, i.incentive_type, i.incentive_value,
                    " . Stock::LABEL_SQL . " AS label
               FROM item_variants v JOIN items i ON i.id = v.item_id
              $where
              ORDER BY (v.barcode = ?) DESC, (v.variant_sku = ?) DESC, i.name, v.sort_order, v.id
              LIMIT $limit OFFSET $offset",
            array_merge($params, $orderParams)
        );
        $out = [];
        foreach ($rows as $r) {
            $r = Cast::row($r, ['tax_rate', 'default_margin_pct', 'sales_discount_pct', 'loyalty_discount_pct', 'incentive_value'], ['customizable', 'barcode_per_piece', 'lock_discount'], ['school_id']);
            if ($loc) $r += ['stock' => Stock::totals((int)$r['id'], $loc)];
            if ($channel !== '') {
                $p = Pricing::resolve((int)$r['id'], $channel, $sid ?: null, ((int)$request->query('party_id', 0)) ?: null);
                $r['price'] = $p;
            }
            $out[] = $r;
        }
        Response::paginated($out, ['total' => $total, 'page' => $page, 'per_page' => $limit, 'total_pages' => max(1, (int)ceil($total / $limit))]);
    }

    // GET /variants/{id}
    public function variant(Request $request): void
    {
        $v = Stock::variant((int)$request->param('id'));
        Response::success(Cast::row($v, [], ['stock_tracked', 'is_active', 'variant_active']));
    }

    // ── validation ─────────────────────────────────────────────────────────

    /** @return array{0: array, 1: array, 2: array<string,float>, 3: bool} item columns, sizes, [tier => rate], forcedPurchased */
    private function read(Request $request, ?int $id): array
    {
        $result = $this->validate($request->body(), $id);
        foreach ($result[1] as $size) {
            if ($size['rate'] !== null) {
                self::assertSizePricingPermission($request);
                break;
            }
        }
        return $result;
    }

    private function validate(array $body, ?int $id): array
    {
        if (isset($body['dhobi_mark']) && is_string($body['dhobi_mark'])) {
            $tDm = strtolower(trim($body['dhobi_mark']));
            $body['dhobi_mark'] = $tDm === '' ? null : $tDm;
        }
        if (isset($body['incentive_type']) && is_string($body['incentive_type'])) {
            $tInc = strtolower(trim($body['incentive_type']));
            $body['incentive_type'] = $tInc === '' ? null : $tInc;
        }
        $in = new Input($body);
        $type = $in->enum('item_type', self::TYPES, true, null, 'Item type');
        $rawSourcing = $in->enum('sourcing', self::SOURCING, false, ($type === 'essential' || $type === 'accessory') ? 'purchased' : 'manufactured', 'Sourcing');
        // V3-1: Accessories are always bought from vendors, never manufactured.
        $forcedPurchased = $type === 'accessory' && $rawSourcing !== 'purchased';
        $sourcing = $type === 'accessory' ? 'purchased' : $rawSourcing;
        $dhobiMark = $in->enum('dhobi_mark', self::DHOBI_MARKS, false, null, 'Dhobi number marking');
        $legacyStitch = $in->bool('dhobi_stitch', false);
        $incentiveType = $in->enum('incentive_type', self::INCENTIVE_TYPES, false, 'none', 'Salesman incentive');
        $rawIncentiveVal = $in->num('incentive_value', false, 0, 9999999.99, 'Incentive value');
        $data = [
            'sku'          => strtoupper((string)$in->str('sku', true, 40, 'SKU / code')),
            'name'         => $in->str('name', true, 160, 'Item name'),
            'print_name'   => $in->str('print_name', false, 120, 'Print name'),
            'short_name'   => $in->str('short_name', false, 40, 'Short name'),
            'item_type'    => $type,
            // Hostel essentials and accessories are bought in; uniforms and cut kits are made unless set otherwise.
            'sourcing'     => $sourcing,
            'category'     => $in->str('category', true, 60, 'Category / style'),
            'type_label'   => $in->str('type_label', false, 60, 'Type'),
            'item_group'   => $in->str('item_group', false, 60, 'Group'),
            'section_group'=> $in->str('section_group', false, 60, 'Section group'),
            'uom'          => $in->enum('uom', ['m', 'pc', 'set'], true, null, 'Unit'),
            'colour'       => $in->str('colour', false, 60),
            'section'      => $in->str('section', false, 60, 'Section'),
            'floor'        => $in->str('floor', false, 40, 'Floor'),
            'school_id'    => $in->int('school_id', false, 1),
            // A corporate client's own product (requiremt2.md 6.3): its name tag, colours, fit.
            'party_id'     => $in->int('party_id', false, 1),
            'wearer'       => $in->enum('wearer', ['boys', 'girls', 'unisex', 'men', 'women'], false, null, 'Wearer'),
            'class_range'  => $in->str('class_range', false, 80, 'Classes'),
            'fabric_width' => $in->num('fabric_width', false, 0, 500),
            'gsm'          => $in->num('gsm', false, 0, 2000),
            'fabric_composition' => $in->str('fabric_composition', false, 160),
            'wash_care'    => $in->str('wash_care', false, 500),
            'season'      => $in->str('season', false, 60),
            'shrinkage_pct' => $in->num('shrinkage_pct', false, 0, 100),
            'defect_notes' => $in->str('defect_notes', false, 500),
            'base_rate'    => $in->money('base_rate', false, true),
            'tax_rate'     => $in->num('tax_rate', false, 0, 28),
            'hsn_code'     => $in->str('hsn_code', false, 10),
            'default_margin_pct'   => $in->num('default_margin_pct', false, 0, 1000, 'Default margin %'),
            'sales_discount_pct'   => $in->num('sales_discount_pct', false, 0, 100, 'Counter discount %'),
            'lock_discount'        => $in->bool('lock_discount', false) ? 1 : 0,
            'loyalty_discount_pct' => $in->num('loyalty_discount_pct', false, 0, 100, 'Loyalty card discount %'),
            'incentive_type'       => $incentiveType ?? 'none',
            'incentive_value'      => null,
            'stock_tracked'=> $in->bool('stock_tracked', true) ? 1 : 0,
            'customizable' => $in->bool('customizable', false) ? 1 : 0,
            // Brief v2 I5: the brand it is sold under, who made it, and whether it waits for our label after receipt.
            'brand'        => $in->str('brand', false, 80, 'Selling brand'),
            'manufacturer' => $in->str('manufacturer', false, 120, 'Manufacturer'),
            'manufacturer_party_id' => $in->int('manufacturer_party_id', false, 1),
            'needs_labelling' => $in->bool('needs_labelling', false) ? 1 : 0,
            'needs_logo' => $in->bool('needs_logo', false) ? 1 : 0,
            'barcode_per_piece' => $in->bool('barcode_per_piece', false) ? 1 : 0,
            // V3-2: Towels, plates, trunks, books, shoes: how the student's dhobi number is marked before handover.
            'dhobi_mark'   => 'none',
            'dhobi_stitch' => 0,
            'kit_fabric_variant_id' => $in->int('kit_fabric_variant_id', false, 1),
            'kit_metres'   => $in->num('kit_metres', false, 0.001, 1000),
            'is_active'    => $in->bool('is_active', true) ? 1 : 0,
        ];
        $sizes = $this->readSizes($body['sizes'] ?? null, $type, $in);
        // A hostel essential's quality tiers: [{tier: "basic", rate: 450}, …] — each becomes a variant with its own rate.
        $tiers = [];
        if ($type === 'essential') {
            $rows = $in->rows('tiers', false, 3, 'tier');
            foreach ($rows as $n => $row) {
                $t = new Input($row);
                $tier = $t->enum('tier', self::TIERS, true, null, 'Quality tier');
                $rate = $t->money('rate', true, false, 9999999.99, 'Rate for ' . ($tier ?? 'the tier'));
                $in->absorb($t, "tiers.$n");
                if ($tier !== null && isset($tiers[$tier])) $in->fail("tiers.$n.tier", ucfirst($tier) . ' is listed twice — one variant per tier');
                if ($tier !== null && $rate !== null) $tiers[$tier] = $rate;
            }
            if (!$tiers && $id === null && !$in->errors()) $in->fail('tiers', 'A hostel essential needs at least one quality tier (Basic, Standard or Premium) with its rate');
        }
        $in->done();
        if ($data['sku'] !== '' && !preg_match('/^[A-Z0-9][A-Z0-9\-_.\/]*$/', $data['sku'])) {
            throw AppException::validation(['sku' => 'SKU may use letters, digits and - _ . /']);
        }
        // BR-03: the type fixes the unit.
        $expected = ['fabric' => 'm', 'garment' => 'pc', 'cut_kit' => 'set', 'accessory' => 'pc', 'essential' => 'pc'][$type];
        if ($type !== 'accessory' && $data['uom'] !== $expected) {
            throw AppException::validation(['uom' => match ($type) {
                'fabric' => 'Fabric is stocked in metres', 'garment' => 'Uniforms are stocked in pieces',
                'cut_kit' => 'Cut kits are stocked in sets', 'essential' => 'Hostel essentials are counted in pieces',
            }]);
        }
        if ($type === 'cut_kit') {
            if (!$data['kit_fabric_variant_id'] || !$data['kit_metres']) {
                throw AppException::validation(['kit_metres' => 'A cut kit needs the fabric it is cut from and the metres per set']);
            }
            $fab = Stock::variant($data['kit_fabric_variant_id']);
            if ($fab['item_type'] !== 'fabric') throw AppException::validation(['kit_fabric_variant_id' => 'Choose a fabric']);
        } else {
            $data['kit_fabric_variant_id'] = null;
            $data['kit_metres'] = null;
        }
        if ($type !== 'fabric') { $data['fabric_width'] = null; $data['gsm'] = null; }
        if ($data['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$data['school_id']])) {
            throw AppException::validation(['school_id' => 'School not found']);
        }
        if ($data['party_id'] && $data['school_id']) throw AppException::validation(['party_id' => 'A product is for a school or for a corporate client, not both']);
        if ($data['party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$data['party_id']])) throw AppException::validation(['party_id' => 'Client not found']);
        // "LKG-UKG, 1 to 5" is kept as the classes it names, so a pattern and a report read it the same way.
        if ($data['class_range'] !== null) {
            if (!$data['school_id']) throw AppException::validation(['class_range' => 'Classes are given for a school product']);
            $data['class_range'] = ClassLabels::text(ClassLabels::expand($data['class_range'])) ?: null;
        }
        if (!in_array($type, ['garment', 'cut_kit'], true)) { $data['wearer'] = null; $data['class_range'] = null; }
        if ($data['manufacturer_party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$data['manufacturer_party_id']])) {
            throw AppException::validation(['manufacturer_party_id' => 'Contact not found']);
        }
        if ($type === 'fabric') {
            $data['needs_labelling'] = 0;
            $data['barcode_per_piece'] = 0;
        }
        if (!in_array($type, ['essential', 'garment', 'accessory'], true)) {
            $dhobiMark = 'none';
        } elseif ($dhobiMark === null) {
            $dhobiMark = $legacyStitch ? 'stitch' : 'none';
        }
        $data['dhobi_mark'] = $dhobiMark;
        $data['dhobi_stitch'] = $dhobiMark !== 'none' ? 1 : 0;
        if ($data['lock_discount'] && $data['sales_discount_pct'] !== null && (float)$data['sales_discount_pct'] > 0) {
            throw AppException::validation(['sales_discount_pct' => 'Counter discount % cannot be set when discount is locked on this item']);
        }
        if ($data['incentive_type'] === 'pct') {
            if ($rawIncentiveVal === null || $rawIncentiveVal > 100) {
                throw AppException::validation(['incentive_value' => 'Incentive % must be between 0 and 100']);
            }
            $data['incentive_value'] = round($rawIncentiveVal, 2);
        } elseif ($data['incentive_type'] === 'per_piece') {
            if ($rawIncentiveVal === null) {
                throw AppException::validation(['incentive_value' => 'Enter the ₹ per piece incentive']);
            }
            $data['incentive_value'] = round($rawIncentiveVal, 2);
        }
        return [$data, $sizes, $tiers, $forcedPurchased];
    }

    private function readSizes(mixed $sizes, ?string $type, Input $in): array
    {
        if (!is_array($sizes)) return [];
        $rows = [];
        foreach ($sizes as $i => $entry) {
            if (!is_array($entry)) {
                $size = trim((string)$entry);
                if (in_array($type, ['fabric', 'essential'], true) || $size === '' || mb_strlen($size) > 20) continue;
                $rows[mb_strtolower($size)] ??= ['size' => $size, 'barcode' => null, 'rate' => null];
                continue;
            }
            if (in_array($type, ['fabric', 'essential'], true)) {
                $in->fail("sizes.$i", 'This item type does not use sizes.');
                continue;
            }
            $row = new Input($entry);
            $size = $row->str('size', true, 20);
            $barcode = $row->str('barcode', false, 60);
            $rate = $row->money('rate', false, false, 9999999.99, 'Selling price');
            $in->absorb($row, "sizes.$i");
            if ($size === null) continue;
            $key = mb_strtolower($size);
            if (isset($rows[$key])) {
                $in->fail("sizes.$i.size", "Size $size is listed twice.");
                continue;
            }
            $rows[$key] = compact('size', 'barcode', 'rate');
        }
        return array_values($rows);
    }

    private static function assertSizePricingPermission(Request $request): void
    {
        if (!Permission::can($request->user, 'prices.manage')) {
            throw AppException::forbidden('You need permission to manage prices to set a selling price for a size.');
        }
    }

    private function insertSize(Request $request, int $itemId, array $item, array $row, int $order, bool $audit = false): void
    {
        ['size' => $size, 'barcode' => $barcode, 'rate' => $rate] = $row;
        $vsku = $size === null ? $item['sku'] : $item['sku'] . '-' . strtoupper(preg_replace('/\s+/', '', $size));
        $this->assertVariantSkuFree($vsku, null);
        $data = ['item_id' => $itemId, 'variant_sku' => $vsku, 'size' => $size, 'colour' => $item['colour'], 'barcode' => $barcode, 'sort_order' => $order];
        $vid = $this->insertVariant($data, $size ?? $vsku);
        if ($rate !== null) Pricing::createItemSizeRate($request, $itemId, $vid, $item['name'], $size, $rate);
        if ($audit || $barcode !== null) Audit::log($request, 'variant_created', 'item_variants', $vid, null, $data);
    }

    private function insertVariant(array $data, string $label): int
    {
        $barcode = $data['barcode'];
        if ($barcode !== null) $this->assertBarcodeFree($barcode, null, $label);
        try {
            return Database::insert('item_variants', $data);
        } catch (PDOException $e) {
            if (($e->errorInfo[1] ?? null) === 1062 && str_contains($e->errorInfo[2] ?? '', 'uq_variants_barcode')) {
                throw AppException::conflict("Size $label: Barcode $barcode is already in use.");
            }
            throw $e;
        }
    }

    /** The variant of an essential for one quality tier: "BED-PREMIUM". */
    private function insertTierVariant(int $itemId, array $item, string $tier, int $order): int
    {
        $vsku = $item['sku'] . '-' . strtoupper($tier);
        $this->assertVariantSkuFree($vsku, null);
        return Database::insert('item_variants', [
            'item_id' => $itemId, 'variant_sku' => $vsku, 'colour' => $item['colour'] ?? null, 'tier' => $tier, 'sort_order' => $order,
        ]);
    }

    /**
     * An essential tier's selling rate lives where every other rate does — a price rule for that
     * variant on all channels — so POS, orders and the website read it from the one price engine.
     * Setting the same rate again changes nothing; a new rate changes the rule and is audited.
     */
    private function setTierRate(Request $request, int $itemId, string $itemName, int $variantId, string $tier, float $rate): void
    {
        $rule = Database::fetch(
            "SELECT id, rate FROM price_rules WHERE item_id = ? AND variant_id = ? AND channel = 'all' AND school_id IS NULL AND party_id IS NULL AND min_qty = 0 AND is_active = 1
              ORDER BY id DESC LIMIT 1 FOR UPDATE",
            [$itemId, $variantId]
        );
        if ($rule) {
            if (abs((float)$rule['rate'] - $rate) < 0.005) return;
            Database::execute('UPDATE price_rules SET rate = ?, approved_by = ?, version = version + 1 WHERE id = ?', [$rate, (int)($request->user['user_id'] ?? 0) ?: null, (int)$rule['id']]);
            Audit::log($request, 'item_price_changed', 'price_rules', (int)$rule['id'], ['rate' => (float)$rule['rate']], ['rate' => $rate, 'tier' => $tier]);
            return;
        }
        $ruleId = Database::insert('price_rules', [
            'name' => $itemName . ' · ' . ucfirst($tier) . ' rate', 'item_id' => $itemId, 'variant_id' => $variantId, 'channel' => 'all',
            'rate' => $rate, 'valid_from' => date('Y-m-d'), 'tax_included' => 1, 'priority' => 100, 'approved_by' => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);
        Audit::log($request, 'price_rule_created', 'price_rules', $ruleId, null, ['item_id' => $itemId, 'variant_id' => $variantId, 'tier' => $tier, 'rate' => $rate]);
    }

    private function assertSkuFree(string $sku, ?int $exceptId): void
    {
        if (Database::value('SELECT 1 FROM items WHERE sku = ? AND id <> ?', [$sku, $exceptId ?? 0])) {
            throw AppException::conflict("SKU $sku is already used by another item.");
        }
    }

    private function assertVariantSkuFree(string $vsku, ?int $exceptId): void
    {
        if (Database::value('SELECT 1 FROM item_variants WHERE variant_sku = ? AND id <> ?', [$vsku, $exceptId ?? 0])) {
            throw AppException::conflict("Variant SKU $vsku already exists.");
        }
    }

    private function assertBarcodeFree(string $barcode, ?int $exceptId, string $label): void
    {
        if (Barcodes::taken($barcode, $exceptId)) {
            throw AppException::conflict("Size $label: Barcode $barcode is already in use.");
        }
    }

    private static function assertCanRetire(int $itemId, ?int $variantId = null): void
    {
        $where = $variantId === null ? 'v.item_id = ?' : 'v.id = ?';
        $id = $variantId ?? $itemId;
        if (Database::value("SELECT 1 FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id WHERE $where
              AND (b.on_hand <> 0 OR b.reserved <> 0 OR b.in_transit <> 0 OR b.quarantine <> 0 OR b.preparation <> 0) LIMIT 1 FOR UPDATE", [$id])) {
            throw AppException::businessRule('Move or count out the remaining stock before deactivating this item or variant.');
        }
        $open = Database::value("SELECT 1 FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.po_id
                JOIN item_variants v ON v.id = l.variant_id WHERE $where AND p.status NOT IN ('received','closed','cancelled') AND l.qty > l.received_qty
            UNION ALL SELECT 1 FROM sales_order_lines l JOIN sales_orders s ON s.id = l.so_id
                JOIN item_variants v ON v.id = l.variant_id WHERE $where AND s.status NOT IN ('dispatched','delivered','cancelled') AND l.qty > l.dispatched_qty
            UNION ALL SELECT 1 FROM work_order_lines l JOIN work_orders w ON w.id = l.wo_id
                JOIN item_variants v ON v.id = l.variant_id WHERE $where AND w.status NOT IN ('completed','closed','cancelled')
            LIMIT 1", [$id, $id, $id]);
        if ($open) throw AppException::businessRule('Close the open purchase orders, sales orders or Work Cards before deactivating this item or variant.');
    }

    private static function hasMovements(int $itemId): bool
    {
        return (bool)Database::value(
            'SELECT 1 FROM stock_movements m JOIN item_variants v ON v.id = m.variant_id WHERE v.item_id = ? LIMIT 1', [$itemId]
        );
    }
}
