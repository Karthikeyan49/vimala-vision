<?php
declare(strict_types=1);

/**
 * Selling an ONT or a set-top box to an operator — migration 147.
 *
 * GET    /admin/mptv-sales          — list
 * GET    /admin/mptv-sales/{id}     — one sale with its lines
 * POST   /admin/mptv-sales          — record a sale
 * POST   /admin/mptv-sales/{id}/void — undo one
 * POST   /admin/mptv-sales/{id}/payments        — take a payment against one
 * DELETE /admin/mptv-sales/{id}/payments/{payId} — undo a payment
 *
 * NO STORED TOTALS. A sale's amount is SUM(quantity * unit_price) over its
 * lines, derived on every read. A corrected line therefore cannot leave a
 * header disagreeing with its own arithmetic, which is the failure a stored
 * total eventually produces.
 *
 * A sale that owes nothing posts NOTHING to `mptv_operator_ledger`: it was
 * settled at the counter. A sale with anything outstanding posts the FULL total
 * as a `sale` debit and each payment taken as a `settlement` credit, so the net
 * is what is owed and both halves stay readable — "they bought ₹5,400 and paid
 * ₹2,000" is a different sentence from "they owe ₹3,400", and an audit wants
 * the first. Migration 159 has the whole argument.
 */
class AdminMptvSaleController
{
    private const SORTABLE = [
        'code'     => 's.sale_code',
        'operator' => 'o.name',
        'sold_on'  => 's.sold_on',
        'mode'     => 's.payment_mode',
        'status'   => 's.status',
        'created'  => 's.created_at',
    ];

