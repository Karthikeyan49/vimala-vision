<?php
declare(strict_types=1);

/**
 * What operators owe MP TV, and the box swaps that put it there — migration 148.
 *
 * GET  /admin/operator-dues?party=operator — one row per operator with a balance
 * GET  /admin/operator-dues?party=customer — the same, for direct customers
 * GET  /admin/operator-dues/{id}           — one operator's ledger, oldest first
 * POST /admin/operator-dues/{id}/entries   — settle, or adjust
 * GET  /admin/box-replacements             — the swap register
 * POST /admin/box-replacements             — record a swap or a cash payout
 *
 * THE SIGN CONVENTION IS THE WHOLE DESIGN, and every query here obeys it:
 *
 *     amount > 0   the operator owes MP TV more
 *     amount < 0   the operator owes MP TV less
 *
 * so SUM(amount) is the outstanding balance, positive when they owe us and
 * negative when we owe them. Nothing may take ABS() of it: that turns money we
 * owe into money we are owed, which is the one arithmetic error in a ledger
 * that nobody notices until it is a year old.
 *
 * The balance is NEVER stored. It is summed from the lines on every read, so a
 * corrected line corrects the balance and the two cannot drift apart.
 */
class AdminOperatorDuesController
{
    private const SORTABLE = [
        'operator' => 'o.name',
        // Aliased in the SELECT so one sort key covers both parties.
        'code'     => 'party_code',
        'balance'  => 'balance',
        'last'     => 'last_entry',
    ];

    /**
     * One row per party who has ever had a ledger line.
     *
     * `party` picks which side: `operator` (the default, and everything this
     * endpoint used to do) or `customer`. Migration 174 gave the ledger a
     * `customer_id` so a sale to a direct customer could post to their account
     * the same way an operator sale does — but nothing ever read it back, so
     * those balances existed in the table and on no screen. A customer who owed
     * money simply did not appear anywhere.
     *
     * One endpoint rather than two: the two sides differ only in which table
     * the ledger joins and which code column names the row. Everything after
     * that — the grouping, the HAVING, the sign convention, the shape of the
     * response — is identical, and duplicating it would be two places for the
     * balance arithmetic to drift.
     */
    public function index(Request $request): void
    {
        if (!self::tableExists()) {
            Response::paginated([], [
                'page' => 1, 'per_page' => 25, 'total' => 0,
                'total_pages' => 0, 'sort' => 'balance', 'dir' => 'desc',
            ]);
        }

        $tenantId = Database::tenantId();

        $party = $request->query('party') === 'customer' ? 'customer' : 'operator';

        if ($party === 'customer') {
            $sql = ' FROM customers o
                     JOIN mptv_operator_ledger l ON l.customer_id = o.id AND l.tenant_id = o.tenant_id
                    WHERE o.tenant_id = ?';
        } else {
            $sql = ' FROM operators o
                     JOIN mptv_operator_ledger l ON l.operator_id = o.id AND l.tenant_id = o.tenant_id
                    WHERE o.tenant_id = ?';
        }
        $params = [$tenantId];

        // A customer is found by its own code column; an operator has two.
        if ($q = $request->query('search')) {
            $like = '%' . $q . '%';
            if ($party === 'customer') {
                $sql .= ' AND (o.name LIKE ? OR o.customer_code LIKE ?)';
                $params[] = $like; $params[] = $like;
            } else {
                $sql .= ' AND (o.name LIKE ? OR o.operator_code LIKE ? OR o.code LIKE ?)';
                $params[] = $like; $params[] = $like; $params[] = $like;
            }
        }

        // Passed as ListQuery's own $groupBy rather than glued onto the WHERE:
        // it takes the row count by wrapping the grouped query, and a GROUP BY
        // hidden inside $fromWhere would make that count the ungrouped rows —
        // reporting one operator with nine ledger lines as nine operators.
        // Operators are named by their TCCL ID on every screen, not the internal
        // OPR-xxxx; fall back to the OPR code only when a TCCL was never captured.
        $codeCol = $party === 'customer' ? 'o.customer_code' : "COALESCE(NULLIF(o.code, ''), o.operator_code)";
        $groupBy = 'GROUP BY o.id, o.name, ' . $codeCol . ', o.phone, o.area';

        // "Only those who still owe something" is a filter on the sum, so it
        // has to be a HAVING and it belongs with the grouping. Balances that
        // have settled back to zero drop out.
        if ($request->query('outstanding') === '1') {
            $groupBy .= ' HAVING COALESCE(SUM(l.amount), 0) <> 0';
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            'o.id, o.name, ' . $codeCol . ' AS party_code, o.phone, o.area,
             COALESCE(SUM(l.amount), 0) AS balance,
             MAX(l.entry_date) AS last_entry,
             COUNT(l.id) AS entry_count',
            $sql,
            $params,
            self::SORTABLE,
            'balance',
            'desc',
            $groupBy
        );

        // The response, which was missing: ListQuery::run RETURNS its rows, it
        // does not send them, so this endpoint answered with an empty body.
        // `balance` is cast to float rather than left as MySQL's decimal
        // string, because the page decides "we owe them" from its SIGN and a
        // string compares wrong.
        Response::paginated(array_map(static fn(array $r): array => [
            'id'            => (int)$r['id'],
            'name'          => $r['name'],
            // Kept as `operator_code` whichever side this is: the column is
            // "the code that names this row", and renaming it per party would
            // make the list component need to know which tab it is on.
            'operator_code' => $r['party_code'],
            'phone'         => $r['phone'],
            'area'          => $r['area'],
            'balance'       => round((float)$r['balance'], 2),
            'last_entry'    => $r['last_entry'],
            'entry_count'   => (int)$r['entry_count'],
        ], $rows), $pagination);
    }

