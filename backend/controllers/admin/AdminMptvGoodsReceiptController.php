<?php
declare(strict_types=1);

/**
 * MP TV — Goods Receipts (migration 141).
 *
 * One purchase, many deliveries. Receiving used to be a single call that moved
 * the whole request to `purchased` and inwarded every line at once, which is
 * not how anything arrives: a bill for eight lines turns up as two lines today,
 * five next week, and one never.
 *
 * So each delivery is its own numbered document — the GRN — and the request
 * collects as many as it takes. What has arrived against a line is never
 * stored on the line; it is summed from the receipts that are not void, so
 * voiding one is a complete undo rather than a second number to keep in step.
 *
 * A line lands wherever its goods belong:
 *
 *   stock              → products.stock_qty goes up by what arrived
 *   stock, serialised  → one machine per unit, each with its own serial
 *   machine            → the machine bought on this line becomes in_stock
 *   vehicle            → the vehicle bought on this line joins the fleet
 *
 * Nothing enters inventory until it is recorded as received. That is the whole
 * point of the document.
 *
 * GET  /admin/mptv-goods-receipts                — list (purchase_request_id, from, to, status)
 * GET  /admin/mptv-goods-receipts/{id}           — one receipt and its lines
 * POST /admin/mptv-goods-receipts                — record a delivery
 * POST /admin/mptv-goods-receipts/{id}/void      — undo one booked in by mistake
 */
class AdminMptvGoodsReceiptController
{
    /** A receipt can only be recorded against a request that is waiting for goods. */
    private const RECEIVABLE = ['approved', 'partially_received'];

    private const SORTABLE = [
        'received_on' => 'gr.received_on',
        'grn_number'  => 'gr.grn_number',
        'status'      => 'gr.status',
        'created'     => 'gr.created_at',
    ];

    // ── Reading ─────────────────────────────────────────────────────────────

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        $columns = 'gr.*, pr.pr_number, pr.bill_no, e.name AS received_by_name,
                    (SELECT COUNT(*) FROM mptv_goods_receipt_lines gl
                      WHERE gl.goods_receipt_id = gr.id) AS line_count';

        $sql = 'FROM mptv_goods_receipts gr
                  LEFT JOIN purchase_requests pr ON pr.id = gr.purchase_request_id AND pr.tenant_id = gr.tenant_id
                  LEFT JOIN employees e ON e.id = gr.received_by AND e.tenant_id = gr.tenant_id
                 WHERE gr.tenant_id = ?';
        $params = [$tenantId];

        if ($pr = $request->query('purchase_request_id')) {
            $sql .= ' AND gr.purchase_request_id = ?';
            $params[] = (int)$pr;
        }
        if ($s = $request->query('status')) {
            $sql .= ' AND gr.status = ?';
            $params[] = (string)$s;
        }
        if ($f = $request->query('from')) { $sql .= ' AND gr.received_on >= ?'; $params[] = (string)$f; }
        if ($t = $request->query('to'))   { $sql .= ' AND gr.received_on <= ?'; $params[] = (string)$t; }
        if ($q = $request->query('search')) {
            $sql .= ' AND (gr.grn_number LIKE ? OR pr.pr_number LIKE ? OR gr.notes LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 3; $i++) $params[] = $like;
        }

        // Newest delivery first. The default must be a key in SORTABLE.
        [$rows, $pagination] = ListQuery::run($request, $columns, $sql, $params, self::SORTABLE, 'received_on', 'desc');

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT gr.*, pr.pr_number, pr.bill_no, e.name AS received_by_name
               FROM mptv_goods_receipts gr
               LEFT JOIN purchase_requests pr ON pr.id = gr.purchase_request_id AND pr.tenant_id = gr.tenant_id
               LEFT JOIN employees e ON e.id = gr.received_by AND e.tenant_id = gr.tenant_id
              WHERE gr.id = ? AND gr.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Goods receipt not found', 404);

        $data          = $this->format($row);
        $data['lines'] = $this->receiptLines($id, $tenantId);

