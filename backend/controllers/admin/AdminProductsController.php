<?php
declare(strict_types=1);

/**
 * Admin Product Controller (Consumables Catalog)
 * GET    /admin/products              — list products
 * GET    /admin/products/{id}         — single product
 * POST   /admin/products             — create product
 * PUT    /admin/products/{id}         — update product
 * DELETE /admin/products/{id}         — permanently delete only if never used
 */
class AdminProductsController
{
    /**
     * What is actually on the shelf, as a SQL expression.
     *
     * `stock_qty` is everything ever RECEIVED and only ever goes up — it counts
     * stock sitting in a technician's van and stock already buried in a wall.
     * The shelf is `stock_qty` minus what has been consumed, minus what is still
     * out on an open issue.
     *
     * This is the same expression AdminTicketMaterialController::catalogue()
     * uses. It lives here as well because every caller that has invented its own
     * answer has got it wrong: src/pages/Sales.tsx was reading `stock_qty` as
     * "on hand", so the sale picker offered 17 GPON Modems when 13 were on the
     * shelf and 4 were out with a technician — and its own "only N on hand"
     * warning quoted the inflated figure. The server refused the sale, but only
     * after the user had filled the form.
     *
     * GREATEST(...,0) because a data repair that lowers `stock_qty` below what
     * is already issued would otherwise show a negative shelf.
     */
    private const ON_HAND_SQL = 'GREATEST(stock_qty
          - COALESCE((SELECT SUM(si.qty_consumed)
                           + SUM(CASE WHEN si.closed_at IS NULL
                                      THEN si.qty_issued - si.qty_returned - si.qty_consumed
                                      ELSE 0 END)
                        FROM stock_issues si
                       WHERE si.tenant_id = products.tenant_id
                         AND si.product_id = products.id), 0), 0)';

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'name'     => 'name',
        'sku'      => 'sku',
        'category' => 'category',
        'unit'     => 'unit',
        'price'    => 'unit_price',
        'stock'    => 'stock_qty',
        'active'   => 'is_active',
        'created'  => 'created_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql    = 'FROM products WHERE tenant_id = ?';
        $params = [$tenantId];

        if ($cat = $request->query('category')) {
            $sql .= ' AND category = ?'; $params[] = $cat;
        }
        // Both spellings accepted. The Sales Items page has always sent
        // `is_active` while this only ever read `active`, so its Active/Inactive
        // filter has silently done nothing; other pages send `active`. Reading
        // either fixes the filter without breaking the callers that were right.
        $active = $request->query('active') ?? $request->query('is_active');
        if ($active !== null && $active !== '') {
            $sql .= ' AND is_active = ?'; $params[] = $active === '0' ? 0 : 1;
        }
        if ($q = $request->query('search')) {
            $sql .= ' AND (name LIKE ? OR sku LIKE ?)';
            $like = '%'.$q.'%'; $params[] = $like; $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, 'products.*, ' . self::ON_HAND_SQL . ' AS on_hand',
            $sql, $params, self::SORTABLE, 'id',
            'desc'
        );

        $out = array_map([$this, 'format'], $rows);

        /*
         * A serialised item's shelf is its UNITS, and `on_hand` cannot see them.
         *
         * `stock_qty` minus issues describes cable and connectors — things
         * measured off a reel. A box is not measured, it is counted, and its
         * units live in `machines`; `on_hand` for one of those is arithmetic
         * over a column nothing maintains, so the sales picker offered "17 on
         * hand" for an item with four boxes actually on the shelf.
         *
         * Counted here for the whole page in ONE query rather than per row —
         * show() can afford serialisedCounts() per product because it reads
         * one.
         */
        $names = [];
        foreach ($out as $r) if ($r['is_serialised'] && $r['name'] !== '') $names[] = (string)$r['name'];
        if ($names !== []) {
            $counts = $this->serialisedShelf($names, $tenantId);
            foreach ($out as &$r) {
                if (!$r['is_serialised']) continue;
                $key = mb_strtolower(trim((string)$r['name']));
                $r['serialised_in_stock'] = $counts[$key]['in_stock'] ?? 0;
                $r['serialised_sold']     = $counts[$key]['sold'] ?? 0;
                // What can still be PUT ON AN ORDER, which is smaller than the
                // shelf whenever a draft order is holding units. Kept apart
                // from `serialised_in_stock` so that field goes on meaning what
                // it means on the item page — how many boxes are physically
                // there — rather than quietly changing sense between screens.
                $r['serialised_free']     = $counts[$key]['free'] ?? 0;
            }
            unset($r);
        }

        Response::paginated($out, $pagination);
    }

    /**
     * How many units of each named serialised item are on the shelf, and how
     * many have gone — one query for a page of products.
     *
     * A unit on somebody's draft sales order is NOT on the shelf. It is still
     * `in_stock` (nothing has moved yet) but it is promised, and offering it
     * again is how one serial ends up on two orders.
     *
     * @param  array<int,string> $names
     * @return array<string,array{in_stock:int,free:int,sold:int}> keyed by lowercased name
     */
    private function serialisedShelf(array $names, int $tenantId): array
    {
        $names = array_values(array_unique($names));
        $marks = implode(',', array_fill(0, count($names), '?'));

        try {
            $claimed = self::hasSaleItems()
                ? " AND NOT EXISTS (
                        SELECT 1 FROM mptv_sale_items li
                          JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = m.tenant_id
                         WHERE li.unit_id = m.id AND s.status <> 'void'" . Mptv::activeSaleLine('li') . ")"
                : '';
            $rows = Database::fetchAll(
                "SELECT LOWER(TRIM(m.item_type)) AS k,
                        SUM(CASE WHEN m.status = 'in_stock' THEN 1 ELSE 0 END) AS free_now,
                        SUM(CASE WHEN m.status IN ('issued', 'active') THEN 1 ELSE 0 END) AS sold
                   FROM machines m
                  WHERE m.tenant_id = ? AND m.inventory_class = 'stock'
                    AND LOWER(TRIM(m.item_type)) IN ($marks)
                  GROUP BY LOWER(TRIM(m.item_type))",
                array_merge([$tenantId], array_map(static fn ($n) => mb_strtolower(trim((string)$n)), $names))
            );
            $free = [];
            if ($claimed !== '') {
                $freeRows = Database::fetchAll(
                    "SELECT LOWER(TRIM(m.item_type)) AS k, COUNT(*) AS c
                       FROM machines m
                      WHERE m.tenant_id = ? AND m.inventory_class = 'stock' AND m.status = 'in_stock'
                        AND LOWER(TRIM(m.item_type)) IN ($marks)" . $claimed . '
                      GROUP BY LOWER(TRIM(m.item_type))',
                    array_merge([$tenantId], array_map(static fn ($n) => mb_strtolower(trim((string)$n)), $names))
                );
                foreach ($freeRows as $r) $free[(string)$r['k']] = (int)$r['c'];
            }

            $by = [];
            foreach ($rows as $r) {
                $k = (string)$r['k'];
                $by[$k] = [
                    'in_stock' => (int)$r['free_now'],
                    'free'     => $claimed !== '' ? ($free[$k] ?? 0) : (int)$r['free_now'],
                    'sold'     => (int)$r['sold'],
                ];
            }
            return $by;
        } catch (\Throwable $e) {
            error_log('[Products] serialised shelf failed: ' . $e->getMessage());
            return [];
        }
    }

    /** Whether the sales tables are in — see serialisedShelf(). */
    private static function hasSaleItems(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_sale_items']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Products] sale-items probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    public function show(Request $request): void
    {
        $id       = (int) $request->param('id');
        $tenantId = Database::tenantId();
        $row      = Database::fetch('SELECT products.*, ' . self::ON_HAND_SQL . ' AS on_hand FROM products WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Product not found', 404);

        $data = $this->format($row);
        // A serialised item is received as machines, one per serial — so its
        // stock never touches products.stock_qty and both stock_qty and on_hand
        // stay 0. The real count lives in `machines` (inventory_class = 'stock',
        // item_type = this product's name, the key the Items page groups on).
        // Read it back so the detail page shows what the shelf actually holds
        // instead of the 0 the column carries.
        if (!empty($row['is_serialised'])) {
            $data = array_merge($data, $this->serialisedCounts((string)$row['name'], $tenantId));
        }
        Response::success($data);
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $name  = trim((string)($body['name']  ?? ''));
        $sku   = trim((string)($body['sku']   ?? ''));
        $priceInput = $body['unit_price'] ?? null;
        if (!is_numeric($priceInput)) Response::error('Unit price must be numeric', 422);
        $price = (float)$priceInput;
        if (!is_finite($price)) Response::error('Unit price must be finite', 422);

        $stockInput = $body['stock_qty'] ?? 0;
        if (filter_var($stockInput, FILTER_VALIDATE_INT) === false) Response::error('Stock quantity must be an integer', 422);
        $stockQty = (int)$stockInput;

        if (!$name)      Response::error('Name is required', 422);
        if ($price <= 0) Response::error('Unit price must be greater than zero', 422);
        if ($price > 99_999_999.99) Response::error('Unit price exceeds the supported limit', 422);
        if ($stockQty < 0 || $stockQty > 2_147_483_647) Response::error('Stock quantity is outside the supported range', 422);

        $fields = [
            'tenant_id'  => $tenantId,
            'name'       => $name,
            'category'   => trim((string)($body['category']    ?? '')),
            'description'=> trim((string)($body['description'] ?? '')),
            'unit'       => trim((string)($body['unit']        ?? 'Piece')),
            'unit_price' => $price,
            'stock_qty'  => $stockQty,
            'is_active'  => isset($body['is_active']) ? ((bool)$body['is_active'] ? 1 : 0) : 1,
            // Decides where a receipt of this item lands — machines, or stock.
            'is_serialised' => !empty($body['is_serialised']) ? 1 : 0,
        ] + $this->taxFields($body, true) + $this->buyFields($body, true);

        // The SKU is no longer typed on the Items form — the desk names the thing
        // and describes it, and the code is allocated from the ITM sequence, the
        // same one the purchase flow uses. A hand-typed SKU is still honoured when
        // it is free, so nothing that does send one breaks.
        if ($sku === '') {
            [$id] = Mptv::insertProductWithItemCode($tenantId, $fields);
        } else {
            $dup = Database::fetch('SELECT id FROM products WHERE sku = ? AND tenant_id = ? LIMIT 1', [$sku, $tenantId]);
            if ($dup) Response::error('SKU already exists', 409);
            $fields['sku'] = $sku;
            $id = Database::insert('products', $fields);
        }

        $row = Database::fetch('SELECT * FROM products WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($row), 'Created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int) $request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $product = Database::fetch('SELECT * FROM products WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$product) Response::error('Product not found', 404);

        $updates = [];
        foreach (['name','category','description','unit'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (array_key_exists('name', $updates) && $updates['name'] === '') {
            Response::error('Name is required', 422);
        }
        if (isset($body['unit_price'])) {
            if (!is_numeric($body['unit_price'])) Response::error('Unit price must be numeric', 422);
            $price = (float)$body['unit_price'];
            if (!is_finite($price) || $price <= 0 || $price > 99_999_999.99) Response::error('Unit price must be finite, positive, and within the supported limit', 422);
            $updates['unit_price'] = $price;
        }
        if (isset($body['stock_qty'])) {
            if (filter_var($body['stock_qty'], FILTER_VALIDATE_INT) === false || (int)$body['stock_qty'] < 0 || (int)$body['stock_qty'] > 2_147_483_647) Response::error('Stock quantity must be a supported non-negative integer', 422);
            $updates['stock_qty'] = (int)$body['stock_qty'];
        }
        if (isset($body['is_active']))     $updates['is_active']     = (bool)$body['is_active'] ? 1 : 0;
        if (isset($body['is_serialised'])) $updates['is_serialised'] = (bool)$body['is_serialised'] ? 1 : 0;
        $updates += $this->taxFields($body, false);
        $updates += $this->buyFields($body, false);

        if (!empty($updates)) {
            Database::beginTransaction();
            try {
                Database::update('products', $updates, ['id' => $id, 'tenant_id' => $tenantId]);

                // Serial-numbered stock units cache catalogue values for old
                // reports, but the Item is the source of truth. Keep those
                // copies aligned when the Item page is the place being edited,
                // and attach legacy name-linked rows to its SKU while here.
                $serialised = array_key_exists('is_serialised', $updates)
                    ? (bool)$updates['is_serialised']
                    : !empty($product['is_serialised']);
                if ($serialised && self::hasMachineItemLink()) {
                    $cache = ['item_code' => (string)$product['sku']];
                    if (array_key_exists('name', $updates)) {
                        $cache['name'] = $updates['name'];
                        $cache['item_type'] = $updates['name'];
                    }
                    foreach (['category', 'unit', 'unit_price', 'hsn_code', 'gst_rate', 'buy_price', 'buy_gst_rate'] as $field) {
                        if (array_key_exists($field, $updates)) $cache[$field] = $updates[$field];
                    }

                    $sets = [];
                    $params = [];
                    foreach ($cache as $column => $value) {
                        $sets[] = '`' . $column . '` = ?';
                        $params[] = $value;
                    }
                    $oldName = mb_strtolower(trim((string)$product['name']));
                    array_push($params, $tenantId, 'stock', (string)$product['sku'], '', $oldName, $oldName);
                    Database::execute(
                        'UPDATE machines SET ' . implode(', ', $sets)
                        . ' WHERE tenant_id = ? AND inventory_class = ?'
                        . ' AND (item_code = ? OR ((item_code IS NULL OR item_code = ?)'
                        . ' AND (LOWER(TRIM(name)) = ? OR LOWER(TRIM(item_type)) = ?)))',
                        $params
                    );
                }
                Database::commit();
            } catch (\Throwable $e) {
                Database::rollBack();
                throw $e;
            }
        }

        $row = Database::fetch('SELECT * FROM products WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        Response::success($this->format($row));
    }

    public function destroy(Request $request): void
    {
        $id       = (int) $request->param('id');
        $tenantId = Database::tenantId();

        try {
            InventoryDeletionGuard::assertProductUnused($id, $tenantId);
            Database::execute('DELETE FROM products WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        } catch (AppException $e) {
            Response::error($e->getMessage(), $e->getCode());
        } catch (Throwable $e) {
            error_log('[Product delete] ' . $e->getMessage());
            Response::error('This stock item is linked to other data. Make it inactive instead.', 409);
        }

        Response::success(null, 'Unused stock item permanently deleted');
    }


    /**
     * The two fields a tax invoice needs on a catalogue line (migration 160).
     *
     * `gst_rate` stays NULL when nothing was typed, and NULL is not zero: it
     * means "nobody has set one", and the tenant default answers for it at
     * print time. Storing 0 would print a tax invoice showing no tax, which
     * looks finished and is wrong.
     */
    private function taxFields(array $body, bool $forInsert): array
    {
        if (!self::hasTaxColumns()) return [];

        $out = [];
        if ($forInsert || array_key_exists('hsn_code', $body)) {
            $hsn = strtoupper(trim((string)($body['hsn_code'] ?? '')));
            if ($hsn !== '' && !preg_match('/^[0-9]{4,8}$/', $hsn)) {
                Response::error('An HSN code is 4 to 8 digits', 422);
            }
            $out['hsn_code'] = $hsn;
        }
        if ($forInsert || array_key_exists('gst_rate', $body)) {
            $raw = $body['gst_rate'] ?? null;
            if ($raw === null || $raw === '') {
                $out['gst_rate'] = null;
            } else {
                if (!is_numeric($raw)) Response::error('GST rate must be a number', 422);
                $rate = (float)$raw;
                if ($rate < 0 || $rate > 100) Response::error('GST rate must be between 0 and 100', 422);
                $out['gst_rate'] = round($rate, 2);
            }
        }
        return $out;
    }

    /** Whether migration 160 has run. Probed once per request. */
    private static function hasTaxColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['products', 'hsn_code']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Products] tax column probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * The buying half of the price (migration 187): what a unit cost, and the
     * GST the supplier charged. Kept apart from `unit_price`/`gst_rate`, which
     * are the SELLING figures the sale line and tax invoice read.
     *
     * `buy_gst_rate` follows the same NULL-is-not-0 rule as `gst_rate`; `buy_price`
     * defaults to 0 the way `unit_price` does — 0 means "not recorded yet".
     */
    private function buyFields(array $body, bool $forInsert): array
    {
        if (!self::hasBuyColumns()) return [];

        $out = [];
        if ($forInsert || array_key_exists('buy_price', $body)) {
            $raw = $body['buy_price'] ?? null;
            if ($raw === null || $raw === '') {
                $out['buy_price'] = 0;
            } elseif (!is_numeric($raw)) {
                Response::error('Buying price must be a number', 422);
            } else {
                $price = (float)$raw;
                if ($price < 0) Response::error('Buying price cannot be negative', 422);
                if ($price > 99_999_999.99) Response::error('Buying price exceeds the supported limit', 422);
                $out['buy_price'] = round($price, 2);
            }
        }
        if ($forInsert || array_key_exists('buy_gst_rate', $body)) {
            $raw = $body['buy_gst_rate'] ?? null;
            if ($raw === null || $raw === '') {
                $out['buy_gst_rate'] = null;
            } elseif (!is_numeric($raw)) {
                Response::error('Buying GST rate must be a number', 422);
            } else {
                $rate = (float)$raw;
                if ($rate < 0 || $rate > 100) Response::error('Buying GST rate must be between 0 and 100', 422);
                $out['buy_gst_rate'] = round($rate, 2);
            }
        }
        return $out;
    }

    /** Whether migration 187 has run. Probed once per request. */
    private static function hasBuyColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['products', 'buy_price']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Products] buy column probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether serialised stock can be linked back to products by Item code. */
    private static function hasMachineItemLink(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'item_code']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[Products] machines.item_code probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * Where a serialised item's units actually are, counted off the machines
     * table.
     *
     * Serialised STOCK — a Box, an ONT — only ever leaves the shelf by being
     * SOLD to an operator or a customer; it is never issued to a technician (that
     * is what assets are for). So a unit is either on the shelf (in_stock) or
     * sold (anything issued/active/deployed out of stock). This is why the detail
     * page reads "Sold", not "with technicians".
     *
     *   in_stock            → on the shelf, sellable
     *   issued / active     → sold, gone to an operator or customer
     *   under_repair        → received, unsellable for now (still "received")
     *   on_order / scrapped → not received / gone, so not counted
     *
     * "Received" is everything that arrived and has not been scrapped.
     */
    private function serialisedCounts(string $name, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT status, COUNT(*) AS c FROM machines
              WHERE tenant_id = ? AND inventory_class = 'stock'
                AND LOWER(TRIM(item_type)) = LOWER(TRIM(?))
              GROUP BY status",
            [$tenantId, $name]
        );
        $by = [];
        foreach ($rows as $r) $by[(string)$r['status']] = (int)$r['c'];

        $inStock = $by['in_stock']     ?? 0;
        $sold    = ($by['issued'] ?? 0) + ($by['active'] ?? 0);
        $repair  = $by['under_repair'] ?? 0;

        return [
            'serialised_in_stock' => $inStock,
            'serialised_sold'     => $sold,
            'serialised_received' => $inStock + $sold + $repair,
        ];
    }

    private function format(array $row): array
    {
        return [
            'id'          => (int)$row['id'],
            'name'        => $row['name'],
            'sku'         => $row['sku'],
            'category'    => $row['category'],
            'description' => $row['description'],
            'unit'        => $row['unit'],
            'unit_price'  => (float)$row['unit_price'],
            'stock_qty'   => (int)$row['stock_qty'],
            /*
             * The shelf, as opposed to everything ever received. Null only on a
             * row that did not come through a query carrying ON_HAND_SQL — a
             * caller must then fall back rather than silently read `stock_qty`,
             * which is the mistake this field exists to end.
             */
            'on_hand'     => isset($row['on_hand']) ? (float)$row['on_hand'] : null,
            'is_active'   => (bool)$row['is_active'],
            'is_serialised' => (bool)($row['is_serialised'] ?? 0),
            'hsn_code'    => (string)($row['hsn_code'] ?? ''),
            'gst_rate'    => isset($row['gst_rate']) && $row['gst_rate'] !== null ? (float)$row['gst_rate'] : null,
            // Migration 187 — the buying half, apart from the selling `unit_price`/`gst_rate`.
            'buy_price'   => isset($row['buy_price']) ? (float)$row['buy_price'] : 0.0,
            'buy_gst_rate'=> isset($row['buy_gst_rate']) && $row['buy_gst_rate'] !== null ? (float)$row['buy_gst_rate'] : null,
            'created_at'  => $row['created_at'],
        ];
    }
}