    /** Gross line value before the order-level discount. Never a stored total. */
    public static function grossSql(): string
    {
        return '(SELECT COALESCE(SUM(li.quantity * li.unit_price), 0)
                   FROM mptv_sale_items li
                  WHERE li.sale_id = s.id)';
    }

    /** Net order value: gross lines less the persisted order discount. */
    public static function totalSql(): string
    {
        $gross = self::grossSql();
        return self::hasCommercialFields()
            ? 'GREATEST((' . $gross . ') - COALESCE(s.discount_amount, 0), 0)'
            : $gross;
    }

    /** GST contained in the net (discounted) value; MP TV records inclusive rates. */
    private static function taxSql(): string
    {
        if (!self::hasLineGst() || !self::hasTaxFields()) return '0';
        $gross = self::grossSql();
        $net   = self::totalSql();
        $raw = "(SELECT COALESCE(SUM(
                    (li.quantity * li.unit_price)
                    - ((li.quantity * li.unit_price) /
                       (1 + COALESCE(li.gst_rate, m.gst_rate, p.gst_rate, 0) / 100))
                  ), 0)
                   FROM mptv_sale_items li
                   LEFT JOIN machines m ON m.id = li.unit_id AND m.tenant_id = s.tenant_id
                   LEFT JOIN products p ON p.id = li.product_id AND p.tenant_id = s.tenant_id
                  WHERE li.sale_id = s.id)";
        return "ROUND(($raw) * CASE WHEN ($gross) > 0 THEN ($net) / ($gross) ELSE 0 END, 2)";
    }

    /** Migration 193: permanent bill number plus an order discount. */
    private static function hasCommercialFields(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
                    AND COLUMN_NAME IN (?, ?)',
                ['mptv_sales', 'bill_number', 'discount_amount']
            );
            return $present = ((int)($row['c'] ?? 0)) === 2;
        } catch (\Throwable $e) {
            error_log('[MptvSale] commercial fields probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Migration 207: a sale's own terms & conditions. */
    private static function hasSaleTerms(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_sales' AND COLUMN_NAME = 'terms'"
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            return $present = false;
        }
    }

    /**
     * The `terms` column write for this body, or nothing when the body does not
     * mention terms. Blank is stored as NULL — "use the default in Settings" —
     * so changing the default later reaches every sale that never had its own.
     */
    private static function termsWrite(array $body): array
    {
        if (!self::hasSaleTerms() || !array_key_exists('terms', $body)) return [];
        $terms = trim((string)($body['terms'] ?? ''));
        if (mb_strlen($terms) > 4000) Response::error('Terms & conditions cannot be longer than 4000 characters', 422);
        return ['terms' => $terms !== '' ? $terms : null];
    }

    /** Migration 193: the GST selected on the order line, not today's item rate. */
    private static function hasLineGst(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['mptv_sale_items', 'gst_rate']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] line GST probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * What has been paid against a sale, derived from its payment rows.
     *
     * A correlated subquery rather than a JOIN, deliberately: joining the
     * payments would multiply the sale row once per payment and every total on
     * the list would come back doubled the moment somebody paid twice.
     *
     * Emits nothing before migration 159 — `format()` then falls back to the
     * old shorthand, where 'cash' meant paid in full.
     */
    private static function paidSelect(): string
    {
        return self::hasPayments()
            ? ', (SELECT COALESCE(SUM(pp.amount), 0)
                    FROM mptv_sale_payments pp WHERE pp.sale_id = s.id) AS paid_amount'
            : '';
    }

    /** Whether migration 159 has run. Probed once per request. */
    private static function hasPayments(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_sale_payments']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] payments table probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 173 (the sales-order pipeline columns) has run. */
    private static function hasPipeline(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['mptv_sales', 'invoice_kind']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] pipeline probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 174 (a sale can name a customer) has run. */
    private static function hasCustomerParty(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['mptv_sales', 'customer_id']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] customer-party probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * The party columns for a sale's ledger rows — exactly one of operator_id or
     * customer_id, matching whoever the sale is to. Every ledger insert on a sale
     * merges this, so a customer's dues land in the same ledger keyed by the
     * customer and an operator's by the operator. `customer_id` is only emitted
     * when the column exists, so this is safe on a schema that predates 174.
     */
    /**
     * What this order still has posted as owed, for void() and the step back
     * to draft to reverse.
     *
     * Not just the 'sale' line: an edit after confirm posts its difference as
     * an adjustment, and an order confirmed, stepped back and confirmed again
     * has two 'sale' lines. Reversing only one 'sale' line left the edit's
     * difference owed on an order that was no longer owed at all. This is
     * every ledger line on the order, less the payments still standing
     * against it (their settlement lines are negative and are reversed one by
     * one by void(); the step back to draft refuses while any remain).
     * Reversing it brings the order's net on the ledger to exactly zero.
     */
    private static function postedDebt(int $tenantId, int $saleId): float
    {
        $net = (float)(Database::fetch(
            'SELECT COALESCE(SUM(amount), 0) AS s FROM mptv_operator_ledger WHERE tenant_id = ? AND sale_id = ?',
            [$tenantId, $saleId]
        )['s'] ?? 0);
        $standing = self::hasPayments()
            ? (float)(Database::fetch(
                'SELECT COALESCE(SUM(amount), 0) AS s FROM mptv_sale_payments
                  WHERE tenant_id = ? AND sale_id = ? AND ledger_id IS NOT NULL',
                [$tenantId, $saleId]
            )['s'] ?? 0)
            : 0.0;
        return round($net + $standing, 2);
    }

    private static function partyKeys(array $sale): array
    {
        $customerId = self::hasCustomerParty() ? ((int)($sale['customer_id'] ?? 0) ?: null) : null;
        return [
            'operator_id' => (int)($sale['operator_id'] ?? 0) ?: null,
        ] + ($customerId !== null ? ['customer_id' => $customerId] : []);
    }

    public function index(Request $request): void
    {
        // Before migration 147 there is nothing to list. An empty page is a
        // better answer than a 500 for a build that landed ahead of its schema.
        if (!self::tableExists()) {
            Response::paginated([], [
                'page' => 1, 'per_page' => 25, 'total' => 0,
                'total_pages' => 0, 'sort' => 'sold_on', 'dir' => 'desc',
            ]);
        }

        $tenantId = Database::tenantId();
        // A sale can be to a customer as well as an operator (migration 174), so
        // join both; the join and the columns are guarded so an older schema —
        // one without customer_id — still lists.
        $hasCust  = self::hasCustomerParty();
        $custJoin = $hasCust
            ? ' LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id' : '';
        // The operator's hub, for the area/hub/district the Sales report
        // offers and this list could not: without it "what did we sell into
        // Ranipet" was a question only Reports could answer, off the same rows.
        $sql      = ' FROM mptv_sales s
                      LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id
                      LEFT JOIN hubs      h ON h.id = o.hub_id      AND h.tenant_id = s.tenant_id'
                    . $custJoin . '
                     WHERE s.tenant_id = ?';
        $params   = [$tenantId];

        if ($op = $request->query('operator_id')) { $sql .= ' AND s.operator_id = ?';  $params[] = (int)$op; }
        // The sell side has two kinds of buyer, and the dues page reads orders
        // for whichever one it is showing. Without this a direct customer's
        // dues page could only list the ledger, never the orders behind it.
        if ($hasCust && ($cu = $request->query('customer_id'))) {
            $sql .= ' AND s.customer_id = ?'; $params[] = (int)$cu;
        }
        if ($m  = $request->query('payment_mode')) { $sql .= ' AND s.payment_mode = ?'; $params[] = (string)$m; }
        if ($st = $request->query('status'))       { $sql .= ' AND s.status = ?';       $params[] = (string)$st; }
        if ($payState = $request->query('payment_status')) {
            if (!in_array($payState, ['paid', 'part', 'unpaid'], true)) {
                Response::error('payment_status must be paid, part or unpaid', 422);
            }
            if (!self::hasPayments()) {
                $sql .= $payState === 'paid'
                    ? " AND s.payment_mode = 'cash' AND s.status NOT IN ('draft','void')"
                    : ($payState === 'unpaid'
                        ? " AND s.payment_mode = 'credit' AND s.status NOT IN ('draft','void')"
                        : ' AND 1 = 0');
            } else {
                $paidSql = '(SELECT COALESCE(SUM(pp.amount), 0) FROM mptv_sale_payments pp WHERE pp.sale_id = s.id)';
                $totalSql = self::totalSql();
                $sql .= " AND s.status NOT IN ('draft','void')";
                if ($payState === 'paid') {
                    $sql .= " AND $paidSql >= ($totalSql)";
                } elseif ($payState === 'part') {
                    $sql .= " AND $paidSql > 0 AND $paidSql < ($totalSql)";
                } else {
                    $sql .= " AND $paidSql <= 0";
                }
            }
        }
        if ($from = $request->query('from'))       { $sql .= ' AND s.sold_on >= ?';     $params[] = (string)$from; }
        if ($to   = $request->query('to'))         { $sql .= ' AND s.sold_on <= ?';     $params[] = (string)$to; }
        if ($q = $request->query('search')) {
            $like = '%' . $q . '%';
            $billSearch = self::hasCommercialFields() ? ' OR s.bill_number LIKE ?' : '';
            if ($hasCust) {
                $sql .= ' AND (s.sale_code LIKE ?' . $billSearch . ' OR o.name LIKE ? OR o.operator_code LIKE ? OR c.name LIKE ? OR c.customer_code LIKE ?)';
                array_push($params, $like);
                if (self::hasCommercialFields()) $params[] = $like;
                array_push($params, $like, $like, $like, $like);
            } else {
                $sql .= ' AND (s.sale_code LIKE ?' . $billSearch . ' OR o.name LIKE ? OR o.operator_code LIKE ?)';
                array_push($params, $like);
                if (self::hasCommercialFields()) $params[] = $like;
                array_push($params, $like, $like);
            }
        }

        $custSelect = $hasCust ? ', c.name AS customer_name, c.customer_code, c.code AS customer_manual_code' : '';
        [$rows, $pagination] = ListQuery::run(
            $request,
            's.*, o.name AS operator_name, o.operator_code, o.area AS operator_area,
              h.name AS hub_name, h.district AS hub_district' . $custSelect . ', '
                . self::grossSql() . ' AS gross_amount, ' . self::totalSql() . ' AS total_amount, '
                . self::taxSql() . ' AS gst_amount'
                . self::paidSelect(),
            $sql,
            $params,
            self::SORTABLE,
            'sold_on',
            'desc'
        );

        // The response, which was missing entirely: ListQuery::run returns its
        // rows rather than sending them, so this list answered with an empty
        // body and the Sales page has never shown a row.
        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);
        Response::success($this->fetchOne((int)$request->param('id'), Database::tenantId()));
    }

    /** One sale with its lines, formatted. 404s if it is not this tenant's. */
    private function fetchOne(int $id, int $tenantId): array
    {
        $hasCust  = self::hasCustomerParty();
        // The customer as a party (migration 174) — name, code, and the contact
        // fields the invoice needs. Customers carry no GSTIN (they are B2C), so a
        // customer tax invoice simply prints without one.
        $custJoin = $hasCust
            ? ' LEFT JOIN customers c ON c.id = s.customer_id AND c.tenant_id = s.tenant_id' : '';
        $custSelect = $hasCust
            ? ', c.name AS customer_name, c.customer_code, c.code AS customer_manual_code, c.phone AS customer_phone, c.address AS customer_address'
            : '';
        $sale = Database::fetch(
            'SELECT s.*, o.name AS operator_name, o.operator_code, o.code AS operator_tccl,
                    o.phone AS operator_phone, o.address AS operator_address'
                . (self::hasTaxFields() ? ', o.gstin AS operator_gstin' : '')
                . $custSelect . ', '
                . self::grossSql() . ' AS gross_amount, ' . self::totalSql() . ' AS total_amount, '
                . self::taxSql() . ' AS gst_amount'
                . self::paidSelect() . '
               FROM mptv_sales s
               LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id'
                . $custJoin . '
              WHERE s.id = ? AND s.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$sale) Response::error('Sale not found', 404);

        $sale['items']    = $this->lines($id);
        $sale['payments'] = $this->paymentRows($id);
        return $this->format($sale);
    }

    /** The lines of one sale, with whatever identifies each thing sold. */
    private function lines(int $saleId): array
    {
        // HSN and the rate come off whichever side the line names — the
        // catalogue row for cable, the unit itself for a numbered box. They are
        // on the LINE and not on the sale because a box and a reel of cable can
        // sit on one invoice at two different rates, and a header rate would
        // force two invoices for one delivery.
        $tax = self::hasTaxFields()
            ? ', m.hsn_code AS unit_hsn, m.gst_rate AS unit_gst,
                 p.hsn_code AS product_hsn, p.gst_rate AS product_gst'
            : '';

        $rows = Database::fetchAll(
            'SELECT li.*, m.machine_id, m.serial_no, m.mac_address, m.item_type, m.model, m.status AS unit_status,
                    p.name AS product_name, p.sku, COALESCE(NULLIF(p.unit, \'\'), NULLIF(m.unit, \'\'), \'nos\') AS line_unit' . $tax . '
               FROM mptv_sale_items li
               LEFT JOIN machines m ON m.id = li.unit_id
               LEFT JOIN products p ON p.id = li.product_id
              WHERE li.sale_id = ?
              ORDER BY li.id ASC',
            [$saleId]
        );

        return array_map(static fn (array $r): array => [
            'id'           => (int)$r['id'],
            'unit_id'      => $r['unit_id'] !== null ? (int)$r['unit_id'] : null,
            'product_id'   => $r['product_id'] !== null ? (int)$r['product_id'] : null,
            'machine_id'   => $r['machine_id'] ?? null,
            'serial_no'    => $r['serial_no'] ?? null,
            // Where the unit is now, and whether it has come back since this
            // sale (migration 204) — so the order can offer a return, or say
            // the box is no longer with the buyer.
            'unit_status'  => $r['unit_status'] ?? null,
            'released_at'  => $r['released_at'] ?? null,
            'mac_address'  => $r['mac_address'] ?? null,
            'item_type'    => $r['item_type'] ?? null,
            'model'        => $r['model'] ?? null,
            'product_name' => $r['product_name'] ?? null,
            'sku'          => $r['sku'] ?? null,
            'unit'         => $r['line_unit'] ?? 'nos',
            'quantity'     => (float)$r['quantity'],
            'unit_price'   => (float)$r['unit_price'],
            'amount'       => round((float)$r['quantity'] * (float)$r['unit_price'], 2),
            // Blank / null rather than a zero, so the document can tell
            // "nobody has said" from "genuinely nil-rated" and fall back to
            // the tenant default instead of printing a tax invoice with no tax.
            'hsn_code'     => (string)($r['unit_hsn'] ?? $r['product_hsn'] ?? ''),
            'gst_rate'     => self::hasLineGst() && array_key_exists('gst_rate', $r) && $r['gst_rate'] !== null
                                ? (float)$r['gst_rate']
                                : ((isset($r['unit_gst']) || isset($r['product_gst']))
                                    ? (float)($r['unit_gst'] ?? $r['product_gst'])
                                    : null),
        ], $rows);
    }

    public function store(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);

        $body     = $request->body();
        $tenantId = Database::tenantId();

        // A sale is to EXACTLY ONE party — an operator or a customer (migration
        // 174). The client sends party_type with the matching id; an older client
        // that sends only operator_id still means "operator".
        $partyType  = strtolower(trim((string)($body['party_type'] ?? 'operator')));
        $operatorId = (int)($body['operator_id'] ?? 0);
        $customerId = self::hasCustomerParty() ? (int)($body['customer_id'] ?? 0) : 0;
        // Reconcile the type with the ids, so a stray id left over from a previous
        // pick can never ride along as a second party.
        if ($partyType === 'customer') { $operatorId = 0; }
        else { $partyType = 'operator'; $customerId = 0; }

        if ($partyType === 'customer') {
            if (!self::hasCustomerParty()) Response::error('Selling to a customer is not set up yet — run migration 174', 503);
            if ($customerId <= 0) Response::error('Customer is required', 422);
            if (!Database::fetch('SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$customerId, $tenantId])) {
                Response::error('Customer not found', 404);
            }
        } else {
            if ($operatorId <= 0) Response::error('Operator is required', 422);
            if (!Database::fetch('SELECT id FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$operatorId, $tenantId])) {
                Response::error('Operator not found', 404);
            }
        }

        $soldOn = trim((string)($body['sold_on'] ?? ''));
        if ($soldOn === '') $soldOn = date('Y-m-d');
        if (!$this->isDate($soldOn)) Response::error('Sale date must be a real date in YYYY-MM-DD form', 422);

        $mode = (string)($body['payment_mode'] ?? 'cash');
        if (!in_array($mode, Mptv::SALE_PAYMENT_MODES, true)) {
            Response::error('Payment mode must be one of: ' . implode(', ', Mptv::SALE_PAYMENT_MODES), 422);
        }

        $items = $this->validateItems($body['items'] ?? [], $tenantId);
        $actor = (int)($request->user['user_id'] ?? 0) ?: null;

        $gross = 0.0;
        foreach ($items as $it) $gross += $it['quantity'] * $it['unit_price'];
        $gross = round($gross, 2);
        $discount = $this->validatedDiscount($body['discount_amount'] ?? 0, $gross);

        /*
         * A NEW sales order is a DRAFT. Nothing has left the shelf and nothing
         * is owed yet — the order just records what an operator is buying. Stock
         * is consumed and the ledger is posted at CONFIRM (see confirm()), and
         * money is taken against the order after that. This is the change from
         * the old one-shot sale, which did all of it in this one call.
         */
        Database::beginTransaction();
        try {
            [$saleId, $code] = Mptv::insertWithCode('mptv_sales', 'sale_code', 'SAL', $tenantId, [
                'tenant_id'    => $tenantId,
                'operator_id'  => $operatorId ?: null,
                'sold_on'      => $soldOn,
                'payment_mode' => $mode,
                'status'       => 'draft',
                'notes'        => trim((string)($body['notes'] ?? '')),
                'created_by'   => $actor,
            ] + (self::hasCommercialFields() ? ['discount_amount' => $discount] : [])
              + (self::hasCustomerParty() ? ['customer_id' => $customerId ?: null] : [])
              + self::termsWrite($body));

            if (self::hasCommercialFields()) {
                Database::update('mptv_sales', [
                    'bill_number' => self::billNumberFromCode('SB', $code),
                ], ['id' => $saleId, 'tenant_id' => $tenantId]);
            }

            foreach ($items as $it) {
                $unitId    = $it['unit_id'];
                $productId = $it['product_id'];
                // A temporary line becomes an on_order placeholder unit here,
                // inside the sale's own transaction, and the line points at it
                // like any other serial box. product_id drops away — the line
                // is a unit now, just one that has not arrived.
                if (!empty($it['temp_serial'])) {
                    $unitId    = $this->createTemporaryUnit($tenantId, (int)$productId, (string)$it['temp_serial']);
                    $productId = null;
                }
                $lineRow = [
                    'tenant_id'  => $tenantId,
                    'sale_id'    => $saleId,
                    'unit_id'    => $unitId,
                    'product_id' => $productId,
                    'quantity'   => $it['quantity'],
                    'unit_price' => $it['unit_price'],
                ];
                if (self::hasLineGst()) $lineRow['gst_rate'] = $it['gst_rate'];
                Database::insert('mptv_sale_items', $lineRow);
            }

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($saleId, $tenantId), 'Sales order created', 201);
    }

    /**
     * Edit an order until an invoice has been raised.
     *
     * Draft edits simply replace the promise. A confirmed edit is deliberately
     * heavier: the old inventory movement is reversed, the new lines are applied,
     * and only the value difference is posted as a ledger adjustment. That keeps
     * the audit trail while allowing the desk to correct an order before billing.
     */
    public function update(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $actor    = (int)($request->user['user_id'] ?? 0) ?: null;
        $body     = $request->body();
        $sale     = $this->saleRow($id, $tenantId);
        $status   = (string)$sale['status'];
        if (!in_array($status, ['draft', 'confirmed'], true)) {
            Response::error('This order is already invoiced, closed or void and can no longer be edited.', 409);
        }

        $partyType  = strtolower(trim((string)($body['party_type'] ?? (!empty($sale['customer_id']) ? 'customer' : 'operator'))));
        $operatorId = (int)($body['operator_id'] ?? $sale['operator_id'] ?? 0);
        $customerId = self::hasCustomerParty() ? (int)($body['customer_id'] ?? $sale['customer_id'] ?? 0) : 0;
        if ($partyType === 'customer') { $operatorId = 0; }
        else { $partyType = 'operator'; $customerId = 0; }

        if ($partyType === 'customer') {
            if (!self::hasCustomerParty()) Response::error('Selling to a customer is not set up yet — run migration 174', 503);
            if ($customerId <= 0 || !Database::fetch('SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1', [$customerId, $tenantId])) {
                Response::error('Customer not found', 404);
            }
        } elseif ($operatorId <= 0 || !Database::fetch('SELECT id FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1', [$operatorId, $tenantId])) {
            Response::error('Operator not found', 404);
        }

        // Moving an already-confirmed debt to another party would rewrite who
        // owned the original ledger line. Revert it to draft first for that.
        if ($status === 'confirmed'
            && ($operatorId !== (int)($sale['operator_id'] ?? 0)
                || $customerId !== (int)($sale['customer_id'] ?? 0))) {
            Response::error('Revert this order to draft before changing the customer or operator.', 409);
        }

        $soldOn = trim((string)($body['sold_on'] ?? $sale['sold_on']));
        if (!$this->isDate($soldOn)) Response::error('Sale date must be a real date in YYYY-MM-DD form', 422);

        $items = $this->validateItems($body['items'] ?? [], $tenantId, $id);
        $gross = round(array_reduce($items, static fn(float $sum, array $it): float =>
            $sum + ((float)$it['quantity'] * (float)$it['unit_price']), 0.0), 2);
        $discount = $this->validatedDiscount($body['discount_amount'] ?? ($sale['discount_amount'] ?? 0), $gross);
        $newTotal = round($gross - $discount, 2);
        $paid     = $this->paidOf($id);
        if ($paid - $newTotal > 0.005) {
            Response::error('The edited total cannot be below the amount already paid. Remove or correct the payment first.', 409);
        }

        $oldLines = Database::fetchAll(
            'SELECT * FROM mptv_sale_items WHERE sale_id = ? AND tenant_id = ? ORDER BY id ASC',
            [$id, $tenantId]
        );
        $oldTotal = $this->totalOf($id);
        // A released line's unit came back after the sale (migration 204) — it is
        // not this order's to hand back to the shelf, whoever holds it now.
        $oldUnitIds = array_values(array_map(
            static fn(array $line): int => (int)$line['unit_id'],
            array_filter($oldLines, static fn(array $line): bool => $line['unit_id'] !== null
                && empty($line['released_at']))
        ));
        $newUnitIds = array_fill_keys(array_values(array_map(
            static fn(array $line): int => (int)$line['unit_id'],
            array_filter($items, static fn(array $line): bool => $line['unit_id'] !== null)
        )), true);

        $plan = [];
        if ($status === 'confirmed') {
            foreach ($items as $line) {
                if (!empty($line['temp_serial'])) {
                    Response::error('A confirmed order cannot be changed to a temporary serial. Revert it to draft first.', 409);
                }
            }
            foreach ($oldUnitIds as $unitId) {
                $unit = Database::fetch('SELECT machine_id, status FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1', [$unitId, $tenantId]);
                if (!$unit || $unit['status'] !== 'issued') {
                    Response::error(($unit['machine_id'] ?? 'A unit') . ' has moved since confirmation. Revert or correct that inventory history before editing the order.', 409);
                }
                if ($this->unitHasReplacementHistory($unitId, $tenantId)) {
                    Response::error($unit['machine_id'] . ' already has replacement history and this confirmed order can no longer change its units.', 409);
                }
            }

            $planningLines = array_map(
                static fn(array $line, int $index): array => ['id' => 0, '_source_index' => $index] + $line,
                $items,
                array_keys($items)
            );
            $plan = $this->planConfirmation($planningLines, $tenantId, $id, $oldUnitIds, true);
        }

        Database::beginTransaction();
        try {
            // The status is locked and checked again so an invoice cannot be
            // raised in the gap between validation and this write.
            $locked = Database::fetch(
                'SELECT status FROM mptv_sales WHERE id = ? AND tenant_id = ? FOR UPDATE',
                [$id, $tenantId]
            );
            if (!$locked || $locked['status'] !== $status) {
                throw new RuntimeException('The sales order changed while it was being edited. Reload and try again.');
            }

            if ($status === 'confirmed') {
                foreach ($oldUnitIds as $unitId) {
                    Database::execute(
                        "UPDATE machines SET status = 'in_stock', updated_at = NOW()
                          WHERE id = ? AND tenant_id = ? AND status = 'issued'",
                        [$unitId, $tenantId]
                    );
                }
                if (self::hasIssueSaleLink()) {
                    Database::execute('DELETE FROM stock_issues WHERE sale_id = ? AND tenant_id = ?', [$id, $tenantId]);
                }
            }

            Database::execute('DELETE FROM mptv_sale_items WHERE sale_id = ? AND tenant_id = ?', [$id, $tenantId]);
            foreach ($oldUnitIds as $unitId) {
                if (isset($newUnitIds[$unitId])) continue;
                Database::execute(
                    "DELETE FROM machines WHERE id = ? AND tenant_id = ? AND status = 'on_order'",
                    [$unitId, $tenantId]
                );
            }

            $updates = [
                'operator_id'  => $operatorId ?: null,
                'sold_on'      => $soldOn,
                'notes'        => trim((string)($body['notes'] ?? '')),
                'payment_mode' => $status === 'confirmed' && $newTotal - $paid <= 0.005 ? 'cash' : ($status === 'confirmed' ? 'credit' : 'cash'),
            ] + (self::hasCommercialFields() ? ['discount_amount' => $discount] : [])
              + (self::hasCustomerParty() ? ['customer_id' => $customerId ?: null] : [])
              + self::termsWrite($body);
            Database::update('mptv_sales', $updates, ['id' => $id, 'tenant_id' => $tenantId]);

            $insertedIds = [];
            foreach ($items as $index => $it) {
                $unitId    = $it['unit_id'];
                $productId = $it['product_id'];
                if (!empty($it['temp_serial'])) {
                    $unitId    = $this->createTemporaryUnit($tenantId, (int)$productId, (string)$it['temp_serial']);
                    $productId = null;
                }
                $lineRow = [
                    'tenant_id' => $tenantId, 'sale_id' => $id,
                    'unit_id' => $unitId, 'product_id' => $productId,
                    'quantity' => $it['quantity'], 'unit_price' => $it['unit_price'],
                ];
                if (self::hasLineGst()) $lineRow['gst_rate'] = $it['gst_rate'];
                $insertedIds[$index] = Database::insert('mptv_sale_items', $lineRow);
            }

            if ($status === 'confirmed') {
                foreach ($plan as $step) {
                    if ($step['kind'] === 'units') {
                        if ($step['replaces'] !== null) {
                            $sourceId = $insertedIds[(int)$step['source_index']] ?? null;
                            if ($sourceId !== null) {
                                Database::execute('DELETE FROM mptv_sale_items WHERE id = ? AND sale_id = ? AND tenant_id = ?', [$sourceId, $id, $tenantId]);
                            }
                            foreach ($step['units'] as $unitId) {
                                $lineRow = [
                                    'tenant_id' => $tenantId, 'sale_id' => $id,
                                    'unit_id' => $unitId, 'product_id' => null,
                                    'quantity' => 1, 'unit_price' => $step['unit_price'],
                                ];
                                if (self::hasLineGst()) $lineRow['gst_rate'] = $step['gst_rate'];
                                Database::insert('mptv_sale_items', $lineRow);
                            }
                        }
                        foreach ($step['units'] as $unitId) {
                            Database::execute("UPDATE machines SET status = 'issued', updated_at = NOW() WHERE id = ? AND tenant_id = ?", [$unitId, $tenantId]);
                        }
                    } else {
                        $this->consumeForSale($tenantId, $id, (string)$sale['sale_code'], $step, $actor, $soldOn);
                    }
                }

                $difference = round($newTotal - $oldTotal, 2);
                if (abs($difference) > 0.005) {
                    OperatorLedger::post($tenantId, self::partyKeys($sale), 'adjustment', $difference, $soldOn, [
                        'reference'  => (string)$sale['sale_code'],
                        'sale_id'    => $id,
                        'notes'      => 'Sales order edited before invoice — value adjusted from '
                            . number_format($oldTotal, 2) . ' to ' . number_format($newTotal, 2),
                        'created_by' => $actor,
                    ]);
                }
            }

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            error_log('[MptvSale] update failed: ' . $e->getMessage());
            $changed = $e->getMessage() === 'The sales order changed while it was being edited. Reload and try again.';
            Response::error($changed ? $e->getMessage() : 'Could not update the sales order', $changed ? 409 : 500);
        }

        Response::success($this->fetchOne($id, $tenantId), 'Sales order updated');
    }

    /**
     * Confirm a sales order: draft -> confirmed.
     *
     * POST /admin/mptv-sales/{id}/confirm
     *
     * This is where stock actually leaves. Each serialised unit on the order
     * becomes the operator's (status -> issued) and each catalogue line is drawn
     * off the shelf, exactly as the old one-shot sale did in its store() — the
     * whole block moved here unchanged. The full order value posts to the
     * operator's ledger as owed; payments recorded against the order from now on
     * credit it back down.
     */
    public function confirm(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $actor    = (int)($request->user['user_id'] ?? 0) ?: null;

        $sale = Database::fetch('SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$sale) Response::error('Sales order not found', 404);
        if ($sale['status'] !== 'draft') {
            Response::error('Only a draft sales order can be confirmed', 409);
        }

        $code  = (string)$sale['sale_code'];
        $soldOn = (string)$sale['sold_on'];
        $lines = Database::fetchAll(
            'SELECT * FROM mptv_sale_items WHERE sale_id = ? AND tenant_id = ? ORDER BY id ASC',
            [$id, $tenantId]
        );
        if ($lines === []) Response::error('This order has no lines to confirm', 422);

        $total = round($this->totalOf($id), 2);

        /*
         * Everything the order needs is worked out — and refused — BEFORE the
         * transaction opens, the same way void() and revert() do it. A confirm
         * that half-happened would put some of the boxes in the operator's
         * hands and leave the rest on the shelf against one order.
         *
         * This is also the only place the shelf is checked at all now. Raising
         * the order no longer requires the stock (see validateItems): the
         * whole point of an order for something out of stock is that it gets
         * bought afterwards. Confirming it does require the stock, because
         * confirming is the goods leaving.
         */
        $plan = $this->planConfirmation($lines, $tenantId, $id);

        Database::beginTransaction();
        try {
            /*
             * Re-plan under locks.
             *
             * The plan above is checked outside the transaction so a refusal
             * never half-happens, but on its own it let two confirms run at the
             * same instant: the same order confirmed twice (the second died on a
             * 500), or two orders each passing the shelf check for the last unit
             * and both taking it. Locking the order, then every item and unit it
             * draws on — in id order, so two confirms cannot deadlock each other
             * — makes a second confirm wait for the first, and the plan is then
             * worked out again against what the first one left.
             */
            $locked = Database::fetch(
                'SELECT status FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE',
                [$id, $tenantId]
            );
            if (($locked['status'] ?? '') !== 'draft') {
                Database::rollBack();
                Response::error('Only a draft sales order can be confirmed', 409);
            }
            $lockIds = static function (array $ids): array {
                $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
                sort($ids);
                return $ids;
            };
            $productIds = $lockIds(array_column($lines, 'product_id'));
            if ($productIds !== []) {
                Database::fetchAll(
                    'SELECT id FROM products WHERE tenant_id = ? AND id IN (' . implode(',', array_fill(0, count($productIds), '?'))
                    . ') ORDER BY id FOR UPDATE',
                    array_merge([$tenantId], $productIds)
                );
            }
            $unitIds = $lockIds(array_column($lines, 'unit_id'));
            if ($unitIds !== []) {
                Database::fetchAll(
                    'SELECT id FROM machines WHERE tenant_id = ? AND id IN (' . implode(',', array_fill(0, count($unitIds), '?'))
                    . ') ORDER BY id FOR UPDATE',
                    array_merge([$tenantId], $unitIds)
                );
            }
            $plan = $this->planConfirmation($lines, $tenantId, $id);

            foreach ($plan as $step) {
                if ($step['kind'] === 'units') {
                    /*
                     * A line that named the ITEM rather than a box becomes the
                     * boxes that went out. Three GPON modems ordered are the
                     * three actual serials at confirm — same money, and the
                     * warranty question ("which box does this operator have")
                     * stays answerable, which is the whole reason this module
                     * tracks units at all.
                     */
                    if ($step['replaces'] !== null) {
                        Database::execute(
                            'DELETE FROM mptv_sale_items WHERE id = ? AND sale_id = ? AND tenant_id = ?',
                            [$step['replaces'], $id, $tenantId]
                        );
                        foreach ($step['units'] as $unitId) {
                            $replacement = [
                                'tenant_id'  => $tenantId,
                                'sale_id'    => $id,
                                'unit_id'    => $unitId,
                                'product_id' => null,
                                'quantity'   => 1,
                                'unit_price' => $step['unit_price'],
                            ];
                            if (self::hasLineGst()) $replacement['gst_rate'] = $step['gst_rate'];
                            Database::insert('mptv_sale_items', $replacement);
                        }
                    }
                    foreach ($step['units'] as $unitId) {
                        Database::execute(
                            'UPDATE machines SET status = ?, updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                            ['issued', $unitId, $tenantId]
                        );
                    }
                } else {
                    $this->consumeForSale($tenantId, $id, $code, [
                        'unit_id'    => null,
                        'product_id' => $step['product_id'],
                        'quantity'   => $step['quantity'],
                        'unit_price' => $step['unit_price'],
                    ], $actor, $soldOn);
                }
            }

            // The whole order posts as owed. Payments credit it back down; the
            // ledger nets to what is still outstanding on the operator.
            if ($total > 0.005) {
                OperatorLedger::post($tenantId, self::partyKeys($sale), 'sale', $total, $soldOn, [
                    'reference'  => $code,
                    'sale_id'    => $id,
                    'created_by' => $actor,
                ]);
            }

            Database::execute(
                "UPDATE mptv_sales SET status = 'confirmed', payment_mode = 'credit', confirmed_at = NOW(),
                        updated_at = NOW() WHERE id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), 'Sales order confirmed');
    }

    /**
     * Raise the invoice: confirmed -> invoiced.
     *
     * POST /admin/mptv-sales/{id}/invoice   body { kind: 'tax' | 'normal' }
     *
     * The desk chooses, at this moment, whether the operator gets a TAX invoice
     * or a plain bill. A running number is stamped on the order so the document
     * has one to print.
     */
    public function invoice(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);
        if (!self::hasPipeline()) Response::error('Sales-order invoicing is not set up yet — run migration 173', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $kind = strtolower(trim((string)$request->input('kind', '')));
        if (!in_array($kind, ['tax', 'normal'], true)) {
            Response::error("Choose whether this is a 'tax' invoice or a 'normal' one", 422);
        }

        /*
         * One transaction, the sale row locked, the number series locked.
         *
         * Two desks pressing Invoice at the same moment used to both read the
         * same MAX()+1 and the second UPDATE hit the UNIQUE (tenant_id,
         * invoice_no) key as a 500; two clicks on the same order could both
         * pass the 'confirmed' check and stamp it twice. The FOR UPDATE on the
         * sale serialises the second case, the FOR UPDATE on the series makes a
         * concurrent invoicer wait and then read the committed number, and the
         * duplicate-key retry is the last word if anything still slips past.
         */
        Database::beginTransaction();
        try {
            $sale = Database::fetch(
                'SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE',
                [$id, $tenantId]
            );
            if (!$sale || $sale['status'] !== 'confirmed') {
                Database::rollBack();
                if (!$sale) Response::error('Sales order not found', 404);
                Response::error('Confirm the order before invoicing it', 409);
            }

            // A per-tenant running number, separate series for tax and plain so a
            // tax-invoice book stays its own unbroken sequence.
            $prefix = $kind === 'tax' ? 'INV-' : 'BILL-';
            for ($try = 0; ; $try++) {
                $n = (int)(Database::fetch(
                    "SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(invoice_no, '-', -1) AS UNSIGNED)), 0) AS c
                       FROM mptv_sales
                      WHERE tenant_id = ? AND invoice_no IS NOT NULL AND invoice_no LIKE ?
                        FOR UPDATE",
                    [$tenantId, $prefix . '%']
                )['c'] ?? 0) + 1;
                $invoiceNo = $prefix . str_pad((string)$n, 4, '0', STR_PAD_LEFT);
                try {
                    Database::execute(
                        "UPDATE mptv_sales SET status = 'invoiced', invoice_kind = ?, invoice_no = ?, invoiced_at = NOW(),
                                updated_at = NOW() WHERE id = ? AND tenant_id = ?",
                        [$kind, $invoiceNo, $id, $tenantId]
                    );
                    break;
                } catch (\PDOException $e) {
                    $duplicate = $e->getCode() === '23000' && str_contains(strtolower($e->getMessage()), 'duplicate');
                    if (!$duplicate || $try >= 4) throw $e;
                }
            }
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), ($kind === 'tax' ? 'Tax invoice' : 'Invoice') . ' ' . $invoiceNo . ' raised');
    }

    /**
     * Close the order: invoiced -> closed.
     *
     * POST /admin/mptv-sales/{id}/close
     */
    public function close(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);
        if (!self::hasPipeline()) Response::error('Sales-order closing is not set up yet — run migration 173', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $sale = Database::fetch('SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$sale) Response::error('Sales order not found', 404);
        if ($sale['status'] !== 'invoiced') {
            Response::error('Only an invoiced order can be closed', 409);
        }

        Database::execute(
            "UPDATE mptv_sales SET status = 'closed', closed_at = NOW(), updated_at = NOW()
              WHERE id = ? AND tenant_id = ?",
            [$id, $tenantId]
        );

        Response::success($this->fetchOne($id, $tenantId), 'Sales order closed');
    }

    /**
     * Step a sales order back one stage.
     *
     * POST /admin/mptv-sales/{id}/revert
     *
     * ## Why this exists, and why it replaced Void
     *
     * The pipeline could only ever go forwards. The one way back was Void,
     * which cancels the order outright — so a desk that clicked "Confirm" a row
     * too early had to destroy the order and key it again. Void is the right
     * tool for "this sale should never have happened"; it is the wrong tool for
     * "I pressed the button too soon", and it was the only tool there was.
     *
     * Revert undoes exactly one step:
     *
     *   closed    -> invoiced   the order reopens; nothing else moved.
     *   invoiced  -> confirmed  the invoice number is released. Nothing has
     *                           been printed that a number could be stranded
     *                           on, because reverting is the statement that it
     *                           should not have been raised.
     *   confirmed -> draft      THE STOCK COMES BACK. This is the step that
     *                           touches other pages, and the reason the whole
     *                           endpoint is transactional.
     *
     * A draft has nowhere to go back to. Delete it instead — nothing has moved.
     *
     * ## What "confirmed -> draft" has to undo
     *
     * confirm() does three things, and all three are reversed here or the
     * revert is a lie told to three different screens:
     *
     *   1. Serialised units went to `issued`. They come back to `in_stock`, so
     *      Stock and Assets show them on the shelf again and another order can
     *      sell them.
     *   2. Catalogue lines drew stock through `stock_issues`. Those rows are
     *      deleted, exactly as void() deletes them — they exist only to
     *      represent this order's consumption, and keyed on `sale_id` so a
     *      revert can never eat somebody else's draw.
     *   3. The order value posted to the party's ledger as owed. It is reversed
     *      by an opposite entry rather than deleted: a ledger that forgets is a
     *      ledger nobody can audit. Re-confirming posts a fresh debit, and the
     *      pair before it nets to nothing.
     *
     * Money already taken blocks the whole thing. Reverting past a payment
     * would leave a credit sitting against an order that no longer owes
     * anything, and the party's balance would go negative by whatever they had
     * handed over. Remove the payments first — that is a deliberate act with
     * its own record.
     */
    public function revert(Request $request): void
    {
        if (!self::tableExists())  Response::error('Sales are not set up yet — run migration 147', 503);
        if (!self::hasPipeline())  Response::error('The sales-order pipeline is not set up yet — run migration 173', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $actor    = (int)($request->user['user_id'] ?? 0) ?: null;

        $sale = Database::fetch('SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$sale) Response::error('Sales order not found', 404);

        $status = (string)$sale['status'];
        if ($status === 'void')  Response::error('A voided order cannot be reverted', 409);
        if ($status === 'draft') Response::error('This order is already a draft — there is nothing to step back to', 409);

        $code = (string)$sale['sale_code'];

        // ── closed -> invoiced ───────────────────────────────────────────────
        if ($status === 'closed') {
            Database::execute(
                "UPDATE mptv_sales SET status = 'invoiced', closed_at = NULL, updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );
            Response::success($this->fetchOne($id, $tenantId), $code . ' reopened');
            return;
        }

        // ── invoiced -> confirmed ────────────────────────────────────────────
        if ($status === 'invoiced') {
            Database::execute(
                "UPDATE mptv_sales SET status = 'confirmed', invoice_no = NULL, invoice_kind = NULL,
                        invoiced_at = NULL, updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );
            Response::success($this->fetchOne($id, $tenantId), 'Invoice withdrawn — ' . $code . ' is back to confirmed');
            return;
        }

        // ── confirmed -> draft: the one that moves stock ─────────────────────
        //
        // Checked before anything changes. A revert that half-happened would
        // leave a unit nobody owns and a debt nobody owes — the same reason
        // void() checks everything up front.
        $paid = self::hasPayments()
            ? (float)(Database::fetch(
                'SELECT COALESCE(SUM(amount), 0) AS paid FROM mptv_sale_payments WHERE sale_id = ? AND tenant_id = ?',
                [$id, $tenantId]
            )['paid'] ?? 0)
            : 0.0;
        if (abs($paid) > 0.005) {
            Response::error(
                'Money has been taken against this order. Remove the payments before stepping it back to draft.',
                409
            );
        }

        $lines = Database::fetchAll(
            'SELECT unit_id FROM mptv_sale_items li WHERE li.sale_id = ? AND li.tenant_id = ? AND li.unit_id IS NOT NULL'
                . Mptv::activeSaleLine('li'),
            [$id, $tenantId]
        );

        Database::beginTransaction();
        try {
            // 1. The units go back on the shelf.
            //
            // Only the ones this order actually took: a unit already scrapped,
            // or issued again by a later order, is not this order's to hand
            // back, and quietly resetting it would create stock that does not
            // physically exist.
            $returned = 0;
            foreach ($lines as $li) {
                $returned += Database::execute(
                    "UPDATE machines SET status = 'in_stock', updated_at = NOW()
                      WHERE id = ? AND tenant_id = ? AND status = 'issued'",
                    [(int)$li['unit_id'], $tenantId]
                );
            }

            // 2. And the cable that was drawn off the shelf for it.
            if (self::hasIssueSaleLink()) {
                Database::execute(
                    'DELETE FROM stock_issues WHERE sale_id = ? AND tenant_id = ?',
                    [$id, $tenantId]
                );
            }

            // 3. And the debt. Reversed, not deleted — see the note above.
            $debt = self::postedDebt($tenantId, $id);
            if (abs($debt) > 0.005) {
                OperatorLedger::post($tenantId, self::partyKeys($sale), 'adjustment', -$debt, date('Y-m-d'), [
                    'reference'  => $code,
                    'sale_id'    => $id,
                    'notes'      => 'Order stepped back to draft — stock returned and the amount owed reversed',
                    'created_by' => $actor,
                ]);
            }

            Database::execute(
                // payment_mode back to the column default rather than NULL:
                // confirm() sets it to 'credit' because a confirmed order is
                // owed, and the column is NOT NULL, so a draft has to hold the
                // same 'cash' a freshly created one does.
                "UPDATE mptv_sales SET status = 'draft', payment_mode = 'cash', confirmed_at = NULL,
                        updated_at = NOW()
                  WHERE id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success(
            $this->fetchOne($id, $tenantId),
            $returned > 0
                ? $code . ' is back to draft — ' . $returned . ' unit' . ($returned === 1 ? '' : 's') . ' returned to stock'
                : $code . ' is back to draft'
        );
    }

    /**
     * Undo a sale.
     *
     * Everything is checked before anything changes: a void that half-happened
     * would leave a unit nobody owns and a debt nobody owes.
     */
    public function void(Request $request): void
    {
        if (!self::tableExists()) Response::error('Sales are not set up yet — run migration 147', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $sale = Database::fetch(
            'SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$sale) Response::error('Sale not found', 404);
        if ($sale['status'] === 'void') Response::error('This sale is already void', 409);

        $reason = trim((string)($body['void_reason'] ?? ''));
        if ($reason === '') Response::error('Say why this sale is being voided', 422);
        $actor = (int)($request->user['user_id'] ?? 0) ?: null;

        /*
         * A settlement posted from somewhere else still blocks the void — that
         * was the original rule and it is right: money the sale does not know
         * about would be stranded.
         *
         * What changed is that the sale's OWN payments are now settlements too
         * (migration 159). Left as it was, this check refused to void any sale
         * that took a rupee at the counter — including one keyed wrongly a
         * minute earlier, which is the case voiding exists for. So the sale's
         * own payment lines are excluded by id, and reversed below.
         */
        $ownLedgerIds = self::hasPayments()
            ? array_column(Database::fetchAll(
                'SELECT ledger_id FROM mptv_sale_payments
                  WHERE sale_id = ? AND tenant_id = ? AND ledger_id IS NOT NULL',
                [$id, $tenantId]
            ), 'ledger_id')
            : [];

        // Keyed on whichever party the sale is to — a customer sale's settlements
        // live under customer_id, an operator's under operator_id.
        $party    = self::partyKeys($sale);
        $partyCol = isset($party['customer_id']) ? 'customer_id' : 'operator_id';
        $foreignSql = "SELECT COUNT(*) AS c FROM mptv_operator_ledger
                        WHERE tenant_id = ? AND {$partyCol} = ? AND kind = ? AND reference = ?";
        $foreignParams = [$tenantId, (int)$party[$partyCol], 'settlement', $sale['sale_code']];
        if ($ownLedgerIds !== []) {
            $foreignSql .= ' AND id NOT IN (' . implode(',', array_map('intval', $ownLedgerIds)) . ')';
        }
        $settled = Database::fetch($foreignSql, $foreignParams);
        if ((int)($settled['c'] ?? 0) > 0) {
            Response::error('This sale has already been settled against — reverse the settlement first', 409);
        }

        Database::beginTransaction();
        try {
            Database::execute(
                'UPDATE mptv_sales SET status = ?, voided_at = NOW(), voided_by = ?, void_reason = ?
                  WHERE id = ? AND tenant_id = ?',
                ['void', $actor, $reason, $id, $tenantId]
            );

            // The units come back into stock — except a TEMPORARY placeholder,
            // which was never a real box. Voiding a draft that carried one frees
            // its serial (the placeholder is deleted), so the real box can be
            // received under that serial later; setting it in_stock instead
            // would turn a serial nobody has into sellable stock.
            //
            // Not a unit that came back after the sale (a released line,
            // migration 204): it may be in service, in Old stock or sold again
            // since, and none of that is this sale's to undo. Nor one that is in
            // service or scrapped — only a unit this sale actually has out.
            $units = Database::fetchAll(
                'SELECT m.id, m.status FROM mptv_sale_items li
                   JOIN machines m ON m.id = li.unit_id AND m.tenant_id = ?
                  WHERE li.sale_id = ? AND li.unit_id IS NOT NULL' . Mptv::activeSaleLine('li'),
                [$tenantId, $id]
            );
            foreach ($units as $u) {
                if ($u['status'] === 'on_order') {
                    Database::execute(
                        'DELETE FROM machines WHERE id = ? AND tenant_id = ? AND status = ?',
                        [(int)$u['id'], $tenantId, 'on_order']
                    );
                } elseif ($u['status'] === 'issued') {
                    Database::execute(
                        'UPDATE machines SET status = ?, updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                        ['in_stock', (int)$u['id'], $tenantId]
                    );
                }
            }

            // So does the cable. The issue rows exist only to represent this
            // sale's consumption, so they go rather than being reversed — the
            // same call the ticket-material release makes for a row it created
            // itself. Keyed on sale_id so a void can never eat somebody else's
            // draw.
            if (self::hasIssueSaleLink()) {
                Database::execute(
                    'DELETE FROM stock_issues WHERE sale_id = ? AND tenant_id = ?',
                    [$id, $tenantId]
                );
            }

            // And so does the debt. The original line is left in place and
            // reversed by an opposite one, rather than deleted: a ledger that
            // forgets is a ledger nobody can audit.
            $debt = self::postedDebt($tenantId, $id);
            if (abs($debt) > 0.005) {
                OperatorLedger::post($tenantId, self::partyKeys($sale), 'adjustment', -$debt, date('Y-m-d'), [
                    'reference'  => $sale['sale_code'],
                    'sale_id'    => $id,
                    'notes'      => 'Sale voided: ' . $reason,
                    'created_by' => $actor,
                ]);
            }

            /*
             * And the payments taken against it.
             *
             * Reversing only the debit would leave the credits standing, and
             * the operator's balance would end up NEGATIVE by whatever they had
             * paid — the system would say MP TV owes money to somebody whose
             * sale was cancelled. Each own settlement gets its own opposite
             * entry, so the pair nets to nothing and both remain on the record.
             */
            if (self::hasPayments()) {
                $ownPayments = Database::fetchAll(
                    'SELECT id, amount, method, ledger_id FROM mptv_sale_payments
                      WHERE sale_id = ? AND tenant_id = ?',
                    [$id, $tenantId]
                );
                foreach ($ownPayments as $pm) {
                    if ($pm['ledger_id'] === null) continue;
                    // The settlement was negative; its reversal is positive.
                    OperatorLedger::post($tenantId, self::partyKeys($sale), 'adjustment', abs((float)$pm['amount']), date('Y-m-d'), [
                        'reference'  => $sale['sale_code'],
                        'sale_id'    => $id,
                        'notes'      => 'Sale voided — ' . $pm['method'] . ' payment of '
                                      . number_format((float)$pm['amount'], 2) . ' reversed',
                        'created_by' => $actor,
                    ]);
                }
            }

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), 'Sale voided');
    }


    // ── Payments ────────────────────────────────────────────────────────────

    /**
     * Take a payment against an existing sale.
     *
     * POST /admin/mptv-sales/{id}/payments
     */
    public function addPayment(Request $request): void
    {
        if (!self::tableExists())  Response::error('Sales are not set up yet — run migration 147', 503);
        if (!self::hasPayments())  Response::error('Sale payments are not set up yet — run migration 159', 503);

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $sale     = $this->saleRow($id, $tenantId);
        if ($sale['status'] === 'void')  Response::error('This sale is void — nothing is owed on it', 409);
        if ($sale['status'] === 'draft') Response::error('Confirm the order before recording a payment against it', 409);

        $total = $this->totalOf($id);
        $paid  = $this->paidOf($id);
        $due   = round($total - $paid, 2);
        if ($due <= 0.005) Response::error('This sale is already paid in full', 409);

        // One payment, validated against what is actually left — the same
        // routine the create path uses, so "more than the sale" is refused with
        // the same words wherever it is typed.
        $rows = $this->validatePayments(
            [$request->body()],
            $due,
            date('Y-m-d'),
            'This payment'
        );
        $payment = $rows[0];
        $actor   = (int)($request->user['user_id'] ?? 0) ?: null;

        Database::beginTransaction();
        try {
            $this->insertPayment(
                $tenantId, $id, self::partyKeys($sale), (string)$sale['sale_code'],
                $payment, $actor, true
            );
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), 'Payment recorded', 201);
    }

    /**
     * Undo a payment that was keyed wrongly.
     *
     * DELETE /admin/mptv-sales/{id}/payments/{paymentId}
     *
     * The payment row goes; its ledger line does NOT. It is reversed by an
     * opposite entry, the same way a voided sale is, because a ledger that
     * forgets is a ledger nobody can audit — and because the operator's balance
     * has to move back either way.
     */
    public function removePayment(Request $request): void
    {
        if (!self::tableExists())  Response::error('Sales are not set up yet — run migration 147', 503);
        if (!self::hasPayments())  Response::error('Sale payments are not set up yet — run migration 159', 503);

        $id        = (int)$request->param('id');
        $paymentId = (int)$request->param('paymentId');
        $tenantId  = Database::tenantId();
        $sale      = $this->saleRow($id, $tenantId);

        $payment = Database::fetch(
            'SELECT * FROM mptv_sale_payments WHERE id = ? AND sale_id = ? AND tenant_id = ? LIMIT 1',
            [$paymentId, $id, $tenantId]
        );
        if (!$payment) Response::error('Payment not found on this sale', 404);

        $actor = (int)($request->user['user_id'] ?? 0) ?: null;

        Database::beginTransaction();
        try {
            if ($payment['ledger_id'] !== null) {
                // The settlement was negative, so its reversal is positive:
                // the operator owes it again.
                OperatorLedger::post($tenantId, self::partyKeys($sale), 'adjustment', abs((float)$payment['amount']), date('Y-m-d'), [
                    'reference'  => (string)$sale['sale_code'],
                    'sale_id'    => $id,
                    'notes'      => 'Payment of ' . number_format((float)$payment['amount'], 2)
                                  . ' by ' . $payment['method'] . ' removed',
                    'created_by' => $actor,
                ]);
            }
            Database::execute(
                'DELETE FROM mptv_sale_payments WHERE id = ? AND sale_id = ? AND tenant_id = ?',
                [$paymentId, $id, $tenantId]
            );
            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), 'Payment removed');
    }

    /** The payments taken against one sale, oldest first. */
    private function paymentRows(int $saleId): array
    {
        if (!self::hasPayments()) return [];

        $rows = Database::fetchAll(
            'SELECT * FROM mptv_sale_payments WHERE sale_id = ? ORDER BY paid_on ASC, id ASC',
            [$saleId]
        );

        return array_map(static fn (array $r): array => [
            'id'         => (int)$r['id'],
            'sale_id'    => (int)$r['sale_id'],
            'paid_on'    => $r['paid_on'],
            'amount'     => (float)$r['amount'],
            'method'     => $r['method'],
            'reference'  => (string)($r['reference'] ?? ''),
            'notes'      => $r['notes'],
            'created_at' => $r['created_at'],
        ], $rows);
    }

    /**
     * Write one payment, and the ledger credit that goes with it.
     *
     * `$owesAnything` decides whether a ledger line is written at all. A sale
     * settled in full at the counter never posted a debit, so posting a credit
     * against it would drive the operator's balance NEGATIVE — the system would
     * report MP TV owing money to somebody who had just paid them.
     */
    private function insertPayment(
        int $tenantId,
        int $saleId,
        array $party,
        string $saleCode,
        array $payment,
        ?int $actor,
        bool $owesAnything
    ): void {
        $ledgerId = null;
        if ($owesAnything) {
            // Negative: money in reduces what they owe. See migration 148.
            $ledgerId = OperatorLedger::post($tenantId, $party, 'settlement', -1 * (float)$payment['amount'], (string)$payment['paid_on'], [
                'reference'  => $saleCode,
                'sale_id'    => $saleId,
                'notes'      => trim($payment['method'] . ' ' . $payment['reference']),
                'created_by' => $actor,
            ]);
        }

        Database::insert('mptv_sale_payments', [
            'tenant_id'  => $tenantId,
            'sale_id'    => $saleId,
            'paid_on'    => $payment['paid_on'],
            'amount'     => $payment['amount'],
            'method'     => $payment['method'],
            'reference'  => $payment['reference'],
            'ledger_id'  => $ledgerId,
            'notes'      => $payment['notes'],
            'created_by' => $actor,
        ]);
    }

    /**
     * The payments on a create, or the single payment on an add.
     *
     * @param float  $ceiling the most that may be paid — the sale total on a
     *               create, what is still outstanding on an add
     * @return array<int,array{amount:float,method:string,reference:string,paid_on:string,notes:string}>
     */
    private function validatePayments(mixed $raw, float $ceiling, string $fallbackDate, string $subject = 'The payments'): array
    {
        if ($raw === null || $raw === '') return [];
        if (!is_array($raw)) Response::error('Payments must be a list', 422);

        $out = [];
        $sum = 0.0;
        foreach (array_values($raw) as $i => $line) {
            if (!is_array($line)) Response::error('Payment ' . ($i + 1) . ' is not readable', 422);

            $amount = round((float)($line['amount'] ?? 0), 2);
            // Skip a blank row rather than 422ing on it: the form keeps an
            // empty line at the bottom, and refusing to save because of it
            // would be the form arguing with itself.
            if ($amount === 0.0 && trim((string)($line['reference'] ?? '')) === '') continue;
            if ($amount <= 0) Response::error('Payment ' . ($i + 1) . ' must be more than zero', 422);

            $method = trim((string)($line['method'] ?? ''));
            if ($method === '') Response::error('Payment ' . ($i + 1) . ' needs a method — cash, UPI, cheque…', 422);
            if (mb_strlen($method) > 30) Response::error('That payment method name is too long', 422);

            $paidOn = trim((string)($line['paid_on'] ?? ''));
            if ($paidOn === '') $paidOn = $fallbackDate;
            if (!$this->isDate($paidOn)) Response::error('Payment ' . ($i + 1) . ' needs a real date in YYYY-MM-DD form', 422);

            $reference = trim((string)($line['reference'] ?? ''));
            if (mb_strlen($reference) > 80) Response::error('That payment reference is too long', 422);

            $sum += $amount;
            $out[] = [
                'amount'    => $amount,
                'method'    => $method,
                'reference' => $reference,
                'paid_on'   => $paidOn,
                'notes'     => trim((string)($line['notes'] ?? '')),
            ];
        }

        // The half-paisa tolerance is for the arithmetic, not for generosity:
        // a total built from DECIMAL(12,3) quantities can land a hair off the
        // sum of the notes actually handed over.
        if ($sum - $ceiling > 0.005) {
            Response::error(
                $subject . ($subject === 'This payment' ? ' comes to ' : ' come to ') . number_format($sum, 2)
                    . ', which is more than the ' . number_format($ceiling, 2) . ' outstanding',
                422
            );
        }

        return $out;
    }

    /**
     * What confirming this order would actually do — worked out before a single
     * row is written, so a short order is refused whole.
     *
     * Two shapes come back, one per line:
     *
     *   units      the boxes to mark issued. `replaces` is null when the line
     *              already named a unit, and the line's id when the line named
     *              a serialised ITEM and is about to become one row per box.
     *   catalogue  a measured product to draw off the shelf as it always was.
     *
     * @return array<int,array<string,mixed>>
     */
    private function planConfirmation(
        array $lines,
        int $tenantId,
        int $saleId,
        array $reusableUnitIds = [],
        bool $excludeCurrentIssues = false
    ): array
    {
        $plan = [];
        $reusable = array_fill_keys(array_map('intval', $reusableUnitIds), true);
        /*
         * What this order has already spoken for.
         *
         * Seeded with every unit the order names OUTRIGHT before anything is
         * allocated, not as the plan walks the lines: an order can name box
         * AST-0012 on line three and ask for "any two modems" on line one, and
         * allocating line one first would hand it the very box line three
         * names — one unit, charged twice.
         */
        $taken  = [];
        foreach ($lines as $lineIndex => $li) {
            if ($li['unit_id'] !== null) $taken[(int)$li['unit_id']] = true;
        }
        $wanted = [];

        foreach ($lines as $li) {
            $unitId    = $li['unit_id']    !== null ? (int)$li['unit_id']    : null;
            $productId = $li['product_id'] !== null ? (int)$li['product_id'] : null;
            $qty       = (float)$li['quantity'];
            $price     = (float)$li['unit_price'];

            if ($unitId !== null) {
                $unit = Database::fetch(
                    'SELECT id, machine_id, status FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$unitId, $tenantId]
                );
                if (!$unit) Response::error('A unit on this order no longer exists', 409);
                $reusingThisOrder = $unit['status'] === 'issued' && isset($reusable[$unitId]);
                if ($unit['status'] === 'scrapped' || ($unit['status'] === 'issued' && !$reusingThisOrder)) {
                    Response::error($unit['machine_id'] . ' is already ' . $unit['status']
                        . ' and can no longer be sold on this order', 409);
                }
                // A temporary (on_order) placeholder cannot be delivered — the
                // box does not physically exist yet. The order can be raised and
                // sit in draft, but confirming it means goods leaving, and there
                // are none. Receive the real box and put it on the order first.
                if ($unit['status'] === 'on_order') {
                    Response::error($unit['machine_id'] . ' is a temporary serial — receive the real box '
                        . 'and add it to this order before confirming', 409);
                }
                $taken[$unitId] = true;
                $plan[] = [
                    'kind' => 'units', 'replaces' => null, 'units' => [$unitId],
                    'unit_price' => $price, 'gst_rate' => $li['gst_rate'] ?? null,
                    'source_index' => $li['_source_index'] ?? $lineIndex,
                ];
                continue;
            }

            $product = Database::fetch(
                'SELECT id, name, unit, is_serialised FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$productId, $tenantId]
            );
            if (!$product) Response::error('An item on this order is no longer in the catalogue', 409);

            // ── a serialised item, ordered by the count ──────────────────────
            if (!empty($product['is_serialised'])) {
                $need = (int)round($qty);
                if (abs($qty - $need) > 1e-9 || $need < 1) {
                    Response::error(
                        $product['name'] . ' is tracked by serial, so it is sold in whole units — '
                            . self::trimZeros($qty) . ' is not one',
                        422
                    );
                }
                $free = $this->freeUnitsFor((string)$product['name'], $tenantId, $saleId, array_keys($taken), $need);
                if (count($free) < $need) {
                    Response::error(
                        $product['name'] . ': ' . count($free) . ' on the shelf, ' . $need . ' on this order. '
                            . 'Receive the rest before confirming it.',
                        409
                    );
                }
                foreach ($free as $unitId) $taken[$unitId] = true;
                $plan[] = [
                    'kind' => 'units', 'replaces' => (int)$li['id'], 'units' => $free,
                    'unit_price' => $price, 'gst_rate' => $li['gst_rate'] ?? null,
                    'source_index' => $li['_source_index'] ?? $lineIndex,
                ];
                continue;
            }

            // ── measured stock: cable, connectors, splitters ─────────────────
            //
            // Summed per product before it is checked: two lines of thirty
            // metres each are sixty metres, and checking them one at a time
            // would pass both against a shelf holding forty.
            $wanted[$productId] = ($wanted[$productId] ?? 0) + $qty;
            $plan[] = [
                'kind' => 'catalogue', 'product_id' => $productId, 'quantity' => $qty,
                'unit_price' => $price, 'gst_rate' => $li['gst_rate'] ?? null,
                'source_index' => $li['_source_index'] ?? $lineIndex,
            ];
        }

        if (self::hasIssueSaleLink()) {
            foreach ($wanted as $productId => $quantity) {
                $available = $this->onHandFor($tenantId, (int)$productId, $excludeCurrentIssues ? $saleId : 0);
                if ($quantity > $available + 1e-9) {
                    $p = Database::fetch(
                        'SELECT name, unit FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                        [(int)$productId, $tenantId]
                    );
                    Response::error(
                        ($p['name'] ?? 'That item') . ': only ' . self::trimZeros($available)
                            . ' ' . ($p['unit'] ?? 'units') . ' on hand, and this order needs '
                            . self::trimZeros($quantity) . '. Receive the rest before confirming it.',
                        409
                    );
                }
            }
        }

        return $plan;
    }

    /**
     * Units of a serialised item that can still go out — oldest first, so stock
     * leaves in the order it arrived.
     *
     * A unit belongs to an item by its `item_type` matching the product's name,
     * which is the join the Items page and AdminProductsController::serialisedCounts
     * already read it by. Excluded: anything spoken for by another order that
     * has not been voided, and anything this same plan has already claimed.
     *
     * @param  array<int,int> $skip units already promised earlier in this plan
     * @return array<int,int> machines.id
     */
    private function freeUnitsFor(string $name, int $tenantId, int $saleId, array $skip, int $need): array
    {
        $sql = "SELECT m.id FROM machines m
                 WHERE m.tenant_id = ? AND m.inventory_class = 'stock' AND m.status = 'in_stock'
                   AND LOWER(TRIM(m.item_type)) = LOWER(TRIM(?))
                   AND NOT EXISTS (
                         SELECT 1 FROM mptv_sale_items li
                           JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = m.tenant_id
                          WHERE li.unit_id = m.id AND s.status <> 'void' AND s.id <> ?" . Mptv::activeSaleLine('li') . ")";
        $params = [$tenantId, $name, $saleId];
        if ($skip !== []) {
            $sql .= ' AND m.id NOT IN (' . implode(',', array_map('intval', $skip)) . ')';
        }
        // Interpolated, not bound: the connection runs with emulated prepares
        // off and MariaDB rejects a placeholder in LIMIT. The cast is the guard.
        $sql .= ' ORDER BY m.id ASC LIMIT ' . (int)$need;

        return array_map(static fn (array $r): int => (int)$r['id'], Database::fetchAll($sql, $params));
    }

    /**
     * The order that has already claimed this unit, if any — 'SAL-0007 (draft)'.
     *
     * Null when the unit is free. Swallowed on a schema without the sales
     * tables: nothing can have claimed a unit there.
     */
    private function claimOn(int $unitId, int $tenantId, int $ignoreSaleId = 0): ?string
    {
        try {
            $ignore = $ignoreSaleId > 0 ? ' AND s.id <> ?' : '';
            $params = [$tenantId, $unitId];
            if ($ignoreSaleId > 0) $params[] = $ignoreSaleId;
            $row = Database::fetch(
                "SELECT s.sale_code, s.status FROM mptv_sale_items li
                   JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = ?
                  WHERE li.unit_id = ? AND s.status <> 'void'" . Mptv::activeSaleLine('li') . $ignore . "
                  ORDER BY s.id DESC LIMIT 1",
                $params
            );
            return $row ? $row['sale_code'] . ' (' . $row['status'] . ')' : null;
        } catch (\Throwable $e) {
            error_log('[MptvSale] claim probe failed: ' . $e->getMessage());
            return null;
        }
    }

    private function saleHasUnit(int $saleId, int $unitId, int $tenantId): bool
    {
        return (bool)Database::fetch(
            'SELECT li.id FROM mptv_sale_items li
              JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = li.tenant_id
             WHERE li.sale_id = ? AND li.unit_id = ? AND li.tenant_id = ? LIMIT 1',
            [$saleId, $unitId, $tenantId]
        );
    }

    private function unitHasReplacementHistory(int $unitId, int $tenantId): bool
    {
        try {
            return (bool)Database::fetch(
                'SELECT id FROM mptv_box_replacements
                  WHERE tenant_id = ? AND (old_unit_id = ? OR new_unit_id = ?) LIMIT 1',
                [$tenantId, $unitId, $unitId]
            );
        } catch (Throwable $e) {
            // A schema before box replacements cannot have replacement history.
            return false;
        }
    }

    /**
     * Create the on_order placeholder unit behind a temporary serial.
     *
     * Mirrors how a stock unit is created at manual entry, with two
     * differences that are the whole point: status is `on_order` (it has NOT
     * arrived, so it counts toward no stock figure and is not sellable), and no
     * inwarded_at is stamped. It carries the product's identity so the item and
     * stock pages group it with its siblings and show it as awaiting arrival.
     *
     * Called inside the sale's transaction, so a failure rolls the sale back
     * with it. Returns the new machines.id for the sale line to point at.
     */
    private function createTemporaryUnit(int $tenantId, int $productId, string $serial): int
    {
        $product = Database::fetch(
            'SELECT * FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );
        if (!$product) Response::error('The item for a temporary serial is no longer in the catalogue', 409);

        $fields = [
            'tenant_id'       => $tenantId,
            'make'            => '',
            'serial_no'       => $serial,
            'model'           => '',
            'category'        => trim((string)($product['category'] ?? '')) ?: null,
            'customer_id'     => null,
            'hub_id'          => null,
            'location_name'   => '',
            'inventory_class' => 'stock',
            // The legacy storage key the sales and item-detail joins read by.
            'item_type'       => (string)$product['name'],
            // Not arrived. Excluded from stock quantity and the sellable pool
            // exactly as a purchased-but-unreceived unit is.
            'status'          => 'on_order',
            'notes'           => 'Temporary serial — placed on a sales order before the box was in stock',
        ];
        // The descriptor columns exist only behind migration 146; include them
        // when they are there, so this works on an older schema too.
        if (self::hasMachineUnitColumns()) {
            $fields += [
                'name'       => (string)$product['name'],
                'unit'       => (string)($product['unit'] ?? ''),
                'unit_price' => $product['unit_price'] ?? 0,
                'hsn_code'   => (string)($product['hsn_code'] ?? ''),
                'gst_rate'   => $product['gst_rate'] ?? null,
            ];
        }

        [$id] = Mptv::insertWithCode('machines', 'machine_id', Mptv::inventoryCodePrefix('stock'), $tenantId, $fields);
        return (int)$id;
    }

    /** Whether machines carries the migration-146 descriptor columns. */
    private static function hasMachineUnitColumns(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['machines', 'unit_price']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] machine unit-columns probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * Take a catalogue line off the shelf.
     *
     * Writes the same row shape a ticket-material approval writes: issued and
     * consumed in one act, closed on creation, nothing outstanding. On-hand is
     * `stock_qty − consumed − still out` and this moves the middle term, so no
     * query anywhere needs to learn that a sale exists.
     */
    private function consumeForSale(
        int $tenantId,
        int $saleId,
        string $saleCode,
        array $item,
        ?int $actor,
        string $soldOn
    ): void {
        if (!self::hasIssueSaleLink()) return;

        $productId = (int)$item['product_id'];
        $quantity  = (float)$item['quantity'];

        // The shelf was checked in validateItems, before the transaction
        // opened — deliberately, so a short sale is refused outright instead of
        // being written and rolled back.
        $product = Database::fetch(
            'SELECT name, unit FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$productId, $tenantId]
        );

        $now = date('Y-m-d H:i:s');
        Database::insert('stock_issues', [
            'tenant_id'    => $tenantId,
            'product_id'   => $productId,
            // The person who recorded the sale, not a technician — nobody is
            // holding this, it went straight out of the door. The row is closed
            // on creation so it never appears in "what is out with staff".
            'employee_id'  => $actor ?? 0,
            'ticket_id'    => null,
            'qty_issued'   => $quantity,
            'qty_returned' => 0,
            'qty_consumed' => $quantity,
            'uom'          => (string)($product['unit'] ?? 'Piece') ?: 'Piece',
            'issued_at'    => $soldOn . ' ' . substr($now, 11),
            'closed_at'    => $now,
            'sale_id'      => $saleId,
            'notes'        => 'Sold on ' . $saleCode,
        ]);
    }

    /**
     * What is actually on the shelf for one product.
     *
     * The same arithmetic AdminInventoryDashboardController and the ticket
     * materials use, deliberately: `stock_qty` is everything ever received and
     * would overstate the shelf by everything in a van plus everything ever
     * used.
     */
    private function onHandFor(int $tenantId, int $productId, int $excludeSaleId = 0): float
    {
        return Mptv::onHand($tenantId, $productId, $excludeSaleId);
    }

    /** Whether migration 160 has run. Probed once per request. */
    private static function hasTaxFields(): bool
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
            error_log('[MptvSale] tax fields probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** Whether migration 159 gave `stock_issues` its `sale_id`. Probed once. */
    private static function hasIssueSaleLink(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['stock_issues', 'sale_id']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] stock_issues.sale_id probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /** One sale row, or a 404. */
    private function saleRow(int $id, int $tenantId): array
    {
        $sale = Database::fetch(
            'SELECT * FROM mptv_sales WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$sale) Response::error('Sale not found', 404);
        return $sale;
    }

    private function totalOf(int $saleId): float
    {
        $row = Database::fetch(
            'SELECT COALESCE(SUM(quantity * unit_price), 0) AS t FROM mptv_sale_items WHERE sale_id = ?',
            [$saleId]
        );
        $gross = round((float)($row['t'] ?? 0), 2);
        if (!self::hasCommercialFields()) return $gross;
        $sale = Database::fetch('SELECT discount_amount FROM mptv_sales WHERE id = ? LIMIT 1', [$saleId]);
        return round(max(0, $gross - (float)($sale['discount_amount'] ?? 0)), 2);
    }

    private function paidOf(int $saleId): float
    {
        if (!self::hasPayments()) return 0.0;
        $row = Database::fetch(
            'SELECT COALESCE(SUM(amount), 0) AS t FROM mptv_sale_payments WHERE sale_id = ?',
            [$saleId]
        );
        return round((float)($row['t'] ?? 0), 2);
    }

    /**
     * Every line must name exactly one thing: a serialised unit or a catalogue
     * product, never both and never neither.
     */
    private function validateItems(mixed $raw, int $tenantId, int $editingSaleId = 0): array
    {
        if (!is_array($raw) || $raw === []) Response::error('A sale needs at least one line', 422);

        $out  = [];
        $seen = [];
        foreach ($raw as $i => $line) {
            if (!is_array($line)) Response::error('Line ' . ($i + 1) . ' is not readable', 422);

            $unitId    = isset($line['unit_id'])    ? (int)$line['unit_id']    : 0;
            $productId = isset($line['product_id']) ? (int)$line['product_id'] : 0;
            $tempSerial = trim((string)($line['temp_serial'] ?? ''));
            $sourceGst = null;

            /*
             * A TEMPORARY line: a serialised item we do not physically hold,
             * ordered anyway against a typed serial. It names a product and a
             * serial but no unit — store() turns it into an on_order placeholder
             * unit. Validated here so a bad one is refused before anything is
             * written.
             */
            if ($tempSerial !== '') {
                if ($unitId > 0) {
                    Response::error('Line ' . ($i + 1) . ' has both a unit and a temporary serial — it can only be one', 422);
                }
                if ($productId <= 0) {
                    Response::error('Line ' . ($i + 1) . ': a temporary serial needs the item it is for', 422);
                }
                $product = Database::fetch(
                    'SELECT id, name, is_serialised, gst_rate FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$productId, $tenantId]
                );
                if (!$product) Response::error('Line ' . ($i + 1) . ': that item does not exist', 404);
                if (empty($product['is_serialised'])) {
                    Response::error('Line ' . ($i + 1) . ': ' . $product['name']
                        . ' is not serial-tracked, so it cannot take a temporary serial — order it by quantity', 422);
                }
                $key = mb_strtolower($tempSerial);
                if (isset($seen['s' . $key])) {
                    Response::error('The same serial appears twice on this sale', 422);
                }
                $seen['s' . $key] = true;
                // A serial already on record is a real unit — pick it as stock
                // rather than inventing a placeholder that collides with it.
                $exists = Database::fetch(
                    'SELECT machine_id FROM machines WHERE tenant_id = ? AND LOWER(serial_no) = ? LIMIT 1',
                    [$tenantId, $key]
                );
                if ($exists) {
                    Response::error('Serial ' . $tempSerial . ' already exists as '
                        . $exists['machine_id'] . ' — add it as a stock box instead', 409);
                }

                $price = (float)($line['unit_price'] ?? 0);
                if ($price < 0 || !is_finite($price)) {
                    Response::error('Line ' . ($i + 1) . ' has an impossible price', 422);
                }
                $out[] = [
                    'unit_id'     => null,
                    'product_id'  => $productId,
                    'temp_serial' => $tempSerial,
                    'quantity'    => 1.0,
                    'unit_price'  => round($price, 2),
                    'gst_rate'    => $this->validatedGstRate($line['gst_rate'] ?? $product['gst_rate'] ?? null, $i + 1),
                ];
                continue;
            }

            if ($unitId > 0 && $productId > 0) {
                Response::error('Line ' . ($i + 1) . ' names both a unit and a catalogue item — it can only be one', 422);
            }
            if ($unitId <= 0 && $productId <= 0) {
                Response::error('Line ' . ($i + 1) . ' does not say what was sold', 422);
            }

            if ($unitId > 0) {
                if (isset($seen[$unitId])) {
                    Response::error('The same unit appears twice on this sale', 422);
                }
                $seen[$unitId] = true;

                $unit = Database::fetch(
                    'SELECT id, machine_id, status, gst_rate FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$unitId, $tenantId]
                );
                if (!$unit) Response::error('Line ' . ($i + 1) . ': that unit does not exist', 404);
                $sourceGst = $unit['gst_rate'] ?? null;
                // 'issued' means it is already with somebody. Selling it again
                // would put one serial in two operators' hands.
                $isThisConfirmedUnit = $editingSaleId > 0
                    && $unit['status'] === 'issued'
                    && $this->saleHasUnit($editingSaleId, $unitId, $tenantId);
                if ($unit['status'] === 'scrapped' || ($unit['status'] === 'issued' && !$isThisConfirmedUnit)) {
                    Response::error(
                        $unit['machine_id'] . ' is already ' . $unit['status'] . ' and cannot be sold',
                        409
                    );
                }
                // And a unit still in stock can already be promised: it stays
                // in_stock while it sits on somebody else's draft order, so
                // status alone let the same box be ordered twice and only
                // failed at the second confirm.
                if ($claim = $this->claimOn($unitId, $tenantId, $editingSaleId)) {
                    Response::error(
                        $unit['machine_id'] . ' is already on ' . $claim . ' — void that order to free it',
                        409
                    );
                }
            } else {
                $product = Database::fetch(
                    'SELECT id, gst_rate FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$productId, $tenantId]
                );
                if (!$product) Response::error('Line ' . ($i + 1) . ': that item does not exist', 404);
                $sourceGst = $product['gst_rate'] ?? null;
            }

            // A serialised unit is one thing; only a catalogue line has a count.
            $qty = $unitId > 0 ? 1.0 : (float)($line['quantity'] ?? 0);
            if ($qty <= 0) Response::error('Line ' . ($i + 1) . ' needs a quantity above zero', 422);

            $price = (float)($line['unit_price'] ?? 0);
            if ($price < 0 || !is_finite($price)) {
                Response::error('Line ' . ($i + 1) . ' has an impossible price', 422);
            }

            $out[] = [
                'unit_id'     => $unitId > 0 ? $unitId : null,
                'product_id'  => $productId > 0 ? $productId : null,
                'temp_serial' => null,
                'quantity'    => round($qty, 3),
                'unit_price'  => round($price, 2),
                'gst_rate'    => $this->validatedGstRate($line['gst_rate'] ?? $sourceGst, $i + 1),
            ];
        }

        /*
         * The shelf is NOT checked here.
         *
         * It used to be, and that made an order for something out of stock
         * impossible to write down. But an order is a promise, not a delivery:
         * the operator asks for sixty metres, the desk raises the order, and
         * the cable is bought against it. Refusing the order was refusing the
         * ordinary way round — the purchase happens BECAUSE of the order.
         *
         * So a draft may be short, and confirm() — the moment the goods
         * actually leave — is where the shelf has to answer for itself. That
         * is also the only place the check is worth anything: stock moves
         * between raising an order and filling it, so a shelf that was deep
         * enough at order time proves nothing at confirm time.
         */
        return $out;
    }

    /** 40.000 → "40", 12.500 → "12.5". Figures people can read back. */
    private static function trimZeros(float $n): string
    {
        return rtrim(rtrim(number_format($n, 3, '.', ''), '0'), '.') ?: '0';
    }

    private function validatedGstRate(mixed $raw, int $lineNumber): ?float
    {
        if ($raw === null || $raw === '') return null;
        if (!is_numeric($raw)) Response::error("Line {$lineNumber} GST must be a number", 422);
        $rate = round((float)$raw, 2);
        if (!is_finite($rate) || $rate < 0 || $rate > 100) {
            Response::error("Line {$lineNumber} GST must be between 0 and 100", 422);
        }
        return $rate;
    }

    private function validatedDiscount(mixed $raw, float $gross): float
    {
        if ($raw === null || $raw === '') return 0.0;
        if (!is_numeric($raw)) Response::error('Discount must be a number', 422);
        $discount = round((float)$raw, 2);
        if (!is_finite($discount) || $discount < 0) Response::error('Discount cannot be negative', 422);
        if ($discount - $gross > 0.005) {
            Response::error('Discount cannot be more than the gross order value', 422);
        }
        return $discount;
    }

    /** Permanent internal bill numbers follow the already unique document code. */
    private static function billNumberFromCode(string $prefix, string $code): string
    {
        $number = (int)substr($code, (int)strrpos($code, '-') + 1);
        return $prefix . '-' . str_pad((string)$number, 4, '0', STR_PAD_LEFT);
    }

    private function isDate(string $v): bool
    {
        $d = DateTime::createFromFormat('Y-m-d', $v);
        // createFromFormat rolls 2024-02-31 forward into March, so the
        // round-trip comparison is the actual check.
        return $d !== false && $d->format('Y-m-d') === $v;
    }

    private function format(array $row): array
    {
        $total = (float)($row['total_amount'] ?? 0);
        // Before migration 159 there are no payment rows and the only thing the
        // old data can say is the shorthand it was recorded with: 'cash' meant
        // settled in full. Reporting 0 paid for those would show every
        // historical cash sale as an unpaid debt somebody would go and chase.
        $paid = round(array_key_exists('paid_amount', $row)
            ? (float)$row['paid_amount']
            : (($row['payment_mode'] ?? '') === 'cash' ? $total : 0.0), 2);
        $status = (string)($row['status'] ?? '');
        $isVoid  = $status === 'void';
        // A draft owes nothing — stock has not moved and the ledger has no debit
        // yet, so the money side is dormant until the order is confirmed. A void
        // sale also owes nothing: its debt was reversed when it was voided.
        // `paid_amount` still reports what was actually taken, because that money
        // existed and a refund is its own event.
        $isDraft = $status === 'draft';
        $paid = $isDraft ? 0.0 : $paid;
        $due  = ($isVoid || $isDraft) ? 0.0 : round($total - $paid, 2);

        return [
            'id'            => (int)$row['id'],
            'sale_code'     => $row['sale_code'],
            'bill_number'   => $row['bill_number'] ?? self::billNumberFromCode('SB', (string)$row['sale_code']),
            'operator_id'   => $row['operator_id'] !== null ? (int)$row['operator_id'] : null,
            'operator_name' => $row['operator_name'] ?? null,
            'operator_code' => $row['operator_code'] ?? null,
            // The TCCL ID — the operator's quoted number, distinct from our
            // internal OPR-xxxx operator_code. Null on the list read.
            'operator_tccl' => $row['operator_tccl'] ?? null,
            // Only on the detail read — the list has no use for them and the
            // invoice cannot be printed without them.
            'operator_phone'   => $row['operator_phone'] ?? null,
            'operator_address' => $row['operator_address'] ?? null,
            'operator_gstin'   => (string)($row['operator_gstin'] ?? ''),
            // The customer as a party (migration 174), and a party_* view that
            // resolves to whichever one the sale is to — what the list badge, the
            // detail header and the invoice all read, so none of them has to know
            // which kind it is. A customer has no GSTIN.
            'customer_id'   => isset($row['customer_id']) && $row['customer_id'] !== null ? (int)$row['customer_id'] : null,
            'customer_name' => $row['customer_name'] ?? null,
            'customer_code' => $row['customer_code'] ?? null,
            'party_type'    => (isset($row['customer_id']) && $row['customer_id'] !== null) ? 'customer' : 'operator',
            'party_name'    => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? ($row['customer_name'] ?? null) : ($row['operator_name'] ?? null),
            'party_code'    => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? (($row['customer_manual_code'] ?? '') !== '' ? $row['customer_manual_code'] : ($row['customer_code'] ?? null)) : ($row['operator_code'] ?? null),
            // The TCCL ID for an operator sale; a customer has none, so its own
            // code stands in and the label follows suit on the page.
            'party_tccl'    => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? (($row['customer_manual_code'] ?? '') !== '' ? $row['customer_manual_code'] : ($row['customer_code'] ?? null)) : ($row['operator_tccl'] ?? null),
            'party_phone'   => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? ($row['customer_phone'] ?? null) : ($row['operator_phone'] ?? null),
            'party_address' => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? ($row['customer_address'] ?? null) : ($row['operator_address'] ?? null),
            'party_gstin'   => (isset($row['customer_id']) && $row['customer_id'] !== null)
                                 ? '' : (string)($row['operator_gstin'] ?? ''),
            // Where the buyer is. Present on the list read; a customer sale
            // has no operator and so no hub, which is why all three are
            // nullable rather than defaulted to an empty string that would
            // read as "no area" instead of "not applicable".
            'operator_area' => $row['operator_area'] ?? null,
            'hub_name'      => $row['hub_name'] ?? null,
            'hub_district'  => $row['hub_district'] ?? null,
            'sold_on'       => $row['sold_on'],
            'payment_mode'  => $row['payment_mode'],
            'status'        => $status,
            // The sales-order pipeline (migration 173). Null on old rows.
            'invoice_kind'  => $row['invoice_kind'] ?? null,
            'invoice_no'    => $row['invoice_no'] ?? null,
            'confirmed_at'  => $row['confirmed_at'] ?? null,
            'invoiced_at'   => $row['invoiced_at'] ?? null,
            'closed_at'     => $row['closed_at'] ?? null,
            'gross_amount'  => (float)($row['gross_amount'] ?? $row['total_amount'] ?? 0),
            'discount_amount' => (float)($row['discount_amount'] ?? 0),
            'gst_amount'    => (float)($row['gst_amount'] ?? 0),
            'total_amount'  => (float)($row['total_amount'] ?? 0),
            'paid_amount'   => $paid,
            'amount_due'    => $due,
            // The word the page puts on a badge. Derived, never stored: a
            // stored status is one more thing that can disagree with the
            // arithmetic beside it.
            'payment_status' => $isVoid ? 'void'
                : ($isDraft ? 'draft'
                : ($due <= 0.005 ? 'paid' : ($paid > 0.005 ? 'part' : 'unpaid'))),
            'payments'      => $row['payments'] ?? [],
            'notes'         => $row['notes'],
            // NULL = this sale prints the default terms from Settings (207).
            'terms'         => $row['terms'] ?? null,
            'voided_at'     => $row['voided_at'] ?? null,
            'void_reason'   => $row['void_reason'] ?? null,
            'created_at'    => $row['created_at'],
            'items'         => $row['items'] ?? [],
        ];
    }

    /** Whether migration 147 has run. Probed once per request. */
    public static function tableExists(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_sales']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[MptvSale] table probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }
}
