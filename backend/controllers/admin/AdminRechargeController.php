<?php
declare(strict_types=1);

/**
 * the business — Recharge Controller (req.md §8)
 *
 * §8.1 originally had the business collecting from Operators AND Direct Customers, and
 * this controller carried a `payer_type` discriminator to tell them apart. The
 * client has since corrected the rule: **the business bills customers only. Operators
 * are never billed.** Migration 128 dropped `payer_type` and `operator_id` with
 * the distinction, so there is one kind of payer here and no branch to pick it.
 *
 * The customer side was also filtered on `customers.belongs_to = 'direct'`.
 * Migration 116 dropped that column when it severed operators from customers —
 * every customer is our own now, so the filter is gone rather than restored.
 *
 * §8.2 — the follow-up report answers one question: for a period, who has
 * recharged and who has not.
 *
 * GET    /admin/recharges              — list (customer_id, period, status,
 *                                         from, to, search)
 * GET    /admin/recharges/follow-up    — §8.2 done vs not-done for a period
 * GET    /admin/recharges/summary      — collected/pending totals per month
 * GET    /admin/recharges/{id}         — one recharge
 * POST   /admin/recharges              — create
 * PUT    /admin/recharges/{id}         — update
 * DELETE /admin/recharges/{id}         — delete
 */
class AdminRechargeController
{
    /** Split so the list count can skip the select list — see ListQuery. */
    /*
     * `customer_manual_code` is the customer's own code — the one the office
     * allocates and reads out on the phone (`customers.code`), as distinct
     * from `customer_code`, the generated CUS-0001 id. Spelt out, because a
     * bare `code` sitting beside `reference_no` in a recharge payload reads
     * as the recharge's own code, which it is not.
     */
    private const SELECT_COLUMNS = "r.*, c.name AS customer_name, c.customer_code,
                                    c.code AS customer_manual_code, c.phone AS customer_phone";

    private const FROM_BASE = "FROM recharges r
                                   LEFT JOIN customers c ON c.id = r.customer_id AND c.tenant_id = r.tenant_id";

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'period'    => 'r.period_month',
        'customer'  => 'c.name',
        'code'      => 'c.customer_code',
        'amount'    => 'r.amount',
        'paid_on'   => 'r.paid_on',
        'method'    => 'r.method',
        'status'    => 'r.status',
        'reference' => 'r.reference_no',
        'created'   => 'r.created_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::FROM_BASE . ' WHERE r.tenant_id = ?';
        $params   = [$tenantId];