        Response::success($data);
    }

    // ── Recording a delivery ────────────────────────────────────────────────

    public function store(Request $request): void
    {
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $prId = (int)($body['purchase_request_id'] ?? 0);
        if ($prId <= 0) Response::error('Which purchase is this delivery against?', 422);

        $pr = Database::fetch(
            'SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$prId, $tenantId]
        );
        if (!$pr) Response::error('Purchase request not found', 404);
        if (!in_array($pr['status'], self::RECEIVABLE, true)) {
            Response::error(
                'Only an approved purchase can be received. This one is "' . str_replace('_', ' ', (string)$pr['status']) . '".',
                409
            );
        }

        $receivedOn = trim((string)($body['received_on'] ?? '')) ?: date('Y-m-d');
        $this->validateDate($receivedOn, 'Received on');
        // A delivery that has not happened yet cannot be booked in. Guessing
        // tomorrow's arrival puts stock on the shelf that nobody can find.
        if ($receivedOn > date('Y-m-d')) {
            Response::error('A delivery cannot be recorded for a future date', 422);
        }

        $notes = trim((string)($body['notes'] ?? ''));
        if (mb_strlen($notes) > 500) Response::error('Notes cannot be longer than 500 characters', 422);

        // The supplier's bill / invoice number that came with this delivery
        // (migration 207). It used to be asked for when the order was raised —
        // before the vendor had issued one. Optional: a delivery challan can
        // arrive ahead of the bill.
        $supplierBill = trim((string)($body['supplier_bill_no'] ?? ''));
        if (mb_strlen($supplierBill) > 60) Response::error('The supplier bill number cannot be longer than 60 characters', 422);

        $rawLines = $body['lines'] ?? [];
        if (!is_array($rawLines) || empty($rawLines)) {
            Response::error('Nothing to receive — enter a quantity against at least one line', 422);
        }
        if (count($rawLines) > 500) Response::error('A receipt cannot cover more than 500 lines at once', 422);

        // What each line ordered, and what has already arrived against it.
        $state = [];
        foreach ($this->lineState($prId, $tenantId) as $line) {
            $state[(int)$line['id']] = $line;
        }

        $plan     = [];
        $seen     = [];
        $seenSerials = [];
        foreach ($rawLines as $index => $raw) {
            $label = 'Line ' . ($index + 1);
            if (!is_array($raw)) Response::error($label . ' is not valid', 422);

            $itemId = (int)($raw['item_id'] ?? 0);
            if ($itemId <= 0 || !isset($state[$itemId])) {
                Response::error($label . ' does not belong to this purchase request', 422);
            }
            if (isset($seen[$itemId])) {
                Response::error($label . ' appears twice in the same receipt', 422);
            }
            $seen[$itemId] = true;

            $item        = $state[$itemId];
            $name        = (string)($item['display_name'] ?? 'this line');
            $outstanding = (float)$item['outstanding'];

            $quantityInput = $raw['quantity'] ?? 0;
            if (!is_numeric($quantityInput)) Response::error($label . ': quantity must be numeric', 422);
            $quantity = round((float)$quantityInput, 3);

            // Zero is how the form says "not this one, not today" — dropped
            // rather than rejected, so a delivery of two lines out of eight is
            // one action instead of eight decisions.
            if ($quantity <= 0) continue;

            if ($quantity > $outstanding) {
                Response::error(
                    $name . ': only ' . $this->trimZeros($outstanding) . ' outstanding, cannot receive ' . $this->trimZeros($quantity),
                    422
                );
            }

            $kind = (string)$item['item_kind'];

            if ($kind === 'vehicle') {
                // A vehicle is one unit with one identity; there is no half of
                // one to receive. Its complete operational record is confirmed
                // here, so a plate alone cannot put an otherwise blank vehicle
                // into the fleet.
                if ($quantity != 1.0) {
                    Response::error($name . ' is a single unit — receive it as 1', 422);
                }
                $vehicleId = (int)$item['vehicle_id'];
                if ($vehicleId <= 0) {
                    Response::error($name . ': this line has no vehicle record behind it', 409);
                }

                $units = $raw['units'] ?? [];
                $unit  = is_array($units) && isset($units[0]) && is_array($units[0]) ? $units[0] : [];
                if (empty($unit['details_confirmed'])) {
                    Response::error($name . ': open Vehicle details and confirm the vehicle before receiving it', 422);
                }

                $reg = strtoupper(trim((string)($unit['registration'] ?? ($item['registration'] ?? ''))));
                if ($reg === '') Response::error($name . ': registration number is required', 422);
                if (mb_strlen($reg) > 40) Response::error($name . ': registration cannot exceed 40 characters', 422);

                // Excludes the vehicle's own placeholder, so confirming the plate
                // again after a void never clashes with itself.
                $clash = Database::fetch(
                    'SELECT vehicle_code FROM vehicles WHERE registration = ? AND tenant_id = ? AND id <> ? LIMIT 1',
                    [$reg, $tenantId, $vehicleId]
                );
                if ($clash) {
                    Response::error('Registration "' . $reg . '" is already in the fleet as ' . $clash['vehicle_code'], 409);
                }

                $make  = trim((string)($unit['make']  ?? ($item['vehicle_make']  ?? '')));
                $model = trim((string)($unit['model'] ?? ($item['vehicle_model'] ?? '')));
                if ($make === '') Response::error($name . ': vehicle Make is required', 422);
                if ($model === '') Response::error($name . ': vehicle Model is required', 422);
                if (mb_strlen($make) > 120 || mb_strlen($model) > 120) {
                    Response::error($name . ': Make and Model cannot exceed 120 characters', 422);
                }

                $type = strtolower(trim((string)($unit['vehicle_type'] ?? ($item['vehicle_type'] ?? 'bike'))));
                if (!in_array($type, Mptv::VEHICLE_TYPES, true)) {
                    Response::error($name . ': choose a valid vehicle type', 422);
                }

                $insuranceProvider = trim((string)($unit['insurance_provider'] ?? ''));
                $insurancePolicy   = trim((string)($unit['insurance_policy_no'] ?? ''));
                if (mb_strlen($insuranceProvider) > 120) Response::error($name . ': insurer cannot exceed 120 characters', 422);
                if (mb_strlen($insurancePolicy) > 60) Response::error($name . ': policy number cannot exceed 60 characters', 422);
                $insuranceExpiry = $this->optionalDate($unit['insurance_expiry'] ?? null, 'Insurance expiry');
                $fitnessExpiry   = $this->optionalDate($unit['fitness_expiry'] ?? null, 'Fitness expiry');

                $maintenanceRequired = !empty($unit['maintenance_required']);
                $freqRaw = strtolower(trim((string)($unit['maintenance_frequency'] ?? '')));
                $freq    = in_array($freqRaw, Mptv::MAINTENANCE_FREQUENCIES, true) ? $freqRaw : 'monthly';
                $lastMaintenance = $this->optionalDate($unit['last_maintenance_date'] ?? null, 'Last maintenance date');

                $plan[] = [
                    'kind'         => 'vehicle',
                    'item'         => $item,
                    'quantity'     => 1.0,
                    'units'        => [],
                    'vehicle'      => [
                        'registration'         => $reg,
                        'make'                 => $make,
                        'model'                => $model,
                        'vehicle_type'         => $type,
                        'insurance_provider'   => $insuranceProvider,
                        'insurance_policy_no'  => $insurancePolicy,
                        'insurance_expiry'     => $insuranceExpiry,
                        'fitness_expiry'       => $fitnessExpiry,
                        'maintenance_required' => $maintenanceRequired,
                        'maintenance_frequency' => $freq,
                        'last_maintenance_date'  => $lastMaintenance,
                        'notes'                => trim((string)($unit['notes'] ?? '')),
                    ],
                ];
                continue;
            }

            if ($kind === 'machine') {
                // An asset line buys N fungible units of the same thing — five
                // identical UPS on one line of the bill. Each is serialised as it
                // physically arrives, so receiving takes a whole-number quantity
                // and one Serial No per unit (the same shape as serialised stock),
                // with a Make when the order left it blank, an expiry and a
                // service schedule on each. The line's placeholder — the on_order
                // record it was bought against — becomes the first unit; the rest
                // are fresh copies of it, created here.
                if ((float)(int)$quantity !== $quantity) {
                    Response::error($name . ': an asset is counted in whole units', 422);
                }
                $machineId = (int)$item['machine_id'];
                if ($machineId <= 0) {
                    Response::error($name . ': this line has no asset record behind it', 409);
                }

                $units = $raw['units'] ?? [];
                if (!is_array($units) || count($units) !== (int)$quantity) {
                    Response::error($name . ': enter one Serial No per unit received', 422);
                }

                // Make is only asked when the order did not carry one. When it
                // did, that value stands and anything typed here is ignored.
                $hadMake = trim((string)($item['machine_make'] ?? '')) !== '';

                $prepared = [];
                foreach ($units as $u => $unit) {
                    if (!is_array($unit)) Response::error($name . ': unit ' . ($u + 1) . ' is not valid', 422);
                    $serial = trim((string)($unit['serial_no'] ?? ''));
                    $make   = trim((string)($unit['make'] ?? ''));
                    // A blank serial is what makes a unit impossible to trace back
                    // to this delivery — the one field receiving exists to capture.
                    if ($serial === '') Response::error($name . ': unit ' . ($u + 1) . ' needs a Serial No', 422);
                    if (!$hadMake && $make === '') {
                        Response::error($name . ': unit ' . ($u + 1) . ' needs a Make', 422);
                    }

                    $key = strtolower($serial);
                    if (isset($seenSerials[$key])) {
                        Response::error('Serial No "' . $serial . '" appears twice in this receipt', 422);
                    }
                    $seenSerials[$key] = true;

                    // No self-exclusion: a voided receipt sets the placeholder's
                    // serial back to NULL, so re-booking the same serial finds no
                    // clash — and a clone must never share a serial with anything,
                    // its line's placeholder included.
                    $clash = Database::fetch(
                        'SELECT machine_id FROM machines WHERE serial_no = ? AND tenant_id = ? LIMIT 1',
                        [$serial, $tenantId]
                    );
                    if ($clash) {
                        Response::error('Serial No "' . $serial . '" is already in stock as ' . $clash['machine_id'], 409);
                    }

                    // Expiry belongs to the physical unit, so it too is captured
                    // here rather than when the asset was ordered (like the serial).
                    $expiry = trim((string)($unit['expiry_date'] ?? '')) ?: null;
                    if ($expiry !== null) $this->validateDate($expiry, 'Expiry date');

                    // How often it is serviced, chosen now — the next service date
                    // is derived from it and is what the dashboard flashes on.
                    $freqRaw = strtolower(trim((string)($unit['maintenance_frequency'] ?? '')));
                    $freq    = in_array($freqRaw, Mptv::MAINTENANCE_FREQUENCIES, true) ? $freqRaw : null;
                    $lastMaintenance = $this->optionalDate(
                        $unit['last_maintenance_date'] ?? null,
                        'Last maintenance date'
                    );
                    if ($lastMaintenance !== null && $lastMaintenance > date('Y-m-d')) {
                        Response::error($name . ': last maintenance date cannot be in the future', 422);
                    }

                    $prepared[] = [
                        'serial'           => $serial,
                        'make'             => (!$hadMake && $make !== '') ? $make : null,
                        'expiry'           => $expiry,
                        'frequency'        => $freq,
                        'last_maintenance' => $lastMaintenance,
                    ];
                }

                $plan[] = [
                    'kind'     => 'machine',
                    'item'     => $item,
                    'quantity' => $quantity,
                    'units'    => $prepared,
                ];
                continue;
            }

            // From here it is stock.
            if ((int)$item['product_id'] <= 0) {
                Response::error($name . ': the sales item behind this line no longer exists', 409);
            }

            if ((int)$item['is_serialised'] === 1) {
                // Serial-tracked stock becomes one machine per unit, so the
                // count has to be whole and every unit has to be identifiable.
                $units = $raw['units'] ?? [];
                if (!is_array($units) || count($units) !== (int)$quantity || (float)(int)$quantity !== $quantity) {
                    Response::error(
                        $name . ' is tracked by serial number — enter one Serial No per unit received',
                        422
                    );
                }
                $prepared = [];
                foreach ($units as $u => $unit) {
                    if (!is_array($unit)) Response::error($name . ': unit ' . ($u + 1) . ' is not valid', 422);
                    // Stock has no manufacturer to name — the Make is dropped here.
                    // Only the Serial No makes a unit traceable back to this
                    // delivery, and it is the one field that is compulsory.
                    $make   = trim((string)($unit['make'] ?? ''));
                    $serial = trim((string)($unit['serial_no'] ?? ''));
                    if ($serial === '') Response::error($name . ': unit ' . ($u + 1) . ' needs a Serial No', 422);

                    $key = strtolower($serial);
                    if (isset($seenSerials[$key])) {
                        Response::error('Serial No "' . $serial . '" appears twice in this receipt', 422);
                    }
                    $seenSerials[$key] = true;

                    $clash = Database::fetch(
                        'SELECT machine_id FROM machines WHERE serial_no = ? AND tenant_id = ? LIMIT 1',
                        [$serial, $tenantId]
                    );
                    if ($clash) {
                        Response::error('Serial No "' . $serial . '" is already in stock as ' . $clash['machine_id'], 409);
                    }

                    $expiry = trim((string)($unit['expiry_date'] ?? '')) ?: null;
                    if ($expiry !== null) $this->validateDate($expiry, 'Expiry date');

                    // Optional service schedule — the same one an asset takes.
                    // An unknown value is dropped rather than rejected.
                    $freqRaw = strtolower(trim((string)($unit['maintenance_frequency'] ?? '')));
                    $freq    = in_array($freqRaw, Mptv::MAINTENANCE_FREQUENCIES, true) ? $freqRaw : null;

                    $prepared[] = [
                        'make'      => $make,
                        'serial'    => $serial,
                        'model'     => trim((string)($unit['model'] ?? '')) ?: (string)$item['display_name'],
                        'expiry'    => $expiry,
                        'frequency' => $freq,
                    ];
                }
                $plan[] = ['kind' => 'serialised', 'item' => $item, 'quantity' => $quantity, 'units' => $prepared];
                continue;
            }

            // Plain stock. `products.stock_qty` is an integer column, so a
            // fractional receipt has nowhere to go — said plainly here rather
            // than silently rounding somebody's 90.273 km down to 90.
            if ((float)(int)$quantity !== $quantity) {
                Response::error(
                    $name . ': stock is counted in whole units, so ' . $this->trimZeros($quantity) . ' cannot be received',
                    422
                );
            }
            if ((int)$quantity > 2_147_483_647 - (int)$item['stock_qty']) {
                Response::error($name . ': that would take stock past the supported limit', 422);
            }
            $plan[] = ['kind' => 'stock', 'item' => $item, 'quantity' => $quantity, 'units' => []];
        }

        if (empty($plan)) {
            Response::error('Nothing to receive — every line was left at zero', 422);
        }

        $receivedBy = $this->actingEmployeeId($request);

        Database::beginTransaction();
        try {
            $header = [
                'tenant_id'           => $tenantId,
                'purchase_request_id' => $prId,
                'received_on'         => $receivedOn,
                'received_by'         => $receivedBy,
                'notes'               => $notes !== '' ? $notes : null,
                'status'              => 'recorded',
            ];
            if (self::hasSupplierBill()) {
                $header['supplier_bill_no'] = $supplierBill !== '' ? $supplierBill : null;
            }
            [$receiptId] = Mptv::insertWithCode('mptv_goods_receipts', 'grn_number', 'GRN', $tenantId, $header);

            // The order's own bill number, when it has none yet: the first
            // delivery's bill is the one the vendor will be chasing, and the
            // payable on their account is re-labelled from the PO number to it.
            if ($supplierBill !== '' && trim((string)($pr['bill_no'] ?? '')) === '') {
                Database::update('purchase_requests', ['bill_no' => $supplierBill], ['id' => $prId, 'tenant_id' => $tenantId]);
                VendorLedger::relabelPurchase($tenantId, $prId, $supplierBill);
            }

            $summary = [];
            foreach ($plan as $step) {
                $item = $step['item'];

                Database::insert('mptv_goods_receipt_lines', [
                    'tenant_id'                => $tenantId,
                    'goods_receipt_id'         => $receiptId,
                    'purchase_request_item_id' => (int)$item['id'],
                    'quantity'                 => $step['quantity'],
                ]);

                switch ($step['kind']) {
                    case 'stock':
                        Database::execute(
                            'UPDATE products SET stock_qty = stock_qty + ? WHERE id = ? AND tenant_id = ?',
                            [(int)$step['quantity'], (int)$item['product_id'], $tenantId]
                        );
                        $summary[] = $this->trimZeros($step['quantity']) . ' ' . $item['display_name'] . ' into stock';
                        break;

                    case 'serialised':
                        foreach ($step['units'] as $unit) {
                            $fields = [
                                'make'                => $unit['make'],
                                'serial_no'           => $unit['serial'],
                                'model'               => $unit['model'],
                                'category'            => $item['product_category'],
                                // Serial-tracked STOCK — an ONT or a set-top box —
                                // stays stock. It belongs on the Stock page, not
                                // Assets, so it carries the stock class and its
                                // product name as the type it groups under there.
                                'inventory_class'     => 'stock',
                                'item_type'           => $item['display_name'],
                                // Products owns these shared fields. The unit
                                // keeps a cache for older reports and the SKU is
                                // the durable link back to that one Item row.
                                'item_code'           => (string)$item['sku'],
                                'name'                => (string)$item['product_name'],
                                'unit'                => (string)($item['unit'] ?? ''),
                                'unit_price'          => (float)($item['product_unit_price'] ?? 0),
                                'gst_rate'            => $item['product_gst_rate'] ?? null,
                                'hsn_code'            => (string)($item['product_hsn_code'] ?? ''),
                                'buy_price'           => (float)($item['product_buy_price'] ?? 0),
                                'buy_gst_rate'        => $item['product_buy_gst_rate'] ?? null,
                                'status'              => 'in_stock',
                                'purchase_request_id' => $prId,
                                'goods_receipt_id'    => $receiptId,
                                'location_name'       => '',
                            ];
                            if ($unit['expiry']) $fields['expiry_date'] = $unit['expiry'];
                            if (!empty($unit['frequency'])) {
                                $fields['maintenance_required']  = 1;
                                $fields['maintenance_frequency'] = $unit['frequency'];
                                $fields['next_maintenance_date'] =
                                    Mptv::nextMaintenanceDate(true, $receivedOn, $unit['frequency']);
                            }
                            // Serial-tracked STOCK — takes the stock template so
                            // every received box is STK-####, the same code a
                            // stock unit gets anywhere else. It is `stock` above,
                            // so it groups on the Stock page, never Assets.
                            Mptv::insertWithCode(
                                'machines', 'machine_id',
                                Mptv::inventoryCodePrefix('stock'),
                                $tenantId, $fields
                            );
                        }
                        $summary[] = count($step['units']) . ' × ' . $item['display_name'] . ' added to Machines';
                        break;

                    case 'machine':
                        // N fungible units, serialised one at a time. The line's
                        // placeholder — the on_order record the asset was bought
                        // against on THIS request — becomes the first unit; every
                        // unit after it is a fresh copy of the placeholder, so a
                        // "buy 5 UPS" line ends as five serialised assets, not one.
                        // A line pointing at an asset already in stock (used as a
                        // template) never touches that asset — every unit is a copy.
                        $placeholder = Database::fetch(
                            'SELECT * FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
                            [(int)$item['machine_id'], $tenantId]
                        );
                        if (!$placeholder) {
                            throw new \RuntimeException('the asset record for a received line has gone');
                        }
                        $prefix = Mptv::inventoryCodePrefix((string)($placeholder['inventory_class'] ?? 'asset'));

                        foreach ($step['units'] as $unit) {
                            // The maintenance and expiry a unit was received with.
                            $extra = [];
                            if ($unit['expiry'] !== null) $extra['expiry_date'] = $unit['expiry'];
                            if ($unit['last_maintenance'] !== null) {
                                $extra['last_maintenance_date'] = $unit['last_maintenance'];
                            }
                            if ($unit['frequency'] !== null) {
                                $extra['maintenance_required']  = 1;
                                $extra['maintenance_frequency'] = $unit['frequency'];
                                $extra['next_maintenance_date'] =
                                    Mptv::nextMaintenanceDate(
                                        true,
                                        $unit['last_maintenance'] ?: $receivedOn,
                                        $unit['frequency']
                                    );
                            }

                            $reusePlaceholder = (string)$placeholder['status'] === 'on_order'
                                && (int)($placeholder['purchase_request_id'] ?? 0) === $prId;

                            if ($reusePlaceholder) {
                                // The placeholder takes the first serial and becomes
                                // available. Its Make is stamped only when the order
                                // did not carry one.
                                $fields = array_merge([
                                    'status'           => 'in_stock',
                                    'goods_receipt_id' => $receiptId,
                                    'serial_no'        => $unit['serial'],
                                ], $extra);
                                if ($unit['make'] !== null) $fields['make'] = $unit['make'];
                                Database::update('machines', $fields,
                                    ['id' => (int)$placeholder['id'], 'tenant_id' => $tenantId]);
                                // Consumed — every remaining unit is now a copy.
                                $placeholder['status'] = 'in_stock';
                            } else {
                                // A fresh copy of the placeholder: same make, model,
                                // name, price and tax, its own code and serial.
                                $fields = [
                                    'make'                => $unit['make'] ?? (string)($placeholder['make'] ?? ''),
                                    'serial_no'           => $unit['serial'],
                                    'model'               => (string)($placeholder['model'] ?? ''),
                                    'category'            => (string)($placeholder['category'] ?? ''),
                                    'item_type'           => (string)($placeholder['item_type'] ?? ''),
                                    'inventory_class'     => (string)($placeholder['inventory_class'] ?? 'asset'),
                                    'status'              => 'in_stock',
                                    'location_name'       => '',
                                    'purchase_request_id' => $prId,
                                    'goods_receipt_id'    => $receiptId,
                                ];
                                // Descriptor columns that exist only behind their
                                // migrations — copied when the placeholder has them.
                                //
                                // `item_code` rides this list on purpose: a copy is
                                // another unit OF the placeholder's item, so it must
                                // inherit the item's ITM number rather than be handed
                                // one of its own. Receiving four switches makes four
                                // units of one item, not four items.
                                foreach (['name', 'unit', 'unit_price', 'gst_rate', 'hsn_code', 'item_code'] as $col) {
                                    if (array_key_exists($col, $placeholder)) $fields[$col] = $placeholder[$col];
                                }
                                foreach ($extra as $k => $v) $fields[$k] = $v;
                                Mptv::insertWithCode('machines', 'machine_id', $prefix, $tenantId, $fields);
                            }
                        }
                        $n = count($step['units']);
                        $summary[] = $n === 1
                            ? $item['display_name'] . ' is now in stock'
                            : $n . ' × ' . $item['display_name'] . ' added to Machines';
                        break;

                    case 'vehicle':
                        $vehicle = $step['vehicle'];
                        $maintenanceBase = $vehicle['last_maintenance_date'] ?: $receivedOn;
                        $fields = [
                            'status'                => 'active',
                            'purchased_on'          => $receivedOn,
                            'inwarded_at'            => date('Y-m-d H:i:s'),
                            'registration'           => $vehicle['registration'],
                            'make'                   => $vehicle['make'],
                            'model'                  => $vehicle['model'],
                            'vehicle_type'           => $vehicle['vehicle_type'],
                            'insurance_provider'     => $vehicle['insurance_provider'],
                            'insurance_policy_no'    => $vehicle['insurance_policy_no'],
                            'insurance_expiry'       => $vehicle['insurance_expiry'],
                            'fitness_expiry'         => $vehicle['fitness_expiry'],
                            'maintenance_required'   => $vehicle['maintenance_required'] ? 1 : 0,
                            'maintenance_frequency'  => $vehicle['maintenance_frequency'],
                            'last_maintenance_date'  => $vehicle['last_maintenance_date'],
                            'next_maintenance_date'  => Mptv::nextMaintenanceDate(
                                $vehicle['maintenance_required'],
                                $maintenanceBase,
                                $vehicle['maintenance_frequency']
                            ),
                            'notes'                  => $vehicle['notes'],
                        ];
                        Database::update('vehicles', $fields,
                            ['id' => (int)$item['vehicle_id'], 'tenant_id' => $tenantId]);
                        $summary[] = $item['display_name'] . ' joined the fleet';
                        break;
                }
            }

            $status = $this->recomputeStatus($prId, $tenantId);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[MptvGoodsReceipt] store failed: ' . $e->getMessage());
            Response::error('Failed to record the goods receipt', 500);
        }

        $row           = Database::fetch('SELECT * FROM mptv_goods_receipts WHERE id = ? LIMIT 1', [$receiptId]);
        $data          = $this->format($row ?: []);
        $data['lines'] = $this->receiptLines($receiptId, $tenantId);
        $data['purchase_status'] = $status;

        Response::success(
            $data,
            'Received — ' . implode(', ', $summary)
            . ($status === 'purchased' ? '. This purchase is now complete.' : '. The rest is still outstanding.'),
            201
        );
    }

    // ── Undoing one ─────────────────────────────────────────────────────────

    /**
     * Void a receipt that was booked in by mistake.
     *
     * Not a delete. A GRN is the document saying goods physically arrived, and
     * "this was keyed wrongly" is a different fact from "this never happened" —
     * the number stays, struck through, so the sequence has no holes in it.
     *
     * Refused outright once anything downstream has happened to the goods. The
     * alternative is a stock figure that goes negative, or a machine that
     * vanishes from under the technician holding it.
     */
    public function void(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $receipt = Database::fetch(
            'SELECT * FROM mptv_goods_receipts WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$receipt) Response::error('Goods receipt not found', 404);
        if ($receipt['status'] === 'void') Response::error('This receipt has already been voided', 409);

        $prId  = (int)$receipt['purchase_request_id'];
        $lines = $this->receiptLines($id, $tenantId);
        if (empty($lines)) Response::error('This receipt has no lines to undo', 409);

        // Check everything BEFORE changing anything: a void that half-succeeds
        // is worse than one that is refused.
        $undo = [];
        // Assets are handled once for the whole receipt, not per line: a line's
        // extra units are copies of its placeholder and are not attributable to
        // the line one by one, but the whole receipt is being undone, so every
        // asset it created or serialised is in scope together.
        $assetsHandled = false;
        foreach ($lines as $line) {
            $name = (string)$line['display_name'];
            $kind = (string)$line['item_kind'];

            if ($kind === 'machine') {
                if ($assetsHandled) continue;
                $assetsHandled = true;

                // The placeholders this request bought its assets against. A
                // placeholder serialised by THIS receipt is put back on order; a
                // unit this receipt CREATED (a copy) is removed outright.
                $placeholderIds = array_map(
                    static fn($r) => (int)$r['machine_id'],
                    Database::fetchAll(
                        "SELECT DISTINCT machine_id FROM purchase_request_items
                          WHERE purchase_request_id = ? AND tenant_id = ? AND item_kind = 'machine'
                            AND machine_id IS NOT NULL",
                        [$prId, $tenantId]
                    )
                );
                // Only assets — serialised STOCK carries goods_receipt_id too and
                // is undone by the stock branch below.
                $assetUnits = Database::fetchAll(
                    "SELECT id, machine_id, status FROM machines
                      WHERE goods_receipt_id = ? AND tenant_id = ? AND purchase_request_id = ?
                        AND inventory_class <> 'stock'",
                    [$id, $tenantId, $prId]
                );
                $reset = [];
                $drop  = [];
                foreach ($assetUnits as $unit) {
                    if ($unit['status'] !== 'in_stock' || $this->machineHasMoved((int)$unit['id'], $tenantId)) {
                        Response::error(
                            $unit['machine_id'] . ' has already been used — this receipt cannot be voided',
                            409
                        );
                    }
                    if (in_array((int)$unit['id'], $placeholderIds, true)) {
                        $reset[] = (int)$unit['id'];
                    } else {
                        $drop[] = (int)$unit['id'];
                    }
                }
                $undo[] = ['kind' => 'assets', 'reset' => $reset, 'drop' => $drop];
                continue;
            }

            if ($kind === 'vehicle') {
                $vehicle = Database::fetch(
                    'SELECT id, registration, status FROM vehicles WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [(int)$line['vehicle_id'], $tenantId]
                );
                if (!$vehicle) Response::error($name . ': the vehicle record is gone', 409);
                $trips = Database::fetch(
                    'SELECT COUNT(*) AS c FROM vehicle_movements WHERE vehicle_id = ? AND tenant_id = ?',
                    [(int)$vehicle['id'], $tenantId]
                );
                if ((int)($trips['c'] ?? 0) > 0) {
                    Response::error($name . ' has already been out on a trip — it cannot be un-received', 409);
                }
                $undo[] = ['kind' => 'vehicle', 'id' => (int)$vehicle['id']];
                continue;
            }

            if ((int)$line['is_serialised'] === 1) {
                // Serialised STOCK only — an asset serialised by this same receipt
                // also carries goods_receipt_id, and is undone by the asset branch
                // above, so it must not be swept up and deleted here.
                $units = Database::fetchAll(
                    "SELECT id, machine_id, status FROM machines
                      WHERE goods_receipt_id = ? AND tenant_id = ? AND purchase_request_id = ?
                        AND inventory_class = 'stock'",
                    [$id, $tenantId, $prId]
                );
                foreach ($units as $unit) {
                    if ($unit['status'] !== 'in_stock' || $this->machineHasMoved((int)$unit['id'], $tenantId)) {
                        Response::error(
                            $unit['machine_id'] . ' has already been used — this receipt cannot be voided',
                            409
                        );
                    }
                }
                $undo[] = ['kind' => 'serialised', 'ids' => array_map(static fn($u) => (int)$u['id'], $units)];
                continue;
            }

            $product = Database::fetch(
                'SELECT id, name, stock_qty FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                [(int)$line['product_id'], $tenantId]
            );
            if (!$product) Response::error($name . ': the sales item is gone', 409);
            if ((float)$product['stock_qty'] < (float)$line['quantity']) {
                Response::error(
                    $name . ': only ' . (int)$product['stock_qty'] . ' left in stock, so '
                    . $this->trimZeros((float)$line['quantity']) . ' cannot be taken back out',
                    409
                );
            }
            $undo[] = ['kind' => 'stock', 'id' => (int)$product['id'], 'quantity' => (int)$line['quantity']];
        }

        Database::beginTransaction();
        try {
            foreach ($undo as $step) {
                switch ($step['kind']) {
                    case 'stock':
                        Database::execute(
                            'UPDATE products SET stock_qty = stock_qty - ? WHERE id = ? AND tenant_id = ?',
                            [$step['quantity'], $step['id'], $tenantId]
                        );
                        break;
                    case 'serialised':
                        foreach ($step['ids'] as $machineId) {
                            Database::execute(
                                'DELETE FROM machines WHERE id = ? AND tenant_id = ?',
                                [$machineId, $tenantId]
                            );
                        }
                        break;
                    case 'assets':
                        // A placeholder this receipt serialised goes back on order
                        // with no serial — the serial was captured by THIS receipt,
                        // so voiding un-captures it, and the next receipt records
                        // the real serial afresh.
                        foreach ($step['reset'] as $machineId) {
                            Database::update('machines', [
                                'status'           => 'on_order',
                                'goods_receipt_id' => null,
                                'serial_no'        => null,
                            ], ['id' => $machineId, 'tenant_id' => $tenantId]);
                        }
                        // Copies this receipt created never existed before it, so
                        // they go with it.
                        foreach ($step['drop'] as $machineId) {
                            Database::execute(
                                'DELETE FROM machines WHERE id = ? AND tenant_id = ?',
                                [$machineId, $tenantId]
                            );
                        }
                        break;
                    case 'vehicle':
                        // Back on order, and back to no plate: the registration
                        // was captured by THIS receipt, so voiding it un-captures
                        // it. The next receipt records the real plate afresh.
                        Database::update('vehicles', [
                            'status'                => 'on_order',
                            'purchased_on'          => null,
                            'inwarded_at'            => null,
                            'registration'           => null,
                            'insurance_provider'     => '',
                            'insurance_policy_no'    => '',
                            'insurance_expiry'       => null,
                            'fitness_expiry'         => null,
                            'maintenance_required'   => 0,
                            'maintenance_frequency'  => 'monthly',
                            'last_maintenance_date'  => null,
                            'next_maintenance_date'  => null,
                        ], ['id' => $step['id'], 'tenant_id' => $tenantId]);
                        break;
                }
            }

            Database::update('mptv_goods_receipts', [
                'status'      => 'void',
                'voided_at'   => date('Y-m-d H:i:s'),
                'voided_by'   => $this->actingEmployeeId($request),
                'void_reason' => trim((string)($body['reason'] ?? '')) ?: null,
            ], ['id' => $id, 'tenant_id' => $tenantId]);

            // The receipt no longer counts, so the request may owe goods again.
            $status = $this->recomputeStatus($prId, $tenantId);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[MptvGoodsReceipt] void failed: ' . $e->getMessage());
            Response::error('Failed to void the goods receipt', 500);
        }

        Response::success(
            ['id' => $id, 'status' => 'void', 'purchase_status' => $status],
            'Receipt voided — the goods are outstanding again'
        );
    }

    // ── Shared with the purchase request controller ─────────────────────────

    /**
     * How much has arrived against a purchase line, as SQL.
     *
     * A subquery rather than a column: a stored `qty_received` is a calculated
     * value, and the first voided receipt would leave it disagreeing with the
     * receipts it claims to summarise. `i` must be the purchase_request_items
     * alias in the calling query.
     */
    public static function receivedSql(): string
    {
        return '(SELECT COALESCE(SUM(gl.quantity), 0)
                   FROM mptv_goods_receipt_lines gl
                   JOIN mptv_goods_receipts g ON g.id = gl.goods_receipt_id
                  WHERE gl.purchase_request_item_id = i.id AND g.status <> \'void\')';
    }

    /** Has migration 207 (the supplier's bill number on a receipt) run here? */
    private static function hasSupplierBill(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_goods_receipts'
                    AND COLUMN_NAME = 'supplier_bill_no'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    /**
     * Has migration 141 run here?
     *
     * The purchase pages read the receipts on every load, and a build that
     * arrives before its migration should cost the outstanding column, not the
     * page. Asked once per request.
     */
    public static function tableExists(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_goods_receipts']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvGoodsReceipt] table probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * Every line of a purchase with what it ordered, what has arrived, and what
     * is still owed — plus whichever record the goods belong to.
     *
     * @return array<int, array<string, mixed>>
     */
    public static function lineState(int $prId, int $tenantId): array
    {
        $received = self::tableExists() ? self::receivedSql() : '0';

        $rows = Database::fetchAll(
            "SELECT i.*,
                    p.name AS product_name, p.sku, p.unit, p.is_serialised, p.stock_qty,
                    p.category AS product_category, p.unit_price AS product_unit_price,
                    p.gst_rate AS product_gst_rate, p.hsn_code AS product_hsn_code,
                    p.buy_price AS product_buy_price, p.buy_gst_rate AS product_buy_gst_rate,
                    m.machine_id AS machine_code, m.make AS machine_make, m.name AS machine_name,
                    m.serial_no AS machine_serial, m.model AS machine_model, m.status AS machine_status,
                    v.vehicle_code, v.registration, v.make AS vehicle_make,
                    v.model AS vehicle_model, v.vehicle_type, v.status AS vehicle_status,
                    {$received} AS qty_received
               FROM purchase_request_items i
               LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
               LEFT JOIN machines m ON m.id = i.machine_id AND m.tenant_id = i.tenant_id
               LEFT JOIN vehicles v ON v.id = i.vehicle_id AND v.tenant_id = i.tenant_id
              WHERE i.purchase_request_id = ? AND i.tenant_id = ?
              ORDER BY i.id ASC",
            [$prId, $tenantId]
        );

        foreach ($rows as $index => $row) {
            $kind     = (string)($row['item_kind'] ?? 'stock');
            $ordered  = (float)$row['quantity'];
            $received = (float)($row['qty_received'] ?? 0);

            $rows[$index]['item_kind']   = $kind;
            $rows[$index]['qty_received'] = $received;
            // Never negative: a voided receipt can take received back down, but
            // a line can never owe less than nothing.
            $rows[$index]['outstanding'] = max(0, round($ordered - $received, 3));
            $rows[$index]['display_name'] = self::displayName($row, $kind);
        }

        return $rows;
    }

    /** What to call this line in a message somebody reads. */
    private static function displayName(array $row, string $kind): string
    {
        if ($kind === 'machine') {
            $parts = array_filter([$row['machine_code'] ?? '', trim(($row['machine_make'] ?? '') . ' ' . ($row['machine_model'] ?? ''))]);
            return $parts ? implode(' · ', $parts) : 'Machine';
        }
        if ($kind === 'vehicle') {
            $parts = array_filter([$row['registration'] ?? '', trim(($row['vehicle_make'] ?? '') . ' ' . ($row['vehicle_model'] ?? ''))]);
            return $parts ? implode(' · ', $parts) : 'Vehicle';
        }
        return (string)($row['product_name'] ?? 'Item');
    }

    /**
     * Set the purchase status from what has actually arrived.
     *
     * Called after every receipt and every void, so the status cannot drift
     * away from the receipts: nothing yet → approved, some → partially
     * received, all of it → purchased.
     */
    public static function recomputeStatus(int $prId, int $tenantId): string
    {
        $lines = self::lineState($prId, $tenantId);

        $anyReceived = false;
        $anyOwed     = false;
        foreach ($lines as $line) {
            if ((float)$line['qty_received'] > 0) $anyReceived = true;
            if ((float)$line['outstanding']  > 0) $anyOwed     = true;
        }

        $status = !$anyReceived ? 'approved' : ($anyOwed ? 'partially_received' : 'purchased');

        Database::update('purchase_requests', ['status' => $status], ['id' => $prId, 'tenant_id' => $tenantId]);

        return $status;
    }

    // ── Helpers ─────────────────────────────────────────────────────────────

    private function receiptLines(int $receiptId, int $tenantId): array
    {
        $rows = Database::fetchAll(
            'SELECT gl.*, i.item_kind, i.product_id, i.machine_id, i.vehicle_id, i.quantity AS ordered_quantity, i.uom,
                    p.name AS product_name, p.sku, p.is_serialised,
                    m.machine_id AS machine_code, m.make AS machine_make, m.model AS machine_model,
                    v.registration, v.make AS vehicle_make, v.model AS vehicle_model
               FROM mptv_goods_receipt_lines gl
               LEFT JOIN purchase_request_items i ON i.id = gl.purchase_request_item_id AND i.tenant_id = gl.tenant_id
               LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
               LEFT JOIN machines m ON m.id = i.machine_id AND m.tenant_id = i.tenant_id
               LEFT JOIN vehicles v ON v.id = i.vehicle_id AND v.tenant_id = i.tenant_id
              WHERE gl.goods_receipt_id = ? AND gl.tenant_id = ?
              ORDER BY gl.id ASC',
            [$receiptId, $tenantId]
        );

        return array_map(static function (array $r): array {
            $kind = (string)($r['item_kind'] ?? 'stock');
            return [
                'id'               => (int)$r['id'],
                'item_id'          => (int)$r['purchase_request_item_id'],
                'item_kind'        => $kind,
                'product_id'       => $r['product_id'] !== null ? (int)$r['product_id'] : null,
                'machine_id'       => $r['machine_id'] !== null ? (int)$r['machine_id'] : null,
                'vehicle_id'       => $r['vehicle_id'] !== null ? (int)$r['vehicle_id'] : null,
                'is_serialised'    => (int)($r['is_serialised'] ?? 0) === 1,
                'display_name'     => self::displayName($r, $kind),
                'sku'              => $r['sku'] ?? null,
                'uom'              => $r['uom'] ?? '',
                'ordered_quantity' => (float)($r['ordered_quantity'] ?? 0),
                'quantity'         => (float)$r['quantity'],
                'notes'            => $r['notes'] ?? null,
            ];
        }, $rows);
    }

    /** Any movement at all means somebody has physically handled the unit. */
    private function machineHasMoved(int $machineId, int $tenantId): bool
    {
        $row = Database::fetch(
            'SELECT COUNT(*) AS c FROM machine_movements WHERE machine_id = ? AND tenant_id = ?',
            [$machineId, $tenantId]
        );
        return ((int)($row['c'] ?? 0)) > 0;
    }

    /**
     * The employee behind this login, when there is one.
     *
     * An owner logging in as a plain admin user has no employee record, and
     * that is not an error — the receipt simply records no receiver rather than
     * refusing to be saved.
     */
    private function actingEmployeeId(Request $request): ?int
    {
        $userId = (int)($request->user['user_id'] ?? 0);
        if ($userId <= 0) return null;
        $row = Database::fetch(
            'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? LIMIT 1',
            [$userId, Database::tenantId()]
        );
        return $row ? (int)$row['id'] : null;
    }

    private function validateDate(string $value, string $field): void
    {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
        if (!$date || $date->format('Y-m-d') !== $value) {
            Response::error($field . ' must be a valid YYYY-MM-DD date', 422);
        }
    }

    /** Blank means not recorded; a supplied date must round-trip exactly. */
    private function optionalDate(mixed $value, string $field): ?string
    {
        $date = trim((string)($value ?? ''));
        if ($date === '') return null;
        $this->validateDate($date, $field);
        return $date;
    }

    /** `2.000` → `2`, `90.273` → `90.273`. Quantities are read by people. */
    private function trimZeros(float $value): string
    {
        return rtrim(rtrim(number_format($value, 3, '.', ''), '0'), '.');
    }

    private function format(array $row): array
    {
        if (!$row) return [];
        return [
            'id'                  => (int)$row['id'],
            'grn_number'          => $row['grn_number'],
            'purchase_request_id' => (int)$row['purchase_request_id'],
            'pr_number'           => $row['pr_number'] ?? null,
            'bill_no'             => $row['bill_no'] ?? null,
            // This delivery's own bill (migration 207); `bill_no` is the order's.
            'supplier_bill_no'    => $row['supplier_bill_no'] ?? null,
            'received_on'         => $row['received_on'],
            'received_by'         => $row['received_by'] !== null ? (int)$row['received_by'] : null,
            'received_by_name'    => $row['received_by_name'] ?? null,
            'notes'               => $row['notes'],
            'status'              => $row['status'],
            'voided_at'           => $row['voided_at'] ?? null,
            'void_reason'         => $row['void_reason'] ?? null,
            'line_count'          => isset($row['line_count']) ? (int)$row['line_count'] : null,
            'created_at'          => $row['created_at'],
        ];
    }
}
