<?php
declare(strict_types=1);

/**
 * Vendors — who the business buys from, and what is still owed to them. Migration 156.
 *
 * GET    /admin/mptv-vendors               — the master list, with rollups
 * POST   /admin/mptv-vendors               — add one (the inline "+" on a purchase)
 * GET    /admin/mptv-vendors/{id}          — one vendor, its purchases and its ledger
 * PUT    /admin/mptv-vendors/{id}          — edit
 * DELETE /admin/mptv-vendors/{id}          — only while nothing points at it
 * POST   /admin/mptv-vendors/{id}/entries  — record a payment, or an adjustment
 *
 * ## The sign convention is the whole design
 *
 * Copied deliberately from `mptv_operator_ledger` (migration 148), which is how
 * this codebase already answers "what is outstanding with this party":
 *
 *     amount > 0   the business owes the vendor more   (a purchase was billed)
 *     amount < 0   the business owes the vendor less   (a payment went out)
 *
 * so `SUM(amount)` IS the balance. **Nothing may take ABS() of it** — that turns
 * money we owe into money we are owed, which is the one arithmetic error in a
 * ledger nobody notices until it is a year old.
 *
 * The balance is NEVER stored. It is summed from the lines on every read, so a
 * corrected line corrects the balance and the two cannot drift apart.
 *
 * ## "Credit remaining"
 *
 * `credit_limit` is what the vendor extends to the business. Remaining credit is the
 * limit minus what is currently outstanding. A limit of 0 means *not set*, not
 * a limit of zero, so remaining is reported as null there rather than as a
 * misleading negative number.
 */
class AdminMptvVendorController
{
    private const SORTABLE = [
        'name'      => 'v.name',
        'code'      => 'v.vendor_code',
        'city'      => 'v.city',
        'status'    => 'v.status',
        'purchases' => 'purchase_total',
        'balance'   => 'balance',
        'created'   => 'v.created_at',
    ];

    /** Payment methods a ledger row may carry. Kept loose — the list is a dropdown. */
    private const KINDS = ['purchase', 'payment', 'adjustment'];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();

        /*
         * The two rollups are correlated subqueries rather than JOINs.
         *
         * A vendor with 9 purchases and 4 ledger lines joined both ways gives 36
         * rows, and SUM() over that counts every purchase four times. Subqueries
         * keep one row per vendor and each figure counted once. ListQuery takes
         * the row count off the FROM alone, so it never evaluates them.
         */
        $columns = "v.*,
                    (SELECT COALESCE(SUM(l.amount), 0) FROM mptv_vendor_ledger l
                      WHERE l.vendor_id = v.id AND l.tenant_id = v.tenant_id) AS balance,
                    (SELECT COALESCE(SUM(l.amount), 0) FROM mptv_vendor_ledger l
                      WHERE l.vendor_id = v.id AND l.tenant_id = v.tenant_id
                        AND l.kind = 'purchase') AS purchase_total,
                    (SELECT COUNT(*) FROM purchase_requests pr
                      WHERE pr.vendor_id = v.id AND pr.tenant_id = v.tenant_id) AS purchase_count,
                    (SELECT MAX(pr.request_date) FROM purchase_requests pr
                      WHERE pr.vendor_id = v.id AND pr.tenant_id = v.tenant_id) AS last_purchase_on";

        $sql    = ' FROM mptv_vendors v WHERE v.tenant_id = ?';
        $params = [$tenantId];

        if ($q = $request->query('search')) {
            $sql .= ' AND (v.name LIKE ? OR v.vendor_code LIKE ? OR v.phone LIKE ? OR v.gstin LIKE ?)';
            $like = '%' . $q . '%';
            $params[] = $like; $params[] = $like; $params[] = $like; $params[] = $like;
        }
        if ($s = $request->query('status')) {
            $sql .= ' AND v.status = ?';
            $params[] = (string)$s;
        }