        if ($c = $request->query('customer_id')) { $sql .= ' AND r.customer_id = ?';  $params[] = (int)$c; }
        if ($m = $request->query('period'))      { $sql .= ' AND r.period_month = ?'; $params[] = (string)$m; }
        if ($s = $request->query('status'))      { $sql .= ' AND r.status = ?';       $params[] = (string)$s; }
        if ($f = $request->query('from'))        { $sql .= ' AND r.period_month >= ?'; $params[] = (string)$f; }
        if ($t = $request->query('to'))          { $sql .= ' AND r.period_month <= ?'; $params[] = (string)$t; }
        if ($q = $request->query('search')) {
            // Both codes, because the desk quotes whichever one it has to
            // hand: CUS-0006 off a screen, or the code written on the box.
            $sql .= ' AND (c.name LIKE ? OR c.customer_code LIKE ? OR c.code LIKE ?
                           OR r.reference_no LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 4; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            self::SELECT_COLUMNS,
            $sql,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /**
     * req.md §8.2 — recharge follow-up.
     *
     * "Expected" is every ACTIVE customer. Nothing is stored: done/not-done is
     * derived from the recharge rows every time.
     */
    public function followUp(Request $request): void
    {
        $tenantId = Database::tenantId();
        $period   = $this->normalisePeriod((string)($request->query('period', date('Y-m'))));

        $windowStart = $period . '-01';
        $windowEnd   = date('Y-m-t', (int)strtotime($windowStart));

        $customers = Database::fetchAll(
            "SELECT c.id, c.customer_code, c.code, c.name, c.phone, c.area, c.customer_type,
                    c.billing_cycle, c.billing_day, c.billing_anchor_date,
                    c.recharge_amount, c.connection_date,
                    h.name AS hub_name
               FROM customers c
               LEFT JOIN hubs h ON h.id = c.hub_id AND h.tenant_id = c.tenant_id
              WHERE c.tenant_id = ? AND c.status = 'active'
              ORDER BY c.name ASC",
            [$tenantId]
        );

        /*
         * Every recharge whose COVERAGE reaches into the window, indexed twice.
         *
         * `$paid` is keyed on the cycle a payment was filed against — the exact
         * match, and what most rows are.
         *
         * `$covers` is every payment whose run reaches this window at all. A
         * payment records the month it starts at and HOW MANY it settles, so
         * the cycle it is filed against is only the first of the months it pays
         * for; the rest have no recharge row of their own. Looking only for a
         * row filed against this cycle is what left a customer who cleared
         * sixteen months in one transaction sitting on the Paid tab with no
         * date, no method, and a View button pointing at nothing
         * (GET /admin/recharges/null → 404).
         */
        $paid   = [];
        $covers = [];
        foreach (Database::fetchAll(
            "SELECT id, customer_id, period_start, period_due, amount, status, paid_on, method,
                    GREATEST(COALESCE(months_covered, 1), 1) AS months_covered,
                    DATE_ADD(period_start,
                             INTERVAL (GREATEST(COALESCE(months_covered, 1), 1) - 1) MONTH) AS covers_until
               FROM recharges
              WHERE tenant_id = ?
                AND period_start <= ?
                AND DATE_ADD(period_start,
                             INTERVAL (GREATEST(COALESCE(months_covered, 1), 1) - 1) MONTH) >= ?",
            [$tenantId, $windowEnd, $windowStart]
        ) as $r) {
            $cid = (int)$r['customer_id'];
            if ((string)$r['period_start'] >= $windowStart && (string)$r['period_start'] <= $windowEnd) {
                $paid[$cid][(string)$r['period_start']] = $r;
            }
            $covers[$cid][] = $r;
        }

        /*
         * How long each customer has been behind.
         *
         * The Unpaid list answers "who has not paid", but the question the desk
         * actually asks next is "how long for" — one missed month is an
         * oversight, five is a disconnection conversation, and the old list
         * could not tell them apart. So the last month each customer actually
         * paid for is fetched once, in one grouped query, and the arrears are
         * counted from there.
         *
         * Counted from `period_start` (the cycle the money was FOR) rather than
         * `paid_on` (the day it landed): somebody settling March in June is up
         * to date for March, not for June.
         */
        $lastPaid = [];
        foreach (Database::fetchAll(
            /*
             * Paid THROUGH, not paid ON.
             *
             * This was MAX(period_start) — the latest cycle a payment was filed
             * against — which is only the same thing when every payment covers
             * exactly one month. It does not: the desk regularly clears a long
             * arrears in one transaction, and migration 184 records how many
             * cycles that transaction settles.
             *
             * So the figure that matters is where the coverage ENDS:
             * period_start plus (months_covered - 1) further months. Seventeen
             * months settled in March is paid through the following July, and
             * this is the only query that can say so.
             */
            "SELECT customer_id,
                    MAX(DATE_ADD(period_start,
                                 INTERVAL (GREATEST(months_covered, 1) - 1) MONTH)) AS last_paid
               FROM recharges
              WHERE tenant_id = ? AND status = 'paid'
              GROUP BY customer_id",
            [$tenantId]
        ) as $r) {
            $lastPaid[(int)$r['customer_id']] = (string)$r['last_paid'];
        }

        // One row per CYCLE, not per customer. A rolling-30 customer can have
        // two cycles fall inside one calendar month, and both are collectable —
        // that is the whole point of migration 130. The old query, keyed on
        // period_month, could only ever show one of them.
        $rows = [];
        foreach ($customers as $c) {
            foreach ($this->cyclesInWindow($c, $windowStart, $windowEnd) as [$start, $due]) {
                $r = $paid[(int)$c['id']][$start] ?? null;

                // Where the arrears start counting: the month after the last
                // one they paid for, or their connection month if they never
                // have. A customer connected this month and not yet due is not
                // in arrears, which is why this can legitimately come out 0.
                $lastPaidMonth = isset($lastPaid[(int)$c['id']])
                    ? substr($lastPaid[(int)$c['id']], 0, 7)
                    : null;
                $countFrom = $lastPaidMonth !== null
                    ? date('Y-m', (int)strtotime($lastPaidMonth . '-01 +1 month'))
                    : (!empty($c['connection_date']) ? substr((string)$c['connection_date'], 0, 7) : $period);

                /*
                 * How far behind they are — computed from coverage, always.
                 *
                 * This used to short-circuit to 0 whenever a paid row existed
                 * for THIS cycle, which is what let seventeen-of-eighteen
                 * months read as settled: the payment was filed against the
                 * current cycle, that cycle went green, and the month still
                 * owed from before it vanished from every screen.
                 *
                 * A paid row for this cycle says this cycle is covered. It says
                 * nothing about the months before it, and only the arrears walk
                 * can answer that — so the walk now runs unconditionally.
                 * Inclusive of the selected month, so a customer who has missed
                 * only this one reads as "1 month", not "0".
                 */
                $arrears = max(0, $this->monthsBetween($countFrom, $period) + 1);

                /*
                 * Settled, but by a payment filed against an earlier month.
                 *
                 * Only asked when the cycle is actually clear ($arrears === 0).
                 * On an unpaid cycle the answer could only mislead: the row
                 * would carry a recharge id for a payment that settles some
                 * OTHER month, and the Unpaid tab reads that id as "recorded,
                 * awaiting settlement" and offers Mark paid on it.
                 */
                $coveredBy = ($r === null && $arrears === 0)
                    ? $this->paymentCovering($covers[(int)$c['id']] ?? [], $start)
                    : null;
                $settled = $r ?? $coveredBy;

                $rows[] = $c + [
                    'period_start' => $start,
                    // The month a payment recorded now will actually be filed
                    // against, so the form can say so before it is saved
                    // rather than let the answer arrive as a surprise.
                    'arrears_from'       => $countFrom,
                    'unpaid_months'      => $arrears,
                    'last_paid_period'   => $lastPaidMonth,
                    // A RECORDED cycle keeps the due date it was recorded with;
                    // only an un-recorded one is computed from the customer's
                    // current settings. Recomputing a recorded row would make
                    // the follow-up disagree with the ledger about the same
                    // cycle — which is exactly what the backfill caused, since
                    // migration 130 wrote month-end for history while the rule
                    // going forward is "due on the billing day".
                    'period_due'   => $r['period_due'] ?? $due,
                    'recharge_id'  => $settled['id']      ?? null,
                    // The AMOUNT stays the cycle's own, and is null when this
                    // cycle was settled inside a longer payment. Copying the
                    // whole ₹4,784 of a sixteen-month transaction onto one
                    // month's row would restate that month's collection by
                    // fifteen months of somebody else's money — the payment was
                    // already counted in the month it was filed against.
                    'amount'       => $r['amount']  ?? null,
                    'status'       => $settled['status']  ?? null,
                    'paid_on'      => $settled['paid_on'] ?? null,
                    'method'       => $settled['method']  ?? null,
                    // Set only when the payment was filed against an earlier
                    // month, so the row can say so rather than look like a
                    // payment of ₹299 that happened to be taken that day.
                    'covered_from'   => $coveredBy['period_start'] ?? null,
                    'covered_months' => isset($coveredBy['months_covered'])
                        ? (int)$coveredBy['months_covered'] : null,
                ];
            }
        }

        // `direct_customers` keeps its name in the response. The word is now
        // redundant — there is no other kind — but renaming it would break the
        // Recharge page for no gain.
        Response::success([
            'period'            => $period,
            'direct_customers'  => $this->splitDoneNotDone($rows),
        ]);
    }

    /**
     * The paid recharge whose run covers one cycle, or null.
     *
     * Compared by MONTH, not by date. Coverage is counted in months, and a
     * customer billed on the 15th has a cycle starting 2026-09-15 while the
     * payment covering it runs to 2026-09-01 — the same month, and a date
     * comparison would call that a miss.
     *
     * Where two runs overlap the LATER one wins: a correction filed after the
     * payment it corrects describes the cycle better than the original.
     */
    private function paymentCovering(array $payments, string $cycleStart): ?array
    {
        $cycleMonth = substr($cycleStart, 0, 7);
        $best = null;
        foreach ($payments as $p) {
            if (($p['status'] ?? '') !== 'paid')                            continue;
            if (substr((string)$p['period_start'], 0, 7) > $cycleMonth)     continue;
            if (substr((string)$p['covers_until'], 0, 7) < $cycleMonth)     continue;
            if ($best === null
                || (string)$p['period_start'] > (string)$best['period_start']) {
                $best = $p;
            }
        }
        return $best;
    }

    /** Whole months from one YYYY-MM to another. Negative if $to precedes $from. */
    private function monthsBetween(string $fromYm, string $toYm): int
    {
        [$fy, $fm] = array_map('intval', explode('-', $fromYm . '-1'));
        [$ty, $tm] = array_map('intval', explode('-', $toYm . '-1'));
        return ($ty - $fy) * 12 + ($tm - $fm);
    }

    /**
     * Which cycle a new recharge covers.
     *
     * @return array{0:string,1:string} [period_start, period_due]
     */
    private function resolveCycle(array $body, int $customerId, int $tenantId): array
    {
        $customer = Database::fetch(
            'SELECT billing_cycle, billing_day, billing_anchor_date
               FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$customerId, $tenantId]
        ) ?? [];

        // Explicit wins. The follow-up list sends the exact cycle it is
        // collecting for, which is the only way a rolling-30 customer's second
        // cycle in a month can be recorded unambiguously.
        $start = $this->nullableDate($body['period_start'] ?? null);
        if ($start !== null) {
            $due = $this->nullableDate($body['period_due'] ?? null);
            if ($due === null) {
                $due = ($customer['billing_cycle'] ?? 'monthly_date') === 'rolling_30'
                    ? date('Y-m-d', (int)strtotime('+29 days', (int)strtotime($start)))
                    : $start;
            }
            if ($due < $start) Response::error('period_due cannot precede period_start', 422);
            return [$start, $due];
        }

        // Otherwise the month decides, through the customer's own cycle. A
        // one-click renew sends no period at all — that means "the current
        // cycle", and store()'s oldest-unpaid re-anchor then moves it to the
        // right month, so the desk never has to name a period to renew a plan.
        $period = $this->normalisePeriod((string)($body['period_month'] ?? ''));
        if ($period === '') $period = date('Y-m');

        $windowStart = $period . '-01';
        $windowEnd   = date('Y-m-t', (int)strtotime($windowStart));
        $cycles      = $this->cyclesInWindow($customer, $windowStart, $windowEnd);

        if (count($cycles) === 0) {
            Response::error(
                'This customer has no billing cycle in ' . $period
                . '. Set their billing cycle on the customer record first.',
                422
            );
        }
        if (count($cycles) > 1) {
            Response::error(
                'This customer has ' . count($cycles) . ' cycles in ' . $period
                . '. Record the payment from the follow-up list so the right one is chosen.',
                422
            );
        }

        return $cycles[0];
    }

