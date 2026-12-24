<?php
declare(strict_types=1);

/**
 * the business — Asset Purchases: the client's "PRECIOUS MATERAILS" register.
 *
 * Capital equipment bought against a supplier bill — OFC cable by the kilometre,
 * stay wire, connectors — recorded after the fact from the bill itself. This is
 * deliberately NOT `purchase_requests`: a PR is a request that may be approved
 * and later purchased, while every row here is a bill that was already paid,
 * most of them years ago. Routing historical bills through an approval flow they
 * never went through would invent history.
 *
 * The total is never stored. It is always
 *     amount + cgst + sgst + igst
 * and a stored copy is a calculated column that can drift out of step with its
 * own parts — the same reasoning that kept `total_amount` off purchase_requests.
 *
 * GET    /admin/asset-purchases          — list (from, to, search)
 * GET    /admin/asset-purchases/summary  — spend and tax totals for a period
 * GET    /admin/asset-purchases/{id}     — one purchase
 * POST   /admin/asset-purchases          — record a bill
 * PUT    /admin/asset-purchases/{id}     — correct a bill
 * DELETE /admin/asset-purchases/{id}     — remove a mis-keyed bill
 */
class AdminAssetPurchaseController
{
    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'purchase_date' => 'purchase_date',
        'code'          => 'purchase_code',
        'bill_no'       => 'bill_no',
        'vendor'        => 'vendor',
        'description'   => 'description',
        'quantity'      => 'quantity',
        'amount'        => 'amount',
        // Derived on read everywhere else, so it is derived here too rather
        // than being stored just to make a column clickable.
        'total'         => '(amount + cgst + sgst + igst)',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $sql    = 'FROM asset_purchases WHERE tenant_id = ?';
        $params = [$tenantId];

        [$from, $to] = $this->dateRange($request);
        if ($from !== null) { $sql .= ' AND purchase_date >= ?'; $params[] = $from; }
        if ($to   !== null) { $sql .= ' AND purchase_date <= ?'; $params[] = $to; }