        [$rows, $pagination] = ListQuery::run(
            $request, $columns, $sql, $params, self::SORTABLE, 'code', 'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT v.*,
                    (SELECT MAX(pr.request_date) FROM purchase_requests pr
                      WHERE pr.vendor_id = v.id AND pr.tenant_id = v.tenant_id) AS last_purchase_on
               FROM mptv_vendors v
              WHERE v.id = ? AND v.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Vendor not found', 404);

        $data = $this->format($row);

        // Rollups the list computes per row; recomputed here so the detail page
        // is one request rather than a list read plus a filter.
        $totals = Database::fetch(
            "SELECT COALESCE(SUM(amount), 0) AS balance,
                    COALESCE(SUM(CASE WHEN kind = 'purchase' THEN amount ELSE 0 END), 0) AS purchase_total,
                    COALESCE(SUM(CASE WHEN kind = 'payment'  THEN -amount ELSE 0 END), 0) AS paid_total
               FROM mptv_vendor_ledger WHERE vendor_id = ? AND tenant_id = ?",
            [$id, $tenantId]
        ) ?: [];
        $data['balance']        = (float)($totals['balance'] ?? 0);
        $data['purchase_total'] = (float)($totals['purchase_total'] ?? 0);
        $data['paid_total']     = (float)($totals['paid_total'] ?? 0);
        $data['credit_remaining'] = $this->creditRemaining(
            (float)$row['credit_limit'],
            $data['balance']
        );

        // Each purchase with what it is worth AND what has already been paid
        // against it, so the payment form can offer it and cap an allocation at
        // what is still outstanding.
        $data['purchases'] = array_map(static function (array $r): array {
            $total = (float)($r['total'] ?? 0);
            $paid  = (float)($r['paid']  ?? 0);
            return [
                'id'           => (int)$r['id'],
                'pr_number'    => $r['pr_number'],
                'request_date' => $r['request_date'],
                'status'       => $r['status'],
                'bill_no'      => $r['bill_no'],
                'total'        => round($total, 2),
                'paid'         => round($paid, 2),
                'outstanding'  => round(max(0.0, $total - $paid), 2),
            ];
        }, Database::fetchAll(
            "SELECT pr.id, pr.pr_number, pr.request_date, pr.status, pr.bill_no,
                    (SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0)
                       FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS total,
                    (SELECT COALESCE(SUM(-l.amount), 0) FROM mptv_vendor_ledger l
                      WHERE l.purchase_request_id = pr.id AND l.tenant_id = pr.tenant_id
                        AND l.kind = 'payment') AS paid
               FROM purchase_requests pr
              WHERE pr.vendor_id = ? AND pr.tenant_id = ?
              ORDER BY pr.request_date DESC, pr.id DESC",
            [$id, $tenantId]
        ));

        /*
         * Oldest first, with a running balance computed here rather than in the
         * page: the browser would have to re-derive it on every render and would
         * disagree with the total the moment a row was filtered out.
         */
        $lines   = Database::fetchAll(
            'SELECT * FROM mptv_vendor_ledger
              WHERE vendor_id = ? AND tenant_id = ?
              ORDER BY entry_date ASC, id ASC',
            [$id, $tenantId]
        );
        $running = 0.0;
        $data['ledger'] = array_map(static function (array $r) use (&$running): array {
            $running += (float)$r['amount'];
            return [
                'id'                  => (int)$r['id'],
                'entry_date'          => $r['entry_date'],
                'kind'                => $r['kind'],
                'amount'              => (float)$r['amount'],
                'payment_method'      => $r['payment_method'],
                'reference'           => $r['reference'],
                'purchase_request_id' => $r['purchase_request_id'] !== null ? (int)$r['purchase_request_id'] : null,
                'notes'               => $r['notes'],
                'balance_after'       => round($running, 2),
                'created_at'          => $r['created_at'],
            ];
        }, $lines);

        Response::success($data);
    }