    /** Which side of the book a request is asking about. Operator by default. */
    private static function partyOf(Request $request): string
    {
        return $request->query('party') === 'customer' && self::hasCustomerParty()
            ? 'customer' : 'operator';
    }

    /** Whether migration 174 gave the ledger a customer side. */
    private static function hasCustomerParty(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['mptv_operator_ledger', 'customer_id']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[OperatorDues] customer-party probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }

    /**
     * One party's ledger, oldest first, with a running balance.
     *
     * `party=customer` reads the customer side, exactly as index() does. That
     * matters more than it looks: the list has had a Customers tab since
     * migration 174, and every row on it linked here with a CUSTOMER id, which
     * this read as an operator id. A customer whose id happened to match an
     * operator's opened that operator's ledger under the customer's name —
     * wrong, and silently so.
     */
    public function show(Request $request): void
    {
        if (!self::tableExists()) Response::error('The operator ledger is not set up yet — run migration 148', 503);

        $partyId  = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $party    = self::partyOf($request);

        if ($party === 'customer') {
            $operator = Database::fetch(
                'SELECT id, name, COALESCE(NULLIF(code, \'\'), customer_code) AS code, COALESCE(NULLIF(code, \'\'), customer_code) AS operator_code, phone, area FROM customers
                  WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$partyId, $tenantId]
            );
            if (!$operator) Response::error('Customer not found', 404);
        } else {
            $operator = Database::fetch(
                // `code` is the TCCL ID — the client's own operator number, and
                // the one a person quotes. `operator_code` is our internal
                // OPR-xxxx. The dues cards want the first, and only had the
                // second to show.
                'SELECT id, name, code, operator_code, phone, area FROM operators
                  WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$partyId, $tenantId]
            );
            if (!$operator) Response::error('Operator not found', 404);
        }

        $keyCol = $party === 'customer' ? 'l.customer_id' : 'l.operator_id';
        $rows = Database::fetchAll(
            'SELECT l.*, s.sale_code
               FROM mptv_operator_ledger l
               LEFT JOIN mptv_sales s ON s.id = l.sale_id
              WHERE l.tenant_id = ? AND ' . $keyCol . ' = ?
              ORDER BY l.entry_date ASC, l.id ASC',
            [$tenantId, $partyId]
        );

        // Oldest first so the running balance reads down the page the way a
        // passbook does. The closing figure is the last one, which is also
        // SUM(amount) — the two agree by construction, not by being kept in step.
        $running = 0.0;
        $entries = [];
        foreach ($rows as $r) {
            $running += (float)$r['amount'];
            $entries[] = [
                'id'             => (int)$r['id'],
                'entry_date'     => $r['entry_date'],
                'kind'           => $r['kind'],
                'amount'         => (float)$r['amount'],
                'balance_after'  => round($running, 2),
                'reference'      => $r['reference'],
                'sale_id'        => $r['sale_id'] !== null ? (int)$r['sale_id'] : null,
                'sale_code'      => $r['sale_code'] ?? null,
                'replacement_id' => $r['replacement_id'] !== null ? (int)$r['replacement_id'] : null,
                'notes'          => $r['notes'],
                'created_at'     => $r['created_at'],
            ];
        }

        Response::success([
            // Still called `operator` whichever side this is, for the same
            // reason index() still calls the code column `operator_code`: the
            // page renders one shape, and a key that changed name per party
            // would make it ask which tab it came from before it could read a name.
            'operator' => [
                'id'            => (int)$operator['id'],
                'name'          => $operator['name'],
                // The TCCL ID — the number the desk quotes. Kept beside the
                // internal operator_code rather than replacing it, so a reader
                // that still wants OPR-xxxx has it.
                'code'          => $operator['code'] ?? '',
                'operator_code' => $operator['operator_code'],
                'phone'         => $operator['phone'],
                'area'          => $operator['area'],
            ],
            'party'   => $party,
            'balance' => round($running, 2),
            'entries' => $entries,
        ]);
    }

    /**
     * Post a settlement or a manual adjustment.
     *
     * Sales and cash-in-lieu lines are NOT created here — they are written by
     * whatever actually happened, so that every one of those has a sale or a
     * replacement behind it. What is left is somebody paying, and somebody
     * correcting a mistake.
     */
    public function storeEntry(Request $request): void
    {
        if (!self::tableExists()) Response::error('The operator ledger is not set up yet — run migration 148', 503);

        $partyId  = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();
        $party    = self::partyOf($request);

        $table = $party === 'customer' ? 'customers' : 'operators';
        $who   = Database::fetch(
            'SELECT id, name FROM ' . $table . ' WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$partyId, $tenantId]
        );
        if (!$who) Response::error($party === 'customer' ? 'Customer not found' : 'Operator not found', 404);

        $kind = (string)($body['kind'] ?? 'settlement');
        if (!in_array($kind, ['settlement', 'adjustment'], true)) {
            Response::error('Only a settlement or an adjustment can be posted by hand', 422);
        }

        $raw = $body['amount'] ?? 0;
        if (!is_numeric($raw)) Response::error('Amount must be numeric', 422);
        $amount = (float)$raw;
        if (!is_finite($amount) || $amount == 0.0) Response::error('Amount cannot be zero', 422);
        if (abs($amount) > 9_999_999_999.99) Response::error('Amount is beyond the supported limit', 422);

        if ($kind === 'settlement') {
            // A settlement reduces what is owed, whichever sign was typed. The
            // person entering it is thinking "they paid ₹1,200", not "post
            // minus twelve hundred", and making them think in signs is how
            // ledgers acquire entries that are backwards.
            $amount = -abs($amount);
        }

        $date = trim((string)($body['entry_date'] ?? ''));
        if ($date === '') $date = date('Y-m-d');
        $d = DateTime::createFromFormat('Y-m-d', $date);
        if (!$d || $d->format('Y-m-d') !== $date) {
            Response::error('Date must be a real date in YYYY-MM-DD form', 422);
        }

        $notes = trim((string)($body['notes'] ?? ''));
        if ($kind === 'adjustment' && $notes === '') {
            // An adjustment with no reason is an unexplained movement of money.
            Response::error('An adjustment needs a note saying why', 422);
        }

        // Exactly one side is keyed, matching the sale rows this settles
        // against — see AdminMptvSaleController::partyKeys().
        $keys = ['operator_id' => $party === 'customer' ? null : $partyId]
              + ($party === 'customer' ? ['customer_id' => $partyId] : []);
        OperatorLedger::post($tenantId, $keys, $kind, round($amount, 2), $date, [
            'reference'  => trim((string)($body['reference'] ?? '')),
            'notes'      => $notes,
            'created_by' => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);

        $this->show($request);
    }

    // ── Box replacements ────────────────────────────────────────────────────

    public function replacements(Request $request): void
    {
        if (!self::tableExists()) {
            Response::paginated([], [
                'page' => 1, 'per_page' => 25, 'total' => 0,
                'total_pages' => 0, 'sort' => 'replaced_on', 'dir' => 'desc',
            ]);
        }

        $tenantId = Database::tenantId();
        $sql = ' FROM mptv_box_replacements r
                 LEFT JOIN operators o ON o.id = r.operator_id AND o.tenant_id = r.tenant_id
                 LEFT JOIN machines oldm ON oldm.id = r.old_unit_id
                 LEFT JOIN machines newm ON newm.id = r.new_unit_id
                WHERE r.tenant_id = ?';
        $params = [$tenantId];

        if ($op = $request->query('operator_id')) { $sql .= ' AND r.operator_id = ?'; $params[] = (int)$op; }
        if ($m  = $request->query('mode'))        { $sql .= ' AND r.mode = ?';        $params[] = (string)$m; }

        // Search is the register's own: an operator's name, or either box
        // number. "Which operator has box STB-114 now" is the question this
        // log is opened to answer, and it is asked from the box, not the name.
        if ($q = $request->query('search')) {
            $sql .= ' AND (o.name LIKE ? OR o.operator_code LIKE ?
                           OR r.old_serial LIKE ? OR oldm.machine_id LIKE ?
                           OR newm.machine_id LIKE ? OR newm.serial_no LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 6; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            'r.*, o.name AS operator_name, o.operator_code,
             oldm.machine_id AS old_code, newm.machine_id AS new_code,
             newm.serial_no AS new_serial',
            $sql,
            $params,
            ['replaced_on' => 'r.replaced_on', 'operator' => 'o.name', 'mode' => 'r.mode'],
            'replaced_on',
            'desc'
        );

        // This response was missing entirely: the query ran and the method
        // then fell off its own end, so the endpoint answered with an empty
        // body. Nothing in the UI read the register, which is how it went
        // unnoticed — the register is the point of the table.
        Response::paginated(array_map(static fn(array $r): array => [
            'id'          => (int)$r['id'],
            'operator_id' => (int)$r['operator_id'],
            'operator_name' => $r['operator_name'] ?? null,
            'operator_code' => $r['operator_code'] ?? null,
            'old_unit_id' => $r['old_unit_id'] !== null ? (int)$r['old_unit_id'] : null,
            'old_serial'  => (string)($r['old_serial'] ?? ''),
            'old_code'    => $r['old_code'] ?? null,
            'new_unit_id' => $r['new_unit_id'] !== null ? (int)$r['new_unit_id'] : null,
            'new_code'    => $r['new_code'] ?? null,
            'new_serial'  => $r['new_serial'] ?? null,
            'mode'        => (string)$r['mode'],
            'cash_amount' => (float)$r['cash_amount'],
            // Explicit column when it exists; otherwise derived — a cash row was
            // paid out, a swap that carried cash was collected in.
            'cash_direction' => $r['cash_direction']
                ?? ((string)$r['mode'] === 'cash' ? 'out' : ((float)$r['cash_amount'] > 0 ? 'in' : null)),
            'replaced_on' => $r['replaced_on'],
            'notes'       => $r['notes'],
            'created_at'  => $r['created_at'],
        ], $rows), $pagination);
    }

    /**
     * Record a swap, or a cash payout in place of one.
     *
     * The old box is identified either by a unit of ours or by a bare number:
     * an operator's existing box very often predates this system, and refusing
     * to record the swap because we never sold them that box would just mean
     * the swap goes unrecorded.
     */
    public function storeReplacement(Request $request): void
    {
        if (!self::tableExists()) Response::error('Replacements are not set up yet — run migration 148', 503);

        $body     = $request->body();
        $tenantId = Database::tenantId();

        $operatorId = (int)($body['operator_id'] ?? 0);
        $operator   = Database::fetch(
            'SELECT id, name FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$operatorId, $tenantId]
        );
        if (!$operator) Response::error('Operator not found', 404);

        $mode = (string)($body['mode'] ?? 'swap');
        if (!in_array($mode, Mptv::REPLACEMENT_MODES, true)) {
            Response::error('Mode must be one of: ' . implode(', ', Mptv::REPLACEMENT_MODES), 422);
        }

        $oldUnitId = isset($body['old_unit_id']) ? (int)$body['old_unit_id'] : 0;
        $oldSerial = trim((string)($body['old_serial'] ?? ''));
        if ($oldUnitId <= 0 && $oldSerial === '') {
            Response::error('Say which box is coming back — pick one of ours, or type its number', 422);
        }
        $oldUnit = null;
        if ($oldUnitId > 0) {
            $oldUnit = Database::fetch(
                'SELECT id, machine_id, status FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$oldUnitId, $tenantId]
            );
            if (!$oldUnit) Response::error('That old unit does not exist', 404);
        } else {
            // A typed number may still be one of ours — somebody typed it rather
            // than picking it. Then it IS that unit, and comes back as that unit.
            $oldUnit = Database::fetch(
                'SELECT id, machine_id, status FROM machines WHERE tenant_id = ? AND LOWER(serial_no) = LOWER(?) LIMIT 1',
                [$tenantId, $oldSerial]
            );
            if ($oldUnit) $oldUnitId = (int)$oldUnit['id'];
        }
        // Only a box that is out with somebody can be handed back. One already
        // on our shelf, in Old stock or in service coming back "again" would
        // count one box twice.
        if ($oldUnit && !in_array((string)$oldUnit['status'], ['issued', 'active'], true)) {
            $where = match ((string)$oldUnit['status']) {
                'in_stock' => 'already in our stock', 'returned' => 'already in Old stock',
                'under_repair' => 'in service', 'scrapped' => 'scrapped', 'on_order' => 'still on order',
                default => (string)$oldUnit['status'],
            };
            Response::error($oldUnit['machine_id'] . ' is ' . $where . ' — it cannot come back on an adjustment', 409);
        }

        // A box that was never ours becomes a unit of ours as it arrives, so it
        // lands in Old stock like any other returned box instead of existing
        // only as a string in the register. What it is: the item the desk
        // picked, else the item going out on the swap, else "Returned box".
        $oldItemName = '';
        $oldItemCode = '';
        if (!$oldUnit) {
            $productId = (int)($body['old_product_id'] ?? 0);
            if ($productId > 0) {
                $product = Database::fetch(
                    'SELECT name, sku FROM products WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$productId, $tenantId]
                );
                if (!$product) Response::error('That item does not exist', 404);
                $oldItemName = trim((string)$product['name']);
                $oldItemCode = trim((string)($product['sku'] ?? ''));
            }
            if (strlen($oldSerial) > 120) Response::error('The old box number is longer than 120 characters', 422);
        }

        $newUnitId  = 0;
        $cashAmount = 0.0;

        if ($mode === 'swap') {
            $newUnitId = (int)($body['new_unit_id'] ?? 0);
            if ($newUnitId <= 0) Response::error('A swap needs the box going out', 422);
            $new = Database::fetch(
                'SELECT id, machine_id, status FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$newUnitId, $tenantId]
            );
            if (!$new) Response::error('That replacement unit does not exist', 404);
            if (in_array($new['status'], ['issued', 'scrapped'], true)) {
                Response::error($new['machine_id'] . ' is already ' . $new['status'] . ' and cannot go out again', 409);
            }
            // Optional cash collected FROM the operator on top of the swap — an
            // out-of-warranty or upgrade charge, paid on the spot. Zero or absent
            // means box only. It is money in, so it does not touch the dues
            // ledger (a credit sale would); it is recorded on the row instead.
            $raw = $body['cash_amount'] ?? 0;
            if (!is_numeric($raw)) Response::error('Cash amount must be numeric', 422);
            $cashAmount = (float)$raw;
            if (!is_finite($cashAmount) || $cashAmount < 0) {
                Response::error('Additional cash cannot be negative', 422);
            }
            if ($cashAmount > 9_999_999_999.99) Response::error('Cash amount is beyond the supported limit', 422);
        } else {
            $raw = $body['cash_amount'] ?? 0;
            if (!is_numeric($raw)) Response::error('Cash amount must be numeric', 422);
            $cashAmount = (float)$raw;
            if (!is_finite($cashAmount) || $cashAmount <= 0) {
                Response::error('A cash payout needs an amount above zero', 422);
            }
            if ($cashAmount > 9_999_999_999.99) Response::error('Cash amount is beyond the supported limit', 422);
        }

        // Which way the cash went: in when the operator paid us on a swap, out
        // when we paid them instead of giving a box.
        $cashDirection = $mode === 'swap'
            ? ($cashAmount > 0 ? 'in' : null)
            : 'out';
        $hasCashDirection = (int)(Database::fetch(
            "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mptv_box_replacements'
                AND COLUMN_NAME = 'cash_direction'"
        )['c'] ?? 0) > 0;

        $date = trim((string)($body['replaced_on'] ?? ''));
        if ($date === '') $date = date('Y-m-d');
        $d = DateTime::createFromFormat('Y-m-d', $date);
        if (!$d || $d->format('Y-m-d') !== $date) {
            Response::error('Date must be a real date in YYYY-MM-DD form', 422);
        }

        $actor = (int)($request->user['user_id'] ?? 0) ?: null;

        Database::beginTransaction();
        try {
            $replacementId = Database::insert('mptv_box_replacements', [
                'tenant_id'   => $tenantId,
                'operator_id' => $operatorId,
                'old_unit_id' => $oldUnitId > 0 ? $oldUnitId : null,
                'old_serial'  => $oldSerial,
                'new_unit_id' => $newUnitId > 0 ? $newUnitId : null,
                'mode'        => $mode,
                'cash_amount' => round($cashAmount, 2),
                'replaced_on' => $date,
                'notes'       => trim((string)($body['notes'] ?? '')),
                'created_by'  => $actor,
            ] + ($hasCashDirection ? ['cash_direction' => $cashDirection] : []));

            // The old box comes back as OLD STOCK, not onto the sellable shelf:
            // it is used and may be faulty. It waits in the Old stock panel on the
            // Stock page to be sent to service, refurbished or scrapped. This is
            // the same for a swap and for cash instead — either way the operator
            // physically handed the box back.
            if (!$oldUnit) {
                if ($oldItemName === '' && $newUnitId > 0) {
                    $newItem = Database::fetch(
                        "SELECT COALESCE(NULLIF(name, ''), NULLIF(item_type, ''), model) AS n, item_code
                           FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1",
                        [$newUnitId, $tenantId]
                    );
                    $oldItemName = trim((string)($newItem['n'] ?? ''));
                    $oldItemCode = trim((string)($newItem['item_code'] ?? ''));
                }
                if ($oldItemName === '') $oldItemName = 'Returned box';
                [$oldUnitId] = Mptv::insertWithCode('machines', 'machine_id', Mptv::inventoryCodePrefix('stock'), $tenantId, [
                    'tenant_id'       => $tenantId,
                    'name'            => $oldItemName,
                    'item_type'       => $oldItemName,
                    'model'           => $oldItemName,
                    'item_code'       => $oldItemCode,
                    'inventory_class' => 'stock',
                    'status'          => 'returned',
                    'serial_no'       => $oldSerial,
                    'inwarded_at'     => date('Y-m-d H:i:s'),
                    'notes'           => 'Handed back by ' . $operator['name'] . ' on a box adjustment on ' . $date
                                       . ' — not a box MP TV sold them.',
                ]);
                Database::execute(
                    'UPDATE mptv_box_replacements SET old_unit_id = ? WHERE id = ? AND tenant_id = ?',
                    [$oldUnitId, $replacementId, $tenantId]
                );
            } else {
                Database::execute(
                    'UPDATE machines SET status = ?, updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                    ['returned', $oldUnitId, $tenantId]
                );
                // Theirs no longer: the sale that sold it stops claiming it, so
                // once refurbished it can be sold again without voiding that sale.
                Mptv::releaseUnitFromSales($oldUnitId, $tenantId);
            }

            if ($mode === 'swap') {
                // The new box goes to the operator.
                Database::execute(
                    'UPDATE machines SET status = ?, updated_at = NOW() WHERE id = ? AND tenant_id = ?',
                    ['issued', $newUnitId, $tenantId]
                );
            } else {
                // Cash went to the operator instead of a box, so it reduces
                // what they owe us — negative, per the convention at the top.
                OperatorLedger::post($tenantId, ['operator_id' => $operatorId], 'cash_in_lieu', -1 * round($cashAmount, 2), $date, [
                    'reference'      => $oldSerial !== '' ? $oldSerial : ('unit#' . $oldUnitId),
                    'replacement_id' => $replacementId,
                    'notes'          => trim((string)($body['notes'] ?? '')),
                    'created_by'     => $actor,
                ]);
            }

            Database::commit();
        } catch (Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        $oldCode = (string)(Database::fetch('SELECT machine_id FROM machines WHERE id = ? AND tenant_id = ?', [$oldUnitId, $tenantId])['machine_id'] ?? '');
        Response::success(
            ['id' => $replacementId, 'old_unit_id' => $oldUnitId, 'old_code' => $oldCode],
            ($mode === 'swap' ? 'Replacement recorded' : 'Cash payout recorded') . ' — ' . $oldCode . ' is in Old stock',
            201
        );
    }

    /** Whether migration 148 has run. Probed once per request. */
    public static function tableExists(): bool
    {
        static $present = null;
        if ($present !== null) return $present;
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                ['mptv_operator_ledger']
            );
            return $present = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[OperatorDues] table probe failed: ' . $e->getMessage());
            return $present = false;
        }
    }
}