        if ($q = $request->query('search')) {
            $sql .= ' AND (description LIKE ? OR bill_no LIKE ? OR vendor LIKE ? OR purchase_code LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        // Newest bill first by default. ListQuery adds `asset_purchases.id` as the
        // tiebreak, so two bills dated the same day keep a stable order instead
        // of shuffling between page requests.
        [$rows, $pagination] = ListQuery::run(
            $request,
            '*',
            $sql,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /**
     * What was spent over a period, split the way the client's own sheet splits
     * it. Computed in SQL rather than by summing the list client-side, so a
     * filtered page of 50 rows cannot report itself as the year's total.
     */
    public function summary(Request $request): void
    {
        $tenantId = Database::tenantId();

        $sql    = 'SELECT COUNT(*) AS bill_count,
                          COALESCE(SUM(amount), 0) AS taxable_total,
                          COALESCE(SUM(cgst + sgst + igst), 0) AS tax_total,
                          COALESCE(SUM(amount + cgst + sgst + igst), 0) AS grand_total
                     FROM asset_purchases WHERE tenant_id = ?';
        $params = [$tenantId];

        [$from, $to] = $this->dateRange($request);
        if ($from !== null) { $sql .= ' AND purchase_date >= ?'; $params[] = $from; }
        if ($to   !== null) { $sql .= ' AND purchase_date <= ?'; $params[] = $to; }

        $row = Database::fetch($sql, $params) ?: [];
        Response::success([
            'bill_count'    => (int)($row['bill_count']    ?? 0),
            'taxable_total' => (float)($row['taxable_total'] ?? 0),
            'tax_total'     => (float)($row['tax_total']     ?? 0),
            'grand_total'   => (float)($row['grand_total']   ?? 0),
            'from'          => $from,
            'to'            => $to,
        ]);
    }

    public function show(Request $request): void
    {
        $id  = (int)$request->param('id');
        $row = Database::fetch(
            'SELECT * FROM asset_purchases WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, Database::tenantId()]
        );
        if (!$row) Response::error('Purchase not found', 404);
        Response::success($this->format($row));
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $fields = $this->validated($body, true);

        [$id] = Mptv::insertWithCode('asset_purchases', 'purchase_code', 'PM', $tenantId,
            ['tenant_id' => $tenantId] + $fields);

        $row = Database::fetch('SELECT * FROM asset_purchases WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($row), 'Purchase recorded', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $existing = Database::fetch(
            'SELECT id FROM asset_purchases WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$existing) Response::error('Purchase not found', 404);

        $updates = $this->validated($request->body(), false);
        if (!empty($updates)) {
            Database::update('asset_purchases', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        $row = Database::fetch('SELECT * FROM asset_purchases WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($row), 'Purchase updated');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT id FROM asset_purchases WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Purchase not found', 404);

        // Nothing references a purchase, so there is no blocker to check for —
        // unlike an operator or a hub, this is a leaf record.
        Database::execute('DELETE FROM asset_purchases WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Purchase deleted');
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    /** ?from= / ?to=, each optional, each YYYY-MM-DD or rejected. */
    private function dateRange(Request $request): array
    {
        $out = [];
        foreach (['from', 'to'] as $key) {
            $v = trim((string)($request->query($key) ?? ''));
            if ($v === '') { $out[] = null; continue; }
            $d = DateTime::createFromFormat('Y-m-d', $v);
            if (!$d || $d->format('Y-m-d') !== $v) {
                Response::error(ucfirst($key) . ' date must be YYYY-MM-DD', 422);
            }
            $out[] = $v;
        }
        return $out;
    }

    /**
     * `$requireAll` is true on create — a bill with no date and no amount is not
     * a bill — and false on update, where an absent key means "leave it".
     */
    private function validated(array $body, bool $requireAll): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        if ($take('purchase_date')) {
            $v = trim((string)($body['purchase_date'] ?? ''));
            if ($v === '') Response::error('Purchase date is required', 422);
            $d = DateTime::createFromFormat('Y-m-d', $v);
            // createFromFormat happily rolls 2024-02-31 forward, so the
            // round-trip comparison is what actually validates the date.
            if (!$d || $d->format('Y-m-d') !== $v) {
                Response::error('Purchase date must be a real date in YYYY-MM-DD form', 422);
            }
            $out['purchase_date'] = $v;
        }

        if ($take('description')) {
            $v = trim((string)($body['description'] ?? ''));
            if ($v === '') Response::error('Description of goods is required', 422);
            $out['description'] = $v;
        }

        foreach (['bill_no', 'uom'] as $f) {
            if ($take($f)) $out[$f] = trim((string)($body[$f] ?? ''));
        }
        if ($take('vendor')) {
            $vendor = trim((string)($body['vendor'] ?? ''));
            $out['vendor'] = $vendor !== '' ? $vendor : null;
        }
        if ($take('notes')) {
            $notes = trim((string)($body['notes'] ?? ''));
            $out['notes'] = $notes !== '' ? $notes : null;
        }

        if ($take('quantity')) {
            $raw = $body['quantity'] ?? 0;
            if (!is_numeric($raw)) Response::error('Quantity must be numeric', 422);
            $qty = (float)$raw;
            if (!is_finite($qty)) Response::error('Quantity must be finite', 422);
            if ($qty < 0) Response::error('Quantity cannot be negative', 422);
            if ($qty > 99_999_999_999.999) Response::error('Quantity exceeds the supported limit', 422);
            $out['quantity'] = round($qty, 3);
        }

        foreach (['amount' => 'Amount', 'cgst' => 'CGST', 'sgst' => 'SGST', 'igst' => 'IGST'] as $f => $label) {
            if ($take($f)) {
                $raw = $body[$f] ?? 0;
                if (!is_numeric($raw)) Response::error($label . ' must be numeric', 422);
                $v = (float)$raw;
                if (!is_finite($v)) Response::error($label . ' must be finite', 422);
                if ($v < 0) Response::error($label . ' cannot be negative', 422);
                if ($v > 9_999_999_999.99) Response::error($label . ' exceeds the supported limit', 422);
                $out[$f] = round($v, 2);
            }
        }

        // A bill is either intra-state (CGST + SGST) or inter-state (IGST) —
        // never both. Catching it here beats discovering it in a GST return.
        $cgst = (float)($out['cgst'] ?? 0);
        $sgst = (float)($out['sgst'] ?? 0);
        $igst = (float)($out['igst'] ?? 0);
        if ($igst > 0 && ($cgst > 0 || $sgst > 0)) {
            Response::error('A bill carries either CGST + SGST or IGST, not both', 422);
        }

        return $out;
    }

    private function format(array $row): array
    {
        $amount = (float)$row['amount'];
        $cgst   = (float)$row['cgst'];
        $sgst   = (float)$row['sgst'];
        $igst   = (float)$row['igst'];

        return [
            'id'            => (int)$row['id'],
            'purchase_code' => $row['purchase_code'],
            'purchase_date' => $row['purchase_date'],
            'bill_no'       => $row['bill_no'],
            'description'   => $row['description'],
            'quantity'      => (float)$row['quantity'],
            'uom'           => $row['uom'],
            'amount'        => $amount,
            'cgst'          => $cgst,
            'sgst'          => $sgst,
            'igst'          => $igst,
            // Derived on read, never stored — see the class note.
            'total'         => round($amount + $cgst + $sgst + $igst, 2),
            'vendor'        => $row['vendor'],
            'notes'         => $row['notes'],
            'created_at'    => $row['created_at'],
            'updated_at'    => $row['updated_at'] ?? null,
        ];
    }
}