    public function store(Request $request): void
    {
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $name = trim((string)($body['name'] ?? ''));
        if ($name === '') Response::error('Vendor name is required', 422);

        // Case-insensitive, because the whole reason this table exists is that
        // "Sun Cables" and "SUN CABLES" were two suppliers in a free-text column.
        $dup = Database::fetch(
            'SELECT vendor_code, name FROM mptv_vendors
              WHERE tenant_id = ? AND LOWER(name) = LOWER(?) LIMIT 1',
            [$tenantId, $name]
        );
        if ($dup) {
            Response::error($dup['name'] . ' is already on the vendor list (' . $dup['vendor_code'] . ')', 409);
        }

        [$id] = Mptv::insertWithCode('mptv_vendors', 'vendor_code', 'VEN', $tenantId, array_merge(
            ['tenant_id' => $tenantId, 'name' => $name],
            $this->fields($body, true)
        ));

        $row = Database::fetch('SELECT * FROM mptv_vendors WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($row), 'Vendor added', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $vendor = Database::fetch(
            'SELECT id FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$vendor) Response::error('Vendor not found', 404);

        $updates = $this->fields($body, false);

        if (isset($body['name'])) {
            $name = trim((string)$body['name']);
            if ($name === '') Response::error('Vendor name cannot be empty', 422);
            $dup = Database::fetch(
                'SELECT vendor_code, name FROM mptv_vendors
                  WHERE tenant_id = ? AND LOWER(name) = LOWER(?) AND id <> ? LIMIT 1',
                [$tenantId, $name, $id]
            );
            if ($dup) {
                Response::error($dup['name'] . ' is already on the vendor list (' . $dup['vendor_code'] . ')', 409);
            }
            $updates['name'] = $name;
        }

        if ($updates) {
            Database::update('mptv_vendors', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        $row = Database::fetch('SELECT * FROM mptv_vendors WHERE id = ? LIMIT 1', [$id]);
        Response::success($this->format($row), 'Vendor updated');
    }

    /**
     * Delete, but only while nothing points at it.
     *
     * A vendor with purchases against it is the label on those bills; deleting
     * it would leave them attributed to nobody. The refusal names what is in the
     * way and offers the reversible option, the same way the operator delete does.
     */
    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $vendor = Database::fetch(
            'SELECT id, name, status FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$vendor) Response::error('Vendor not found', 404);

        $blockers = [];
        $purchases = Database::count(
            'SELECT COUNT(*) AS cnt FROM purchase_requests WHERE vendor_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );
        if ($purchases > 0) $blockers[] = $purchases . ' purchase' . ($purchases === 1 ? '' : 's');

        $entries = Database::count(
            'SELECT COUNT(*) AS cnt FROM mptv_vendor_ledger WHERE vendor_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        );
        if ($entries > 0) $blockers[] = $entries . ' ledger entr' . ($entries === 1 ? 'y' : 'ies');

        if ($blockers) {
            Response::error(
                implode(' and ', $blockers) . ' reference this vendor, so deleting it would strand them. '
                . ($vendor['status'] === 'inactive'
                    ? 'It is already inactive, which is how a vendor is retired.'
                    : 'Set it to inactive instead — it then leaves the dropdowns and its history stays readable.'),
                409
            );
        }

        Database::execute('DELETE FROM mptv_vendors WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Vendor deleted');
    }

    /**
     * Post a payment against a vendor, or correct the balance by hand.
     *
     * A payment REDUCES what is owed whichever sign was typed — somebody
     * entering "5000 paid" means the balance goes down by 5000, and asking a
     * desk to type a minus sign is how a ledger gets a payment that increases
     * the debt. An adjustment keeps the sign it was given, because that is the
     * whole point of an adjustment, and it must say why.
     */
    public function storeEntry(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $vendor = Database::fetch(
            'SELECT id FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$vendor) Response::error('Vendor not found', 404);

        $kind = (string)($body['kind'] ?? 'payment');
        if (!in_array($kind, ['payment', 'adjustment'], true)) {
            Response::error('Only a payment or an adjustment can be posted by hand', 422);
        }

        // Paying is the accounts' work, wherever the button stands.
        if (!Vv::may($request, 'supplier_payments', 'edit')) Response::error('Your role cannot pay suppliers', 403);

        $raw = $body['amount'] ?? 0;
        if (!is_numeric($raw)) Response::error('Amount must be a number', 422);
        $amount = (float)$raw;
        if (!is_finite($amount) || $amount == 0.0) Response::error('Amount cannot be zero', 422);
        if (abs($amount) > 9_999_999_999.99) Response::error('Amount is beyond the supported limit', 422);

        $notes  = trim((string)($body['notes'] ?? ''));
        $method = trim((string)($body['payment_method'] ?? ''));

        if ($kind === 'payment') {
            $amount = -abs($amount);
            if ($method === '') Response::error('Say how the payment was made', 422);
        } else {
            if ($notes === '') Response::error('An adjustment has to say why', 422);
            // A method on an adjustment would read as money having moved.
            $method = '';
        }

        $date = trim((string)($body['entry_date'] ?? ''));
        if ($date === '') $date = date('Y-m-d');
        if (!strtotime($date)) Response::error('Entry date is not a valid date', 422);
        $entryDate = date('Y-m-d', strtotime($date));
        $reference = mb_substr(trim((string)($body['reference'] ?? '')), 0, 60);
        $createdBy = (int)($request->user['user_id'] ?? 0) ?: null;
        $account = null;
        if ($kind === 'payment') { $account = !empty($body['account_id']) ? Money::readAccount($body) : Money::accountForWords($method); Money::enough($body, $account, abs($amount)); }

        // A payment can be split across the purchases it settles. Each portion is
        // one ledger row carrying its purchase_request_id, which is the exact link
        // the PR reads its "paid" from (paid_total = SUM(-amount) of the ledger
        // payments pointing at it). No portion may exceed what that purchase still
        // owes. This is what connects a vendor payment to the purchase order.
        $allocations = $body['allocations'] ?? null;
        if ($kind === 'payment' && is_array($allocations) && $allocations !== []) {
            $prepared = [];
            $seen     = [];
            $total    = 0.0;
            foreach ($allocations as $idx => $a) {
                $label = 'Allocation ' . ($idx + 1);
                if (!is_array($a)) Response::error($label . ' is not valid', 422);
                $prId = (int)($a['purchase_request_id'] ?? 0);
                $amt  = round((float)($a['amount'] ?? 0), 2);
                if ($prId <= 0) Response::error($label . ': choose a purchase order', 422);
                if (isset($seen[$prId])) {
                    Response::error('The same purchase appears twice — put it on one line', 422);
                }
                $seen[$prId] = true;
                if ($amt <= 0) Response::error($label . ': the amount must be greater than zero', 422);

                $pr = Database::fetch(
                    'SELECT id, pr_number, vendor_id FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$prId, $tenantId]
                );
                if (!$pr) Response::error($label . ': purchase order not found', 404);
                if ((int)($pr['vendor_id'] ?? 0) !== $id) {
                    Response::error($label . ': that purchase order belongs to a different vendor', 422);
                }
                $prNo = (string)($pr['pr_number'] ?? ('#' . $prId));

                // Grand total = taxable + the three GST amounts, the same figure
                // the vendor's own purchase list totals a bill at.
                $grand = (float)(Database::fetch(
                    'SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) AS t
                       FROM purchase_request_items i
                      WHERE i.purchase_request_id = ? AND i.tenant_id = ?',
                    [$prId, $tenantId]
                )['t'] ?? 0);
                $paid = (float)(Database::fetch(
                    "SELECT COALESCE(SUM(-amount), 0) AS p FROM mptv_vendor_ledger
                      WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'payment'",
                    [$prId, $tenantId]
                )['p'] ?? 0);
                $outstanding = round($grand - $paid, 2);
                if ($amt - $outstanding > 0.005) {
                    Response::error(
                        $prNo . ': only ' . number_format(max(0.0, $outstanding), 2)
                        . ' is outstanding, so ' . number_format($amt, 2) . ' cannot be paid against it',
                        422
                    );
                }

                $prepared[] = ['pr_id' => $prId, 'amount' => $amt, 'label' => $prNo];
                $total     += $amt;
            }

            if ($total > abs($amount) + 0.004) Response::error('The orders come to more than the payment', 422, ['amount' => 'The orders come to more than the payment']);

            Database::beginTransaction();
            try {
                foreach ($prepared as $row) {
                    VendorLedger::pay($request, $id, $row['amount'], $entryDate, [
                        'payment_method'      => mb_substr($method, 0, 30),
                        'reference'           => $reference,
                        'purchase_request_id' => $row['pr_id'],
                        'notes'               => $notes !== '' ? $notes : ('Payment against ' . $row['label']),
                        'created_by'          => $createdBy,
                    ], $account);
                }
                // What is more than the chosen orders is an advance: it is paid too, so the book shows what really left.
                $rest = round(abs($amount) - $total, 2);
                if ($rest > 0.004) VendorLedger::pay($request, $id, $rest, $entryDate, ['payment_method' => mb_substr($method, 0, 30), 'reference' => $reference, 'notes' => $notes !== '' ? $notes : 'Advance', 'created_by' => $createdBy], $account);
                Database::commit();
            } catch (\Throwable $e) {
                Database::rollBack();
                error_log('[MptvVendor] payment allocation failed: ' . $e->getMessage());
                Response::error('Failed to record the payment', 500);
            }

            Response::success(
                null,
                'Payment of ' . number_format($total, 2) . ' recorded across '
                . count($prepared) . (count($prepared) === 1 ? ' purchase order' : ' purchase orders'),
                201
            );
            return;
        }

        // No allocation: a general payment or an adjustment, unconnected to a
        // specific purchase — kept for corrections and opening balances.
        $links = [
            'payment_method' => mb_substr($method, 0, 30),
            'reference'      => $reference,
            'notes'          => $notes !== '' ? $notes : null,
            'created_by'     => $createdBy,
        ];
        if ($kind === 'payment') VendorLedger::pay($request, $id, round(abs($amount), 2), $entryDate, $links, $account);
        else VendorLedger::post($tenantId, $id, $kind, round($amount, 2), $entryDate, $links);

        Response::success(null, $kind === 'payment' ? 'Payment recorded' : 'Adjustment recorded', 201);
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * The editable columns off a request body.
     *
     * On create every field is taken (a missing one is an empty column); on
     * update only what the request carries, so a partial save never blanks a
     * field the form did not show.
     */
    private function fields(array $body, bool $requireAll): array
    {
        $out  = [];
        $take = static fn (string $key): bool => $requireAll || array_key_exists($key, $body);

        foreach ([
            'contact_person' => 120, 'phone' => 20, 'city' => 80, 'district' => 80,
            'state' => 80, 'pincode' => 10, 'payment_terms' => 60,
        ] as $field => $max) {
            if ($take($field)) $out[$field] = mb_substr(trim((string)($body[$field] ?? '')), 0, $max);
        }

        // A vendor's number is optional, but one that is given has to dial.
        if (isset($out['phone'])) $out['phone'] = Phone::optional($out['phone']);

        if ($take('address')) $out['address'] = trim((string)($body['address'] ?? ''));
        if ($take('notes'))   $out['notes']   = trim((string)($body['notes'] ?? ''));

        if ($take('email')) {
            $email = strtolower(trim((string)($body['email'] ?? '')));
            if ($email !== '' && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                Response::error('Email is not valid', 422);
            }
            $out['email'] = $email !== '' ? $email : null;
        }

        if ($take('gstin')) {
            // Uppercased and checked only when present: a small supplier without
            // one is normal, and refusing the vendor over it would push the desk
            // back to typing a name into a box.
            $gstin = strtoupper(trim((string)($body['gstin'] ?? '')));
            if ($gstin !== '' && !preg_match('/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/', $gstin)) {
                Response::error('GSTIN must look like 33ABCDE1234F1Z5', 422);
            }
            $out['gstin'] = $gstin;
        }

        if ($take('credit_limit')) {
            $raw = $body['credit_limit'] ?? 0;
            if ($raw === '' || $raw === null) $raw = 0;
            if (!is_numeric($raw)) Response::error('Credit limit must be a number', 422);
            $limit = (float)$raw;
            if ($limit < 0) Response::error('Credit limit cannot be negative', 422);
            if ($limit > 9_999_999_999.99) Response::error('Credit limit is beyond the supported limit', 422);
            $out['credit_limit'] = round($limit, 2);
        }

        if ($take('status')) {
            $status = (string)($body['status'] ?? 'active');
            $out['status'] = in_array($status, ['active', 'inactive'], true) ? $status : 'active';
        }

        return $out;
    }

    /** Limit minus what is outstanding. Null when no limit has been set. */
    private function creditRemaining(float $limit, float $balance): ?float
    {
        if ($limit <= 0) return null;
        return round($limit - $balance, 2);
    }

    private function format(array $row): array
    {
        $balance = isset($row['balance']) ? (float)$row['balance'] : 0.0;
        $limit   = (float)($row['credit_limit'] ?? 0);

        return [
            'id'             => (int)$row['id'],
            'vendor_code'    => $row['vendor_code'],
            'name'           => $row['name'],
            'contact_person' => $row['contact_person'] ?? '',
            'phone'          => $row['phone'] ?? '',
            'email'          => $row['email'],
            'gstin'          => $row['gstin'] ?? '',
            'address'        => $row['address'],
            'city'           => $row['city'] ?? '',
            'district'       => $row['district'] ?? '',
            'state'          => $row['state'] ?? '',
            'pincode'        => $row['pincode'] ?? '',
            'payment_terms'  => $row['payment_terms'] ?? '',
            'credit_limit'   => $limit,
            'status'         => $row['status'],
            'notes'          => $row['notes'],
            // Present only on the list read, which computes them; the detail
            // read overwrites them with its own totals.
            'balance'          => $balance,
            'purchase_total'   => isset($row['purchase_total']) ? (float)$row['purchase_total'] : 0.0,
            'purchase_count'   => isset($row['purchase_count']) ? (int)$row['purchase_count'] : 0,
            'last_purchase_on' => $row['last_purchase_on'] ?? null,
            'credit_remaining' => $this->creditRemaining($limit, $balance),
            'created_at'     => $row['created_at'],
            'updated_at'     => $row['updated_at'] ?? null,
        ];
    }
}