    /**
     * The billing cycles for one customer that begin inside [$from, $to].
     *
     * @return array<int, array{0:string,1:string}> [period_start, period_due] pairs
     */
    /**
     * The first month this customer still owes, or null if nothing is owed and
     * nothing can be worked out (no payments and no connection date).
     *
     * Paid THROUGH, not paid ON — the same walk the follow-up list makes, so
     * the month a payment is filed under and the month the arrears counter
     * starts from can never disagree.
     */
    private function firstUnpaidMonth(int $customerId, int $tenantId, array $customer): ?string
    {
        $row = Database::fetch(
            "SELECT MAX(DATE_ADD(period_start,
                                 INTERVAL (GREATEST(months_covered, 1) - 1) MONTH)) AS paid_through
               FROM recharges
              WHERE tenant_id = ? AND customer_id = ? AND status = 'paid'",
            [$tenantId, $customerId]
        );

        $paidThrough = $row['paid_through'] ?? null;
        if ($paidThrough) {
            return date('Y-m', (int)strtotime(substr((string)$paidThrough, 0, 7) . '-01 +1 month'));
        }

        // Never paid: they owe from the month they were connected.
        return !empty($customer['connection_date'])
            ? substr((string)$customer['connection_date'], 0, 7)
            : null;
    }

    /**
     * Moves a payment back onto the oldest cycle still owed, when the caller
     * asked for a later one. A payment on or before that cycle is left alone —
     * paying the current month, or paying ahead, both stay exactly as asked.
     */
    private function anchorToOldestUnpaid(
        int $customerId,
        int $tenantId,
        string $start,
        string $due
    ): array {
        $customer = Database::fetch(
            'SELECT billing_cycle, billing_day, billing_anchor_date, connection_date
               FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$customerId, $tenantId]
        ) ?? [];

        $firstUnpaid = $this->firstUnpaidMonth($customerId, $tenantId, $customer);
        if ($firstUnpaid === null || $firstUnpaid >= substr($start, 0, 7)) {
            return [$start, $due];
        }

        $cycles = $this->cyclesInWindow(
            $customer,
            $firstUnpaid . '-01',
            date('Y-m-t', (int)strtotime($firstUnpaid . '-01'))
        );

        // No cycle in that month means their billing was never finished being
        // set up. Leave the payment where the caller put it rather than drop
        // it somewhere invented — the follow-up list already shows them as
        // missing, which is the signal that wants fixing first.
        return $cycles[0] ?? [$start, $due];
    }

    private function cyclesInWindow(array $customer, string $from, string $to): array
    {
        $cycle = (string)($customer['billing_cycle'] ?? 'monthly_date');

        if ($cycle === 'rolling_30') {
            $anchor = $customer['billing_anchor_date'] ?? null;
            if (!$anchor) {
                // No anchor means nothing to count 30 days from. Rather than
                // invent a start date, the customer simply produces no cycle and
                // is visible as missing from the follow-up list — which is the
                // signal that their billing was never finished being set up.
                return [];
            }

            $out  = [];
            $t    = (int)strtotime((string)$anchor);
            $toTs = (int)strtotime($to);

            // Walk forward in 30-day steps. Bounded by $toTs, and additionally
            // by a hard iteration cap so a corrupt anchor far in the past cannot
            // spin this loop for the life of the request.
            for ($i = 0; $i < 5000 && $t <= $toTs; $i++) {
                $start = date('Y-m-d', $t);
                if ($start >= $from) {
                    // Due at the END of the 30 days it covers, not the start.
                    $out[] = [$start, date('Y-m-d', (int)strtotime('+29 days', $t))];
                }
                $t = (int)strtotime('+30 days', $t);
            }
            return $out;
        }

        // monthly_date — exactly one cycle per calendar month, on the chosen day.
        $day   = (int)($customer['billing_day'] ?? 1);
        $day   = max(1, min(28, $day));
        $start = date('Y-m-', (int)strtotime($from)) . str_pad((string)$day, 2, '0', STR_PAD_LEFT);

        return [[$start, $start]];
    }

    /** Month-by-month collected vs pending — feeds the dashboard §4.4 month view. */
    public function summary(Request $request): void
    {
        $tenantId = Database::tenantId();
        $months   = max(1, min(24, (int)$request->query('months', 6)));

        $rows = Database::fetchAll(
            "SELECT period_month,
                    SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) AS collected,
                    SUM(CASE WHEN status <> 'paid' THEN amount ELSE 0 END) AS pending,
                    SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) AS paid_count,
                    COUNT(*) AS total_count
               FROM recharges
              WHERE tenant_id = ?
                AND period_month >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL ? MONTH), '%Y-%m')
              GROUP BY period_month
              ORDER BY period_month ASC",
            [$tenantId, $months - 1]
        );

        Response::success(array_map(static fn(array $r): array => [
            'period_month' => $r['period_month'],
            'collected'    => (float)$r['collected'],
            'pending'      => (float)$r['pending'],
            'paid_count'   => (int)$r['paid_count'],
            'total_count'  => (int)$r['total_count'],
        ], $rows));
    }

    public function show(Request $request): void
    {
        $id  = (int)$request->param('id');
        $row = Database::fetch(self::SELECT_BASE . ' WHERE r.id = ? AND r.tenant_id = ? LIMIT 1', [$id, Database::tenantId()]);
        if (!$row) Response::error('Recharge not found', 404);
        Response::success($this->format($row));
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $customerId = $this->requireCustomer($body, $tenantId);

        // The cycle a payment covers is a DATE RANGE (migration 130). Callers may
        // send `period_start` directly — the follow-up list does, since it
        // already knows which cycle the Record button belongs to — or send only
        // `period_month`, in which case the customer's own cycle decides.
        [$periodStart, $periodDue] = $this->resolveCycle($body, $customerId, $tenantId);

        /*
         * Arrears are settled oldest first — and here, they have to be.
         *
         * Coverage is a single run: period_start plus months_covered - 1. So a
         * payment filed against a cycle LATER than the oldest one still owed
         * does not leave the earlier months owing, it swallows them. Six
         * months collected from a customer thirty months behind, recorded
         * against the month the desk happened to be looking at, read as paid
         * through six months into the FUTURE — and the thirty months of
         * arrears stopped existing on every screen.
         *
         * Re-anchoring is not a courtesy, it is what keeps the debt on the
         * books: money taken against a debt pays the oldest part of it, and
         * the only cycle that can be recorded without erasing something is
         * the first one still unpaid. The form says which months a payment
         * settles before it is saved, so this agrees with what was shown.
         */
        [$periodStart, $periodDue] = $this->anchorToOldestUnpaid(
            $customerId, $tenantId, $periodStart, $periodDue
        );
        $period = substr($periodStart, 0, 7);

        // Plan-driven renew: when no amount is sent, fall back to the customer's
        // standing monthly figure — the plan amount copied onto recharge_amount —
        // so "renew this customer" needs nothing but the customer. An explicit
        // amount (e.g. months × rate from the form) still wins when provided.
        $amountInput = $body['amount'] ?? null;
        if ($amountInput === null || $amountInput === '') {
            $planAmount = (float)(Database::fetch(
                'SELECT recharge_amount FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$customerId, $tenantId]
            )['recharge_amount'] ?? 0);
            if ($planAmount <= 0) {
                Response::error('This customer has no plan or recharge amount set, so there is nothing to renew. Set a plan on the customer first.', 422);
            }
            $amountInput = $planAmount;
        }
        if (!is_numeric($amountInput)) Response::error('Amount must be numeric', 422);
        $amount = (float)$amountInput;
        if (!is_finite($amount)) Response::error('Amount must be finite', 422);
        if ($amount <= 0) Response::error('Amount must be greater than 0', 422);
        if ($amount > 9_999_999_999.99) Response::error('Amount exceeds the supported limit', 422);

        /*
         * How many cycles this one payment settles (migration 184).
         *
         * The form has always asked — it used the answer to multiply the
         * monthly rate into the amount box and then threw it away, which is why
         * a seventeen-month settlement was indistinguishable from a one-month
         * one and left the customer looking paid up.
         *
         * Clamped rather than refused: 1 is the honest default for anything
         * missing or nonsensical, and 240 (twenty years) is far past any real
         * arrears while still stopping a typo from claiming a century.
         */
        $monthsCovered = (int)($body['months_covered'] ?? 1);
        if ($monthsCovered < 1)   $monthsCovered = 1;
        if ($monthsCovered > 240) $monthsCovered = 240;

        $status = in_array($body['status'] ?? '', Mptv::RECHARGE_STATUSES, true) ? (string)$body['status'] : 'pending';
        $method = in_array($body['method'] ?? '', Mptv::RECHARGE_METHODS, true)  ? (string)$body['method'] : 'cash';
        $paidOn = $this->nullableDate($body['paid_on'] ?? null);
        if ($status === 'paid' && $paidOn === null) $paidOn = date('Y-m-d');

        // DOMAIN R13 — one recharge per customer per CYCLE. Checked here so the
        // caller gets a sentence rather than a driver-level duplicate-key error;
        // uq_recharges_customer_cycle (migration 130) is what enforces it. Keyed
        // on period_start, not period_month: two rolling-30 cycles can share a
        // month and both are legitimate.
        $dup = Database::fetch(
            'SELECT id FROM recharges
              WHERE tenant_id = ? AND customer_id = ? AND period_start = ? LIMIT 1',
            [$tenantId, $customerId, $periodStart]
        );
        if ($dup) {
            Response::error('A recharge for this customer already covers the cycle starting ' . $periodStart . '.', 409);
        }

        $id = Database::insert('recharges', [
            'tenant_id'    => $tenantId,
            'customer_id'  => $customerId,
            // Derived from period_start, never entered. See migration 130 on why
            // this column is deliberately kept.
            'period_month' => $period,
            'period_start' => $periodStart,
            'period_due'   => $periodDue,
            'months_covered' => $monthsCovered,
            'amount'       => $amount,
            'paid_on'      => $paidOn,
            'method'       => $method,
            'status'       => $status,
            'reference_no' => trim((string)($body['reference_no'] ?? '')) ?: null,
            'notes'        => trim((string)($body['notes'] ?? '')),
        ]);

        // The single company wallet funds recharges — draw this one down. No-op
        // when the wallet is not set up, so the recharge still records.
        Wallet::post($tenantId, -1 * $amount, 'recharge', 'recharge#' . $id, $id,
            (int)($request->user['user_id'] ?? 0) ?: null);

        Response::success($this->fetchOne($id, $tenantId), 'Recharge recorded', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $recharge = Database::fetch('SELECT * FROM recharges WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$recharge) Response::error('Recharge not found', 404);

        $updates = [];

        if (isset($body['amount'])) {
            if (!is_numeric($body['amount'])) Response::error('Amount must be numeric', 422);
            $amount = (float)$body['amount'];
            if (!is_finite($amount)) Response::error('Amount must be finite', 422);
            if ($amount <= 0) Response::error('Amount must be greater than 0', 422);
            if ($amount > 9_999_999_999.99) Response::error('Amount exceeds the supported limit', 422);
            $updates['amount'] = $amount;
        }
        if (isset($body['method'])) {
            if (!in_array($body['method'], Mptv::RECHARGE_METHODS, true)) {
                Response::error('Method must be one of: ' . implode(', ', Mptv::RECHARGE_METHODS), 422);
            }
            $updates['method'] = $body['method'];
        }
        // Editing a payment can change what it settles — the desk correcting
        // "seventeen months" to "sixteen" must move the customer back into the
        // unpaid list, which only happens if the coverage is stored.
        if (array_key_exists('months_covered', $body)) {
            $m = (int)$body['months_covered'];
            $updates['months_covered'] = max(1, min(240, $m));
        }
        if (array_key_exists('reference_no', $body)) $updates['reference_no'] = trim((string)$body['reference_no']) ?: null;
        if (array_key_exists('notes', $body))        $updates['notes']        = trim((string)$body['notes']);
        if (array_key_exists('paid_on', $body))      $updates['paid_on']      = $this->nullableDate($body['paid_on']);

        if (isset($body['status'])) {
            if (!in_array($body['status'], Mptv::RECHARGE_STATUSES, true)) {
                Response::error('Status must be "pending" or "paid"', 422);
            }
            $updates['status'] = $body['status'];
            // Marking paid without a date is the normal case — stamp today.
            if ($body['status'] === 'paid' && empty($updates['paid_on']) && empty($recharge['paid_on'])) {
                $updates['paid_on'] = date('Y-m-d');
            }
            // Reversing to pending clears the payment date so the follow-up
            // report cannot show it as collected on a date it was not.
            if ($body['status'] === 'pending') {
                $updates['paid_on'] = null;
            }
        }

        // Moving a recharge to a different cycle must not collide with one the
        // same customer already has. Keyed on period_start, matching the UNIQUE
        // index; period_month follows from it rather than being set separately,
        // or the two could be made to disagree.
        if (isset($body['period_start']) || isset($body['period_month'])) {
            [$periodStart, $periodDue] =
                $this->resolveCycle($body, (int)$recharge['customer_id'], $tenantId);

            $dup = Database::fetch(
                'SELECT id FROM recharges
                  WHERE tenant_id = ? AND customer_id = ? AND period_start = ? AND id <> ? LIMIT 1',
                [$tenantId, (int)$recharge['customer_id'], $periodStart, $id]
            );
            if ($dup) {
                Response::error('A recharge for this customer already covers the cycle starting ' . $periodStart . '.', 409);
            }

            $updates['period_start'] = $periodStart;
            $updates['period_due']   = $periodDue;
            $updates['period_month'] = substr($periodStart, 0, 7);
        }

        // The payer itself stays immutable — re-pointing a payment at a
        // different customer would silently rewrite two months of collection
        // figures. `payer_type` is gone, so `customer_id` is the whole payer.
        if (isset($body['customer_id'])) {
            if (filter_var($body['customer_id'], FILTER_VALIDATE_INT) === false || (int)$body['customer_id'] <= 0) {
                Response::error('Customer must be a positive integer', 422);
            }
            if ((int)$body['customer_id'] !== (int)$recharge['customer_id']) {
                Response::error('The payer of a recharge cannot be changed. Delete it and record a new one.', 409);
            }
        }

        if (!empty($updates)) {
            Database::update('recharges', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
            // Keep the wallet in step with an edited amount: post the difference
            // (old − new) so the net draw-down equals the new amount.
            if (array_key_exists('amount', $updates)) {
                $delta = (float)$recharge['amount'] - (float)$updates['amount'];
                if (abs($delta) > 0.005) {
                    Wallet::post($tenantId, $delta, 'adjustment', 'recharge#' . $id . ' amount edited', $id,
                        (int)($request->user['user_id'] ?? 0) ?: null);
                }
            }
        }

        Response::success($this->fetchOne($id, $tenantId), 'Recharge updated');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $recharge = Database::fetch('SELECT id FROM recharges WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$recharge) Response::error('Recharge not found', 404);

        // Put the money back in the wallet before the recharge that took it goes.
        Wallet::reverseRecharge($tenantId, $id, (int)($request->user['user_id'] ?? 0) ?: null);
        Database::execute('DELETE FROM recharges WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Recharge deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * The payer. Every customer is billable — the `belongs_to = 'direct'` test
     * that used to live here checked a column migration 116 dropped, and was
     * the reason POST /admin/recharges was returning 500.
     */
    private function requireCustomer(array $body, int $tenantId): int
    {
        $rawCustomerId = $body['customer_id'] ?? null;
        if (filter_var($rawCustomerId, FILTER_VALIDATE_INT) === false) {
            Response::error('Customer must be a positive integer', 422);
        }
        $customerId = (int)$rawCustomerId;
        if ($customerId <= 0) Response::error('Customer is required', 422);

        $customer = Database::fetch(
            'SELECT id FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$customerId, $tenantId]
        );
        if (!$customer) Response::error('Customer not found', 404);

        return $customerId;
    }

    /** Splits a joined expected-vs-actual list into done / not_done with a collection %. */
    private function splitDoneNotDone(array $rows): array
    {
        $done = [];
        $notDone = [];
        $collected = 0.0;

        foreach ($rows as $r) {
            $entry = [
                'id'            => (int)$r['id'],
                // Both codes. `code` is the customer's own — written on the
                // box, quoted on a call — and `customer_code` the generated
                // CUS-0001 id. Named as the `customers` table and the
                // Customer type name them, because a row here IS a customer.
                // This key used to hold customer_code, which inverted that
                // meaning for the one payload that had both to give.
                'code'          => ($r['code'] ?? '') ?: null,
                'customer_code' => $r['customer_code'] ?? null,
                'name'          => $r['name'],
                'phone'         => $r['phone'],
                'area'          => $r['area'],
                'hub_name'      => $r['hub_name'] ?? null,
                'customer_type' => $r['customer_type'] ?? null,
                'period_start'  => $r['period_start'] ?? null,
                'period_due'    => $r['period_due'] ?? null,
                // What they are expected to pay, when nothing is recorded yet.
                // Lets the Record button open pre-filled instead of blank.
                'expected'      => isset($r['recharge_amount']) ? (float)$r['recharge_amount'] : null,
                'recharge_id'   => $r['recharge_id'] !== null ? (int)$r['recharge_id'] : null,
                'amount'        => $r['amount'] !== null ? (float)$r['amount'] : null,
                'status'        => $r['status'] ?? null,
                'paid_on'       => $r['paid_on'] ?? null,
                'method'        => $r['method'] ?? null,
                // How many months this customer is behind, and the last month
                // they actually settled. Whitelisted explicitly like everything
                // else here — the formatter is the contract, not the row.
                'unpaid_months'    => (int)($r['unpaid_months'] ?? 0),
                'last_paid_period' => $r['last_paid_period'] ?? null,
                'arrears_from'     => $r['arrears_from'] ?? null,
                // Which longer payment settled this cycle, when one did.
                'covered_from'     => $r['covered_from'] ?? null,
                'covered_months'   => isset($r['covered_months']) ? (int)$r['covered_months'] : null,
            ];

            /*
             * Settled means settled — this cycle AND everything before it.
             *
             * The split was made on this row's status alone, so a customer who
             * paid seventeen of eighteen months landed in Paid with a month
             * still owing, and nobody chased it because no screen showed it.
             *
             * The money is still counted as collected either way: it was
             * genuinely received, and the collection figure would be wrong if a
             * part payment stopped counting towards it. What changes is which
             * list the customer appears on, which is the thing that decides
             * whether anybody calls them.
             */
            if (($r['status'] ?? '') === 'paid') {
                $collected += (float)$r['amount'];
            }

            /*
             * Arrears decide the tab, and nothing else does.
             *
             * Keying on "is there a paid row for THIS cycle" got it wrong in
             * both directions. A customer who paid seventeen of eighteen months
             * had a paid row for the cycle and went to Paid still owing one. A
             * customer who cleared all eighteen in one payment filed against
             * the OLDEST month had no row for this cycle at all, and stayed in
             * Unpaid having settled everything.
             *
             * `unpaid_months` is now computed from payment coverage and answers
             * both cases with one number: 0 means nothing is owed up to and
             * including this cycle, whichever month the money was filed under.
             * A brand-new customer still reads 1 on their first cycle, so this
             * cannot mark somebody paid who has never paid.
             */
            if ((int)($r['unpaid_months'] ?? 0) === 0) {
                $done[] = $entry;
            } else {
                $notDone[] = $entry;
            }
        }

        $expected = count($rows);

        return [
            'expected_count'  => $expected,
            'done_count'      => count($done),
            'not_done_count'  => count($notDone),
            'collected'       => round($collected, 2),
            'collection_rate' => $expected > 0 ? round(count($done) / $expected * 100, 1) : 0.0,
            'done'            => $done,
            'not_done'        => $notDone,
        ];
    }

    /** Accepts YYYY-MM or YYYY-MM-DD; returns YYYY-MM, or '' when unparseable. */
    private function normalisePeriod(string $value): string
    {
        $value = trim($value);
        if ($value === '') return '';
        if (preg_match('/^(\d{4})-(\d{2})/', $value, $m)) {
            $month = (int)$m[2];
            if ($month < 1 || $month > 12) return '';
            return $m[1] . '-' . $m[2];
        }
        return '';
    }

    private function nullableDate(mixed $value): ?string
    {
        $value = trim((string)($value ?? ''));
        if ($value === '') return null;
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
        if (!$date || $date->format('Y-m-d') !== $value) {
            Response::error('Date values must be valid YYYY-MM-DD dates', 422);
        }
        return $value;
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE r.id = ? AND r.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function format(array $row): array
    {
        return [
            'id'             => (int)$row['id'],
            'customer_id'    => (int)$row['customer_id'] ?: null,
            'customer_name'  => $row['customer_name']  ?? null,
            'customer_code'  => $row['customer_code']  ?? null,
            'customer_manual_code' => ($row['customer_manual_code'] ?? '') ?: null,
            'customer_phone' => $row['customer_phone'] ?? null,
            'period_month'   => $row['period_month'],
            'period_start'   => $row['period_start'] ?? null,
            'period_due'     => $row['period_due'] ?? null,
            // How many cycles this payment settles (migration 184). Returned so
            // the edit form can show what was actually agreed rather than
            // silently resetting a seventeen-month settlement to one.
            'months_covered' => (int)($row['months_covered'] ?? 1),
            'amount'         => (float)$row['amount'],
            'paid_on'        => $row['paid_on'],
            'method'         => $row['method'],
            'status'         => $row['status'],
            'reference_no'   => $row['reference_no'],
            'notes'          => $row['notes'],
            'created_at'     => $row['created_at'],
            'updated_at'     => $row['updated_at'] ?? null,
        ];
    }
}
