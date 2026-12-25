<?php
declare(strict_types=1);

/**
 * What customers owe on their sales. The URLs and class keep their old names so
 * the screens that call them go on working.
 *
 * GET  /admin/operator-dues                — one row per customer with a balance
 * GET  /admin/operator-dues/{id}           — one customer's ledger, oldest first
 * POST /admin/operator-dues/{id}/entries   — settle, or adjust
 *
 * A `party` query parameter is accepted and ignored: customers are the only
 * party there is.
 *
 * THE SIGN CONVENTION IS THE WHOLE DESIGN, and every query here obeys it:
 *
 *     amount > 0   the customer owes more
 *     amount < 0   the customer owes less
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
        // The sort key keeps its old name; the screen sends it.
        'operator' => 'o.name',
        'code'     => 'party_code',
        'balance'  => 'balance',
        'last'     => 'last_entry',
    ];

    /** One row per customer who has ever had a ledger line. */
    public function index(Request $request): void
    {
        if (!self::tableExists()) {
            Response::paginated([], [
                'page' => 1, 'per_page' => 25, 'total' => 0,
                'total_pages' => 0, 'sort' => 'balance', 'dir' => 'desc',
            ]);
        }

        $tenantId = Database::tenantId();

        $sql = ' FROM customers o
                 JOIN mptv_operator_ledger l ON l.customer_id = o.id AND l.tenant_id = o.tenant_id
                WHERE o.tenant_id = ?';
        $params = [$tenantId];

        if ($q = $request->query('search')) {
            $like = '%' . $q . '%';
            $sql .= ' AND (o.name LIKE ? OR o.customer_code LIKE ?)';
            $params[] = $like; $params[] = $like;
        }

        // Passed as ListQuery's own $groupBy rather than glued onto the WHERE:
        // it takes the row count by wrapping the grouped query, and a GROUP BY
        // hidden inside $fromWhere would make that count the ungrouped rows —
        // reporting one customer with nine ledger lines as nine customers.
        $codeCol = 'o.customer_code';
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
            // The old key name, kept because the screen reads it: it is the
            // code that names this row (the customer code).
            'operator_code' => $r['party_code'],
            'phone'         => $r['phone'],
            'area'          => $r['area'],
            'balance'       => round((float)$r['balance'], 2),
            'last_entry'    => $r['last_entry'],
            'entry_count'   => (int)$r['entry_count'],
        ], $rows), $pagination);
    }

    /** One customer's ledger, oldest first, with a running balance. */
    public function show(Request $request): void
    {
        if (!self::tableExists()) Response::error('The dues ledger is not set up yet', 503);

        $partyId  = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $customer = Database::fetch(
            'SELECT id, name, COALESCE(NULLIF(code, \'\'), customer_code) AS code, COALESCE(NULLIF(code, \'\'), customer_code) AS operator_code, phone, area FROM customers
              WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$partyId, $tenantId]
        );
        if (!$customer) Response::error('Customer not found', 404);

        $rows = Database::fetchAll(
            'SELECT l.*, s.sale_code
               FROM mptv_operator_ledger l
               LEFT JOIN mptv_sales s ON s.id = l.sale_id
              WHERE l.tenant_id = ? AND l.customer_id = ?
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
                'notes'          => $r['notes'],
                'created_at'     => $r['created_at'],
            ];
        }

        Response::success([
            // The old key names, kept because the screen reads them.
            'operator' => [
                'id'            => (int)$customer['id'],
                'name'          => $customer['name'],
                'code'          => $customer['code'] ?? '',
                'operator_code' => $customer['operator_code'],
                'phone'         => $customer['phone'],
                'area'          => $customer['area'],
            ],
            'party'   => 'customer',
            'balance' => round($running, 2),
            'entries' => $entries,
        ]);
    }

    /**
     * Post a settlement or a manual adjustment.
     *
     * Sale lines are NOT created here — they are written by the sale itself,
     * so that every one of those has a sale behind it. What is left is somebody
     * paying, and somebody correcting a mistake.
     */
    public function storeEntry(Request $request): void
    {
        if (!self::tableExists()) Response::error('The dues ledger is not set up yet', 503);

        $partyId  = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $who = Database::fetch(
            'SELECT id, name FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$partyId, $tenantId]
        );
        if (!$who) Response::error('Customer not found', 404);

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

        if ($kind === 'settlement' && $date > date('Y-m-d')) Response::error('Date cannot be after today', 422, ['entry_date' => 'Date cannot be after today']);
        Vv::save(function () use ($request, $tenantId, $partyId, $who, $kind, $amount, $date, $body, $notes): void {
            $entry = OperatorLedger::post($tenantId, ['customer_id' => $partyId], $kind, round($amount, 2), $date, [
                'reference'  => trim((string)($body['reference'] ?? '')),
                'notes'      => $notes,
                'created_by' => (int)($request->user['user_id'] ?? 0) ?: null,
            ]);
            // Money that came in belongs in the cash and bank book as well. An adjustment moves no money.
            if ($kind === 'settlement') Money::post($request, Money::accountForWords((string)($body['method'] ?? 'Cash')), $date, 'in', abs($amount), 'dues', $entry, trim((string)($body['reference'] ?? '')), $who['name'], $notes);
        });

        $this->show($request);
    }

    /** Whether the ledger table is there. Probed once per request. */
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
